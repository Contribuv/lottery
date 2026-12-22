/* 抽奖活动 - 全站外观（浅色 / 深色 / 跟随系统，支持自定义强调色与飞牛 fnOS 主题同步）
 * 需在 <head> 中同步引入，先写入 html[data-mode] 与强调色样式，避免首屏闪烁。
 * 对外暴露 window.NiuTheme；按钮统一使用 [data-theme-trigger] 触发外观设置。
 */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var MODE_KEY = 'hd_theme_mode';
  var ACCENT_KEY = 'hd_accent';
  var FNOS_CACHE_KEY = 'hd_fn_theme';
  var MODES = ['auto', 'light', 'dark'];
  var DEFAULT_ACCENT = '#2563eb'; // 默认强调色：靛蓝
  var ACCENT_PRESETS = [
    { value: '#2563eb', name: '靛蓝' },
    { value: '#0f766e', name: '青碧' },
    { value: '#7c3aed', name: '紫藤' },
    { value: '#b45309', name: '琥珀' },
    { value: '#be185d', name: '莓红' },
    { value: '', name: '跟随活动' },
  ];

  var STATIC_BASE = '/static';
  try {
    if (doc.currentScript && doc.currentScript.src) {
      STATIC_BASE = new URL('../', doc.currentScript.src).href.replace(/\/$/, '');
    }
  } catch (_) {}
  var TRIM_APP_URL = STATIC_BASE + '/vendor/trim-app.js';

  function safeGet(storage, key) {
    try { return storage.getItem(key); } catch (_) { return null; }
  }
  function safeSet(storage, key, val) {
    try {
      if (val === null || val === undefined) storage.removeItem(key);
      else storage.setItem(key, val);
    } catch (_) {}
  }
  function normalizeMode(v) {
    v = String(v || '').toLowerCase();
    return MODES.indexOf(v) >= 0 ? v : 'auto';
  }
  function normalizeHex(v) {
    var s = String(v === undefined || v === null ? '' : v).trim();
    var m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s);
    if (!m) return '';
    var h = m[1].toLowerCase();
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return '#' + h;
  }

  // ---------- 颜色计算（无依赖，生成强调色派生令牌） ----------
  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }
  function hexToRgb(hex) {
    var h = (normalizeHex(hex) || '#b42318').slice(1);
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(function (v) {
      var s = Math.round(clamp(v, 0, 255)).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var h = 0, s = 0, l = (max + min) / 2;
    var d = max - min;
    if (d) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return { h: h, s: s, l: l };
  }
  function hslToRgb(h, s, l) {
    if (s === 0) { var v = Math.round(l * 255); return [v, v, v]; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function hue(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [Math.round(hue(h + 1 / 3) * 255), Math.round(hue(h) * 255), Math.round(hue(h - 1 / 3) * 255)];
  }
  function hslToHex(h, s, l) {
    var c = hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
    return rgbToHex(c[0], c[1], c[2]);
  }
  function hexToHsl(hex) {
    var c = hexToRgb(hex);
    return rgbToHsl(c[0], c[1], c[2]);
  }
  function mixHex(a, b, ratioA) {
    var A = hexToRgb(a), B = hexToRgb(b);
    return rgbToHex(A[0] * ratioA + B[0] * (1 - ratioA), A[1] * ratioA + B[1] * (1 - ratioA), A[2] * ratioA + B[2] * (1 - ratioA));
  }
  function rgba(hex, alpha) {
    var c = hexToRgb(hex);
    return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + alpha + ')';
  }
  function relLum(hex) {
    var c = hexToRgb(hex).map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    var x = relLum(a), y = relLum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function inkFor(hex) {
    return contrast(hex, '#ffffff') >= contrast(hex, '#16110f') ? '#ffffff' : '#16110f';
  }

  function buildAccentCss(hex, mode) {
    var dark = mode === 'dark';
    var hsl = hexToHsl(hex);
    var hue = hsl.h;
    var sat = hsl.s;
    var satText = sat < 0.08 ? sat : clamp(sat, 0.36, 0.95);
    var brandL = clamp(hsl.l, dark ? 0.34 : 0.28, dark ? 0.58 : 0.56);
    var brand = hslToHex(hue, sat, brandL);
    var hover = hslToHex(hue, sat, clamp(brandL + (dark ? 0.06 : -0.07), 0.12, 0.68));
    var active = hslToHex(hue, sat, clamp(brandL + (dark ? -0.05 : -0.12), 0.10, 0.60));
    var deep = dark
      ? hslToHex(hue, satText, clamp(Math.max(brandL, 0.72) + 0.06, 0.74, 0.88))
      : hslToHex(hue, satText, clamp(Math.min(brandL, 0.42) - 0.10, 0.20, 0.38));
    var strong = dark
      ? hslToHex(hue, satText, clamp(Math.min(brandL, 0.40) - 0.06, 0.22, 0.38))
      : deep;
    var softBase = dark ? '#171c25' : '#ffffff';
    var soft = mixHex(brand, softBase, dark ? 0.16 : 0.10);
    var soft2 = mixHex(brand, softBase, dark ? 0.24 : 0.17);
    var soft3 = mixHex(brand, softBase, dark ? 0.32 : 0.26);
    var line = mixHex(brand, softBase, dark ? 0.32 : 0.30);
    var lineStrong = mixHex(brand, softBase, dark ? 0.52 : 0.50);
    var focus = dark
      ? hslToHex(hue, satText, clamp(Math.max(brandL, 0.68), 0.66, 0.84))
      : hslToHex(hue, satText, clamp(Math.min(brandL, 0.40), 0.24, 0.38));
    var halo = rgba(brand, dark ? 0.32 : 0.18);
    var selection = dark ? mixHex(brand, softBase, 0.42) : mixHex(brand, '#ffffff', 0.22);
    var ink = inkFor(brand);
    return [
      'html[data-accent] {',
      '  --brand: ' + brand + ';',
      '  --brand-hover: ' + hover + ';',
      '  --brand-active: ' + active + ';',
      '  --brand-deep: ' + deep + ';',
      '  --brand-soft: ' + soft + ';',
      '  --brand-soft-2: ' + soft2 + ';',
      '  --brand-soft-3: ' + soft3 + ';',
      '  --brand-line: ' + line + ';',
      '  --brand-line-strong: ' + lineStrong + ';',
      '  --brand-ink: ' + ink + ';',
      '  --focus-ring: ' + focus + ';',
      '  --focus-halo: ' + halo + ';',
      '  --selection-bg: ' + selection + ';',
      '}',
      'html[data-accent] body[data-theme] {',
      '  --theme: ' + brand + ';',
      '  --theme-strong: ' + strong + ';',
      '  --theme-deep: ' + deep + ';',
      '  --theme-soft: ' + soft + ';',
      '  --theme-glow: ' + halo + ';',
      '  --theme-ink: ' + ink + ';',
      '}',
    ].join('\n');
  }

  // ---------- 状态 ----------
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var modePref = normalizeMode(safeGet(localStorage, MODE_KEY));
  var accent = normalizeHex(safeGet(localStorage, ACCENT_KEY)) || DEFAULT_ACCENT;
  var cachedFn = String(safeGet(sessionStorage, FNOS_CACHE_KEY) || '').toLowerCase();
  var fnosTheme = cachedFn === 'dark' || cachedFn === 'light' ? cachedFn : '';
  var urlTheme = '';
  try {
    var qTheme = (new URLSearchParams(location.search).get('theme') || '').toLowerCase();
    if (qTheme === 'dark' || qTheme === 'light') urlTheme = qTheme;
  } catch (_) {}

  var resolved = 'light';
  var accentStyleEl = null;

  function resolveMode() {
    if (urlTheme) return urlTheme;
    if (modePref === 'light' || modePref === 'dark') return modePref;
    if (fnosTheme) return fnosTheme;
    return mq && mq.matches ? 'dark' : 'light';
  }
  function sourceNow() {
    if (urlTheme) return 'url';
    if (modePref === 'light' || modePref === 'dark') return 'manual';
    if (fnosTheme) return 'fnos';
    return 'system';
  }

  function applyAccentStyle() {
    if (!accentStyleEl) {
      accentStyleEl = doc.createElement('style');
      accentStyleEl.id = 'hd-accent-style';
      (doc.head || root).appendChild(accentStyleEl);
    }
    if (accent) {
      root.setAttribute('data-accent', accent);
      accentStyleEl.textContent = buildAccentCss(accent, resolved);
    } else {
      root.removeAttribute('data-accent');
      accentStyleEl.textContent = '';
    }
  }

  function syncMeta() {
    var meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0f1218' : '#f4f5f7');
  }

  function emitChange(reason) {
    try {
      window.dispatchEvent(new CustomEvent('niu-theme-change', {
        detail: { mode: modePref, resolved: resolved, accent: accent, source: sourceNow(), reason: reason || '' },
      }));
    } catch (_) {}
  }

  function refresh(reason) {
    resolved = resolveMode();
    root.setAttribute('data-mode', resolved);
    root.style.colorScheme = resolved;
    applyAccentStyle();
    syncMeta();
    emitChange(reason || 'refresh');
  }

  function dropUrlThemeParam() {
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('theme')) {
        u.searchParams.delete('theme');
        history.replaceState(history.state, '', u.pathname + (u.search || '') + u.hash);
      }
    } catch (_) {}
  }

  function setMode(next) {
    modePref = normalizeMode(next);
    safeSet(localStorage, MODE_KEY, modePref);
    if (urlTheme) {
      urlTheme = '';
      dropUrlThemeParam();
    }
    refresh('mode');
    return modePref;
  }

  function resetAccent() {
    accent = DEFAULT_ACCENT;
    safeSet(localStorage, ACCENT_KEY, DEFAULT_ACCENT);
    applyAccentStyle();
    emitChange('accent');
  }

  function clearAccent() {
    accent = '';
    safeSet(localStorage, ACCENT_KEY, null);
    applyAccentStyle();
    emitChange('accent');
  }

  function setAccent(value) {
    if (value === '' || value === null || value === undefined) {
      clearAccent();
      return '';
    }
    var hex = normalizeHex(value);
    if (!hex) return '';
    accent = hex;
    safeSet(localStorage, ACCENT_KEY, hex);
    applyAccentStyle();
    emitChange('accent');
    return hex;
  }

  // ---------- 系统外观监听 ----------
  function onSystemChange() {
    if (modePref === 'auto' && !urlTheme && !fnosTheme) refresh('system');
  }
  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', onSystemChange);
    else if (mq.addListener) mq.addListener(onSystemChange);
  }

  // ---------- 飞牛 fnOS 主题同步 ----------
  function setFnTheme(theme) {
    if (theme !== 'dark' && theme !== 'light') return;
    var changed = fnosTheme !== theme;
    fnosTheme = theme;
    safeSet(sessionStorage, FNOS_CACHE_KEY, theme);
    if (changed || root.getAttribute('data-mode') !== resolveMode()) refresh('fnos');
  }
  function clearFnCache() {
    var had = !!fnosTheme;
    fnosTheme = '';
    safeSet(sessionStorage, FNOS_CACHE_KEY, null);
    if (modePref === 'auto' && !urlTheme && (had || root.getAttribute('data-mode') !== resolveMode())) refresh('system');
  }
  function initFnOS() {
    var loaded = false;
    var timer = setTimeout(function () {
      if (!loaded && !fnosTheme && modePref === 'auto' && !urlTheme) refresh('system');
    }, 1500);
    import(TRIM_APP_URL).then(function (mod) {
      loaded = true;
      clearTimeout(timer);
      var TrimApp = mod && (mod.TrimApp || mod.default);
      if (typeof TrimApp !== 'function') { clearFnCache(); return; }
      var sdk;
      try { sdk = new TrimApp(); } catch (_) { clearFnCache(); return; }
      if (sdk.isStandaloneWeb === true) {
        // 独立浏览器访问：不等待宿主桥，直接跟随系统外观
        clearFnCache();
        return;
      }
      var cfgReq = null;
      try { cfgReq = sdk.getPlatformConfig(); } catch (_) {}
      if (cfgReq && typeof cfgReq.then === 'function') {
        cfgReq.then(function (cfg) {
          if (cfg && (cfg.theme === 'dark' || cfg.theme === 'light')) setFnTheme(cfg.theme);
        }).catch(function () {});
      }
      try {
        var sub = sdk.$on('os/theme', function (theme) {
          if (theme === 'dark' || theme === 'light') setFnTheme(theme);
        });
        if (sub && typeof sub.catch === 'function') sub.catch(function () {});
      } catch (_) {}
      var polling = false;
      setInterval(function () {
        if (polling) return;
        polling = true;
        var p;
        try { p = sdk.getPlatformConfig(); } catch (_) { polling = false; return; }
        Promise.resolve(p).then(function (cfg) {
          if (cfg && (cfg.theme === 'dark' || cfg.theme === 'light') && cfg.theme !== fnosTheme) setFnTheme(cfg.theme);
        }).catch(function () {}).then(function () { polling = false; });
      }, 1500);
    }).catch(function () {
      loaded = true;
      clearTimeout(timer);
      clearFnCache();
    });
  }

  // ---------- 外观设置弹窗 ----------
  function openAppearance() {
    var U = window.NiuUI;
    if (!U || typeof U.openModal !== 'function') return;
    var wrap = doc.createElement('div');
    wrap.className = 'theme-panel';

    var segs = ['auto', 'light', 'dark'].map(function (m) {
      var label = m === 'auto' ? '跟随系统' : m === 'light' ? '浅色' : '深色';
      var ico = m === 'auto' ? 'monitor' : m === 'light' ? 'sun' : 'moon';
      return '<button type="button" class="theme-seg-btn" data-mode="' + m + '" role="radio" aria-checked="false">' +
        U.icon(ico, 15) + '<span>' + label + '</span></button>';
    }).join('');

    var swatches = ACCENT_PRESETS.map(function (p) {
      var dot = p.value || 'linear-gradient(135deg, #b42318 0 50%, #2563eb 50% 100%)';
      return '<button type="button" class="theme-swatch" data-accent="' + p.value + '" role="radio" aria-checked="false" aria-label="' + p.name + '">' +
        '<span class="theme-swatch-dot" style="background:' + dot + '"></span><span class="theme-swatch-name">' + p.name + '</span></button>';
    }).join('');

    wrap.innerHTML =
      '<section class="theme-block">' +
        '<div class="theme-block-title">界面模式</div>' +
        '<div class="theme-seg" role="radiogroup" aria-label="界面模式">' + segs + '</div>' +
        '<p class="theme-hint" id="theme-mode-hint"></p>' +
      '</section>' +
      '<section class="theme-block">' +
        '<div class="theme-block-title">强调色</div>' +
        '<p class="theme-hint">用于按钮、链接与选中状态；默认靛蓝，选「跟随活动」则不覆盖活动主题色，恢复默认即回到靛蓝。</p>' +
        '<div class="theme-swatches" role="radiogroup" aria-label="强调色预设">' + swatches + '</div>' +
        '<div class="theme-color-row">' +
          '<label class="theme-color-label" for="theme-color-input">自定义颜色</label>' +
          '<input type="color" class="theme-color-input" id="theme-color-input" value="' + (accent || '#b42318') + '" aria-label="自定义强调色">' +
          '<span class="theme-color-code" id="theme-color-code"></span>' +
          '<button type="button" class="btn btn-ghost btn-sm" id="theme-reset-accent">恢复默认</button>' +
        '</div>' +
      '</section>';

    var modeHint = wrap.querySelector('#theme-mode-hint');
    var colorInput = wrap.querySelector('#theme-color-input');
    var colorCode = wrap.querySelector('#theme-color-code');
    var resetBtn = wrap.querySelector('#theme-reset-accent');

    function paint() {
      var activeResolved = root.getAttribute('data-mode') || resolved;
      var activeLabel = activeResolved === 'dark' ? '深色' : '浅色';
      U.qsa('.theme-seg-btn', wrap).forEach(function (btn) {
        var on = btn.getAttribute('data-mode') === modePref;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      var src = sourceNow();
      if (src === 'url') {
        modeHint.textContent = '链接参数当前指定为' + activeLabel + '外观，选择任一模式后将按你的设置生效。';
      } else if (modePref === 'auto') {
        modeHint.textContent = (fnosTheme ? '正在跟随飞牛 fnOS 系统外观' : '正在跟随设备系统外观') + '（当前' + activeLabel + '）。';
      } else {
        modeHint.textContent = '已固定为' + (modePref === 'dark' ? '深色' : '浅色') + '外观。';
      }
      U.qsa('.theme-swatch', wrap).forEach(function (btn) {
        var on = (btn.getAttribute('data-accent') || '') === (accent || '');
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      if (accent) colorInput.value = accent;
      colorCode.textContent = accent ? accent.toUpperCase() : '跟随活动';
      resetBtn.disabled = accent === DEFAULT_ACCENT;
    }

    wrap.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var modeBtn = t.closest('.theme-seg-btn');
      if (modeBtn) { setMode(modeBtn.getAttribute('data-mode')); paint(); return; }
      var sw = t.closest('.theme-swatch');
      if (sw) {
        setAccent(sw.getAttribute('data-accent') || '');
        paint();
        return;
      }
      if (t.closest('#theme-reset-accent')) { resetAccent(); paint(); }
    });
    colorInput.addEventListener('input', function () {
      if (setAccent(colorInput.value)) paint();
    });
    function onExternal() { paint(); }
    window.addEventListener('niu-theme-change', onExternal);

    U.openModal({
      title: '外观设置',
      body: wrap,
      width: 460,
      actions: [{ text: '完成', kind: 'primary' }],
      onClose: function () { window.removeEventListener('niu-theme-change', onExternal); },
    });
    paint();
  }

  // ---------- 绑定外观入口 ----------
  doc.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var trigger = t.closest('[data-theme-trigger]');
    if (!trigger) return;
    e.preventDefault();
    openAppearance();
  });

  window.NiuTheme = {
    MODES: MODES.slice(),
    ACCENT_PRESETS: ACCENT_PRESETS.slice(),
    getMode: function () { return modePref; },
    setMode: setMode,
    getResolvedMode: function () { return root.getAttribute('data-mode') || resolveMode(); },
    getSource: sourceNow,
    getAccent: function () { return accent; },
    setAccent: setAccent,
    resetAccent: resetAccent,
    openAppearance: openAppearance,
    syncMeta: syncMeta,
    refresh: function () { refresh('manual'); },
  };

  // 首屏立即应用，随后异步同步飞牛系统外观
  refresh('init');
  initFnOS();
})();
