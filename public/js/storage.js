// ===== 存储管理（使用 IndexedDB）=====

// 内存中的数据缓存
var trades = [];
var deposits = [];
var withdrawals = [];
var dbInitialized = false;

// 增量同步追踪
var dirtyTradeIds = {};
var pendingDeletedTradeIds = [];

// 标记交易为待同步
function markTradeDirty(id) {
  dirtyTradeIds[String(id)] = true;
}

// 标记交易为待删除
function markTradeDeleted(id) {
  var idStr = String(id);
  pendingDeletedTradeIds.push(idStr);
  delete dirtyTradeIds[idStr];
}

// 清空增量追踪
function clearDirtyTracking() {
  dirtyTradeIds = {};
  pendingDeletedTradeIds = [];
}

// 初始化存储
function initStorage() {
  return new Promise(function(resolve, reject) {
    if (dbInitialized) {
      resolve();
      return;
    }
    
    initDatabase().then(function() {
      // 尝试从localStorage迁移数据
      return migrateFromLocalStorage();
    }).then(function() {
      // 从数据库加载所有数据
      return loadAllFromDB();
    }).then(function() {
      dbInitialized = true;
      // 成功使用 IndexedDB 后，同步 localStorage 备份
      localStorage.setItem('trades_v4', JSON.stringify(trades));
      console.log('存储初始化完成，共加载 ' + trades.length + ' 笔记录');
      resolve();
    }).catch(function(err) {
      console.error('存储初始化失败:', err);
      // 如果IndexedDB失败，回退到localStorage
      loadFromLocalStorage();
      resolve();
    });
  });
}

// 从数据库加载所有数据
function loadAllFromDB() {
  return Promise.all([
    getAllTradesFromDB(),
    getAllDepositsFromDB(),
    getAllWithdrawalsFromDB(),
    loadSettingsFromDB()
  ]).then(function(results) {
    var idbTrades = results[0] || [];

    // 关键修复：以 localStorage 为准（因为 updateTrade 总是同步写 localStorage）
    // 防止 IDB 异步写入未完成时刷新导致 IDB 旧数据覆盖 localStorage 新数据
    // 例如：用户快速修改"卖点类型"后立即刷新页面，防抖 save() 未触发，IDB 仍是旧值
    try {
      var lsTrades = JSON.parse(localStorage.getItem('trades_v4') || '[]');
      if (Array.isArray(lsTrades) && lsTrades.length > 0) {
        // 用 localStorage 的数据作为基础，再用 IDB 中存在但 localStorage 中没有的记录补全
        var idbById = {};
        idbTrades.forEach(function(t) { if (t && t.id) idbById[String(t.id)] = t; });
        var merged = lsTrades.map(function(lsT) {
          if (!lsT || !lsT.id) return lsT;
          return lsT;  // localStorage 总是最新
        });
        // 补充 IDB 中有但 localStorage 中没有的 trade
        Object.keys(idbById).forEach(function(id) {
          if (!lsTrades.some(function(t) { return t && String(t.id) === id; })) {
            merged.push(idbById[id]);
          }
        });
        idbTrades = merged;
      }
    } catch(e) { console.warn('合并 localStorage 备份失败:', e); }

    trades = idbTrades;

    // funds 同样以 localStorage 为准
    try {
      var lsFunds = JSON.parse(localStorage.getItem('funds_v1') || '{}');
      deposits = Array.isArray(lsFunds.deposits) ? lsFunds.deposits : (results[1] || []);
      withdrawals = Array.isArray(lsFunds.withdrawals) ? lsFunds.withdrawals : (results[2] || []);
    } catch(e) {
      deposits = results[1] || [];
      withdrawals = results[2] || [];
    }
  });
}

// 从数据库加载设置
function loadSettingsFromDB() {
  var keys = ['initCapital', 'riskPct', 'maxRisk', 'feeRate'];
  var promises = keys.map(function(key) {
    return getSettingFromDB(key);
  });
  
  return Promise.all(promises).then(function(values) {
    if (values[0]) document.getElementById('initCapital').value = values[0];
    if (values[1]) document.getElementById('riskPct').value = values[1];
    if (values[2]) document.getElementById('maxRisk').value = values[2];
    if (values[3] !== null) document.getElementById('feeRate').value = values[3];
  });
}

