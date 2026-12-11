import os
import json
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

ROOT_DIR = Path(__file__).resolve().parents[1]
IMG_PATH = ROOT_DIR / 'assets' / 'main_image.jpg'
SCRATCH_DIR = ROOT_DIR / 'scratch'
OUT_JS = ROOT_DIR / 'portrait-data.js'

# Grid chosen so each cell preserves the original 220x92 character aspect ratio (~4.64x6.24 src px)
COLS = 184
ROWS = 205
W, H = 853, 1280
CW = W / COLS
CH = H / ROWS

# Region IDs (must match wallpaper.js)
R_HAIR = 1
R_FACE = 2
R_EYE_L = 3
R_EYE_R = 4
R_BINDI = 5
R_HAND = 6
R_BODY = 7


def point_in_poly(x, y, poly):
    """Return True if (x, y) lies inside polygon using ray casting."""
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def dist_to_poly_edges(x, y, poly):
    """Return minimum Euclidean distance from (x, y) to any edge of polygon."""
    min_d = 1e9
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        if l2 < 1e-9:
            d = math.hypot(x - x1, y - y1)
        else:
            t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / l2))
            d = math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))
        if d < min_d:
            min_d = d
    return min_d


def eye_local_coords(x, y, eye):
    """Return normalized almond-aperture coordinates (u, v_norm, max_v) if inside eye, else None."""
    dx = x - eye['cx']
    dy = y - eye['cy']
    ct, st = math.cos(eye['tilt']), math.sin(eye['tilt'])
    rx_p = dx * ct + dy * st
    ry_p = -dx * st + dy * ct
    u = rx_p / eye['rx']
    v = ry_p / eye['ry']
    if abs(u) >= 1.0:
        return None
    max_v = (1.0 - u * u) ** 0.70
    if abs(v) <= max_v:
        return (u, v / (max_v + 1e-6), max_v)
    return None


# Feature masks traced from assets/coordinate-preview.png (853x1280)
SUBJECT_POLY = [
    (155, 285), (168, 225), (212, 182), (272, 145), (340, 126),
    (418, 118), (495, 126), (560, 155), (615, 202), (664, 264),
    (712, 336), (760, 420), (808, 505), (853, 572), (853, 1280),
    (105, 1280), (78, 1225), (58, 1160), (48, 1095), (44, 1030),
    (54, 975), (82, 928), (138, 882), (186, 835), (206, 785),
    (208, 740), (192, 695), (160, 650), (118, 600), (96, 540),
    (92, 470), (96, 405), (112, 345), (135, 308),
]

FACE_POLY = [
    (184, 392), (195, 365), (218, 362), (252, 376), (298, 398),
    (355, 422), (418, 448), (478, 472), (532, 496), (568, 514),
    (576, 545), (555, 595), (525, 645), (485, 692), (445, 738),
    (405, 782), (370, 804), (332, 800), (310, 782), (295, 745),
    (270, 725), (266, 706), (246, 694), (214, 693), (196, 675),
    (205, 642), (225, 595), (228, 565), (214, 535), (198, 502),
    (183, 458), (180, 418),
]

HAND_POLY = [
    (388, 945), (372, 872), (376, 835), (412, 782), (452, 732),
    (490, 688), (522, 642), (548, 592), (564, 545), (576, 512),
    (605, 500), (622, 512), (632, 472), (655, 466), (682, 495),
    (706, 542), (726, 592), (732, 642), (718, 682), (742, 702),
    (746, 735), (712, 768), (678, 795), (635, 838), (592, 875),
    (552, 912), (492, 955), (430, 982), (395, 968),
]

BODY_POLY = [
    (272, 1280), (290, 1225), (320, 1140), (350, 1050), (375, 965),
    (382, 905), (375, 840), (330, 800), (400, 770), (520, 770),
    (660, 812), (745, 792), (810, 772), (853, 760), (853, 1280),
]

