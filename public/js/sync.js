/**
 * 数据同步模块 - 连接后端服务器实现多设备同步
 * 
 * 字段映射说明：
 * 前端字段 -> 后端字段
 * date -> open_date
 * exitDate -> close_date  
 * symbol -> symbol
 * buyType -> type
 * dir -> direction
 * entry -> entry_price
 * stop -> stop_loss
 * target -> take_profit
 * posSize -> position_size
 * actualLots -> actual_lots
 * riskAmount -> r_amount
 * exit -> close_price
 * pnl -> pnl_amount
 * pnlR -> pnl_r
 * status -> status
 * note -> notes
 */

const SYNC_CONFIG = {
  // 服务器地址 - 使用当前页面的域名，避免CORS错误
  serverUrl: localStorage.getItem('sync_server_url') || window.location.origin,
  // 同步间隔（毫秒）— P2-实时同步：5s 轮询，编辑后 < 1s 上传，跨设备 < 5s 可见
  syncInterval: 5000,
  // 自动同步开关（默认开启）
  autoSync: localStorage.getItem('sync_auto') !== 'false'
};

let currentUser = null;
let syncTimer = null;

// P2-实时同步：防止 syncToServer/syncFromServer 与 setInterval tick 重叠
// 短间隔（5s）+ 防抖（200ms）下，编辑触发的 push 与轮询可能撞车
let _syncInFlight = false;

// P2-实时同步：失败时的指数退避（1s, 2s, 4s, 8s, 16s, 30s 封顶）
let _syncRetryDelay = 0;
let _syncRetryTimer = null;

// P0-1: JWT token 管理（与 currentUser 一起持久化在 localStorage，刷新页面保持登录态）
function getToken() {
  try { return localStorage.getItem('sync_token') || null; } catch(e) { return null; }
}
function setToken(token) {
  try {
    if (token) localStorage.setItem('sync_token', token);
    else localStorage.removeItem('sync_token');
  } catch(e) {}
}
function clearToken() { setToken(null); }

// 账号切换广播：登录/注册/退出/登录态失效后通知其他模块（壁纸等按账号隔离的功能据此换作用域）
function notifyUserChange() {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      var evt;
      if (typeof CustomEvent === 'function') {
        evt = new CustomEvent('app-user-change', { detail: { user: currentUser } });
      } else {
        evt = document.createEvent('Event');
        evt.initEvent('app-user-change', false, false);
      }
      window.dispatchEvent(evt);
    }
  } catch (e) { /* 广播失败不影响登录流程 */ }
}

// P0-1: 统一的鉴权 fetch 包装 —— 自动注入 Authorization 头 + 处理 401 失效
// 用法：authFetch(url, options) 等价于 fetch(url, options)，但自动带 token
async function authFetch(url, options) {
  options = options || {};
  // 复制 headers 避免修改调用方对象
  var headers = Object.assign({}, options.headers || {});
  var token = getToken();
  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  // 默认 JSON content-type（除非已是 FormData 等特殊情况）
  if (!headers['Content-Type'] && options.body && typeof options.body === 'string') {
    headers['Content-Type'] = 'application/json';
  }
  options.headers = headers;
  var res = await fetch(url, options);
  // 401 失效：清 token + 提示登录态失效（避免后续请求连环失败）
  if (res.status === 401 && getToken()) {
    clearToken();
    showSyncStatus('登录态已过期，请重新登录', 'error');
    if (typeof currentUser !== 'undefined' && currentUser) {
      currentUser = null;
      try { localStorage.removeItem('sync_user'); } catch(e) {}
      stopAutoSync();
      if (typeof updateHeaderSyncUI === 'function') updateHeaderSyncUI();
      notifyUserChange();
    }
  }
  return res;
}

// 上次同步成功的时间戳（毫秒）
let lastSyncTime = null;
try {
  var storedSyncTime = localStorage.getItem('last_sync_time');
  if (storedSyncTime) lastSyncTime = parseInt(storedSyncTime) || null;
} catch(e) {}

// 服务端数据版本号：上次成功 pull 时 GET /api/sync/:userId 返回的 version。
// 自动同步轮询带上它（?since=），服务端数据没变就回 304，省掉整份 JSON 下载。
let _serverVersion = null;
let _serverVersionUser = null;

function _versionKey(userId) {
  return 'sync_server_version::' + String(userId || '');
}

function _loadServerVersion(userId) {
  if (_serverVersionUser === String(userId)) return _serverVersion;
  var v = null;
  try { v = localStorage.getItem(_versionKey(userId)) || null; } catch (e) {}
  _serverVersion = v;
  _serverVersionUser = String(userId);
  return v;
}