// 回退到localStorage
function loadFromLocalStorage() {
  trades = JSON.parse(localStorage.getItem('trades_v4') || '[]');
  var funds = JSON.parse(localStorage.getItem('funds_v1') || '{}');
  deposits = funds.deposits || [];
  withdrawals = funds.withdrawals || [];
  loadAccountParamsFromLocalStorage();
}

// 保存交易记录（增量同步）
function save() {
  if (dbInitialized && db) {
    // 如果没有待同步的变更，跳过保存
    if (Object.keys(dirtyTradeIds).length === 0 && pendingDeletedTradeIds.length === 0) {
      return Promise.resolve();
    }
    
    var promises = [];
    
    // 删除待删除的交易
    pendingDeletedTradeIds.forEach(function(id) {
      promises.push(deleteTradeFromDB(id));
    });
    
    // 保存待同步的交易
    for (var id in dirtyTradeIds) {
      var trade = trades.find(function(t) { return String(t.id) === id; });
      if (trade) {
        promises.push(saveTradeToDB(trade));
      }
    }
    
    return Promise.all(promises).then(function() {
      // 清空追踪
      clearDirtyTracking();
      // 更新 localStorage 备份
      localStorage.setItem('trades_v4', JSON.stringify(trades));
      console.log('增量保存完成');
    }).catch(function(err) {
      console.error('增量保存失败:', err);
      throw err;
    });
  } else {
    localStorage.setItem('trades_v4', JSON.stringify(trades));
    return Promise.resolve();
  }
}

// 全量同步（用于从服务器同步后）
function saveAll() {
  if (dbInitialized && db) {
    // 单事务批量替换（database.js 的 saveTradesBatch）：原子、且只开一个事务。
    // 没有它时（例如只加载了 storage.js 的测试环境）退回逐条写入的老路径。
    if (typeof saveTradesBatch === 'function') {
      return saveTradesBatch(trades).then(function() {
        clearDirtyTracking();
        localStorage.setItem('trades_v4', JSON.stringify(trades));
        console.log('全量保存完成，共 ' + trades.length + ' 笔记录');
      }).catch(function(err) {
        console.error('全量保存失败:', err);
        throw err;
      });
    }
    return getAllTradesFromDB().then(function(existingTrades) {
      var tradeIds = trades.map(function(t) { return String(t.id); });
      var deletePromises = [];
      
      // 删除数据库中存在但不在当前 trades 数组中的记录
      existingTrades.forEach(function(existing) {
        if (tradeIds.indexOf(String(existing.id)) === -1) {
          deletePromises.push(deleteTradeFromDB(existing.id));
        }
      });
      
      return Promise.all(deletePromises);
    }).then(function() {
      // 保存所有交易到数据库
      var promises = trades.map(function(trade) {
        return saveTradeToDB(trade);
      });
      return Promise.all(promises);
    }).then(function() {
      // 清空追踪（全量同步后不需要增量同步）
      clearDirtyTracking();
      // 同时更新 localStorage 作为备份
      localStorage.setItem('trades_v4', JSON.stringify(trades));
      console.log('全量保存完成，共 ' + trades.length + ' 笔记录');
    }).catch(function(err) {
      console.error('全量保存失败:', err);
      throw err;
    });
  } else {
    localStorage.setItem('trades_v4', JSON.stringify(trades));
    return Promise.resolve();
  }
}

// 保存单个交易
function saveTrade(trade) {
  if (dbInitialized && db) {
    return saveTradeToDB(trade);
  } else {
    return save();
  }
}

// 加载账户参数（从localStorage，用于回退）
function loadAccountParamsFromLocalStorage() {
  var acc = localStorage.getItem('account_v1');
  if (acc) {
    try {
      var params = JSON.parse(acc);
      if (params.initCapital) document.getElementById('initCapital').value = params.initCapital;
      if (params.riskPct) document.getElementById('riskPct').value = params.riskPct;
      if (params.maxRisk) document.getElementById('maxRisk').value = params.maxRisk;
      if (params.feeRate !== undefined) document.getElementById('feeRate').value = params.feeRate;
    } catch (e) {}
  }
}