# Eye almond apertures and bindi in 853x1280 source coordinates
EYE_R = {'cx': 333.0, 'cy': 543.0, 'rx': 38.5, 'ry': 18.5, 'tilt': -0.33}
EYE_L = {'cx': 231.0, 'cy': 558.0, 'rx': 10.5, 'ry': 10.0, 'tilt': 0.25}
BINDI = {'cx': 233.0, 'cy': 535.0, 'rx': 4.5, 'ry': 5.5}

source_img = Image.open(IMG_PATH).convert('RGB')
if source_img.size != (W, H):
    raise ValueError(f'Expected {W}x{H} source image, got {source_img.width}x{source_img.height}: {IMG_PATH}')

gray = source_img.convert('L')
smooth = gray.filter(ImageFilter.GaussianBlur(radius=1.5))
detail_blur = gray.filter(ImageFilter.GaussianBlur(radius=7.0))

rgb_arr = np.array(source_img, dtype=float)
# Warm skin-preserving luminance so sunlit golden skin retains full contrast against lashes/brows
skin_arr = 0.52 * rgb_arr[:, :, 0] + 0.36 * rgb_arr[:, :, 1] + 0.12 * rgb_arr[:, :, 2]
skin_img = Image.fromarray(np.clip(skin_arr, 0, 255).astype(np.uint8), mode='L')
skin_sm = np.array(skin_img.filter(ImageFilter.GaussianBlur(radius=1.3)), dtype=float)

raw_arr = np.array(gray, dtype=float)
sm_arr = np.array(smooth, dtype=float)
loc_arr = np.array(detail_blur, dtype=float)

# Background rejection mask for hair silhouette (bright or warm-tinted outdoor background vs neutral dark hair)
bg_lum = 0.299 * rgb_arr[:, :, 0] + 0.587 * rgb_arr[:, :, 1] + 0.114 * rgb_arr[:, :, 2]
is_warm_bg = ((rgb_arr[:, :, 0] - rgb_arr[:, :, 2]) > 28.0) & (bg_lum > 62.0)
is_bg_mask = (bg_lum > 94.0) | is_warm_bg

RAMP = " .,:;-~=+*!?#%@08&$"

SCRATCH_DIR.mkdir(exist_ok=True)
cells = []
mask_img = source_img.copy()
mdraw = ImageDraw.Draw(mask_img)

prev = Image.new('RGB', (W, H), (0, 0, 0))
pdraw = ImageDraw.Draw(prev)
try:
    font = ImageFont.truetype('C:/Windows/Fonts/consola.ttf', int(CH * 1.13))
except Exception:
    font = ImageFont.load_default()

region_counts = {i: 0 for i in range(1, 8)}