function _saveServerVersion(userId, version) {
  _serverVersion = version || null;
  _serverVersionUser = String(userId);
  try {
    if (version) localStorage.setItem(_versionKey(userId), String(version));
    else localStorage.removeItem(_versionKey(userId));
  } catch (e) {}
}

// 清掉当前用户的版本缓存（清空服务器数据 / 清空交易 / 清空资金后调用）
function _invalidateServerVersion() {
  var u = getCurrentUser();
  if (u) _saveServerVersion(u.id, null);
  else { _serverVersion = null; _serverVersionUser = null; }
}

// 该用户在本浏览器是否已经完成过一次「首轮同步」（推 + 拉）。
// 首次同步必须先推后拉（保留旧行为：本地离线编辑不被服务端旧数据覆盖）；
// 之后轮询只拉不推，除非本地真的有脏数据。
function _hasBootstrapped(userId) {
  try { return localStorage.getItem('sync_bootstrapped::' + String(userId || '')) === '1'; }
  catch (e) { return false; }
}

function _markBootstrapped(userId) {
  try { localStorage.setItem('sync_bootstrapped::' + String(userId || ''), '1'); } catch (e) {}
}

// 同步状态指示器状态：idle | syncing | success | error | offline
function setSyncIndicatorState(state, message) {
  var indicator = document.getElementById('syncIndicator');
  if (!indicator) return;
  indicator.classList.remove('sync-indicator-idle', 'sync-indicator-syncing', 'sync-indicator-success', 'sync-indicator-error', 'sync-indicator-offline');
  var stateClass = 'sync-indicator-' + state;
  indicator.classList.add(stateClass);
  // 更新 tooltip 文字
  indicator.setAttribute('title', message || buildSyncTooltip());
}

// 构建同步 tooltip 文字（包含上次同步时间）
function buildSyncTooltip() {
  if (!lastSyncTime) return '从未同步';
  var diff = Date.now() - lastSyncTime;
  var txt;
  if (diff < 60 * 1000) {
    txt = Math.max(1, Math.floor(diff / 1000)) + ' 秒前同步';
  } else if (diff < 60 * 60 * 1000) {
    txt = Math.floor(diff / 60000) + ' 分钟前同步';
  } else if (diff < 24 * 60 * 60 * 1000) {
    txt = Math.floor(diff / 3600000) + ' 小时前同步';
  } else {
    var d = new Date(lastSyncTime);
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    var dateStr = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh + ':' + mm;
    txt = '上次同步：' + dateStr;
  }
  return txt;
}

// 记录同步成功时间
function recordSyncSuccess() {
  lastSyncTime = Date.now();
  try { localStorage.setItem('last_sync_time', String(lastSyncTime)); } catch(e) {}
}

// 更新指示器 tooltip（用于定时刷新相对时间）
function refreshSyncIndicatorTooltip() {
  var indicator = document.getElementById('syncIndicator');
  if (!indicator) return;
  // 仅在非"同步中"状态刷新相对时间
  if (indicator.classList.contains('sync-indicator-syncing')) return;
  indicator.setAttribute('title', buildSyncTooltip());
}

// 已删除记录的ID列表（用于同步删除操作）
// ★ 必须容错：这三行在模块顶层执行，localStorage 内容一旦损坏（非 JSON），
//   整个 sync.js 会加载失败，导致登录/同步/authFetch 全部不可用。
function safeParseArray(key) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return [];
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.warn('[sync] ' + key + ' 内容损坏，已重置为空数组:', e.message);
    try { localStorage.removeItem(key); } catch (e2) {}
    return [];
  }
}

let pendingDeletedTrades = safeParseArray('pending_deleted_trades');
let pendingDeletedDeposits = safeParseArray('pending_deleted_deposits');
let pendingDeletedWithdrawals = safeParseArray('pending_deleted_withdrawals');

// ===== 用户认证 =====

function setServerUrl(url) {
  SYNC_CONFIG.serverUrl = url.replace(/\/$/, '');
  localStorage.setItem('sync_server_url', SYNC_CONFIG.serverUrl);
}

function getServerUrl() {
  return SYNC_CONFIG.serverUrl;
}

