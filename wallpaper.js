(() => {
  'use strict';

  const DATA = window.PORTRAIT_DATA;
  if (!DATA || !DATA.cells) {
    console.error('Portrait data missing.');
    return;
  }

  // Region identifiers matching portrait-data.js
  const R_HAIR  = 1;
  const R_FACE  = 2;
  const R_EYE_L = 3;
  const R_EYE_R = 4;
  const R_BINDI = 5;
  const R_HAND  = 6;
  const R_BODY  = 7;

  const PORTRAITS = [DATA].concat(Array.isArray(window.SLIDESHOW_DATA) ? window.SLIDESHOW_DATA : []);
  let activePortraitIdx = 0;
  let activePortrait = PORTRAITS[0];

  let COLS = DATA.cols;
  let ROWS = DATA.rows;
  let SRC_W = DATA.srcW;
  let SRC_H = DATA.srcH;
  let CELL_W = SRC_W / COLS;
  let CELL_H = SRC_H / ROWS;
  const RAMP = DATA.ramp;
  const RAMP_LEN = RAMP.length;
  const FALL_GLYPHS = ['.', ':', ',', ';', '-', '~', '+', '*', '!', '?'];
  const LID_SKIN_RAMP = [4, 6, 7, 8, 9, 12, 13, 14, 15]; // smooth skin texture chars: ;-~=+*#%@0

  let FACE_CX = DATA.faceCenter[0] * SRC_W;
  let FACE_CY = DATA.faceCenter[1] * SRC_H;
  let EYE_MID_X = DATA.eyes ? ((DATA.eyes.left.cx + DATA.eyes.right.cx) * 0.5) * SRC_W : FACE_CX;
  let EYE_MID_Y = DATA.eyes ? ((DATA.eyes.left.cy + DATA.eyes.right.cy) * 0.5) * SRC_H : FACE_CY;

  // Timeline constants (seconds)
  const PHASE1_END = 5.0;     // 0–5s: top-to-bottom portrait materialization
  const REVEAL_END = 7.0;     // 5–7s: 2-second full portrait reveal hold
  const ZOOM_END   = 10.4;    // 7–10.4s: smooth cinematic zoom toward face

  // Canvas setup
  const canvas = document.getElementById('wallpaper');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

  // Offscreen lightweight bloom canvas (1/4 resolution) for subtle silver-white highlight glow
  const glowCanvas = document.createElement('canvas');
  const glowCtx = glowCanvas.getContext('2d', { alpha: true });

  // Monochrome / cool-silver palette buckets (16 levels, pure black background)
  const BUCKETS = 16;
  const PALETTE = new Array(BUCKETS);
  const PALETTE_R = new Uint8Array(BUCKETS);
  const PALETTE_G = new Uint8Array(BUCKETS);
  const PALETTE_B = new Uint8Array(BUCKETS);
  for (let i = 0; i < BUCKETS; i++) {
    const t = i / (BUCKETS - 1);
    const v = Math.round(32 + t * 223);
    // Very subtle cool-silver sheen on brightest highlights while remaining crisp monochrome
    const r = Math.min(255, Math.round(v * (0.97 + 0.03 * t)));
    const g = Math.min(255, Math.round(v * (0.985 + 0.015 * t)));
    const b = Math.min(255, Math.round(v + (t > 0.65 ? (t - 0.65) * 10 : 0)));
    PALETTE_R[i] = r;
    PALETTE_G[i] = g;
    PALETTE_B[i] = b;
    PALETTE[i] = `rgb(${r},${g},${b})`;
  }

  // Deterministic pseudo-random helper
  function hash01(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  // =========================================================================
  // CELL STORAGE (Typed arrays sized to largest portrait for zero-GC morphing)
  // =========================================================================
  let MAX_N = 0;
  for (let p = 0; p < PORTRAITS.length; p++) {
    if (PORTRAITS[p] && PORTRAITS[p].cells && PORTRAITS[p].cells.length > MAX_N) {
      MAX_N = PORTRAITS[p].cells.length;
    }
  }
  let N = DATA.cells.length;

  const baseX       = new Float32Array(MAX_N);
  const baseY       = new Float32Array(MAX_N);
  const baseIdx     = new Uint8Array(MAX_N);
  const baseLum     = new Uint8Array(MAX_N);
  const regionArr   = new Uint8Array(MAX_N);
  const hairWeight  = new Float32Array(MAX_N);
  const hairStrand  = new Uint8Array(MAX_N);
  const hairZone    = new Uint8Array(MAX_N);
  const eyeU        = new Float32Array(MAX_N);
  const eyeV        = new Float32Array(MAX_N);
  const isHairEdge  = new Uint8Array(MAX_N);

  // Per-cell deterministic animation seeds
  const seedA       = new Float32Array(MAX_N);
  const seedB       = new Float32Array(MAX_N);
  const seedC       = new Float32Array(MAX_N);

  // Phase 1 materialization schedule per cell
  const spawnTime   = new Float32Array(MAX_N);
  const lockTime    = new Float32Array(MAX_N);
  const fallStartY  = new Float32Array(MAX_N);
  const fallDriftX  = new Float32Array(MAX_N);
  const floatHold   = new Float32Array(MAX_N); // >0 for cells that briefly float before locking

  // Interactive cursor spring-damper & ripple color-reveal state per cell
  const curOffX     = new Float32Array(MAX_N);
  const curOffY     = new Float32Array(MAX_N);
  const curVelX     = new Float32Array(MAX_N);
  const curVelY     = new Float32Array(MAX_N);
  const colR        = new Uint8Array(MAX_N);
  const colG        = new Uint8Array(MAX_N);
  const colB        = new Uint8Array(MAX_N);
  const colorReveal = new Float32Array(MAX_N);
  let hasColorData  = false;

  // Stardust morph buffers (for seamless transitions between portraits)
  const lastSX      = new Float32Array(MAX_N);
  const lastSY      = new Float32Array(MAX_N);
  const lastLum     = new Float32Array(MAX_N);
  const lastChar    = new Uint8Array(MAX_N);
  const morphFromX  = new Float32Array(MAX_N);
  const morphFromY  = new Float32Array(MAX_N);
  const morphFromLum  = new Float32Array(MAX_N);
  const morphFromChar = new Uint8Array(MAX_N);
  let morphActive   = false;
  let morphProgress = 1.0;
  let morphPrevN    = 0;
  const MORPH_DUR   = 1.35;

  // Outer hair edge indices for stray drifting hair characters
  const hairEdgeIndices = [];

  function loadPortraitData(portrait, skipIntro) {
    activePortrait = portrait;
    COLS = portrait.cols;
    ROWS = portrait.rows;
    SRC_W = portrait.srcW;
    SRC_H = portrait.srcH;
    CELL_W = SRC_W / COLS;
    CELL_H = SRC_H / ROWS;
    FACE_CX = portrait.faceCenter[0] * SRC_W;
    FACE_CY = portrait.faceCenter[1] * SRC_H;
    EYE_MID_X = portrait.eyes ? ((portrait.eyes.left.cx + portrait.eyes.right.cx) * 0.5) * SRC_W : FACE_CX;
    EYE_MID_Y = portrait.eyes ? ((portrait.eyes.left.cy + portrait.eyes.right.cy) * 0.5) * SRC_H : FACE_CY;

    const rawCells = portrait.cells;
    N = rawCells.length;
    hairEdgeIndices.length = 0;

    for (let i = 0; i < N; i++) {
      const cell = rawCells[i];
      const col = cell[0];
      const row = cell[1];
      const idx = cell[2];
      const lum = cell[3];
      const reg = cell[4];
      const hw  = cell[5] / 100;
      const hs  = cell[6];
      const hz  = cell[7];
      const uOrEdge = cell[8];
      const vInt    = cell[9];

      baseX[i]      = (col + 0.5) * CELL_W;
      baseY[i]      = (row + 0.5) * CELL_H;
      baseIdx[i]    = idx;
      baseLum[i]    = lum;
      regionArr[i]  = reg;
      hairWeight[i] = hw;
      hairStrand[i] = hs;
      hairZone[i]   = hz;
      isHairEdge[i] = 0;
      curOffX[i]    = 0;
      curOffY[i]    = 0;
      curVelX[i]    = 0;
      curVelY[i]    = 0;

      if (cell.length > 10 && cell[10] !== undefined) {
        const packed = cell[10];
        colR[i] = (packed >> 16) & 255;
        colG[i] = (packed >> 8) & 255;
        colB[i] = packed & 255;
        hasColorData = true;
      }

      if (reg === R_EYE_L || reg === R_EYE_R) {
        eyeU[i] = uOrEdge / 100;
        eyeV[i] = vInt / 100;
      } else if (reg === R_HAIR && uOrEdge === 1) {
        isHairEdge[i] = 1;
        hairEdgeIndices.push(i);
      }

      const r1 = hash01(i * 1.13 + row * 7.3 + col * 3.1);
      const r2 = hash01(i * 2.71 + col * 11.9 + row * 1.7);
      const r3 = hash01(i * 4.37 + row * 5.9 + col * 13.3);
      seedA[i] = r1;
      seedB[i] = r2;
      seedC[i] = r3;

      if (skipIntro) {
        lockTime[i]   = 0;
        spawnTime[i]  = 0;
        fallStartY[i] = 0;
        fallDriftX[i] = 0;
        floatHold[i]  = 0;
      } else {
        const rowFrac = row / Math.max(1, ROWS - 1);
        const colWave = Math.sin(col * 0.075 + row * 0.04) * 0.14 + (r1 - 0.5) * 0.24;
        const targetT = 0.58 + rowFrac * 4.05 + colWave;
        const fallDur = 0.58 + r2 * 0.68;

        lockTime[i]   = clamp(targetT, 0.35, PHASE1_END - 0.06);
        spawnTime[i]  = Math.max(0.02, lockTime[i] - fallDur);
        fallStartY[i] = -(115 + r3 * 225 + (1 - rowFrac) * 55);
        fallDriftX[i] = (r1 - 0.5) * 56;
        floatHold[i]  = r3 > 0.76 ? (0.14 + (r3 - 0.76) * 0.72) : 0;
      }
    }
  }

  loadPortraitData(DATA, false);

  // Pre-allocated bucket draw buffers for main pass (zero per-frame GC)
  const bucketChar = Array.from({ length: BUCKETS }, () => new Uint8Array(MAX_N));
  const bucketX    = Array.from({ length: BUCKETS }, () => new Float32Array(MAX_N));
  const bucketY    = Array.from({ length: BUCKETS }, () => new Float32Array(MAX_N));
  const bucketCnt  = new Int32Array(BUCKETS);

  // Pre-allocated color-reveal draw buffer + lazy quantized CSS string cache
  const colorChar  = new Uint8Array(MAX_N);
  const colorX     = new Float32Array(MAX_N);
  const colorY     = new Float32Array(MAX_N);
  const colorKey   = new Int32Array(MAX_N);
  let colorCnt     = 0;
  const colorCssCache = new Map();
  function getColorCss(key) {
    let s = colorCssCache.get(key);
    if (s === undefined) {
      const r = (key >> 12) & 255;
      const g = (key >> 6) & 63;
      const b = key & 63;
      s = `rgb(${r},${g << 2},${b << 2})`;
      if (colorCssCache.size < 4096) colorCssCache.set(key, s);
    }
    return s;
  }

  // Pre-allocated glow pass buffer (only brightest highlights + eye shimmer)
  const glowChar = new Uint8Array(MAX_N);
  const glowX    = new Float32Array(MAX_N);
  const glowY    = new Float32Array(MAX_N);
  const glowAlpha = new Float32Array(MAX_N);
  let glowCnt = 0;

  // =========================================================================
  // 1. VIEWPORT & CAMERA SYSTEM (Phase 2 Cinematic Face Zoom + Responsive Fit)
  // =========================================================================
  let vw = window.innerWidth;
  let vh = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const camera = {
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    baseScale: 1,
    baseOffsetX: 0,
    baseOffsetY: 0,
    zoomProgress: 0,
    countdownCenterX: 0,

    resize() {
      vw = window.innerWidth;
      vh = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      canvas.style.width = vw + 'px';
      canvas.style.height = vh + 'px';

      glowCanvas.width = Math.max(1, Math.round(vw * 0.28));
      glowCanvas.height = Math.max(1, Math.round(vh * 0.28));

      // Compute seamless full-screen base framing:
      const aspect = vw / Math.max(1, vh);
      if (DATA.layout === 'portrait') {
        this.baseScale = Math.min(vw / SRC_W, (vh * 0.98) / SRC_H);
        const drawnW = SRC_W * this.baseScale;
        // Anchor flush to the right edge on widescreen so the cropped right border blends into the bezel
        this.baseOffsetX = vw > drawnW ? vw - (SRC_W - 6) * this.baseScale : (vw - drawnW) * 0.5;
        this.baseOffsetY = vh - SRC_H * this.baseScale;
      } else if (aspect >= 1.28) {
        const sH = vh / SRC_H;
        const sW = vw / SRC_W;
        this.baseScale = Math.max(sH, sW);
        // Ensure active portrait width (x: 290..1024) always fits horizontally
        const activeWidth = (SRC_W - 285) * this.baseScale;
        if (activeWidth > vw * 0.96) {
          this.baseScale = (vw * 0.96) / (SRC_W - 285);
        }
        this.baseOffsetX = vw - SRC_W * this.baseScale;
        this.baseOffsetY = vh - SRC_H * this.baseScale;
      } else {
        // Narrow / tall screens: frame the active portrait cleanly
        this.baseScale = Math.min(vw / (SRC_W - 270), vh / SRC_H);
        this.baseOffsetX = vw - SRC_W * this.baseScale;
        this.baseOffsetY = (vh - SRC_H * this.baseScale) * 0.5;
      }

      // Compute horizontal center of the empty space on the left once main portrait zooms in
      const mainP = PORTRAITS[0];
      const mainScale0 = Math.min(vw / mainP.srcW, (vh * 0.98) / mainP.srcH);
      const desiredCloseHeight = mainP.layout === 'portrait' ? 580 : 325;
      const desiredCloseWidth  = mainP.layout === 'portrait' ? 540 : 465;
      const closeScale = Math.min(vh / desiredCloseHeight, vw / desiredCloseWidth);
      const settledScale = Math.max(mainScale0 * 1.48, Math.min(mainScale0 * 2.12, closeScale));
      const focusX = mainP.layout === 'portrait' ? mainP.faceCenter[0] * mainP.srcW : mainP.faceCenter[0] * mainP.srcW - 14;
      let settledOffsetX = vw * (mainP.layout === 'portrait' ? 0.50 : 0.515) - focusX * settledScale;
      if (mainP.layout === 'portrait') {
        settledOffsetX = Math.max(settledOffsetX, vw - (mainP.srcW - 6) * settledScale);
      }
      const leftSubjectPx = mainP.layout === 'portrait' ? 98 : 295;
      const leftEdgeScreenX = Math.max(0, settledOffsetX + leftSubjectPx * settledScale);
      this.countdownCenterX = leftEdgeScreenX * 0.5;
      if (countdownPanel && countdownPanel.style && vw > 820) {
        countdownPanel.style.setProperty('--cd-x', `${this.countdownCenterX.toFixed(1)}px`);
      }
    },

    update(elapsed) {
      // Slideshow portraits reveal full-frame during morph/hold, then smoothly zoom into the highlight
      if (activePortrait.layout === 'slide') {
        const SLIDE_HOLD_END = 2.00;
        const SLIDE_ZOOM_END = 4.95;
        const szp = smootherstep(SLIDE_HOLD_END, SLIDE_ZOOM_END, slideAge);
        const postSlideZoom = smoothstep(SLIDE_ZOOM_END, SLIDE_ZOOM_END + 1.8, slideAge);
        const breathZoom = postSlideZoom * Math.sin(elapsed * 0.34) * 0.016;
        const breathPanX = postSlideZoom * Math.sin(elapsed * 0.23) * 3.2;
        const breathPanY = postSlideZoom * Math.cos(elapsed * 0.29) * 2.4;

        let baseS, baseOX, baseOY, closeS, closeOX, closeOY;
        const aspectS = SRC_H / Math.max(1, SRC_W);
        const highlightFracY = aspectS > 1.35 ? 0.54 : 0.66;
        const fx = clamp(FACE_CX, SRC_W * 0.34, SRC_W * 0.66);
        const fy = aspectS > 1.35
          ? clamp(FACE_CY + SRC_H * 0.08, SRC_H * 0.16, SRC_H * 0.40)
          : clamp(FACE_CY, SRC_H * 0.22, SRC_H * 0.52);
        const targetScreenYFrac = aspectS > 1.35 ? 0.40 : 0.47;

        if (vw > 820) {
          const leftZoneW = Math.max(300, this.countdownCenterX * 2.05);
          const availX0 = leftZoneW + 16;
          const availW = Math.max(240, vw - availX0);

          if (activePortrait.touchRight) {
            baseS = Math.min(availW / SRC_W, (vh * 0.96) / SRC_H);
            baseOX = vw - (SRC_W - 4) * baseS;
          } else {
            baseS = Math.min((availW * 0.92) / SRC_W, (vh * 0.94) / SRC_H);
            baseOX = availX0 + (availW - SRC_W * baseS) * 0.5;
          }
          baseOY = activePortrait.touchBottom
            ? vh - SRC_H * baseS
            : (vh - SRC_H * baseS) * 0.52;

          const desiredCloseH = SRC_H * highlightFracY;
          const desiredCloseW = activePortrait.touchRight ? SRC_W * 0.96 : SRC_W * 0.94;
          const rawCloseS = Math.min(vh / desiredCloseH, availW / desiredCloseW);
          closeS = Math.max(baseS * 1.24, Math.min(baseS * 2.05, rawCloseS));
          if (activePortrait.touchRight) {
            closeS = Math.min(closeS, (availW + 36) / SRC_W);
            closeOX = vw - (SRC_W - 4) * closeS;
          } else {
            const fitW = SRC_W * closeS;
            if (fitW <= availW) {
              closeOX = clamp(availX0 + availW * 0.5 - fx * closeS, availX0, vw - fitW);
            } else {
              closeOX = availX0 + (availW - fitW) * 0.5;
            }
          }

          closeOY = vh * targetScreenYFrac - fy * closeS;
          if (SRC_H * closeS >= vh) {
            closeOY = clamp(closeOY, vh - SRC_H * closeS, 20);
          } else if (activePortrait.touchBottom) {
            closeOY = vh - SRC_H * closeS;
          } else {
            closeOY = (vh - SRC_H * closeS) * 0.5;
          }
        } else {
          const topSafe = Math.min(190, vh * 0.25);
          const availH = Math.max(260, vh - topSafe);
          baseS = Math.min((vw * 0.94) / SRC_W, availH / SRC_H);
          baseOX = (vw - SRC_W * baseS) * 0.5;
          baseOY = activePortrait.touchBottom
            ? vh - SRC_H * baseS
            : topSafe + (availH - SRC_H * baseS) * 0.5;

          const rawCloseS = Math.min((vw * 1.08) / SRC_W, availH / (SRC_H * highlightFracY));
          closeS = Math.max(baseS * 1.22, Math.min(baseS * 1.85, rawCloseS));
          const fitW = SRC_W * closeS;
          closeOX = fitW <= vw
            ? (vw - fitW) * 0.5
            : clamp(vw * 0.5 - fx * closeS, vw - fitW, 0);

          closeOY = topSafe + availH * targetScreenYFrac - fy * closeS;
          if (SRC_H * closeS >= availH) {
            closeOY = clamp(closeOY, vh - SRC_H * closeS, topSafe);
          } else if (activePortrait.touchBottom) {
            closeOY = vh - SRC_H * closeS;
          }
        }

        const curS = baseS + (closeS - baseS) * szp;
        const finalS = curS * (1 + breathZoom);
        this.scale = finalS;
        this.offsetX = baseOX + (closeOX - baseOX) * szp + (activePortrait.touchRight ? 0 : breathPanX);
        this.offsetY = baseOY + (closeOY - baseOY) * szp + (activePortrait.touchBottom ? 0 : breathPanY);
        this.zoomProgress = szp;
        return;
      }

      // Phase 2: Smooth cinematic face zoom from 7.0s to 10.4s for the main portrait
      const zp = smootherstep(REVEAL_END, ZOOM_END, elapsed);
      this.zoomProgress = zp;

      // Target close-up framing: eyes, bindi, nose, smile, upper hand & flowing side hair
      const desiredCloseHeight = DATA.layout === 'portrait' ? 580 : 325;
      const desiredCloseWidth  = DATA.layout === 'portrait' ? 540 : 465;
      const closeScale = Math.min(vh / desiredCloseHeight, vw / desiredCloseWidth);
      const targetScale = Math.max(this.baseScale * 1.48, Math.min(this.baseScale * 2.12, closeScale));

      // Subtle living micro-breathing drift after zoom settles (never resets to black)
      const postZoom = smoothstep(ZOOM_END, ZOOM_END + 2.5, elapsed);
      const breathZoom = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.34) * 0.022);
      const breathPanX = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.23) * 4.5);
      const breathPanY = postZoom * (Math.cos((elapsed - ZOOM_END) * 0.29) * 3.0);

      // Focus point in portrait coordinates: eyes/bindi/nose/smile slightly centered
      const focusX = (DATA.layout === 'portrait' ? FACE_CX : FACE_CX - 14) + breathPanX;
      const focusY = (DATA.layout === 'portrait' ? FACE_CY : FACE_CY + 6) + breathPanY;

      const curScale = this.baseScale + (targetScale - this.baseScale) * zp;
      const finalScale = curScale * (1 + breathZoom);

      let closeOffsetX = vw * (DATA.layout === 'portrait' ? 0.50 : 0.515) - focusX * finalScale;
      if (DATA.layout === 'portrait') {
        // Keep the right portrait edge anchored at or past the right screen edge during/after zoom
        closeOffsetX = Math.max(closeOffsetX, vw - (SRC_W - 6) * finalScale);
      }
      const closeOffsetY = vh * 0.495 - focusY * finalScale;

      // Smoothly interpolate full-portrait anchor to face-centered close-up anchor
      const baseXScaled = vw - SRC_W * finalScale;
      const baseYScaled = this.baseOffsetY + (this.baseScale - finalScale) * (SRC_H * 0.5);

      // Exact match at zp = 0
      const startOX = this.baseOffsetX;
      const startOY = this.baseOffsetY;

      this.scale = finalScale;
      this.offsetX = startOX + (closeOffsetX - startOX) * zp;
      this.offsetY = startOY + (closeOffsetY - startOY) * zp;
      void baseXScaled;
      void baseYScaled;
    },

    screenToPortraitX(sx) {
      return (sx - this.offsetX) / this.scale;
    },

    screenToPortraitY(sy) {
      return (sy - this.offsetY) / this.scale;
    }
  };

  // =========================================================================
  // 2. FALLING AMBIENT DIGITAL DUST (Phase 1 Top-to-Bottom Materialization)
  // =========================================================================
  const INTRO_PARTICLES = 135;
  const introP = Array.from({ length: INTRO_PARTICLES }, (_, k) => ({
    x: hash01(k * 9.1) * SRC_W,
    y: -hash01(k * 5.7) * 380,
    speed: (90 + hash01(k * 3.3) * 155) * (SRC_H > 800 ? 1.55 : 1.0),
    swayAmp: 3 + hash01(k * 7.9) * 8,
    swayFreq: 1.2 + hash01(k * 2.1) * 1.8,
    phase: hash01(k * 13.7) * Math.PI * 2,
    glyphIdx: 1 + Math.floor(hash01(k * 17.3) * 5),
    lum: 75 + Math.floor(hash01(k * 19.1) * 115),
  }));

  // =========================================================================
  // 3. INDEPENDENT LAYER 1: CONTINUOUS FLOWING HAIR + STRAY DRIFT PARTICLES
  // =========================================================================
  const STRAY_COUNT = 54;
  const strayParticles = [];
  function rebuildStrayParticles() {
    strayParticles.length = 0;
    if (hairEdgeIndices.length > 0) {
      for (let k = 0; k < STRAY_COUNT; k++) {
        const homeIdx = hairEdgeIndices[Math.floor(hash01(k * 11.7 + 3.1) * hairEdgeIndices.length)];
        strayParticles.push({
          homeIdx,
          phase: hash01(k * 6.3 + 1.9) * 14.0,
          period: 4.8 + hash01(k * 8.9) * 4.4,
          driftX: (baseX[homeIdx] < SRC_W * 0.5 ? -1 : 1) * (16 + hash01(k * 4.7) * 38),
          driftY: -8 + hash01(k * 15.1) * 34,
          curlFreq: 1.4 + hash01(k * 3.9) * 1.6,
          glyphIdx: 1 + Math.floor(hash01(k * 19.3) * 6),
        });
      }
    }
  }
  rebuildStrayParticles();

  // Smooth organic invisible-breeze gust envelope (runs continuously forever)
  function computeWindState(t) {
    // Layered slow harmonic gusts so wind swells & softens organically, never mechanical
    const gust = 0.72
      + 0.28 * Math.sin(t * 0.41)
      + 0.18 * Math.sin(t * 0.73 + 1.4)
      + 0.12 * Math.cos(t * 0.19 - 0.8);
    const crossDraft = Math.sin(t * 0.33 + 0.6) * 0.55 + Math.cos(t * 0.58) * 0.3;
    return { gust, crossDraft };
  }

  // =========================================================================
  // 4. INDEPENDENT LAYER 2: REALISTIC ASCII EYES (BLINKING + GAZE TRACKING)
  // =========================================================================
  const eyeSystem = {
    blink: 0,               // 0 = fully open, 1 = fully closed
    blinkState: 'idle',     // 'idle' | 'closing' | 'hold' | 'opening'
    blinkTimer: 0,
    nextBlinkIn: 6.25,      // First natural blink right near end of 2-second reveal!
    doubleBlinkPending: false,
    forcedBlink: null,      // Optional inspection override

    gazeX: 0,               // Normalized horizontal iris shift [-0.28 .. 0.28]
    gazeY: 0,               // Normalized vertical iris shift [-0.18 .. 0.18]
    targetGazeX: 0,
    targetGazeY: 0,
    idleSaccadeTimer: 2.2,
    idleTargetX: 0,
    idleTargetY: 0,
    shimmerPulse: 0,

    update(dt, elapsed, cursor) {
      // 1) Irregular natural blinking state machine
      if (this.forcedBlink !== null) {
        this.blink = this.forcedBlink;
      } else if (elapsed > 4.6) {
        if (this.blinkState === 'idle') {
          this.nextBlinkIn -= dt;
          if (this.nextBlinkIn <= 0) {
            this.blinkState = 'closing';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'closing') {
          const closeDur = 0.078;
          this.blinkTimer += dt;
          const p = clamp(this.blinkTimer / closeDur, 0, 1);
          // Natural smooth ease-in acceleration of upper eyelid
          this.blink = p * p * (2.2 - 1.2 * p);
          if (p >= 1) {
            this.blink = 1;
            this.blinkState = 'hold';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'hold') {
          const holdDur = 0.036;
          this.blinkTimer += dt;
          this.blink = 1;
          if (this.blinkTimer >= holdDur) {
            this.blinkState = 'opening';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'opening') {
          const openDur = 0.145;
          this.blinkTimer += dt;
          const p = clamp(this.blinkTimer / openDur, 0, 1);
          // Smooth silky reopen ease-out
          const inv = 1 - p;
          this.blink = inv * inv * inv;
          if (p >= 1) {
            this.blink = 0;
            this.blinkState = 'idle';
            if (this.doubleBlinkPending) {
              this.doubleBlinkPending = false;
              this.nextBlinkIn = 0.19 + Math.random() * 0.11;
            } else {
              // Natural irregular human blink interval (2.7s – 6.4s)
              this.nextBlinkIn = 2.7 + Math.random() * 3.7;
              this.doubleBlinkPending = Math.random() < 0.17;
            }
          }
        }
      }

      // 2) Subtle eye tracking (follows cursor naturally, plus calm micro-movements when idle)
      const gazeScale = DATA.eyes.gazeScale ?? 1.0;
      this.idleSaccadeTimer -= dt;
      if (this.idleSaccadeTimer <= 0) {
        this.idleSaccadeTimer = 2.2 + Math.random() * 3.6;
        // Very subtle contemplative idle glance
        this.idleTargetX = (Math.random() - 0.5) * 0.14 * gazeScale;
        this.idleTargetY = (Math.random() - 0.5) * 0.08 * gazeScale;
      }

      const cursorActiveWeight = cursor.active ? clamp(1 - cursor.idleTime / 4.5, 0, 1) : 0;
      if (cursorActiveWeight > 0.02 && elapsed > 4.2) {
        const dx = cursor.px - EYE_MID_X;
        const dy = cursor.py - EYE_MID_Y;
        // Soft atan curve so nearby cursor tracking feels fluid and distant cursor stays natural
        const cx = Math.atan(dx / 155) * (2 / Math.PI) * 0.27 * gazeScale;
        const cy = Math.atan(dy / 135) * (2 / Math.PI) * 0.17 * gazeScale;
        this.targetGazeX = cx * cursorActiveWeight + this.idleTargetX * (1 - cursorActiveWeight);
        this.targetGazeY = cy * cursorActiveWeight + this.idleTargetY * (1 - cursorActiveWeight);
      } else {
        this.targetGazeX = this.idleTargetX;
        this.targetGazeY = this.idleTargetY;
      }

      // Smooth organic eye-muscle damping
      const lerpRate = 1 - Math.exp(-dt * 5.8);
      this.gazeX += (this.targetGazeX - this.gazeX) * lerpRate;
      this.gazeY += (this.targetGazeY - this.gazeY) * lerpRate;

      // Delicate white shimmer around the eyes
      this.shimmerPulse = 0.5 + 0.5 * Math.sin(elapsed * 2.15) * Math.cos(elapsed * 0.87 + 0.5);
    },

    // Compute live ASCII luminance & glyph index for an eye cell purely via ASCII structure
    evaluateEyeCell(i, origLum) {
      const u = eyeU[i];
      const v = eyeV[i];
      const b = this.blink;

      // Curved almond eyelid sweep boundaries (gently curved downward crescent at closed)
      const lidStart = DATA.eyes.lidStart ?? -1.06;
      const lidSpan  = DATA.eyes.lidSpan ?? 1.76;
      const lidTop = b <= 0.03 ? -1.25 : lidStart + b * lidSpan; // sweeps smoothly top -> lower-middle crescent
      const lidBot =  1.06 - b * 0.18; // subtle natural lower-lid rise

      // Smooth rounded eyelid dome shading: brighter at center-lower dome, softly shaded at corners & upper crease
      const dome = Math.cos(u * 1.25) * 34 + Math.sin((v + 0.55) * 1.25) * 24;
      const creaseShadow = smoothstep(-0.35, -1.0, v) * 36;
      const microTex = (seedA[i] - 0.5) * 14;
      const lidBase = DATA.layout === 'portrait' ? 140 : 154;
      const lidSkinLum = clamp(lidBase + dome - creaseShadow + microTex, 68, 212);

      // 1) Covered by descending upper eyelid
      if (v < lidTop - 0.19) {
        return { lum: lidSkinLum, shimmer: 0, isLidSkin: true };
      }

      // 2) Graceful dark eyelash crescent along the moving eyelid edge
      if (b > 0.05 && v <= lidTop + 0.18) {
        const edgeDist = Math.abs(v - lidTop) / 0.185;
        // Crisp dark lash arc that preserves the natural almond eye curve when closed
        const lashLum = 8 + edgeDist * edgeDist * 42;
        return { lum: lashLum, shimmer: 0, isLidSkin: false };
      }

      // 3) Subtle lower lid rise during full blink
      if (b > 0.18 && v > lidBot) {
        return { lum: clamp(lidSkinLum * 0.90, 58, 185), shimmer: 0, isLidSkin: true };
      }

      // 4) Open eye region: original eye ASCII + smooth cursor-tracked iris/catchlight shift
      let lum = origLum;
      const gx = this.gazeX;
      const gy = this.gazeY;

      // Resting iris center in normalized almond coords
      const restU = DATA.eyes.restU ?? -0.05;
      const restV = DATA.eyes.restV ?? -0.04;
      const irisRU = 0.42;
      const irisRV = 0.66;

      const dRest = Math.hypot((u - restU) / irisRU, (v - restV) / irisRV);
      const dNew  = Math.hypot((u - (restU + gx)) / irisRU, (v - (restV + gy)) / irisRV);

      const mRest = 1 - smoothstep(0.55, 1.15, dRest);
      const mNew  = 1 - smoothstep(0.55, 1.15, dNew);

      // Transfer iris darkness cleanly from resting position to live gaze position
      // (At gx=0, gy=0 -> mRest === mNew, preserving the reference eye 100% identically!)
      const deltaIris = mNew - mRest;
      lum -= deltaIris * 128;

      // Subtle sclera luminance balance where iris vacated
      if (deltaIris < -0.08) {
        lum = Math.max(lum, 138 + (-deltaIris) * 58);
      }

      // Delicate specular white catchlight moving softly with her iris
      const catchU = restU + gx + (DATA.layout === 'portrait' ? 0.10 : 0.18);
      const catchV = restV + gy + (DATA.layout === 'portrait' ? -0.06 : -0.22);
      const dCatch = Math.hypot((u - catchU) / 0.25, (v - catchV) / 0.36);
      const catchScale = DATA.layout === 'portrait' ? 0.45 : 1.0;
      const catchAmt = (1 - smoothstep(0.0, 1.0, dCatch)) * (1 - b) * catchScale;

      // Delicate white shimmer along eye catchlight & inner eye highlight
      const shimmerStrength = catchAmt * (0.72 + 0.28 * this.shimmerPulse);
      lum += catchAmt * (64 + 28 * this.shimmerPulse);

      // Soft upper-lid ambient shadow when eyelid is partially closing
      if (b > 0.05) {
        const shadowNearLid = 1 - smoothstep(0.18, 0.56, v - lidTop);
        lum *= (1 - shadowNearLid * 0.35 * b);
      }

      return { lum: clamp(lum, 0, 255), shimmer: shimmerStrength, isLidSkin: false };
    }
  };

  // =========================================================================
  // 5. INDEPENDENT LAYER 5: INTERACTIVE CURSOR + RIPPLE WAVES
  // =========================================================================
  const MAX_RIPPLES = 8;
  const ripples = [];

  const cursor = {
    sx: -9999,
    sy: -9999,
    px: -9999,
    py: -9999,
    prevPx: -9999,
    prevPy: -9999,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    idleTime: 10,
    rippleCooldown: 0,

    onMove(clientX, clientY) {
      this.sx = clientX;
      this.sy = clientY;
      this.active = true;
      this.idleTime = 0;
    },

    onLeave() {
      this.active = false;
      this.vx = 0;
      this.vy = 0;
      this.speed = 0;
    },

    update(dt) {
      this.idleTime += dt;
      this.rippleCooldown = Math.max(0, this.rippleCooldown - dt);

      if (this.active) {
        const newPx = camera.screenToPortraitX(this.sx);
        const newPy = camera.screenToPortraitY(this.sy);
        if (this.prevPx < -5000) {
          this.prevPx = newPx;
          this.prevPy = newPy;
        }
        const rawVx = (newPx - this.prevPx) / Math.max(dt, 0.008);
        const rawVy = (newPy - this.prevPy) / Math.max(dt, 0.008);
        const damp = 1 - Math.exp(-dt * 12);
        this.vx += (clamp(rawVx, -900, 900) - this.vx) * damp;
        this.vy += (clamp(rawVy, -900, 900) - this.vy) * damp;
        this.speed = Math.hypot(this.vx, this.vy);
        this.px = newPx;
        this.py = newPy;
        this.prevPx = newPx;
        this.prevPy = newPy;

        // Spawn soft concentric ASCII ripple when cursor glides across portrait
        if (this.speed > 28 && this.rippleCooldown <= 0) {
          if (ripples.length >= MAX_RIPPLES) ripples.shift();
          ripples.push({
            x: newPx,
            y: newPy,
            radius: 10,
            maxRadius: 105 + Math.min(90, this.speed * 0.15),
            strength: Math.min(1.0, 0.42 + this.speed / 440),
            age: 0,
            life: 1.15,
          });
          this.rippleCooldown = 0.10;
        }
      } else {
        const decay = Math.exp(-dt * 7);
        this.vx *= decay;
        this.vy *= decay;
        this.speed *= decay;
        this.prevPx = -9999;
        this.prevPy = -9999;
      }

      // Advance active expanding ripple rings
      for (let r = ripples.length - 1; r >= 0; r--) {
        const rp = ripples[r];
        rp.age += dt;
        const p = rp.age / rp.life;
        if (p >= 1) {
          ripples.splice(r, 1);
        } else {
          // Ease-out expansion
          rp.radius = 10 + (rp.maxRadius - 10) * (1 - (1 - p) * (1 - p));
        }
      }
    }
  };

  window.addEventListener('pointermove', (e) => cursor.onMove(e.clientX, e.clientY), { passive: true });
  window.addEventListener('pointerdown', (e) => {
    cursor.onMove(e.clientX, e.clientY);
    if (ripples.length >= MAX_RIPPLES) ripples.shift();
    ripples.push({
      x: camera.screenToPortraitX(e.clientX),
      y: camera.screenToPortraitY(e.clientY),
      radius: 8,
      maxRadius: 155,
      strength: 1.0,
      age: 0,
      life: 1.1,
    });
  }, { passive: true });
  window.addEventListener('pointerleave', () => cursor.onLeave(), { passive: true });
  window.addEventListener('blur', () => cursor.onLeave(), { passive: true });

  // =========================================================================
  // 6. DEC 12 NIGHT SKY CONSTELLATIONS + HIDDEN MEMORY STARS
  // =========================================================================
  const starWhisperEl = document.getElementById('star-whisper');
  const bloomToggleBtn = document.getElementById('bloom-toggle');

  // Authentic mid-December northern midnight constellations (normalized to left sky region)
  const CONSTELLATIONS = [
    {
      name: 'Orion',
      // Betelgeuse, Bellatrix, Belt (Alnitak, Alnilam, Mintaka), Saiph, Rigel
      stars: [
        [0.42, 0.36, 1.5], [0.58, 0.38, 1.2],
        [0.46, 0.49, 1.1], [0.50, 0.48, 1.15], [0.54, 0.47, 1.1],
        [0.44, 0.62, 1.0], [0.60, 0.60, 1.45],
      ],
      edges: [[0,1],[0,2],[1,4],[2,3],[3,4],[2,5],[4,6],[5,6]],
    },
    {
      name: 'Cassiopeia',
      stars: [
        [0.14, 0.12, 1.1], [0.22, 0.17, 1.15], [0.30, 0.13, 1.2],
        [0.37, 0.19, 1.1], [0.46, 0.14, 1.1],
      ],
      edges: [[0,1],[1,2],[2,3],[3,4]],
    },
    {
      name: 'Taurus',
      stars: [
        [0.74, 0.18, 1.4], [0.68, 0.15, 0.9], [0.64, 0.12, 0.9],
        [0.71, 0.22, 0.9], [0.67, 0.25, 0.95], [0.83, 0.12, 1.05],
      ],
      edges: [[0,1],[1,2],[0,3],[3,4],[0,5]],
    },
    {
      name: 'Canis Major',
      // Sirius + major stars in lower-left sky
      stars: [
        [0.64, 0.77, 1.75], [0.55, 0.81, 1.05], [0.69, 0.86, 1.1],
        [0.62, 0.91, 1.15], [0.75, 0.92, 1.05],
      ],
      edges: [[0,1],[0,2],[2,3],[2,4],[3,4]],
    },
  ];

  // Faint deterministic background starfield across the entire dark sky
  const FIELD_STARS = Array.from({ length: 78 }, (_, k) => ({
    nx: hash01(k * 7.13 + 0.41),
    ny: hash01(k * 13.37 + 1.92),
    size: 0.55 + hash01(k * 3.91) * 0.95,
    phase: hash01(k * 19.7) * Math.PI * 2,
    freq: 0.9 + hash01(k * 5.3) * 1.9,
    alpha: 0.12 + hash01(k * 11.1) * 0.24,
  }));

  // 5 hidden golden memory stars placed in the left sky outside the central countdown band
  const MEMORY_STARS = [
    { rx: 0.24, ry: 0.14, phase: 0.2 },
    { rx: 0.72, ry: 0.20, phase: 1.5 },
    { rx: 0.44, ry: 0.29, phase: 2.8 },
    { rx: 0.30, ry: 0.74, phase: 4.1 },
    { rx: 0.74, ry: 0.83, phase: 5.3 },
  ];

  let activeWhisperIdx = -1;
  let whisperShowTimer = null;

  function updateMemoryWhisper(idx, sx, sy) {
    if (!starWhisperEl) return;
    const whispers = window.COUNTDOWN_CONFIG && Array.isArray(window.COUNTDOWN_CONFIG.starWhispers)
      ? window.COUNTDOWN_CONFIG.starWhispers
      : null;
    if (idx < 0 || !whispers || !whispers[idx]) {
      if (activeWhisperIdx !== -1) {
        activeWhisperIdx = -1;
        starWhisperEl.classList.remove('is-shown');
        if (whisperShowTimer) clearTimeout(whisperShowTimer);
        whisperShowTimer = setTimeout(() => {
          if (activeWhisperIdx === -1) starWhisperEl.hidden = true;
        }, 280);
      }
      return;
    }
    if (whisperShowTimer) {
      clearTimeout(whisperShowTimer);
      whisperShowTimer = null;
    }
    if (activeWhisperIdx !== idx) {
      activeWhisperIdx = idx;
      starWhisperEl.textContent = whispers[idx];
      starWhisperEl.hidden = false;
      const tipX = clamp(sx + 16, 14, Math.max(14, vw - 275));
      const tipY = clamp(sy - 20, 14, Math.max(14, vh - 80));
      starWhisperEl.style.left = `${tipX.toFixed(0)}px`;
      starWhisperEl.style.top = `${tipY.toFixed(0)}px`;
      starWhisperEl.classList.add('is-shown');
    }
  }

  function renderNightSky(elapsed) {
    if (typeof ctx.beginPath !== 'function') return;
    const skyAlpha = smoothstep(ZOOM_END - 0.6, ZOOM_END + 1.8, elapsed);
    if (skyAlpha <= 0.01) return;

    // Span the left dark sky up to the zoomed portrait edge (or full width on narrow mobile)
    const skyWidth = vw > 820 ? Math.max(280, camera.countdownCenterX * 2.05) : vw;

    // 1) Faint ambient field stars
    for (let k = 0; k < FIELD_STARS.length; k++) {
      const st = FIELD_STARS[k];
      const sx = st.nx * vw;
      const sy = st.ny * vh;
      const tw = 0.6 + 0.4 * Math.sin(elapsed * st.freq + st.phase);
      const a = st.alpha * tw * skyAlpha;
      ctx.fillStyle = `rgba(215, 226, 248, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, st.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2) Dec 12 constellations in the left sky (brighten softly on nearby cursor)
    for (let c = 0; c < CONSTELLATIONS.length; c++) {
      const con = CONSTELLATIONS[c];
      let minDist = 9999;
      if (cursor.active) {
        for (let s = 0; s < con.stars.length; s++) {
          const sx = con.stars[s][0] * skyWidth;
          const sy = con.stars[s][1] * vh;
          const d = Math.hypot(cursor.sx - sx, cursor.sy - sy);
          if (d < minDist) minDist = d;
        }
      }
      const hoverBoost = cursor.active ? (1 - smoothstep(35, 165, minDist)) : 0;
      const lineAlpha = (0.075 + hoverBoost * 0.22) * skyAlpha;
      const starAlpha = (0.28 + hoverBoost * 0.45) * skyAlpha;

      ctx.strokeStyle = `rgba(198, 214, 242, ${lineAlpha.toFixed(3)})`;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      for (let e = 0; e < con.edges.length; e++) {
        const [aIdx, bIdx] = con.edges[e];
        const a = con.stars[aIdx];
        const b = con.stars[bIdx];
        ctx.moveTo(a[0] * skyWidth, a[1] * vh);
        ctx.lineTo(b[0] * skyWidth, b[1] * vh);
      }
      ctx.stroke();

      for (let s = 0; s < con.stars.length; s++) {
        const st = con.stars[s];
        const sx = st[0] * skyWidth;
        const sy = st[1] * vh;
        const tw = 0.72 + 0.28 * Math.sin(elapsed * 1.4 + s * 1.7 + c);
        ctx.fillStyle = `rgba(230, 238, 255, ${(starAlpha * tw).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, st[2] * (1 + hoverBoost * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3) 5 Hidden golden memory stars (hover/tap reveals floating memory whisper)
    let hoveredStar = -1;
    let hoveredX = 0;
    let hoveredY = 0;
    if (elapsed >= ZOOM_END) {
      for (let m = 0; m < MEMORY_STARS.length; m++) {
        const ms = MEMORY_STARS[m];
        const sx = (vw > 820 ? ms.rx * skyWidth : (0.14 + ms.rx * 0.72) * vw);
        const sy = (vw > 820 ? ms.ry * vh : (0.22 + (m % 2) * 0.08 + ms.ry * 0.45) * vh);
        const d = cursor.active ? Math.hypot(cursor.sx - sx, cursor.sy - sy) : 9999;
        const near = d < 30;
        if (near && hoveredStar === -1) {
          hoveredStar = m;
          hoveredX = sx;
          hoveredY = sy;
        }
        const tw = 0.62 + 0.38 * Math.sin(elapsed * 2.1 + ms.phase);
        const glowA = (near ? 0.95 : 0.52 * tw) * skyAlpha;
        const r = near ? 4.4 : 2.8;

        // Soft champagne-gold halo
        ctx.fillStyle = `rgba(245, 206, 146, ${(glowA * (near ? 0.32 : 0.16)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, r * 2.4, 0, Math.PI * 2);
        ctx.fill();

        // Crisp 4-point star glint
        ctx.fillStyle = `rgba(252, 232, 192, ${glowA.toFixed(3)})`;
        ctx.beginPath();
        for (let p = 0; p < 8; p++) {
          const ang = (p * Math.PI) / 4;
          const rad = p % 2 === 0 ? r * 1.45 : r * 0.32;
          const px = sx + Math.cos(ang) * rad;
          const py = sy + Math.sin(ang) * rad;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
      updateMemoryWhisper(hoveredStar, hoveredX, hoveredY);
    }
  }

  // =========================================================================
  // 7. FULL-COLOR PORTRAIT BLOOM FINALE
  // =========================================================================
  const bloomState = {
    active: false,
    waveActive: false,
    waveRadius: 0,
    originX: FACE_CX,
    originY: FACE_CY,
    maxDist: Math.hypot(SRC_W, SRC_H),
  };

  function syncBloomButton() {
    if (!bloomToggleBtn) return;
    bloomToggleBtn.classList.toggle('is-active', bloomState.active);
    bloomToggleBtn.setAttribute('aria-pressed', bloomState.active ? 'true' : 'false');
    bloomToggleBtn.textContent = bloomState.active ? '✦ silver' : '✦ color';
  }

  function setBloom(nextActive, originPx, originPy) {
    if (!hasColorData) return;
    bloomState.active = nextActive;
    bloomState.waveActive = true;
    bloomState.waveRadius = 0;
    bloomState.originX = typeof originPx === 'number' ? originPx : FACE_CX;
    bloomState.originY = typeof originPy === 'number' ? originPy : FACE_CY;
    syncBloomButton();
  }

  window.addEventListener('dblclick', (e) => {
    if (e.target && e.target.closest && (e.target.closest('#reasons-nav') || e.target.closest('#bloom-toggle'))) {
      return;
    }
    setBloom(!bloomState.active, camera.screenToPortraitX(e.clientX), camera.screenToPortraitY(e.clientY));
  });

  window.addEventListener('portrait:bloom', (e) => {
    const desired = e && e.detail && typeof e.detail.active === 'boolean' ? e.detail.active : true;
    setBloom(desired, FACE_CX, FACE_CY);
  });

  if (bloomToggleBtn) {
    bloomToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setBloom(!bloomState.active, FACE_CX, FACE_CY);
    });
  }

  function switchPortrait(targetIdx) {
    const safeIdx = clamp(Math.round(targetIdx) || 0, 0, PORTRAITS.length - 1);
    if (safeIdx === activePortraitIdx) return;

    const prevN = N;
    morphPrevN = prevN;
    for (let i = 0; i < prevN; i++) {
      morphFromX[i] = lastSX[i];
      morphFromY[i] = lastSY[i];
      morphFromLum[i] = lastLum[i];
      morphFromChar[i] = lastChar[i];
    }

    activePortraitIdx = safeIdx;
    loadPortraitData(PORTRAITS[safeIdx], true);
    rebuildStrayParticles();

    for (let i = prevN; i < N; i++) {
      const srcIdx = prevN > 0 ? Math.min(prevN - 1, Math.floor((i / N) * prevN)) : 0;
      morphFromX[i] = morphFromX[srcIdx];
      morphFromY[i] = morphFromY[srcIdx];
      morphFromLum[i] = morphFromLum[srcIdx];
      morphFromChar[i] = morphFromChar[srcIdx];
    }

    for (let i = 0; i < N; i++) {
      colorReveal[i] = bloomState.active ? 1.0 : 0.0;
    }

    bloomState.maxDist = Math.hypot(SRC_W, SRC_H);
    bloomState.originX = FACE_CX;
    bloomState.originY = FACE_CY;
    slideAge = 0;
    morphActive = true;
    morphProgress = 0;
  }

  window.addEventListener('portrait:select', (e) => {
    const idx = e && e.detail && typeof e.detail.index === 'number' ? e.detail.index : 0;
    switchPortrait(idx);
  });

  // =========================================================================
  // MAIN SIMULATION & RENDER LOOP (60 FPS)
  // =========================================================================
  const countdownPanel = document.getElementById('countdown-panel');
  let countdownShown = false;

  camera.resize();
  window.addEventListener('resize', () => camera.resize());

  let startTime = performance.now();
  let lastTime = startTime;
  let manualElapsed = null;
  let slideAge = 0;

  function renderFrame(now) {
    const rawDt = (now - lastTime) * 0.001;
    const dt = clamp(rawDt, 0.001, 0.05);
    lastTime = now;
    slideAge += dt;

    const elapsed = manualElapsed !== null ? manualElapsed : (now - startTime) * 0.001;

    // Reveal the left-side countdown & subtle controls only after the Phase 2 zoom-in completes
    const shouldShowCountdown = elapsed >= ZOOM_END;
    if (shouldShowCountdown !== countdownShown) {
      countdownShown = shouldShowCountdown;
      if (countdownPanel && countdownPanel.classList) {
        countdownPanel.classList.toggle('is-visible', shouldShowCountdown);
      }
      if (bloomToggleBtn && bloomToggleBtn.classList && hasColorData) {
        bloomToggleBtn.classList.toggle('is-ready', shouldShowCountdown);
      }
    }

    // Advance full-color bloom radial wave
    if (bloomState.waveActive) {
      bloomState.waveRadius += dt * 420;
      if (bloomState.waveRadius >= bloomState.maxDist + 140) {
        bloomState.waveActive = false;
      }
    }

    // Advance stardust morph transition between portraits
    let morphMp = 1.0;
    let morphScatter = 0.0;
    if (morphActive) {
      morphProgress += dt / MORPH_DUR;
      if (morphProgress >= 1.0) {
        morphProgress = 1.0;
        morphActive = false;
      } else {
        morphMp = smootherstep(0, 1, morphProgress);
        morphScatter = Math.sin(morphProgress * Math.PI);
      }
    }

    // Update independent top-level systems
    camera.update(elapsed);
    cursor.update(dt);
    eyeSystem.update(dt, elapsed, cursor);

    const wind = computeWindState(elapsed);
    // Smoothly ramp hair breeze from gentle whisper during assembly to full continuous flow
    const hairFlowStrength = smoothstep(0.6, 5.4, elapsed);
    // Subtle living breathing cycle (Layer 3: Face / Hand / Body)
    const liveRamp = smoothstep(3.8, 6.2, elapsed);
    const breathPhase = elapsed * 1.15; // ~5.46s calm human breath
    const bodyBreathY = Math.sin(breathPhase) * 0.72 * liveRamp;
    const handBreathY = Math.sin(breathPhase - 0.35) * 0.44 * liveRamp;
    const faceBreathY = Math.sin(breathPhase - 0.55) * 0.28 * liveRamp;
    const faceBreathX = Math.sin(elapsed * 0.42) * 0.16 * liveRamp;

    // Reset per-frame draw buckets
    bucketCnt.fill(0);
    colorCnt = 0;
    glowCnt = 0;

    const scale = camera.scale;
    const offX = camera.offsetX;
    const offY = camera.offsetY;
    const interactRamp = smoothstep(2.5, 5.2, elapsed);
    const curRadius = 104;
    const curRadiusSq = curRadius * curRadius;
    const cursorColorFreshness = cursor.active ? clamp(1 - Math.max(0, cursor.idleTime - 0.35) / 1.25, 0, 1) : 0;
    const colorRiseRate = 1 - Math.exp(-dt * 14.0);
    const colorFadeDecay = Math.exp(-dt * 1.55);

    // Spring constants for smooth character scatter & return
    const springK = 28.0;
    const damping = Math.exp(-dt * 7.8);

    // -----------------------------------------------------------------------
    // PER-CELL INDEPENDENT LAYER EVALUATION
    // -----------------------------------------------------------------------
    for (let i = 0; i < N; i++) {
      const tSpawn = spawnTime[i];
      if (elapsed < tSpawn) continue;

      const reg = regionArr[i];
      const bx = baseX[i];
      const by = baseY[i];
      const tLock = lockTime[i];

      let px = bx;
      let py = by;
      let lum = baseLum[i];
      let charIdx = baseIdx[i];
      let extraGlow = 0;

      // ---- PHASE 1: PORTRAIT MATERIALIZATION ----
      let matAlpha = 1.0;
      if (elapsed < tLock) {
        const dur = tLock - tSpawn;
        const p = clamp((elapsed - tSpawn) / dur, 0, 1);
        const hold = floatHold[i];

        if (hold > 0 && p > 1 - hold) {
          // Gently float near target position before locking in
          const hp = (p - (1 - hold)) / hold;
          const hoverEase = 1 - smootherstep(0, 1, hp);
          px += Math.sin(elapsed * 9.5 + seedA[i] * 20) * 3.8 * hoverEase;
          py += Math.cos(elapsed * 7.5 + seedB[i] * 20) * 3.2 * hoverEase - 5.5 * hoverEase;
          matAlpha = 0.72 + 0.28 * hp;
        } else {
          const fp = hold > 0 ? p / (1 - hold) : p;
          // Smooth cubic deceleration fall from above
          const inv = 1 - fp;
          const fallEase = inv * inv * inv;
          py += fallStartY[i] * fallEase;
          px += fallDriftX[i] * fallEase + Math.sin(fp * Math.PI * 2 + seedA[i] * 6.28) * 5.0 * inv;
          matAlpha = smoothstep(0.0, 0.22, fp) * (0.45 + 0.55 * fp);
        }

        // Cycle subtly through delicate falling ASCII characters before settling
        if (p < 0.82) {
          const gStep = Math.floor(elapsed * 14 + seedB[i] * 10) % FALL_GLYPHS.length;
          charIdx = Math.min(RAMP_LEN - 1, Math.max(1, Math.round(1 + (gStep / FALL_GLYPHS.length) * Math.max(2, charIdx))));
        }
        lum = Math.max(lum, 150) * matAlpha;
      } else {
        // Brief silver arrival gleam right as the character locks into its home slot
        const sinceLock = elapsed - tLock;
        if (sinceLock < 0.42) {
          const gleam = (1 - sinceLock / 0.42);
          const g2 = gleam * gleam;
          lum = Math.min(255, lum + g2 * 65);
          extraGlow += g2 * 0.45;
        }
      }

      // ---- INDEPENDENT LAYER 1: CONTINUOUS FLOWING HAIR ----
      if (reg === R_HAIR) {
        const hw = hairWeight[i] * hairFlowStrength;
        const hs = hairStrand[i];
        const hz = hairZone[i];
        const strandPhase = hs * 0.78 + seedA[i] * 0.35;

        let waveX = 0;
        let waveY = 0;
        let waveCrest = 0;

        if (hz === 0) {
          // Crown hair: delicate anchored breeze sway
          const w1 = Math.sin(by * 0.022 - elapsed * 1.45 + strandPhase);
          waveX = w1 * 3.6 * hw * wind.gust;
          waveY = Math.cos(by * 0.022 - elapsed * 1.45 + strandPhase) * 1.2 * hw;
          waveCrest = w1;
        } else if (hz === 1) {
          // Long sweeping left cascade: rich traveling waves from top of head to ends
          const w1 = Math.sin(by * 0.0175 - elapsed * 1.85 + strandPhase);
          const w2 = Math.sin(by * 0.036  - elapsed * 2.95 + strandPhase * 1.65);
          const w3 = Math.sin(by * 0.0105 - elapsed * 1.02 + hs * 0.42);
          waveX = (w1 * 9.8 + w2 * 3.6 + w3 * 5.8 * wind.gust + wind.crossDraft * 3.2) * hw;
          waveY = (Math.cos(by * 0.0175 - elapsed * 1.85 + strandPhase) * 2.5 + w2 * 1.1) * hw;
          waveCrest = 0.65 * w1 + 0.35 * w2;
        } else if (hz === 2) {
          // Right cascade: independent frequency & breeze cadence
          const w1 = Math.sin(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9);
          const w2 = Math.sin(by * 0.039  - elapsed * 2.68 + strandPhase * 1.4);
          waveX = (w1 * 7.2 + w2 * 2.9 + wind.crossDraft * 2.4) * hw * wind.gust;
          waveY = Math.cos(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9) * 2.1 * hw;
          waveCrest = 0.65 * w1 + 0.35 * w2;
        } else {
          // Shoulder-level hair strands (hz === 3 left shoulder, hz === 4 right shoulder):
          // Move independently with shorter wavelength and organic curl flutter
          const dirSign = hz === 3 ? -1 : 1;
          const w1 = Math.sin(by * 0.027 - elapsed * 2.28 + strandPhase * 1.25 + dirSign * 0.9);
          const w2 = Math.cos(by * 0.048 - elapsed * 3.35 + seedB[i] * 6.28);
          waveX = (w1 * 6.6 + w2 * 2.6) * hw * wind.gust;
          waveY = (Math.cos(by * 0.027 - elapsed * 2.28 + strandPhase) * 2.4) * hw;
          waveCrest = 0.6 * w1 + 0.4 * w2;
        }

        px += waveX;
        py += waveY;

        // Subtle ASCII character rippling & silver sheen along traveling wave crests
        if (elapsed >= tLock && charIdx > 0) {
          const lumRipple = waveCrest * 26 * hw;
          lum = clamp(lum + lumRipple, 28, 255);
          const idxShift = Math.round(waveCrest * 1.65 * hw);
          charIdx = clamp(charIdx + idxShift, 1, RAMP_LEN - 1);
          if (waveCrest > 0.62 && lum > 155) {
            extraGlow += (waveCrest - 0.62) * 0.45 * hw;
          }
        }

      // ---- INDEPENDENT LAYER 2: REALISTIC ASCII EYES ----
      } else if (reg === R_EYE_L || reg === R_EYE_R) {
        px += faceBreathX;
        py += faceBreathY;
        if (elapsed >= tLock) {
          const res = eyeSystem.evaluateEyeCell(i, lum);
          lum = res.lum;
          if (lum < 14) {
            charIdx = 0;
          } else if (res.isLidSkin) {
            const lidStep = clamp(Math.floor(((lum - 48) / 172) * (LID_SKIN_RAMP.length - 1)), 0, LID_SKIN_RAMP.length - 1);
            charIdx = LID_SKIN_RAMP[lidStep];
          } else {
            charIdx = clamp(Math.floor(Math.pow(lum / 255, 0.92) * (RAMP_LEN - 1)), 1, RAMP_LEN - 1);
          }
          extraGlow += res.shimmer * 0.78;
        }

      // ---- INDEPENDENT LAYER 3: SUBTLE LIVING FACE / HAND / BODY ----
      } else if (reg === R_FACE || reg === R_BINDI) {
        px += faceBreathX;
        py += faceBreathY;
      } else if (reg === R_HAND) {
        px += faceBreathX * 0.55;
        py += handBreathY;
      } else if (reg === R_BODY) {
        py += bodyBreathY;
      }

      // ---- INDEPENDENT LAYER 4: GENTLE ASCII FLICKER & HIGHLIGHT SHIMMER ----
      if (elapsed >= tLock && charIdx > 0 && reg !== R_BINDI && reg !== R_EYE_L && reg !== R_EYE_R) {
        const flicker = Math.sin(elapsed * (1.8 + seedA[i] * 2.9) + seedB[i] * 62.8);
        // Subtle silver shimmer strongest on bright highlights
        const hiWeight = lum > 155 ? 1.0 : 0.42;
        lum = clamp(lum + flicker * 11 * hiWeight, 22, 255);
        // Occasional delicate 1-step ASCII glyph micro-shimmer on ~14% of highlight cells
        if (seedC[i] > 0.86 && lum > 135 && flicker > 0.82) {
          charIdx = clamp(charIdx + (seedA[i] > 0.5 ? 1 : -1), 1, RAMP_LEN - 1);
        }
      }

      // ---- INDEPENDENT LAYER 5: INTERACTIVE CURSOR DISPLACEMENT & RIPPLES ----
      let forceX = 0;
      let forceY = 0;
      let rippleGlint = 0;
      let targetColorReveal = 0;

      if (interactRamp > 0.01 && elapsed >= tLock) {
        // Region responsiveness: hair flows generously; core face/eyes stay gentle & recognizable
        const resp = reg === R_HAIR ? 1.72
          : (reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 0.24
          : reg === R_FACE ? 0.42
          : 0.92;

        // 1) Localized smooth repulsion + soft directional wake around cursor
        if (cursor.active) {
          const dx = px - cursor.px;
          const dy = py - cursor.py;
          const d2 = dx * dx + dy * dy;
          if (d2 < curRadiusSq && d2 > 0.001) {
            const dist = Math.sqrt(d2);
            const falloff = 1 - dist / curRadius;
            const smoothF = falloff * falloff * (3 - 2 * falloff);
            const nx = dx / dist;
            const ny = dy / dist;

            // Gentle radial parting + soft tangential swirl
            const push = 310 * smoothF * resp * interactRamp;
            forceX += nx * push - ny * push * 0.16;
            forceY += ny * push + nx * push * 0.16;

            // Hair catches subtle directional air-current from cursor velocity
            if (reg === R_HAIR && cursor.speed > 12) {
              const drag = smoothF * 0.52 * hairWeight[i] * interactRamp;
              forceX += cursor.vx * drag;
              forceY += cursor.vy * drag;
            }

            rippleGlint += smoothF * 28 * resp;
            if (cursorColorFreshness > 0.01) {
              const cWave = smoothF * cursorColorFreshness * interactRamp;
              if (cWave > targetColorReveal) targetColorReveal = cWave;
            }
          }
        }

        // 2) Expanding concentric ripple rings (reveal original portrait color as they expand)
        for (let r = 0; r < ripples.length; r++) {
          const rp = ripples[r];
          const dx = px - rp.x;
          const dy = py - rp.y;
          const dist = Math.hypot(dx, dy);
          const band = Math.abs(dist - rp.radius);
          if (band < 34 && dist > 1) {
            const wave = Math.cos((band / 34) * Math.PI * 0.5);
            const env = (1 - rp.age / rp.life) * rp.strength * wave * wave;
            if (band < 26) {
              const bWave = Math.cos((band / 26) * Math.PI * 0.5);
              const bEnv = (1 - rp.age / rp.life) * rp.strength * bWave * bWave;
              const nx = dx / dist;
              const ny = dy / dist;
              const rPush = 240 * bEnv * resp * interactRamp;
              forceX += nx * rPush;
              forceY += ny * rPush;
              rippleGlint += bEnv * 34;
            }
            const cEnv = Math.min(1.0, env * 1.55) * interactRamp;
            if (cEnv > targetColorReveal) targetColorReveal = cEnv;
          }
        }
      }

      if (hasColorData) {
        if (bloomState.active) {
          let cellBloom = 1.0;
          if (bloomState.waveActive) {
            const bd = Math.hypot(px - bloomState.originX, py - bloomState.originY);
            cellBloom = 1 - smoothstep(bloomState.waveRadius - 95, bloomState.waveRadius, bd);
            const band = Math.abs(bd - bloomState.waveRadius);
            if (band < 48) {
              const w = Math.cos((band / 48) * Math.PI * 0.5);
              rippleGlint += w * w * 26;
            }
          }
          if (cellBloom > targetColorReveal) targetColorReveal = cellBloom;
        } else if (bloomState.waveActive) {
          const bd = Math.hypot(px - bloomState.originX, py - bloomState.originY);
          const keepColor = smoothstep(bloomState.waveRadius - 95, bloomState.waveRadius, bd);
          if (keepColor > targetColorReveal) targetColorReveal = keepColor;
        }

        if (targetColorReveal > colorReveal[i]) {
          colorReveal[i] += (targetColorReveal - colorReveal[i]) * colorRiseRate;
        } else {
          colorReveal[i] *= colorFadeDecay;
          if (colorReveal[i] < 0.008) colorReveal[i] = 0;
        }
      }

      // Spring-damper integration (always pulls characters smoothly back to 0,0)
      let vx = (curVelX[i] + (forceX - curOffX[i] * springK) * dt) * damping;
      let vy = (curVelY[i] + (forceY - curOffY[i] * springK) * dt) * damping;
      let ox = curOffX[i] + vx * dt;
      let oy = curOffY[i] + vy * dt;

      // Safety clamp so face identity is never distorted
      const maxDisp = reg === R_HAIR ? 34 : (reg === R_FACE || reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 7.5 : 20;
      const dMag = Math.hypot(ox, oy);
      if (dMag > maxDisp) {
        const s = maxDisp / dMag;
        ox *= s;
        oy *= s;
      }

      curVelX[i] = vx;
      curVelY[i] = vy;
      curOffX[i] = ox;
      curOffY[i] = oy;

      px += ox;
      py += oy;

      if (rippleGlint > 0.5 && charIdx > 0) {
        lum = clamp(lum + rippleGlint, 0, 255);
        extraGlow += Math.min(0.45, rippleGlint / 90);
      }

      if (charIdx <= 0 || lum < 16) continue;

      // Project to screen space (or interpolate stardust morph trajectory)
      let sx = offX + px * scale;
      let sy = offY + py * scale;
      if (morphActive) {
        const ang = seedA[i] * Math.PI * 2 + morphProgress * 2.5;
        const amp = (24 + seedB[i] * 72) * morphScatter;
        sx = morphFromX[i] + (sx - morphFromX[i]) * morphMp + Math.cos(ang) * amp;
        sy = morphFromY[i] + (sy - morphFromY[i]) * morphMp + Math.sin(ang) * amp - morphScatter * 12;
        lum = clamp(morphFromLum[i] + (lum - morphFromLum[i]) * morphMp + morphScatter * 36, 0, 255);
        if (morphScatter > 0.42) {
          charIdx = clamp(1 + (Math.floor(elapsed * 12 + seedC[i] * 10) % 9), 1, RAMP_LEN - 1);
          extraGlow += morphScatter * 0.28;
        }
      }

      lastSX[i] = sx;
      lastSY[i] = sy;
      lastLum[i] = lum;
      lastChar[i] = charIdx;

      // Frustum cull (vital for crisp 60 FPS during close-up zoom!)
      if (sx < -24 || sx > vw + 24 || sy < -24 || sy > vh + 24) continue;

      // Assign into monochrome luminance bucket or live color-reveal pass
      const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
      const rev = colorReveal[i];
      if (hasColorData && rev >= 0.02) {
        const tCol = rev * rev * (3 - 2 * rev);
        let tr, tg, tb;
        if ((reg === R_EYE_L || reg === R_EYE_R) && eyeSystem.blink > 0.15 && lum > 100) {
          const skinScale = lum / 155;
          tr = clamp(206 * skinScale, 0, 255);
          tg = clamp(146 * skinScale, 0, 255);
          tb = clamp(98 * skinScale, 0, 255);
        } else {
          const lumScale = baseLum[i] > 10 ? lum / baseLum[i] : lum / 128;
          tr = clamp(colR[i] * lumScale, 0, 255);
          tg = clamp(colG[i] * lumScale, 0, 255);
          tb = clamp(colB[i] * lumScale, 0, 255);
        }
        const mr = PALETTE_R[bIdx];
        const mg = PALETTE_G[bIdx];
        const mb = PALETTE_B[bIdx];
        const rr = Math.round(mr + (tr - mr) * tCol) & 252;
        const rg = Math.round(mg + (tg - mg) * tCol) >> 2;
        const rb = Math.round(mb + (tb - mb) * tCol) >> 2;
        colorChar[colorCnt] = charIdx;
        colorX[colorCnt] = sx;
        colorY[colorCnt] = sy;
        colorKey[colorCnt] = (rr << 12) | (rg << 6) | rb;
        colorCnt++;
      } else {
        const pos = bucketCnt[bIdx]++;
        bucketChar[bIdx][pos] = charIdx;
        bucketX[bIdx][pos] = sx;
        bucketY[bIdx][pos] = sy;
      }

      // Subtle glow contribution for brightest highlights & shimmering eyes
      if (lum > 186 || extraGlow > 0.14) {
        const gStrength = clamp(((lum - 180) / 75) * 0.55 + extraGlow, 0.1, 1.0);
        glowChar[glowCnt] = charIdx;
        glowX[glowCnt] = sx;
        glowY[glowCnt] = sy;
        glowAlpha[glowCnt] = gStrength;
        glowCnt++;
      }
    }

    // Retiring particles when morphing to a portrait with fewer cells dissolve gracefully into stardust
    if (morphActive && morphPrevN > N) {
      const fadeOut = (1 - morphMp) * (1 - morphMp);
      if (fadeOut > 0.04) {
        for (let i = N; i < morphPrevN; i++) {
          const lum = morphFromLum[i] * fadeOut;
          if (lum < 18) continue;
          const dstIdx = Math.min(N - 1, Math.floor((i / morphPrevN) * N));
          const tx = offX + baseX[dstIdx] * scale;
          const ty = offY + baseY[dstIdx] * scale;
          const ang = hash01(i * 3.7) * Math.PI * 2 + morphProgress * 2.5;
          const amp = (28 + hash01(i * 7.1) * 76) * morphScatter;
          const sx = morphFromX[i] + (tx - morphFromX[i]) * morphMp + Math.cos(ang) * amp;
          const sy = morphFromY[i] + (ty - morphFromY[i]) * morphMp + Math.sin(ang) * amp - morphScatter * 14;
          if (sx < -24 || sx > vw + 24 || sy < -24 || sy > vh + 24) continue;
          const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
          const pos = bucketCnt[bIdx]++;
          bucketChar[bIdx][pos] = morphScatter > 0.35
            ? clamp(1 + (Math.floor(elapsed * 12 + i * 0.37) % 9), 1, RAMP_LEN - 1)
            : morphFromChar[i];
          bucketX[bIdx][pos] = sx;
          bucketY[bIdx][pos] = sy;
        }
      }
    }

    // -----------------------------------------------------------------------
    // PHASE 1 AMBIENT FALLING DIGITAL PARTICLES (fades out cleanly by 5.0s)
    // -----------------------------------------------------------------------
    if (elapsed < PHASE1_END + 0.35) {
      const dustFade = smoothstep(0.0, 0.45, elapsed) * (1 - smoothstep(PHASE1_END - 0.9, PHASE1_END + 0.2, elapsed));
      const frontierY = clamp((elapsed / (PHASE1_END - 0.25)) * SRC_H, 0, SRC_H);
      for (let k = 0; k < INTRO_PARTICLES; k++) {
        const p = introP[k];
        const py = ((p.y + elapsed * p.speed) % (SRC_H + 140)) - 70;
        // Keep falling particles gently ahead of / around the descending assembly frontier
        const distAhead = py - frontierY;
        if (distAhead > 110 || py < -30) continue;
        const localFade = dustFade * (1 - smoothstep(15, 110, distAhead));
        const lum = p.lum * localFade;
        if (lum < 22) continue;

        const px = p.x + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp;
        const sx = offX + px * scale;
        const sy = offY + py * scale;
        if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

        const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
        const pos = bucketCnt[bIdx]++;
        bucketChar[bIdx][pos] = p.glyphIdx;
        bucketX[bIdx][pos] = sx;
        bucketY[bIdx][pos] = sy;
      }
    }

    // -----------------------------------------------------------------------
    // STRAY DRIFTING HAIR ASCII PARTICLES (detach gently & return naturally)
    // -----------------------------------------------------------------------
    if (elapsed > 3.2 && strayParticles.length > 0) {
      const strayRamp = smoothstep(3.2, 6.2, elapsed);
      for (let k = 0; k < strayParticles.length; k++) {
        const sp = strayParticles[k];
        const hi = sp.homeIdx;
        if (elapsed < lockTime[hi]) continue;

        const cycle = ((elapsed + sp.phase) % sp.period) / sp.period; // 0..1
        // Active drift loop occupies 0..0.68 of cycle, then rests back in hair
        if (cycle > 0.68) continue;
        const p = cycle / 0.68;
        // Smooth out-and-back excursion: sin(pi * p) peaks smoothly then returns to home strand
        const arc = Math.sin(p * Math.PI);
        const arcSmooth = arc * arc;

        const px = baseX[hi] + sp.driftX * arcSmooth * wind.gust
          + Math.sin(p * Math.PI * 2 * sp.curlFreq + sp.phase) * 5.5 * arc;
        const py = baseY[hi] + sp.driftY * arcSmooth
          + Math.cos(p * Math.PI * 2 + sp.phase) * 4.5 * arc;

        const sx = offX + px * scale;
        const sy = offY + py * scale;
        if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

        const lum = (92 + 78 * arc) * strayRamp;
        if (lum < 22) continue;

        const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
        const pos = bucketCnt[bIdx]++;
        bucketChar[bIdx][pos] = sp.glyphIdx;
        bucketX[bIdx][pos] = sx;
        bucketY[bIdx][pos] = sy;
      }
    }

    // =======================================================================
    // RENDER PASS 1: PURE #000000 BACKGROUND + CRISP RETINA ASCII CHARACTERS
    // =======================================================================
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, vw, vh);

    // Subtle Dec 12 night sky constellations & hidden golden memory stars behind the portrait
    renderNightSky(elapsed);

    // Font size scales dynamically with camera zoom so characters stay razor-sharp during zoom
    const fontSize = Math.max(5.5, CELL_H * scale * 1.13);
    ctx.font = `500 ${fontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", "Liberation Mono", "Courier New", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let b = 0; b < BUCKETS; b++) {
      const cnt = bucketCnt[b];
      if (cnt === 0) continue;
      ctx.fillStyle = PALETTE[b];
      const chars = bucketChar[b];
      const xs = bucketX[b];
      const ys = bucketY[b];
      for (let j = 0; j < cnt; j++) {
        ctx.fillText(RAMP[chars[j]], xs[j], ys[j]);
      }
    }

    // Draw color-revealed cells from cursor & expanding ripples
    if (colorCnt > 0) {
      let prevKey = -1;
      for (let j = 0; j < colorCnt; j++) {
        const k = colorKey[j];
        if (k !== prevKey) {
          ctx.fillStyle = getColorCss(k);
          prevKey = k;
        }
        ctx.fillText(RAMP[colorChar[j]], colorX[j], colorY[j]);
      }
    }

    // =======================================================================
    // RENDER PASS 2: SUBTLE SILVER-WHITE BLOOM ON BRIGHTEST CHARACTERS & EYES
    // =======================================================================
    if (glowCnt > 0) {
      const gw = glowCanvas.width;
      const gh = glowCanvas.height;
      const gsx = gw / vw;
      const gsy = gh / vh;

      glowCtx.clearRect(0, 0, gw, gh);
      const gFontSize = Math.max(2.5, fontSize * gsy * 1.18);
      glowCtx.font = `600 ${gFontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", monospace`;
      glowCtx.textAlign = 'center';
      glowCtx.textBaseline = 'middle';
      glowCtx.fillStyle = 'rgba(236, 244, 255, 0.85)';

      for (let j = 0; j < glowCnt; j++) {
        if (glowAlpha[j] > 0.22) {
          glowCtx.fillText(RAMP[glowChar[j]], glowX[j] * gsx, glowY[j] * gsy);
        }
      }

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.28;
      if ('filter' in ctx) {
        ctx.filter = 'blur(3.5px)';
      }
      ctx.drawImage(glowCanvas, 0, 0, vw, vh);
      ctx.restore();
    }

    requestAnimationFrame(renderFrame);
  }

  // Non-intrusive inspection hook (invisible to users, useful for automated frame verification)
  window.__WALLPAPER__ = {
    setElapsed(t) { manualElapsed = t; },
    clearElapsed() { manualElapsed = null; startTime = performance.now(); },
    setBlink(b) { eyeSystem.forcedBlink = b; },
    setCursor(x, y) { cursor.onMove(x, y); },
    clearCursor() { cursor.onLeave(); },
    triggerColorBloom(active = true) { setBloom(active, FACE_CX, FACE_CY); },
    selectPortrait(idx) { switchPortrait(idx); },
    getStats() {
      return {
        portraitIndex: activePortraitIdx,
        portraitCount: PORTRAITS.length,
        cells: N,
        morphActive,
        morphProgress,
        scale: camera.scale,
        zoomProgress: camera.zoomProgress,
        blink: eyeSystem.blink,
        gazeX: eyeSystem.gazeX,
        gazeY: eyeSystem.gazeY,
        colorBloom: bloomState.active,
      };
    }
  };

  // Optional URL query inspection overrides (inactive during normal wallpaper viewing)
  const params = new URLSearchParams(window.location.search);
  if (params.has('_t')) {
    manualElapsed = parseFloat(params.get('_t')) || 0;
  }
  if (params.has('_blink')) {
    eyeSystem.forcedBlink = clamp(parseFloat(params.get('_blink')) || 0, 0, 1);
  }
  if (params.has('_cx') && params.has('_cy')) {
    const cx = parseFloat(params.get('_cx')) * window.innerWidth;
    const cy = parseFloat(params.get('_cy')) * window.innerHeight;
    cursor.onMove(cx, cy);
  }

  requestAnimationFrame(renderFrame);
})();
