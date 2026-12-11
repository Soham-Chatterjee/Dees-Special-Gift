import os
import glob
import json
import math
from pathlib import Path

# Allow running offline in sandbox with cached model in brain scratch if present
_default_u2net = Path(r"C:\Users\KIIT\.gemini\antigravity\brain\cdd986c1-6652-44aa-8b9d-5730fb0528ba\scratch\u2net")
if "U2NET_HOME" not in os.environ and _default_u2net.exists():
    os.environ["U2NET_HOME"] = str(_default_u2net)

import cv2
import rembg
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageOps

ROOT_DIR = Path(__file__).resolve().parents[1]
ASSETS_DIR = ROOT_DIR / "assets"
OUT_JS = ROOT_DIR / "slideshow-data.js"
SCRATCH_PREVIEW = Path(r"C:\Users\KIIT\.gemini\antigravity\brain\cdd986c1-6652-44aa-8b9d-5730fb0528ba\scratch\slideshow_ascii_previews.jpg")

RAMP = " .,:;-~=+*!?#%@08&$"
TARGET_CELL_AREA = 17500  # ~7,000-10,500 non-empty cells per portrait
CELL_ASPECT = 6.24 / 4.64  # match main portrait's monospace glyph aspect ratio

# Region IDs matching wallpaper.js
R_HAIR = 1
R_FACE = 2
R_BODY = 7


def segment_main_subject(im_rgb, session):
    """Return soft 0..255 foreground alpha mask isolating the main person."""
    mask_im = rembg.remove(im_rgb, session=session, only_mask=True)
    mask = np.array(mask_im, dtype=np.uint8)

    # Keep only the primary subject connected component (removes passersby)
    bin_mask = (mask > 70).astype(np.uint8)
    num_lbl, labels, stats, centroids = cv2.connectedComponentsWithStats(bin_mask, connectivity=8)
    if num_lbl > 1:
        best_lbl = 1
        best_score = -1.0
        cx_img, cy_img = im_rgb.width * 0.5, im_rgb.height * 0.5
        diag = max(im_rgb.width, im_rgb.height)
        for l_idx in range(1, num_lbl):
            area = stats[l_idx, cv2.CC_STAT_AREA]
            dist = math.hypot(centroids[l_idx][0] - cx_img, centroids[l_idx][1] - cy_img)
            score = area / (1.0 + dist / diag)
            if score > best_score:
                best_score = score
                best_lbl = l_idx

        best_area = stats[best_lbl, cv2.CC_STAT_AREA]
        keep = np.zeros_like(bin_mask)
        bx, by, bw, bh, _ = stats[best_lbl]
        for l_idx in range(1, num_lbl):
            lx, ly, lw, lh, larea = stats[l_idx]
            close_x = not (lx > bx + bw + 20 or lx + lw < bx - 20)
            close_y = not (ly > by + bh + 20 or ly + lh < by - 20)
            if l_idx == best_lbl or (larea >= best_area * 0.25 and close_x and close_y):
                keep[labels == l_idx] = 1
        keep_dil = cv2.dilate(keep, np.ones((7, 7), np.uint8))
        mask = mask * keep_dil

    # Strip thin bright-wall edge halos (e.g. white walls behind dark hair)
    alpha = np.clip((mask.astype(float) - 82.0) / 173.0, 0.0, 1.0)
    return alpha