async function register(username, password) {
  try {
    console.log('[sync] 尝试注册:', SYNC_CONFIG.serverUrl + '/api/register', '用户:', username);
    var regUrl = SYNC_CONFIG.serverUrl + '/api/register';
    // P0-1: register 端点本身不需要 token，但走 authFetch 以统一错误处理
    const res = await fetch(regUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    // 先用 text() 安全读取，避免 json() 解析非 JSON 内容报错
    var rawText = '';
    try {
      rawText = await res.text();
    } catch(e) {
      throw new Error('无法读取服务器响应: ' + e.message);
    }

    // 安全解析 JSON
    var data;
    try {
      data = JSON.parse(rawText);
    } catch(parseErr) {
      throw new Error('服务器返回异常（HTTP ' + res.status + '）: ' + rawText.substring(0, 150));
    }

    if (!res.ok) throw new Error(data.error || '注册失败（' + res.status + '）');
    currentUser = { id: data.userId, username: data.username, role: data.role || 'user' };
    localStorage.setItem('sync_user', JSON.stringify(currentUser));
    // P0-1: 保存服务端签发的 JWT token
    if (data.token) setToken(data.token);
    // 注册成功后通知 DataStore
    if (typeof DataStore !== 'undefined') DataStore.onLogin();
    notifyUserChange();
    return data;
  } catch (err) {
    console.error('注册失败:', err);
    throw err;
  }
}

async function login(username, password) {
  try {
    var loginUrl = `${SYNC_CONFIG.serverUrl}/api/login`;
    console.log('[sync] 尝试登录:', loginUrl, '用户:', username);
    const res = await fetch(loginUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    console.log('[sync] 登录响应状态:', res.status, 'Content-Type:', res.headers.get('content-type'));

    // 先用 text() 安全读取，避免 json() 解析非 JSON 内容报错
    var rawText = '';
    try {
      rawText = await res.text();
    } catch(e) {
      throw new Error('无法读取服务器响应: ' + e.message);
    }
    console.log('[sync] 原始响应内容(前200字):', rawText.substring(0, 200));

    // 检查是否为 JSON
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      throw new Error('服务器返回异常（HTTP ' + res.status + '）：\n' +
        rawText.substring(0, 150) +
        '\n\n请检查：\n1. 服务器地址 "' + SYNC_CONFIG.serverUrl + '" 是否正确？\n2. 服务器是否已启动？（运行 node server/server.js）');
    }

    // 安全解析 JSON
    var data;
    try {
      data = JSON.parse(rawText);
    } catch(parseErr) {
      throw new Error('服务器返回的JSON格式有误: ' + rawText.substring(0, 100));
    }
    if (!res.ok) throw new Error(data.error || '登录失败（' + res.status + '）');
    currentUser = { id: data.userId, username: data.username, role: data.role || 'user' };
    localStorage.setItem('sync_user', JSON.stringify(currentUser));
    // P0-1: 保存服务端签发的 JWT token
    if (data.token) setToken(data.token);
    // 登录成功后通知 DataStore 拉取用户数据
    if (typeof DataStore !== 'undefined') DataStore.onLogin();
    notifyUserChange();
    return data;
  } catch (err) {
    console.error('登录失败:', err);
    throw err;
  }
}

function logout() {
  currentUser = null;
  localStorage.removeItem('sync_user');
  // P0-1: 退出登录时清除 token
  clearToken();
  // 通知服务器清除会话 Cookie，否则退出后内嵌的研报库仍可凭旧 Cookie 访问
  try {
    fetch((SYNC_CONFIG.serverUrl || '') + '/api/logout', {
      method: 'POST',
      credentials: 'same-origin'
    }).catch(function() { /* 失败不影响本地登出 */ });
  } catch (e) { /* 忽略 */ }
  // 通知 DataStore 停止同步（保留本地缓存）
  if (typeof DataStore !== 'undefined') DataStore.onLogout();
  stopAutoSync();
  notifyUserChange();
}

function getCurrentUser() {
  if (!currentUser) {
    try {
      const saved = localStorage.getItem('sync_user');
      if (saved) currentUser = JSON.parse(saved);
    } catch (e) {
      console.warn('[sync] sync_user 内容损坏，已清除:', e.message);
      try { localStorage.removeItem('sync_user'); } catch (e2) {}
      currentUser = null;
    }
  }
  return currentUser;
}

function isLoggedIn() {
  return !!getCurrentUser();
}

// ===== 字段转换函数 =====

// 前端交易记录 -> 后端格式
function tradeToServerFormat(trade) {
  return {
    id: String(trade.id),
    openDate: trade.date || '',
    closeDate: trade.exitDate || '',
    symbol: trade.symbol || '',
    type: trade.buyType || '',
    direction: trade.dir || '多',
    entryPrice: parseFloat(trade.entry) || 0,
    stopLoss: parseFloat(trade.stop) || 0,
    breakEvenPrice: parseFloat(trade.breakEvenPrice) || 0,
    takeProfit: parseFloat(trade.target) || 0,
    stopDistancePct: 0, // 计算字段
    tpDistancePct: 0,   // 计算字段
    positionSize: parseFloat(trade.posSize) || 0,
    actualLots: parseFloat(trade.actualLots) || 0,
    actualAmount: parseFloat(trade.posSize) || 0,
    rAmount: parseFloat(trade.riskAmount) || 0,
    closePrice: parseFloat(trade.exit) || 0,
    exitType: trade.exitType || '',
    pnlAmount: parseFloat(trade.pnl) || 0,
    pnlR: parseFloat(trade.pnlR) || 0,
    holdDays: 0,
    status: trade.status || 'open',
    notes: trade.note || ''
  };
}

// 后端格式 -> 前端交易记录
// ★ 数值字段用 numOrEmpty 而不是 `|| ''`：
//   价格/盈亏真实为 0（如平局单 pnl=0）时，`0 || ''` 会变成空串，
//   导致 0 与"未填写"无法区分，往返同步后数据显示异常。
function numOrEmpty(v) {
  if (v === null || v === undefined || v === '') return '';
  return v;
}

function tradeFromServerFormat(t) {
  return {
    id: t.id,
    date: t.open_date || '',
    exitDate: t.close_date || '',
    symbol: t.symbol || '',
    buyType: t.type || '',
    dir: t.direction || '多',
    entry: numOrEmpty(t.entry_price),
    stop: numOrEmpty(t.stop_loss),
    breakEvenPrice: numOrEmpty(t.break_even_price),
    target: numOrEmpty(t.take_profit),
    posSize: numOrEmpty(t.position_size),
    actualLots: numOrEmpty(t.actual_lots),
    riskAmount: numOrEmpty(t.r_amount),
    exit: numOrEmpty(t.close_price),
    exitType: t.exit_type || '',
    pnl: numOrEmpty(t.pnl_amount),
    pnlR: numOrEmpty(t.pnl_r),
    status: t.status || 'open',
    note: t.notes || '',
    followedPlan: '是',
    openTime: new Date().toISOString()
  };
}

// ===== 数据同步 =====

// 从当前页面的 DOM 读账户参数。页面没有这些输入框（如 diary2 / backtest）时返回 null。
// ★ 不能像以前那样「读不到就用默认值」——那会把服务器上的真实设置覆盖成 100000/1/1000/0.03。
function readSettingsFromDom() {
  var initEl = document.getElementById('initCapital');
  var riskEl = document.getElementById('riskPct');
  var maxEl = document.getElementById('maxRisk');
  var feeEl = document.getElementById('feeRate');
  if (!initEl || !riskEl || !maxEl || !feeEl) return null;
  return {
    initCapital: parseFloat(initEl.value) || 100000,
    riskPct: parseFloat(riskEl.value) || 1,
    maxRisk: parseFloat(maxEl.value) || 1000,
    feeRate: parseFloat(feeEl.value) || 0.03
  };
}

async function syncToServer() {
  const user = getCurrentUser();
  if (!user) {
    console.log('未登录，跳过同步');
    return;
  }
  
  try {
    // 转换交易记录格式
    const tradesForServer = (trades || []).map(tradeToServerFormat);
    
    // 转换入金记录
    const depositsForServer = (deposits || []).map(d => ({
      id: d.id ? String(d.id) : undefined,
      amount: parseFloat(d.amount) || 0,
      date: d.date || ''
    }));
    
    // 转换出金记录
    const withdrawalsForServer = (withdrawals || []).map(w => ({
      id: w.id ? String(w.id) : undefined,
      amount: parseFloat(w.amount) || 0,
      date: w.date || ''
    }));
    
    // 获取设置：只在当前页面确实有这些输入框时才带 settings。
    // ★ diary2 等页面没有 #initCapital 等元素，旧代码会拿默认值（100000/1/1000/0.03）
    //   当作"当前设置"上传，把服务器上的真实设置覆盖掉。
    const settings = readSettingsFromDom();
    
    const localData = {
      trades: tradesForServer,
      deposits: depositsForServer,
      withdrawals: withdrawalsForServer,
      settings: settings || undefined,
      // 发送待删除的记录ID
      deletedTradeIds: pendingDeletedTrades,
      deletedDepositIds: pendingDeletedDeposits,
      deletedWithdrawalIds: pendingDeletedWithdrawals
    };
    
    // ★ 以前这里每 5 秒 console.log 整份数据对象；DevTools 打开时还会持有引用。
    //   只打一行摘要，够排障、不拖内存。
    console.log('[sync] 上传摘要:', 'trades=' + localData.trades.length,
      'deposits=' + localData.deposits.length, 'withdrawals=' + localData.withdrawals.length,
      'settings=' + (settings ? 'yes' : 'no'));
    
    // 上传到服务器
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/sync/${user.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(localData)
    });
    
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error);
    }

    // 上传成功：服务器数据已变，清掉版本缓存，下一轮 pull 一定拿最新
    _invalidateServerVersion();
    _markBootstrapped(user.id);
    
    // 同步成功后清空待删除列表
    pendingDeletedTrades = [];
    pendingDeletedDeposits = [];
    pendingDeletedWithdrawals = [];
    localStorage.setItem('pending_deleted_trades', '[]');
    localStorage.setItem('pending_deleted_deposits', '[]');
    localStorage.setItem('pending_deleted_withdrawals', '[]');
    
    console.log('同步到服务器成功');
    recordSyncSuccess();
    setSyncIndicatorState('success', buildSyncTooltip());
    showSyncStatus('已同步到服务器', 'success');
    return true;
  } catch (err) {
    console.error('同步到服务器失败:', err);
    setSyncIndicatorState('error', '同步失败：' + err.message);
    showSyncStatus('同步失败: ' + err.message, 'error');
    return false;
  }
}

