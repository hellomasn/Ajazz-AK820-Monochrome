/* ==========================================================================
   Ajazz AK820 Monochrome Studio v2.1 — Structured Precision Controller
   - Exact real hardware brightness mapping (1=Off 0%, 2=25%, 3=50%, 4=75%, 5=100%)
   - 19 distinct Ice-Blue visual simulations
   - Smart profile diff + strict sync lock + debounced lighting writes
   ========================================================================== */
(function () {
  'use strict';

  const DATA = window.AK820_DATA;
  const { AjazzStudioEngine } = window.AjazzEngine;
  const STORAGE_KEY = 'ak820_studio_v2_state';
  const TOUR_TABS_KEY = 'ak820_studio_v2_tour_tabs';
  const WELCOME_SEEN_KEY = 'ak820_studio_v2_welcome_seen';
  const APP_VERSION = '2.1.55';
  let tourActive = false;
  let tourTab = 'remap';
  let tourStepIdx = 0;
  let tourPrevCat = 'standard';

  function loadTourState() {
    const def = { remap: false, lighting: false, macros: false, settings: false };
    try {
      const raw = localStorage.getItem(TOUR_TABS_KEY);
      if (!raw) return def;
      const p = JSON.parse(raw);
      return {
        remap: Boolean(p && p.remap),
        lighting: Boolean(p && p.lighting),
        macros: Boolean(p && p.macros),
        settings: Boolean(p && p.settings)
      };
    } catch (_) {
      return def;
    }
  }

  let tourState = loadTourState();

  function saveTourState() {
    try { localStorage.setItem(TOUR_TABS_KEY, JSON.stringify(tourState)); } catch (_) {}
  }

  function updateHeaderHubState() {
    const el = $('toast');
    if (!el) return;
    const isNotif = el.classList.contains('is-notif');
    el.classList.toggle('is-unread', !tourState[activeTab]);
    el.title = isNotif ? t('toastDismissTitle') : t('tourBtnTitle');
    el.setAttribute('aria-label', isNotif ? t('toastDismissTitle') : t('tourBtnTitle'));
  }

  // REAL AK820 hardware brightness levels (1 => byte 0 = LED OFF!)
  const BRIGHTNESS_OPACITY = [0.0, 0.30, 0.58, 0.82, 1.0];
  const SPEED_MULT = [0.45, 0.70, 1.00, 1.45, 2.05];
  const STAR_SPEED_CPS = [1.05, 1.30, 1.58, 1.92, 2.38];

  const MOD_CODES = new Set([224, 225, 226, 227, 228, 229, 230, 231]);
  const MAX_PROFILES = 8;
  const MAX_MACROS = 64;
  const MAX_IMPORT_FILE_BYTES = 1024 * 1024;
  const ASCII_TO_HID = {
    ' ': [44, 0], '\n': [40, 0], '\t': [43, 0],
    'a': [4, 0], 'b': [5, 0], 'c': [6, 0], 'd': [7, 0], 'e': [8, 0], 'f': [9, 0], 'g': [10, 0],
    'h': [11, 0], 'i': [12, 0], 'j': [13, 0], 'k': [14, 0], 'l': [15, 0], 'm': [16, 0], 'n': [17, 0],
    'o': [18, 0], 'p': [19, 0], 'q': [20, 0], 'r': [21, 0], 's': [22, 0], 't': [23, 0], 'u': [24, 0],
    'v': [25, 0], 'w': [26, 0], 'x': [27, 0], 'y': [28, 0], 'z': [29, 0],
    '1': [30, 0], '2': [31, 0], '3': [32, 0], '4': [33, 0], '5': [34, 0],
    '6': [35, 0], '7': [36, 0], '8': [37, 0], '9': [38, 0], '0': [39, 0],
    '!': [30, 1], '@': [31, 1], '#': [32, 1], '$': [33, 1], '%': [34, 1],
    '^': [35, 1], '&': [36, 1], '*': [37, 1], '(': [38, 1], ')': [39, 1],
    '-': [45, 0], '_': [45, 1], '=': [46, 0], '+': [46, 1],
    '[': [47, 0], '{': [47, 1], ']': [48, 0], '}': [48, 1],
    '\\': [49, 0], '|': [49, 1], ';': [51, 0], ':': [51, 1],
    "'": [52, 0], '"': [52, 1], '`': [53, 0], '~': [53, 1],
    ',': [54, 0], '<': [54, 1], '.': [55, 0], '>': [55, 1],
    '/': [56, 0], '?': [56, 1]
  };

  // Crisp pure-ASCII / balanced short labels for 105-key Standard Picker (zero Unicode clipping)
  const STD_SHORT_LABELS = {
    83: 'Num', 84: 'N/', 85: 'N*', 86: 'N-', 87: 'N+', 88: 'NEnt',
    89: 'N1', 90: 'N2', 91: 'N3', 92: 'N4', 93: 'N5',
    94: 'N6', 95: 'N7', 96: 'N8', 97: 'N9', 98: 'N0', 99: 'N.',
    70: 'Prt', 71: 'Scr', 72: 'Pau', 224: 'LCtrl', 225: 'LShift',
    226: 'LAlt', 227: 'LWin', 228: 'RCtrl', 229: 'RShift', 230: 'RAlt'
  };

  const $ = (id) => document.getElementById(id);
  const engine = new AjazzStudioEngine();

  // ==================== STATE FACTORY & STORAGE ====================
  function clampInt(val, min, max, fallback) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function makeDefaultKeys() {
    return DATA.LAYOUT_KEYS.map((k) => ({
      index: k.index, layer: 0, keyValue: k.code, keyName: k.name,
      lang: '', type: 0, code1: 0, code2: k.code, code3: 0
    }));
  }

  function makeDefaultLightMemory() {
    const mem = {};
    for (const m of DATA.BACKLIGHT_MODES) {
      mem[m.value] = { brightness: 5, speed: 3, lastOnBrightness: 5 };
    }
    return mem;
  }

  function makeDefaultProfile(slotIdx, lang) {
    const dict = DATA.I18N[lang] || DATA.I18N.id;
    const defaultNames = [dict.profileDefault, dict.profileOffice, dict.profileGame];
    return {
      name: defaultNames[slotIdx] || `Profile ${slotIdx + 1}`,
      customName: false,
      light: { mode: 1, brightness: 5, speed: 3, lastOnBrightness: 5 },
      lightMemory: makeDefaultLightMemory(),
      keys: makeDefaultKeys()
    };
  }

  const WHITE_TONES = ['balanced', 'dim', 'soft', 'bright'];

  function makeDefaultState(lang, theme, edition, whiteTone) {
    const useLang = lang === 'id' ? 'id' : 'en';
    const useTheme = theme === 'light' ? 'light' : 'dark';
    const useEdition = edition === 'white' ? 'white' : 'black';
    const useWhiteTone = WHITE_TONES.includes(whiteTone) ? whiteTone : 'balanced';
    return {
      lang: useLang,
      theme: useTheme,
      edition: useEdition,
      whiteTone: useWhiteTone,
      activeProfile: 0,
      pendingSync: { light: false, keys: false },
      profiles: [
        makeDefaultProfile(0, useLang),
        makeDefaultProfile(1, useLang),
        makeDefaultProfile(2, useLang)
      ],
      macros: []
    };
  }

  function sanitizeLightMemory(rawMem) {
    const mem = makeDefaultLightMemory();
    if (!rawMem || typeof rawMem !== 'object') return mem;
    for (const m of DATA.BACKLIGHT_MODES) {
      const entry = rawMem[m.value];
      if (!entry || typeof entry !== 'object') continue;
      const bri = clampInt(entry.brightness, 1, 5, 5);
      const spd = clampInt(entry.speed, 1, 5, 3);
      const lastOn = clampInt(entry.lastOnBrightness, 2, 5, bri >= 2 ? bri : 5);
      mem[m.value] = { brightness: bri, speed: spd, lastOnBrightness: lastOn };
    }
    return mem;
  }

  function sanitizeProfileKeys(rawKeys, defKeys, macroCount) {
    if (!Array.isArray(rawKeys) || (rawKeys.length !== DATA.LAYOUT_KEYS.length && rawKeys.length !== 81)) return defKeys;
    const byCode = new Map();
    for (const rk of rawKeys) {
      if (rk && typeof rk === 'object' && Number.isInteger(rk.keyValue)) {
        byCode.set(rk.keyValue, rk);
      }
    }
    let singleUsed = 0;
    let macroUsed = 0;
    return DATA.LAYOUT_KEYS.map((orig, idx) => {
      const fallback = defKeys[idx];
      const k = byCode.get(orig.code) || (rawKeys.length === DATA.LAYOUT_KEYS.length ? rawKeys[idx] : null);
      if (!k || typeof k !== 'object') return fallback;
      if (DATA.PROTECTED_CODES_LAYER0.includes(orig.code)) return fallback;
      const type = clampInt(k.type, 0, 2, -1);
      if (type < 0) return fallback;
      const code1 = clampInt(k.code1, 0, 15, 0);
      const code2 = clampInt(k.code2, 0, 255, -1);
      if (code2 < 0) return fallback;
      const keyName = (typeof k.keyName === 'string' && k.keyName.trim()) ? k.keyName.trim() : orig.name;

      if (type === 0) {
        if (code2 === 0) return fallback;
        if (code2 !== orig.code) {
          if (singleUsed >= DATA.MAX_SINGLE_REMAPS) return fallback;
          singleUsed++;
        }
        return {
          index: orig.index, layer: 0, keyValue: orig.code, keyName,
          lang: '', type: 0, code1: 0, code2, code3: 0
        };
      }
      if (type === 1) {
        if (code2 === 0 || macroUsed >= DATA.MAX_MACRO_SHORTCUTS) return fallback;
        macroUsed++;
        return {
          index: orig.index, layer: 0, keyValue: orig.code, keyName,
          lang: '', type: 1, code1, code2, code3: 0
        };
      }
      // type === 2 (macro binding)
      if (!Number.isInteger(k.code2) || k.code2 < 0 || k.code2 >= macroCount) return fallback;
      if (macroUsed >= DATA.MAX_MACRO_SHORTCUTS) return fallback;
      macroUsed++;
      return {
        index: orig.index, layer: 0, keyValue: orig.code, keyName,
        lang: '', type: 2, code1: 0, code2: k.code2, code3: 0
      };
    });
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return makeDefaultState('en', 'dark', 'black');
      const parsed = JSON.parse(raw);
      const base = makeDefaultState(parsed.lang, parsed.theme, parsed.edition, parsed.whiteTone);
      if (typeof parsed.activeProfile === 'number' && Number.isInteger(parsed.activeProfile) && parsed.activeProfile >= 0 && parsed.activeProfile < MAX_PROFILES) {
        base.activeProfile = parsed.activeProfile;
      }
      if (parsed.pendingSync && typeof parsed.pendingSync === 'object') {
        base.pendingSync = {
          light: Boolean(parsed.pendingSync.light),
          keys: Boolean(parsed.pendingSync.keys)
        };
      }
      // Parse macros FIRST so profile macro references can be validated against base.macros.length
      if (Array.isArray(parsed.macros)) {
        base.macros = parsed.macros
          .filter((m) => m && typeof m.name === 'string')
          .slice(0, MAX_MACROS)
          .map((m) => ({
            name: m.name.trim().slice(0, 24) || 'Macro',
            count: clampInt(m.count, 1, 255, 1),
            list: Array.isArray(m.list)
              ? m.list.slice(0, DATA.MAX_MACRO_ACTIONS).map((a) => ({
                  type: 2,
                  action: a && a.action === 2 ? 2 : 1,
                  code: clampInt(a && a.code, 1, 255, 4),
                  delay: clampInt(a && a.delay, 10, 31000, 10)
                }))
              : []
          }));
      }
      if (Array.isArray(parsed.profiles) && parsed.profiles.length >= 1) {
        base.profiles = parsed.profiles.slice(0, MAX_PROFILES).map((p, idx) => {
          const def = makeDefaultProfile(idx, base.lang);
          const safeP = p && typeof p === 'object' ? p : {};
          const keys = sanitizeProfileKeys(safeP.keys, def.keys, base.macros.length);
          const validMode = DATA.BACKLIGHT_MODES.some((m) => m.value === (safeP.light && safeP.light.mode)) ? safeP.light.mode : 1;
          const bri = clampInt(safeP.light && safeP.light.brightness, 1, 5, 5);
          const spd = clampInt(safeP.light && safeP.light.speed, 1, 5, 3);
          const lastOn = clampInt(safeP.light && safeP.light.lastOnBrightness, 2, 5, bri >= 2 ? bri : 5);
          const hasTrimmedName = typeof safeP.name === 'string' && Boolean(safeP.name.trim());
          return {
            name: hasTrimmedName ? safeP.name.trim().slice(0, 18) : def.name,
            customName: Boolean(safeP.customName) || (idx >= 3 && hasTrimmedName),
            light: { mode: validMode, brightness: bri, speed: spd, lastOnBrightness: lastOn },
            lightMemory: sanitizeLightMemory(safeP.lightMemory),
            keys
          };
        });
        base.activeProfile = clampInt(parsed.activeProfile, 0, base.profiles.length - 1, 0);
      }
      return base;
    } catch (_) {
      return makeDefaultState('en', 'dark', 'black');
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      if (typeof showToast === 'function') showToast(t('toastStorageErr'), 'warn');
    }
  }

  // ==================== RUNTIME STATE ====================
  let state = loadState();
  let activeTab = 'remap';
  let activeCat = 'standard';
  let selectedPos = -1;
  let isKeyTesting = false;
  let isSyncing = false;
  let isRefreshingConn = false;
  let selectedMacroIdx = state.macros.length > 0 ? 0 : -1;
  let isRecording = false;
  let isPreviewingMacro = false;
  let macroPreviewTimer = null;
  let macroPreviewStepIdx = -1;
  let recDelayMode = 'real';
  let recLastTs = 0;
  let manualCapturedCode = 0;
  const recordedDownKeys = new Set();

  const scState = {
    mods: { ctrl: false, shift: false, alt: false, win: false },
    keyCode: 0,
    keyLabel: ''
  };

  let toastExpandTimer = null;
  let toastSwapTimer = null;
  let toastHoldTimer = null;
  let toastHideTimer = null;
  let modalResolver = null;
  let lightDebounceTimer = null;
  let macroSyncTimer = null;
  let keySyncInFlight = false;
  let keySyncQueued = false;
  let lastHwLightSig = null;
  let lastHwKeySig = null;
  const PHOTO_X0 = (43 / 1914) * 100;
  const PHOTO_Y0 = (42 / 796) * 100;
  const PHOTO_UX = (111.2 / 1914) * 100;
  const PHOTO_UY = (111.2 / 796) * 100;

  function getPhotoKeyY(k) {
    if (k.y === 0) return 0;
    if (k.code === 82) return 4.46;
    if (k.code === 80 || k.code === 81 || k.code === 79) return 5.46;
    return k.y - 0.007;
  }

  let knobEl = null;
  let knobActiveSlot = null;
  let knobSpareSlot = null;
  let knobClickTimer = null;
  let knobVolShowTimer = null;
  let lastKnobTurnTs = 0;
  let volChangedWhileMuted = false;
  let capsDotEl = null;
  let isKnobPressed = false;
  let systemVolume = null;
  let isSystemMuted = false;
  let audioSyncTimer = null;
  const hitByCode = new Map();
  const posByCode = new Map();
  let pressLitByPos = [];

  // ===== TRUE PER-KEY 480x200 OPTICAL LED ENGINE (82-KEY PHYSICAL GEOMETRY) =====
  const LED_CW = 480;
  const LED_CH = 200;
  const LED_PXU_X = LED_CW * PHOTO_UX / 100;
  const LED_PXU_Y = LED_CH * PHOTO_UY / 100;
  const LED_PLATE_PAD = 0.18 * LED_PXU_X;
  const LED_BOUNCE_PAD = 0.28 * LED_PXU_X;
  const LED_TWO_PI = Math.PI * 2;

  // Mode 13 (Marquee): Exact 82-key CCW inward rectangular spiral starting at Del -> ending at U/I/O/J/K/L core
  const MARQUEE_ORDER = [
    76, 69, 68, 67, 66, 65, 64, 63, 62, 61, 60, 59, 58, 41, // Row 0 R->L: Del -> Esc (14)
    53, 43, 57, 225, 224,                                   // Col 0 T->B: ~ -> LCtrl (5)
    227, 226, 44, 230, 223, 228, 80, 81, 79,                // Row 5 L->R: LWin -> Right (9)
    77, 78, 75, 74,                                         // Right edge B->T: End -> Home (4)
    42, 46, 45, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30,     // Row 1 R->L: Bksp -> 1 (13)
    20, 4, 29,                                              // Col 1 T->B: Q -> A -> Z (3)
    27, 6, 25, 5, 17, 16, 54, 55, 56, 229, 82,              // Row 4 L->R: X -> Up (11)
    40, 49,                                                 // Inner right B->T: Enter -> \ (2)
    48, 47, 19, 18, 12, 24, 28, 23, 21, 8, 26,              // Row 2 R->L: ] -> W (11)
    22, 7, 9, 10, 11, 13, 14, 15, 51, 52                    // Row 3 L->R: S -> ' (10)
  ];

  // Mode 15 (Snake Marquee): Exact continuous 82-key physical serpentine starting at Del (0 pauses, 0 phantom gaps)
  const SNAKE_ORDER = [
    76, 69, 68, 67, 66, 65, 64, 63, 62, 61, 60, 59, 58, 41,     // Row 0 R->L: Del -> Esc (14)
    53, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 45, 46, 42, 74, // Row 1 L->R: ~ -> Bksp -> Home (15)
    75, 49, 48, 47, 19, 18, 12, 24, 28, 23, 21, 8, 26, 20, 43,  // Row 2 R->L: PgUp -> \ -> Tab (15)
    57, 4, 22, 7, 9, 10, 11, 13, 14, 15, 51, 52, 40, 78,        // Row 3 L->R: Caps -> Enter -> PgDn (14)
    77, 82, 229, 56, 55, 54, 16, 17, 5, 25, 6, 27, 29, 225,     // Row 4 R->L: End -> Up -> RShift -> LShift (14)
    224, 227, 226, 44, 230, 223, 228, 80, 81, 79                // Row 5 L->R: LCtrl -> Right (10)
  ];

  const MARQUEE_RANK = new Map(MARQUEE_ORDER.map((code, idx) => [code, idx]));
  const SNAKE_RANK = new Map(SNAKE_ORDER.map((code, idx) => [code, idx]));

  let ledCtxP = null;
  let ledCtxB = null;
  let ledCtxL = null;
  let ledSprites = null;
  let ledKeys = [];
  let ledIntensities = new Float32Array(0);
  let ledReactiveKey = new Float32Array(0);
  const ledHeldKeys = new Set();

  let ledRafId = 0;
  let ledLastTs = 0;
  let ledPhase = 0;
  let ledStarPhase = 0;
  let ledRipples = [];
  let ledColWalls = [];
  let ledBeams = [];

  function bakeLedSprite(wPx, hPx, padPx, rgb, feather) {
    const c = document.createElement('canvas');
    c.width = Math.ceil(wPx + padPx * 2);
    c.height = Math.ceil(hPx + padPx * 2);
    const g = c.getContext('2d');
    g.filter = `blur(${feather}px)`;
    g.fillStyle = `rgb(${rgb})`;
    const inset = padPx * 0.55;
    const r = Math.min(wPx, hPx) * 0.16;
    const x = inset;
    const y = inset;
    const w = c.width - inset * 2;
    const h = c.height - inset * 2;
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
    g.fill();
    return c;
  }

  function initLedEngine() {
    const cvP = $('kbCvPlate');
    const cvB = $('kbCvBounce');
    const cvL = $('kbCvLegend');
    if (!cvP || !cvB || !cvL) return;
    ledCtxP = cvP.getContext('2d');
    ledCtxB = cvB.getContext('2d');
    ledCtxL = cvL.getContext('2d');

    if (!ledSprites) {
      ledSprites = {
        white: { plate: new Map(), bounce: new Map(), legend: '14, 152, 255' },
        black: { plate: new Map(), bounce: new Map(), legend: '255, 255, 255' }
      };
    }
    const colors = {
      white: { plate: '42, 166, 255', bounce: '64, 180, 255' },
      black: { plate: '252, 254, 255', bounce: '246, 250, 255' }
    };

    const totalKeys = DATA.LAYOUT_KEYS.length;
    const starPhases = new Array(totalKeys).fill(-1);
    const STAR_BUCKETS = 32;
    const starBucketCount = new Array(STAR_BUCKETS).fill(0);
    for (let step = 0; step < totalKeys; step++) {
      const idx = (step * 29 + 7) % totalKeys;
      const a = DATA.LAYOUT_KEYS[idx];
      const ax = a.x + a.w / 2;
      const ay = a.y + a.h / 2;
      let bestB = 0;
      let bestScore = -1e9;
      for (let b = 0; b < STAR_BUCKETS; b++) {
        const cand = (b + 0.5) / STAR_BUCKETS;
        let minGap = 1.0;
        let sumScore = 0;
        for (let j = 0; j < totalKeys; j++) {
          if (starPhases[j] < 0) continue;
          const bj = DATA.LAYOUT_KEYS[j];
          const dist = Math.hypot(ax - (bj.x + bj.w / 2), ay - (bj.y + bj.h / 2));
          if (dist > 2.3) continue;
          let gap = Math.abs(cand - starPhases[j]);
          if (gap > 0.5) gap = 1 - gap;
          if (dist < 1.45 && gap < minGap) minGap = gap;
          sumScore += gap / (dist * dist + 0.2);
        }
        const score = minGap * 12 + sumScore * 0.14 - starBucketCount[b] * 0.35;
        if (score > bestScore) {
          bestScore = score;
          bestB = b;
        }
      }
      starPhases[idx] = (bestB + 0.5) / STAR_BUCKETS;
      starBucketCount[bestB]++;
    }

    ledKeys = DATA.LAYOUT_KEYS.map((k, idx) => {
      const py = getPhotoKeyY(k);
      const lN = (PHOTO_X0 + k.x * PHOTO_UX) / 100;
      const tN = (PHOTO_Y0 + py * PHOTO_UY) / 100;
      const kx = k.x + k.w * 0.5;
      const ky = py + k.h * 0.5;
      const dCx = kx - 7.65;
      const dCy = (ky - 2.75) * 1.15;
      const pfAng = Math.atan2((ky - 2.8) * 1.25, kx - 9.2);
      const wrDist = Math.hypot((kx - 10.2) / 9.2, (ky - 2.8) / 4.2);
      const bCx = kx - 8.55;
      const bCy = (ky - 2.55) * 1.25;
      const blRadCore = Math.min(1, Math.hypot(kx - 9.0, (ky - 2.6) * 1.25) / 9.4);
      const sprKey = `${(k.w * LED_PXU_X).toFixed(2)}x${(k.h * LED_PXU_Y).toFixed(2)}`;
      ['white', 'black'].forEach((ed) => {
        if (!ledSprites[ed].plate.has(sprKey)) {
          ledSprites[ed].plate.set(sprKey, bakeLedSprite(k.w * LED_PXU_X, k.h * LED_PXU_Y, LED_PLATE_PAD, colors[ed].plate, LED_PLATE_PAD * 0.42));
          ledSprites[ed].bounce.set(sprKey, bakeLedSprite(k.w * LED_PXU_X, k.h * LED_PXU_Y, LED_BOUNCE_PAD, colors[ed].bounce, LED_BOUNCE_PAD * 0.45));
        }
      });
      return {
        row: k.row,
        kx,
        ky,
        wmAng: Math.atan2(dCy, dCx),
        pfAng,
        wrDist,
        blRadN: Math.min(1, Math.hypot(bCx, bCy) / 9.2),
        blAng: Math.atan2(bCy, bCx),
        blRadCore,
        marqueePos: MARQUEE_RANK.has(k.code) ? MARQUEE_RANK.get(k.code) : idx,
        snakePos: SNAKE_RANK.has(k.code) ? SNAKE_RANK.get(k.code) : idx,
        starPh: starPhases[idx],
        sprKey,
        px: lN * LED_CW,
        py: tN * LED_CH,
        pw: k.w * LED_PXU_X,
        ph: k.h * LED_PXU_Y
      };
    });

    ledIntensities = new Float32Array(ledKeys.length);
    ledReactiveKey = new Float32Array(ledKeys.length);
  }

  function clearLedCanvases() {
    if (!ledCtxP || !ledCtxB || !ledCtxL) return;
    ledCtxP.globalCompositeOperation = 'source-over';
    ledCtxP.clearRect(0, 0, LED_CW, LED_CH);
    ledCtxB.globalCompositeOperation = 'source-over';
    ledCtxB.clearRect(0, 0, LED_CW, LED_CH);
    ledCtxL.clearRect(0, 0, LED_CW, LED_CH);
  }

  function resetLedTransients() {
    ledPhase = 0;
    ledLastTs = performance.now();
    ledRipples = [];
    ledBeams = [];
    ledColWalls = [];
    ledReactiveKey.fill(0);
  }

  function ledEdgeFill(val, limit, fw) {
    if (val <= limit) return 1;
    if (val >= limit + fw) return 0;
    return 0.5 + 0.5 * Math.cos(((val - limit) / fw) * Math.PI);
  }

  function ledRibbonBand(s, head, len, edge) {
    const d = head - s;
    if (d < 0 || d > len) return 0;
    if (d < edge) return 0.5 - 0.5 * Math.cos((d / edge) * Math.PI);
    if (d > len - edge) return 0.5 - 0.5 * Math.cos(((len - d) / edge) * Math.PI);
    return 1;
  }

  function triggerLedKeyEvent(pos) {
    const k = ledKeys[pos];
    if (!k) return;
    ledReactiveKey[pos] = 1.0;
    const prof = activeProfileObj();
    const m = getModeMeta(prof.light.mode).anim;
    if (m === 'sparkle-fast') {
      ledColWalls.push({ x: k.kx, d: 0 });
      if (ledColWalls.length > 6) ledColWalls.shift();
    } else if (m === 'reactive-key') {
      ledBeams.push({ row: k.row, x: k.kx, d: 0 });
      if (ledBeams.length > 6) ledBeams.shift();
    } else if (m === 'ripple-in') {
      ledRipples.push({ x: k.kx, d: 0 });
      if (ledRipples.length > 6) ledRipples.shift();
    }
  }

  function updateLedField(dt) {
    const prof = activeProfileObj();
    const spdLv = clampInt(prof.light.speed, 1, 5, 3);
    const sp = SPEED_MULT[spdLv - 1];
    ledPhase += dt * sp;
    ledStarPhase = (ledStarPhase + dt * STAR_SPEED_CPS[spdLv - 1]) % 1000;
    const m = getModeMeta(prof.light.mode).anim;
    const n = ledKeys.length;

    const decayRate = (m === 'reactive-trail' ? 2.15 : m === 'ripple-in' ? 2.4 : 2.2) * sp;
    for (let i = 0; i < n; i++) {
      if (ledHeldKeys.has(i)) ledReactiveKey[i] = 1.0;
      else if (ledReactiveKey[i] > 0) ledReactiveKey[i] = Math.max(0, ledReactiveKey[i] - dt * decayRate);
    }

    const wallSpd = 25.0 * sp;
    for (let i = ledColWalls.length - 1; i >= 0; i--) {
      ledColWalls[i].d += dt * wallSpd;
      if (ledColWalls[i].d > 22) ledColWalls.splice(i, 1);
    }
    const beamSpd = 24.0 * sp;
    for (let i = ledBeams.length - 1; i >= 0; i--) {
      ledBeams[i].d += dt * beamSpd;
      if (ledBeams[i].d > 22) ledBeams.splice(i, 1);
    }
    const rippleSpd = 26.0 * sp;
    for (let i = ledRipples.length - 1; i >= 0; i--) {
      ledRipples[i].d += dt * rippleSpd;
      if (ledRipples[i].d > 16) ledRipples.splice(i, 1);
    }

    const p = ledPhase;
    for (let i = 0; i < n; i++) {
      const k = ledKeys[i];
      let v = 0;

      switch (m) {
        case 'static':
          v = 1.0;
          break;

        case 'breath': {
          const cyc = (p * 0.38) % 1;
          v = cyc < 0.86 ? Math.pow(Math.sin((cyc / 0.86) * Math.PI), 1.45) : 0;
          break;
        }

        case 'rotate-cw': {
          // 03. Kincir Angin — Opposing 180° bowtie shutter wedges (TR+BL / TL+BR) around G/H/U/I (3.4s)
          const cyc = (p * 0.294) % 1;
          const aMod = ((k.wmAng % Math.PI) + Math.PI) % Math.PI;
          const aRel = ((aMod - Math.PI * 0.5) + Math.PI) % Math.PI; // 0 = vertical seam, 0..pi/2 = TR+BL, pi/2..pi = BR+TL
          const seam = Math.exp(-Math.pow(Math.min(aRel, Math.PI - aRel) / 0.16, 2));
          const fw = 0.26;
          const halfPi = Math.PI * 0.5;
          if (cyc < 0.26) {
            const lim = -fw + (cyc / 0.26) * (Math.PI + fw);
            v = Math.max(seam, ledEdgeFill(aRel, lim, fw));
          } else if (cyc < 0.34) {
            v = 1.0;
          } else if (cyc < 0.54) {
            const lim = -fw + ((cyc - 0.34) / 0.20) * (halfPi + fw);
            v = aRel >= halfPi ? 1.0 : Math.max(0, 1 - ledEdgeFill(aRel, lim, fw));
          } else if (cyc < 0.72) {
            const lim = -fw + ((cyc - 0.54) / 0.18) * (halfPi + fw);
            v = aRel >= halfPi ? 1.0 : ledEdgeFill(aRel, lim, fw);
          } else if (cyc < 0.78) {
            v = 1.0;
          } else {
            const t = (cyc - 0.78) / 0.22;
            const lim = -fw + t * (Math.PI + fw);
            v = Math.max(seam * t, 1 - ledEdgeFill(aRel, lim, fw));
          }
          break;
        }

        case 'wave-lr': {
          // 04. Aliran Gelombang — Smooth vertical wave gliding Left -> Right (1.53s)
          const u = ((k.kx / 16.45 - p * 0.65) % 1 + 1) % 1;
          v = Math.pow(0.5 + 0.5 * Math.cos(u * LED_TWO_PI), 1.35);
          break;
        }

        case 'stream-rl': {
          // 05. Cahaya Mengalir — Vertical split wave expanding Left & Right from I/O/P/L/K (1.30s)
          const u = ((Math.abs(k.kx - 10.2) / 11.5 - p * 0.77) % 1 + 1) % 1;
          v = Math.pow(0.5 + 0.5 * Math.cos(u * LED_TWO_PI), 1.45);
          break;
        }

        case 'diag-tl': {
          // 06. Aliran Diagonal — Two opposing dark fan-blade shadows rotating CW simultaneously
          const w = 0.5 + 0.5 * Math.cos(2 * (k.pfAng - p * 1.45));
          v = Math.pow(w, 1.65);
          break;
        }

        case 'ripple-out': {
          // 07. Riak Air — Auto-animated concentric ripples dispersing outward from center-right I/O/P/K/L
          const u = ((k.wrDist * 1.15 - p * 0.72) % 1 + 1) % 1;
          v = Math.pow(0.5 + 0.5 * Math.cos(u * LED_TWO_PI), 1.45);
          break;
        }

        case 'sparkle-fast': {
          // 08. Kilau Titik — Reactive twin full-height vertical column curtains shooting left & right
          v = 0;
          for (let ci = 0; ci < ledColWalls.length; ci++) {
            const cw = ledColWalls[ci];
            const dist = Math.abs(Math.abs(k.kx - cw.x) - cw.d);
            if (dist < 3.8) {
              const e = Math.pow(Math.cos((dist / 3.8) * (Math.PI / 2)), 1.2) * Math.max(0, 1 - cw.d / 22);
              if (e > v) v = e;
            }
          }
          break;
        }

        case 'reactive-key': {
          // 09. Nyala Ditekan — One-shot flowing horizontal single-row pulse (never stays stuck lit when held)
          v = 0;
          for (let bi = 0; bi < ledBeams.length; bi++) {
            const bm = ledBeams[bi];
            if (bm.row !== k.row) continue;
            const dist = Math.abs(Math.abs(k.kx - bm.x) - bm.d);
            if (dist < 3.4) {
              const e = Math.pow(Math.cos((dist / 3.4) * (Math.PI / 2)), 1.25) * Math.max(0, 1 - bm.d / 22);
              if (e > v) v = e;
            }
          }
          break;
        }

        case 'reactive-trail':
          // 10. Jejak Salju — Reactive single-key bright glow + smooth fade (idle dark)
          v = ledReactiveKey[i];
          break;

        case 'ripple-in': {
          // 11. Riak Tombol — Inverted Dot Sparkle: idle 100% lit, press sends compact subtle shadow waves L & R
          let dark = ledReactiveKey[i] * 0.62;
          for (let ri = 0; ri < ledRipples.length; ri++) {
            const rp = ledRipples[ri];
            const dist = Math.abs(Math.abs(k.kx - rp.x) - rp.d);
            if (dist < 2.2) {
              const d = 0.70 * Math.pow(Math.cos((dist / 2.2) * (Math.PI / 2)), 1.35) * Math.max(0, 1 - rp.d / 16);
              if (d > dark) dark = d;
            }
          }
          v = Math.max(0.24, 1 - dark);
          break;
        }

        case 'blossom': {
          // 12. Mekar — Fast 3.6s 3-row sweeping block (Top L->R, Bottom R->L, Top L->R) -> U/I/O/J/K/L core -> boom & wipe
          const cyc = (p * 0.275) % 1;
          const coreBox = Math.exp(-Math.pow((k.kx - 9.0) / 2.35, 4) - Math.pow((k.ky - 2.55) / 1.45, 4));
          if (cyc < 0.70) {
            const head = (cyc / 0.70) * 44.5;
            if (k.row <= 2) {
              v = Math.max(
                ledRibbonBand(k.kx, head, 12.0, 1.5),
                ledRibbonBand(32.9 + k.kx, head, 12.0, 1.5)
              );
            } else {
              v = ledRibbonBand(32.9 - k.kx, head, 12.0, 1.5);
            }
            if (cyc > 0.58) {
              const blend = (cyc - 0.58) / 0.12;
              v = Math.max(v * (1 - blend * 0.85), coreBox * blend);
            }
          } else if (cyc < 0.78) {
            v = coreBox;
          } else if (cyc < 0.88) {
            const t = (cyc - 0.78) / 0.10;
            const front = 0.24 + t * 1.12;
            v = k.blRadCore < front ? 1.0 : Math.max(0, 1 - (k.blRadCore - front) / 0.16);
          } else {
            const t = (cyc - 0.88) / 0.12;
            const wipe = t * 1.32;
            v = k.blRadCore > wipe ? 1.0 : Math.max(0, 1 - (wipe - k.blRadCore) / 0.18);
          }
          break;
        }

        case 'marquee': {
          // 13. Lampu Berjalan — 5.2s exact 82-key CCW inward spiral snake from Del -> U/I/O/J/K/L core -> boom & wipe
          const cyc = (p * 0.192) % 1;
          const coreBox = Math.exp(-Math.pow((k.kx - 9.0) / 2.35, 4) - Math.pow((k.ky - 2.55) / 1.45, 4));
          if (cyc < 0.64) {
            const head = (cyc / 0.64) * 98;
            const d = head - k.marqueePos;
            v = (d >= 0 && d < 32) ? (d < 20 ? 1.0 : Math.pow(1 - (d - 20) / 12, 1.25)) : 0;
            if (cyc > 0.54) {
              const blend = (cyc - 0.54) / 0.10;
              v = Math.max(v * (1 - blend * 0.7), coreBox * blend);
            }
          } else if (cyc < 0.72) {
            v = coreBox;
          } else if (cyc < 0.85) {
            const t = (cyc - 0.72) / 0.13;
            const front = 0.24 + t * 1.12;
            v = k.blRadCore < front ? 1.0 : Math.max(0, 1 - (k.blRadCore - front) / 0.16);
          } else {
            const t = (cyc - 0.85) / 0.15;
            const wipe = t * 1.32;
            v = k.blRadCore > wipe ? 1.0 : Math.max(0, 1 - (wipe - k.blRadCore) / 0.18);
          }
          break;
        }

        case 'rotate-ccw': {
          // 14. Badai Putar — 4.2s twin opposing 180° spiral arms tightening into center -> burst
          const cyc = (p * 0.238) % 1;
          if (cyc < 0.72) {
            const prog = cyc / 0.72;
            const rTarget = 1.02 - prog * 1.02;
            const armAng = 2 * (k.blAng - (-2.55 + prog * Math.PI * 1.45));
            const armW = Math.pow(0.5 + 0.5 * Math.cos(armAng), 1.85);
            const radW = Math.exp(-Math.pow((k.blRadN - rTarget) / 0.36, 2));
            const coreW = prog > 0.75 ? Math.exp(-Math.pow(k.blRadN / 0.28, 2)) * ((prog - 0.75) / 0.25) : 0;
            v = Math.min(1, Math.max(armW * radW * 1.2, coreW));
          } else if (cyc < 0.85) {
            const t = (cyc - 0.72) / 0.13;
            const front = 0.22 + t * 1.05;
            v = k.blRadN < front ? 1.0 : Math.max(0, 1 - (k.blRadN - front) / 0.18);
          } else {
            const t = (cyc - 0.85) / 0.15;
            const wipe = t * 1.25;
            v = k.blRadN > wipe ? 1.0 : Math.max(0, 1 - (wipe - k.blRadN) / 0.20);
          }
          break;
        }

        case 'snake': {
          // 15. Ular Berjalan — Continuous 82-key serpentine always starting cleanly at Del (top), zero wrap ghost on lap 1
          const rawHead = p * 34.5;
          const head = rawHead % 82;
          const dist = rawHead < 82 ? (rawHead - k.snakePos) : ((head - k.snakePos + 82) % 82);
          v = (dist >= 0 && dist < 11)
            ? 1.0
            : ((dist >= 11 && dist < 17) ? Math.pow(1 - (dist - 11) / 6, 1.3) : 0);
          break;
        }

        case 'starry': {
          // 16. Berbintang — Smooth organic breathing twinkle across ~80% lit keyboard
          const u = (ledStarPhase + k.starPh) % 1;
          const wave = 0.5 + 0.5 * Math.cos(u * LED_TWO_PI);
          v = wave < 0.10 ? 0 : Math.pow((wave - 0.10) / 0.90, 0.72);
          break;
        }

        case 'wave-tb': {
          // 17. Arus Vertikal — 4.2s opposing even/odd row comets reversing direction
          const cyc = (p * 0.476) % 2;
          const rev = cyc >= 1;
          const t = rev ? (cyc - 1) : cyc;
          const goRight = (k.row % 2 === 0) !== rev;
          const head = goRight ? (-3.2 + t * 23.0) : (19.6 - t * 23.0);
          const d = Math.abs(k.kx - head);
          v = d < 3.8 ? Math.pow(Math.cos((d / 3.8) * (Math.PI / 2)), 1.3) : 0;
          break;
        }

        case 'diag-tr': {
          // 18. Geser Diagonal — Solid ~55%-wide diagonal curtain alternating / and \
          const cyc = (p * 0.62) % 2;
          const isBack = cyc >= 1;
          const t = isBack ? (cyc - 1) : cyc;
          const pos = isBack
            ? (k.kx + (5.8 - k.ky) * 1.15) / 23.0
            : (k.kx + k.ky * 1.15) / 23.0;
          const center = isBack ? (1.28 - t * 1.56) : (-0.28 + t * 1.56);
          const d = Math.abs(pos - center);
          v = d < 0.24 ? 1.0 : (d < 0.36 ? Math.cos(((d - 0.24) / 0.12) * (Math.PI / 2)) : 0);
          break;
        }

        case 'sine': {
          // 19. Gelombang Sinus — Thick ~3.2-row Sine ribbon moving Right -> Left
          const sinRow = 2.6 + 2.35 * Math.sin((k.kx / 11.5) * LED_TWO_PI + p * 3.45);
          const dRow = Math.abs(k.ky - sinRow);
          v = dRow < 1.35 ? 1.0 : (dRow < 2.45 ? Math.cos(((dRow - 1.35) / 1.10) * (Math.PI / 2)) : 0);
          break;
        }
      }

      ledIntensities[i] = v < 0.005 ? 0 : (v > 1 ? 1 : v);
    }
  }

  function renderLedField() {
    if (!ledCtxP || !ledCtxB || !ledCtxL || !ledSprites) return;
    const S = ledSprites[state.edition === 'black' ? 'black' : 'white'];
    const lgPow = state.edition === 'black' ? 0.80 : 0.68;
    clearLedCanvases();
    ledCtxP.globalCompositeOperation = 'lighten';
    ledCtxB.globalCompositeOperation = 'lighten';

    const n = ledKeys.length;
    for (let i = 0; i < n; i++) {
      const v = ledIntensities[i];
      if (v > 0) {
        const k = ledKeys[i];
        ledCtxP.globalAlpha = v;
        ledCtxP.drawImage(S.plate.get(k.sprKey), k.px - LED_PLATE_PAD, k.py - LED_PLATE_PAD);
        ledCtxB.globalAlpha = v;
        ledCtxB.drawImage(S.bounce.get(k.sprKey), k.px - LED_BOUNCE_PAD, k.py - LED_BOUNCE_PAD);
        ledCtxL.fillStyle = `rgba(${S.legend}, ${Math.pow(v, lgPow).toFixed(3)})`;
        ledCtxL.fillRect(k.px + 1.5, k.py + 1.5, Math.max(1, k.pw - 3), Math.max(1, k.ph - 3));
      }
      if (ledHeldKeys.has(i) && pressLitByPos[i]) {
        pressLitByPos[i].style.opacity = v > 0 ? Math.pow(v, lgPow).toFixed(3) : '0';
      }
    }
    ledCtxP.globalAlpha = 1;
    ledCtxB.globalAlpha = 1;
  }

  function ledFrameTick(ts) {
    ledRafId = 0;
    const prof = activeProfileObj();
    const meta = getModeMeta(prof.light.mode);
    const isOff = clampInt(prof.light.brightness, 1, 5, 5) <= 1;
    if (activeTab !== 'lighting' || isOff || meta.anim === 'static' || document.hidden) {
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (ts - ledLastTs) / 1000));
    ledLastTs = ts;
    updateLedField(dt);
    renderLedField();
    ledRafId = requestAnimationFrame(ledFrameTick);
  }

  function syncLedLoop() {
    if (!ledCtxP || !ledKeys.length) return;
    const prof = activeProfileObj();
    const meta = getModeMeta(prof.light.mode);
    const isOff = clampInt(prof.light.brightness, 1, 5, 5) <= 1;
    const shouldAnimate = activeTab === 'lighting' && !isOff && meta.anim !== 'static' && !document.hidden;

    if (shouldAnimate) {
      if (!ledRafId) {
        ledLastTs = performance.now();
        updateLedField(0);
        renderLedField();
        ledRafId = requestAnimationFrame(ledFrameTick);
      }
      return;
    }

    if (ledRafId) {
      cancelAnimationFrame(ledRafId);
      ledRafId = 0;
    }

    if (isOff || activeTab !== 'lighting') {
      clearLedCanvases();
      for (let i = 0; i < pressLitByPos.length; i++) {
        if (pressLitByPos[i]) pressLitByPos[i].style.opacity = '0';
      }
    } else if (meta.anim === 'static') {
      ledIntensities.fill(1.0);
      renderLedField();
      for (let i = 0; i < pressLitByPos.length; i++) {
        if (pressLitByPos[i]) pressLitByPos[i].style.opacity = '1';
      }
    }
  }

  function syncKnobTitle(vol) {
    if (!knobEl) return;
    knobEl.title = `${t('knobLabel')}${vol !== null ? ` (${vol}%)` : ''} — ${t('knobSub')}`;
  }

  function showKnobVolumeBriefly() {
    if (!knobEl || isSystemMuted) return;
    knobEl.classList.add('is-vol-shown');
    if (knobVolShowTimer) clearTimeout(knobVolShowTimer);
    knobVolShowTimer = setTimeout(() => {
      knobVolShowTimer = null;
      if (knobEl) knobEl.classList.remove('is-vol-shown');
    }, 750);
  }

  function setKnobSlotText(slotEl, text) {
    if (!slotEl) return;
    const inner = slotEl.firstElementChild;
    if (inner) inner.textContent = text;
    else slotEl.textContent = text;
  }

  function applySystemAudioState(vol, muted, animateTick) {
    const prevVol = systemVolume;
    const prevMuted = isSystemMuted;
    const clampedVol = typeof vol === 'number' && Number.isFinite(vol)
      ? Math.max(0, Math.min(100, Math.round(vol)))
      : prevVol;
    const changed = prevVol !== null && clampedVol !== null && clampedVol !== prevVol;

    systemVolume = clampedVol;
    isSystemMuted = Boolean(muted);

    if (!knobEl || !knobActiveSlot || !knobSpareSlot) return;
    knobEl.classList.toggle('is-muted', isSystemMuted);
    syncKnobTitle(systemVolume);

    const text = systemVolume !== null ? String(systemVolume) : '—';

    if (isSystemMuted) {
      if (changed) volChangedWhileMuted = true;
      if (knobVolShowTimer) {
        clearTimeout(knobVolShowTimer);
        knobVolShowTimer = null;
      }
      knobEl.classList.remove('is-vol-shown');
      setKnobSlotText(knobActiveSlot, text);
      knobActiveSlot.className = 'knob-val-layer is-live';
      knobSpareSlot.className = 'knob-val-layer';
      if (isKeyTesting && (changed || animateTick)) {
        $('keyTestLast').textContent = `${t('knobLabel')}: MUTE`;
      }
      return;
    }

    const turnedRecently = (performance.now() - lastKnobTurnTs) < 450;
    const shouldShowVol = changed || (prevMuted && (volChangedWhileMuted || turnedRecently));
    volChangedWhileMuted = false;

    if (!animateTick || prevVol === null) {
      setKnobSlotText(knobActiveSlot, text);
      knobActiveSlot.className = 'knob-val-layer is-live';
      knobSpareSlot.className = 'knob-val-layer';
      return;
    }

    if (shouldShowVol) {
      if (!knobEl.classList.contains('is-vol-shown')) {
        setKnobSlotText(knobActiveSlot, text);
        knobActiveSlot.className = 'knob-val-layer is-live';
        knobSpareSlot.className = 'knob-val-layer';
        showKnobVolumeBriefly();
      } else {
        const outgoing = knobActiveSlot;
        const incoming = knobSpareSlot;

        setKnobSlotText(incoming, text);
        incoming.classList.remove('is-live', 'is-out');
        incoming.classList.add('is-enter');

        void incoming.offsetWidth;

        outgoing.classList.remove('is-live', 'is-enter');
        outgoing.classList.add('is-out');

        incoming.classList.remove('is-enter');
        incoming.classList.add('is-live');

        knobActiveSlot = incoming;
        knobSpareSlot = outgoing;
        showKnobVolumeBriefly();
      }
    } else if (prevMuted && !isSystemMuted) {
      if (knobVolShowTimer) {
        clearTimeout(knobVolShowTimer);
        knobVolShowTimer = null;
      }
      knobEl.classList.remove('is-vol-shown');
    }

    if (isKeyTesting && (changed || animateTick)) {
      $('keyTestLast').textContent = `${t('knobLabel')}: ${isSystemMuted ? 'MUTE' : (systemVolume !== null ? `${systemVolume}%` : '—')}`;
    }
  }

  function updateKnobIdleDisplay() {
    applySystemAudioState(systemVolume, isSystemMuted, false);
  }

  async function syncWindowsAudioState() {
    try {
      if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
        const res = await window.__TAURI__.core.invoke('get_system_audio_state');
        if (Array.isArray(res) && res.length >= 2) {
          applySystemAudioState(res[0], Boolean(res[1]), false);
        }
      }
    } catch (_) {}
  }

  function syncCapsIndicator(e) {
    if (!capsDotEl) return;
    if (e && typeof e.getModifierState === 'function') {
      capsDotEl.classList.toggle('is-on', Boolean(e.getModifierState('CapsLock')));
    }
  }

  function scheduleAudioStateRefresh(delayMs) {
    if (audioSyncTimer) clearTimeout(audioSyncTimer);
    audioSyncTimer = setTimeout(() => {
      audioSyncTimer = null;
      syncWindowsAudioState();
    }, delayMs || 45);
  }

  const hoverGliderContainers = [];

  function ensureHoverGlider(containerEl) {
    if (!containerEl) return null;
    let glider = containerEl.querySelector(':scope > .ui-hover-glider');
    if (!glider) {
      glider = document.createElement('span');
      glider.className = 'ui-hover-glider';
      glider.setAttribute('aria-hidden', 'true');
      containerEl.insertBefore(glider, containerEl.firstChild);
    }
    return glider;
  }

  function ensureActiveGlider(containerEl, railPos) {
    if (!containerEl) return null;
    let glider = containerEl.querySelector(':scope > .ui-active-glider');
    if (!glider) {
      glider = document.createElement('span');
      glider.className = 'ui-active-glider is-empty';
      glider.setAttribute('aria-hidden', 'true');
      if (railPos !== 'none') {
        const rail = document.createElement('span');
        rail.className = `ui-rail-bar ui-rail-${railPos || 'left'}`;
        rail.setAttribute('aria-hidden', 'true');
        glider.appendChild(rail);
      }
      const hover = containerEl.querySelector(':scope > .ui-hover-glider');
      if (hover && hover.nextSibling) containerEl.insertBefore(glider, hover.nextSibling);
      else containerEl.appendChild(glider);
    }
    return glider;
  }

  function attachMagneticHover(containerEl, itemSelector, opts) {
    if (!containerEl || containerEl.dataset.hoverReady === '1') return;
    containerEl.dataset.hoverReady = '1';
    const options = opts || {};
    const hoverGlider = ensureHoverGlider(containerEl);
    if (!hoverGlider) return;

    let hoverInside = false;
    let lastItem = null;
    let hoveredItem = null;

    const clearHoveredItem = () => {
      if (hoveredItem) {
        hoveredItem.classList.remove('is-hovered');
        hoveredItem = null;
      }
    };
    const setHoveredItem = (item) => {
      if (hoveredItem && hoveredItem !== item) hoveredItem.classList.remove('is-hovered');
      hoveredItem = item || null;
      if (hoveredItem) hoveredItem.classList.add('is-hovered');
    };

    const hideHover = () => {
      hoverInside = false;
      lastItem = null;
      clearHoveredItem();
      containerEl.querySelectorAll('.is-hovered').forEach((n) => n.classList.remove('is-hovered'));
      hoverGlider.classList.remove('is-visible');
    };
    containerEl._hideHoverGlider = hideHover;
    hoverGliderContainers.push(containerEl);

    const moveHover = (item, snap) => {
      const w = item.offsetWidth;
      const h = item.offsetHeight;
      if (w <= 0 || h <= 0) return;
      if (snap) hoverGlider.classList.remove('is-ready');
      hoverGlider.style.width = `${w}px`;
      hoverGlider.style.height = `${h}px`;
      hoverGlider.style.transform = `translate3d(${item.offsetLeft}px, ${item.offsetTop}px, 0)`;
      if (snap) {
        void hoverGlider.offsetWidth;
        hoverGlider.classList.add('is-ready');
      }
    };

    containerEl.addEventListener('pointerover', (e) => {
      if (containerEl.classList.contains('is-disabled') || containerEl.classList.contains('is-dragging')) {
        hideHover();
        return;
      }
      if (options.hideOnSelector && e.target.closest(options.hideOnSelector)) {
        clearHoveredItem();
        hoverGlider.classList.remove('is-visible');
        lastItem = null;
        return;
      }
      const item = e.target.closest(itemSelector);
      if (!item || !containerEl.contains(item) || item.disabled) {
        return;
      }
      const isSkipped = Boolean(options.skipSelector && item.matches(options.skipSelector));
      if (item === lastItem) {
        if (!isSkipped && !hoverGlider.classList.contains('is-visible')) {
          moveHover(item, true);
          hoverGlider.classList.add('is-visible');
          setHoveredItem(item);
        }
        return;
      }
      lastItem = item;
      moveHover(item, !hoverInside);
      hoverInside = true;
      if (isSkipped) {
        clearHoveredItem();
        hoverGlider.classList.remove('is-visible');
      } else {
        hoverGlider.classList.add('is-visible');
        setHoveredItem(item);
      }
    });

    containerEl.addEventListener('pointerleave', hideHover);

    if (!options.keepOnClick) {
      containerEl.addEventListener('click', (e) => {
        const item = e.target.closest(itemSelector);
        if (item && containerEl.contains(item)) {
          clearHoveredItem();
          hoverGlider.classList.remove('is-visible');
          lastItem = null;
          requestAnimationFrame(() => {
            if (containerEl.clientWidth === 0 || containerEl.classList.contains('is-disabled') || containerEl.classList.contains('is-dragging')) return;
            if (options.hideOnSelector && containerEl.querySelector(`${options.hideOnSelector}:hover`)) return;
            const cur = containerEl.querySelector(`${itemSelector}:hover`);
            if (!cur || cur.disabled) return;
            if (options.skipSelector && cur.matches(options.skipSelector)) return;
            moveHover(cur, true);
            hoverInside = true;
            lastItem = cur;
            hoverGlider.classList.add('is-visible');
            setHoveredItem(cur);
          });
        }
      });
    }
  }

  function hideAllHoverGliders() {
    hoverGliderContainers.forEach((c) => {
      if (c && typeof c._hideHoverGlider === 'function') c._hideHoverGlider();
    });
  }

  function syncGliderToActive(containerEl, gliderSelector, activeSelector, forceInstant) {
    if (!containerEl) return;
    const glider = containerEl.querySelector(gliderSelector);
    if (!glider) return;
    const cw = containerEl.clientWidth;
    const ch = containerEl.clientHeight;
    if (cw === 0 || ch === 0) {
      containerEl._gliderHidden = true;
      return;
    }
    const activeEl = containerEl.querySelector(activeSelector);
    if (!activeEl) {
      glider.classList.add('is-empty');
      containerEl._gliderHidden = true;
      return;
    }
    const x = activeEl.offsetLeft;
    const y = activeEl.offsetTop;
    const w = activeEl.offsetWidth;
    const h = activeEl.offsetHeight;
    if (w === 0 || h === 0) {
      containerEl._gliderHidden = true;
      return;
    }
    glider.classList.remove('is-empty');
    const boxSig = `${cw}x${ch}`;
    const sizeChanged = Boolean(containerEl._gliderBox && containerEl._gliderBox !== boxSig);
    const needSnap = Boolean(
      !glider.classList.contains('is-ready') ||
      containerEl._gliderHidden ||
      (forceInstant && sizeChanged) ||
      forceInstant === 'always'
    );
    containerEl._gliderHidden = false;
    containerEl._gliderBox = boxSig;

    if (needSnap) glider.classList.remove('is-ready');
    glider.style.width = `${w}px`;
    glider.style.height = `${h}px`;
    glider.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (needSnap) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => glider.classList.add('is-ready'));
      });
    }
  }

  function syncSegmentedGlider(containerEl, forceInstant) {
    if (!containerEl || containerEl.classList.contains('is-dragging')) return;
    const val = containerEl._detentVal || 1;
    syncGliderToActive(containerEl, '.tab-glider', `.seg-pill-btn[data-val="${val}"]`, forceInstant);
  }

  function syncAllGliders(forceInstant) {
    syncGliderToActive(document.querySelector('.sb-nav'), '.sb-nav-glider', '.sb-nav-btn.active', forceInstant);
    syncGliderToActive($('profileGroup'), '.sb-prof-glider', '.prof-row.active', forceInstant);
    syncGliderToActive($('editionGroup'), '.tab-glider', 'button.active', forceInstant);
    const firstSub = document.querySelector('.sub-tab');
    if (firstSub && firstSub.parentElement) {
      syncGliderToActive(firstSub.parentElement, '.tab-glider', '.sub-tab.active', forceInstant);
    }
    syncGliderToActive($('stdGrid'), '.ui-active-glider', '.std-key.is-bound', forceInstant);
    syncGliderToActive($('stdExtraGrid'), '.ui-active-glider', '.std-extra-key.is-bound', forceInstant);
    syncGliderToActive($('mediaGrid'), '.ui-active-glider', '.pick-item.is-bound', forceInstant);
    syncGliderToActive($('shortcutPresetGrid'), '.ui-active-glider', '.pick-item.is-bound', forceInstant);
    syncGliderToActive($('macroBindGrid'), '.ui-active-glider', '.pick-item.is-bound', forceInstant);
    syncGliderToActive($('lightModeGrid'), '.mode-active-glider', '.light-mode-btn.active', forceInstant);
    syncSegmentedGlider($('meterBrightness'), forceInstant);
    syncSegmentedGlider($('meterSpeed'), forceInstant);
    syncGliderToActive($('macroList'), '.ui-active-glider', '.macro-item.active', forceInstant);
    syncGliderToActive($('macroDelayModeGroup'), '.tab-glider', 'button.active', forceInstant);
  }

  // ==================== HELPERS ====================
  function t(key) {
    const dict = DATA.I18N[state.lang] || DATA.I18N.id;
    return dict[key] !== undefined ? dict[key] : key;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function activeProfileObj() {
    return state.profiles[state.activeProfile] || state.profiles[0];
  }

  function getMediaByCode(code2) {
    return DATA.MULTIMEDIA_KEYS.find((m) => m.code2 === code2) || null;
  }

  function getModeMeta(modeVal) {
    return DATA.BACKLIGHT_MODES.find((m) => m.value === modeVal) || DATA.BACKLIGHT_MODES[0];
  }

  function getOrigKeyLabel(origKey) {
    return DATA.HID_TO_LABEL[origKey.code] || origKey.name;
  }

  function formatKeyBinding(info, origKey) {
    if (!info) return getOrigKeyLabel(origKey);
    if (info.type === 0) {
      if (info.code2 === origKey.code) return getOrigKeyLabel(origKey);
      const media = getMediaByCode(info.code2);
      if (media) return state.lang === 'en' ? media.en : media.idLabel;
      return DATA.HID_TO_LABEL[info.code2] || info.keyName || `#${info.code2}`;
    }
    if (info.type === 1) {
      const parts = [];
      if (info.code1 & 1) parts.push('Ctrl');
      if (info.code1 & 2) parts.push('Shift');
      if (info.code1 & 4) parts.push('Alt');
      if (info.code1 & 8) parts.push('Win');
      const mainLabel = DATA.HID_TO_LABEL[info.code2]
        || (info.keyName ? String(info.keyName).split('+').pop() : '')
        || `#${info.code2}`;
      parts.push(mainLabel);
      return parts.join('+');
    }
    if (info.type === 2) {
      const m = state.macros[info.code2];
      if (!m) return info.keyName || 'Macro';
      return (!m.list || m.list.length === 0) ? `M: ${m.name} (0)` : `M: ${m.name}`;
    }
    return getOrigKeyLabel(origKey);
  }

  function isKeyModified(info, origKey) {
    if (!info) return false;
    if (info.type === 1 || info.type === 2) return true;
    return info.code2 !== origKey.code;
  }

  function countSlots(keys) {
    let single = 0;
    let macroOrSc = 0;
    for (let i = 0; i < keys.length && i < DATA.LAYOUT_KEYS.length; i++) {
      const k = keys[i];
      const orig = DATA.LAYOUT_KEYS[i];
      if (!k || !orig) continue;
      if (k.type === 0 && k.code2 !== orig.code) single++;
      else if (k.type === 1 || k.type === 2) macroOrSc++;
    }
    return { single, macroOrSc };
  }

  function getProfileKeySignature(prof) {
    const out = [];
    for (let i = 0; i < prof.keys.length && i < DATA.LAYOUT_KEYS.length; i++) {
      const k = prof.keys[i];
      const orig = DATA.LAYOUT_KEYS[i];
      if (!k || !orig) continue;
      if (k.type === 0 && k.code2 !== orig.code) {
        out.push(`S:${orig.code}>${k.code2}`);
      } else if (k.type === 1) {
        out.push(`C:${orig.code}>${k.code1}:${k.code2}`);
      } else if (k.type === 2) {
        const m = state.macros[k.code2];
        if (m && m.list && m.list.length > 0) {
          out.push(`M:${orig.code}>${m.count}:${JSON.stringify(m.list)}`);
        }
      }
    }
    return out.join('|');
  }

  function setSyncBusy(busy) {
    isSyncing = busy;
    updateConnectionUI();
    $('profileGroup').querySelectorAll('.prof-row').forEach((row) => {
      row.classList.toggle('is-disabled', busy);
    });
    $('btnResetAll').disabled = busy;
    $('btnFactoryReset').disabled = busy;
    if (busy) $('btnResetKey').disabled = true;
    else renderInspector();
  }

  function dismissToast() {
    const el = $('toast');
    const bodyEl = $('toastBody');
    if (!el || !bodyEl) return;
    if (toastExpandTimer) { clearTimeout(toastExpandTimer); toastExpandTimer = null; }
    if (toastSwapTimer) { clearTimeout(toastSwapTimer); toastSwapTimer = null; }
    if (toastHoldTimer) { clearTimeout(toastHoldTimer); toastHoldTimer = null; }
    if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null; }

    el.classList.remove('is-open', 'is-swapping');
    bodyEl.style.width = '0px';
    toastHideTimer = setTimeout(() => {
      toastHideTimer = null;
      el.classList.remove('is-notif', 'is-warn', 'is-ice');
      updateHeaderHubState();
    }, 460);
  }

  function showToast(msg, variant) {
    const el = $('toast');
    const bodyEl = $('toastBody');
    const msgEl = $('toastMsg');
    if (!el || !bodyEl || !msgEl) return;
    const text = String(msg || '').trim();
    if (!text) return;
    const wasClosing = Boolean(toastHideTimer);
    if (toastExpandTimer) { clearTimeout(toastExpandTimer); toastExpandTimer = null; }
    if (toastSwapTimer) { clearTimeout(toastSwapTimer); toastSwapTimer = null; }
    if (toastHoldTimer) { clearTimeout(toastHoldTimer); toastHoldTimer = null; }
    if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null; }

    const isWarn = variant === 'warn';
    const measureWidth = () => {
      const maxW = Math.min(580, Math.floor(window.innerWidth * 0.54));
      const raw = Math.max(Math.ceil(msgEl.scrollWidth), Math.ceil(msgEl.offsetWidth));
      return Math.min(maxW, Math.max(1, raw)) + 2;
    };

    const alreadyOpen = el.classList.contains('is-open');
    const inNotif = el.classList.contains('is-notif');

    if (alreadyOpen) {
      const sameText = msgEl.textContent === text && el.classList.contains('is-warn') === isWarn;
      if (sameText) {
        el.classList.remove('is-swapping');
        bodyEl.style.width = `${measureWidth()}px`;
        toastHoldTimer = setTimeout(dismissToast, 5000);
      } else {
        el.classList.add('is-swapping');
        toastSwapTimer = setTimeout(() => {
          toastSwapTimer = null;
          msgEl.textContent = text;
          el.classList.toggle('is-warn', isWarn);
          el.classList.toggle('is-ice', !isWarn);
          bodyEl.style.width = `${measureWidth()}px`;
          void el.offsetWidth;
          el.classList.remove('is-swapping');
        }, 115);
        toastHoldTimer = setTimeout(dismissToast, 5115);
      }
    } else {
      el.classList.remove('is-swapping', 'is-open');
      bodyEl.style.width = '0px';
      msgEl.textContent = text;
      el.classList.toggle('is-warn', isWarn);
      el.classList.toggle('is-ice', !isWarn);
      el.classList.add('is-notif');
      updateHeaderHubState();
      const iconDelay = wasClosing ? 240 : (inNotif ? 160 : 300);
      toastExpandTimer = setTimeout(() => {
        toastExpandTimer = null;
        bodyEl.style.width = `${measureWidth()}px`;
        el.classList.add('is-open');
      }, iconDelay);
      toastHoldTimer = setTimeout(dismissToast, iconDelay + 5000);
    }
  }

  function getLightSig(prof) {
    return `${prof.light.mode}:${prof.light.brightness}:${prof.light.speed}`;
  }

  function cancelPendingTimers() {
    if (lightDebounceTimer) {
      clearTimeout(lightDebounceTimer);
      lightDebounceTimer = null;
    }
    if (macroSyncTimer) {
      clearTimeout(macroSyncTimer);
      macroSyncTimer = null;
    }
  }

  function markPendingSync(light, keys) {
    if (!state.pendingSync) state.pendingSync = { light: false, keys: false };
    if (light) state.pendingSync.light = true;
    if (keys) state.pendingSync.keys = true;
    saveState();
  }

  function openModal({ title, desc, inputValue, placeholder, confirmText, danger, maxLength }) {
    return new Promise((resolve) => {
      if (modalResolver) {
        const prev = modalResolver;
        modalResolver = null;
        prev(false);
      }
      modalResolver = resolve;
      $('modalTitle').textContent = title || '';

      const descEl = $('modalDesc');
      if (desc) {
        descEl.textContent = desc;
        descEl.classList.remove('hidden');
      } else {
        descEl.classList.add('hidden');
      }

      const okBtn = $('modalConfirm');
      okBtn.textContent = confirmText || t('confirm');
      okBtn.className = danger ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm';
      $('modalCancel').textContent = t('cancel');

      const inputEl = $('modalInput');
      inputEl.maxLength = maxLength || 24;
      if (typeof inputValue === 'string') {
        inputEl.value = inputValue;
        inputEl.placeholder = placeholder || '';
        inputEl.classList.remove('hidden');
        setTimeout(() => { inputEl.focus(); inputEl.select(); }, 20);
      } else {
        inputEl.classList.add('hidden');
        const focusTarget = danger ? $('modalCancel') : okBtn;
        setTimeout(() => { focusTarget.focus(); }, 20);
      }

      $('modalBackdrop').classList.remove('hidden');
    });
  }

  function closeModal(result) {
    $('modalBackdrop').classList.add('hidden');
    const r = modalResolver;
    modalResolver = null;
    if (r) r(result);
  }

  // ==================== THEME, I18N & PAGE HEADER ====================
  function syncWelcomeControls() {
    const langCode = $('welcomeLangCode');
    const langBtn = $('btnWelcomeLang');
    const themeBtn = $('btnWelcomeTheme');
    const moon = $('welcomeIcoMoon');
    const sun = $('welcomeIcoSun');
    const isDark = state.theme === 'dark';
    if (langCode) langCode.textContent = state.lang.toUpperCase();
    if (langBtn) langBtn.title = t('welcomeLangTip');
    if (moon) moon.classList.toggle('hidden', !isDark);
    if (sun) sun.classList.toggle('hidden', isDark);
    if (themeBtn) {
      const tip = isDark ? t('welcomeThemeTipDark') : t('welcomeThemeTipLight');
      themeBtn.title = tip;
      themeBtn.setAttribute('aria-label', tip);
    }
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    $('icoMoon').classList.toggle('hidden', state.theme === 'light');
    $('icoSun').classList.toggle('hidden', state.theme !== 'light');
    $('themeLabel').textContent = state.theme === 'dark' ? t('themeDark') : t('themeLight');
    syncWelcomeControls();
  }

  function applyEdition() {
    const ed = state.edition === 'black' ? 'black' : 'white';
    state.edition = ed;
    const wt = WHITE_TONES.includes(state.whiteTone) ? state.whiteTone : 'balanced';
    state.whiteTone = wt;
    const chassis = $('kbChassis');
    if (chassis) {
      chassis.setAttribute('data-edition', ed);
      chassis.setAttribute('data-white-tone', wt);
    }
    const img = $('kbPhotoImg');
    if (img) {
      img.src = ed === 'black' ? './images/ak820-black.jpg' : './images/ak820-white.jpg';
      img.alt = ed === 'black' ? t('modelBlack') : t('modelWhite');
    }
    const group = $('editionGroup');
    if (group) {
      group.title = t('editionTitle');
      group.querySelectorAll('button').forEach((btn) => {
        const on = btn.dataset.edition === ed;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      requestAnimationFrame(() => syncGliderToActive(group, '.tab-glider', 'button.active'));
    }
    const modelVal = $('setModelVal');
    if (modelVal) modelVal.textContent = 'Ajazz AK820 Monochrome';
    updatePageHeader();
    syncLedLoop();
  }

  function initCustomTitlebar() {
    const getWin = () => window.__TAURI__ && window.__TAURI__.window && typeof window.__TAURI__.window.getCurrentWindow === 'function'
      ? window.__TAURI__.window.getCurrentWindow()
      : null;
    const callWin = (method, ipcCmd) => {
      const win = getWin();
      if (win && typeof win[method] === 'function') return win[method]();
      if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
        const label = (window.__TAURI_INTERNALS__.metadata && window.__TAURI_INTERNALS__.metadata.currentWindow && window.__TAURI_INTERNALS__.metadata.currentWindow.label) || 'main';
        return window.__TAURI_INTERNALS__.invoke(ipcCmd, { label });
      }
      return Promise.resolve();
    };

    const btnMin = $('btnWinMin');
    const btnMax = $('btnWinMax');
    const btnClose = $('btnWinClose');
    const maxIcon = $('winMaxIcon');

    const syncMaxIcon = async () => {
      try {
        const maximized = await callWin('isMaximized', 'plugin:window|is_maximized');
        if (maxIcon) {
          maxIcon.innerHTML = maximized
            ? '<rect x="1.9" y="3.5" width="6.6" height="6.6"/><path d="M3.5 3.5V1.9h6.6v6.6H8.5"/>'
            : '<rect x="2.25" y="2.25" width="7.5" height="7.5"/>';
        }
      } catch (_) {}
    };

    btnMin.addEventListener('click', () => { Promise.resolve(callWin('minimize', 'plugin:window|minimize')).catch(() => {}); });
    btnMax.addEventListener('click', () => { Promise.resolve(callWin('toggleMaximize', 'plugin:window|toggle_maximize')).then(syncMaxIcon).catch(() => {}); });
    btnClose.addEventListener('click', () => { Promise.resolve(callWin('close', 'plugin:window|close')).catch(() => {}); });
    window.addEventListener('resize', syncMaxIcon);
    setTimeout(syncMaxIcon, 120);
    syncMaxIcon();
  }

  function updatePageHeader() {
    const profName = activeProfileObj().name;
    const isBlack = state.edition === 'black';
    const map = {
      remap:    { title: t('navRemap'),    sub: `${t('pageRemapSub')} ${profName}` },
      lighting: { title: t('navLight'),    sub: isBlack ? t('pageLightSubBlack') : t('pageLightSub') },
      macros:   { title: t('navMacro'),    sub: t('pageMacroSub') },
      settings: { title: t('navSettings'), sub: t('pageSettingsSub') }
    };
    const info = map[activeTab] || map.remap;
    $('pageTitle').textContent = info.title;
    $('pageSub').textContent = info.sub;

    $('kbRemapStats').classList.toggle('hidden', activeTab !== 'remap');

    $('kbStepTitle').textContent = activeTab === 'lighting'
      ? (isBlack ? t('lightStep1Black') : t('lightStep1'))
      : t('step1Title');
    $('kbInspectorFoot').classList.toggle('hidden', activeTab !== 'remap');
    $('kbLightFoot').classList.toggle('hidden', activeTab !== 'lighting');
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang;
    $('langLabel').textContent = state.lang.toUpperCase();
    $('themeLabel').textContent = state.theme === 'dark' ? t('themeDark') : t('themeLight');

    const defaults = [t('profileDefault'), t('profileOffice'), t('profileGame')];
    state.profiles.forEach((p, idx) => {
      if (!p.customName) p.name = defaults[idx] || p.name || `Profile ${idx + 1}`;
    });

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      el.textContent = t(k);
    });

    $('scKeyInput').placeholder = t('shortcutCapturePlaceholder');
    $('macroManualKey').placeholder = t('macroAddKeyPlaceholder');
    $('btnRefreshConn').title = t('connRefreshTitle');
    if ($('btnAddProfile')) $('btnAddProfile').title = t('profileAddTitle');
    if (knobEl) knobEl.title = `${t('knobLabel')} — ${t('knobSub')}`;

    applyEdition();
    renderProfiles();
    updateConnectionUI();
    renderKeyboardKeys();
    renderInspector();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();
    renderLightingModes();
    renderLightingControls();
    renderMacroList();
    renderMacroEditor();
    renderSettingsShortcuts();
    updateHeaderHubState();
    syncWelcomeControls();
    if (tourActive && window._ak820TourHooks) window._ak820TourHooks.renderTourStep();
    requestAnimationFrame(() => syncAllGliders('always'));
  }

  // ==================== CONNECTION STATUS ====================
  function updateConnectionUI() {
    const pill = $('connPill');
    const txt = $('connText');
    const meta = $('connMeta');
    const setStatus = $('setConnStatus');
    const setFw = $('setFwVal');
    const fwLabel = engine.firmwareVersion ? `v${engine.firmwareVersion}` : '—';

    pill.classList.remove('is-connected', 'is-offline', 'is-connecting');
    if (isSyncing) {
      pill.classList.add('is-connected');
      txt.textContent = t('syncing');
    } else if (engine.isConnected) {
      pill.classList.add('is-connected');
      txt.textContent = t('connected');
    } else {
      pill.classList.add('is-offline');
      txt.textContent = t('disconnected');
    }

    meta.textContent = `1A2C:6E81  |  FW ${fwLabel}`;
    if (setStatus) setStatus.textContent = engine.isConnected ? t('connected') : t('disconnected');
    if (setFw) setFw.textContent = fwLabel;

    const setUsbEl = $('setUsbIdVal');
    const setHidEl = $('setHidVal');
    if (setUsbEl && setHidEl) {
      if (engine.isConnected && engine.transport) {
        const vidHex = (engine.transport.vendorId || 0x1A2C).toString(16).toUpperCase().padStart(4, '0');
        const pidHex = (engine.transport.productId || 0x6E81).toString(16).toUpperCase().padStart(4, '0');
        const pname = (engine.transport.productName || '').trim();
        setUsbEl.textContent = `VID 0x${vidHex} / PID 0x${pidHex}${pname ? ` (${pname})` : ''}`;
        const rid = engine.transport.reportId || 7;
        const rbytes = (engine.transport.reportCount || 63) + 1;
        setHidEl.textContent = `0xFF01 / ReportID ${rid} (${rbytes}B)`;
      } else {
        setUsbEl.textContent = 'VID 0x1A2C / PID 0x6E81';
        setHidEl.textContent = '0xFF01 / ReportID 7 (64B)';
      }
    }
  }

  async function flushPendingSyncOnConnect(opts) {
    if (!engine.isConnected) return;
    const silent = Boolean(opts && opts.silent);
    const prof = activeProfileObj();
    const pending = state.pendingSync || { light: false, keys: false };
    if (!pending.light && !pending.keys) {
      lastHwLightSig = getLightSig(prof);
      lastHwKeySig = getProfileKeySignature(prof);
      return;
    }
    setSyncBusy(true);
    try {
      await engine.syncProfile(
        state.activeProfile, prof.light, DATA.LAYOUT_KEYS, prof.keys, state.macros,
        { syncLight: pending.light, syncKeys: pending.keys }
      );
      state.pendingSync = { light: false, keys: false };
      saveState();
      lastHwLightSig = getLightSig(prof);
      lastHwKeySig = getProfileKeySignature(prof);
      if (!silent) showToast(t('toastSaved'), 'ice');
    } catch (err) {
      showToast(String(err.message || err), 'warn');
    } finally {
      setSyncBusy(false);
    }
  }

  async function tryConnect(showFeedback) {
    $('connPill').className = 'conn-card is-connecting';
    $('connText').textContent = t('connecting');
    try {
      const ok = await engine.connect();
      updateConnectionUI();
      if (ok) {
        await flushPendingSyncOnConnect({ silent: Boolean(showFeedback) });
      }
      if (showFeedback) showToast(ok ? t('connected') : t('disconnected'), ok ? 'ice' : 'warn');
    } catch (_) {
      updateConnectionUI();
    }
  }

  async function refreshAndRecoverConnection() {
    if (isSyncing || isRefreshingConn) return;
    cancelPendingTimers();
    isRefreshingConn = true;
    const btn = $('btnRefreshConn');
    btn.disabled = true;
    btn.classList.add('is-spinning');
    $('connPill').className = 'conn-card is-connecting';
    $('connText').textContent = t('refreshing');
    try {
      const ok = await engine.reconnectAndRecover();
      updateConnectionUI();
      syncWindowsAudioState();
      if (ok) {
        await flushPendingSyncOnConnect({ silent: true });
        showToast(t('toastRefreshOk'), 'ice');
      } else {
        showToast(t('toastRefreshOffline'), 'warn');
      }
    } catch (err) {
      updateConnectionUI();
      showToast(String(err && err.message ? err.message : err), 'warn');
    } finally {
      isRefreshingConn = false;
      btn.disabled = false;
      btn.classList.remove('is-spinning');
      updateConnectionUI();
    }
  }

  // ==================== PROFILES (UNIFORM WITH SIDEBAR NAV + SLIDING GLIDER) ====================
  function ensureProfileRows(group) {
    if (group.dataset.count === String(state.profiles.length)) return;
    group.dataset.count = String(state.profiles.length);

    let glider = group.querySelector(':scope > .sb-prof-glider');
    if (!glider) {
      glider = document.createElement('span');
      glider.className = 'sb-prof-glider';
      glider.setAttribute('aria-hidden', 'true');
      const rail = document.createElement('span');
      rail.className = 'ui-rail-bar ui-rail-left';
      rail.setAttribute('aria-hidden', 'true');
      glider.appendChild(rail);
      group.appendChild(glider);
    }
    attachMagneticHover(group, '.prof-row', { skipSelector: '.active' });
    group.querySelectorAll('.prof-row').forEach((n) => n.remove());

    state.profiles.forEach((_, idx) => {
      const row = document.createElement('div');
      row.className = 'prof-row';
      row.dataset.idx = String(idx);
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.addEventListener('click', () => switchProfile(idx));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          switchProfile(idx);
        }
      });

      const left = document.createElement('span');
      left.className = 'prof-left';
      left.innerHTML = `
        <span class="sb-ico-box" aria-hidden="true">
          <svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2"/>
            <path d="M7 9h10M7 13h6"/>
          </svg>
        </span>
        <span class="prof-name"></span>
      `;

      const right = document.createElement('span');
      right.className = 'prof-right';

      const countEl = document.createElement('span');
      countEl.className = 'prof-count';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'prof-edit-btn';
      editBtn.innerHTML = `
        <svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20.5h9"/>
          <path d="M16.5 4a2.121 2.121 0 0 1 3 3L7 19.5l-4 1 1-4L16.5 4z"/>
        </svg>
      `;
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        renameProfile(idx);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'prof-del-btn';
      delBtn.innerHTML = '<svg class="ico-glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"><line x1="3" y1="3" x2="9" y2="9"/><line x1="9" y1="3" x2="3" y2="9"/></svg>';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteProfile(idx);
      });
      if (state.profiles.length <= 1) delBtn.classList.add('hidden');

      right.appendChild(countEl);
      right.appendChild(editBtn);
      right.appendChild(delBtn);
      row.appendChild(left);
      row.appendChild(right);
      group.appendChild(row);
    });
  }

  async function addProfile() {
    if (isSyncing) return;
    if (state.profiles.length >= MAX_PROFILES) {
      showToast(t('profileLimit'), 'warn');
      return;
    }
    const suggested = `Profile ${state.profiles.length + 1}`;
    const name = await openModal({
      title: t('profileAddTitle'),
      inputValue: suggested,
      placeholder: t('profileAddPlaceholder'),
      confirmText: t('save'),
      maxLength: 18
    });
    if (typeof name !== 'string' || !name.trim()) return;
    const newProf = makeDefaultProfile(state.profiles.length, state.lang);
    newProf.name = name.trim().slice(0, 18);
    newProf.customName = true;
    state.profiles.push(newProf);
    saveState();
    renderProfiles();
    await switchProfile(state.profiles.length - 1);
  }

  async function deleteProfile(idx) {
    if (isSyncing || state.profiles.length <= 1) return;
    const prof = state.profiles[idx];
    if (!prof) return;
    const ok = await openModal({
      title: t('profileDeleteTitle'),
      desc: `${prof.name} — ${t('profileDeleteDesc')}`,
      confirmText: t('macroDelete'),
      danger: true
    });
    if (!ok) return;
    if (isRecording) await stopRecording();
    stopMacroPreview();
    cancelPendingTimers();
    const wasActive = idx === state.activeProfile;
    state.profiles.splice(idx, 1);
    if (state.activeProfile >= state.profiles.length) {
      state.activeProfile = state.profiles.length - 1;
    } else if (idx < state.activeProfile) {
      state.activeProfile -= 1;
    }
    selectedPos = -1;
    saveState();
    if (wasActive) resetLedTransients();
    renderProfiles();
    updatePageHeader();
    updateHeaderHubState();
    renderKeyboardKeys();
    renderInspector();
    renderLightingModes();
    renderLightingControls();
    renderStandardHighlights();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();
    if (wasActive) {
      const nextProf = activeProfileObj();
      if (engine.isConnected) {
        setSyncBusy(true);
        try {
          await engine.syncProfile(
            state.activeProfile, nextProf.light, DATA.LAYOUT_KEYS, nextProf.keys, state.macros,
            { syncLight: true, syncKeys: true }
          );
          lastHwLightSig = getLightSig(nextProf);
          lastHwKeySig = getProfileKeySignature(nextProf);
          state.pendingSync = { light: false, keys: false };
          saveState();
        } catch (err) {
          if (!engine.isConnected) markPendingSync(true, true);
          showToast(String(err.message || err), 'warn');
        } finally {
          setSyncBusy(false);
        }
      } else {
        markPendingSync(true, true);
      }
    }
  }

  function renderProfiles() {
    const group = $('profileGroup');
    ensureProfileRows(group);

    state.profiles.forEach((p, idx) => {
      const row = group.querySelector(`.prof-row[data-idx="${idx}"]`);
      if (!row) return;
      row.classList.toggle('active', idx === state.activeProfile);
      row.classList.toggle('is-disabled', isSyncing);

      const { single, macroOrSc } = countSlots(p.keys);
      const totalMod = single + macroOrSc;
      const modeMeta = getModeMeta(p.light.mode);
      const briLabels = t('lightBriLabels');
      const lightSummary = p.light.brightness <= 1
        ? briLabels[0]
        : (state.lang === 'en' ? modeMeta.en : modeMeta.id);

      row.querySelector('.prof-name').textContent = p.name;
      row.querySelector('.prof-count').textContent = `${totalMod}`;
      row.querySelector('.prof-edit-btn').title = t('renameProfileTitle');
      const delBtn = row.querySelector('.prof-del-btn');
      if (delBtn) delBtn.title = t('profileDeleteTitle');
      row.title = `${p.name} — ${totalMod} ${t('profileMetaRemaps')}  |  ${lightSummary}`;
    });

    requestAnimationFrame(() => syncGliderToActive(group, '.sb-prof-glider', '.prof-row.active'));
  }

  async function switchProfile(idx) {
    if (isSyncing) return;
    if (idx === state.activeProfile || idx < 0 || idx >= state.profiles.length) return;
    if (isRecording) await stopRecording();
    stopMacroPreview();
    cancelPendingTimers();

    const prevProf = activeProfileObj();
    const prevLight = getLightSig(prevProf);
    const prevKeySig = getProfileKeySignature(prevProf);

    state.activeProfile = idx;
    selectedPos = -1;
    saveState();
    resetLedTransients();

    const prof = activeProfileObj();
    const nextLight = getLightSig(prof);
    const nextKeySig = getProfileKeySignature(prof);

    const lightChanged = lastHwLightSig !== null ? (lastHwLightSig !== nextLight) : (prevLight !== nextLight);
    const keysChanged = lastHwKeySig !== null ? (lastHwKeySig !== nextKeySig) : (prevKeySig !== nextKeySig);

    renderProfiles();
    updatePageHeader();
    updateHeaderHubState();
    renderKeyboardKeys();
    renderInspector();
    renderLightingModes();
    renderLightingControls();
    renderStandardHighlights();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();

    if (engine.isConnected && (lightChanged || keysChanged)) {
      setSyncBusy(true);
      try {
        await engine.syncProfile(
          idx, prof.light, DATA.LAYOUT_KEYS, prof.keys, state.macros,
          { syncLight: lightChanged, syncKeys: keysChanged }
        );
        lastHwLightSig = nextLight;
        lastHwKeySig = nextKeySig;
        state.pendingSync = { light: false, keys: false };
        saveState();
        showToast(`${t('toastProfileSwitched')} ${prof.name}`, 'ice');
      } catch (err) {
        if (!engine.isConnected) markPendingSync(lightChanged, keysChanged);
        showToast(String(err.message || err), 'warn');
      } finally {
        setSyncBusy(false);
      }
    } else {
      if (!engine.isConnected && (lightChanged || keysChanged)) {
        markPendingSync(lightChanged, keysChanged);
      }
      showToast(`${t('toastProfileSwitched')} ${prof.name}`, 'ice');
    }
  }

  async function renameProfile(idx) {
    if (isSyncing) return;
    const prof = state.profiles[idx];
    if (!prof) return;
    const val = await openModal({
      title: t('renameProfileTitle'),
      inputValue: prof.name,
      placeholder: t('renameProfilePlaceholder'),
      confirmText: t('save'),
      maxLength: 18
    });
    if (typeof val === 'string' && val.trim()) {
      prof.name = val.trim().slice(0, 18);
      prof.customName = true;
      saveState();
      renderProfiles();
      updatePageHeader();
    }
  }

  // ==================== 2K PHOTOREALISTIC 82-KEY AK820 STAGE ====================
  function buildKeyboardDOM() {
    const grid = $('kbGrid');

    grid.innerHTML = '';
    hitByCode.clear();
    posByCode.clear();
    pressLitByPos = [];

    capsDotEl = $('capsLedDot');
    knobEl = $('kbKnobBtn');
    knobActiveSlot = $('knobSlotA');
    knobSpareSlot = $('knobSlotB');

    DATA.LAYOUT_KEYS.forEach((k, pos) => {
      const py = getPhotoKeyY(k);
      const lPct = PHOTO_X0 + k.x * PHOTO_UX;
      const tPct = PHOTO_Y0 + py * PHOTO_UY;
      const wPct = k.w * PHOTO_UX;
      const hPct = k.h * PHOTO_UY;

      // Hit button + Zero-Rim "Dalam Halus" Multiply AO press overlay + Remap ring/badge
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.className = 'k-hit' + (DATA.PROTECTED_CODES_LAYER0.includes(k.code) ? ' is-locked' : '');
      btn.dataset.pos = String(pos);
      btn.dataset.code = String(k.code);
      btn.style.left = `${lPct.toFixed(3)}%`;
      btn.style.top = `${tPct.toFixed(3)}%`;
      btn.style.width = `${wPct.toFixed(3)}%`;
      btn.style.height = `${hPct.toFixed(3)}%`;
      btn.style.setProperty('--lsx', ((k.w + 0.125) / k.w).toFixed(4));
      btn.style.setProperty('--lsy', ((k.h + 0.125) / k.h).toFixed(4));
      btn.style.setProperty('--isx', ((k.w - 0.046) / k.w).toFixed(4));
      btn.style.setProperty('--isy', ((k.h - 0.046) / k.h).toFixed(4));

      const bgSize = `${((100 / wPct) * 100).toFixed(2)}% ${((100 / hPct) * 100).toFixed(2)}%`;
      const bgPos = `${((lPct / (100 - wPct)) * 100).toFixed(3)}% ${((tPct / (100 - hPct)) * 100).toFixed(3)}%`;

      // Approved "Dalam Halus" feathered inner dish push + synced moving legend
      const innerPush = document.createElement('span');
      innerPush.className = 'k-inner-push';
      innerPush.setAttribute('aria-hidden', 'true');
      innerPush.style.backgroundSize = bgSize;
      innerPush.style.backgroundPosition = bgPos;
      innerPush.style.webkitMaskSize = bgSize;
      innerPush.style.maskSize = bgSize;
      innerPush.style.webkitMaskPosition = bgPos;
      innerPush.style.maskPosition = bgPos;

      const pressLit = document.createElement('span');
      pressLit.className = 'k-press-lit';
      pressLit.setAttribute('aria-hidden', 'true');
      pressLit.style.webkitMaskSize = bgSize;
      pressLit.style.maskSize = bgSize;
      pressLit.style.webkitMaskPosition = bgPos;
      pressLit.style.maskPosition = bgPos;

      const pressLitEm = document.createElement('span');
      pressLitEm.className = 'k-press-lit-em';
      pressLit.appendChild(pressLitEm);
      innerPush.appendChild(pressLit);
      btn.appendChild(innerPush);
      pressLitByPos[pos] = pressLitEm;

      const ao = document.createElement('span');
      ao.className = 'k-ao';
      ao.setAttribute('aria-hidden', 'true');
      ao.style.webkitMaskSize = bgSize;
      ao.style.maskSize = bgSize;
      ao.style.webkitMaskPosition = bgPos;
      ao.style.maskPosition = bgPos;
      btn.appendChild(ao);

      // Approved "Timbul + Tepi" 3D lifted selected keycap (Remap tab only)
      const lift = document.createElement('span');
      lift.className = 'k-sel-lift';
      lift.setAttribute('aria-hidden', 'true');

      const selCap = document.createElement('span');
      selCap.className = 'k-sel-cap';
      selCap.style.backgroundSize = bgSize;
      selCap.style.backgroundPosition = bgPos;
      selCap.style.webkitMaskSize = bgSize;
      selCap.style.maskSize = bgSize;
      selCap.style.webkitMaskPosition = bgPos;
      selCap.style.maskPosition = bgPos;

      const selLit = document.createElement('span');
      selLit.className = 'k-sel-lit';
      selLit.style.webkitMaskSize = bgSize;
      selLit.style.maskSize = bgSize;
      selLit.style.webkitMaskPosition = bgPos;
      selLit.style.maskPosition = bgPos;

      const selLitEm = document.createElement('span');
      selLitEm.className = 'k-sel-lit-em';
      selLit.appendChild(selLitEm);

      selCap.appendChild(selLit);
      lift.appendChild(selCap);
      btn.appendChild(lift);

      const remapBadge = document.createElement('span');
      remapBadge.className = 'k-remap-badge hidden';
      remapBadge.setAttribute('aria-hidden', 'true');
      const kwU = k.w * 111.2;
      const dishL = 11.5;
      const dishR = 12.1;
      const dishW = Math.max(40, kwU - dishL - dishR);
      const badgeW = Math.min(dishW, 172.0);
      const dishCx = dishL + dishW / 2;
      const badgeLeftPct = ((dishCx - badgeW / 2) / kwU) * 100;
      const badgeRightPct = ((kwU - (dishCx + badgeW / 2)) / kwU) * 100;
      remapBadge.style.left = `${badgeLeftPct.toFixed(2)}%`;
      remapBadge.style.right = `${badgeRightPct.toFixed(2)}%`;
      btn.appendChild(remapBadge);

      const ring = document.createElement('span');
      ring.className = 'k-ring';
      ring.setAttribute('aria-hidden', 'true');
      ring.style.inset = `${((1.4 / (k.h * 111.2)) * 100).toFixed(2)}% ${((2.0 / (k.w * 111.2)) * 100).toFixed(2)}% ${((2.2 / (k.h * 111.2)) * 100).toFixed(2)}% ${((1.4 / (k.w * 111.2)) * 100).toFixed(2)}%`;
      btn.appendChild(ring);

      btn.addEventListener('pointerdown', () => {
        btn.blur();
        setPressedVisual(k.code, true);
      });
      btn.addEventListener('pointerup', () => {
        setPressedVisual(k.code, false);
      });
      btn.addEventListener('pointerleave', () => {
        if (btn.classList.contains('is-pressed')) {
          setPressedVisual(k.code, false);
        }
      });
      btn.addEventListener('pointercancel', () => {
        setPressedVisual(k.code, false);
      });
      btn.addEventListener('click', () => {
        btn.blur();
        onKeyboardKeyClick(pos);
      });

      grid.appendChild(btn);
      hitByCode.set(k.code, btn);
      posByCode.set(k.code, pos);
    });

    initLedEngine();

    // Bespoke 3D Brushed-Aluminum CNC Knob (wired to real-time Windows CoreAudio)
    knobEl.title = `${t('knobLabel')} — ${t('knobSub')}`;
    updateKnobIdleDisplay();

    knobEl.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        knobEl.blur();
        handleKnobFeedback('press');
      }
    });
    knobEl.addEventListener('mouseup', () => {
      if (isKnobPressed) handleKnobFeedback('release');
    });
    knobEl.addEventListener('mouseleave', () => {
      if (isKnobPressed) handleKnobFeedback('release');
    });
    knobEl.addEventListener('click', () => {
      knobEl.blur();
      if (knobClickTimer) clearTimeout(knobClickTimer);
      knobEl.classList.add('is-pressed');
      knobClickTimer = setTimeout(() => {
        knobClickTimer = null;
        if (!isKnobPressed && knobEl) knobEl.classList.remove('is-pressed');
      }, 110);
      if (activeTab === 'remap' && !isKeyTesting) {
        showToast(t('knobFixedHint'), 'ice');
      }
    });
  }

  function handleKnobFeedback(action) {
    if (!knobEl) return;
    if (action === 'cw' || action === 'ccw') {
      lastKnobTurnTs = performance.now();
      if (!isSystemMuted && systemVolume !== null) showKnobVolumeBriefly();
      scheduleAudioStateRefresh(60);
    } else if (action === 'press') {
      isKnobPressed = true;
      knobEl.classList.add('is-pressed');
      scheduleAudioStateRefresh(60);
    } else if (action === 'release') {
      isKnobPressed = false;
      knobEl.classList.remove('is-pressed');
      scheduleAudioStateRefresh(60);
    }
  }

  function renderKeyboardKeys() {
    const prof = activeProfileObj();
    $('kbGrid').querySelectorAll('.k-hit').forEach((btn) => {
      const pos = parseInt(btn.dataset.pos, 10);
      const orig = DATA.LAYOUT_KEYS[pos];
      const info = prof.keys[pos];
      const modified = isKeyModified(info, orig);
      const origLabel = getOrigKeyLabel(orig);
      const label = modified ? formatKeyBinding(info, orig) : origLabel;

      btn.classList.toggle('is-remapped', modified);
      btn.classList.toggle('is-selected', activeTab === 'remap' && pos === selectedPos);

      const badge = btn.querySelector('.k-remap-badge');
      if (badge) {
        badge.textContent = modified ? label : '';
        badge.classList.toggle('hidden', !modified);
      }
      btn.title = modified ? `${origLabel} → ${label}` : origLabel;
    });
    applyLedVisuals();
  }

  function applyLedVisuals() {
    const prof = activeProfileObj();
    const meta = getModeMeta(prof.light.mode);
    const bri = clampInt(prof.light.brightness, 1, 5, 5);
    const isOff = bri <= 1;

    const opacity = BRIGHTNESS_OPACITY[bri - 1];

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--led-opacity', String(opacity));

    const chassis = $('kbChassis');
    chassis.setAttribute('data-view', activeTab === 'lighting' ? 'lighting' : 'remap');
    chassis.setAttribute('data-anim', meta.anim);
    chassis.classList.toggle('is-led-off', isOff);
    chassis.classList.toggle('is-lighting-preview', activeTab === 'lighting' && !isOff);

    syncLedLoop();
  }

  function onKeyboardKeyClick(pos) {
    if (activeTab !== 'remap') return;
    if (isKeyTesting) {
      showToast(t('keyTestLockedToast'), 'warn');
      return;
    }
    const orig = DATA.LAYOUT_KEYS[pos];
    if (DATA.PROTECTED_CODES_LAYER0.includes(orig.code)) {
      showToast(t('keyProtected'), 'warn');
      return;
    }
    selectedPos = (selectedPos === pos) ? -1 : pos;
    renderKeyboardKeys();
    renderInspector();
    renderStandardHighlights();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();
  }

  let lastKbW = 0;
  let lastStdSu = 0;
  let resizeRafId = 0;

  function scheduleResizeKeyboards() {
    if (resizeRafId) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0;
      resizeKeyboards();
    });
  }

  function deselectKeyboardKey() {
    if (selectedPos < 0) return;
    selectedPos = -1;
    renderKeyboardKeys();
    renderInspector();
    renderStandardHighlights();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();
  }

  function resizeKeyboards(forceInstantGliders = true) {
    const tray = $('kbTray');
    if (tray && tray.clientWidth > 0 && !$('kbStage').classList.contains('hidden')) {
      const aspect = 1914 / 796;
      const maxWByTray = Math.max(480, tray.clientWidth - 40);
      const availH = Math.max(200, Math.floor((window.innerHeight - 30) * 0.355));
      const maxWByH = Math.floor(availH * aspect);
      const kbW = Math.max(500, Math.min(1360, maxWByTray, maxWByH));
      if (kbW !== lastKbW) {
        lastKbW = kbW;
        $('kbChassis').style.setProperty('--kb-w', `${kbW}px`);
      }
    }

    const stdWrap = $('stdPickerWrap');
    if (stdWrap && stdWrap.clientWidth > 0 && !$('paneStandard').classList.contains('hidden')) {
      const suW = Math.floor((stdWrap.clientWidth - 20) / 22.5);
      const suH = Math.floor((stdWrap.clientHeight - 16) / 6.25);
      const su = Math.max(26, Math.min(72, suW, suH || 46));
      if (su !== lastStdSu) {
        lastStdSu = su;
        $('stdGrid').style.setProperty('--su', `${su}px`);
      }
    }

    hideAllHoverGliders();
    syncAllGliders(forceInstantGliders);
  }

  // ==================== INSPECTOR & SLOT COUNTERS ====================
  function renderInspector() {
    const prof = activeProfileObj();
    const { single, macroOrSc } = countSlots(prof.keys);
    $('cntRemap').textContent = `${single}/${DATA.MAX_SINGLE_REMAPS}`;
    $('cntMacro').textContent = `${macroOrSc}/${DATA.MAX_MACRO_SHORTCUTS}`;

    const infoEl = $('inspectorInfo');
    const btnReset = $('btnResetKey');

    if (selectedPos < 0) {
      infoEl.innerHTML = `<span class="inspector-prompt">${escapeHtml(t('selectKeyPrompt'))}</span>`;
      btnReset.disabled = true;
      return;
    }

    const orig = DATA.LAYOUT_KEYS[selectedPos];
    const info = prof.keys[selectedPos];
    const origName = getOrigKeyLabel(orig);
    const curName = formatKeyBinding(info, orig);
    const modified = isKeyModified(info, orig);

    infoEl.innerHTML = `
      <span class="sel-key-tag">
        <span class="muted">${escapeHtml(t('originalKey'))}:</span>
        <span class="key-chip">${escapeHtml(origName)}</span>
        <span class="muted">→</span>
        <span class="muted">${escapeHtml(t('currentBinding'))}:</span>
        <span class="key-chip ${modified ? 'key-chip-ice' : ''}">${escapeHtml(curName)}</span>
      </span>
    `;
    btnReset.disabled = isSyncing || !modified;
  }

  // ==================== KEY ASSIGNMENT + SYNC ====================
  async function assignSelectedKey(binding) {
    if (isSyncing) return;
    if (isKeyTesting) {
      showToast(t('keyTestLockedToast'), 'warn');
      return;
    }
    if (selectedPos < 0) {
      showToast(t('selectKeyPrompt'), 'warn');
      return;
    }
    const orig = DATA.LAYOUT_KEYS[selectedPos];
    if (DATA.PROTECTED_CODES_LAYER0.includes(orig.code)) {
      showToast(t('keyProtected'), 'warn');
      return;
    }

    const prof = activeProfileObj();

    if (binding.type === 0 && binding.code2 !== orig.code) {
      const otherSingle = prof.keys.filter((k, idx) =>
        idx !== selectedPos && k.type === 0 && k.code2 !== DATA.LAYOUT_KEYS[idx].code
      ).length;
      if (otherSingle >= DATA.MAX_SINGLE_REMAPS) {
        showToast(t('toastLimitRemap'), 'warn');
        return;
      }
    }
    if (binding.type === 1 || binding.type === 2) {
      const otherMacro = prof.keys.filter((k, idx) =>
        idx !== selectedPos && (k.type === 1 || k.type === 2)
      ).length;
      if (otherMacro >= DATA.MAX_MACRO_SHORTCUTS) {
        showToast(t('toastLimitMacro'), 'warn');
        return;
      }
    }
    if (binding.type === 2) {
      const m = state.macros[binding.code2];
      if (!m || !m.list || m.list.length === 0) {
        showToast(t('macroEmptyNotice'), 'warn');
        return;
      }
    }

    prof.keys[selectedPos] = {
      index: orig.index, layer: 0, keyValue: orig.code, keyName: binding.name,
      lang: '', type: binding.type, code1: binding.code1 || 0, code2: binding.code2, code3: 0
    };

    saveState();
    renderProfiles();
    updatePageHeader();
    updateHeaderHubState();
    renderKeyboardKeys();
    renderInspector();
    renderStandardHighlights();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();

    await syncActiveProfileKeys();
  }

  async function syncActiveProfileKeys(opts) {
    const silent = Boolean(opts && opts.silent);
    if (macroSyncTimer) {
      clearTimeout(macroSyncTimer);
      macroSyncTimer = null;
    }
    if (!engine.isConnected) {
      markPendingSync(false, true);
      showToast(t('toastOffline'), 'warn');
      return false;
    }
    if (keySyncInFlight) {
      keySyncQueued = true;
      return false;
    }
    keySyncInFlight = true;
    let syncedOk = false;
    setSyncBusy(true);
    try {
      do {
        keySyncQueued = false;
        if (!engine.isConnected) {
          markPendingSync(false, true);
          showToast(t('toastOffline'), 'warn');
          break;
        }
        const prof = activeProfileObj();
        const sig = getProfileKeySignature(prof);
        await engine.syncKeys(state.activeProfile, DATA.LAYOUT_KEYS, prof.keys, state.macros);
        lastHwKeySig = sig;
        if (state.pendingSync) state.pendingSync.keys = false;
        saveState();
        syncedOk = true;
        if (!keySyncQueued && !silent) showToast(t('toastSaved'), 'ice');
      } while (keySyncQueued);
    } catch (err) {
      if (!engine.isConnected) markPendingSync(false, true);
      showToast(String(err.message || err), 'warn');
    } finally {
      keySyncInFlight = false;
      setSyncBusy(false);
    }
    return syncedOk;
  }

  function scheduleMacroHardwareSync() {
    if (macroSyncTimer) clearTimeout(macroSyncTimer);
    macroSyncTimer = setTimeout(() => {
      macroSyncTimer = null;
      syncActiveProfileKeys();
    }, 320);
  }

  async function resetSelectedKey() {
    if (selectedPos < 0) return;
    const orig = DATA.LAYOUT_KEYS[selectedPos];
    await assignSelectedKey({ name: orig.name, type: 0, code1: 0, code2: orig.code });
  }

  async function resetAllKeys() {
    if (isSyncing) return;
    if (isKeyTesting) {
      showToast(t('keyTestLockedToast'), 'warn');
      return;
    }
    const ok = await openModal({
      title: t('resetAllTitle'),
      desc: t('resetAllDesc'),
      confirmText: t('btnResetAll'),
      danger: true
    });
    if (!ok) return;

    const prof = activeProfileObj();
    prof.keys = makeDefaultKeys();
    selectedPos = -1;
    saveState();
    renderProfiles();
    updatePageHeader();
    updateHeaderHubState();
    renderKeyboardKeys();
    renderInspector();
    renderStandardHighlights();
    renderMediaGrid();
    renderShortcutPresets();
    renderMacroBindGrid();

    const syncedOk = await syncActiveProfileKeys({ silent: true });
    if (syncedOk) showToast(t('toastResetDone'), 'ice');
  }

  // ==================== REMAP SUB-PANELS ====================
  function buildStandardPickerDOM() {
    const grid = $('stdGrid');
    grid.innerHTML = '';
    ensureHoverGlider(grid);
    ensureActiveGlider(grid, 'none');
    DATA.STANDARD_KEYS.forEach((sk) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'std-key';
      btn.dataset.code2 = String(sk.code2);
      btn.style.setProperty('--x', sk.x);
      btn.style.setProperty('--y', sk.y);
      btn.style.setProperty('--w', sk.w);
      btn.style.setProperty('--h', sk.h);
      btn.textContent = STD_SHORT_LABELS[sk.code2] || DATA.HID_TO_LABEL[sk.code2] || sk.name;
      btn.title = DATA.HID_TO_LABEL[sk.code2] || sk.name;
      btn.addEventListener('click', () => {
        assignSelectedKey({ name: sk.name, type: 0, code1: 0, code2: sk.code2 });
      });
      grid.appendChild(btn);
    });
    attachMagneticHover(grid, '.std-key', { skipSelector: '.is-bound' });

    const extraGrid = $('stdExtraGrid');
    if (extraGrid) {
      extraGrid.innerHTML = '';
      ensureHoverGlider(extraGrid);
      ensureActiveGlider(extraGrid, 'none');
      (DATA.EXTRA_FUNCTION_KEYS || []).forEach((ek) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'std-extra-key';
        btn.dataset.code2 = String(ek.code2);
        btn.textContent = ek.name;
        btn.title = DATA.HID_TO_LABEL[ek.code2] || ek.name;
        btn.addEventListener('click', () => {
          assignSelectedKey({ name: ek.name, type: 0, code1: 0, code2: ek.code2 });
        });
        extraGrid.appendChild(btn);
      });
      attachMagneticHover(extraGrid, '.std-extra-key', { skipSelector: '.is-bound' });
    }
  }

  function renderStandardHighlights() {
    const prof = activeProfileObj();
    const cur = selectedPos >= 0 ? prof.keys[selectedPos] : null;
    const grid = $('stdGrid');
    grid.querySelectorAll('.std-key').forEach((btn) => {
      const c2 = parseInt(btn.dataset.code2, 10);
      btn.classList.toggle('is-bound', Boolean(cur && cur.type === 0 && cur.code2 === c2));
    });
    requestAnimationFrame(() => syncGliderToActive(grid, '.ui-active-glider', '.std-key.is-bound'));

    const extraGrid = $('stdExtraGrid');
    if (extraGrid) {
      extraGrid.querySelectorAll('.std-extra-key').forEach((btn) => {
        const c2 = parseInt(btn.dataset.code2, 10);
        btn.classList.toggle('is-bound', Boolean(cur && cur.type === 0 && cur.code2 === c2));
      });
      requestAnimationFrame(() => syncGliderToActive(extraGrid, '.ui-active-glider', '.std-extra-key.is-bound'));
    }
  }

  function renderMediaGrid() {
    const prof = activeProfileObj();
    const cur = selectedPos >= 0 ? prof.keys[selectedPos] : null;
    const grid = $('mediaGrid');
    if (grid.dataset.ready !== '1') {
      grid.dataset.ready = '1';
      grid.innerHTML = '';
      ensureHoverGlider(grid);
      ensureActiveGlider(grid, 'left');
      DATA.MULTIMEDIA_KEYS.forEach((m) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pick-item';
        btn.dataset.code2 = String(m.code2);
        btn.innerHTML = `<span class="pick-item-title"></span><span class="pick-item-sub">${escapeHtml(m.id)}</span>`;
        btn.addEventListener('click', () => {
          assignSelectedKey({ name: m.en, type: 0, code1: 0, code2: m.code2 });
        });
        grid.appendChild(btn);
      });
      attachMagneticHover(grid, '.pick-item', { skipSelector: '.is-bound' });
    }

    const btns = grid.querySelectorAll('.pick-item');
    DATA.MULTIMEDIA_KEYS.forEach((m, idx) => {
      const btn = btns[idx];
      if (!btn) return;
      const bound = Boolean(cur && cur.type === 0 && cur.code2 === m.code2);
      btn.classList.toggle('is-bound', bound);
      const titleEl = btn.querySelector('.pick-item-title');
      if (titleEl) titleEl.textContent = state.lang === 'en' ? m.en : m.idLabel;
    });
    requestAnimationFrame(() => syncGliderToActive(grid, '.ui-active-glider', '.pick-item.is-bound'));
  }

  function renderShortcutPresets() {
    const prof = activeProfileObj();
    const cur = selectedPos >= 0 ? prof.keys[selectedPos] : null;
    const grid = $('shortcutPresetGrid');
    if (grid.dataset.ready !== '1') {
      grid.dataset.ready = '1';
      grid.innerHTML = '';
      ensureHoverGlider(grid);
      ensureActiveGlider(grid, 'left');
      DATA.SHORTCUT_PRESETS.forEach((sc) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pick-item';
        btn.innerHTML = `<span class="pick-item-title"></span><span class="pick-item-sub">${escapeHtml(sc.name)}</span>`;
        btn.addEventListener('click', () => {
          assignSelectedKey({ name: sc.name, type: 1, code1: sc.code1, code2: sc.code2 });
        });
        grid.appendChild(btn);
      });
      attachMagneticHover(grid, '.pick-item', { skipSelector: '.is-bound' });
    }

    const btns = grid.querySelectorAll('.pick-item');
    DATA.SHORTCUT_PRESETS.forEach((sc, idx) => {
      const btn = btns[idx];
      if (!btn) return;
      const bound = Boolean(cur && cur.type === 1 && cur.code1 === sc.code1 && cur.code2 === sc.code2);
      btn.classList.toggle('is-bound', bound);
      const titleEl = btn.querySelector('.pick-item-title');
      if (titleEl) titleEl.textContent = state.lang === 'en' ? sc.en : sc.idLabel;
    });
    requestAnimationFrame(() => syncGliderToActive(grid, '.ui-active-glider', '.pick-item.is-bound'));

    const extraGrid = $('stdExtraGrid');
    if (extraGrid) {
      extraGrid.querySelectorAll('.std-extra-key').forEach((btn) => {
        const c2 = parseInt(btn.dataset.code2, 10);
        btn.classList.toggle('is-bound', Boolean(cur && cur.type === 0 && cur.code2 === c2));
      });
      requestAnimationFrame(() => syncGliderToActive(extraGrid, '.ui-active-glider', '.std-extra-key.is-bound'));
    }
  }

  function renderCustomShortcutPreview() {
    const strip = $('scPreviewStrip');
    const parts = [];
    if (scState.mods.ctrl) parts.push('Ctrl');
    if (scState.mods.shift) parts.push('Shift');
    if (scState.mods.alt) parts.push('Alt');
    if (scState.mods.win) parts.push('Win');

    $('scModGrid').querySelectorAll('.mod-btn').forEach((b) => {
      b.classList.toggle('active', Boolean(scState.mods[b.dataset.mod]));
    });
    $('scKeyInput').value = scState.keyLabel || '';

    if (parts.length === 0 && !scState.keyLabel) {
      strip.innerHTML = '<span class="muted">—</span>';
      return;
    }

    const chips = parts.map((p) => `<span class="key-chip key-chip-ice">${escapeHtml(p)}</span>`);
    if (scState.keyLabel) chips.push(`<span class="key-chip">${escapeHtml(scState.keyLabel)}</span>`);
    strip.innerHTML = chips.join('<span class="muted">+</span>');
  }

  function renderMacroBindGrid() {
    const prof = activeProfileObj();
    const cur = selectedPos >= 0 ? prof.keys[selectedPos] : null;
    const grid = $('macroBindGrid');
    ensureHoverGlider(grid);
    ensureActiveGlider(grid, 'left');
    attachMagneticHover(grid, '.pick-item', { skipSelector: '.is-bound' });
    grid.querySelectorAll('.pick-item, .macro-empty-msg').forEach((n) => n.remove());

    const validMacros = state.macros
      .map((m, idx) => ({ m, idx }))
      .filter((x) => x.m.list && x.m.list.length > 0);

    if (validMacros.length === 0) {
      const msg = document.createElement('div');
      msg.className = 'muted macro-empty-msg';
      msg.textContent = t('macroEmptyNotice');
      grid.appendChild(msg);
      requestAnimationFrame(() => syncGliderToActive(grid, '.ui-active-glider', '.pick-item.is-bound'));
      return;
    }

    validMacros.forEach(({ m, idx }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const bound = Boolean(cur && cur.type === 2 && cur.code2 === idx);
      btn.className = 'pick-item' + (bound ? ' is-bound' : '');
      btn.innerHTML = `
        <span class="pick-item-title">${escapeHtml(m.name)}</span>
        <span class="pick-item-sub">${m.list.length} ${escapeHtml(t('macroActionsCount'))}  |  ${m.count}${escapeHtml(t('macroRepeatUnit'))}</span>
      `;
      btn.addEventListener('click', () => {
        assignSelectedKey({ name: m.name, type: 2, code1: 0, code2: idx });
      });
      grid.appendChild(btn);
    });
    requestAnimationFrame(() => syncGliderToActive(grid, '.ui-active-glider', '.pick-item.is-bound'));
  }

  // ==================== LIGHTING TAB (KONSEP C QUIET RAIL + MAGNETIC DETENT) ====================
  function ensureLightingModesGrid(grid) {
    if (grid.dataset.ready === '1') return;
    grid.dataset.ready = '1';
    grid.innerHTML = '';

    ensureHoverGlider(grid);

    const activeGlider = document.createElement('span');
    activeGlider.className = 'mode-active-glider';
    activeGlider.setAttribute('aria-hidden', 'true');
    const railBar = document.createElement('span');
    railBar.className = 'mode-rail-bar';
    railBar.setAttribute('aria-hidden', 'true');
    activeGlider.appendChild(railBar);
    grid.appendChild(activeGlider);

    DATA.BACKLIGHT_MODES.forEach((m, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.className = 'light-mode-btn';
      btn.dataset.mode = String(m.value);
      const num = String(idx + 1).padStart(2, '0');
      btn.innerHTML = `<span class="light-mode-idx">${num}</span><span class="light-mode-name"></span>`;
      btn.addEventListener('click', () => {
        btn.blur();
        selectLightMode(m.value);
      });
      grid.appendChild(btn);
    });

    const filler = document.createElement('div');
    filler.className = 'light-mode-filler';
    filler.setAttribute('aria-hidden', 'true');
    filler.textContent = `AK820 · ${DATA.BACKLIGHT_MODES.length}`;
    grid.appendChild(filler);

    attachMagneticHover(grid, '.light-mode-btn', { skipSelector: '.active', hideOnSelector: '.light-mode-filler' });
  }

  function renderLightingModes() {
    const prof = activeProfileObj();
    const grid = $('lightModeGrid');
    ensureLightingModesGrid(grid);

    const btns = grid.querySelectorAll('.light-mode-btn');
    DATA.BACKLIGHT_MODES.forEach((m, idx) => {
      const btn = btns[idx];
      if (!btn) return;
      const isActive = prof.light.mode === m.value;
      const label = state.lang === 'en' ? m.en : m.id;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      const nameEl = btn.querySelector('.light-mode-name');
      if (nameEl) nameEl.textContent = label;
    });

    requestAnimationFrame(() => syncGliderToActive(grid, '.mode-active-glider', '.light-mode-btn.active'));
  }

  function ensureSegmentedControl(containerEl, count, onChange) {
    if (containerEl.dataset.ready === '1') return;
    containerEl.dataset.ready = '1';
    containerEl.className = 'seg-pill-track';
    containerEl.innerHTML = '';

    const hoverGlider = document.createElement('span');
    hoverGlider.className = 'ui-hover-glider';
    hoverGlider.setAttribute('aria-hidden', 'true');
    containerEl.appendChild(hoverGlider);

    const glider = document.createElement('span');
    glider.className = 'tab-glider';
    glider.setAttribute('aria-hidden', 'true');
    const gliderInner = document.createElement('span');
    gliderInner.className = 'detent-glider-inner';
    glider.appendChild(gliderInner);
    containerEl.appendChild(glider);

    const btns = [];
    for (let i = 1; i <= count; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.className = 'seg-pill-btn';
      btn.dataset.val = String(i);
      containerEl.appendChild(btn);
      btns.push(btn);
    }

    attachMagneticHover(containerEl, '.seg-pill-btn', { skipSelector: '.active' });

    let pointerId = null;
    let startX = 0;
    let curStep = 0;
    let dragging = false;
    let snapTimer = null;

    const positionGlider = (stepIdx, pullPx) => {
      const targetBtn = btns[stepIdx];
      if (!targetBtn) return;
      const w = targetBtn.offsetWidth;
      const h = targetBtn.offsetHeight;
      if (w <= 0 || h <= 0) return;
      glider.style.width = `${w}px`;
      glider.style.height = `${h}px`;
      glider.style.transform = `translate3d(${(targetBtn.offsetLeft + (pullPx || 0)).toFixed(2)}px, ${targetBtn.offsetTop}px, 0)`;
    };

    const triggerSnapPulse = () => {
      glider.classList.remove('is-snapping');
      void glider.offsetWidth;
      glider.classList.add('is-snapping');
      if (snapTimer) clearTimeout(snapTimer);
      snapTimer = setTimeout(() => {
        snapTimer = null;
        glider.classList.remove('is-snapping');
      }, 150);
    };

    containerEl.addEventListener('pointerdown', (e) => {
      if (containerEl.classList.contains('is-disabled') || e.button !== 0) return;
      e.preventDefault();
      if (typeof containerEl._hideHoverGlider === 'function') containerEl._hideHoverGlider();
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      pointerId = e.pointerId;
      try { containerEl.setPointerCapture(pointerId); } catch (_) {}
      startX = e.clientX;
      curStep = clampInt(containerEl._detentVal, 1, count, 1) - 1;
      dragging = false;
    });

    const getTrackMetrics = () => {
      const firstRect = btns[0].getBoundingClientRect();
      const lastRect = btns[count - 1].getBoundingClientRect();
      const innerLeft = firstRect.left;
      const innerW = Math.max(1, lastRect.right - firstRect.left);
      return { innerLeft, innerW, stepW: innerW / count };
    };

    containerEl.addEventListener('pointermove', (e) => {
      if (pointerId !== e.pointerId || containerEl.classList.contains('is-disabled')) return;
      const { innerLeft, innerW, stepW } = getTrackMetrics();

      if (!dragging && Math.abs(e.clientX - startX) > 4) {
        dragging = true;
        containerEl.classList.add('is-dragging');
      }
      if (!dragging) return;

      const rawIdx = Math.max(-0.35, Math.min(count - 0.65, ((e.clientX - innerLeft) / innerW) * count - 0.5));
      let delta = rawIdx - curStep;
      const thresh = 0.62;
      let snapped = false;

      while (delta > thresh && curStep < count - 1) {
        curStep++;
        delta = rawIdx - curStep;
        snapped = true;
      }
      while (delta < -thresh && curStep > 0) {
        curStep--;
        delta = rawIdx - curStep;
        snapped = true;
      }

      if (snapped) {
        containerEl._detentVal = curStep + 1;
        triggerSnapPulse();
        onChange(curStep + 1);
      }

      const maxPull = stepW * 0.12;
      const pullPx = Math.tanh(delta * 1.55) * maxPull;
      positionGlider(curStep, pullPx);
    });

    const finishPointer = (e, canceled) => {
      if (pointerId !== e.pointerId) return;
      try { containerEl.releasePointerCapture(pointerId); } catch (_) {}
      const wasDragging = dragging;
      pointerId = null;
      dragging = false;
      containerEl.classList.remove('is-dragging');

      if (!canceled && !wasDragging && !containerEl.classList.contains('is-disabled')) {
        const { innerLeft, innerW } = getTrackMetrics();
        const clicked = Math.max(0, Math.min(count - 1, Math.floor(((e.clientX - innerLeft) / innerW) * count)));
        if (clicked + 1 !== containerEl._detentVal) {
          containerEl._detentVal = clicked + 1;
          triggerSnapPulse();
          onChange(clicked + 1);
        }
      }

      requestAnimationFrame(() => syncSegmentedGlider(containerEl, false));
    };

    containerEl.addEventListener('pointerup', (e) => finishPointer(e, false));
    containerEl.addEventListener('pointercancel', (e) => finishPointer(e, true));
  }

  function updateSegmentedControl(containerEl, val, count, labels, disabled) {
    const clamped = clampInt(val, 1, count, 1);
    containerEl._detentVal = clamped;
    containerEl.classList.toggle('is-disabled', Boolean(disabled));

    containerEl.querySelectorAll('.seg-pill-btn').forEach((btn, idx) => {
      const i = idx + 1;
      const isActive = !disabled && i === clamped;
      btn.textContent = labels[idx];
      btn.disabled = Boolean(disabled);
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    if (!containerEl.classList.contains('is-dragging')) {
      requestAnimationFrame(() => syncSegmentedGlider(containerEl, false));
    }
  }

  function renderLightingControls() {
    const prof = activeProfileObj();
    const meta = getModeMeta(prof.light.mode);
    const bri = clampInt(prof.light.brightness, 1, 5, 5);
    const spd = clampInt(prof.light.speed, 1, 5, 3);
    const isOff = bri <= 1;

    // Magnetic Detent Solid-Pill Control — Brightness
    const briLabels = t('lightBriLabels');
    const briDescs = t('lightBriDescs');
    $('valBrightness').textContent = briDescs[bri - 1];
    const briEl = $('meterBrightness');
    ensureSegmentedControl(briEl, 5, (val) => setLightBrightness(val));
    updateSegmentedControl(briEl, bri, 5, briLabels, false);

    // Magnetic Detent Solid-Pill Control — Speed
    const spdDisabled = !meta.hasSpeed || isOff;
    const spdDescs = t('lightSpeedDescs');
    $('valSpeed').textContent = spdDisabled ? '—' : spdDescs[spd - 1];
    const spdEl = $('meterSpeed');
    ensureSegmentedControl(spdEl, 5, (val) => {
      if (!spdEl.classList.contains('is-disabled')) setLightSpeed(val);
    });
    updateSegmentedControl(spdEl, spd, 5, ['1', '2', '3', '4', '5'], spdDisabled);

    $('blockSpeed').classList.toggle('is-disabled', spdDisabled);
  }

  function selectLightMode(modeValue) {
    const prof = activeProfileObj();
    const mem = prof.lightMemory[modeValue] || { speed: prof.light.speed };
    // Keep active brightness consistent across mode switches; restore lastOnBrightness when switching from OFF
    const bri = prof.light.brightness >= 2
      ? clampInt(prof.light.brightness, 2, 5, 5)
      : clampInt(prof.light.lastOnBrightness, 2, 5, 5);
    const spd = clampInt(mem.speed, 1, 5, 3);
    prof.light = {
      mode: modeValue,
      brightness: bri,
      speed: spd,
      lastOnBrightness: bri
    };
    prof.lightMemory[modeValue] = {
      brightness: bri,
      speed: spd,
      lastOnBrightness: bri
    };
    saveState();
    resetLedTransients();
    renderProfiles();
    renderLightingModes();
    renderLightingControls();
    applyLedVisuals();
    pushLightToHardware();
  }

  function setLightBrightness(val) {
    const prof = activeProfileObj();
    const bri = clampInt(val, 1, 5, 5);
    if (bri === prof.light.brightness) return;
    const wasOff = prof.light.brightness <= 1;
    if (bri >= 2) prof.light.lastOnBrightness = bri;
    prof.light.brightness = bri;
    prof.lightMemory[prof.light.mode] = {
      brightness: bri,
      speed: prof.light.speed,
      lastOnBrightness: prof.light.lastOnBrightness
    };
    saveState();
    if (wasOff && bri >= 2) resetLedTransients();
    renderProfiles();
    renderLightingControls();
    applyLedVisuals();
    pushLightToHardware();
  }

  function setLightSpeed(val) {
    const prof = activeProfileObj();
    const meta = getModeMeta(prof.light.mode);
    if (!meta.hasSpeed || prof.light.brightness <= 1) return;
    const spd = clampInt(val, 1, 5, 3);
    if (spd === prof.light.speed) return;
    prof.light.speed = spd;
    prof.lightMemory[prof.light.mode] = {
      brightness: prof.light.brightness,
      speed: spd,
      lastOnBrightness: prof.light.lastOnBrightness
    };
    saveState();
    renderLightingControls();
    applyLedVisuals();
    pushLightToHardware();
  }

  function pushLightToHardware() {
    if (!engine.isConnected) {
      markPendingSync(true, false);
      return;
    }
    if (lightDebounceTimer) clearTimeout(lightDebounceTimer);
    lightDebounceTimer = setTimeout(async () => {
      lightDebounceTimer = null;
      if (!engine.isConnected) {
        markPendingSync(true, false);
        return;
      }
      const prof = activeProfileObj();
      const sig = getLightSig(prof);
      try {
        await engine.setLightMode(prof.light);
        lastHwLightSig = sig;
        if (state.pendingSync) state.pendingSync.light = false;
        saveState();
      } catch (err) {
        if (!engine.isConnected) {
          markPendingSync(true, false);
          updateConnectionUI();
        }
        showToast(String(err.message || err), 'warn');
      }
    }, 55);
  }

  // ==================== MACRO EDITOR ====================
  function renderMacroList() {
    const listEl = $('macroList');
    ensureHoverGlider(listEl);
    ensureActiveGlider(listEl, 'left');
    attachMagneticHover(listEl, '.macro-item', { skipSelector: '.active' });
    listEl.querySelectorAll('.macro-item, .macro-list-empty').forEach((n) => n.remove());
    $('macroCountBadge').textContent = String(state.macros.length);

    if (state.macros.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted macro-list-empty';
      empty.textContent = t('macroEmptyNotice');
      listEl.appendChild(empty);
      requestAnimationFrame(() => syncGliderToActive(listEl, '.ui-active-glider', '.macro-item.active'));
      return;
    }

    state.macros.forEach((m, idx) => {
      const card = document.createElement('div');
      card.className = 'macro-item' + (idx === selectedMacroIdx ? ' active' : '');
      card.addEventListener('click', async () => {
        if (isRecording) await stopRecording();
        stopMacroPreview();
        selectedMacroIdx = idx;
        renderMacroList();
        renderMacroEditor();
      });

      const top = document.createElement('div');
      top.className = 'macro-item-top';
      top.innerHTML = `
        <span class="macro-item-name">${escapeHtml(m.name)}</span>
        <span class="macro-item-meta">${m.list.length}/30  |  ${m.count}×</span>
      `;

      const ops = document.createElement('div');
      ops.className = 'macro-item-ops';

      const bRename = document.createElement('button');
      bRename.type = 'button';
      bRename.className = 'btn btn-outline btn-xs';
      bRename.textContent = t('macroRename');
      bRename.addEventListener('click', (e) => { e.stopPropagation(); renameMacro(idx); });

      const bDup = document.createElement('button');
      bDup.type = 'button';
      bDup.className = 'btn btn-outline btn-xs';
      bDup.textContent = t('macroDuplicate');
      bDup.addEventListener('click', (e) => { e.stopPropagation(); duplicateMacro(idx); });

      const bExport = document.createElement('button');
      bExport.type = 'button';
      bExport.className = 'btn btn-outline btn-xs';
      bExport.textContent = t('macroExport');
      bExport.addEventListener('click', (e) => { e.stopPropagation(); exportMacro(idx); });

      const bDel = document.createElement('button');
      bDel.type = 'button';
      bDel.className = 'btn btn-outline-danger btn-xs';
      bDel.textContent = t('macroDelete');
      bDel.addEventListener('click', (e) => { e.stopPropagation(); deleteMacro(idx); });

      ops.appendChild(bRename);
      ops.appendChild(bDup);
      ops.appendChild(bExport);
      ops.appendChild(bDel);

      card.appendChild(top);
      card.appendChild(ops);
      listEl.appendChild(card);
    });
    requestAnimationFrame(() => syncGliderToActive(listEl, '.ui-active-glider', '.macro-item.active'));
  }

  function renderMacroEditor() {
    const hasSel = selectedMacroIdx >= 0 && selectedMacroIdx < state.macros.length;
    $('macroEmptyState').classList.toggle('hidden', hasSel);
    $('macroEditorBody').classList.toggle('hidden', !hasSel);
    if (!hasSel) return;

    const m = state.macros[selectedMacroIdx];
    $('macroEdTitle').textContent = m.name;
    $('macroActionBadge').textContent = `${m.list.length} / ${DATA.MAX_MACRO_ACTIONS}`;
    $('macroRepeatInput').value = String(m.count);

    const prevBtn = $('btnMacroPreview');
    if (prevBtn) {
      prevBtn.className = isPreviewingMacro ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
      prevBtn.disabled = isRecording || m.list.length === 0;
      $('macroPreviewLabel').textContent = isPreviewingMacro ? t('macroPreviewStop') : t('macroPreviewStart');
    }
    $('macroPreviewBanner').classList.toggle('hidden', !isPreviewingMacro);

    const recBtn = $('btnMacroRecord');
    recBtn.className = isRecording ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm';
    $('macroRecordLabel').textContent = isRecording ? t('macroRecordStop') : t('macroRecordStart');
    $('macroRecBanner').classList.toggle('hidden', !isRecording);

    const tbody = $('macroTableBody');
    tbody.innerHTML = '';
    $('macroTableEmpty').classList.toggle('hidden', m.list.length > 0);

    m.list.forEach((act, rowIdx) => {
      const tr = document.createElement('tr');
      if (isPreviewingMacro && rowIdx === macroPreviewStepIdx) tr.classList.add('is-preview-active');
      const keyLabel = DATA.HID_TO_LABEL[act.code] || `#${act.code}`;
      const isDown = act.action === 1;

      tr.innerHTML = `
        <td class="col-no mono muted">${rowIdx + 1}</td>
        <td class="col-key"><span class="key-chip">${escapeHtml(keyLabel)}</span></td>
        <td class="col-act"><span class="act-pill ${isDown ? 'is-down' : ''}">${escapeHtml(isDown ? t('macroActDown') : t('macroActUp'))}</span></td>
        <td class="col-delay"><input type="number" class="row-delay-input" min="10" max="31000" value="${act.delay}" /></td>
        <td class="col-ops">
          <div class="row-ops">
            <button type="button" class="mini-op-btn" data-op="up" title="Move Up"><svg class="ico-glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="9.5" x2="6" y2="2.5"/><polyline points="3 5.5 6 2.5 9 5.5"/></svg></button>
            <button type="button" class="mini-op-btn" data-op="down" title="Move Down"><svg class="ico-glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="2.5" x2="6" y2="9.5"/><polyline points="3 6.5 6 9.5 9 6.5"/></svg></button>
            <button type="button" class="mini-op-btn del" data-op="del" title="Delete"><svg class="ico-glyph" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"><line x1="3" y1="3" x2="9" y2="9"/><line x1="9" y1="3" x2="3" y2="9"/></svg></button>
          </div>
        </td>
      `;

      const delayIn = tr.querySelector('.row-delay-input');
      delayIn.addEventListener('change', () => {
        act.delay = clampInt(delayIn.value, 10, 31000, 10);
        delayIn.value = String(act.delay);
        onMacroMutated(selectedMacroIdx);
      });

      tr.querySelector('[data-op="up"]').addEventListener('click', () => {
        if (rowIdx <= 0) return;
        const tmp = m.list[rowIdx - 1];
        m.list[rowIdx - 1] = m.list[rowIdx];
        m.list[rowIdx] = tmp;
        onMacroMutated(selectedMacroIdx);
      });

      tr.querySelector('[data-op="down"]').addEventListener('click', () => {
        if (rowIdx >= m.list.length - 1) return;
        const tmp = m.list[rowIdx + 1];
        m.list[rowIdx + 1] = m.list[rowIdx];
        m.list[rowIdx] = tmp;
        onMacroMutated(selectedMacroIdx);
      });

      tr.querySelector('[data-op="del"]').addEventListener('click', () => {
        m.list.splice(rowIdx, 1);
        onMacroMutated(selectedMacroIdx);
      });

      tbody.appendChild(tr);
    });
    requestAnimationFrame(() => syncGliderToActive($('macroDelayModeGroup'), '.tab-glider', 'button.active'));
  }

  function isMacroUsedInProfile(prof, macroIdx) {
    return prof.keys.some((k) => k.type === 2 && k.code2 === macroIdx);
  }

  async function onMacroMutated(macroIdx, opts) {
    stopMacroPreview();
    saveState();
    renderMacroList();
    renderMacroEditor();
    renderMacroBindGrid();
    renderKeyboardKeys();
    renderInspector();
    if (opts && opts.skipHardwareSync) return;
    if (isMacroUsedInProfile(activeProfileObj(), macroIdx)) {
      if (opts && opts.immediate) {
        await syncActiveProfileKeys();
      } else {
        scheduleMacroHardwareSync();
      }
    }
  }

  async function addNewMacro() {
    if (isRecording) await stopRecording();
    stopMacroPreview();
    if (state.macros.length >= MAX_MACROS) {
      showToast(t('toastMacroLimit'), 'warn');
      return;
    }
    const suggested = `Macro ${state.macros.length + 1}`;
    const name = await openModal({ title: t('macroNew'), inputValue: suggested, confirmText: t('save') });
    if (typeof name !== 'string' || !name.trim()) return;
    state.macros.push({ name: name.trim().slice(0, 24), count: 1, list: [] });
    selectedMacroIdx = state.macros.length - 1;
    saveState();
    renderMacroList();
    renderMacroEditor();
    renderMacroBindGrid();
  }

  async function renameMacro(idx) {
    const m = state.macros[idx];
    if (!m) return;
    const name = await openModal({ title: t('macroRename'), inputValue: m.name, confirmText: t('save') });
    if (typeof name !== 'string' || !name.trim()) return;
    m.name = name.trim().slice(0, 24);
    state.profiles.forEach((p) => {
      p.keys.forEach((k) => { if (k.type === 2 && k.code2 === idx) k.keyName = m.name; });
    });
    saveState();
    renderMacroList();
    renderMacroEditor();
    renderMacroBindGrid();
    renderKeyboardKeys();
    renderInspector();
  }

  async function duplicateMacro(idx) {
    const m = state.macros[idx];
    if (!m) return;
    if (isRecording) await stopRecording();
    stopMacroPreview();
    if (state.macros.length >= MAX_MACROS) {
      showToast(t('toastMacroLimit'), 'warn');
      return;
    }
    const copyName = `${m.name} (2)`.slice(0, 24);
    state.macros.push({
      name: copyName,
      count: m.count,
      list: m.list.map((a) => ({ type: 2, action: a.action, code: a.code, delay: a.delay }))
    });
    selectedMacroIdx = state.macros.length - 1;
    saveState();
    renderMacroList();
    renderMacroEditor();
    renderMacroBindGrid();
    showToast(t('macroDuplicated'), 'ice');
  }

  async function generateTextMacro() {
    if (selectedMacroIdx < 0) return;
    const m = state.macros[selectedMacroIdx];
    if (!m) return;
    const remain = DATA.MAX_MACRO_ACTIONS - m.list.length;
    if (remain < 2) {
      showToast(t('toastLimitActions'), 'warn');
      return;
    }
    const text = await openModal({
      title: t('macroTextGenTitle'),
      desc: t('macroTextGenDesc'),
      inputValue: '',
      placeholder: t('macroTextGenPlaceholder'),
      confirmText: t('macroAddBtn'),
      maxLength: 15
    });
    if (typeof text !== 'string' || !text.length) return;
    const delay = clampInt($('macroManualDelay').value, 10, 31000, 25);
    let addedChars = 0;
    let truncated = false;
    let shiftHeld = false;
    for (const rawCh of text) {
      const isUpper = rawCh >= 'A' && rawCh <= 'Z';
      const entry = ASCII_TO_HID[isUpper ? rawCh.toLowerCase() : rawCh];
      if (!entry) continue;
      const hid = entry[0];
      const needShift = isUpper || entry[1] === 1;
      if (needShift) {
        // Need 4 slots when opening Shift (ShiftDown + Down + Up + reserved ShiftUp), or 3 slots if Shift is already held (Down + Up + reserved ShiftUp)
        const neededWithReserve = shiftHeld ? 3 : 4;
        if (m.list.length + neededWithReserve > DATA.MAX_MACRO_ACTIONS) {
          truncated = true;
          break;
        }
        if (!shiftHeld) {
          m.list.push({ type: 2, action: 1, code: 225, delay: 10 });
          shiftHeld = true;
        }
        m.list.push({ type: 2, action: 1, code: hid, delay });
        m.list.push({ type: 2, action: 2, code: hid, delay });
        addedChars++;
      } else {
        const releaseCost = shiftHeld ? 1 : 0;
        if (m.list.length + releaseCost + 2 > DATA.MAX_MACRO_ACTIONS) {
          truncated = true;
          break;
        }
        if (shiftHeld) {
          m.list.push({ type: 2, action: 2, code: 225, delay: 10 });
          shiftHeld = false;
        }
        m.list.push({ type: 2, action: 1, code: hid, delay });
        m.list.push({ type: 2, action: 2, code: hid, delay });
        addedChars++;
      }
    }
    if (shiftHeld) {
      m.list.push({ type: 2, action: 2, code: 225, delay: 10 });
      shiftHeld = false;
    }
    if (addedChars === 0) {
      showToast(t('macroTextGenEmpty'), 'warn');
      return;
    }
    await onMacroMutated(selectedMacroIdx);
    showToast(t(truncated ? 'macroTextGenTruncated' : 'macroTextGenOk'), truncated ? 'warn' : 'ice');
  }

  function exportFullBackup() {
    const payload = {
      app: 'Ajazz AK820 Monochrome',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      lang: state.lang,
      theme: state.theme,
      edition: state.edition,
      whiteTone: state.whiteTone,
      activeProfile: state.activeProfile,
      profiles: state.profiles,
      macros: state.macros
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ajazz-ak820-monochrome-backup-v${APP_VERSION}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(t('toastBackupExportOk'), 'ice');
  }

  async function importFullBackup(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      showToast(t('toastFileTooLarge'), 'warn');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        if (!parsed || !Array.isArray(parsed.profiles) || parsed.profiles.length < 1) {
          throw new Error('invalid');
        }
        if (isRecording) await stopRecording();
        stopMacroPreview();
        const nextLang = parsed.lang === 'id' ? 'id' : 'en';
        const nextTheme = parsed.theme === 'light' ? 'light' : 'dark';
        const nextEd = parsed.edition === 'black' ? 'black' : 'white';
        const nextTone = WHITE_TONES.includes(parsed.whiteTone) ? parsed.whiteTone : 'balanced';
        const nextMacros = Array.isArray(parsed.macros)
          ? parsed.macros
              .filter((m) => m && typeof m.name === 'string')
              .slice(0, MAX_MACROS)
              .map((m) => ({
                name: m.name.trim().slice(0, 24) || 'Macro',
                count: clampInt(m.count, 1, 255, 1),
                list: Array.isArray(m.list)
                  ? m.list.slice(0, DATA.MAX_MACRO_ACTIONS).map((a) => ({
                      type: 2, action: a && a.action === 2 ? 2 : 1,
                      code: clampInt(a && a.code, 1, 255, 4),
                      delay: clampInt(a && a.delay, 10, 31000, 10)
                    }))
                  : []
              }))
          : [];
        const nextProfiles = parsed.profiles.slice(0, MAX_PROFILES).map((p, idx) => {
          const def = makeDefaultProfile(idx, nextLang);
          const safeP = p && typeof p === 'object' ? p : {};
          const keys = sanitizeProfileKeys(safeP.keys, def.keys, nextMacros.length);
          const validMode = DATA.BACKLIGHT_MODES.some((m) => m.value === (safeP.light && safeP.light.mode)) ? safeP.light.mode : 1;
          const bri = clampInt(safeP.light && safeP.light.brightness, 1, 5, 5);
          const spd = clampInt(safeP.light && safeP.light.speed, 1, 5, 3);
          const lastOn = clampInt(safeP.light && safeP.light.lastOnBrightness, 2, 5, bri >= 2 ? bri : 5);
          const hasTrimmedName = typeof safeP.name === 'string' && Boolean(safeP.name.trim());
          return {
            name: hasTrimmedName ? safeP.name.trim().slice(0, 18) : def.name,
            customName: Boolean(safeP.customName) || (idx >= 3 && hasTrimmedName),
            light: { mode: validMode, brightness: bri, speed: spd, lastOnBrightness: lastOn },
            lightMemory: sanitizeLightMemory(safeP.lightMemory),
            keys
          };
        });
        state = {
          lang: nextLang,
          theme: nextTheme,
          edition: nextEd,
          whiteTone: nextTone,
          activeProfile: clampInt(parsed.activeProfile, 0, nextProfiles.length - 1, 0),
          pendingSync: { light: true, keys: true },
          profiles: nextProfiles,
          macros: nextMacros
        };
        selectedPos = -1;
        selectedMacroIdx = state.macros.length > 0 ? 0 : -1;
        saveState();
        applyTheme();
        applyLanguage();
        if (engine.isConnected) await flushPendingSyncOnConnect({ silent: true });
        showToast(t('toastBackupImportOk'), 'ice');
      } catch (_) {
        showToast(t('toastBackupImportErr'), 'warn');
      }
    };
    reader.readAsText(file);
  }

  async function deleteMacro(idx) {
    const m = state.macros[idx];
    if (!m) return;
    const ok = await openModal({
      title: t('deleteMacroTitle'),
      desc: `${m.name} — ${t('deleteMacroDesc')}`,
      confirmText: t('macroDelete'),
      danger: true
    });
    if (!ok) return;

    if (isRecording) await stopRecording();
    stopMacroPreview();
    const activeAffected = isMacroUsedInProfile(activeProfileObj(), idx);
    state.macros.splice(idx, 1);

    state.profiles.forEach((p) => {
      p.keys.forEach((k, pos) => {
        if (k.type === 2) {
          if (k.code2 === idx) {
            const orig = DATA.LAYOUT_KEYS[pos];
            p.keys[pos] = {
              index: orig.index, layer: 0, keyValue: orig.code,
              keyName: orig.name, lang: '', type: 0, code1: 0, code2: orig.code, code3: 0
            };
          } else if (k.code2 > idx) {
            k.code2 -= 1;
          }
        }
      });
    });

    if (selectedMacroIdx >= state.macros.length) selectedMacroIdx = state.macros.length - 1;
    saveState();
    renderProfiles();
    renderMacroList();
    renderMacroEditor();
    renderMacroBindGrid();
    renderKeyboardKeys();
    renderInspector();

    if (activeAffected) await syncActiveProfileKeys();
  }

  function exportMacro(idx) {
    const m = state.macros[idx];
    if (!m) return;
    const blob = new Blob([JSON.stringify(m, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${m.name.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'macro'}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(t('toastExportOk'), 'ice');
  }

  function importMacroFile(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      showToast(t('toastFileTooLarge'), 'warn');
      return;
    }
    if (state.macros.length >= MAX_MACROS) {
      showToast(t('toastMacroLimit'), 'warn');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const items = Array.isArray(parsed) ? parsed : [parsed];
        let added = 0;
        let hitCap = false;
        for (const item of items) {
          if (!item || typeof item.name !== 'string' || !Array.isArray(item.list)) continue;
          if (state.macros.length >= MAX_MACROS) {
            hitCap = true;
            break;
          }
          state.macros.push({
            name: item.name.trim().slice(0, 24) || `Macro ${state.macros.length + 1}`,
            count: clampInt(item.count, 1, 255, 1),
            list: item.list.slice(0, DATA.MAX_MACRO_ACTIONS).map((a) => ({
              type: 2, action: a && a.action === 2 ? 2 : 1,
              code: clampInt(a && a.code, 1, 255, 4), delay: clampInt(a && a.delay, 10, 31000, 10)
            }))
          });
          added++;
        }
        if (added === 0) throw new Error(hitCap ? 'limit' : 'empty');
        selectedMacroIdx = state.macros.length - 1;
        saveState();
        renderMacroList();
        renderMacroEditor();
        renderMacroBindGrid();
        showToast(t(hitCap ? 'toastMacroLimit' : 'toastImportOk'), hitCap ? 'warn' : 'ice');
      } catch (err) {
        showToast(t(err && err.message === 'limit' ? 'toastMacroLimit' : 'toastImportErr'), 'warn');
      }
    };
    reader.readAsText(file);
  }

  function stopMacroPreview() {
    if (macroPreviewTimer) {
      clearTimeout(macroPreviewTimer);
      macroPreviewTimer = null;
    }
    const wasRunning = isPreviewingMacro;
    isPreviewingMacro = false;
    macroPreviewStepIdx = -1;
    const tbody = $('macroTableBody');
    if (tbody) {
      tbody.querySelectorAll('tr.is-preview-active').forEach((r) => r.classList.remove('is-preview-active'));
    }
    const banner = $('macroPreviewBanner');
    if (banner) banner.classList.add('hidden');
    if (wasRunning && $('btnMacroPreview')) {
      const m = selectedMacroIdx >= 0 ? state.macros[selectedMacroIdx] : null;
      $('btnMacroPreview').className = 'btn btn-outline btn-sm';
      $('btnMacroPreview').disabled = isRecording || !m || !m.list || m.list.length === 0;
      $('macroPreviewLabel').textContent = t('macroPreviewStart');
    }
  }

  async function startMacroPreview() {
    if (selectedMacroIdx < 0) return;
    const m = state.macros[selectedMacroIdx];
    if (!m || !m.list || m.list.length === 0) {
      showToast(t('macroPreviewEmpty'), 'warn');
      return;
    }
    if (isRecording) await stopRecording();
    stopMacroPreview();
    isPreviewingMacro = true;
    const prevBtn = $('btnMacroPreview');
    prevBtn.className = 'btn btn-primary btn-sm';
    prevBtn.disabled = false;
    $('macroPreviewLabel').textContent = t('macroPreviewStop');
    $('macroPreviewBanner').classList.remove('hidden');

    const runStep = (idx) => {
      if (!isPreviewingMacro || selectedMacroIdx < 0 || state.macros[selectedMacroIdx] !== m) {
        stopMacroPreview();
        return;
      }
      if (idx >= m.list.length) {
        stopMacroPreview();
        showToast(t('macroPreviewDone'), 'ice');
        return;
      }
      macroPreviewStepIdx = idx;
      const act = m.list[idx];
      const rows = $('macroTableBody').querySelectorAll('tr');
      rows.forEach((r, ri) => r.classList.toggle('is-preview-active', ri === idx));
      if (rows[idx] && typeof rows[idx].scrollIntoView === 'function') {
        rows[idx].scrollIntoView({ block: 'nearest' });
      }
      const keyLabel = DATA.HID_TO_LABEL[act.code] || `#${act.code}`;
      const actLabel = act.action === 1 ? t('macroActDown') : t('macroActUp');
      $('macroPreviewText').textContent = `${t('macroPreviewStep')}: #${idx + 1}/${m.list.length} — ${keyLabel} (${actLabel}) · ${act.delay} ms`;
      const waitMs = Math.max(90, Math.min(act.delay, 1200));
      macroPreviewTimer = setTimeout(() => runStep(idx + 1), waitMs);
    };
    runStep(0);
  }

  function startRecording() {
    if (selectedMacroIdx < 0) return;
    stopMacroPreview();
    const m = state.macros[selectedMacroIdx];
    if (m.list.length + 2 > DATA.MAX_MACRO_ACTIONS) {
      showToast(t('toastLimitActions'), 'warn');
      return;
    }
    if (isKeyTesting) toggleKeyTest(false);
    recordedDownKeys.clear();
    isRecording = true;
    recLastTs = 0;
    renderMacroEditor();
  }

  async function stopRecording() {
    if (!isRecording) return;
    isRecording = false;
    recLastTs = 0;
    const m = selectedMacroIdx >= 0 ? state.macros[selectedMacroIdx] : null;
    // Safely close any still-held keys so AK820 never leaves stuck modifiers/keys in Windows
    if (m && recordedDownKeys.size > 0) {
      for (const hid of recordedDownKeys) {
        if (m.list.length >= DATA.MAX_MACRO_ACTIONS) break;
        m.list.push({ type: 2, action: 2, code: hid, delay: 10 });
      }
    }
    recordedDownKeys.clear();
    await onMacroMutated(selectedMacroIdx, { immediate: true });
  }

  function handleMacroRecordKey(e, isDown) {
    if (!isRecording || selectedMacroIdx < 0 || e.repeat) return;
    const hid = DATA.EVENT_CODE_TO_HID[e.code];
    if (!hid) return;
    e.preventDefault();
    e.stopPropagation();

    const m = state.macros[selectedMacroIdx];

    // On Windows, PrintScreen often only fires keyup in WebView2
    if (!isDown && e.code === 'PrintScreen' && !recordedDownKeys.has(hid)) {
      if (m.list.length + recordedDownKeys.size + 2 > DATA.MAX_MACRO_ACTIONS) {
        showToast(t('toastLimitActions'), 'warn');
        if (recordedDownKeys.size === 0) stopRecording();
        return;
      }
      const now = performance.now();
      let delay = 10;
      if (recDelayMode === 'fixed') delay = clampInt($('macroFixedDelay').value, 10, 31000, 50);
      else if (recDelayMode === 'real') delay = recLastTs > 0 ? clampInt(Math.round(now - recLastTs), 10, 31000, 10) : 10;
      recLastTs = now;
      m.list.push(
        { type: 2, action: 1, code: hid, delay },
        { type: 2, action: 2, code: hid, delay: 10 }
      );
      if (m.list.length >= DATA.MAX_MACRO_ACTIONS || m.list.length + 2 > DATA.MAX_MACRO_ACTIONS) {
        showToast(t('toastLimitActions'), 'warn');
        stopRecording();
      } else {
        saveState();
        renderMacroList();
        renderMacroEditor();
      }
      return;
    }

    if (isDown) {
      if (recordedDownKeys.has(hid)) return;
      // Reserve room for every currently held key's matching keyup + this pair
      if (m.list.length + recordedDownKeys.size + 2 > DATA.MAX_MACRO_ACTIONS) {
        showToast(t('toastLimitActions'), 'warn');
        if (recordedDownKeys.size === 0) stopRecording();
        return;
      }
      recordedDownKeys.add(hid);
    } else {
      // Ignore orphan keyup (e.g. Space/Enter releasing the button that started recording)
      if (!recordedDownKeys.has(hid)) return;
      recordedDownKeys.delete(hid);
    }

    const now = performance.now();
    let delay = 10;
    if (recDelayMode === 'fixed') delay = clampInt($('macroFixedDelay').value, 10, 31000, 50);
    else if (recDelayMode === 'real') delay = recLastTs > 0 ? clampInt(Math.round(now - recLastTs), 10, 31000, 10) : 10;
    recLastTs = now;

    m.list.push({ type: 2, action: isDown ? 1 : 2, code: hid, delay });

    if (m.list.length >= DATA.MAX_MACRO_ACTIONS || (recordedDownKeys.size === 0 && m.list.length + 2 > DATA.MAX_MACRO_ACTIONS)) {
      showToast(t('toastLimitActions'), 'warn');
      stopRecording();
    } else {
      saveState();
      renderMacroList();
      renderMacroEditor();
    }
  }

  // ==================== KEY TEST ====================
  function clearAllPressedVisuals() {
    ledHeldKeys.clear();
    $('kbGrid').querySelectorAll('.k-hit.is-pressed').forEach((el) => el.classList.remove('is-pressed'));
  }

  function toggleKeyTest(forceState) {
    const next = typeof forceState === 'boolean' ? forceState : !isKeyTesting;
    isKeyTesting = next;
    $('btnKeyTest').classList.toggle('is-active', isKeyTesting);
    $('btnKeyTest').querySelector('span').textContent = isKeyTesting ? t('btnExitTest') : t('btnKeyTest');
    $('keyTestBanner').classList.toggle('hidden', !isKeyTesting);
    if (!isKeyTesting) {
      clearAllPressedVisuals();
      if (knobVolShowTimer) {
        clearTimeout(knobVolShowTimer);
        knobVolShowTimer = null;
      }
      if (knobEl) knobEl.classList.remove('is-pressed', 'is-vol-shown');
      isKnobPressed = false;
      volChangedWhileMuted = false;
      updateKnobIdleDisplay();
      $('keyTestLast').textContent = '—';
    }
  }

  function setPressedVisual(hidCode, pressed) {
    if (!hidCode) return;
    const hit = hitByCode.get(hidCode);
    if (hit) hit.classList.toggle('is-pressed', pressed);
    const pos = posByCode.get(hidCode);
    if (pos !== undefined) {
      if (pressed) {
        if (!ledHeldKeys.has(pos)) {
          ledHeldKeys.add(pos);
          if (activeTab === 'lighting') triggerLedKeyEvent(pos);
        }
      } else {
        ledHeldKeys.delete(pos);
      }
    }
  }

  // ==================== SETTINGS ====================
  function renderSettingsShortcuts() {
    const list = $('hwShortcutList');
    list.innerHTML = '';
    const items = (DATA.I18N[state.lang] || DATA.I18N.id).hwShortcuts || [];
    items.forEach((it) => {
      const row = document.createElement('div');
      row.className = 'hw-sc-row';
      row.innerHTML = `
        <span class="key-chip">${escapeHtml(it.keys)}</span>
        <span class="hw-sc-desc">${escapeHtml(it.desc)}</span>
      `;
      list.appendChild(row);
    });
  }

  function cycleWhiteTone() {
    if (state.edition !== 'white') return;
    const curIdx = WHITE_TONES.indexOf(state.whiteTone);
    const nextTone = WHITE_TONES[(curIdx + 1) % WHITE_TONES.length];
    state.whiteTone = nextTone;
    saveState();
    applyEdition();
    const toastMap = {
      balanced: t('whiteToneBalanced'),
      dim: t('whiteToneDim'),
      soft: t('whiteToneSoft'),
      bright: t('whiteToneBright')
    };
    showToast(toastMap[nextTone] || nextTone, 'ice');
  }

  async function doFactoryReset() {
    if (isSyncing) return;
    const ok = await openModal({
      title: t('factoryTitle'),
      desc: t('factoryDesc'),
      confirmText: t('setResetBtn'),
      danger: true
    });
    if (!ok) return;

    if (isRecording) await stopRecording();
    stopMacroPreview();
    if (isKeyTesting) toggleKeyTest(false);
    cancelPendingTimers();

    const keepLang = state.lang;
    const keepTheme = state.theme;
    const keepEdition = state.edition;
    const keepWhiteTone = state.whiteTone;
    state = makeDefaultState(keepLang, keepTheme, keepEdition, keepWhiteTone);
    selectedPos = -1;
    selectedMacroIdx = -1;
    saveState();

    let hadError = false;
    if (engine.isConnected) {
      setSyncBusy(true);
      try {
        await engine.factoryReset();
        await engine.protocol.delay(120);
        const defProf = activeProfileObj();
        await engine.setLightMode(defProf.light);
        lastHwLightSig = getLightSig(defProf);
        lastHwKeySig = getProfileKeySignature(defProf);
        state.pendingSync = { light: false, keys: false };
        saveState();
      } catch (err) {
        hadError = true;
        if (!engine.isConnected) markPendingSync(true, true);
        showToast(String(err.message || err), 'warn');
      } finally {
        setSyncBusy(false);
      }
    } else {
      markPendingSync(true, true);
    }

    applyLanguage();
    if (!hadError) showToast(t('toastFactoryDone'), 'ice');
  }

  // ==================== NAVIGATION ====================
  function switchTab(tab) {
    if (!['remap', 'lighting', 'macros', 'settings'].includes(tab)) return;
    if (isRecording && tab !== 'macros') stopRecording();
    else if (macroSyncTimer && tab !== 'macros') {
      clearTimeout(macroSyncTimer);
      macroSyncTimer = null;
      syncActiveProfileKeys();
    }
    if (tab !== 'macros') stopMacroPreview();
    if (isKeyTesting && tab !== 'remap') toggleKeyTest(false);
    hideAllHoverGliders();
    clearAllPressedVisuals();

    activeTab = tab;
    document.querySelectorAll('.sb-nav-btn').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    const showKb = tab === 'remap' || tab === 'lighting';
    $('kbStage').classList.toggle('hidden', !showKb);
    $('viewRemap').classList.toggle('hidden', tab !== 'remap');
    $('viewLighting').classList.toggle('hidden', tab !== 'lighting');
    $('viewMacros').classList.toggle('hidden', tab !== 'macros');
    $('viewSettings').classList.toggle('hidden', tab !== 'settings');

    updatePageHeader();
    updateHeaderHubState();
    renderKeyboardKeys();
    requestAnimationFrame(() => {
      if (showKb) resizeKeyboards();
      else syncAllGliders(false);
    });
  }

  function switchRemapCategory(cat) {
    activeCat = cat;
    document.querySelectorAll('.sub-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.cat === cat);
    });
    $('paneStandard').classList.toggle('hidden', cat !== 'standard');
    $('paneMedia').classList.toggle('hidden', cat !== 'media');
    $('paneShortcut').classList.toggle('hidden', cat !== 'shortcut');
    $('paneMacro').classList.toggle('hidden', cat !== 'macro');

    requestAnimationFrame(() => {
      if (cat === 'standard') resizeKeyboards(false);
      else syncAllGliders(false);
    });
  }

  // ==================== EVENT WIRING ====================
  function bindEvents() {
    attachMagneticHover(document.querySelector('.sb-nav'), '.sb-nav-btn', { skipSelector: '.active' });
    attachMagneticHover($('editionGroup'), 'button', { skipSelector: '.active' });
    const firstSubTab = document.querySelector('.sub-tab');
    if (firstSubTab && firstSubTab.parentElement) {
      attachMagneticHover(firstSubTab.parentElement, '.sub-tab', { skipSelector: '.active' });
    }
    attachMagneticHover($('scModGrid'), '.mod-btn', { skipSelector: '.active' });
    attachMagneticHover($('macroDelayModeGroup'), 'button', { skipSelector: '.active' });
    attachMagneticHover(document.querySelector('.social-grid'), '.social-btn', { keepOnClick: true });
    attachMagneticHover(document.querySelector('.sb-utils'), '.btn-util', { keepOnClick: true });

    document.querySelectorAll('.sb-nav-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.currentTarget.blur();
        switchTab(btn.dataset.tab);
      });
    });

    document.querySelectorAll('.sub-tab').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.currentTarget.blur();
        switchRemapCategory(btn.dataset.cat);
      });
    });

    $('connPill').addEventListener('click', () => {
      if (!engine.isConnected && !isRefreshingConn) tryConnect(true);
    });
    $('btnRefreshConn').addEventListener('click', (e) => {
      e.stopPropagation();
      e.currentTarget.blur();
      refreshAndRecoverConnection();
    });

    $('btnLang').addEventListener('click', (e) => {
      e.currentTarget.blur();
      state.lang = state.lang === 'id' ? 'en' : 'id';
      saveState();
      applyLanguage();
    });

    $('btnTheme').addEventListener('click', (e) => {
      e.currentTarget.blur();
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    $('editionGroup').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.currentTarget.blur();
        const nextEd = btn.dataset.edition === 'black' ? 'black' : 'white';
        if (state.edition === nextEd) return;
        state.edition = nextEd;
        saveState();
        applyEdition();
      });
    });

    const whiteEdBtn = $('editionGroup').querySelector('button[data-edition="white"]');
    if (whiteEdBtn) {
      whiteEdBtn.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.currentTarget.blur();
        cycleWhiteTone();
      });
    }

    $('btnKeyTest').addEventListener('click', (e) => {
      e.currentTarget.blur();
      toggleKeyTest();
    });
    $('btnResetKey').addEventListener('click', (e) => {
      e.currentTarget.blur();
      resetSelectedKey();
    });
    $('btnResetAll').addEventListener('click', (e) => {
      e.currentTarget.blur();
      resetAllKeys();
    });
    $('btnGoMacroEditor').addEventListener('click', (e) => {
      e.currentTarget.blur();
      switchTab('macros');
    });

    // ==================== SERVICES OVERLAY & PER-MENU SPOTLIGHT TOUR ====================
    const TOUR_BADGE_KEYS = {
      remap: 'tourBadgeRemap',
      lighting: 'tourBadgeLight',
      macros: 'tourBadgeMacro',
      settings: 'tourBadgeSet'
    };

    const TOUR_MAP = {
      remap: [
        { selector: '#editionGroup', titleKey: 'tRemap1Title', descKey: 'tRemap1Desc', tipKey: 'tRemap1Tip' },
        { selector: '#kbTray', titleKey: 'tRemap2Title', descKey: 'tRemap2Desc', tipKey: 'tRemap2Tip' },
        { selector: '#kbRemapStats', titleKey: 'tRemap3Title', descKey: 'tRemap3Desc', tipKey: 'tRemap3Tip' },
        { selector: '#kbInspectorFoot', titleKey: 'tRemap4Title', descKey: 'tRemap4Desc', tipKey: 'tRemap4Tip' },
        { selector: '.picker-card', subTab: 'standard', titleKey: 'tRemap5Title', descKey: 'tRemap5Desc', tipKey: 'tRemap5Tip' },
        { selector: '.picker-card', subTab: 'media', titleKey: 'tRemap6Title', descKey: 'tRemap6Desc', tipKey: 'tRemap6Tip' },
        { selector: '.picker-card', subTab: 'shortcut', titleKey: 'tRemap7Title', descKey: 'tRemap7Desc', tipKey: 'tRemap7Tip' },
        { selector: '.picker-card', subTab: 'macro', titleKey: 'tRemap8Title', descKey: 'tRemap8Desc', tipKey: 'tRemap8Tip' },
        { selector: '#profileGroup', titleKey: 'tRemap9Title', descKey: 'tRemap9Desc', tipKey: 'tRemap9Tip' },
        { selector: '.sidebar-foot', titleKey: 'tRemap10Title', descKey: 'tRemap10Desc', tipKey: 'tRemap10Tip' }
      ],
      lighting: [
        { selector: '#kbTray', titleKey: 'tLight1Title', descKey: 'tLight1Desc', tipKey: 'tLight1Tip' },
        { selector: '.light-modes-card', titleKey: 'tLight2Title', descKey: 'tLight2Desc', tipKey: 'tLight2Tip' },
        { selector: '#meterBrightness', titleKey: 'tLight3Title', descKey: 'tLight3Desc', tipKey: 'tLight3Tip' },
        { selector: '#blockSpeed', titleKey: 'tLight4Title', descKey: 'tLight4Desc', tipKey: 'tLight4Tip' },
        { selector: '#profileGroup', titleKey: 'tLight5Title', descKey: 'tLight5Desc', tipKey: 'tLight5Tip' }
      ],
      macros: [
        { selector: '.macro-list-card', titleKey: 'tMacro1Title', descKey: 'tMacro1Desc', tipKey: 'tMacro1Tip' },
        { selector: '#macroEditorBody .card-bar', fallbackSelector: '.macro-ed-card', titleKey: 'tMacro2Title', descKey: 'tMacro2Desc', tipKey: 'tMacro2Tip' },
        { selector: '.macro-step-grid', fallbackSelector: '.macro-ed-card', titleKey: 'tMacro3Title', descKey: 'tMacro3Desc', tipKey: 'tMacro3Tip' },
        { selector: '.macro-step-grid > .macro-step-box:last-child', fallbackSelector: '.macro-ed-card', titleKey: 'tMacro4Title', descKey: 'tMacro4Desc', tipKey: 'tMacro4Tip' },
        { selector: '.macro-table-section', fallbackSelector: '.macro-ed-card', titleKey: 'tMacro5Title', descKey: 'tMacro5Desc', tipKey: 'tMacro5Tip' },
        { selector: '.sb-nav-btn[data-tab="remap"]', titleKey: 'tMacro6Title', descKey: 'tMacro6Desc', tipKey: 'tMacro6Tip' },
        { selector: '#profileGroup', titleKey: 'tMacro7Title', descKey: 'tMacro7Desc', tipKey: 'tMacro7Tip' }
      ],
      settings: [
        { selector: '#viewSettings .grid-12 > .card:nth-child(1)', titleKey: 'tSet1Title', descKey: 'tSet1Desc', tipKey: 'tSet1Tip' },
        { selector: '#viewSettings .grid-12 > .card:nth-child(2)', titleKey: 'tSet2Title', descKey: 'tSet2Desc', tipKey: 'tSet2Tip' },
        { selector: '#viewSettings .grid-12 > .card:nth-child(4)', titleKey: 'tSet3Title', descKey: 'tSet3Desc', tipKey: 'tSet3Tip' },
        { selector: '#viewSettings .grid-12 > .card:nth-child(3)', titleKey: 'tSet4Title', descKey: 'tSet4Desc', tipKey: 'tSet4Tip' },
        { selector: '#toast', titleKey: 'tSet5Title', descKey: 'tSet5Desc', tipKey: 'tSet5Tip' }
      ]
    };

    function getActiveTourSteps() {
      return TOUR_MAP[tourTab] || TOUR_MAP.remap;
    }

    function openWelcomeModal() {
      const bd = $('welcomeBackdrop');
      if (!bd) return;
      syncWelcomeControls();
      bd.classList.remove('hidden');
      setTimeout(() => {
        const startBtn = $('btnWelcomeStart');
        if (startBtn) startBtn.focus();
      }, 20);
    }

    function closeWelcomeModal(launchTour) {
      const bd = $('welcomeBackdrop');
      if (bd) bd.classList.add('hidden');
      try { localStorage.setItem(WELCOME_SEEN_KEY, '1'); } catch (_) {}
      if (launchTour && !tourState.remap) {
        setTimeout(() => startTourForTab('remap'), 200);
      }
    }

    function openServicesModal() {
      const bd = $('servicesBackdrop');
      if (bd) {
        bd.classList.remove('hidden');
        setTimeout(() => {
          const doneBtn = $('btnServicesDone');
          if (doneBtn) doneBtn.focus();
        }, 20);
      }
    }

    function closeServicesModal() {
      const bd = $('servicesBackdrop');
      if (bd) bd.classList.add('hidden');
    }

    function resolveTourTarget(step) {
      if (!step) return null;
      const primary = document.querySelector(step.selector);
      if (primary) {
        const r = primary.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) return primary;
      }
      if (step.fallbackSelector) {
        const fb = document.querySelector(step.fallbackSelector);
        if (fb) return fb;
      }
      return primary;
    }

    function positionTourStep() {
      if (!tourActive) return;
      const steps = getActiveTourSteps();
      const step = steps[tourStepIdx];
      const spot = $('tourSpot');
      const card = $('tourCard');
      if (!step || !spot || !card) return;
      const target = resolveTourTarget(step);
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!target) {
        spot.style.left = '16px';
        spot.style.top = '44px';
        spot.style.width = '0px';
        spot.style.height = '0px';
        return;
      }
      const r = target.getBoundingClientRect();
      const pad = 6;
      const sx = Math.max(8, r.left - pad);
      const sy = Math.max(34, r.top - pad);
      const sw = Math.min(vw - sx - 8, r.width + pad * 2);
      const sh = Math.min(vh - sy - 8, r.height + pad * 2);
      spot.style.left = `${Math.round(sx)}px`;
      spot.style.top = `${Math.round(sy)}px`;
      spot.style.width = `${Math.max(24, Math.round(sw))}px`;
      spot.style.height = `${Math.max(24, Math.round(sh))}px`;

      const cr = card.getBoundingClientRect();
      const cw = cr.width || 448;
      const ch = cr.height || 260;
      const gap = 14;
      let cx;
      let cy;
      if (sy + sh + gap + ch <= vh - 16) {
        cx = sx + (sw - cw) / 2;
        cy = sy + sh + gap;
      } else if (sy - gap - ch >= 44) {
        cx = sx + (sw - cw) / 2;
        cy = sy - gap - ch;
      } else if (sx + sw + gap + cw <= vw - 16) {
        cx = sx + sw + gap;
        cy = sy + (sh - ch) / 2;
      } else if (sx - gap - cw >= 16) {
        cx = sx - gap - cw;
        cy = sy + (sh - ch) / 2;
      } else {
        cx = vw - cw - 20;
        cy = vh - ch - 20;
      }
      cx = Math.max(16, Math.min(vw - cw - 16, cx));
      cy = Math.max(44, Math.min(vh - ch - 16, cy));
      card.style.left = `${Math.round(cx)}px`;
      card.style.top = `${Math.round(cy)}px`;
    }

    function renderTourStep() {
      const steps = getActiveTourSteps();
      const step = steps[tourStepIdx];
      if (!step) return;
      closeServicesModal();
      if (tourTab === 'remap' && step.subTab && activeCat !== step.subTab) {
        switchRemapCategory(step.subTab);
      }
      const badgeLabel = t(TOUR_BADGE_KEYS[tourTab] || 'tourBadgeRemap');
      $('tourStepBadge').textContent = `${badgeLabel}  ·  ${tourStepIdx + 1} / ${steps.length}`;
      $('tourTitle').textContent = t(step.titleKey);
      $('tourDesc').textContent = t(step.descKey);
      $('tourTip').textContent = t(step.tipKey);
      $('btnTourPrev').disabled = tourStepIdx === 0;
      $('btnTourNext').textContent = tourStepIdx === steps.length - 1 ? t('tourFinish') : t('tourNext');
      const dotsEl = $('tourDots');
      dotsEl.innerHTML = steps.map((_, i) => `<span class="tour-dot${i === tourStepIdx ? ' active' : ''}"></span>`).join('');
      requestAnimationFrame(() => requestAnimationFrame(positionTourStep));
    }

    function startTourForTab(tab) {
      const targetTab = TOUR_MAP[tab] ? tab : 'remap';
      if (isRecording) stopRecording();
      stopMacroPreview();
      if (isKeyTesting) toggleKeyTest(false);
      selectedPos = -1;
      closeServicesModal();
      if (activeTab !== targetTab) switchTab(targetTab);
      tourPrevCat = activeCat;
      tourTab = targetTab;
      tourStepIdx = 0;
      tourState[tourTab] = true;
      saveTourState();
      updateHeaderHubState();
      tourActive = true;
      $('tourOverlay').classList.remove('hidden');
      renderTourStep();
    }

    function endTour(markDone) {
      tourActive = false;
      $('tourOverlay').classList.add('hidden');
      if (tourTab === 'remap' && activeTab === 'remap' && activeCat !== tourPrevCat) {
        switchRemapCategory(tourPrevCat);
      }
      if (markDone && TOUR_MAP[tourTab]) {
        tourState[tourTab] = true;
        saveTourState();
        updateHeaderHubState();
      }
    }

    // Unified Morphing Hub click: dismiss active notification OR open current tab guide
    $('toast').addEventListener('click', (e) => {
      e.currentTarget.blur();
      if ($('toast').classList.contains('is-notif')) {
        dismissToast();
      } else {
        startTourForTab(activeTab);
      }
    });

    // Bind Welcome, Services modal & Tour buttons
    $('btnWelcomeLang').addEventListener('click', (e) => {
      e.currentTarget.blur();
      state.lang = state.lang === 'id' ? 'en' : 'id';
      saveState();
      applyLanguage();
    });
    $('btnWelcomeTheme').addEventListener('click', (e) => {
      e.currentTarget.blur();
      const nextDark = state.theme !== 'dark';
      state.theme = nextDark ? 'dark' : 'light';
      state.edition = nextDark ? 'black' : 'white';
      saveState();
      applyTheme();
      applyEdition();
      requestAnimationFrame(() => syncAllGliders('always'));
    });
    $('btnWelcomeStart').addEventListener('click', (e) => {
      e.currentTarget.blur();
      closeWelcomeModal(true);
    });
    $('welcomeBackdrop').addEventListener('click', (e) => {
      if (e.target === $('welcomeBackdrop')) closeWelcomeModal(false);
    });
    $('btnCreatorServices').addEventListener('click', (e) => { e.currentTarget.blur(); openServicesModal(); });
    $('btnServicesClose').addEventListener('click', closeServicesModal);
    $('btnServicesDone').addEventListener('click', closeServicesModal);
    $('servicesBackdrop').addEventListener('click', (e) => {
      if (e.target === $('servicesBackdrop')) closeServicesModal();
    });
    $('btnTourSkip').addEventListener('click', () => endTour(true));
    $('btnTourPrev').addEventListener('click', () => {
      if (tourStepIdx > 0) {
        tourStepIdx--;
        renderTourStep();
      }
    });
    $('btnTourNext').addEventListener('click', () => {
      const steps = getActiveTourSteps();
      if (tourStepIdx < steps.length - 1) {
        tourStepIdx++;
        renderTourStep();
      } else {
        endTour(true);
      }
    });

    // Expose tour hooks for applyLanguage / init / keydown / resize
    window._ak820TourHooks = { renderTourStep, positionTourStep, startTourForTab, endTour, openWelcomeModal, closeWelcomeModal, closeServicesModal };

    // Official hellomasn creator social links (opened safely via Rust command)
    document.querySelectorAll('[data-contact]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.dataset.contact === 'wa') {
          showToast(t('toastWaUnavailable'), 'ice');
          return;
        }
        try {
          if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
            await window.__TAURI__.core.invoke('open_hellomasn_contact', { channel: btn.dataset.contact });
            showToast(t('toastOpeningLink'), 'ice');
          }
        } catch (err) {
          showToast(String(err.message || err), 'warn');
        }
      });
    });

    // Custom Shortcut Builder
    $('scModGrid').querySelectorAll('.mod-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        scState.mods[btn.dataset.mod] = !scState.mods[btn.dataset.mod];
        renderCustomShortcutPreview();
      });
    });

    const scInput = $('scKeyInput');
    scInput.addEventListener('focus', () => { scInput.placeholder = t('shortcutCaptureActive'); });
    scInput.addEventListener('blur', () => { scInput.placeholder = t('shortcutCapturePlaceholder'); });
    scInput.addEventListener('keydown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const hid = DATA.EVENT_CODE_TO_HID[e.code];
      if (!hid) return;
      if (MOD_CODES.has(hid)) {
        showToast(t('shortcutNoModOnly'), 'warn');
        return;
      }
      scState.keyCode = hid;
      scState.keyLabel = DATA.HID_TO_LABEL[hid] || e.key.toUpperCase();
      renderCustomShortcutPreview();
    });
    scInput.addEventListener('keyup', (e) => {
      if (e.code !== 'PrintScreen') return;
      e.preventDefault();
      e.stopPropagation();
      const hid = DATA.EVENT_CODE_TO_HID.PrintScreen;
      scState.keyCode = hid;
      scState.keyLabel = DATA.HID_TO_LABEL[hid] || 'PrtSc';
      renderCustomShortcutPreview();
    });

    $('btnScClear').addEventListener('click', () => {
      scState.mods = { ctrl: false, shift: false, alt: false, win: false };
      scState.keyCode = 0;
      scState.keyLabel = '';
      renderCustomShortcutPreview();
    });

    $('btnScApply').addEventListener('click', () => {
      if (!scState.keyCode) {
        showToast(t('shortcutNeedKey'), 'warn');
        return;
      }
      let mask = 0;
      const parts = [];
      if (scState.mods.ctrl) { mask |= 1; parts.push('Ctrl'); }
      if (scState.mods.shift) { mask |= 2; parts.push('Shift'); }
      if (scState.mods.alt) { mask |= 4; parts.push('Alt'); }
      if (scState.mods.win) { mask |= 8; parts.push('Win'); }
      if (mask === 0) {
        assignSelectedKey({ name: scState.keyLabel, type: 0, code1: 0, code2: scState.keyCode });
        return;
      }
      parts.push(scState.keyLabel);
      assignSelectedKey({ name: parts.join('+'), type: 1, code1: mask, code2: scState.keyCode });
    });

    // Macro controls
    $('btnMacroAdd').addEventListener('click', (e) => { e.currentTarget.blur(); addNewMacro(); });
    $('btnMacroEmptyAdd').addEventListener('click', (e) => { e.currentTarget.blur(); addNewMacro(); });
    $('btnMacroPreview').addEventListener('click', (e) => {
      e.currentTarget.blur();
      if (isPreviewingMacro) stopMacroPreview();
      else startMacroPreview();
    });
    $('btnMacroImport').addEventListener('click', (e) => { e.currentTarget.blur(); $('macroFileInput').click(); });
    $('macroFileInput').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importMacroFile(f);
      e.target.value = '';
    });

    $('btnMacroRecord').addEventListener('click', (e) => {
      e.currentTarget.blur();
      if (isRecording) stopRecording();
      else startRecording();
    });

    $('btnMacroClear').addEventListener('click', async (e) => {
      e.currentTarget.blur();
      if (selectedMacroIdx < 0) return;
      if (isRecording) await stopRecording();
      const m = state.macros[selectedMacroIdx];
      if (!m || !m.list || m.list.length === 0) return;
      const ok = await openModal({
        title: t('macroClearTitle'),
        desc: `${m.name} — ${t('macroClearDesc')}`,
        confirmText: t('macroClearActions'),
        danger: true
      });
      if (!ok || !state.macros[selectedMacroIdx]) return;
      state.macros[selectedMacroIdx].list = [];
      await onMacroMutated(selectedMacroIdx);
    });

    const syncFixedDelayState = () => {
      const isFixed = recDelayMode === 'fixed';
      $('macroFixedDelayWrap').classList.toggle('is-dimmed', !isFixed);
      $('macroFixedDelay').disabled = !isFixed;
      $('btnFixedDec').disabled = !isFixed;
      $('btnFixedInc').disabled = !isFixed;
    };
    syncFixedDelayState();

    $('macroDelayModeGroup').querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        recDelayMode = btn.dataset.dmode;
        $('macroDelayModeGroup').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
        syncFixedDelayState();
        requestAnimationFrame(() => syncGliderToActive($('macroDelayModeGroup'), '.tab-glider', 'button.active'));
      });
    });

    const stepDelayInput = (inputEl, delta) => {
      const cur = clampInt(inputEl.value, 10, 31000, 50);
      inputEl.value = String(clampInt(cur + delta, 10, 31000, 50));
    };
    $('btnFixedDec').addEventListener('click', () => stepDelayInput($('macroFixedDelay'), -10));
    $('btnFixedInc').addEventListener('click', () => stepDelayInput($('macroFixedDelay'), 10));
    $('btnManualDelayDec').addEventListener('click', () => stepDelayInput($('macroManualDelay'), -10));
    $('btnManualDelayInc').addEventListener('click', () => stepDelayInput($('macroManualDelay'), 10));

    $('macroFixedDelay').addEventListener('change', (e) => {
      e.target.value = String(clampInt(e.target.value, 10, 31000, 50));
    });
    $('macroManualDelay').addEventListener('change', (e) => {
      e.target.value = String(clampInt(e.target.value, 10, 31000, 50));
    });

    const updateRepeat = (nextVal) => {
      if (selectedMacroIdx < 0) return;
      const c = clampInt(nextVal, 1, 255, 1);
      state.macros[selectedMacroIdx].count = c;
      $('macroRepeatInput').value = String(c);
      onMacroMutated(selectedMacroIdx);
    };
    $('btnRepDec').addEventListener('click', () => {
      if (selectedMacroIdx >= 0) updateRepeat(state.macros[selectedMacroIdx].count - 1);
    });
    $('btnRepInc').addEventListener('click', () => {
      if (selectedMacroIdx >= 0) updateRepeat(state.macros[selectedMacroIdx].count + 1);
    });
    $('macroRepeatInput').addEventListener('change', (e) => updateRepeat(e.target.value));

    const manualKeyInput = $('macroManualKey');
    manualKeyInput.addEventListener('focus', () => { manualKeyInput.placeholder = t('shortcutCaptureActive'); });
    manualKeyInput.addEventListener('blur', () => { manualKeyInput.placeholder = t('macroAddKeyPlaceholder'); });
    manualKeyInput.addEventListener('keydown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const hid = DATA.EVENT_CODE_TO_HID[e.code];
      if (!hid) return;
      manualCapturedCode = hid;
      manualKeyInput.value = DATA.HID_TO_LABEL[hid] || e.code;
    });
    manualKeyInput.addEventListener('keyup', (e) => {
      if (e.code !== 'PrintScreen') return;
      e.preventDefault();
      e.stopPropagation();
      const hid = DATA.EVENT_CODE_TO_HID.PrintScreen;
      manualCapturedCode = hid;
      manualKeyInput.value = DATA.HID_TO_LABEL[hid] || 'PrtSc';
    });

    $('btnMacroManualAdd').addEventListener('click', () => {
      if (selectedMacroIdx < 0) return;
      if (!manualCapturedCode) {
        showToast(t('shortcutNeedKey'), 'warn');
        manualKeyInput.focus();
        return;
      }
      const m = state.macros[selectedMacroIdx];
      if (m.list.length + 2 > DATA.MAX_MACRO_ACTIONS) {
        showToast(t('toastLimitActions'), 'warn');
        return;
      }
      const delay = clampInt($('macroManualDelay').value, 10, 31000, 50);
      $('macroManualDelay').value = String(delay);
      m.list.push(
        { type: 2, action: 1, code: manualCapturedCode, delay },
        { type: 2, action: 2, code: manualCapturedCode, delay }
      );
      onMacroMutated(selectedMacroIdx);
    });

    $('btnAddProfile').addEventListener('click', (e) => { e.currentTarget.blur(); addProfile(); });
    $('btnMacroTextGen').addEventListener('click', (e) => { e.currentTarget.blur(); generateTextMacro(); });
    $('btnExportBackup').addEventListener('click', (e) => { e.currentTarget.blur(); exportFullBackup(); });
    $('btnImportBackup').addEventListener('click', (e) => { e.currentTarget.blur(); $('backupFileInput').click(); });
    $('backupFileInput').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importFullBackup(f);
      e.target.value = '';
    });

    // Click anywhere outside keycap / picker / actions to smoothly deselect selected key in Remap
    document.addEventListener('click', (e) => {
      if (activeTab !== 'remap' || selectedPos < 0) return;
      if (!$('modalBackdrop').classList.contains('hidden')) return;
      if (!$('welcomeBackdrop').classList.contains('hidden')) return;
      if (!$('servicesBackdrop').classList.contains('hidden') || !$('tourOverlay').classList.contains('hidden')) return;
      if (e.target.closest('.k-hit, .picker-card, #btnResetKey, #btnResetAll, #btnKeyTest, #editionGroup, #btnTheme, #btnLang, #modalBackdrop, #welcomeBackdrop, #servicesBackdrop, #tourOverlay, .titlebar-controls')) return;
      deselectKeyboardKey();
    });

    // Settings
    $('btnRefreshFw').addEventListener('click', async () => {
      if (!engine.isConnected) { await tryConnect(true); return; }
      await engine.readFirmwareVersion();
      updateConnectionUI();
    });
    $('btnFactoryReset').addEventListener('click', doFactoryReset);

    // Modal
    $('modalCancel').addEventListener('click', () => closeModal(false));
    $('modalConfirm').addEventListener('click', () => {
      const inputEl = $('modalInput');
      closeModal(!inputEl.classList.contains('hidden') ? inputEl.value : true);
    });
    $('modalInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') closeModal($('modalInput').value);
      else if (e.key === 'Escape') closeModal(false);
    });
    $('modalBackdrop').addEventListener('click', (e) => {
      if (e.target === $('modalBackdrop')) closeModal(false);
    });

    // Global key events (Key Test + Macro Record + Lighting Reactive Preview + Alt/F10 SysMenu Guard)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Alt' || e.key === 'F10') {
        e.preventDefault();
      }
      syncCapsIndicator(e);
      if (!$('modalBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeModal(false);
        }
        return;
      }
      if (!$('welcomeBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (window._ak820TourHooks) window._ak820TourHooks.closeWelcomeModal(false);
        } else if (e.key === 'Enter' && (!document.activeElement || document.activeElement === document.body || document.activeElement === $('btnWelcomeStart'))) {
          e.preventDefault();
          if (window._ak820TourHooks) window._ak820TourHooks.closeWelcomeModal(true);
        }
        return;
      }
      if (!$('servicesBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (window._ak820TourHooks) window._ak820TourHooks.closeServicesModal();
        }
        return;
      }
      if (tourActive) {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (window._ak820TourHooks) window._ak820TourHooks.endTour(true);
        } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
          e.preventDefault();
          $('btnTourNext').click();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          $('btnTourPrev').click();
        }
        return;
      }
      if (e.key === 'Escape' && !isRecording && activeTab === 'remap' && selectedPos >= 0) {
        deselectKeyboardKey();
        return;
      }
      if (isRecording) { handleMacroRecordKey(e, true); return; }
      if (e.code === 'AudioVolumeUp' || e.key === 'AudioVolumeUp') { handleKnobFeedback('cw'); return; }
      if (e.code === 'AudioVolumeDown' || e.key === 'AudioVolumeDown') { handleKnobFeedback('ccw'); return; }
      if (e.code === 'AudioVolumeMute' || e.key === 'AudioVolumeMute') { handleKnobFeedback('press'); return; }
      const hid = DATA.EVENT_CODE_TO_HID[e.code];
      const isTextInput = Boolean(
        e.target && (
          e.target.tagName === 'TEXTAREA' ||
          e.target.isContentEditable ||
          (e.target.tagName === 'INPUT' && !['range', 'button', 'checkbox', 'radio', 'submit', 'reset'].includes(e.target.type))
        )
      );
      if (isKeyTesting && hid) {
        e.preventDefault();
        setPressedVisual(hid, true);
        $('keyTestLast').textContent = `${DATA.HID_TO_LABEL[hid] || e.code} (0x${hid.toString(16).toUpperCase().padStart(2, '0')})`;
      } else if ((activeTab === 'lighting' || activeTab === 'remap') && hid && !isTextInput) {
        if (activeTab === 'lighting') {
          const ae = document.activeElement;
          if (ae && (ae.tagName === 'BUTTON' || (ae.tagName === 'INPUT' && ae.type === 'range'))) {
            ae.blur();
          }
          if (
            e.code === 'Space' || e.code === 'Enter' || e.code === 'Tab' ||
            e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowDown' ||
            e.code === 'PageUp' || e.code === 'PageDown' || e.code === 'Home' || e.code === 'End'
          ) {
            e.preventDefault();
          }
        }
        setPressedVisual(hid, true);
      }
    });

    window.addEventListener('keyup', (e) => {
      syncCapsIndicator(e);
      if (
        !$('modalBackdrop').classList.contains('hidden') ||
        !$('welcomeBackdrop').classList.contains('hidden') ||
        !$('servicesBackdrop').classList.contains('hidden') ||
        tourActive
      ) {
        return;
      }
      if (isRecording) { handleMacroRecordKey(e, false); return; }
      if (e.code === 'AudioVolumeMute' || e.key === 'AudioVolumeMute') { handleKnobFeedback('release'); return; }
      const hid = DATA.EVENT_CODE_TO_HID[e.code];
      const isTextInput = Boolean(
        e.target && (
          e.target.tagName === 'TEXTAREA' ||
          e.target.isContentEditable ||
          (e.target.tagName === 'INPUT' && !['range', 'button', 'checkbox', 'radio', 'submit', 'reset'].includes(e.target.type))
        )
      );
      if (isKeyTesting && hid && e.code === 'PrintScreen') {
        $('keyTestLast').textContent = `${DATA.HID_TO_LABEL[hid] || e.code} (0x${hid.toString(16).toUpperCase().padStart(2, '0')})`;
      }
      if (e.code === 'PrintScreen' && hid && !isTextInput && (isKeyTesting || activeTab === 'lighting' || activeTab === 'remap')) {
        setPressedVisual(hid, true);
        setTimeout(() => setPressedVisual(hid, false), 180);
      } else if ((isKeyTesting || activeTab === 'lighting' || activeTab === 'remap') && hid) {
        setPressedVisual(hid, false);
      }
    });

    window.addEventListener('pointerdown', syncCapsIndicator);
    window.addEventListener('pointermove', syncCapsIndicator, { once: true });

    window.addEventListener('blur', () => {
      clearAllPressedVisuals();
      if (isKnobPressed) handleKnobFeedback('release');
      if (isRecording) stopRecording();
    });

    document.addEventListener('visibilitychange', syncLedLoop);

    window.addEventListener('resize', () => {
      scheduleResizeKeyboards();
      if (tourActive && window._ak820TourHooks) {
        requestAnimationFrame(window._ak820TourHooks.positionTourStep);
      }
    });
  }

  // ==================== BOOTSTRAP ====================
  function init() {
    applyTheme();
    initCustomTitlebar();
    buildKeyboardDOM();
    buildStandardPickerDOM();
    renderCustomShortcutPreview();
    bindEvents();
    applyLanguage();
    applyEdition();
    requestAnimationFrame(() => resizeKeyboards());

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => scheduleResizeKeyboards());
      ro.observe($('kbTray'));
      ro.observe($('stdPickerWrap'));
      const sbNavEl = document.querySelector('.sb-nav');
      if (sbNavEl) ro.observe(sbNavEl);
    }

    window.addEventListener('focus', syncWindowsAudioState);
    syncWindowsAudioState();

    engine.onStatusChange = () => updateConnectionUI();
    tryConnect(false);
    engine.startHotplugWatcher(async (connectedNow) => {
      updateConnectionUI();
      if (connectedNow) {
        await flushPendingSyncOnConnect({ silent: true });
      }
      showToast(connectedNow ? t('connected') : t('disconnected'), connectedNow ? 'ice' : 'warn');
    });

    if (window.__TAURI__ && window.__TAURI__.event && typeof window.__TAURI__.event.listen === 'function') {
      window.__TAURI__.event.listen('hid-knob-event', (ev) => {
        if (ev && ev.payload && ev.payload.action) {
          handleKnobFeedback(ev.payload.action);
        }
      });
      window.__TAURI__.event.listen('windows-audio-changed', (ev) => {
        if (ev && ev.payload && typeof ev.payload.volume === 'number') {
          applySystemAudioState(ev.payload.volume, Boolean(ev.payload.muted), true);
        }
      });
    }
    if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
      window.__TAURI__.core.invoke('app_ui_ready').catch(() => {});
    }
    updateHeaderHubState();
    try {
      const welcomeSeen = localStorage.getItem(WELCOME_SEEN_KEY) === '1';
      if (!welcomeSeen) {
        setTimeout(() => {
          if (window._ak820TourHooks) window._ak820TourHooks.openWelcomeModal();
        }, 260);
      } else if (!tourState.remap) {
        setTimeout(() => {
          if (window._ak820TourHooks) window._ak820TourHooks.startTourForTab('remap');
        }, 650);
      }
    } catch (_) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