def detect_face_box(rgb_arr, alpha):
    """Locate approximate face center (cx, cy, rx, ry) from upper-body skin/foreground."""
    H, W = alpha.shape
    is_tall = (H / max(1, W)) > 1.35
    y_top = int(H * 0.04)
    y_bot = max(int(H * 0.18), int(H * (0.34 if is_tall else 0.52)))
    sub_rgb = rgb_arr[y_top:y_bot]
    sub_a = alpha[y_top:y_bot] > 0.45

    R, G, B = sub_rgb[:, :, 0], sub_rgb[:, :, 1], sub_rgb[:, :, 2]
    skin = sub_a & (R > 65.0) & (R > G * 1.04) & (G > B * 1.02) & ((R - B) > 14.0)
    num_lbl, labels, stats, centroids = cv2.connectedComponentsWithStats(skin.astype(np.uint8), connectivity=8)
    if num_lbl > 1:
        best_lbl = 1
        best_score = -1.0
        for l_idx in range(1, num_lbl):
            area = float(stats[l_idx, cv2.CC_STAT_AREA])
            cy_rel = (float(centroids[l_idx][1]) + y_top) / max(1, H)
            score = area / (1.0 + cy_rel * 2.5)
            if score > best_score:
                best_score = score
                best_lbl = l_idx
        area = stats[best_lbl, cv2.CC_STAT_AREA]
        if area > (W * H) * 0.003:
            bx, by, bw, bh, _ = stats[best_lbl]
            fcx = float(centroids[best_lbl][0])
            fcy = float(centroids[best_lbl][1]) + y_top
            frx = max(W * 0.12, bw * 0.62)
            fry = max(H * 0.08, bh * 0.65)
            return (fcx, fcy, frx, fry)

    head_bot = max(20, int(H * (0.26 if is_tall else 0.40)))
    ys, xs = np.where(alpha[:head_bot, :] > 0.35)
    if len(xs) > 0:
        return (float(xs.mean()), float(ys.mean()) + H * 0.03, W * 0.20, H * 0.12)
    return (W * 0.5, H * (0.18 if is_tall else 0.28), W * 0.20, H * 0.12)