async function syncFromServer() {
  const user = getCurrentUser();
  if (!user) {
    console.log('未登录，跳过同步');
    return;
  }
  
  try {
    // 带上已知版本号：服务端数据没变时回 304，省掉整份数据下载与下面的整表重写
    var ver = _loadServerVersion(user.id);
    var url = `${SYNC_CONFIG.serverUrl}/api/sync/${user.id}` + (ver ? '?since=' + encodeURIComponent(ver) : '');
    const res = await authFetch(url);
    if (res.status === 304) {
      console.log('[sync] 服务端数据未变化（304），跳过覆盖');
      recordSyncSuccess();
      setSyncIndicatorState('success', buildSyncTooltip());
      return true;
    }
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error);
    }
    
    const serverData = await res.json();
    if (serverData && serverData.version) _saveServerVersion(user.id, serverData.version);
    console.log('[sync] 从服务器获取的数据: trades=' + ((serverData.trades || []).length) +
      ' deposits=' + ((serverData.deposits || []).length) +
      ' withdrawals=' + ((serverData.withdrawals || []).length) +
      ' version=' + (serverData.version || '-'));
    
    // 转换并更新交易记录
    // ★ 防误清：只接受数组。服务端查询出错现在会回 500（不会再 200 + 空数组），
    //   客户端在 !res.ok 处已提前 return；这里再挡一层非数组的畸形响应。
    //   空数组是合法状态（另一台设备清空过全部交易），不能当成错误跳过。
    if (Array.isArray(serverData.trades)) {
      trades = serverData.trades.map(tradeFromServerFormat);
      await saveAll();
    }
    
    // 转换并更新入金记录
    if (Array.isArray(serverData.deposits)) {
      deposits = serverData.deposits.map(d => ({
        id: d.id,
        amount: d.amount,
        date: d.date
      }));
      saveFunds();
    }
    
    // 转换并更新出金记录
    if (Array.isArray(serverData.withdrawals)) {
      withdrawals = serverData.withdrawals.map(w => ({
        id: w.id,
        amount: w.amount,
        date: w.date
      }));
      saveFunds();
    }
    
    // 更新设置
    // ★ 只回填到 DOM 并写本地（persistAccountParamsLocally），不再调 saveAccountParams()：
    //   saveAccountParams 会 scheduleAccountSync() → 500ms 后再次全量 POST，
    //   等于每次轮询多推一遍整张交易表。另外非 index 页面没有这些输入框，直接跳过。
    if (serverData.settings) {
      var initEl = document.getElementById('initCapital');
      var riskEl = document.getElementById('riskPct');
      var maxEl = document.getElementById('maxRisk');
      var feeEl = document.getElementById('feeRate');
      if (initEl) initEl.value = serverData.settings.init_capital;
      if (riskEl) riskEl.value = serverData.settings.risk_pct;
      if (maxEl) maxEl.value = serverData.settings.max_risk;
      if (feeEl) feeEl.value = serverData.settings.fee_rate;
      if (typeof persistAccountParamsLocally === 'function') {
        persistAccountParamsLocally();
      }
    }
    
    // 刷新界面
    updateAll();
    
    console.log('从服务器同步成功');
    recordSyncSuccess();
    setSyncIndicatorState('success', buildSyncTooltip());
    showSyncStatus('已从服务器同步 ' + (serverData.trades?.length || 0) + ' 条交易', 'success');
    return true;
  } catch (err) {
    console.error('从服务器同步失败:', err);
    setSyncIndicatorState('error', '同步失败：' + err.message);
    showSyncStatus('同步失败: ' + err.message, 'error');
    return false;
  }
}

