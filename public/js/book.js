/**
 * 李大霄投资战略（第三版）PDF 阅读器
 *
 * 进度存 DataStore('book_progress')：
 *   本地 IndexedDB → 登录后防抖同步到 /api/data/book_progress（user_data 表）
 *   换电脑登录打开本页，onLogin 会从服务器拉取，自动回到上次页码。
 *
 * PDF 用 pdf.js 按需渲染：只为视口附近的页面建 canvas，滚远了的会释放，
 * 避免 259 页扫描件把内存吃满。目录来自 book/toc.json（PDF 自带书签）。
 *
 * 两种阅读模式（共用同一页码与进度）：
 *   pdf  默认，pdf.js 渲染原页；
 *   text 文字版，读取 book/content.html 的 259 个 <section data-page=N>，
 *        与 PDF 页序一一对应，按同样页码跳转/恢复。
 */
(function () {
  'use strict';

  var COLLECTION = 'book_progress';
  var DOC_ID = 'lida-xiao-investment-strategy-3e';
  var PDF_URL = 'book/lida-xiao-investment-strategy-3e.pdf';
  var TOC_URL = 'book/toc.json';
  var TEXT_URL = 'book/content.html';
  var VIEW_KEY = 'book_view_mode';
  var SAVE_DELAY = 800;
  var KEEP_BEHIND = 4;
  var KEEP_AHEAD = 6;
  var RENDER_AHEAD = 3;

  var pdfDoc = null;
  var toc = [];
  var totalPages = 0;
  var currentPage = 1;
  var maxPage = 1;
  var loggedIn = false;
  var col = null;
  var saveTimer = null;
  var scrollTicking = false;
  var renderQueue = [];
  var rendering = false;
  var renderTasks = [];
  var pageEls = [];
  var pageHeights = [];
  var zoomMode = 'fit';     // 'fit' | 'manual'
  var manualWidth = 760;
  var viewMode = 'pdf';     // 'pdf' | 'text'
  var textEls = [];         // 文字版 <section.bp>
  var textHeights = [];
  var textLoaded = false;
  var resizeTimer = null;
  var tocRendered = false;
  var zoomBound = false;

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── 鉴权：本页不加载 sync.js，用本地 token 给 fetch 补 Authorization ──
  function readToken() {
    try { return localStorage.getItem('sync_token') || ''; } catch (e) { return ''; }
  }

  function readTokenUser() {
    var token = readToken();
    if (!token) return null;
    try {
      var part = token.split('.')[1] || '';
      part = part.replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) part += '=';
      var binary = atob(part);
      var bytes = [];
      for (var i = 0; i < binary.length; i++) {
        bytes.push('%' + ('0' + binary.charCodeAt(i).toString(16)).slice(-2));
      }
      var payload = JSON.parse(decodeURIComponent(bytes.join('')));
      if (payload.exp && payload.exp * 1000 <= Date.now()) {
        try { localStorage.removeItem('sync_token'); } catch (e) {}
        return null;
      }
      return payload;
    } catch (e) {
      return null;
    }
  }

  function installAuthFetch() {
    var token = readToken();
    // 每次调用都重新读取 token：登录弹窗登录后 token 会变化，
    // 不能沿用页面启动时捕获的空 token
    window.authFetch = function (url, options) {
      options = options || {};
      var tk = readToken() || token;
      if (tk) {
        options.headers = Object.assign({}, options.headers || {}, { Authorization: 'Bearer ' + tk });
      }
      return fetch(url, options);
    };
    return token;
  }

  function renderAuthState() {
    var user = readTokenUser();
    var signedInEl = $('headerSyncLoggedIn');
    var signedOutEl = $('headerSyncLoggedOut');
    var adminMenu = $('adminMenu');
    var nameEl = $('headerUsername');
    if (!signedInEl || !signedOutEl) return;
    if (user) {
      if (nameEl) nameEl.textContent = user.username || '已登录';
      var isAdmin = user.role === 'admin';
      signedInEl.style.display = isAdmin ? 'none' : 'flex';
      signedOutEl.style.display = 'none';
      if (adminMenu) adminMenu.style.display = isAdmin ? 'flex' : 'none';
    } else {
      signedInEl.style.display = 'none';
      signedOutEl.style.display = 'flex';
      if (adminMenu) adminMenu.style.display = 'none';
    }
  }

  // ── header 按钮钩子 ──
  function installHeaderHooks() {
    window.openLoginModal = function () {
      var modal = $('bookLoginModal');
      if (modal) {
        modal.hidden = false;
        setTimeout(function () {
          var input = $('bookLoginUser');
          if (input) input.focus();
        }, 20);
      }
    };
    window.handleLogout = function () {
      var run = function () {
        try {
          localStorage.removeItem('sync_token');
          localStorage.removeItem('sync_user');
        } catch (e) {}
        if (typeof DataStore !== 'undefined') DataStore.onLogout();
        loggedIn = false;
        renderAuthState();
        if (typeof showToast === 'function') showToast('已退出登录，进度仍保存在本机', 'info');
      };
      if (typeof showConfirm === 'function') {
        showConfirm({ title: '退出登录', message: '退出后进度仍保存在本机，重新登录会自动同步。', confirmText: '退出', type: 'warning' })
          .then(function (ok) { if (ok) run(); });
      } else if (window.confirm('退出登录？')) {
        run();
      }
    };
    window.handleFullSync = function () {
      if (typeof DataStore === 'undefined') return;
      DataStore.syncAll().then(function () {
        if (typeof showToast === 'function') showToast('阅读进度已与服务器同步', 'success');
      }).catch(function () {
        if (typeof showToast === 'function') showToast('同步失败，请检查登录状态', 'error');
      });
    };
    window.handleToggleAutoSync = function () {
      if (typeof showToast === 'function') showToast('本页进度会自动保存，无需手动开关自动同步', 'info');
    };
  }

  // ── 数据层 ──
  async function loadStore() {
    var token = installAuthFetch();
    loggedIn = !!token;
    if (typeof DataStore === 'undefined') return;
    await DataStore.init();
    col = DataStore.collection(COLLECTION);
    if (!token) return;
    // 先取本地进度：onLogin 会用云端覆盖本地，所以要在拉取前记下来
    var local = null;
    try { local = await col.get(DOC_ID); } catch (e) {}
    try { await DataStore.onLogin(); } catch (e) { console.warn('[书] 进度同步失败', e); }
    if (local) {
      var remote = null;
      try { remote = await col.get(DOC_ID); } catch (e) {}
      var localAt = Date.parse((local && local.updatedAt) || 0) || 0;
      var remoteAt = Date.parse((remote && remote.updatedAt) || 0) || 0;
      // 本机离线读得更远时，把较新的进度推回云端
      if (localAt > remoteAt) {
        try { await col.save(local); } catch (e) {}
      }
    }
  }

  async function readSaved() {
    if (!col) return null;
    try { return await col.get(DOC_ID); } catch (e) { return null; }
  }

  function buildPayload() {
    return {
      id: DOC_ID,
      title: '李大霄投资战略（第三版）',
      page: currentPage,
      maxPage: maxPage,
      percent: totalPages ? Number((currentPage / totalPages).toFixed(4)) : 0,
      updatedAt: new Date().toISOString()
    };
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { void saveProgress(); }, SAVE_DELAY);
  }

  async function saveProgress() {
    if (!col) return;
    try { await col.save(buildPayload()); } catch (e) { console.warn('[书] 保存进度失败', e); }
  }

  // ── 目录 ──
  function renderToc() {
    if (tocRendered) return;
    var nav = $('bookToc');
    var html = '';
    toc.forEach(function (item, idx) {
      var cls = 'is-l' + (item.level || 1);
      html += '<a href="#book-page-' + item.page + '" data-idx="' + idx + '" data-page="' + item.page + '" class="' + cls + '">'
        + '<span class="dot"></span><span>' + escapeHtml(item.title) + '</span>'
        + '<span class="pg">' + item.page + '</span></a>';
    });
    nav.innerHTML = html;
    tocRendered = true;
    nav.addEventListener('click', function (event) {
      var link = event.target.closest('a[data-page]');
      if (!link) return;
      event.preventDefault();
      scrollToPage(Number(link.getAttribute('data-page')));
      closeSidebar();
    });
  }

  function activeTocIndex(page) {
    var found = -1;
    for (var i = 0; i < toc.length; i++) {
      if (toc[i].page <= page) found = i;
      else break;
    }
    return found;
  }

  function updateTocMarks() {
    var nav = $('bookToc');
    if (!nav) return;
    var active = activeTocIndex(currentPage);
    var links = nav.querySelectorAll('a[data-idx]');
    for (var i = 0; i < links.length; i++) {
      var idx = Number(links[i].getAttribute('data-idx'));
      var p = toc[idx] ? toc[idx].page : 0;
      links[i].classList.toggle('active', idx === active);
      links[i].classList.toggle('done', p < currentPage);
    }
    // 只滚动目录容器本身（scrollIntoView 会连带滚动页面，翻页时会抖）
    var activeLink = nav.querySelector('a.active');
    if (activeLink) {
      var navRect = nav.getBoundingClientRect();
      var linkRect = activeLink.getBoundingClientRect();
      if (linkRect.top < navRect.top) {
        nav.scrollTop -= (navRect.top - linkRect.top) + 8;
      } else if (linkRect.bottom > navRect.bottom) {
        nav.scrollTop += (linkRect.bottom - navRect.bottom) + 8;
      }
    }
  }

  // ── 页面布局 ──
  function buildPlaceholders() {
    var host = $('bookPages');
    var html = '';
    for (var i = 1; i <= totalPages; i++) {
      html += '<div class="book-page" id="book-page-' + i + '" data-page="' + i + '">'
        + '<span class="book-page-num">' + i + '</span></div>';
    }
    host.innerHTML = html;
    pageEls = Array.prototype.slice.call(host.querySelectorAll('.book-page'));
    measurePages();
  }

  function measurePages() {
    // 与 currentPageFromScroll / scrollToPage 用同一套「文档坐标」，
    // 避免 .book-stage 的 position:relative 让 offsetTop 少掉一段偏移
    var sy = window.scrollY || document.documentElement.scrollTop || 0;
    pageHeights = pageEls.map(function (el) {
      return el.getBoundingClientRect().top + sy;
    });
    textHeights = textEls.map(function (el) {
      return el.getBoundingClientRect().top + sy;
    });
  }

  function activeEls() { return viewMode === 'text' ? textEls : pageEls; }
  function activeHeights() { return viewMode === 'text' ? textHeights : pageHeights; }

  function applyPageWidth() {
    if (viewMode !== 'pdf') return;
    var host = $('bookPages');
    var css = getComputedStyle(host);
    var pad = (parseFloat(css.paddingLeft) || 0) + (parseFloat(css.paddingRight) || 0);
    var available = Math.max(280, host.clientWidth - pad);
    var width;
    if (zoomMode === 'fit') {
      width = Math.min(available, 900);
    } else {
      width = clamp(manualWidth, 280, Math.max(available, 1600));
    }
    host.style.setProperty('--book-page-width', Math.round(width) + 'px');
    measurePages();
  }

  // ── 渲染 ──
  function pageRenderScale(pageEl) {
    var cssWidth = pageEl.clientWidth || 760;
    var dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    var target = Math.min(cssWidth * dpr, 1400);
    return target / 471.401611328125;
  }

  function cancelPendingRenders() {
    renderQueue = [];
    rendering = false;
    renderTasks.forEach(function (task) {
      try { task.cancel(); } catch (e) {}
    });
    renderTasks = [];
  }

  function clearAllCanvases() {
    cancelPendingRenders();
    pageEls.forEach(function (el) {
      if (!el.classList.contains('is-rendered')) return;
      var c = el.querySelector('canvas');
      if (c) c.remove();
      el.classList.remove('is-rendered');
    });
  }

  function enqueueRender(n) {
    if (n < 1 || n > totalPages) return;
    var el = pageEls[n - 1];
    if (!el || el.classList.contains('is-rendered')) return;
    if (renderQueue.indexOf(n) !== -1) return;
    renderQueue.push(n);
    if (!rendering) pumpRenderQueue();
  }

  async function pumpRenderQueue() {
    if (rendering) return;
    rendering = true;
    while (renderQueue.length) {
      var n = renderQueue.shift();
      if (!pdfDoc) break;
      var el = pageEls[n - 1];
      if (!el || el.classList.contains('is-rendered')) continue;
      try {
        var page = await pdfDoc.getPage(n);
        var scale = pageRenderScale(el);
        var viewport = page.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.className = 'book-canvas';
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        var ctx = canvas.getContext('2d', { alpha: false });
        var task = page.render({ canvasContext: ctx, viewport: viewport });
        renderTasks.push(task);
        await task.promise;
        if (el.classList.contains('is-rendered')) continue;
        el.appendChild(canvas);
        el.classList.add('is-rendered');
      } catch (e) {
        if (e && e.name === 'RenderingCancelledException') continue;
        console.warn('[书] 第 ' + n + ' 页渲染失败', e);
      }
    }
    rendering = false;
  }

  function unloadFarPages() {
    if (viewMode !== 'pdf') return;
    var lo = currentPage - KEEP_BEHIND;
    var hi = currentPage + KEEP_AHEAD;
    pageEls.forEach(function (el, i) {
      var n = i + 1;
      if (n >= lo && n <= hi) return;
      if (!el.classList.contains('is-rendered')) return;
      var c = el.querySelector('canvas');
      if (c) c.remove();
      el.classList.remove('is-rendered');
    });
  }

  function renderAround() {
    if (viewMode !== 'pdf') return;
    unloadFarPages();
    var hi = Math.min(totalPages, currentPage + RENDER_AHEAD);
    for (var n = Math.max(1, currentPage - 1); n <= hi; n++) enqueueRender(n);
  }

  // ── 页码定位 ──
  function pageTop(n) {
    var el = activeEls()[n - 1];
    if (!el) return 0;
    return el.getBoundingClientRect().top + (window.scrollY || document.documentElement.scrollTop || 0);
  }

  function currentPageFromScroll() {
    var els = activeEls();
    if (!els.length) return 1;
    var heights = activeHeights();
    // 探测点放在吸顶区（header+toolbar）下方一点：跳页时 scrollToPage 把目标页顶
    // 对齐到吸顶区下沿，用固定的 +160 在窄屏（吸顶 200+）会把当前页判成上一页。
    var y = (window.scrollY || document.documentElement.scrollTop || 0) + stickyOffset() + 24;
    var lo = 0;
    var hi = els.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (heights[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  // 顶部被 sticky 的 app-header + .book-toolbar 占掉的高度：滚动定位要避开它，
  // 否则目标页会被盖住半截（窄屏上 header/toolbar 换行后更高）。
  function syncStickyTop() {
    var header = document.getElementById('appHeader');
    var hh = header ? header.getBoundingClientRect().height : 0;
    if (hh > 0) {
      document.documentElement.style.setProperty('--book-sticky-top', Math.round(hh) + 'px');
    }
  }

  function stickyOffset() {
    var header = document.getElementById('appHeader');
    var toolbar = document.querySelector('.book-toolbar');
    var hh = header ? header.getBoundingClientRect().height : 0;
    var th = toolbar ? toolbar.getBoundingClientRect().height : 0;
    return Math.round(hh + th + 8);
  }

  function scrollToPage(n, smooth) {
    n = clamp(Math.round(n) || 1, 1, totalPages || 1);
    var target = pageTop(n) - stickyOffset();
    if (target < 0) target = 0;
    window.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
  }

  // ── 进度显示 ──
  function renderProgress() {
    var pct = totalPages ? Math.round((currentPage / totalPages) * 100) : 0;
    $('bookPercent').textContent = pct + '%';
    $('bookReadFill').style.width = pct + '%';
    $('bookProgressFill').style.width = pct + '%';
    var hint = '第 ' + currentPage + ' / ' + totalPages + ' 页';
    if (!loggedIn) hint += ' · 未登录仅存本机';
    $('bookProgressHint').textContent = hint;
    var idx = activeTocIndex(currentPage);
    $('bookNowReading').textContent = idx >= 0 ? ('正在阅读：' + toc[idx].title) : '李大霄投资战略（第三版）';
    var pageInput = $('bookPageInput');
    if (pageInput && document.activeElement !== pageInput) pageInput.value = currentPage;
    $('bookPrev').disabled = currentPage <= 1;
    $('bookNext').disabled = currentPage >= totalPages;
    updateTocMarks();
  }

  function handleScroll() {
    var page = currentPageFromScroll();
    if (page !== currentPage) {
      currentPage = page;
      if (currentPage > maxPage) maxPage = currentPage;
      renderProgress();
      renderAround();
      scheduleSave();
    } else {
      renderAround();
    }
  }

  // ── 跳页 / 翻页 ──
  function jumpToPage(n) {
    n = Number(n);
    if (!isFinite(n)) return;
    n = clamp(Math.round(n), 1, totalPages || 1);
    scrollToPage(n);
    // 滚动事件异步触发，这里先把状态与进度条同步过去，避免输入框闪回旧值
    currentPage = n;
    if (currentPage > maxPage) maxPage = currentPage;
    renderProgress();
    renderAround();
    scheduleSave();
  }

  function stepPage(delta) {
    jumpToPage(currentPage + delta);
  }

  // ── 恢复 / 重置 ──
  function showResume(saved) {
    var pct = Math.round((Number(saved.page) / (totalPages || 1)) * 100);
    $('bookResumeText').textContent = '已回到上次阅读位置：第 ' + saved.page + ' 页 · ' + pct + '%';
    $('bookResume').hidden = false;
    window.clearTimeout(showResume._timer);
    showResume._timer = window.setTimeout(hideResume, 9000);
  }

  function hideResume() {
    $('bookResume').hidden = true;
  }

  function restore(saved) {
    if (!saved) return;
    maxPage = Math.max(1, Number(saved.maxPage) || Number(saved.page) || 1);
    var page = Number(saved.page) || 1;
    if (page > 1 && page <= totalPages) {
      currentPage = page;
      scrollToPage(page);
      renderProgress();
      renderAround();
      showResume(saved);
    }
  }

  async function restart() {
    var run = async function () {
      currentPage = 1;
      maxPage = 1;
      window.scrollTo(0, 0);
      hideResume();
      renderProgress();
      renderAround();
      if (col) {
        try { await col.save(buildPayload()); } catch (e) {}
      }
    };
    if (typeof showConfirm === 'function') {
      showConfirm({ title: '从头开始', message: '从头开始阅读？当前进度会清零。', confirmText: '从头开始', type: 'warning' })
        .then(function (ok) { if (ok) void run(); });
    } else if (window.confirm('从头开始阅读？当前进度会清零。')) {
      void run();
    }
  }

  // ── 缩放 ──
  function setZoom(mode, width) {
    zoomMode = mode;
    if (width) manualWidth = width;
    applyPageWidth();
    clearAllCanvases();
    renderAround();
    $('bookZoomFit').classList.toggle('is-active', mode === 'fit');
  }

  function zoomBy(factor) {
    var host = $('bookPages');
    var cur = parseFloat(host.style.getPropertyValue('--book-page-width')) || 760;
    setZoom('manual', Math.round(cur * factor));
  }

  // ── 登录 ──
  function openLoginModal() { window.openLoginModal(); }
  function closeLoginModal() {
    var modal = $('bookLoginModal');
    if (modal) modal.hidden = true;
  }

  function bindLogin() {
    var form = $('bookLoginForm');
    if (!form) return;
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var button = $('bookLoginSubmit');
      var errorEl = $('bookLoginError');
      var username = $('bookLoginUser').value.trim();
      var password = $('bookLoginPass').value;
      if (errorEl) errorEl.textContent = '';
      if (button) { button.disabled = true; button.textContent = '登录中…'; }
      try {
        var response = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ username: username, password: password })
        });
        var result = {};
        try { result = await response.json(); } catch (e) {}
        if (!response.ok || !result.token) throw new Error(result.error || '登录失败，请重试。');
        localStorage.setItem('sync_user', JSON.stringify({ id: result.userId, username: result.username, role: result.role || 'user' }));
        localStorage.setItem('sync_token', result.token);
        $('bookLoginPass').value = '';
        closeLoginModal();
        installAuthFetch();
        await loadStore();
        renderAuthState();
        var saved = await readSaved();
        if (saved) restore(saved);
        renderProgress();
        if (typeof showToast === 'function') showToast('登录成功，阅读进度已同步', 'success');
      } catch (error) {
        if (errorEl) errorEl.textContent = error.message || '登录失败，请检查连接。';
      } finally {
        if (button) { button.disabled = false; button.textContent = '登录'; }
      }
    });
    document.querySelectorAll('#bookLoginModal [data-book-close]').forEach(function (el) {
      el.addEventListener('click', closeLoginModal);
    });
  }

  // ── 侧栏（移动端） ──
  function openSidebar() { $('bookSidebar').classList.add('open'); }
  function closeSidebar() { $('bookSidebar').classList.remove('open'); }


  // ── 文字版（book/content.html：259 个 section，页码与 PDF 一致）──
  async function loadText() {
    if (textLoaded) return true;
    var host = $('bookText');
    if (!host) return false;
    try {
      var res = await fetch(TEXT_URL, { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      host.innerHTML = await res.text();
      textEls = Array.prototype.slice.call(host.querySelectorAll('section.bp'));
      textLoaded = true;
      return textEls.length > 0;
    } catch (error) {
      console.warn('[书] 文字版加载失败', error);
      host.innerHTML = '<div class="book-loading is-error"><span>文字版加载失败，请检查 book/content.html 是否存在。</span></div>';
      return false;
    }
  }

  function applyViewModeUI() {
    var isText = viewMode === 'text';
    var pagesHost = $('bookPages');
    var textHost = $('bookText');
    if (pagesHost) pagesHost.hidden = isText;
    if (textHost) textHost.hidden = !isText;
    var textBtn = $('bookViewText');
    var pdfBtn = $('bookViewPdf');
    if (textBtn) {
      textBtn.classList.toggle('is-active', isText);
      textBtn.setAttribute('aria-selected', isText ? 'true' : 'false');
    }
    if (pdfBtn) {
      pdfBtn.classList.toggle('is-active', !isText);
      pdfBtn.setAttribute('aria-selected', isText ? 'false' : 'true');
    }
    var zoom = document.querySelector('.book-zoom');
    if (zoom) zoom.style.display = isText ? 'none' : '';
    document.body.classList.toggle('book-mode-text', isText);
  }

  async function switchView(mode, opts) {
    if (mode !== 'text' && mode !== 'pdf') return;
    if (mode === viewMode) return;
    var keepPage = currentPage;
    if (mode === 'text') {
      var ok = await loadText();
      if (!ok) return;
    } else {
      var okPdf = await ensurePdf();
      if (!okPdf) return;
    }
    viewMode = mode;
    try { localStorage.setItem(VIEW_KEY, mode); } catch (e) {}
    applyViewModeUI();
    // 切模式后布局全变：先定页宽再测量，最后才滚动定位，
    // 否则「先滚到第 N 页、再改页宽」会让同一 scrollY 对应到别的页（实测 255 → 216）。
    requestAnimationFrame(function () {
      if (mode === 'pdf') applyPageWidth();
      measurePages();
      scrollToPage(keepPage);
      currentPage = keepPage;
      renderProgress();
      renderAround();
      setTimeout(function () {
        measurePages();
        // 图片/字体到位后高度可能微调：仍停在切换时那一页，不改用户的阅读位置
        if (currentPage === keepPage) scrollToPage(keepPage);
        renderProgress();
      }, 350);
    });
    if (!opts || !opts.silent) {
      if (typeof showToast === 'function') {
        showToast(mode === 'text' ? '已切到文字版（与原书页码一致）' : '已切回 PDF 原页', 'info');
      }
    }
  }

  // ── 启动 ──
  function bindCommonUI() {
    syncStickyTop();
    window.addEventListener('resize', syncStickyTop);
    $('bookTocToggle').addEventListener('click', openSidebar);
    $('bookTocClose').addEventListener('click', closeSidebar);
    $('bookTopBtn').addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
    $('bookRestart').addEventListener('click', restart);
    $('bookResumeTop').addEventListener('click', restart);
    $('bookResumeClose').addEventListener('click', hideResume);
    $('bookPrev').addEventListener('click', function () { stepPage(-1); });
    $('bookNext').addEventListener('click', function () { stepPage(1); });

    $('bookPageInput').addEventListener('change', function () {
      jumpToPage(this.value);
      this.blur();
    });
    $('bookPageInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { jumpToPage(this.value); this.blur(); }
    });
    $('bookSideJumpBtn').addEventListener('click', function () {
      var input = $('bookSidePageInput');
      if (input && input.value) {
        jumpToPage(input.value);
        input.value = '';
        closeSidebar();
      }
    });
    $('bookSidePageInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        $('bookSideJumpBtn').click();
      }
    });

    document.addEventListener('keydown', function (event) {
      var tag = (event.target && event.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (event.key === 'Escape') {
        closeLoginModal();
        closeSidebar();
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault();
        stepPage(-1);
      } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault();
        stepPage(1);
      }
    });

    var viewText = $('bookViewText');
    var viewPdf = $('bookViewPdf');
    if (viewText) viewText.addEventListener('click', function () { void switchView('text'); });
    if (viewPdf) viewPdf.addEventListener('click', function () { void switchView('pdf'); });

    window.addEventListener('scroll', function () {
      if (scrollTicking) return;
      scrollTicking = true;
      requestAnimationFrame(function () {
        scrollTicking = false;
        handleScroll();
      });
    }, { passive: true });

    window.addEventListener('resize', function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        measurePages();
        if (viewMode === 'pdf' && zoomMode === 'fit') {
          applyPageWidth();
          clearAllCanvases();
          renderAround();
        }
      }, 200);
    });

    window.addEventListener('pagehide', function () { void saveProgress(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') void saveProgress();
    });
  }

  async function finishBoot() {
    measurePages();
    await loadStore();
    var saved = await readSaved();
    if (saved) restore(saved);
    measurePages();
    renderProgress();
    renderAround();
  }

  async function boot() {
    installHeaderHooks();
    renderAuthState();

    // 目录（PDF 书签）：两种模式都用它做目录与标题
    try {
      var tocRes = await fetch(TOC_URL, { cache: 'no-cache' });
      if (tocRes.ok) {
        var tocData = await tocRes.json();
        toc = Array.isArray(tocData.toc) ? tocData.toc : [];
        totalPages = Number(tocData.totalPages) || 0;
      }
    } catch (e) { console.warn('[书] 目录加载失败', e); }

    // 默认进文字版（用户要的 HTML 版）；PDF 原页作为对照随时可切
    var savedView = 'text';
    try { savedView = localStorage.getItem(VIEW_KEY) || 'text'; } catch (e) {}
    // URL 参数 ?view=text|pdf 优先（便于分享/对照）；同时记住这次选择，
    // 否则刷新（URL 不再带参数）会退回上次记住的模式
    try {
      var q = new URLSearchParams(window.location.search).get('view');
      if (q === 'text' || q === 'pdf') {
        savedView = q;
        localStorage.setItem(VIEW_KEY, q);
      }
    } catch (e) {}

    bindCommonUI();

    if (savedView === 'text') {
      viewMode = 'text';
      var okText = await loadText();
      if (okText) {
        if (!totalPages) totalPages = textEls.length;
        $('bookTotalPages').textContent = totalPages;
        $('bookPageInput').max = totalPages;
        $('bookSidePageInput').max = totalPages;
        var loadingEl = $('bookLoading');
        if (loadingEl) loadingEl.remove();
        applyViewModeUI();
        renderToc();
        await finishBoot();
        return;
      }
      // 文字版加载失败：退回 PDF
      viewMode = 'pdf';
    }

    viewMode = 'pdf';
    applyViewModeUI();

    if (!(await ensurePdf())) return;
    await finishBoot();
  }

  // 按需加载 pdf.js 文档并建好页面占位（PDF 模式才需要）
  async function ensurePdf() {
    if (pdfDoc) return true;
    if (!window.pdfjsLib) {
      showLoadError('PDF 引擎加载失败，请刷新页面重试。');
      return false;
    }
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js?v=3.11.174';

    var loadingText = $('bookLoadingText');
    if (loadingText) loadingText.textContent = '正在加载 PDF（约 53 MB，首次打开稍慢）…';

    try {
      var task = window.pdfjsLib.getDocument({
        url: PDF_URL,
        cMapUrl: 'vendor/pdfjs/cmaps/',
        cMapPacked: true,
        // 53MB 扫描件：只按需取当前页附近的数据块，别一次性下完整本
        disableAutoFetch: true,
        disableStream: true,
        rangeChunkSize: 262144
      });
      task.onProgress = function (p) {
        if (!loadingText || !p || !p.total) return;
        loadingText.textContent = '正在加载 PDF… ' + Math.round((p.loaded / p.total) * 100) + '%';
      };
      pdfDoc = await task.promise;
    } catch (error) {
      showLoadError('PDF 加载失败：' + (error && error.message ? error.message : '未知错误') + '，请刷新重试。');
      return false;
    }

    if (!totalPages) totalPages = pdfDoc.numPages;
    $('bookTotalPages').textContent = totalPages;
    $('bookPageInput').max = totalPages;
    $('bookSidePageInput').max = totalPages;

    if (!pageEls.length) buildPlaceholders();
    var loadingEl = $('bookLoading');
    if (loadingEl) loadingEl.remove();
    $('bookPages').hidden = false;
    applyPageWidth();
    if (!tocRendered) renderToc();
    if (!zoomBound) {
      zoomBound = true;
      $('bookZoomIn').addEventListener('click', function () { zoomBy(1.15); });
      $('bookZoomOut').addEventListener('click', function () { zoomBy(1 / 1.15); });
      $('bookZoomFit').addEventListener('click', function () { setZoom('fit'); });
    }
    return true;
  }

  function showLoadError(message) {
    var loading = $('bookLoading');
    if (!loading) return;
    loading.classList.add('is-error');
    loading.innerHTML = '<span>' + escapeHtml(message) + '</span>';
  }

  bindLogin();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
