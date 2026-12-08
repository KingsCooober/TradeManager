// ===== 壁纸主题（全站共享） =====
// 壁纸配置跟随「用户账号」：登录后写到 /api/data/wallpaper（user_data 表，按 user_id 隔离），
// 换设备登录会自动拉下来；未登录时只写本机 localStorage。
// localStorage 仍作为首屏缓存（<head> 里同步读取，避免刷新闪底色）。
// 缓存 key 按用户 id 加后缀，同一浏览器换账号不会串图。
// ★ 本文件在 <head> 中加载（早于 body 渲染），加载时立即把配置写到 <html> 上。
(function () {
  'use strict';

  var STORAGE_KEY = 'app_wallpaper';
  var CUSTOM_KEY = 'app_wallpaper_custom';
  var SYNC_KEY = 'app_wallpaper_last_sync';
  var CLOUD_COLLECTION = 'wallpaper';
  var CLOUD_ITEM_ID = 'current';
  var PUSH_DEBOUNCE_MS = 800;
  // glassAlpha = 卡片不透明度（0 = 全透明 ~ 1 不透明），透明度滑杆显示的是 1-glassAlpha
  // glassBlur  = 卡片磨砂强度（backdrop-filter 的模糊半径，0 = 不磨砂，壁纸透过卡片仍然清晰）
  var DEFAULTS = { preset: 'default', dim: 0.25, blur: 0, glass: false, glassAlpha: 0.74, glassBlur: 16 };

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

  // ===== 账号作用域 =====
  // 未登录时用无后缀的 key；登录后用 "::<userId>" 后缀，避免同浏览器多账号互相覆盖。
  function getToken() {
    try { return localStorage.getItem('sync_token') || null; } catch (e) { return null; }
  }

  function getScopeUserId() {
    try {
      var raw = localStorage.getItem('sync_user');
      if (!raw) return '';
      var user = JSON.parse(raw);
      return (user && user.id) ? String(user.id) : '';
    } catch (e) { return ''; }
  }

  function scopeKey(base) {
    var uid = getScopeUserId();
    return uid ? base + '::' + uid : base;
  }

  function readCustomImage() {
    try { return localStorage.getItem(scopeKey(CUSTOM_KEY)) || ''; } catch (e) { return ''; }
  }

  // 规整配置：未知字段/坏数据一律回落到默认值，避免某次手改 localStorage 把页面搞黑。
  function normalizeConfig(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var preset = String(raw.preset || DEFAULTS.preset);
    if (!presetById(preset)) preset = DEFAULTS.preset;
    return {
      preset: preset,
      dim: clampNumber(raw.dim, 0, 0.75, DEFAULTS.dim),
      blur: clampNumber(raw.blur, 0, 24, DEFAULTS.blur),
      glass: !!raw.glass,
      glassAlpha: clampNumber(raw.glassAlpha, 0, 1, DEFAULTS.glassAlpha),
      glassBlur: clampNumber(raw.glassBlur, 0, 30, DEFAULTS.glassBlur),
      // ts = 最后一次修改时间（毫秒）。本地与云端各存一份，用来判断以谁为准。
      ts: clampNumber(raw.ts, 0, 1e15, 0)
    };
  }

  function readConfig() {
    var raw = {};
    try { raw = JSON.parse(localStorage.getItem(scopeKey(STORAGE_KEY)) || '{}') || {}; } catch (e) { raw = {}; }
    return normalizeConfig(raw);
  }

  // 只写本机缓存（不动 ts、不触发推送）：用于把云端下发的配置落到缓存
  function persistLocal(cfg) {
    try { localStorage.setItem(scopeKey(STORAGE_KEY), JSON.stringify(cfg)); } catch (e) { /* 隐私模式等场景忽略 */ }
  }

  // 用户主动修改：更新 ts → 写缓存 → 应用 → 防抖推送到账号
  function writeConfig(cfg) {
    var next = normalizeConfig(cfg);
    next.ts = Date.now();
    persistLocal(next);
    apply(next);
    schedulePush();
    return next;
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
    // 卡片/顶栏的不透明度：玻璃模式下的所有 rgba 都读这个变量，滑杆直接改它
    setVar(root, '--aw-glass-alpha', String(cfg.glassAlpha));
    // 磨砂强度：直接把整套 backdrop-filter 拼好写进变量，0 就写 none（真·不磨砂）
    if (cfg.glass && cfg.glassBlur > 0) {
      setVar(root, '--aw-glass-filter', 'blur(' + cfg.glassBlur + 'px) saturate(140%)');
      setVar(root, '--aw-glass-filter-header', 'blur(' + (cfg.glassBlur + 8) + 'px) saturate(180%)');
    } else {
      setVar(root, '--aw-glass-filter', 'none');
      setVar(root, '--aw-glass-filter-header', 'none');
    }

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

  // ===== 账号同步（跟随用户账户，跨设备生效） =====

  function apiFetch(method, url, body) {
    if (typeof fetch !== 'function') return Promise.reject(new Error('当前环境不支持 fetch'));
    var headers = {};
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var options = { method: method, headers: headers, credentials: 'same-origin' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(url, options).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  // 冲突判定：ts 大的一方胜出。两边都是 0（从未改过）时不动作。
  function decideMerge(localTs, remoteTs) {
    var a = Number(localTs) || 0;
    var b = Number(remoteTs) || 0;
    if (b > a) return 'pull';
    if (a > b) return 'push';
    return 'none';
  }

  function markSynced() {
    try { localStorage.setItem(scopeKey(SYNC_KEY), String(Date.now())); } catch (e) { /* 忽略 */ }
  }
  function lastSyncedAt() {
    try { return parseInt(localStorage.getItem(scopeKey(SYNC_KEY)) || '0', 10) || 0; } catch (e) { return 0; }
  }

  function buildSyncNote() {
    if (!getToken() || !getScopeUserId()) return '未登录：壁纸只保存在本机，登录后会自动同步到你的账号';
    var ts = lastSyncedAt();
    if (!ts) return '已登录：壁纸会跟随账号，正在同步…';
    var diff = Date.now() - ts;
    var when = diff < 60000 ? Math.max(1, Math.floor(diff / 1000)) + ' 秒前'
      : diff < 3600000 ? Math.floor(diff / 60000) + ' 分钟前'
      : Math.floor(diff / 3600000) + ' 小时前';
    return '已登录：壁纸跟随账号同步，上次同步 ' + when;
  }

  function setSyncNote(text, kind) {
    var el = document.getElementById('awSyncNote');
    if (!el) return;
    el.textContent = text || buildSyncNote();
    el.className = 'aw-sync' + (kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : '');
  }

  function updateSyncNote(kind) { setSyncNote('', kind); }

  // 弹窗打开时远端数据可能已经到了，刷新一下界面
  function refreshModalIfOpen() {
    var modal = document.getElementById('wallpaperModal');
    if (!modal || modal.hidden) return;
    syncControls();
    renderPresetGrid();
    updatePreview();
    updateSyncNote();
  }

  function cloudPayload() {
    var cfg = readConfig();
    var payload = {
      preset: cfg.preset,
      dim: cfg.dim,
      blur: cfg.blur,
      glass: cfg.glass,
      glassAlpha: cfg.glassAlpha,
      glassBlur: cfg.glassBlur,
      ts: cfg.ts || Date.now()
    };
    if (cfg.preset === 'custom') {
      var image = readCustomImage();
      if (image) payload.image = image;
    }
    return payload;
  }

  function pushNow() {
    if (!getToken()) return Promise.resolve(false);
    var payload = cloudPayload();
    return apiFetch('POST', '/api/data/' + CLOUD_COLLECTION, { id: CLOUD_ITEM_ID, data: payload })
      .then(function () {
        markSynced();
        updateSyncNote('ok');
        return true;
      })
      .catch(function (err) {
        updateSyncNote('error');
        setSyncNote('同步到账号失败：' + err.message + '（本机设置仍生效，稍后自动重试）', 'error');
        return false;
      });
  }

  var pushTimer = null;
  function schedulePush() {
    if (!getToken()) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { pushTimer = null; pushNow(); }, PUSH_DEBOUNCE_MS);
  }

  function applyRemote(data) {
    var cfg = normalizeConfig(data);
    cfg.ts = clampNumber(data && data.ts, 0, 1e15, 0);
    persistLocal(cfg);
    if (data && data.image) {
      try { localStorage.setItem(scopeKey(CUSTOM_KEY), data.image); } catch (e) { /* 本机空间不足：配置照用，图片退回默认 */ }
    } else if (cfg.preset === 'custom') {
      try { localStorage.removeItem(scopeKey(CUSTOM_KEY)); } catch (e) {}
    }
    apply(cfg);
    refreshModalIfOpen();
  }

  function cloudPull() {
    if (!getToken()) { updateSyncNote(); return Promise.resolve(false); }
    return apiFetch('GET', '/api/data/' + CLOUD_COLLECTION).then(function (res) {
      var items = (res && res.items) || [];
      var remote = null;
      for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].id === CLOUD_ITEM_ID) { remote = items[i].data; break; }
      }
      // 账号里还没有壁纸：把本机设置作为初始值推上去
      if (!remote) return pushNow();
      var local = readConfig();
      var action = decideMerge(local.ts, remote.ts);
      if (action === 'pull') { applyRemote(remote); markSynced(); updateSyncNote('ok'); return true; }
      if (action === 'push') return pushNow();
      markSynced();
      updateSyncNote('ok');
      return true;
    }).catch(function (err) {
      setSyncNote('读取账号壁纸失败：' + err.message + '（先显示本机缓存）', 'error');
      return false;
    });
  }

  // 主题切换后默认壁纸要跟着换（深/浅各一张），用 MutationObserver 监听 data-theme
  if (typeof MutationObserver === 'function' && document.documentElement) {
    new MutationObserver(function () { apply(); }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
  }

  // 同浏览器多个标签页之间同步设置（key 带用户后缀，用前缀匹配）
  if (window && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', function (event) {
      var key = event && event.key;
      if (!key) return;
      if (key.indexOf(STORAGE_KEY) === 0 || key.indexOf(CUSTOM_KEY) === 0) {
        apply();
        refreshModalIfOpen();
      }
    });
    // 登录/注册/退出：切换本地缓存作用域，并向账号拉一次
    window.addEventListener('app-user-change', function () {
      apply();
      updateSyncNote();
      if (getToken()) cloudPull();
    });
  }

  // 先应用一次（此刻 body 还不存在，但 CSS 变量和 data 属性已就位）
  apply();

  // 已登录：首屏后再向账号拉取（异步，不阻塞渲染）
  if (getToken() && typeof fetch === 'function') {
    try { cloudPull(); } catch (e) { /* 忽略：首屏已用本机缓存 */ }
  }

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
    var alphaInput = document.getElementById('awGlassAlpha');
    if (dimInput) {
      dimInput.value = String(Math.round(cfg.dim * 100));
      document.getElementById('awDimVal').textContent = Math.round(cfg.dim * 100) + '%';
    }
    if (blurInput) {
      blurInput.value = String(Math.round(cfg.blur));
      document.getElementById('awBlurVal').textContent = Math.round(cfg.blur) + 'px';
    }
    if (glassInput) glassInput.checked = cfg.glass;
    if (alphaInput) {
      // 滑杆显示"透明度"：数值越大越透，所以取 1 - 不透明度
      var transparency = Math.round((1 - cfg.glassAlpha) * 100);
      alphaInput.value = String(transparency);
      alphaInput.disabled = !cfg.glass;
      document.getElementById('awGlassAlphaVal').textContent = transparency + '%';
    }
    var frostInput = document.getElementById('awGlassBlur');
    if (frostInput) {
      frostInput.value = String(Math.round(cfg.glassBlur));
      frostInput.disabled = !cfg.glass;
      document.getElementById('awGlassBlurVal').textContent = Math.round(cfg.glassBlur) + 'px';
    }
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
        // 壁纸要跟账号走，图片会随配置上传（JSON 里存 dataURL）。
        // 所以这里压得比纯本机版更狠：长边 1920 足够铺 1080p/2K，体积控制在 1.5MB 内。
        var maxSide = 1920;
        var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        var data = canvas.toDataURL('image/jpeg', 0.85);
        if (data.length > 1.2 * 1024 * 1024) data = canvas.toDataURL('image/jpeg', 0.72);
        if (data.length > 1.6 * 1024 * 1024) {
          var small = document.createElement('canvas');
          var s2 = Math.min(1, 1280 / Math.max(img.width, img.height));
          small.width = Math.max(1, Math.round(img.width * s2));
          small.height = Math.max(1, Math.round(img.height * s2));
          small.getContext('2d').drawImage(img, 0, 0, small.width, small.height);
          data = small.toDataURL('image/jpeg', 0.7);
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
        localStorage.setItem(scopeKey(CUSTOM_KEY), dataUrl);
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
          '<div><h2 id="awTitle">壁纸主题</h2><p class="aw-sub">给交易台换一张背景，壁纸设置跟随你的账号。</p><p class="aw-sync" id="awSyncNote"></p></div>' +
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
          '<label for="awBlur">壁纸模糊</label>' +
          '<input id="awBlur" type="range" min="0" max="24" step="1">' +
          '<output id="awBlurVal">0px</output>' +
        '</div>' +
        '<div class="aw-row aw-switch-row">' +
          '<label for="awGlass">卡片半透明</label>' +
          '<label class="aw-switch"><input type="checkbox" id="awGlass"><span></span></label>' +
          '<span class="aw-hint">顶栏与卡片一起变通透</span>' +
        '</div>' +
        '<div class="aw-row aw-sub-row">' +
          '<label for="awGlassAlpha">卡片/顶栏透明度</label>' +
          '<input id="awGlassAlpha" type="range" min="0" max="100" step="1">' +
          '<output id="awGlassAlphaVal">26%</output>' +
        '</div>' +
        '<div class="aw-row aw-sub-row">' +
          '<label for="awGlassBlur">磨砂强度</label>' +
          '<input id="awGlassBlur" type="range" min="0" max="30" step="1">' +
          '<output id="awGlassBlurVal">16px</output>' +
        '</div>' +
        '<p class="aw-hint aw-hint-block">透明度管「卡片底色」，磨砂强度管「透过卡片看到的背景糊不糊」；磨砂拉到 0 就是完全透明玻璃，壁纸清晰可见。</p>' +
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
      syncControls();
      updatePreview();
    });
    document.getElementById('awGlassAlpha').addEventListener('input', function (event) {
      var transparency = clampNumber(Number(event.target.value) / 100, 0, 1, 1 - DEFAULTS.glassAlpha);
      document.getElementById('awGlassAlphaVal').textContent = Math.round(transparency * 100) + '%';
      saveAndApply({ glassAlpha: clampNumber(1 - transparency, 0, 1, DEFAULTS.glassAlpha) });
      updatePreview();
    });
    document.getElementById('awGlassBlur').addEventListener('input', function (event) {
      var frost = clampNumber(Number(event.target.value), 0, 30, DEFAULTS.glassBlur);
      document.getElementById('awGlassBlurVal').textContent = Math.round(frost) + 'px';
      saveAndApply({ glassBlur: frost });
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
      saveAndApply({ preset: DEFAULTS.preset, dim: DEFAULTS.dim, blur: DEFAULTS.blur, glass: DEFAULTS.glass, glassAlpha: DEFAULTS.glassAlpha, glassBlur: DEFAULTS.glassBlur });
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
    updateSyncNote();
    wallpaperMsg('');
    // 打开面板时顺手拉一次，保证看到的是账号里的最新设置（多设备场景）
    if (getToken()) cloudPull();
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
    // 账号同步相关（供测试与调试使用）
    scopeKey: scopeKey,
    getScopeUserId: getScopeUserId,
    decideMerge: decideMerge,
    cloudPull: cloudPull,
    cloudPush: pushNow,
    open: openWallpaperModal,
    close: closeWallpaperModal
  };
  window.openWallpaperModal = openWallpaperModal;
  window.closeWallpaperModal = closeWallpaperModal;
})();