async function fullSync() {
  showSyncStatus('正在同步...', 'info');
  setSyncIndicatorState('syncing', '正在同步...');

  // 先上传到服务器
  const uploadOk = await syncToServer();
  if (!uploadOk) {
    setSyncIndicatorState('error', '同步失败');
    return false;
  }

  // 再从服务器下载
  const downloadOk = await syncFromServer();
  if (!downloadOk) {
    setSyncIndicatorState('error', '同步失败');
  }
  return downloadOk;
}

// ===== 自动同步 =====

// P2-实时同步：执行一次完整的 push+pull 同步（带守卫和退避）
async function _doSyncTick() {
  if (!getCurrentUser() || _syncInFlight) return false;
  _syncInFlight = true;
  setSyncIndicatorState('syncing', '正在同步...');
  let ok = true;
  try {
    // 1. 只有本地真的有脏数据时才 push。
    // ★ 旧代码每 5 秒无条件 POST 整张交易表；而正常情况下 dirtyTradeIds 为空，
    //   这次上传纯属浪费。有脏数据 / 待删除时才走 syncToServer。
    // ★ syncToServer 失败时是 return false（不抛异常），必须检查返回值，
    //   否则 ok 恒为 true、退避重试永远不会触发。
    var dirty = (typeof hasUnsyncedChanges === 'function' && hasUnsyncedChanges());
    // ★ 本浏览器还没完成过首轮同步（刚刷新页面 / 换设备）时也先推一次：
    //   旧行为是「每轮先推再拉」= 本地覆盖服务端；这里只保留首轮推送，
    //   避免离线编辑后刷新页面被服务端旧数据覆盖，之后轮询不再无条件推。
    var firstPull = !_hasBootstrapped(getCurrentUser().id);
    if (dirty || firstPull) {
      const pushOk = await syncToServer();
      if (pushOk === false) {
        ok = false;
        _scheduleSyncRetry();
        return ok;
      }
    }
    // 2. 拉取服务器最新（但避免覆盖未同步的本地编辑）
    if (dirty) {
      console.log('[sync] 本地有未同步变更，跳过 pull');
    } else {
      const pullOk = await syncFromServer();
      if (pullOk === false) {
        ok = false;
        _scheduleSyncRetry();
        return ok;
      }
    }
    _resetSyncRetry();
  } catch (e) {
    console.error('[sync] 同步异常:', e);
    ok = false;
    _scheduleSyncRetry();
  } finally {
    _syncInFlight = false;
  }
  return ok;
}