// 加载账户参数
function loadAccountParams() {
  if (dbInitialized) {
    loadSettingsFromDB();
  } else {
    loadAccountParamsFromLocalStorage();
  }
}

// 延迟同步账户参数到服务器（500ms 防抖）
// updateAll 会在每次交易/资金变化时调用，如果不防抖会产生大量重复同步请求
var _accountSyncTimer = null;
function scheduleAccountSync() {
  if (typeof syncModule === 'undefined' || !syncModule.isLoggedIn || !syncModule.isLoggedIn()) return;
  if (typeof syncModule.syncToServer !== 'function') return;
  if (_accountSyncTimer) clearTimeout(_accountSyncTimer);
  _accountSyncTimer = setTimeout(function() {
    _accountSyncTimer = null;
    try {
      syncModule.syncToServer().catch(function(err) {
        console.error('账户参数同步到服务器失败:', err);
      });
    } catch (e) {
      console.error('触发账户参数同步失败:', e);
    }
  }, 500);
}

// 保存账户参数
function saveAccountParams() {
  var params = {
    initCapital: parseFloat(document.getElementById('initCapital').value) || 100000,
    riskPct: parseFloat(document.getElementById('riskPct').value) || 2,
    maxRisk: parseFloat(document.getElementById('maxRisk').value) || 5,
    feeRate: parseFloat(document.getElementById('feeRate').value) || 0.1
  };

  if (dbInitialized && db) {
    var promises = Object.keys(params).map(function(key) {
      return saveSettingToDB(key, params[key]);
    });
    Promise.all(promises).catch(function(err) {
      console.error('保存设置失败:', err);
    });
  }

  // 同时保存到localStorage作为备份
  localStorage.setItem('account_v1', JSON.stringify(params));

  // 同步到服务器（如果已登录）
  // 设置字段（initCapital/riskPct/maxRisk/feeRate）通过 onchange="updateAll()" → saveAccountParams()
  // 此前只保存到本地，不上传到后端。这里在保存本地后立即触发批量同步，
  // 使后端 SQLite 中的 settings 表与本地保持一致。
  // 用 500ms 防抖避免 updateAll 频繁调用时产生重复请求
  scheduleAccountSync();
}

// 只把账户参数写进本地（IndexedDB + localStorage），不调度服务器同步。
// ★ 供 syncFromServer 回填设置时使用：以前那里调 saveAccountParams()，
//   而 saveAccountParams 会 scheduleAccountSync() → 500ms 后再发一次全量 POST，
//   等于每次轮询都多推一遍整张交易表。
function persistAccountParamsLocally() {
  // 没有这些输入框的页面（diary2 / backtest 等）直接返回：
  // 不能拿默认值覆盖本地已存的真实设置，也不能对 null 取 .value。
  var initEl = document.getElementById('initCapital');
  var riskEl = document.getElementById('riskPct');
  var maxEl = document.getElementById('maxRisk');
  var feeEl = document.getElementById('feeRate');
  if (!initEl || !riskEl || !maxEl || !feeEl) return;
  var params = {
    initCapital: parseFloat(initEl.value) || 100000,
    riskPct: parseFloat(riskEl.value) || 2,
    maxRisk: parseFloat(maxEl.value) || 5,
    feeRate: parseFloat(feeEl.value) || 0.1
  };
  if (dbInitialized && db) {
    Object.keys(params).forEach(function(key) {
      saveSettingToDB(key, params[key]).catch(function(err) {
        console.error('保存设置失败:', err);
      });
    });
  }
  try { localStorage.setItem('account_v1', JSON.stringify(params)); } catch (e) {}
}

// 加载资金记录
function loadFunds() {
  if (!dbInitialized) {
    var d = localStorage.getItem('funds_v1');
    if (d) {
      var f = JSON.parse(d);
      deposits = f.deposits || [];
      withdrawals = f.withdrawals || [];
    }
  }
}

// 保存资金记录
function saveFunds() {
  if (dbInitialized && db) {
    // 数据库会自动保存，这里不需要额外操作
  } else {
    localStorage.setItem('funds_v1', JSON.stringify({
      deposits: deposits,
      withdrawals: withdrawals
    }));
  }
}