for r in range(ROWS):
    y0, y1 = int(r * CH), max(int(r * CH) + 1, int((r + 1) * CH))
    cy = (r + 0.5) * CH
    for c in range(COLS):
        x0, x1 = int(c * CW), max(int(c * CW) + 1, int((c + 1) * CW))
        cx = (c + 0.5) * CW

        if not point_in_poly(cx, cy, SUBJECT_POLY):
            continue

        patch_raw = raw_arr[y0:y1, x0:x1]
        patch_sm = sm_arr[y0:y1, x0:x1]
        patch_loc = loc_arr[y0:y1, x0:x1]
        patch_bg = is_bg_mask[y0:y1, x0:x1]

        region = R_HAIR
        extra = {}
        er = eye_local_coords(cx, cy, EYE_R)

        if ((cx - BINDI['cx']) / BINDI['rx']) ** 2 + ((cy - BINDI['cy']) / BINDI['ry']) ** 2 <= 1.0:
            region = R_BINDI
        elif er is not None:
            region = R_EYE_R
            extra['u'], extra['v'], _ = er
        elif point_in_poly(cx, cy, HAND_POLY):
            region = R_HAND
        elif point_in_poly(cx, cy, FACE_POLY):
            region = R_FACE
        elif point_in_poly(cx, cy, BODY_POLY):
            region = R_BODY

        if region == R_HAIR:
            ny0, ny1 = max(0, y0 - 6), min(H, y1 + 6)
            nx0, nx1 = max(0, x0 - 6), min(W, x1 + 6)
            near_bg_frac = is_bg_mask[ny0:ny1, nx0:nx1].mean()
            bg_frac = patch_bg.mean()
            if bg_frac > 0.42:
                continue
            hair_px = patch_raw[~patch_bg]
            if len(hair_px) == 0:
                continue
            hair_mean = min(92.0, hair_px.mean())
            loc_mean = patch_loc.mean()
            # Boost silky strand highlights inside solid hair while suppressing bright edge halos
            strand_boost = max(0.0, hair_mean - loc_mean) * 2.25 if near_bg_frac < 0.04 else 0.0
            norm_h = max(0.0, (hair_mean - 8.0) / 72.0)
            v = (norm_h ** 0.72) * 188.0 + strand_boost
            if near_bg_frac > 0.02:
                v *= max(0.15, 1.0 - near_bg_frac * 1.1)
            v = min(215.0, max(0.0, v))
            if v < 14.0:
                continue
        elif region in (R_EYE_L, R_EYE_R):
            raw_v = 0.50 * skin_sm[y0:y1, x0:x1].mean() + 0.50 * skin_arr[y0:y1, x0:x1].mean()
            v = min(255.0, max(0.0, (raw_v - 20.0) * 1.38))
        elif region == R_BINDI:
            v = 110.0
        elif region in (R_FACE, R_HAND):
            p_s = skin_arr[y0:y1, x0:x1]
            p_sm = skin_sm[y0:y1, x0:x1]
            raw_v = 0.45 * p_sm.mean() + 0.40 * p_s.mean() + 0.15 * np.percentile(p_s, 90)
            norm_s = max(0.0, min(1.0, (raw_v - 24.0) / 192.0))
            v = (norm_s ** 0.80) * 255.0
            if v < 12.0:
                continue
        else:
            raw_v = 0.45 * patch_sm.mean() + 0.40 * patch_raw.mean() + 0.15 * np.percentile(patch_raw, 90)
            norm_b = max(0.0, min(1.0, (raw_v - 14.0) / 210.0))
            v = (norm_b ** 0.88) * 255.0
            if v < 12.0:
                continue

        hw = 0.0
        hs = 0
        hz = 0
        if region == R_HAIR:
            d_face = dist_to_poly_edges(cx, cy, FACE_POLY)
            w_dist = min(1.0, d_face / 65.0)
            w_vert = min(1.0, max(0.0, (cy - 140.0) / 360.0))
            hw = max(0.08, min(1.0, 0.25 * w_dist + 0.75 * (w_dist ** 0.65) * (0.38 + 0.62 * w_vert)))
            if cy > 850:
                hw = min(1.0, hw * 1.18)

            # Anatomically aligned hair zones:
            # 0 = crown & upper sweep, 1 = left cascade, 2 = right back cascade, 3 = inner shoulder/neck strands
            if cy < 420 or (cy < 515 and cx > 280):
                hz = 0
                hs = int(cx / 30) % 8
            elif cx <= 345:
                if cx > 240 and cy > 700:
                    hz = 3
                    hs = int(cx / 26) % 10
                else:
                    hz = 1
                    wave_shift = math.sin(cy * 0.014) * 18.0
                    hs = int(((cx + wave_shift) - 80) / 24.0) % 10
            elif cx > 565:
                hz = 2
                wave_shift = math.sin(cy * 0.016 + 1.2) * 14.0
                hs = (10 + int(((cx - 560) + wave_shift) / 22.0)) % 16
            else:
                hz = 3
                hs = int(cx / 26) % 10

            outer_c = max(0, c - 2) if cx < W * 0.5 else min(COLS - 1, c + 2)
            ox0, ox1 = int(outer_c * CW), int((outer_c + 1) * CW)
            is_edge = 1 if (
                (not point_in_poly((outer_c + 0.5) * CW, cy, SUBJECT_POLY) or is_bg_mask[y0:y1, ox0:ox1].mean() > 0.5)
                and cy > 150
            ) else 0
            extra['edge'] = is_edge

        if region == R_BINDI:
            idx = 4
            lum = 52
        elif region in (R_EYE_L, R_EYE_R) and v < 12:
            idx = 0
            lum = 0
        else:
            idx = min(len(RAMP) - 1, max(1, int((v / 255.0) ** 0.90 * (len(RAMP) - 1))))
            lum = int(min(255, 48 + v * 0.82))

        if region in (R_EYE_L, R_EYE_R):
            u_int = int(round(extra['u'] * 100))
            v_int = int(round(extra['v'] * 100))
        else:
            u_int = extra.get('edge', 0)
            v_int = 0

        # Sample original cell RGB color for interactive ripple color reveal
        patch_rgb = rgb_arr[y0:y1, x0:x1]
        if region == R_HAIR:
            hair_rgb_mask = ~patch_bg
            cell_rgb = patch_rgb[hair_rgb_mask].mean(axis=0) if np.any(hair_rgb_mask) else patch_rgb.reshape(-1, 3).mean(axis=0)
            # Keep hair cool/neutral black-silver rather than picking up warm background chair reflections
            sat_boost = 0.65
        else:
            cell_rgb = patch_rgb.reshape(-1, 3).mean(axis=0)
            sat_boost = 1.28

        mean_c = float(cell_rgb.mean())
        rgb_sat = np.clip(mean_c + (cell_rgb - mean_c) * sat_boost, 0.0, 255.0)
        tint_lum = max(1.0, float(0.299 * rgb_sat[0] + 0.587 * rgb_sat[1] + 0.114 * rgb_sat[2]))
        scale_f = float(lum) / tint_lum
        peak = float(np.max(rgb_sat * scale_f))
        if peak > 255.0:
            # Preserve hue while keeping highlights luminous
            scale_f = scale_f * (0.25 + 0.75 * (255.0 / peak))
        cr, cg, cb = (int(min(255, max(0, round(float(val) * scale_f)))) for val in rgb_sat)
        packed_rgb = (cr << 16) | (cg << 8) | cb

        cells.append([c, r, idx, lum, region, int(round(hw * 100)), hs, hz, u_int, v_int, packed_rgb])
        region_counts[region] += 1

        if idx > 0:
            pdraw.text((cx, cy), RAMP[idx], fill=(lum, lum, lum), font=font, anchor='mm')

        colors = {
            R_HAIR: (40, 140, 255) if hz in (0, 1, 2) else (0, 220, 220),
            R_FACE: (255, 200, 80),
            R_EYE_L: (80, 255, 110),
            R_EYE_R: (80, 255, 110),
            R_BINDI: (255, 40, 80),
            R_HAND: (230, 110, 255),
            R_BODY: (170, 170, 170),
        }
        if idx > 0 or region in (R_EYE_L, R_EYE_R):
            mdraw.rectangle([x0, y0, x0 + 3, y0 + 4], fill=colors[region])