// P2-实时同步：失败后按指数退避安排重试
function _scheduleSyncRetry() {
  if (_syncRetryTimer) return; // 已有重试在排队
  if (_syncRetryDelay === 0) _syncRetryDelay = 1000;
  else _syncRetryDelay = Math.min(_syncRetryDelay * 2, 30000);
  console.log('[sync] 同步失败，' + (_syncRetryDelay / 1000) + 's 后重试');
  _syncRetryTimer = setTimeout(function() {
    _syncRetryTimer = null;
    _doSyncTick();
  }, _syncRetryDelay);
}

function _resetSyncRetry() {
  _syncRetryDelay = 0;
  if (_syncRetryTimer) {
    clearTimeout(_syncRetryTimer);
    _syncRetryTimer = null;
  }
}

function startAutoSync() {
  if (syncTimer) clearInterval(syncTimer);
  SYNC_CONFIG.autoSync = true;
  localStorage.setItem('sync_auto', 'true');
  _resetSyncRetry();

  // P2-实时同步：每次 tick 执行 push+pull，而非仅 push
  // 这是跨设备同步的核心 — 之前只 push，B 电脑永远拿不到 A 的更新
  syncTimer = setInterval(_doSyncTick, SYNC_CONFIG.syncInterval);

  console.log('自动同步已启动，间隔 ' + (SYNC_CONFIG.syncInterval / 1000) + 's');
}

function stopAutoSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  SYNC_CONFIG.autoSync = false;
  localStorage.setItem('sync_auto', 'false');
  _resetSyncRetry();
  console.log('自动同步已停止');
}

function toggleAutoSync() {
  if (SYNC_CONFIG.autoSync) {
    stopAutoSync();
  } else {
    startAutoSync();
  }
  return SYNC_CONFIG.autoSync;
}

// ===== 单条数据操作 =====

async function addTradeToServer(trade) {
  const user = getCurrentUser();
  if (!user) return;
  
  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/trades/${user.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tradeToServerFormat(trade))
    });
    return res.ok;
  } catch (err) {
    console.error('保存交易到服务器失败:', err);
    return false;
  }
}