def build_portrait_entry(path, session):
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    scale = min(1.0, 960.0 / max(im.size))
    if scale < 1.0:
        im = im.resize((int(im.width * scale), int(im.height * scale)), Image.Resampling.LANCZOS)

    alpha = segment_main_subject(im, session)
    ys, xs = np.where(alpha > 0.18)
    if len(xs) == 0 or len(ys) == 0:
        x0, y0, x1, y1 = 0, 0, im.width, im.height
    else:
        x0, x1 = int(xs.min()), int(xs.max())
        y0, y1 = int(ys.min()), int(ys.max())

    touch_left = x0 <= 4
    touch_right = x1 >= im.width - 5
    touch_bottom = y1 >= im.height - 5

    pad_x = int((x1 - x0) * 0.04)
    pad_top = int((y1 - y0) * 0.04)
    pad_bot = 0 if touch_bottom else int((y1 - y0) * 0.03)

    cx0 = 0 if touch_left else max(0, x0 - pad_x)
    cx1 = im.width if touch_right else min(im.width, x1 + pad_x)
    cy0 = max(0, y0 - pad_top)
    cy1 = im.height if touch_bottom else min(im.height, y1 + pad_bot)

    rgb_crop = np.array(im, dtype=float)[cy0:cy1, cx0:cx1]
    alpha_crop = alpha[cy0:cy1, cx0:cx1].copy()
    H, W = alpha_crop.shape

    # Softly feather clipped left/right borders if the photo cut off the subject horizontally
    if touch_left:
        feather_w = max(8, int(W * 0.06))
        ramp = np.linspace(0.0, 1.0, feather_w)[None, :]
        alpha_crop[:, :feather_w] *= ramp

    # Compute grid dimensions preserving monospace cell aspect ratio
    cols = max(72, min(175, int(round(math.sqrt(TARGET_CELL_AREA * (W / max(1, H)) * CELL_ASPECT)))))
    rows = max(72, min(195, int(round(cols * (H / max(1, W)) / CELL_ASPECT))))
    cw = W / cols
    ch = H / rows

    fcx, fcy, frx, fry = detect_face_box(rgb_crop, alpha_crop)

    # Luminance & contrast shaping across diverse indoor/outdoor/night photos
    gray_l = 0.299 * rgb_crop[:, :, 0] + 0.587 * rgb_crop[:, :, 1] + 0.114 * rgb_crop[:, :, 2]
    skin_l = 0.48 * rgb_crop[:, :, 0] + 0.38 * rgb_crop[:, :, 1] + 0.14 * rgb_crop[:, :, 2]

    fg_vals = gray_l[alpha_crop > 0.35]
    if len(fg_vals) > 50:
        p_lo = float(np.percentile(fg_vals, 3))
        p_hi = float(np.percentile(fg_vals, 97))
    else:
        p_lo, p_hi = 12.0, 235.0
    span = max(70.0, p_hi - p_lo)

    # Local face tone range so eyes, brows, and smile keep crisp contrast across all lighting
    fy0, fy1 = max(0, int(fcy - fry)), min(H, int(fcy + fry))
    fx0, fx1 = max(0, int(fcx - frx)), min(W, int(fcx + frx))
    face_patch = skin_l[fy0:fy1, fx0:fx1]
    face_mask_p = alpha_crop[fy0:fy1, fx0:fx1] > 0.45
    if np.any(face_mask_p):
        f_vals = face_patch[face_mask_p]
        f_lo = max(4.0, float(np.percentile(f_vals, 4)) - 10.0)
        f_hi = min(255.0, float(np.percentile(f_vals, 96)) + 14.0)
    else:
        f_lo, f_hi = p_lo, p_hi
    f_span = max(55.0, f_hi - f_lo)

    gray_img = Image.fromarray(np.clip(gray_l, 0, 255).astype(np.uint8), mode="L")
    sm_arr = np.array(gray_img.filter(ImageFilter.GaussianBlur(radius=1.3)), dtype=float)
    loc_arr = np.array(gray_img.filter(ImageFilter.GaussianBlur(radius=6.5)), dtype=float)

    cells = []
    for r in range(rows):
        y0_c, y1_c = int(r * ch), max(int(r * ch) + 1, int((r + 1) * ch))
        cy = (r + 0.5) * ch
        for c in range(cols):
            x0_c, x1_c = int(c * cw), max(int(c * cw) + 1, int((c + 1) * cw))
            cx = (c + 0.5) * cw

            p_alpha = alpha_crop[y0_c:y1_c, x0_c:x1_c]
            a_mean = float(p_alpha.mean())
            if a_mean < 0.25:
                continue

            p_raw = gray_l[y0_c:y1_c, x0_c:x1_c]
            p_sm = sm_arr[y0_c:y1_c, x0_c:x1_c]
            p_loc = loc_arr[y0_c:y1_c, x0_c:x1_c]
            p_skin = skin_l[y0_c:y1_c, x0_c:x1_c]

            d_face = math.hypot((cx - fcx) / max(1.0, frx), (cy - fcy) / max(1.0, fry))
            raw_mean = float(0.45 * p_sm.mean() + 0.40 * p_raw.mean() + 0.15 * np.percentile(p_raw, 90))
            skin_mean = float(0.50 * p_skin.mean() + 0.50 * p_raw.mean())

            # Region heuristic: face ellipse vs dark upper/side hair vs body/clothes
            if d_face <= 1.05:
                reg = R_FACE
            elif cy < fcy + fry * 1.8 and (raw_mean < p_lo + span * 0.34 or cy < fcy - fry * 0.35):
                reg = R_HAIR
            else:
                reg = R_BODY

            if reg == R_HAIR:
                # Keep dark hair luminous with strand contrast boost
                strand = max(0.0, float(p_raw.mean() - p_loc.mean())) * 2.1
                norm_h = max(0.0, min(1.0, (raw_mean - p_lo * 0.5) / max(60.0, span * 0.52)))
                v = (norm_h ** 0.72) * 186.0 + strand
                v = min(220.0, v) * min(1.0, a_mean * 1.15)
            elif reg == R_FACE:
                face_detail = (skin_mean - float(p_loc.mean())) * 0.55
                norm_f = max(0.0, min(1.0, (skin_mean + face_detail - f_lo) / f_span))
                v = (norm_f ** 0.84) * 255.0 * min(1.0, a_mean * 1.15)
            else:
                norm_b = max(0.0, min(1.0, (raw_mean - p_lo * 0.6) / max(75.0, span * 0.94)))
                v = (norm_b ** 0.78) * 255.0 * min(1.0, a_mean * 1.15)

            if v < 13.0:
                continue

            idx = min(len(RAMP) - 1, max(1, int((v / 255.0) ** 0.90 * (len(RAMP) - 1))))
            lum = int(min(255, 48 + v * 0.82))

            hw = 0.0
            hs = 0
            hz = 0
            if reg == R_HAIR:
                dist_f = max(0.0, (d_face - 0.8) * max(frx, fry))
                hw = max(0.10, min(1.0, dist_f / max(24.0, W * 0.14)))
                if cy < fcy - fry * 0.35:
                    hz = 0
                elif cx < fcx:
                    hz = 1
                else:
                    hz = 2
                hs = int(cx / max(10.0, W * 0.05)) % 10

            # Original color tint packed as 24-bit int
            p_rgb = rgb_crop[y0_c:y1_c, x0_c:x1_c]
            cell_rgb = p_rgb.reshape(-1, 3).mean(axis=0)
            sat_boost = 0.75 if reg == R_HAIR else 1.26
            mean_c = float(cell_rgb.mean())
            rgb_sat = np.clip(mean_c + (cell_rgb - mean_c) * sat_boost, 0.0, 255.0)
            tint_lum = max(1.0, float(0.299 * rgb_sat[0] + 0.587 * rgb_sat[1] + 0.114 * rgb_sat[2]))
            scale_f = float(lum) / tint_lum
            peak = float(np.max(rgb_sat * scale_f))
            if peak > 255.0:
                scale_f = scale_f * (0.25 + 0.75 * (255.0 / peak))
            cr, cg, cb = (int(min(255, max(0, round(float(val) * scale_f)))) for val in rgb_sat)
            packed_rgb = (cr << 16) | (cg << 8) | cb

            cells.append([c, r, idx, lum, reg, int(round(hw * 100)), hs, hz, 0, 0, packed_rgb])

    return {
        "name": path.name,
        "cols": cols,
        "rows": rows,
        "srcW": W,
        "srcH": H,
        "layout": "slide",
        "touchRight": bool(touch_right),
        "touchBottom": bool(touch_bottom),
        "ramp": RAMP,
        "faceCenter": [round(fcx / W, 4), round(fcy / H, 4)],
        "cells": cells,
    }