// 添加入金记录
function addDeposit(amount, date) {
  if (dbInitialized && db) {
    return addDepositToDB(amount, date).then(function(id) {
      deposits.push({ id: id, amount: amount, date: date });
    });
  } else {
    var id = generateUUID();
    deposits.push({ id: id, amount: amount, date: date });
    saveFunds();
    return Promise.resolve();
  }
}

// 添加出金记录
function addWithdrawal(amount, date) {
  if (dbInitialized && db) {
    return addWithdrawalToDB(amount, date).then(function(id) {
      withdrawals.push({ id: id, amount: amount, date: date });
    });
  } else {
    var id = generateUUID();
    withdrawals.push({ id: id, amount: amount, date: date });
    saveFunds();
    return Promise.resolve();
  }
}

// 删除入金记录
function deleteDeposit(id) {
  // 先从内存数组移除
  var idx = deposits.findIndex(function(d) { return String(d.id) === String(id); });
  if (idx === -1) return Promise.resolve(false);
  deposits.splice(idx, 1);
  if (dbInitialized && db) {
    return deleteDepositFromDB(id).then(function() { return true; });
  } else {
    saveFunds();
    return Promise.resolve(true);
  }
}

// 删除出金记录
function deleteWithdrawal(id) {
  var idx = withdrawals.findIndex(function(d) { return String(d.id) === String(id); });
  if (idx === -1) return Promise.resolve(false);
  withdrawals.splice(idx, 1);
  if (dbInitialized && db) {
    return deleteWithdrawalFromDB(id).then(function() { return true; });
  } else {
    saveFunds();
    return Promise.resolve(true);
  }
}

// 获取累计入金
function getTotalDeposit() {
  return deposits.reduce(function(s, v) { return s + v.amount; }, 0);
}

// 获取累计出金
function getTotalWithdraw() {
  return withdrawals.reduce(function(s, v) { return s + v.amount; }, 0);
}

// 获取初始资金
function getInitCapital() {
  return parseFloat(document.getElementById('initCapital').value) || 100000;
}

// 获取风险百分比
function getRiskPct() {
  return parseFloat(document.getElementById('riskPct').value) || 2;
}

// 获取最大风险倍数
function getMaxRisk() {
  return parseFloat(document.getElementById('maxRisk').value) || 5;
}

// 获取手续费率
function getFeeRate() {
  return parseFloat(document.getElementById('feeRate').value) || 0.1;
}

// 获取累计交易盈亏
function getTotalTradePnl() {
  var totalPnl = 0;
  for (var i = 0; i < trades.length; i++) {
    var t = trades[i];
    if (t.status !== 'open' && t.pnl !== '' && !isNaN(parseFloat(t.pnl))) {
      totalPnl += parseFloat(t.pnl);
    }
  }
  return totalPnl;
}

// 获取累计手续费
function getTotalFees() {
  var totalFees = 0;
  var feeRate = getFeeRate() / 100;
  for (var i = 0; i < trades.length; i++) {
    var t = trades[i];
    if (t.status !== 'open') {
      if (t.posSize && !isNaN(parseFloat(t.posSize))) {
        totalFees += parseFloat(t.posSize) * feeRate;
      }
      if (t.exit && !isNaN(parseFloat(t.exit)) && t.actualLots && !isNaN(parseFloat(t.actualLots))) {
        totalFees += parseFloat(t.exit) * parseFloat(t.actualLots) * feeRate;
      }
    }
  }
  return totalFees;
}

// 获取当前总资金
function getCurrentCapital() {
  var init = getInitCapital();
  var td = getTotalDeposit();
  var tw = getTotalWithdraw();
  var tradePnl = getTotalTradePnl();
  return init + td - tw + tradePnl;
}

// 获取已使用风险（基于实际可能止损金额）
function getUsedRisk() {
  var used = 0;
  for (var i = 0; i < trades.length; i++) {
    var t = trades[i];
    // 只计算持仓中的交易
    if (t.status === 'open') {
      var entry = parseFloat(t.entry);
      var stop = parseFloat(t.stop);
      var posSize = parseFloat(t.posSize);
      // 实际可能止损额 = 仓位金额 × |入场价-止损价| / 入场价
      if (entry && stop && posSize && entry > 0) {
        var stopPct = Math.abs(entry - stop) / entry;
        used += posSize * stopPct;
      }
    }
  }
  return used;
}