async function deleteTradeFromServer(tradeId) {
  const user = getCurrentUser();
  if (!user) return false;
  
  // 添加到待删除列表（用于下次同步时确保删除）
  const idStr = String(tradeId);
  if (pendingDeletedTrades.indexOf(idStr) === -1) {
    pendingDeletedTrades.push(idStr);
    localStorage.setItem('pending_deleted_trades', JSON.stringify(pendingDeletedTrades));
  }
  
  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/trades/${user.id}/${tradeId}`, {
      method: 'DELETE'
    });
    
    if (res.ok) {
      // 删除成功后从待删除列表移除
      pendingDeletedTrades = pendingDeletedTrades.filter(id => id !== idStr);
      localStorage.setItem('pending_deleted_trades', JSON.stringify(pendingDeletedTrades));
    }
    
    return res.ok;
  } catch (err) {
    console.error('删除服务器交易失败:', err);
    // 即使API调用失败，ID仍在待删除列表中，下次同步时会处理
    return false;
  }
}

// 清空服务器上的所有数据
async function clearServerData() {
  const user = getCurrentUser();
  if (!user) {
    console.log('未登录，跳过清空服务器');
    return;
  }

  try {
    // 调用服务器 API 清空用户的所有交易数据
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/clear/${user.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' }
    });

    if (res.ok) {
      console.log('服务器数据已清空');
      showSyncStatus('已清空服务器数据', 'success');
      // 清除同步状态
      lastSyncTime = null;
      try { localStorage.removeItem('last_sync_time'); } catch(e) {}
      _invalidateServerVersion();
      setSyncIndicatorState('idle', '从未同步');
    } else {
      const err = await res.json();
      throw new Error(err.error || '清空失败');
    }

    return true;
  } catch (err) {
    console.error('清空服务器数据失败:', err);
    showSyncStatus('清空服务器失败: ' + err.message, 'error');
    return false;
  }
}

// 只清空服务器上的交易记录（不影响入金出金、复盘、纪律等）
// 用于「清空交易」按钮的精准清空，避免误删其他数据
async function clearServerTradesData() {
  const user = getCurrentUser();
  if (!user) {
    console.log('未登录，跳过清空服务器交易');
    return false;
  }

  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/clear-trades/${user.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' }
    });
    if (!res.ok) {
      const err = await res.json().catch(function() { return {}; });
      throw new Error(err.error || ('HTTP ' + res.status));
    }
    console.log('服务器交易记录已清空');
    _invalidateServerVersion();
    showSyncStatus('已清空服务器交易记录', 'success');
    return true;
  } catch (err) {
    console.error('清空服务器交易记录失败:', err);
    showSyncStatus('清空服务器交易失败: ' + err.message, 'error');
    return false;
  }
}

// 只清空服务器上的资金记录（入金 + 出金）
// 用于「清空资金」按钮的精准清空
async function clearServerFundsData() {
  const user = getCurrentUser();
  if (!user) {
    console.log('未登录，跳过清空服务器资金');
    return false;
  }

  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/clear-funds/${user.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' }
    });
    if (!res.ok) {
      const err = await res.json().catch(function() { return {}; });
      throw new Error(err.error || ('HTTP ' + res.status));
    }
    console.log('服务器资金记录已清空');
    _invalidateServerVersion();
    showSyncStatus('已清空服务器资金记录', 'success');
    return true;
  } catch (err) {
    console.error('清空服务器资金记录失败:', err);
    showSyncStatus('清空服务器资金失败: ' + err.message, 'error');
    return false;
  }
}

async function addDepositToServer(amount, date) {
  const user = getCurrentUser();
  if (!user) return;
  
  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/deposits/${user.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, date })
    });
    return res.ok;
  } catch (err) {
    console.error('保存入金到服务器失败:', err);
    return false;
  }
}

async function addWithdrawalToServer(amount, date) {
  const user = getCurrentUser();
  if (!user) return;
  
  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/withdrawals/${user.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, date })
    });
    return res.ok;
  } catch (err) {
    console.error('保存出金到服务器失败:', err);
    return false;
  }
}

async function saveSettingsToServer() {
  const user = getCurrentUser();
  if (!user) return;
  
  const settings = {
    initCapital: parseFloat(document.getElementById('initCapital')?.value) || 100000,
    riskPct: parseFloat(document.getElementById('riskPct')?.value) || 1,
    maxRisk: parseFloat(document.getElementById('maxRisk')?.value) || 1000,
    feeRate: parseFloat(document.getElementById('feeRate')?.value) || 0.03
  };
  
  try {
    const res = await authFetch(`${SYNC_CONFIG.serverUrl}/api/settings/${user.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    });
    return res.ok;
  } catch (err) {
    console.error('保存设置到服务器失败:', err);
    return false;
  }
}

// ===== UI 辅助 =====