def main():
    files = sorted(glob.glob(str(ASSETS_DIR / "sldshw_img_*.*")))
    if not files:
        raise RuntimeError(f"No sldshw_img_* files found in {ASSETS_DIR}")

    session = rembg.new_session("u2net_human_seg")

    slides = []
    cols_s, rows_s = 5, 5
    tw, th = 240, 280
    sheet = Image.new("RGB", (cols_s * tw, rows_s * th), (0, 0, 0))
    sdraw = ImageDraw.Draw(sheet)
    try:
        label_font = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", 13)
    except Exception:
        label_font = ImageFont.load_default()

    for idx, fpath in enumerate(files):
        p = Path(fpath)
        entry = build_portrait_entry(p, session)
        slides.append(entry)
        print(f"[{idx+1:02d}/{len(files)}] {p.name:18s} -> {entry['cols']}x{entry['rows']} ({entry['srcW']}x{entry['srcH']}), cells={len(entry['cells'])}, touchR={entry['touchRight']} touchB={entry['touchBottom']}")

        # Render diagnostic ASCII thumbnail
        W, H = entry["srcW"], entry["srcH"]
        cw, ch = W / entry["cols"], H / entry["rows"]
        prev = Image.new("RGB", (W, H), (0, 0, 0))
        pdraw = ImageDraw.Draw(prev)
        try:
            afont = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", max(5, int(ch * 1.13)))
        except Exception:
            afont = ImageFont.load_default()
        for cell in entry["cells"]:
            c, r, cidx, lum = cell[:4]
            if cidx > 0:
                pdraw.text(((c + 0.5) * cw, (r + 0.5) * ch), RAMP[cidx], fill=(lum, lum, lum), font=afont, anchor="mm")
        prev.thumbnail((tw - 10, th - 32), Image.Resampling.LANCZOS)
        sc, sr = idx % cols_s, idx // cols_s
        px = sc * tw + (tw - prev.width) // 2
        py = sr * th + 24 + (th - 28 - prev.height) // 2
        sheet.paste(prev, (px, py))
        sdraw.text((sc * tw + 6, sr * th + 5), f"{idx+1:02d} {p.name}", fill=(245, 225, 185), font=label_font)

    SCRATCH_PREVIEW.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(SCRATCH_PREVIEW, quality=90)

    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write(f"// Auto-generated from {len(slides)} slideshow portraits in assets/\n")
        f.write("window.SLIDESHOW_DATA = ")
        json.dump(slides, f, separators=(",", ":"))
        f.write(";\n")

    size_mb = os.path.getsize(OUT_JS) / (1024 * 1024)
    print(f"Wrote {OUT_JS.name}: {len(slides)} slides, {size_mb:.2f} MB")


if __name__ == "__main__":
    main()