// 导出数据（从数据库）
function exportData() {
  if (dbInitialized && db) {
    exportDatabase().then(function(data) {
      if (typeof syncModule !== 'undefined' && syncModule.showSyncStatus) syncModule.showSyncStatus('已导出 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), 'success');
    }).catch(function(err) {
      console.error('导出失败:', err);
      exportFromLocalStorage();
    });
  } else {
    exportFromLocalStorage();
  }
}

// 从localStorage导出（回退）
function exportFromLocalStorage() {
  var data = {
    version: 4,
    exportTime: new Date().toISOString(),
    initCapital: parseFloat(document.getElementById('initCapital').value) || 100000,
    riskPct: parseFloat(document.getElementById('riskPct').value) || 2,
    maxRisk: parseFloat(document.getElementById('maxRisk').value) || 5,
    feeRate: parseFloat(document.getElementById('feeRate').value) || 0.1,
    trades: trades
  };
  var json = JSON.stringify(data, null, 2);
  var blob = new Blob([json], { type: 'application/json' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '交易记录备份_' + getToday() + '.json';
  a.click();
  if (typeof syncModule !== 'undefined' && syncModule.showSyncStatus) syncModule.showSyncStatus('已导出 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), 'success');
}

// 导入数据
function importFromFile(event) {
  var file = event.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function(e) {
    try {
      var data = JSON.parse(e.target.result);
      // P1-2: 用 showConfirm 替代原生 confirm
      showConfirm({
        title: '导入确认',
        message: '导入将覆盖当前所有数据，是否继续？',
        confirmText: '导入',
        type: 'warning'
      }).then(function(ok) {
        if (!ok) return;
        __proceedImport(data);
      });
    } catch (err) {
      console.error('解析文件失败:', err);
      showToast('导入失败：无法解析文件内容', 'error');
    }
  };
  reader.onerror = function() { showToast('读取文件失败', 'error'); };
  reader.readAsText(file);
}

// P1-2: 拆分出 importFromFile 的实际导入逻辑（confirm 通过后调用）
function __proceedImport(data) {
  try {
    if (dbInitialized && db && data.trades) {
        // 清空现有数据
        clearAllTradesFromDB().then(function() {
          // 导入新数据
          return importDatabase(data);
        }).then(function() {
          // 重新加载
          return loadAllFromDB();
        }).then(function() {
          if (data.initCapital) document.getElementById('initCapital').value = data.initCapital;
          if (data.riskPct) document.getElementById('riskPct').value = data.riskPct;
          if (data.maxRisk) document.getElementById('maxRisk').value = data.maxRisk;
          if (data.feeRate !== undefined) document.getElementById('feeRate').value = data.feeRate;
          // 同步更新 localStorage
          localStorage.setItem('trades_v4', JSON.stringify(trades));
          updateAll();
          if (typeof syncModule !== 'undefined' && syncModule.showSyncStatus) syncModule.showSyncStatus('导入成功，共 ' + data.trades.length + ' 笔', 'success');
        }).catch(function(err) {
          console.error('导入失败:', err);
          importToLocalStorage(data);
        });
      } else {
        importToLocalStorage(data);
      }
  } catch (err) {
    if (typeof syncModule !== 'undefined' && syncModule.showSyncStatus) {
      syncModule.showSyncStatus('解析失败', 'error');
    }
  }
}

// 导入到localStorage（回退）
function importToLocalStorage(data) {
  if (!data.trades || !Array.isArray(data.trades)) {
    if (typeof syncModule !== 'undefined' && syncModule.showSyncStatus) syncModule.showSyncStatus('文件格式无效', 'error');
    return;
  }
  trades = data.trades || [];
  if (data.initCapital) document.getElementById('initCapital').value = data.initCapital;
  if (data.riskPct) document.getElementById('riskPct').value = data.riskPct;
  if (data.maxRisk) document.getElementById('maxRisk').value = data.maxRisk;
  if (data.feeRate !== undefined) document.getElementById('feeRate').value = data.feeRate;
  saveAll().then(function() {
    updateAll();
  });
  if (typeof syncModule !== 'undefined' && syncModule.showSyncStatus) {
    syncModule.showSyncStatus('导入成功，共 ' + trades.length + ' 笔', 'success');
  }
}