function showSyncStatus(message, type) {
  const statusEl = document.getElementById('syncStatus');
  if (!statusEl) return;

  statusEl.textContent = message;
  // ★ 类名必须用 sync-status-inline：CSS 只定义了它及其 success/error/info 变体
  //   （main.css:309-336），此前写的 'sync-status' 不存在 → 提示变成无样式裸文本
  statusEl.className = 'sync-status-inline ' + type;

  setTimeout(() => {
    statusEl.textContent = '';
    statusEl.className = 'sync-status-inline';
  }, 3000);
}

function updateSyncUI() {
  const user = getCurrentUser();
  const loginSection = document.getElementById('syncLoginSection');
  const userSection = document.getElementById('syncUserSection');
  const serverUrlInput = document.getElementById('syncServerUrl');
  
  if (serverUrlInput) serverUrlInput.value = getServerUrl();
  
  if (user) {
    if (loginSection) loginSection.style.display = 'none';
    if (userSection) {
      userSection.style.display = 'block';
      document.getElementById('syncUsername').textContent = user.username;
    }
  } else {
    if (loginSection) loginSection.style.display = 'block';
    if (userSection) userSection.style.display = 'none';
  }
}

// ===== 初始化 =====

function initSync() {
  // 恢复登录状态
  getCurrentUser();

  // 如果设置了自动同步，启动它
  if (SYNC_CONFIG.autoSync && currentUser) {
    startAutoSync();
  }

  // 页面加载时如果已登录，通知 DataStore 拉取用户数据
  if (currentUser && typeof DataStore !== 'undefined') {
    DataStore.onLogin();
  }

  // P2-实时同步：窗口重新获得焦点时拉取最新数据
  // 多设备场景：A 编辑后切到 B 标签页，无需等 5s 轮询即可看到
  window.addEventListener('focus', function() {
    if (!getCurrentUser() || _syncInFlight) return;
    // DataStore 也同步拉取
    if (typeof DataStore !== 'undefined') DataStore.syncAll();
    if (typeof hasUnsyncedChanges === 'function' && hasUnsyncedChanges()) {
      console.log('[sync] focus 拉取跳过：本地有未同步变更');
      return;
    }
    console.log('[sync] focus 触发拉取');
    _syncInFlight = true;
    syncFromServer().finally(function() { _syncInFlight = false; });
  });

  console.log('同步模块已初始化');
}

// P1-1: 检测本地是否有未同步到服务器的变更
// 用于退出登录前的兜底同步判断，避免脏数据丢失
// P2-实时同步：扩展覆盖 funds（pendingDeletedDeposits/Withdrawals）
// dirtyTradeIds / pendingDeletedTradeIds 定义在 storage.js（全局作用域，可直接读取）
function hasUnsyncedChanges() {
  try {
    if (typeof dirtyTradeIds !== 'undefined' && Object.keys(dirtyTradeIds).length > 0) {
      return true;
    }
    if (typeof pendingDeletedTradeIds !== 'undefined' && pendingDeletedTradeIds.length > 0) {
      return true;
    }
    // P2-实时同步：资金记录的删除也算未同步
    if (typeof pendingDeletedDeposits !== 'undefined' && pendingDeletedDeposits.length > 0) {
      return true;
    }
    if (typeof pendingDeletedWithdrawals !== 'undefined' && pendingDeletedWithdrawals.length > 0) {
      return true;
    }
  } catch (e) {
    console.warn('检测未同步变更出错:', e);
  }
  return false;
}

// 导出函数
window.syncModule = {
  setServerUrl,
  getServerUrl,
  register,
  login,
  logout,
  isLoggedIn,
  getCurrentUser,
  syncToServer,
  syncFromServer,
  fullSync,
  startAutoSync,
  stopAutoSync,
  toggleAutoSync,
  clearServerData,
  addTradeToServer,
  deleteTradeFromServer,
  addDepositToServer,
  addWithdrawalToServer,
  saveSettingsToServer,
  showSyncStatus,
  updateSyncUI,
  initSync,
  setSyncIndicatorState,
  buildSyncTooltip,
  refreshSyncIndicatorTooltip,
  getLastSyncTime: function() { return lastSyncTime; },
  // P1-1: 检测本地是否有未同步变更（用于退出登录前的兜底同步判断）
  hasUnsyncedChanges: hasUnsyncedChanges,
  // P0-1: 暴露 token 工具与 authFetch 供 main.js 等模块使用
  getToken: getToken,
  setToken: setToken,
  clearToken: clearToken,
  authFetch: authFetch
};

// P0-1: 同时把 authFetch 暴露到全局，便于 main.js 等直接使用
window.authFetch = authFetch;