prev.save(os.path.join(SCRATCH_DIR, 'ascii_preview_tuned.png'))
mask_img.save(os.path.join(SCRATCH_DIR, 'mask_preview.png'))

payload = {
    'cols': COLS,
    'rows': ROWS,
    'srcW': W,
    'srcH': H,
    'layout': 'portrait',
    'ramp': RAMP,
    'faceCenter': [405 / W, 605 / H],
    'eyes': {
        'left': {'cx': EYE_L['cx'] / W, 'cy': EYE_L['cy'] / H, 'rx': EYE_L['rx'] / W, 'ry': EYE_L['ry'] / H},
        'right': {'cx': EYE_R['cx'] / W, 'cy': EYE_R['cy'] / H, 'rx': EYE_R['rx'] / W, 'ry': EYE_R['ry'] / H},
        'restU': -0.08,
        'restV': 0.36,
        'lidStart': -0.22,
        'lidSpan': 1.02,
        'gazeScale': 0.55,
    },
    'cells': cells
}

with open(OUT_JS, 'w') as f:
    f.write(f'// Auto-generated from assets/main_image.jpg ({COLS}x{ROWS} grid)\n')
    f.write('window.PORTRAIT_DATA = ')
    json.dump(payload, f, separators=(',', ':'))
    f.write(';\n')

print('Total cells exported:', len(cells))
print('Region breakdown:', region_counts)
print('JS size (KB):', round(os.path.getsize(OUT_JS) / 1024, 1))
