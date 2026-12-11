(() => {
  'use strict';

  // =========================================================================
  // COUNTDOWN & BIRTHDAY CONFIGURATION — Edit your date & messages here
  // =========================================================================
  window.COUNTDOWN_CONFIG = {
    // First target date/time in local ISO format "YYYY-MM-DDTHH:MM:SS"
    // Once reached, it celebrates the birthday and automatically resets each year
    // so the HH:MM:SS countdown begins again 24 hours before the next birthday.
    targetDate: '2026-12-12T00:00:00',

    // Birth year used to compute "Happy XXth Birthday my love!" automatically
    birthYear: 2002,

    // Countdown label shown during the 24h countdown
    message: 'Countdown to your special day!',

    // Heartfelt message shown below "Happy XXth Birthday my love!"
    birthdayNote:
      'May your days stay as radiant as your smile, and your heart always know how deeply you are cherished. Every moment with you feels like quiet magic — here’s to another year of us.',

    // "24 Little Things" — personalize any of these notes as you like
    reasons: [
      'The way your eyes light up the second you eat something you love.',
      'How a single quiet conversation with you can fix the heaviest day.',
      'Your laugh — the real, unfiltered one that makes everyone around you smile.',
      'The gentle warmth you bring into every room without even trying.',
      'How effortlessly you turn ordinary days into memories I keep replaying.',
      'The way you notice tiny details that nobody else would ever think to catch.',
      'How safe and completely myself I feel whenever I am talking to you.',
      'Your kindness — steady, quiet, and always so sincere.',
      'The little expressions you make when you know you messed up.',
      'How even silence feels comfortable and full when I share it with you.',
      'Your strength, even on the days when you do not realize how strong you are.',
      'The way you care so deeply for the people you hold close.',
      'Every inside joke only the two of us would ever understand.',
      'How talking to you at the end of the day is always my favorite part of it.',
      'The grace you carry in everything you do, big or small.',
      'How one smile from you can make me forget what I was even worried about.',
      'The softness in your voice when you are calm, sleepy, or teasing.',
      'How you make me want to be gentler, steadier, and better every single day.',
      'Every unplanned moment with you that ended up becoming a favorite memory.',
      'The way you listen — truly listen — like what I say matters.',
      'How bright and hopeful the future feels whenever I picture you in it.',
      'Your curiosity, your warmth, and the quiet magic of just being you.',
      'Every single second we have shared so far — and all the ones waiting ahead.',
      'Simply this: out of everyone in the world, it is you. Always you.',
    ],

    // 5 hidden golden stars in the Dec 12 night sky — customize these memories too
    starWhispers: [
      'A star for the moment you walked into my life.',
      'For every late-night talk that went way past midnight.',
      'For that smile I can still picture with my eyes closed.',
      'For every quiet laugh only the two of us understood.',
      'For all the birthdays still waiting for us together.',
    ],

    // Personal track played when browsing "24 little things"
    musicSrc: 'assets/music.mp3',
    musicVolume: 0.55,
  };

  const cfg = window.COUNTDOWN_CONFIG;
  const panelEl = document.getElementById('countdown-panel');
  const msgEl = document.getElementById('countdown-message');
  const timerEl = document.getElementById('countdown-timer');
  const noteEl = document.getElementById('birthday-note');
  const reasonsNavEl = document.getElementById('reasons-nav');
  const reasonsPrevBtn = document.getElementById('reasons-prev');
  const reasonsNextBtn = document.getElementById('reasons-next');
  const reasonsCounterEl = document.getElementById('reasons-counter');
  const musicHintEl = document.getElementById('music-hint');
  const musicToggleBtn = document.getElementById('music-toggle');
  const hrsEl = document.getElementById('cd-hours');
  const minEl = document.getElementById('cd-minutes');
  const secEl = document.getElementById('cd-seconds');
  const sparkleCanvas = document.getElementById('celebration-canvas');

  if (!panelEl || !msgEl || !timerEl || !noteEl || !hrsEl || !minEl || !secEl) return;

  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const initialDate = new Date(cfg.targetDate);
  const initialTargetMs = initialDate.getTime();
  if (Number.isNaN(initialTargetMs)) {
    msgEl.textContent = cfg.message;
    return;
  }

  const tMonth = initialDate.getMonth();
  const tDay = initialDate.getDate();
  const tHour = initialDate.getHours();
  const tMin = initialDate.getMinutes();
  const tSec = initialDate.getSeconds();

  // Optional inspection offset via URL (? _now=YYYY-MM-DDTHH:MM:SS)
  const params = new URLSearchParams(window.location.search);
  let clockOffsetMs = 0;
  if (params.has('_now')) {
    const simulatedMs = Date.parse(params.get('_now'));
    if (!Number.isNaN(simulatedMs)) {
      clockOffsetMs = simulatedMs - Date.now();
    }
  }

  function getNowMs() {
    return Date.now() + clockOffsetMs;
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatOrdinal(n) {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return n + 'th';
    switch (n % 10) {
      case 1: return n + 'st';
      case 2: return n + 'nd';
      case 3: return n + 'rd';
      default: return n + 'th';
    }
  }

  function evaluateState(nowMs) {
    if (nowMs < initialTargetMs) {
      return {
        mode: 'countdown',
        diffMs: initialTargetMs - nowMs,
        targetYear: initialDate.getFullYear(),
      };
    }

    const nowDate = new Date(nowMs);
    const y = nowDate.getFullYear();
    const thisYearTarget = new Date(y, tMonth, tDay, tHour, tMin, tSec);

    let prevTarget;
    let nextTarget;
    if (nowMs < thisYearTarget.getTime()) {
      nextTarget = thisYearTarget;
      prevTarget = new Date(y - 1, tMonth, tDay, tHour, tMin, tSec);
    } else {
      prevTarget = thisYearTarget;
      nextTarget = new Date(y + 1, tMonth, tDay, tHour, tMin, tSec);
    }

    const diffToNext = nextTarget.getTime() - nowMs;
    if (diffToNext <= ONE_DAY_MS) {
      return {
        mode: 'countdown',
        diffMs: diffToNext,
        targetYear: nextTarget.getFullYear(),
      };
    }

    return {
      mode: 'birthday',
      age: Math.max(1, prevTarget.getFullYear() - cfg.birthYear),
      nextTargetMs: nextTarget.getTime(),
    };
  }

  // =========================================================================
  // SOFT "HAPPY BIRTHDAY" MUSIC-BOX / CELESTA MELODY (C Major)
  // =========================================================================
  let audioCtx = null;
  let chimeMasterGain = null;
  let pendingChime = false;
  let hasPlayedBirthdayTune = false;
  let isPlayingTune = false;

  // Background track (assets/music.mp3) triggered when browsing "24 little things"
  let bgAudio = null;
  let bgFadeTimer = null;
  let bgMusicStarted = false;
  let bgMusicPausedByUser = false;

  function syncMusicButton() {
    if (!musicToggleBtn) return;
    const isPlaying = Boolean(bgAudio && !bgAudio.paused);
    musicToggleBtn.classList.toggle('is-active', isPlaying);
    musicToggleBtn.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
    musicToggleBtn.textContent = isPlaying ? '♪ playing' : '♪ paused';
  }

  function fadeBgMusicTo(targetVol, durationMs, onDone) {
    if (!bgAudio) return;
    if (bgFadeTimer) clearInterval(bgFadeTimer);
    const startVol = bgAudio.volume;
    const steps = Math.max(1, Math.round(durationMs / 40));
    let step = 0;
    bgFadeTimer = setInterval(() => {
      step++;
      const t = Math.min(1, step / steps);
      bgAudio.volume = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * t));
      if (t >= 1) {
        clearInterval(bgFadeTimer);
        bgFadeTimer = null;
        if (onDone) onDone();
      }
    }, 40);
  }

  function fadeOutChime() {
    pendingChime = false;
    setMusicHint(false);
    if (!audioCtx || !chimeMasterGain) return;
    try {
      const now = audioCtx.currentTime;
      chimeMasterGain.gain.cancelScheduledValues(now);
      chimeMasterGain.gain.setValueAtTime(chimeMasterGain.gain.value, now);
      chimeMasterGain.gain.linearRampToValueAtTime(0.0001, now + 0.8);
    } catch (_) {}
  }

  function startBackgroundMusic() {
    if (!cfg.musicSrc || typeof Audio === 'undefined') return;
    if (bgMusicPausedByUser) return;
    fadeOutChime();
    if (!bgAudio) {
      bgAudio = new Audio(cfg.musicSrc);
      bgAudio.loop = true;
      bgAudio.preload = 'auto';
      bgAudio.volume = 0;
    }
    if (musicToggleBtn) {
      musicToggleBtn.hidden = false;
      musicToggleBtn.classList.add('is-ready');
    }
    if (!bgAudio.paused) return;
    const targetVol = typeof cfg.musicVolume === 'number' ? cfg.musicVolume : 0.55;
    const playRes = bgAudio.play();
    bgMusicStarted = true;
    if (playRes && typeof playRes.then === 'function') {
      playRes.then(() => {
        fadeBgMusicTo(targetVol, 1800);
        syncMusicButton();
      }).catch(() => {
        syncMusicButton();
      });
    } else {
      fadeBgMusicTo(targetVol, 1800);
      syncMusicButton();
    }
  }

  function stopBackgroundMusic() {
    bgMusicStarted = false;
    bgMusicPausedByUser = false;
    if (musicToggleBtn) {
      musicToggleBtn.classList.remove('is-ready');
      musicToggleBtn.hidden = true;
    }
    if (!bgAudio) return;
    fadeBgMusicTo(0, 800, () => {
      bgAudio.pause();
      bgAudio.currentTime = 0;
      syncMusicButton();
    });
  }

  if (musicToggleBtn) {
    musicToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!bgAudio) {
        bgMusicPausedByUser = false;
        startBackgroundMusic();
        return;
      }
      const targetVol = typeof cfg.musicVolume === 'number' ? cfg.musicVolume : 0.55;
      if (bgAudio.paused) {
        bgMusicPausedByUser = false;
        const p = bgAudio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            fadeBgMusicTo(targetVol, 700);
            syncMusicButton();
          }).catch(() => {});
        } else {
          fadeBgMusicTo(targetVol, 700);
          syncMusicButton();
        }
      } else {
        bgMusicPausedByUser = true;
        fadeBgMusicTo(0, 500, () => {
          bgAudio.pause();
          syncMusicButton();
        });
      }
    });
  }

  function ensureAudioCtx() {
    if (audioCtx) return audioCtx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      audioCtx = new Ctx();
    } catch (_) {
      audioCtx = null;
    }
    return audioCtx;
  }

  function setMusicHint(visible) {
    if (musicHintEl) {
      musicHintEl.hidden = !visible;
    }
  }

  function unlockAudio() {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => {
        if (pendingChime && !isPlayingTune) {
          pendingChime = false;
          setMusicHint(false);
          playGentleChime();
        }
      }).catch(() => {});
    } else if (ctx.state === 'running' && pendingChime && !isPlayingTune) {
      pendingChime = false;
      setMusicHint(false);
      playGentleChime();
    }
  }

  // Attempt eager audio unlock (succeeds immediately where autoplay is permitted)
  unlockAudio();
  ['pointerdown', 'pointerup', 'click', 'touchstart', 'keydown'].forEach((ev) => {
    window.addEventListener(ev, unlockAudio, { passive: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) unlockAudio();
  });

  function scheduleSoftNote(ctx, dest, freq, start, dur, peakGain) {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    const overtoneGain = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, start);

    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peakGain, start + 0.028);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    overtoneGain.gain.setValueAtTime(0.10, start);

    osc1.connect(gain);
    osc2.connect(overtoneGain);
    overtoneGain.connect(gain);
    gain.connect(dest);

    osc1.start(start);
    osc2.start(start);
    osc1.stop(start + dur + 0.05);
    osc2.stop(start + dur + 0.05);
  }

  function playGentleChime() {
    try {
      const ctx = ensureAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        pendingChime = true;
        setMusicHint(true);
        ctx.resume().then(() => {
          if (pendingChime) {
            pendingChime = false;
            setMusicHint(false);
            playGentleChime();
          }
        }).catch(() => {});
        return;
      }
      if (ctx.state !== 'running') {
        pendingChime = true;
        setMusicHint(true);
        return;
      }
      pendingChime = false;
      setMusicHint(false);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);
      masterGain.connect(ctx.destination);
      chimeMasterGain = masterGain;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2400;
      filter.connect(masterGain);

      const BEAT = 0.62; // ~97 BPM gentle music-box pace
      // Complete 4-phrase "Happy Birthday to You" in C major: [freqHz, beats, harmonyFreqHz]
      const melody = [
        // 1. "Hap-py birth-day to you"
        [392.00, 0.72, 0],      // G4
        [392.00, 0.28, 0],      // G4
        [440.00, 1.00, 261.63], // A4 + C4
        [392.00, 1.00, 0],      // G4
        [523.25, 1.00, 261.63], // C5 + C4
        [493.88, 2.20, 196.00], // B4 + G3

        // 2. "Hap-py birth-day to you"
        [392.00, 0.72, 0],      // G4
        [392.00, 0.28, 0],      // G4
        [440.00, 1.00, 196.00], // A4 + G3
        [392.00, 1.00, 0],      // G4
        [587.33, 1.00, 246.94], // D5 + B3
        [523.25, 2.20, 261.63], // C5 + C4

        // 3. "Hap-py birth-day dear my love"
        [392.00, 0.72, 0],      // G4
        [392.00, 0.28, 0],      // G4
        [783.99, 1.00, 261.63], // G5 + C4
        [659.25, 1.00, 0],      // E5
        [523.25, 1.00, 349.23], // C5 + F4
        [493.88, 1.00, 0],      // B4
        [440.00, 2.25, 349.23], // A4 + F4

        // 4. "Hap-py birth-day to you"
        [698.46, 0.72, 0],      // F5
        [698.46, 0.28, 0],      // F5
        [659.25, 1.00, 261.63], // E5 + C4
        [523.25, 1.00, 0],      // C5
        [587.33, 1.00, 196.00], // D5 + G3
        [523.25, 2.80, 261.63], // C5 + C4
      ];

      isPlayingTune = true;
      hasPlayedBirthdayTune = true;
      let t = ctx.currentTime + 0.05;
      for (let i = 0; i < melody.length; i++) {
        const [freq, beats, harm] = melody[i];
        const dur = beats * BEAT;
        const ring = Math.max(1.15, dur * 1.45);
        scheduleSoftNote(ctx, filter, freq, t, ring, 0.085);
        if (harm > 0) {
          scheduleSoftNote(ctx, filter, harm, t, ring * 1.15, 0.032);
        }
        t += dur;
      }
      // Warm soft tonic triad swell on the final note
      const finalStart = t - 2.80 * BEAT;
      scheduleSoftNote(ctx, filter, 329.63, finalStart + 0.06, 2.8, 0.025); // E4
      scheduleSoftNote(ctx, filter, 392.00, finalStart + 0.12, 2.8, 0.025); // G4

      const totalMs = Math.ceil((t - ctx.currentTime + 1.5) * 1000);
      setTimeout(() => { isPlayingTune = false; }, totalMs);
    } catch (_) {
      isPlayingTune = false;
      // Audio playback is optional and fails silently if blocked by browser policy
    }
  }

  // =========================================================================
  // DELICATE ROMANTIC SPARKLES (Champagne-gold & silver stardust)
  // =========================================================================
  const sCtx = sparkleCanvas && sparkleCanvas.getContext ? sparkleCanvas.getContext('2d') : null;
  const sparkles = [];
  let sparkleRaf = null;
  let lastSparkleTime = 0;
  let ambientBirthdayMode = false;
  let ambientSpawnTimer = 0;

  function resizeSparkleCanvas() {
    if (!sparkleCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sparkleCanvas.width = Math.round(window.innerWidth * dpr);
    sparkleCanvas.height = Math.round(window.innerHeight * dpr);
    if (sCtx) {
      sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  if (sparkleCanvas) {
    resizeSparkleCanvas();
    window.addEventListener('resize', resizeSparkleCanvas);
  }

  function getPanelAnchor() {
    const rect = panelEl.getBoundingClientRect ? panelEl.getBoundingClientRect() : null;
    if (rect && rect.width > 0) {
      return {
        cx: rect.left + rect.width * 0.5,
        cy: rect.top + rect.height * 0.5,
        spreadX: Math.max(150, rect.width * 0.72),
        spreadY: Math.max(95, rect.height * 0.9),
      };
    }
    return {
      cx: window.innerWidth * 0.22,
      cy: window.innerHeight * 0.5,
      spreadX: 200,
      spreadY: 110,
    };
  }

  function spawnSparkle(isBurst, anchor) {
    const colors = [
      [250, 226, 182], // warm champagne gold
      [242, 202, 166], // soft rose gold
      [242, 245, 255], // cool portrait silver
    ];
    const col = colors[Math.floor(Math.random() * colors.length)];
    const angle = Math.random() * Math.PI * 2;
    const rad = Math.random();
    const x = anchor.cx + Math.cos(angle) * anchor.spreadX * (0.25 + rad * 0.95);
    const y = anchor.cy + Math.sin(angle) * anchor.spreadY * (0.25 + rad * 0.95);

    sparkles.push({
      x,
      y,
      vx: (Math.random() - 0.5) * (isBurst ? 22 : 9),
      vy: -(isBurst ? 12 + Math.random() * 24 : 6 + Math.random() * 12),
      size: isBurst ? 1.5 + Math.random() * 3.0 : 1.1 + Math.random() * 2.0,
      life: isBurst ? 3.2 + Math.random() * 2.6 : 2.8 + Math.random() * 2.2,
      age: 0,
      twinkleFreq: 2.2 + Math.random() * 3.2,
      phase: Math.random() * Math.PI * 2,
      isStar: Math.random() < (isBurst ? 0.42 : 0.35),
      r: col[0],
      g: col[1],
      b: col[2],
    });
  }

  function drawStar4(ctx, x, y, r, alpha, rgb) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
    ctx.beginPath();
    const inner = r * 0.22;
    for (let k = 0; k < 8; k++) {
      const ang = (k * Math.PI) / 4;
      const rad = k % 2 === 0 ? r : inner;
      const px = Math.cos(ang) * rad;
      const py = Math.sin(ang) * rad;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function stepSparkles(now) {
    if (!sCtx) {
      sparkleRaf = null;
      return;
    }
    const dt = lastSparkleTime ? Math.min(0.05, (now - lastSparkleTime) * 0.001) : 0.016;
    lastSparkleTime = now;

    if (ambientBirthdayMode && panelEl.classList.contains('is-visible')) {
      ambientSpawnTimer -= dt;
      if (ambientSpawnTimer <= 0 && sparkles.length < 14) {
        spawnSparkle(false, getPanelAnchor());
        ambientSpawnTimer = 0.45 + Math.random() * 0.55;
      }
    }

    sCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    for (let i = sparkles.length - 1; i >= 0; i--) {
      const sp = sparkles[i];
      sp.age += dt;
      if (sp.age >= sp.life) {
        sparkles.splice(i, 1);
        continue;
      }
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vx *= Math.exp(-dt * 0.7);

      const p = sp.age / sp.life;
      const env = Math.sin(Math.PI * p);
      const twinkle = 0.55 + 0.45 * Math.sin(sp.age * sp.twinkleFreq + sp.phase);
      const alpha = Math.max(0, Math.min(0.92, env * env * twinkle * 0.88));

      // Soft warm halo
      sCtx.fillStyle = `rgba(${sp.r},${sp.g},${sp.b},${(alpha * 0.22).toFixed(3)})`;
      sCtx.beginPath();
      sCtx.arc(sp.x, sp.y, sp.size * 2.2, 0, Math.PI * 2);
      sCtx.fill();

      if (sp.isStar) {
        drawStar4(sCtx, sp.x, sp.y, sp.size * 1.9, alpha, [sp.r, sp.g, sp.b]);
      } else {
        sCtx.fillStyle = `rgba(${sp.r},${sp.g},${sp.b},${alpha.toFixed(3)})`;
        sCtx.beginPath();
        sCtx.arc(sp.x, sp.y, sp.size * 0.65, 0, Math.PI * 2);
        sCtx.fill();
      }
    }

    if (sparkles.length > 0 || ambientBirthdayMode) {
      sparkleRaf = requestAnimationFrame(stepSparkles);
    } else {
      sparkleRaf = null;
      lastSparkleTime = 0;
    }
  }

  function launchSparkles(fullBurst) {
    if (!sCtx || typeof requestAnimationFrame !== 'function') return;
    const anchor = getPanelAnchor();
    const count = fullBurst ? 52 : 20;
    for (let i = 0; i < count; i++) {
      spawnSparkle(true, anchor);
    }
    if (!sparkleRaf) {
      lastSparkleTime = 0;
      sparkleRaf = requestAnimationFrame(stepSparkles);
    }
  }

  // =========================================================================
  // "24 LITTLE THINGS" PAGER
  // =========================================================================
  // Index 0 = opening birthdayNote; 1..N = numbered reasons
  let reasonIdx = 0;
  let noteSwapTimer = null;

  function getReasonList() {
    return Array.isArray(cfg.reasons) ? cfg.reasons : [];
  }

  function renderReasonView(animateSwap) {
    const list = getReasonList();
    const total = list.length;
    if (reasonsNavEl) {
      reasonsNavEl.hidden = total === 0;
    }
    const nextText = reasonIdx === 0 || total === 0
      ? cfg.birthdayNote
      : list[(reasonIdx - 1) % total];
    if (reasonsCounterEl) {
      reasonsCounterEl.textContent = reasonIdx === 0
        ? `${total} little things`
        : `${reasonIdx} / ${total}`;
    }

    if (!animateSwap) {
      noteEl.textContent = nextText;
      return;
    }
    if (noteSwapTimer) clearTimeout(noteSwapTimer);
    noteEl.classList.add('is-switching');
    noteSwapTimer = setTimeout(() => {
      noteEl.textContent = nextText;
      noteEl.classList.remove('is-switching');
      noteSwapTimer = null;
    }, 200);
  }

  function dispatchPortraitSelect(index) {
    try {
      if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('portrait:select', { detail: { index } }));
      }
    } catch (_) {}
  }

  function stepReason(delta) {
    const total = getReasonList().length;
    if (total === 0) return;
    const span = total + 1;
    reasonIdx = (reasonIdx + delta + span) % span;
    renderReasonView(true);
    dispatchPortraitSelect(reasonIdx);
    if (reasonIdx !== 0 && !bgMusicStarted) {
      startBackgroundMusic();
    }
  }

  if (reasonsPrevBtn) {
    reasonsPrevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepReason(-1);
    });
  }
  if (reasonsNextBtn) {
    reasonsNextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepReason(1);
    });
  }

  // =========================================================================
  // LIVE STATE SYNC
  // =========================================================================
  let lastMode = null;
  let pendingWelcomeSparkles = false;

  function triggerMidnightBloom() {
    try {
      if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('portrait:bloom', { detail: { active: true } }));
      }
    } catch (_) {}
  }

  function applyState() {
    const state = evaluateState(getNowMs());

    if (state.mode === 'birthday') {
      const heading = `Happy ${formatOrdinal(state.age)} Birthday my love!`;
      if (lastMode !== 'birthday') {
        panelEl.classList.add('is-birthday');
        msgEl.textContent = heading;
        reasonIdx = 0;
        renderReasonView(false);
        timerEl.hidden = true;
        noteEl.hidden = false;
        ambientBirthdayMode = true;

        if (lastMode === 'countdown') {
          // Exact moment countdown hits 00:00:00
          launchSparkles(true);
          playGentleChime();
          triggerMidnightBloom();
        } else if (panelEl.classList.contains('is-visible')) {
          launchSparkles(false);
          if (!hasPlayedBirthdayTune) playGentleChime();
        } else {
          pendingWelcomeSparkles = true;
        }
      } else if (msgEl.textContent !== heading) {
        msgEl.textContent = heading;
      }

      if (pendingWelcomeSparkles && panelEl.classList.contains('is-visible')) {
        pendingWelcomeSparkles = false;
        launchSparkles(false);
        if (!hasPlayedBirthdayTune) playGentleChime();
      }
    } else {
      if (lastMode !== 'countdown') {
        panelEl.classList.remove('is-birthday');
        msgEl.textContent = cfg.message;
        noteEl.hidden = true;
        if (reasonsNavEl) reasonsNavEl.hidden = true;
        timerEl.hidden = false;
        ambientBirthdayMode = false;
        pendingWelcomeSparkles = false;
        hasPlayedBirthdayTune = false;
        pendingChime = false;
        setMusicHint(false);
        stopBackgroundMusic();
        dispatchPortraitSelect(0);
      }

      const totalSec = Math.max(0, Math.floor(state.diffMs / 1000));
      const hours = Math.floor(totalSec / 3600);
      const minutes = Math.floor((totalSec % 3600) / 60);
      const seconds = totalSec % 60;

      hrsEl.textContent = pad2(hours);
      minEl.textContent = pad2(minutes);
      secEl.textContent = pad2(seconds);
    }

    lastMode = state.mode;
  }

  applyState();
  setInterval(applyState, 250);

  // Expose minimal helper for testing/inspection
  window.__COUNTDOWN__ = {
    getState: () => evaluateState(getNowMs()),
    triggerCelebrate: () => {
      launchSparkles(true);
      playGentleChime();
    },
  };
})();
