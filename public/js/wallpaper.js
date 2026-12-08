// ===== 壁纸主题（全站共享） =====
// 背景壁纸只保存在本机 localStorage，不参与云端同步。
// ★ 本文件在 <head> 中加载（早于 body 渲染），加载时立即把配置写到 <html> 上，
//   避免刷新时先闪一下默认底色再出现壁纸。
(function () {
  'use strict';

  var STORAGE_KEY = 'app_wallpaper';
  var CUSTOM_KEY = 'app_wallpaper_custom';
  var DEFAULTS = { preset: 'default', dim: 0.25, blur: 0, glass: false };

  // 内置壁纸。theme-image 按明暗主题取不同图片；gradient / solid 用纯 CSS。
  var PRESETS = [
    { id: 'default',  name: '默认 · 远山', kind: 'theme-image',
      light: '/img/wallpaper-default-light.jpg',
      dark:  '/img/wallpaper-default-dark.jpg' },
    { id: 'aurora',   name: '极光',     kind: 'gradient', css: 'linear-gradient(135deg, #071a2b 0%, #0e3b43 38%, #1f6f5f 68%, #43a686 100%)' },
    { id: 'sunset',   name: '落日',     kind: 'gradient', css: 'linear-gradient(135deg, #2a163b 0%, #7a2f5b 45%, #d9675d 78%, #f2b47e 100%)' },
    { id: 'ocean',    name: '深海',     kind: 'gradient', css: 'linear-gradient(135deg, #03121f 0%, #06304a 45%, #0b5f7a 75%, #2ea3b8 100%)' },
    { id: 'ink',      name: '水墨',     kind: 'gradient', css: 'linear-gradient(160deg, #e9e4da 0%, #cfd6d9 48%, #9fb1b8 100%)' },
    { id: 'sand',     name: '暖沙',     kind: 'gradient', css: 'linear-gradient(150deg, #f6e7d4 0%, #e7c9a9 55%, #cfa987 100%)' },
    { id: 'graphite', name: '石墨纯色', kind: 'solid',    css: '#16171d' },
    { id: 'paper',    name: '米白纯色', kind: 'solid',    css: '#f2efe9' },
    { id: 'custom',   name: '自定义图片', kind: 'custom' },
    { id: 'none',     name: '不使用壁纸', kind: 'none' }
  ];

  function clampNumber(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  function presetById(id) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === id) return PRESETS[i];
    }
    return null;
  }

  function readCustomImage() {
    try { return localStorage.getItem(CUSTOM_KEY) || ''; } catch (e) { return ''; }
  }

  // 读取并规整配置：未知字段/坏数据一律回落到默认值，避免某次手改 localStorage 把页面搞黑。
  function readConfig() {
    var raw = {};
    try { raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; } catch (e) { raw = {}; }
    var preset = String(raw.preset || DEFAULTS.preset);
    if (!presetById(preset)) preset = DEFAULTS.preset;
    return {
      preset: preset,
      dim: clampNumber(raw.dim, 0, 0.75, DEFAULTS.dim),
      blur: clampNumber(raw.blur, 0, 24, DEFAULTS.blur),
      glass: !!raw.glass
    };
  }

  function writeConfig(cfg) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch (e) { /* 隐私模式等场景忽略 */ }
    apply(cfg);
  }

  // 把预设解析成 CSS background-image 的值（url() 或渐变）
  function resolveImage(preset) {
    if (!preset) return 'none';
    if (preset.kind === 'theme-image') {
      return 'url("' + (isDarkTheme() ? preset.dark : preset.light) + '")';
    }
    if (preset.kind === 'custom') {
      var data = readCustomImage();
      if (data) return 'url("' + data + '")';
      // 还没有上传过图片时，先退回默认壁纸
      var fallback = presetById('default');
      return 'url("' + (isDarkTheme() ? fallback.dark : fallback.light) + '")';
    }
    if (preset.kind === 'gradient') return preset.css;
    if (preset.kind === 'solid') return 'linear-gradient(' + preset.css + ', ' + preset.css + ')';
    return 'none';
  }

  function dimColor(alpha) {
    // 浅色主题用白色柔光，深色主题用黑色压暗，保证前景文字始终有对比度
    var rgb = isDarkTheme() ? '0, 0, 0' : '255, 255, 255';
    return 'rgba(' + rgb + ', ' + alpha + ')';
  }

  // 设置/移除 CSS 变量：兼容不支持 style.setProperty 的环境（如测试里的轻量 DOM mock）
  function setVar(root, name, value) {
    if (root.style && typeof root.style.setProperty === 'function') {
      root.style.setProperty(name, value);
    } else if (root.style) {
      root.style[name] = value;
    }
  }
  function removeVar(root, name) {
    if (root.style && typeof root.style.removeProperty === 'function') {
      root.style.removeProperty(name);
    } else if (root.style) {
      delete root.style[name];
    }
  }

  // 应用配置到 documentElement（不依赖 body，<head> 里也能跑）
  function apply(cfg) {
    cfg = cfg || readConfig();
    var root = document.documentElement;
    var preset = presetById(cfg.preset);
    var enabled = !!preset && preset.kind !== 'none';

    root.setAttribute('data-wallpaper', enabled ? 'on' : 'off');
    root.setAttribute('data-wallpaper-glass', cfg.glass ? 'on' : 'off');

    if (enabled) {
      setVar(root, '--aw-image', resolveImage(preset));
      setVar(root, '--aw-dim', dimColor(cfg.dim));
      setVar(root, '--aw-blur', cfg.blur + 'px');
    } else {
      removeVar(root, '--aw-image');
      removeVar(root, '--aw-dim');
      removeVar(root, '--aw-blur');
    }
  }

  // 主题切换后默认壁纸要跟着换（深/浅各一张），用 MutationObserver 监听 data-theme
  if (typeof MutationObserver === 'function' && document.documentElement) {
    new MutationObserver(function () { apply(); }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
  }

  // 同浏览器多个标签页之间同步设置
  if (window && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', function (event) {
      if (event.key === STORAGE_KEY || event.key === CUSTOM_KEY) apply();
    });
  }

  // 先应用一次（此刻 body 还不存在，但 CSS 变量和 data 属性已就位）
  apply();

  // ===== 设置弹窗 =====

  // 注意：缩略图通过 style="..." 内联写入，url() 里必须用单引号，
  // 否则双引号会提前截断 HTML 属性，缩略图变成空白。
  function presetThumbStyle(preset) {
    if (preset.kind === 'theme-image') {
      return "background-image:url('" + (isDarkTheme() ? preset.dark : preset.light) + "');background-size:cover;background-position:center;";
    }
    if (preset.kind === 'gradient') {
      return 'background-image:' + preset.css + ';';
    }
    if (preset.kind === 'solid') {
      return 'background:' + preset.css + ';';
    }
    if (preset.kind === 'custom') {
      var data = readCustomImage();
      if (data) return "background-image:url('" + data + "');background-size:cover;background-position:center;";
      return 'background:repeating-linear-gradient(45deg,var(--bg-subtle) 0 8px,var(--bg-input) 8px 16px);';
    }
    return 'background:linear-gradient(135deg,var(--bg-subtle),var(--bg-input));';
  }

  function renderPresetGrid() {
    var wrap = document.getElementById('awPresets');
    if (!wrap) return;
    var cfg = readConfig();
    var html = '';
    for (var i = 0; i < PRESETS.length; i++) {
      var p = PRESETS[i];
      html += '<button type="button" class="aw-preset' + (cfg.preset === p.id ? ' is-active' : '') + '"' +
        ' data-aw-preset="' + p.id + '" title="' + p.name + '">' +
        '<span class="aw-preset-thumb" style="' + presetThumbStyle(p) + '"></span>' +
        '<span class="aw-preset-name">' + p.name + '</span>' +
      '</button>';
    }
    wrap.innerHTML = html;
  }

  function updatePreview() {
    var cfg = readConfig();
    var preset = presetById(cfg.preset);
    var img = document.getElementById('awPreviewImg');
    var dim = document.getElementById('awPreviewDim');
    var note = document.getElementById('awPreviewNote');
    if (!img || !dim) return;

    if (!preset || preset.kind === 'none') {
      img.style.backgroundImage = '';
      img.style.background = 'linear-gradient(135deg,var(--bg-subtle),var(--bg-input))';
      dim.style.background = 'transparent';
      if (note) note.textContent = '当前不使用壁纸，页面显示默认底色';
    } else {
      img.style.background = '';
      img.style.backgroundImage = resolveImage(preset);
      img.style.backgroundSize = 'cover';
      img.style.backgroundPosition = 'center';
      img.style.filter = 'blur(' + cfg.blur + 'px)';
      dim.style.background = dimColor(cfg.dim);
      if (note) note.textContent = preset.name;
    }
  }

  function syncControls() {
    var cfg = readConfig();
    var dimInput = document.getElementById('awDim');
    var blurInput = document.getElementById('awBlur');
    var glassInput = document.getElementById('awGlass');
    if (dimInput) {
      dimInput.value = String(Math.round(cfg.dim * 100));
      document.getElementById('awDimVal').textContent = Math.round(cfg.dim * 100) + '%';
    }
    if (blurInput) {
      blurInput.value = String(Math.round(cfg.blur));
      document.getElementById('awBlurVal').textContent = Math.round(cfg.blur) + 'px';
    }
    if (glassInput) glassInput.checked = cfg.glass;
  }

  function wallpaperMsg(text, kind) {
    var el = document.getElementById('awMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'aw-msg' + (kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : '');
  }

  function saveAndApply(patch) {
    var cfg = readConfig();
    if (patch) {
      for (var key in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) cfg[key] = patch[key];
      }
    }
    writeConfig(cfg);
    apply(cfg);
    return cfg;
  }

  function compressImage(file, callback) {
    var reader = new FileReader();
    reader.onerror = function () { callback(new Error('图片读取失败，请换一张试试')); };
    reader.onload = function () {
      var img = new Image();
      img.onerror = function () { callback(new Error('无法解析这张图片')); };
      img.onload = function () {
        var maxSide = 2400;
        var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        var data = canvas.toDataURL('image/jpeg', 0.85);
        if (data.length > 3 * 1024 * 1024) data = canvas.toDataURL('image/jpeg', 0.7);
        if (data.length > 4 * 1024 * 1024) {
          // 再缩一档，尽量塞进 localStorage 的 5MB 配额
          var small = document.createElement('canvas');
          var s2 = Math.min(1, 1600 / Math.max(img.width, img.height));
          small.width = Math.max(1, Math.round(img.width * s2));
          small.height = Math.max(1, Math.round(img.height * s2));
          small.getContext('2d').drawImage(img, 0, 0, small.width, small.height);
          data = small.toDataURL('image/jpeg', 0.72);
        }
        callback(null, data);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function handleFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      wallpaperMsg('请选择图片文件（JPG / PNG / WebP）', 'error');
      return;
    }
    wallpaperMsg('正在处理图片…', '');
    compressImage(file, function (error, dataUrl) {
      if (error) { wallpaperMsg(error.message, 'error'); return; }
      try {
        localStorage.setItem(CUSTOM_KEY, dataUrl);
      } catch (e) {
        wallpaperMsg('图片太大，浏览器存储放不下，请换一张小一点的图片', 'error');
        return;
      }
      saveAndApply({ preset: 'custom' });
      renderPresetGrid();
      updatePreview();
      wallpaperMsg('已设为壁纸', 'ok');
    });
  }

  function ensureModal() {
    var modal = document.getElementById('wallpaperModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'wallpaperModal';
    modal.className = 'aw-modal';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="aw-mask" data-aw-close></div>' +
      '<div class="aw-card" role="dialog" aria-modal="true" aria-labelledby="awTitle">' +
        '<div class="aw-head">' +
          '<div><h2 id="awTitle">壁纸主题</h2><p class="aw-sub">给交易台换一张背景，设置只保存在这台设备的浏览器里。</p></div>' +
          '<button type="button" class="aw-close" data-aw-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="aw-preview" id="awPreview">' +
          '<div class="aw-preview-img" id="awPreviewImg"></div>' +
          '<div class="aw-preview-dim" id="awPreviewDim"></div>' +
          '<span class="aw-preview-note" id="awPreviewNote"></span>' +
        '</div>' +
        '<div class="aw-section-title">选择壁纸</div>' +
        '<div class="aw-presets" id="awPresets"></div>' +
        '<div class="aw-upload-row">' +
          '<button type="button" class="btn btn-sm btn-ghost" id="awUploadBtn">📁 上传本地图片</button>' +
          '<input type="file" id="awUploadInput" accept="image/*" hidden>' +
          '<span class="aw-upload-hint">支持 JPG / PNG / WebP，建议 1920×1080 以上</span>' +
        '</div>' +
        '<div class="aw-section-title">显示效果</div>' +
        '<div class="aw-row">' +
          '<label for="awDim">遮罩浓度</label>' +
          '<input id="awDim" type="range" min="0" max="75" step="1">' +
          '<output id="awDimVal">25%</output>' +
        '</div>' +
        '<div class="aw-row">' +
          '<label for="awBlur">背景模糊</label>' +
          '<input id="awBlur" type="range" min="0" max="24" step="1">' +
          '<output id="awBlurVal">0px</output>' +
        '</div>' +
        '<div class="aw-row aw-switch-row">' +
          '<label for="awGlass">卡片半透明</label>' +
          '<label class="aw-switch"><input type="checkbox" id="awGlass"><span></span></label>' +
          '<span class="aw-hint">开启后卡片更通透，适合浅色壁纸</span>' +
        '</div>' +
        '<div class="aw-msg" id="awMsg"></div>' +
        '<div class="aw-actions">' +
          '<button type="button" class="btn btn-sm btn-ghost" id="awReset">恢复默认</button>' +
          '<button type="button" class="btn btn-sm btn-primary" id="awDone">完成</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);

    modal.querySelectorAll('[data-aw-close]').forEach(function (el) {
      el.addEventListener('click', closeWallpaperModal);
    });
    document.getElementById('awPresets').addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-aw-preset]') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-aw-preset');
      saveAndApply({ preset: id });
      renderPresetGrid();
      updatePreview();
      wallpaperMsg('');
    });
    document.getElementById('awDim').addEventListener('input', function (event) {
      var dim = clampNumber(Number(event.target.value) / 100, 0, 0.75, DEFAULTS.dim);
      document.getElementById('awDimVal').textContent = Math.round(dim * 100) + '%';
      saveAndApply({ dim: dim });
      updatePreview();
    });
    document.getElementById('awBlur').addEventListener('input', function (event) {
      var blur = clampNumber(Number(event.target.value), 0, 24, DEFAULTS.blur);
      document.getElementById('awBlurVal').textContent = Math.round(blur) + 'px';
      saveAndApply({ blur: blur });
      updatePreview();
    });
    document.getElementById('awGlass').addEventListener('change', function (event) {
      saveAndApply({ glass: !!event.target.checked });
      updatePreview();
    });
    document.getElementById('awUploadBtn').addEventListener('click', function () {
      document.getElementById('awUploadInput').click();
    });
    document.getElementById('awUploadInput').addEventListener('change', function (event) {
      handleFile(event.target.files && event.target.files[0]);
      event.target.value = '';
    });
    document.getElementById('awReset').addEventListener('click', function () {
      saveAndApply({ preset: DEFAULTS.preset, dim: DEFAULTS.dim, blur: DEFAULTS.blur, glass: DEFAULTS.glass });
      syncControls();
      renderPresetGrid();
      updatePreview();
      wallpaperMsg('已恢复默认壁纸', 'ok');
    });
    document.getElementById('awDone').addEventListener('click', closeWallpaperModal);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !modal.hidden) closeWallpaperModal();
    });

    return modal;
  }

  function openWallpaperModal() {
    var modal = ensureModal();
    modal.hidden = false;
    document.body.classList.add('aw-modal-open');
    syncControls();
    renderPresetGrid();
    updatePreview();
    wallpaperMsg('');
  }

  function closeWallpaperModal() {
    var modal = document.getElementById('wallpaperModal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('aw-modal-open');
  }

  window.Wallpaper = {
    PRESETS: PRESETS,
    DEFAULTS: DEFAULTS,
    readConfig: readConfig,
    writeConfig: writeConfig,
    apply: apply,
    resolveImage: resolveImage,
    presetById: presetById,
    readCustomImage: readCustomImage,
    open: openWallpaperModal,
    close: closeWallpaperModal
  };
  window.openWallpaperModal = openWallpaperModal;
  window.closeWallpaperModal = closeWallpaperModal;
})();
