// ===== 策略回测引擎（移植自 TideView 回测引擎的撮合语义与绩效口径）=====
// 全局函数 / var 风格 / 中文硬编码
// 功能：内置经典策略、OHLC 路径近似撮合、手续费/滑点、A股规则（T+1/涨跌停/手数）、
//       完整绩效指标、详细统计（全部/多头/空头）、权益曲线与回撤

var BTA_DEFAULT_CONFIG = {
  initialCapital: 100000,
  commission: 0.0003,
  commissionType: 'percent',   // percent | cash_per_contract | cash_per_order
  minCommission: 5,
  stampDuty: 0.001,
  slippage: 0,
  tickSize: 0.01,
  lotSize: 100,
  pointValue: 1,
  positionSizePct: 0,          // 0 = 全仓
  qtyMode: 'auto',             // auto | fixed
  fixedQty: 100,
  allowShort: false,
  t1Rule: true,
  priceLimit: true,
  priceLimitPct: 0.1,
  processOrdersOnClose: false,
  liquidateAtEnd: true,
  riskFreeRate: 0.02
};

var BTA_YEARS_TO_COUNT = { '1': 250, '2': 500, '3': 750, '5': 1200, '7': 1750, '8': 2000, '10': 2500 };
var BTA_STORAGE_KEY = 'bta_settings';

// ---- 基础工具 ----
function btaRound(n, d) { var f = Math.pow(10, d || 0); return Math.round(n * f) / f; }
function btaRoundToTick(p, tick) { if (!(tick > 0)) return p; return Math.round(p / tick) * tick; }
function btaIsNum(v) { return typeof v === 'number' && isFinite(v); }

function btaSanitizeCandles(candles) {
  var out = [];
  if (!candles || !candles.length) return out;
  for (var i = 0; i < candles.length; i++) {
    var c = candles[i] || {};
    var o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close), v = Number(c.volume || 0);
    if (!btaIsNum(o) || !btaIsNum(h) || !btaIsNum(l) || !btaIsNum(cl)) {
      var prev = out.length ? out[out.length - 1] : null;
      if (prev) { o = prev.open; h = prev.high; l = prev.low; cl = prev.close; }
      else { o = h = l = cl = 1; }
    }
    if (o <= 0) o = 1; if (h <= 0) h = 1; if (l <= 0) l = 1; if (cl <= 0) cl = 1;
    if (h < l) { var t = h; h = l; l = t; }
    if (cl > h) cl = h; if (cl < l) cl = l;
    if (o > h) o = h; if (o < l) o = l;
    if (!btaIsNum(v) || v < 0) v = 0;
    out.push({
      date: c.date || '',
      timestamp: c.timestamp || (c.date ? Date.parse(c.date + 'T00:00:00+08:00') : 0),
      open: o, high: h, low: l, close: cl, volume: v
    });
  }
  return out;
}

// ---- 指标 ----
function btaMA(arr, period) {
  var out = new Array(arr.length).fill(null);
  var sum = 0;
  for (var i = 0; i < arr.length; i++) {
    sum += arr[i];
    if (i >= period) sum -= arr[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function btaEMA(arr, period) {
  var out = new Array(arr.length).fill(null);
  var k = 2 / (period + 1);
  var ema = null;
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] == null || !btaIsNum(arr[i])) continue;
    ema = ema === null ? arr[i] : arr[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function btaMACD(closes, fast, slow, signal) {
  var ef = btaEMA(closes, fast);
  var es = btaEMA(closes, slow);
  var dif = new Array(closes.length).fill(null);
  for (var i = 0; i < closes.length; i++) {
    if (ef[i] != null && es[i] != null) dif[i] = ef[i] - es[i];
  }
  var dea = btaEMA(dif, signal);
  var hist = new Array(closes.length).fill(null);
  for (var j = 0; j < closes.length; j++) {
    if (dif[j] != null && dea[j] != null) hist[j] = (dif[j] - dea[j]) * 2;
  }
  return { dif: dif, dea: dea, hist: hist };
}

function btaRSI(closes, period) {
  var out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  var gains = [], losses = [];
  for (var i = 1; i < closes.length; i++) {
    var d = closes[i] - closes[i - 1];
    gains.push(Math.max(0, d));
    losses.push(Math.max(0, -d));
  }
  var avgGain = 0, avgLoss = 0;
  for (var k = 0; k < period; k++) { avgGain += gains[k]; avgLoss += losses[k]; }
  avgGain /= period; avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (var m = period; m < gains.length; m++) {
    avgGain = (avgGain * (period - 1) + gains[m]) / period;
    avgLoss = (avgLoss * (period - 1) + losses[m]) / period;
    out[m + 1] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function btaBOLL(closes, period, mult) {
  var mid = btaMA(closes, period);
  var upper = new Array(closes.length).fill(null);
  var lower = new Array(closes.length).fill(null);
  for (var i = period - 1; i < closes.length; i++) {
    if (mid[i] == null) continue;
    var s = 0;
    for (var j = i - period + 1; j <= i; j++) s += Math.pow(closes[j] - mid[i], 2);
    var std = Math.sqrt(s / period);
    upper[i] = mid[i] + mult * std;
    lower[i] = mid[i] - mult * std;
  }
  return { mid: mid, upper: upper, lower: lower };
}

// ---- 策略信号 ----
function btaStratMaCross(bars, p, cfg) {
  var closes = bars.map(function (b) { return b.close; });
  var fast = btaMA(closes, p.fast);
  var slow = btaMA(closes, p.slow);
  var sigs = [], pos = 0;
  for (var i = 1; i < bars.length; i++) {
    if (fast[i] == null || slow[i] == null || fast[i - 1] == null || slow[i - 1] == null) continue;
    var up = fast[i - 1] <= slow[i - 1] && fast[i] > slow[i];
    var down = fast[i - 1] >= slow[i - 1] && fast[i] < slow[i];
    if (up) {
      if (pos < 0) { sigs.push({ barIndex: i, kind: 'close', direction: 'short', type: 'market', label: '金叉平空' }); pos = 0; }
      if (pos === 0) { sigs.push({ barIndex: i, kind: 'entry', direction: 'long', type: 'market', label: '金叉' }); pos = 1; }
    } else if (down) {
      if (pos > 0) { sigs.push({ barIndex: i, kind: 'close', direction: 'long', type: 'market', label: '死叉平多' }); pos = 0; }
      if (pos === 0 && cfg.allowShort) { sigs.push({ barIndex: i, kind: 'entry', direction: 'short', type: 'market', label: '死叉' }); pos = -1; }
    }
  }
  return sigs;
}

function btaStratMacd(bars, p, cfg) {
  var closes = bars.map(function (b) { return b.close; });
  var m = btaMACD(closes, p.fast, p.slow, p.signal);
  var sigs = [], pos = 0;
  for (var i = 1; i < bars.length; i++) {
    if (m.dif[i] == null || m.dea[i] == null || m.dif[i - 1] == null || m.dea[i - 1] == null) continue;
    var up = m.dif[i - 1] <= m.dea[i - 1] && m.dif[i] > m.dea[i];
    var down = m.dif[i - 1] >= m.dea[i - 1] && m.dif[i] < m.dea[i];
    if (up) {
      if (pos < 0) { sigs.push({ barIndex: i, kind: 'close', direction: 'short', type: 'market', label: 'MACD 金叉平空' }); pos = 0; }
      if (pos === 0) { sigs.push({ barIndex: i, kind: 'entry', direction: 'long', type: 'market', label: 'MACD 金叉' }); pos = 1; }
    } else if (down) {
      if (pos > 0) { sigs.push({ barIndex: i, kind: 'close', direction: 'long', type: 'market', label: 'MACD 死叉平多' }); pos = 0; }
      if (pos === 0 && cfg.allowShort) { sigs.push({ barIndex: i, kind: 'entry', direction: 'short', type: 'market', label: 'MACD 死叉' }); pos = -1; }
    }
  }
  return sigs;
}

function btaStratRsi(bars, p, cfg) {
  var closes = bars.map(function (b) { return b.close; });
  var rsi = btaRSI(closes, p.period);
  var sigs = [], pos = 0, prev = null;
  for (var i = 1; i < bars.length; i++) {
    var r = rsi[i];
    if (r == null) continue;
    if (pos === 0 && prev != null && prev < p.oversold && r >= p.oversold) {
      sigs.push({ barIndex: i, kind: 'entry', direction: 'long', type: 'market', label: 'RSI 超卖回升' }); pos = 1;
    } else if (pos > 0 && prev != null && prev > p.overbought && r <= p.overbought) {
      sigs.push({ barIndex: i, kind: 'close', direction: 'long', type: 'market', label: 'RSI 超买回落' }); pos = 0;
    }
    prev = r;
  }
  return sigs;
}

function btaStratBoll(bars, p, cfg) {
  var closes = bars.map(function (b) { return b.close; });
  var b = btaBOLL(closes, p.period, p.mult);
  var sigs = [], pos = 0;
  for (var i = 1; i < bars.length; i++) {
    if (b.mid[i] == null) continue;
    var c = closes[i];
    if (pos === 0 && c < b.lower[i]) {
      sigs.push({ barIndex: i, kind: 'entry', direction: 'long', type: 'market', label: '跌破下轨' }); pos = 1;
    } else if (pos > 0 && c >= b.mid[i]) {
      sigs.push({ barIndex: i, kind: 'close', direction: 'long', type: 'market', label: '回归中轨' }); pos = 0;
    }
  }
  return sigs;
}

function btaStratDonchian(bars, p, cfg) {
  var sigs = [], pos = 0;
  var highs = bars.map(function (b) { return b.high; });
  var lows = bars.map(function (b) { return b.low; });
  var warm = Math.max(p.entryPeriod, p.exitPeriod);
  for (var i = warm; i < bars.length; i++) {
    var hh = -Infinity, ll = Infinity;
    for (var j = i - p.entryPeriod; j < i; j++) hh = Math.max(hh, highs[j]);
    for (var k = i - p.exitPeriod; k < i; k++) ll = Math.min(ll, lows[k]);
    var c = bars[i].close;
    if (pos === 0 && c > hh) {
      sigs.push({ barIndex: i, kind: 'entry', direction: 'long', type: 'market', label: '突破 ' + p.entryPeriod + ' 日高点' }); pos = 1;
    } else if (pos > 0 && c < ll) {
      sigs.push({ barIndex: i, kind: 'close', direction: 'long', type: 'market', label: '跌破 ' + p.exitPeriod + ' 日低点' }); pos = 0;
    }
  }
  return sigs;
}

function btaStratBuyHold(bars, p, cfg) {
  if (!bars.length) return [];
  return [{ barIndex: 0, kind: 'entry', direction: 'long', type: 'market', label: '买入持有' }];
}

var BTA_STRATEGIES = [
  { id: 'ma_cross', name: '双均线交叉', desc: '快线上穿慢线买入，下穿卖出', gen: btaStratMaCross,
    params: [{ key: 'fast', label: '快线周期', value: 5 }, { key: 'slow', label: '慢线周期', value: 20 }] },
  { id: 'macd', name: 'MACD 交叉', desc: 'DIF 上穿 DEA 买入，下穿卖出', gen: btaStratMacd,
    params: [{ key: 'fast', label: '快线', value: 12 }, { key: 'slow', label: '慢线', value: 26 }, { key: 'signal', label: '信号线', value: 9 }] },
  { id: 'rsi', name: 'RSI 超买超卖', desc: 'RSI 从超卖回升买入，从超买回落卖出', gen: btaStratRsi,
    params: [{ key: 'period', label: '周期', value: 14 }, { key: 'oversold', label: '超卖线', value: 30 }, { key: 'overbought', label: '超买线', value: 70 }] },
  { id: 'boll', name: '布林带均值回归', desc: '跌破下轨买入，回归中轨卖出', gen: btaStratBoll,
    params: [{ key: 'period', label: '周期', value: 20 }, { key: 'mult', label: '倍数', value: 2 }] },
  { id: 'donchian', name: '唐奇安通道突破', desc: '突破 N 日高点买入，跌破 M 日低点卖出', gen: btaStratDonchian,
    params: [{ key: 'entryPeriod', label: '入场周期', value: 20 }, { key: 'exitPeriod', label: '离场周期', value: 10 }] },
  { id: 'buy_hold', name: '买入持有', desc: '第一根 K 线买入，期末平仓', gen: btaStratBuyHold, params: [] }
];

function btaGetStrategy(id) {
  for (var i = 0; i < BTA_STRATEGIES.length; i++) {
    if (BTA_STRATEGIES[i].id === id) return BTA_STRATEGIES[i];
  }
  return BTA_STRATEGIES[0];
}

// ---- 撮合引擎 ----
function btaRunBacktest(bars, config, signals) {
  var cfg = Object.assign({}, BTA_DEFAULT_CONFIG, config || {});
  var clean = btaSanitizeCandles(bars);
  var n = clean.length;
  var warnings = [];
  if (!n) {
    return { config: cfg, candles: [], trades: [], equity: [], drawdownSeries: [], monthlyReturns: [],
      yearlyReturns: [], positionState: [], barSnapshots: [], fills: [], rejections: [], signals: signals || [],
      metrics: btaComputeMetrics({ trades: [], equity: [], candles: [], config: cfg, totalBars: 0 }),
      warnings: ['没有可用 K 线数据'] };
  }

  var degraded = 0;
  for (var di = 0; di < n; di++) {
    var cc = clean[di];
    if (cc.open === cc.close && cc.high === cc.close && cc.low === cc.close && cc.volume > 0) degraded++;
  }
  if (degraded / n > 0.5) warnings.push('降级 K 线占比 ' + (degraded / n * 100).toFixed(1) + '%，数据质量较差，结果仅供参考');
  else if (degraded > 5) warnings.push('有 ' + degraded + ' 根降级 K 线（开高低收相同），可能影响回测精度');

  var sigMap = {};
  (signals || []).forEach(function (s) {
    if (s.barIndex < 0 || s.barIndex >= n) return;
    if (!sigMap[s.barIndex]) sigMap[s.barIndex] = [];
    sigMap[s.barIndex].push(s);
  });

  var cash = cfg.initialCapital;
  var posDir = 0, posQty = 0, entryPrice = 0, entryBar = -1, entryDate = '', entryFeeTotal = 0;
  var pending = [], trades = [], fills = [], rejections = [], barSnapshots = [], equity = [], positionState = [];
  var orderSeq = 0;

  function reject(barIndex, phase, reason, detail) {
    rejections.push({ barIndex: barIndex, phase: phase, reason: reason, detail: detail || '' });
  }

  function orderSide(o) {
    if (o.kind === 'entry') return o.direction === 'long' ? 'buy' : 'sell';
    return o.direction === 'long' ? 'sell' : 'buy';
  }

  function calcFee(price, qty, side) {
    var notional = price * qty * cfg.pointValue;
    var comm = 0;
    if (cfg.commissionType === 'cash_per_contract') comm = cfg.commission * qty;
    else if (cfg.commissionType === 'cash_per_order') comm = cfg.commission;
    else comm = notional * cfg.commission;
    if (cfg.minCommission > 0 && comm > 0) comm = Math.max(comm, cfg.minCommission);
    var stamp = (side === 'sell' && cfg.stampDuty > 0) ? notional * cfg.stampDuty : 0;
    return { commission: comm, stampDuty: stamp, total: comm + stamp };
  }

  function calcQty(price) {
    if (cfg.qtyMode === 'fixed') {
      var fq = Math.floor(cfg.fixedQty / cfg.lotSize) * cfg.lotSize;
      return Math.max(0, fq);
    }
    var budget = cash * (cfg.positionSizePct > 0 ? cfg.positionSizePct / 100 : 1);
    var unit = price * cfg.pointValue;
    if (unit <= 0) return 0;
    var qty = Math.floor(budget / (unit * (1 + (cfg.commissionType === 'percent' ? cfg.commission : 0))));
    if (cfg.lotSize > 1) qty = Math.floor(qty / cfg.lotSize) * cfg.lotSize;
    return Math.max(0, qty);
  }

  function matchOrder(order, bar, prevClose, forceClose) {
    var side = orderSide(order);
    var type = order.type || 'market';
    var price = 0;

    if (type === 'market') {
      price = (cfg.processOrdersOnClose || forceClose) ? bar.close : bar.open;
    } else if (type === 'limit') {
      if (side === 'buy') {
        if (bar.open <= order.price) price = bar.open;
        else if (bar.low <= order.price) price = order.price;
        else return { pending: true };
      } else {
        if (bar.open >= order.price) price = bar.open;
        else if (bar.high >= order.price) price = order.price;
        else return { pending: true };
      }
    } else if (type === 'stop') {
      if (side === 'buy') {
        if (bar.open >= order.price) price = bar.open;
        else if (bar.high >= order.price) price = order.price;
        else return { pending: true };
      } else {
        if (bar.open <= order.price) price = bar.open;
        else if (bar.low <= order.price) price = order.price;
        else return { pending: true };
      }
    }

    if (type === 'market' && cfg.slippage > 0) {
      price += (side === 'buy' ? 1 : -1) * cfg.slippage * cfg.tickSize;
      price = btaRoundToTick(price, cfg.tickSize);
    }

    if (cfg.priceLimit && prevClose > 0) {
      var limitUp = btaRound(prevClose * (1 + cfg.priceLimitPct), 2);
      var limitDown = btaRound(prevClose * (1 - cfg.priceLimitPct), 2);
      if (side === 'buy' && price >= limitUp - 1e-9) return { reject: 'market_sim_limit_up' };
      if (side === 'sell' && price <= limitDown + 1e-9) return { reject: 'market_sim_limit_down' };
    }

    if (cfg.t1Rule && order.kind === 'close' && order.direction === 'long' && bar.date === entryDate) {
      return { reject: 'market_sim_t1' };
    }

    return { price: price, side: side };
  }

  function executeOrder(order, bar, barIndex, prevClose, forceClose) {
    var m = matchOrder(order, bar, prevClose, forceClose);
    if (m.pending) return false;
    if (m.reject) { reject(barIndex, order.kind, m.reject, order.label || ''); return true; }
    var price = m.price, side = m.side;

    if (order.kind === 'entry') {
      if (posDir !== 0) { reject(barIndex, 'entry', 'pyramiding_limit', order.label || ''); return true; }
      if (order.direction === 'short' && !cfg.allowShort) { reject(barIndex, 'entry', 'short_blocked', order.label || ''); return true; }
      var qty = calcQty(price);
      if (qty <= 0) { reject(barIndex, 'entry', 'qty_below_lot', order.label || ''); return true; }
      var fee = calcFee(price, qty, side);
      var notional = price * qty * cfg.pointValue;
      if (side === 'buy') {
        if (notional + fee.total > cash + 1e-6) { reject(barIndex, 'entry', 'insufficient_cash', order.label || ''); return true; }
        cash -= notional + fee.total;
      } else {
        cash += notional - fee.total;
      }
      posDir = order.direction === 'long' ? 1 : -1;
      posQty = qty;
      entryPrice = price;
      entryBar = barIndex;
      entryDate = bar.date;
      entryFeeTotal = fee.total;
      fills.push({ orderId: 'ord_' + (++orderSeq), barIndex: barIndex, time: bar.date, price: price, qty: qty,
        direction: order.direction, kind: 'entry', commission: fee.total, label: order.label || '' });
      return true;
    }

    if (order.kind === 'close') {
      if (posDir === 0) { reject(barIndex, 'close', 'no_position', order.label || ''); return true; }
      var wantDir = order.direction === 'long' ? 1 : -1;
      if (wantDir !== posDir) { reject(barIndex, 'close', 'no_position', order.label || ''); return true; }
      var qty2 = posQty;
      var fee2 = calcFee(price, qty2, side);
      var notional2 = price * qty2 * cfg.pointValue;
      if (side === 'sell') cash += notional2 - fee2.total;
      else cash -= notional2 + fee2.total;
      var gross = (price - entryPrice) * qty2 * cfg.pointValue * posDir;
      var totalFee = entryFeeTotal + fee2.total;
      var netPnl = gross - totalFee;
      var base = entryPrice * qty2 * cfg.pointValue;
      trades.push({
        direction: posDir === 1 ? 'long' : 'short',
        entryBar: entryBar, exitBar: barIndex, entryDate: entryDate, exitDate: bar.date,
        entryPrice: entryPrice, exitPrice: price, qty: qty2,
        grossPnl: gross, commission: totalFee, netPnl: netPnl,
        returnPct: base > 0 ? netPnl / base * 100 : 0,
        holdingBars: Math.max(0, barIndex - entryBar),
        exitReason: order.label || 'signal'
      });
      fills.push({ orderId: 'ord_' + (++orderSeq), barIndex: barIndex, time: bar.date, price: price, qty: qty2,
        direction: posDir === 1 ? 'long' : 'short', kind: 'close', commission: fee2.total, label: order.label || '' });
      posDir = 0; posQty = 0; entryPrice = 0; entryBar = -1; entryDate = ''; entryFeeTotal = 0;
      return true;
    }
    return true;
  }

  for (var i = 0; i < n; i++) {
    var bar = clean[i];
    var prevClose = i > 0 ? clean[i - 1].close : bar.open;

    var still = [];
    for (var k = 0; k < pending.length; k++) {
      if (!executeOrder(pending[k], bar, i, prevClose, false)) still.push(pending[k]);
    }
    pending = still;

    var sigs = sigMap[i] || [];
    for (var s = 0; s < sigs.length; s++) {
      var sig = sigs[s];
      var order = { kind: sig.kind, direction: sig.direction, type: sig.type || 'market', price: sig.price, label: sig.label, signalBar: i };
      if (cfg.processOrdersOnClose) executeOrder(order, bar, i, prevClose, true);
      else pending.push(order);
    }

    var posValue = posDir === 1 ? posQty * bar.close * cfg.pointValue : posDir === -1 ? -posQty * bar.close * cfg.pointValue : 0;
    var eq = cash + posValue;
    equity.push(eq);
    positionState.push(posDir * posQty);
    barSnapshots.push({ barIndex: i, date: bar.date, equity: eq, cash: cash,
      positionSize: posDir * posQty, positionAvgPrice: entryPrice, positionDirection: posDir });
  }

  if (cfg.liquidateAtEnd && posDir !== 0) {
    var last = clean[n - 1];
    var lp = last.close;
    var side2 = posDir === 1 ? 'sell' : 'buy';
    var fee3 = calcFee(lp, posQty, side2);
    var notional3 = lp * posQty * cfg.pointValue;
    if (side2 === 'sell') cash += notional3 - fee3.total;
    else cash -= notional3 + fee3.total;
    var gross3 = (lp - entryPrice) * posQty * cfg.pointValue * posDir;
    var totalFee3 = entryFeeTotal + fee3.total;
    var net3 = gross3 - totalFee3;
    var base3 = entryPrice * posQty * cfg.pointValue;
    trades.push({
      direction: posDir === 1 ? 'long' : 'short',
      entryBar: entryBar, exitBar: n - 1, entryDate: entryDate, exitDate: last.date,
      entryPrice: entryPrice, exitPrice: lp, qty: posQty,
      grossPnl: gross3, commission: totalFee3, netPnl: net3,
      returnPct: base3 > 0 ? net3 / base3 * 100 : 0,
      holdingBars: Math.max(0, (n - 1) - entryBar), exitReason: 'close_all_end'
    });
    fills.push({ orderId: 'ord_' + (++orderSeq), barIndex: n - 1, time: last.date, price: lp, qty: posQty,
      direction: posDir === 1 ? 'long' : 'short', kind: 'close', commission: fee3.total, label: '收盘平仓' });
    equity[n - 1] = cash;
    barSnapshots[n - 1].equity = cash;
    barSnapshots[n - 1].positionSize = 0;
    barSnapshots[n - 1].positionDirection = 0;
    positionState[n - 1] = 0;
    posDir = 0; posQty = 0;
  }

  if (pending.length) warnings.push('回测结束时仍有 ' + pending.length + ' 笔挂单未成交');
  if (!trades.length) warnings.push('本次回测没有产生任何成交，请检查策略参数或数据区间');
  if (rejections.length) {
    var rc = {};
    rejections.forEach(function (r) { rc[r.reason] = (rc[r.reason] || 0) + 1; });
    warnings.push('有 ' + rejections.length + ' 笔订单被拒绝：' +
      Object.keys(rc).map(function (k) { return k + '×' + rc[k]; }).join('，'));
  }

  var drawdownSeries = btaDrawdownSeries(equity, cfg.initialCapital);
  var monthly = btaMonthlyReturns(clean, equity);
  var yearly = btaYearlyReturns(monthly);
  var metrics = btaComputeMetrics({ trades: trades, equity: equity, candles: clean, config: cfg, totalBars: n });

  return {
    config: cfg, candles: clean, trades: trades, equity: equity, drawdownSeries: drawdownSeries,
    monthlyReturns: monthly, yearlyReturns: yearly, positionState: positionState,
    barSnapshots: barSnapshots, fills: fills, rejections: rejections, signals: signals || [],
    metrics: metrics, warnings: warnings
  };
}

// ---- 绩效指标（复刻 TideView BacktestEngine bt() 口径）----
function btaBarsPerYear(candles, fallback) {
  if (!candles || candles.length < 2) return fallback || 252;
  var f = candles[0].timestamp || Date.parse(candles[0].date + 'T00:00:00+08:00');
  var l = candles[candles.length - 1].timestamp || Date.parse(candles[candles.length - 1].date + 'T00:00:00+08:00');
  var span = l - f;
  if (!(span > 0)) return fallback || 252;
  var bpy = 365.25 * 24 * 60 * 60 * 1000 / (span / (candles.length - 1));
  return Math.max(bpy, 1);
}

function btaPeriodYears(candles, totalBars, barsPerYear, periodTimeSpan) {
  var years = totalBars / barsPerYear;
  if (periodTimeSpan && candles && candles.length >= 2) {
    var f = candles[0].timestamp || Date.parse(candles[0].date + 'T00:00:00+08:00');
    var l = candles[candles.length - 1].timestamp || Date.parse(candles[candles.length - 1].date + 'T00:00:00+08:00');
    if (l > f) years = (l - f) / 31557600000;
  }
  return Math.max(years, 1 / (365.25 * 24 * 60));
}

function btaReturnsFromEquity(equity) {
  var rets = [];
  for (var i = 1; i < equity.length; i++) {
    if (equity[i - 1] > 0) rets.push((equity[i] - equity[i - 1]) / equity[i - 1]);
  }
  return rets;
}

function btaMaxDrawdown(equity, initCap) {
  if (!equity.length) return { maxDrawdown: 0, maxDrawdownPct: 0 };
  var peak = equity[0] || initCap || 0, maxDD = 0, maxDDPct = 0;
  for (var i = 0; i < equity.length; i++) {
    if (equity[i] > peak) peak = equity[i];
    var dd = peak - equity[i];
    var pct = peak > 0 ? dd / peak : 0;
    if (dd > maxDD) maxDD = dd;
    if (pct > maxDDPct) maxDDPct = pct;
  }
  return { maxDrawdown: maxDD, maxDrawdownPct: maxDDPct };
}

function btaDrawdownSeries(equity, initCap) {
  var out = [];
  var peak = equity.length ? equity[0] : (initCap || 0);
  for (var i = 0; i < equity.length; i++) {
    if (equity[i] > peak) peak = equity[i];
    out.push(peak > 0 ? (peak - equity[i]) / peak * 100 : 0);
  }
  return out;
}

function btaSharpe(rets, rf, bpy) {
  if (rets.length <= 1) return 0;
  var mean = rets.reduce(function (s, r) { return s + r; }, 0) / rets.length;
  var v = 0;
  for (var i = 0; i < rets.length; i++) v += Math.pow(rets[i] - mean, 2);
  v /= (rets.length - 1);
  var std = Math.sqrt(v);
  if (std === 0) return 0;
  return (mean - rf / bpy) / std * Math.sqrt(bpy);
}

function btaSortino(rets, rf, bpy) {
  if (rets.length <= 1) return 0;
  var mean = rets.reduce(function (s, r) { return s + r; }, 0) / rets.length;
  var down = 0;
  for (var i = 0; i < rets.length; i++) if (rets[i] < 0) down += rets[i] * rets[i];
  var dd = Math.sqrt(down / rets.length);
  var diff = mean - rf / bpy;
  if (dd === 0) return diff > 0 ? Infinity : 0;
  return diff / dd * Math.sqrt(bpy);
}

function btaMonthlyReturns(candles, equity) {
  var groups = [], cur = null;
  for (var i = 0; i < candles.length; i++) {
    var t = candles[i].timestamp || Date.parse(candles[i].date + 'T00:00:00+08:00');
    var d = new Date(t + 28800000);
    var key = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
    if (!cur || cur.key !== key) { cur = { key: key, startIdx: i, endIdx: i }; groups.push(cur); }
    else cur.endIdx = i;
  }
  return groups.map(function (g) {
    var start = equity[g.startIdx], end = equity[g.endIdx];
    return { month: g.key, startEquity: start, endEquity: end, returnPct: start > 0 ? (end - start) / start * 100 : 0 };
  });
}

function btaYearlyReturns(monthly) {
  var by = {}, order = [];
  monthly.forEach(function (m) {
    var y = m.month.slice(0, 4);
    if (!by[y]) { by[y] = { year: y, startEquity: m.startEquity, endEquity: m.endEquity, returnPct: 0 }; order.push(y); }
    by[y].endEquity = m.endEquity;
  });
  order.forEach(function (y) {
    var g = by[y];
    g.returnPct = g.startEquity > 0 ? (g.endEquity - g.startEquity) / g.startEquity * 100 : 0;
  });
  return order.map(function (y) { return by[y]; });
}

function btaComputeMetrics(input) {
  var trades = input.trades || [], equity = input.equity || [], candles = input.candles || [];
  var cfg = input.config || {};
  var initCap = cfg.initialCapital || 100000;
  var totalBars = input.totalBars || candles.length;
  var periodTimeSpan = input.periodTimeSpan || 0;

  var wins = [], losses = [], flats = [];
  trades.forEach(function (t) {
    if (t.netPnl > 0) wins.push(t); else if (t.netPnl < 0) losses.push(t); else flats.push(t);
  });
  var totalTrades = trades.length;
  var winRate = totalTrades > 0 ? wins.length / totalTrades : 0;
  var totalReturn = trades.reduce(function (s, t) { return s + t.netPnl; }, 0);
  var totalFees = trades.reduce(function (s, t) { return s + t.commission; }, 0);
  var grossProfit = wins.reduce(function (s, t) { return s + t.netPnl; }, 0);
  var grossLoss = Math.abs(losses.reduce(function (s, t) { return s + t.netPnl; }, 0));
  var avgWin = wins.length ? grossProfit / wins.length : 0;
  var avgLoss = losses.length ? grossLoss / losses.length : 0;
  var totalReturnPct = initCap > 0 ? totalReturn / initCap * 100 : 0;

  var bpy = btaBarsPerYear(candles, 252);
  var py = btaPeriodYears(candles, totalBars, bpy, periodTimeSpan);
  var ann = 0;
  if (initCap > 0 && py > 0) {
    var factor = 1 + totalReturn / initCap;
    ann = factor > 0 ? (Math.pow(factor, 1 / py) - 1) * 100 : totalReturnPct;
  }

  var dd = btaMaxDrawdown(equity, initCap);
  var rets = btaReturnsFromEquity(equity);
  var rf = cfg.riskFreeRate || 0;
  var sharpe = btaSharpe(rets, rf, bpy);
  var sortino = btaSortino(rets, rf, bpy);
  var calmar = dd.maxDrawdownPct > 0 ? ann / dd.maxDrawdownPct : (ann > 0 ? Infinity : 0);

  var bhReturn = 0, bhDD = 0;
  if (candles.length >= 2) {
    var fo = candles[0].open || candles[0].close;
    var lc = candles[candles.length - 1].close;
    bhReturn = fo > 0 ? (lc - fo) / fo * 100 : 0;
    var peak = candles[0].close;
    for (var i = 0; i < candles.length; i++) {
      if (candles[i].close > peak) peak = candles[i].close;
      var d = peak > 0 ? (peak - candles[i].close) / peak * 100 : 0;
      if (d > bhDD) bhDD = d;
    }
  }
  var excess = totalReturnPct - bhReturn;
  var profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0);
  var avgHold = totalTrades > 0 ? trades.reduce(function (s, t) { return s + t.holdingBars; }, 0) / totalTrades : 0;

  var maxCW = 0, maxCL = 0, cw = 0, cl = 0;
  trades.forEach(function (t) {
    if (t.netPnl > 0) { cw++; cl = 0; if (cw > maxCW) maxCW = cw; }
    else if (t.netPnl < 0) { cl++; cw = 0; if (cl > maxCL) maxCL = cl; }
    else { cw = 0; cl = 0; }
  });
  var decisive = wins.length + losses.length;
  var expectancy = decisive > 0 ? (wins.length / decisive) * avgWin - (losses.length / decisive) * avgLoss : 0;

  var hs = trades.map(function (t) { return t.holdingBars; }).sort(function (a, b) { return a - b; });
  var minH = hs.length ? hs[0] : 0, maxH = hs.length ? hs[hs.length - 1] : 0;
  var medH = hs.length ? hs[Math.floor(hs.length / 2)] : 0;
  var avgEq = equity.length ? equity.reduce(function (s, v) { return s + v; }, 0) / equity.length : initCap;
  var turnover = 0;
  trades.forEach(function (t) {
    turnover += t.entryPrice * t.qty * (cfg.pointValue || 1) + t.exitPrice * t.qty * (cfg.pointValue || 1);
  });
  var annTurnover = (avgEq > 0 && py > 0) ? turnover / avgEq / py : 0;
  var tpm = py > 0 ? totalTrades / (py * 12) : 0;

  return {
    totalTrades: totalTrades, winTrades: wins.length, lossTrades: losses.length, flatTrades: flats.length,
    winRate: winRate, totalReturn: totalReturn, totalReturnPct: totalReturnPct, annualizedReturn: ann,
    totalFees: totalFees, grossProfit: grossProfit, grossLoss: grossLoss,
    maxDrawdown: dd.maxDrawdown, maxDrawdownPct: dd.maxDrawdownPct,
    buyHoldReturnPct: bhReturn, buyHoldMaxDrawdownPct: bhDD, excessReturn: excess,
    sharpeRatio: sharpe, sortinoRatio: sortino, calmarRatio: calmar,
    avgWin: avgWin, avgLoss: avgLoss, profitFactor: profitFactor, avgHoldingBars: avgHold,
    maxConsecutiveWins: maxCW, maxConsecutiveLosses: maxCL, expectancy: expectancy,
    minHoldingBars: minH, maxHoldingBars: maxH, medianHoldingBars: medH,
    annualTurnover: annTurnover, tradesPerMonth: tpm, barsPerYear: bpy, periodYears: py
  };
}

// ---- 详细统计（复刻 TideView DetailedStatsView g() 口径）----
function btaTradeStats(trades) {
  var l = trades.length;
  if (l === 0) {
    return { totalTrades: 0, winTrades: 0, lossTrades: 0, flatTrades: 0, winRate: 0, avgPnl: 0, avgPnlPct: 0,
      avgWin: 0, avgWinPct: 0, avgLoss: 0, avgLossPct: 0, avgWinLossRatio: 0, maxWin: 0, maxWinPct: 0,
      maxWinOfTotalProfit: 0, maxLoss: 0, maxLossPct: 0, maxLossOfTotalLoss: 0,
      avgBars: 0, avgWinBars: 0, avgLossBars: 0 };
  }
  var wins = [], losses = [], flats = [];
  trades.forEach(function (t) {
    if (t.netPnl > 0) wins.push(t); else if (t.netPnl < 0) losses.push(t); else flats.push(t);
  });
  var winRate = wins.length / l;
  var totalPnl = trades.reduce(function (s, t) { return s + t.netPnl; }, 0);
  var totalPnlPct = trades.reduce(function (s, t) { return s + t.returnPct; }, 0);
  var totalWinPnl = wins.reduce(function (s, t) { return s + t.netPnl; }, 0);
  var totalLossPnl = Math.abs(losses.reduce(function (s, t) { return s + t.netPnl; }, 0));
  var avgWin = wins.length ? totalWinPnl / wins.length : 0;
  var avgLoss = losses.length ? totalLossPnl / losses.length : 0;
  var avgWinPct = wins.length ? wins.reduce(function (s, t) { return s + t.returnPct; }, 0) / wins.length : 0;
  var avgLossPct = losses.length ? Math.abs(losses.reduce(function (s, t) { return s + t.returnPct; }, 0) / losses.length) : 0;

  var maxW = null, maxL = null;
  trades.forEach(function (t) {
    if (!maxW || t.netPnl > maxW.netPnl) maxW = t;
    if (!maxL || t.netPnl < maxL.netPnl) maxL = t;
  });

  var avgBars = trades.reduce(function (s, t) { return s + t.holdingBars; }, 0) / l;
  var avgWinBars = wins.length ? wins.reduce(function (s, t) { return s + t.holdingBars; }, 0) / wins.length : 0;
  var avgLossBars = losses.length ? losses.reduce(function (s, t) { return s + t.holdingBars; }, 0) / losses.length : 0;

  return {
    totalTrades: l, winTrades: wins.length, lossTrades: losses.length, flatTrades: flats.length,
    winRate: winRate, avgPnl: totalPnl / l, avgPnlPct: totalPnlPct / l,
    avgWin: avgWin, avgWinPct: avgWinPct, avgLoss: avgLoss, avgLossPct: avgLossPct,
    avgWinLossRatio: avgLoss > 0 ? avgWin / avgLoss : (avgWin > 0 ? Infinity : 0),
    maxWin: maxW ? Math.max(0, maxW.netPnl) : 0,
    maxWinPct: maxW ? Math.max(0, maxW.returnPct) : 0,
    maxWinOfTotalProfit: totalWinPnl > 0 && maxW ? Math.max(0, maxW.netPnl) / totalWinPnl * 100 : 0,
    maxLoss: maxL ? Math.abs(Math.min(0, maxL.netPnl)) : 0,
    maxLossPct: maxL ? Math.abs(Math.min(0, maxL.returnPct)) : 0,
    maxLossOfTotalLoss: totalLossPnl > 0 && maxL ? Math.abs(Math.min(0, maxL.netPnl)) / totalLossPnl * 100 : 0,
    avgBars: avgBars, avgWinBars: avgWinBars, avgLossBars: avgLossBars
  };
}

function btaGroupStats(trades) {
  return {
    all: btaTradeStats(trades),
    long: btaTradeStats(trades.filter(function (t) { return t.direction === 'long'; })),
    short: btaTradeStats(trades.filter(function (t) { return t.direction === 'short'; }))
  };
}

// ---- 数据加载 ----
function btaFetch(url) {
  if (typeof authFetch === 'function') return authFetch(url);
  var token = '';
  try { token = localStorage.getItem('sync_token') || ''; } catch (e) {}
  return fetch(url, { headers: token ? { 'Authorization': 'Bearer ' + token } : {} });
}

async function btaLoadBars(symbol, count, adjust) {
  var url = '/api/market/kline-stock/' + encodeURIComponent(symbol) + '?count=' + count + '&adjust=' + adjust;
  var res = await btaFetch(url);
  if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
  var data = await res.json();
  if (!data || !data.dates || !data.ohlc || !data.ohlc.length) throw new Error('返回数据为空');
  var bars = [];
  for (var i = 0; i < data.dates.length; i++) {
    var o = data.ohlc[i] || [];
    bars.push({
      date: data.dates[i],
      timestamp: Date.parse(data.dates[i] + 'T00:00:00+08:00'),
      open: Number(o[0]), close: Number(o[1]), low: Number(o[2]), high: Number(o[3]),
      volume: Number((data.volumesRaw && data.volumesRaw[i]) || (data.volumes && data.volumes[i]) || 0)
    });
  }
  return { bars: bars, name: data.name || '', symbol: data.symbol || symbol, adjust: data.adjust || adjust };
}

// ---- 格式化 ----
function btaFmtMoney(v) {
  if (!isFinite(v)) return v > 0 ? '∞' : '-∞';
  return (v >= 0 ? '' : '-') + '¥' + Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function btaFmtPct(v) {
  if (!isFinite(v)) return v > 0 ? '∞%' : '-∞%';
  return (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
}
function btaFmtNum(v) {
  if (!isFinite(v)) return v > 0 ? '∞' : '-∞';
  return v.toFixed(3);
}
function btaFmtStat(v, fmt) {
  if (fmt === 'int') return String(v || 0);
  if (fmt === 'pct') return (v >= 0 ? '+' : '') + (v || 0).toFixed(2) + '%';
  if (fmt === 'pct100') return ((v || 0) * 100).toFixed(2) + '%';
  if (fmt === 'money') return (v >= 0 ? '' : '-') + '¥' + Math.abs(v || 0).toFixed(2);
  if (fmt === 'num') return !isFinite(v) ? (v > 0 ? '∞' : '0') : v.toFixed(3);
  if (fmt === 'num1') return (v || 0).toFixed(1);
  return String(v);
}

// ---- UI ----
function btaGetStrategyParams(strat) {
  var params = {};
  (strat.params || []).forEach(function (p) {
    var el = document.getElementById('btaParam_' + p.key);
    var v = el ? Number(el.value) : p.value;
    if (!isFinite(v)) v = p.value;
    params[p.key] = v;
  });
  return params;
}

function btaRenderParams() {
  var sel = document.getElementById('btaStrategy');
  var strat = btaGetStrategy(sel ? sel.value : '');
  var box = document.getElementById('btaParams');
  if (!box) return;
  box.innerHTML = (strat.params || []).map(function (p) {
    return '<label class="bta-inline">' + p.label +
      ' <input type="number" id="btaParam_' + p.key + '" value="' + p.value + '" step="any"></label>';
  }).join('');
}

function btaReadConfig() {
  return {
    initialCapital: Number(document.getElementById('btaInitCap').value) || 100000,
    commission: Number(document.getElementById('btaCommission').value) || 0,
    minCommission: Number(document.getElementById('btaMinComm').value) || 0,
    stampDuty: Number(document.getElementById('btaStamp').value) || 0,
    slippage: Number(document.getElementById('btaSlippage').value) || 0,
    t1Rule: !!document.getElementById('btaT1').checked,
    priceLimit: !!document.getElementById('btaLimit').checked,
    processOrdersOnClose: !!document.getElementById('btaOnClose').checked,
    liquidateAtEnd: !!document.getElementById('btaLiqEnd').checked,
    allowShort: !!document.getElementById('btaAllowShort').checked
  };
}

function btaSaveSettings() {
  try {
    var strat = btaGetStrategy(document.getElementById('btaStrategy').value);
    localStorage.setItem(BTA_STORAGE_KEY, JSON.stringify({
      symbol: document.getElementById('btaSymbol').value,
      years: document.getElementById('btaYears').value,
      adjust: document.getElementById('btaAdjust').value,
      strategy: document.getElementById('btaStrategy').value,
      initCap: document.getElementById('btaInitCap').value,
      commission: document.getElementById('btaCommission').value,
      minComm: document.getElementById('btaMinComm').value,
      stamp: document.getElementById('btaStamp').value,
      slippage: document.getElementById('btaSlippage').value,
      allowShort: document.getElementById('btaAllowShort').checked,
      t1: document.getElementById('btaT1').checked,
      limit: document.getElementById('btaLimit').checked,
      onClose: document.getElementById('btaOnClose').checked,
      liqEnd: document.getElementById('btaLiqEnd').checked,
      params: btaGetStrategyParams(strat)
    }));
  } catch (e) {}
}

function btaRestoreSettings() {
  try {
    var raw = localStorage.getItem(BTA_STORAGE_KEY);
    if (!raw) return;
    var s = JSON.parse(raw);
    if (s.symbol) document.getElementById('btaSymbol').value = s.symbol;
    if (s.years) document.getElementById('btaYears').value = s.years;
    if (s.adjust) document.getElementById('btaAdjust').value = s.adjust;
    if (s.strategy) {
      var sel = document.getElementById('btaStrategy');
      if (sel) { sel.value = s.strategy; btaRenderParams(); }
    }
    if (s.params) {
      Object.keys(s.params).forEach(function (k) {
        var el = document.getElementById('btaParam_' + k);
        if (el) el.value = s.params[k];
      });
    }
    if (s.initCap) document.getElementById('btaInitCap').value = s.initCap;
    if (s.commission != null) document.getElementById('btaCommission').value = s.commission;
    if (s.minComm != null) document.getElementById('btaMinComm').value = s.minComm;
    if (s.stamp != null) document.getElementById('btaStamp').value = s.stamp;
    if (s.slippage != null) document.getElementById('btaSlippage').value = s.slippage;
    if (s.allowShort != null) document.getElementById('btaAllowShort').checked = !!s.allowShort;
    if (s.t1 != null) document.getElementById('btaT1').checked = !!s.t1;
    if (s.limit != null) document.getElementById('btaLimit').checked = !!s.limit;
    if (s.onClose != null) document.getElementById('btaOnClose').checked = !!s.onClose;
    if (s.liqEnd != null) document.getElementById('btaLiqEnd').checked = !!s.liqEnd;
  } catch (e) {}
}

function btaDrawEquity(canvas, result) {
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  var eq = result.equity || [];
  if (eq.length < 2) return;
  var padL = 70, padR = 20, padT = 20, padB = 30;
  var cw = W - padL - padR, ch = H - padT - padB;
  var min = Infinity, max = -Infinity;
  for (var i = 0; i < eq.length; i++) { if (eq[i] < min) min = eq[i]; if (eq[i] > max) max = eq[i]; }
  if (min === max) { min -= 1; max += 1; }
  var pad = (max - min) * 0.08;
  min -= pad; max += pad;

  ctx.strokeStyle = 'rgba(128,128,128,0.15)';
  ctx.lineWidth = 1;
  for (var g = 0; g <= 4; g++) {
    var y = padT + ch * g / 4;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
  }

  ctx.strokeStyle = '#4361ee';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (var j = 0; j < eq.length; j++) {
    var x = padL + cw * j / (eq.length - 1);
    var yy = padT + ch * (1 - (eq[j] - min) / (max - min));
    if (j === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
  }
  ctx.stroke();

  var dd = result.drawdownSeries || [];
  if (dd.length === eq.length) {
    var maxDD = Math.max.apply(null, dd) || 1;
    ctx.fillStyle = 'rgba(239,68,68,0.12)';
    ctx.beginPath();
    ctx.moveTo(padL, padT + ch);
    for (var k = 0; k < dd.length; k++) {
      var x2 = padL + cw * k / (dd.length - 1);
      var y2 = padT + ch - (dd[k] / maxDD) * ch * 0.25;
      ctx.lineTo(x2, y2);
    }
    ctx.lineTo(W - padR, padT + ch);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = '#888';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(btaFmtMoney(max), padL - 6, padT + 10);
  ctx.fillText(btaFmtMoney(min), padL - 6, padT + ch);
  ctx.textAlign = 'left';
  var c0 = result.candles && result.candles[0];
  var cN = result.candles && result.candles[result.candles.length - 1];
  if (c0) ctx.fillText(c0.date, padL, H - 8);
  if (cN) { ctx.textAlign = 'right'; ctx.fillText(cN.date, W - padR, H - 8); }
}

function btaRenderMetrics(m) {
  var box = document.getElementById('btaMetrics');
  if (!box) return;
  var items = [
    ['总收益率', btaFmtPct(m.totalReturnPct), m.totalReturnPct >= 0 ? 'pos' : 'neg'],
    ['年化收益', btaFmtPct(m.annualizedReturn), m.annualizedReturn >= 0 ? 'pos' : 'neg'],
    ['最大回撤', btaFmtPct(-m.maxDrawdownPct), 'neg'],
    ['夏普比率', btaFmtNum(m.sharpeRatio), m.sharpeRatio >= 0 ? 'pos' : 'neg'],
    ['索提诺比率', btaFmtNum(m.sortinoRatio), m.sortinoRatio >= 0 ? 'pos' : 'neg'],
    ['卡玛比率', btaFmtNum(m.calmarRatio), m.calmarRatio >= 0 ? 'pos' : 'neg'],
    ['胜率', btaFmtPct(m.winRate * 100), m.winRate >= 0.5 ? 'pos' : ''],
    ['盈亏比', btaFmtNum(m.profitFactor), ''],
    ['交易次数', String(m.totalTrades), ''],
    ['总手续费', btaFmtMoney(m.totalFees), ''],
    ['买入持有', btaFmtPct(m.buyHoldReturnPct), m.buyHoldReturnPct >= 0 ? 'pos' : 'neg'],
    ['超额收益', btaFmtPct(m.excessReturn), m.excessReturn >= 0 ? 'pos' : 'neg'],
    ['最大连亏', String(m.maxConsecutiveLosses), ''],
    ['期望收益', btaFmtMoney(m.expectancy), m.expectancy >= 0 ? 'pos' : 'neg'],
    ['平均持仓', btaFmtNum(m.avgHoldingBars) + ' 根', ''],
    ['年换手', btaFmtNum(m.annualTurnover) + ' 倍', '']
  ];
  box.innerHTML = items.map(function (it) {
    return '<div class="bta-metric"><div class="bta-metric-label">' + it[0] + '</div>' +
      '<div class="bta-metric-value bta-' + it[2] + '">' + it[1] + '</div></div>';
  }).join('');
}

function btaRenderStats(groups) {
  var box = document.getElementById('btaStats');
  if (!box) return;
  var cols = [{ key: 'all', label: '全部' }];
  if (groups.long.totalTrades > 0) cols.push({ key: 'long', label: '多头' });
  if (groups.short.totalTrades > 0) cols.push({ key: 'short', label: '空头' });
  var rows = [
    ['交易次数', 'totalTrades', 'int'], ['盈利次数', 'winTrades', 'int'], ['亏损次数', 'lossTrades', 'int'],
    ['胜率', 'winRate', 'pct100'], ['平均盈亏', 'avgPnl', 'money'], ['平均盈亏%', 'avgPnlPct', 'pct'],
    ['平均盈利', 'avgWin', 'money'], ['平均亏损', 'avgLoss', 'money'], ['盈亏比', 'avgWinLossRatio', 'num'],
    ['最大盈利', 'maxWin', 'money'], ['最大盈利占比', 'maxWinOfTotalProfit', 'pct'],
    ['最大亏损', 'maxLoss', 'money'], ['最大亏损占比', 'maxLossOfTotalLoss', 'pct'],
    ['平均持仓(根)', 'avgBars', 'num1'], ['平均盈利持仓', 'avgWinBars', 'num1'], ['平均亏损持仓', 'avgLossBars', 'num1']
  ];
  var html = '<table class="bta-table"><thead><tr><th>指标</th>';
  cols.forEach(function (c) { html += '<th>' + c.label + '</th>'; });
  html += '</tr></thead><tbody>';
  rows.forEach(function (r) {
    html += '<tr><td class="bta-td-label">' + r[0] + '</td>';
    cols.forEach(function (c) {
      var v = groups[c.key][r[1]];
      var cls = '';
      if (r[2] === 'money' || r[2] === 'pct') cls = v > 0 ? ' bta-pos' : (v < 0 ? ' bta-neg' : '');
      html += '<td class="' + cls.trim() + '">' + btaFmtStat(v, r[2]) + '</td>';
    });
    html += '</tr>';
  });
  html += '</tbody></table>';
  box.innerHTML = html;
}

function btaRenderMonthly(monthly) {
  var box = document.getElementById('btaMonthly');
  if (!box) return;
  if (!monthly || !monthly.length) { box.innerHTML = '<div class="bta-muted">无数据</div>'; return; }
  var html = '<table class="bta-table"><thead><tr><th>月份</th><th>收益率</th></tr></thead><tbody>';
  monthly.forEach(function (m) {
    html += '<tr><td>' + m.month + '</td><td class="' + (m.returnPct >= 0 ? 'bta-pos' : 'bta-neg') + '">' +
      (m.returnPct >= 0 ? '+' : '') + m.returnPct.toFixed(2) + '%</td></tr>';
  });
  box.innerHTML = html + '</tbody></table>';
}

function btaRenderYearly(yearly) {
  var box = document.getElementById('btaYearly');
  if (!box) return;
  if (!yearly || !yearly.length) { box.innerHTML = '<div class="bta-muted">无数据</div>'; return; }
  var html = '<table class="bta-table"><thead><tr><th>年份</th><th>收益率</th></tr></thead><tbody>';
  yearly.forEach(function (y) {
    html += '<tr><td>' + y.year + '</td><td class="' + (y.returnPct >= 0 ? 'bta-pos' : 'bta-neg') + '">' +
      (y.returnPct >= 0 ? '+' : '') + y.returnPct.toFixed(2) + '%</td></tr>';
  });
  box.innerHTML = html + '</tbody></table>';
}

function btaRenderTrades(trades) {
  var box = document.getElementById('btaTrades');
  var cnt = document.getElementById('btaTradeCount');
  if (cnt) cnt.textContent = '共 ' + trades.length + ' 笔';
  if (!box) return;
  if (!trades.length) { box.innerHTML = '<div class="bta-muted">没有交易</div>'; return; }
  var list = trades.slice(-300).reverse();
  var html = '<table class="bta-table"><thead><tr><th>#</th><th>方向</th><th>入场</th><th>出场</th><th>入场价</th><th>出场价</th><th>数量</th><th>净盈亏</th><th>收益率</th><th>持仓</th><th>原因</th></tr></thead><tbody>';
  list.forEach(function (t, i) {
    var cls = t.netPnl >= 0 ? 'bta-pos' : 'bta-neg';
    html += '<tr><td>' + (trades.length - i) + '</td><td>' + (t.direction === 'long' ? '多' : '空') + '</td>' +
      '<td>' + (t.entryDate || '') + '</td><td>' + (t.exitDate || '') + '</td>' +
      '<td>' + t.entryPrice.toFixed(2) + '</td><td>' + t.exitPrice.toFixed(2) + '</td><td>' + t.qty + '</td>' +
      '<td class="' + cls + '">' + (t.netPnl >= 0 ? '+' : '') + t.netPnl.toFixed(2) + '</td>' +
      '<td class="' + cls + '">' + (t.returnPct >= 0 ? '+' : '') + t.returnPct.toFixed(2) + '%</td>' +
      '<td>' + t.holdingBars + '</td><td>' + (typeof esc === 'function' ? esc(t.exitReason || '') : (t.exitReason || '')) + '</td></tr>';
  });
  box.innerHTML = html + '</tbody></table>';
}

function btaRenderWarnings(warnings) {
  var card = document.getElementById('btaWarnCard');
  var box = document.getElementById('btaWarnings');
  if (!card || !box) return;
  if (!warnings || !warnings.length) { card.style.display = 'none'; box.innerHTML = ''; return; }
  card.style.display = '';
  box.innerHTML = warnings.map(function (w) { return '<div class="bta-warn-item">⚠️ ' + w + '</div>'; }).join('');
}

function btaRenderResult(result) {
  var wrap = document.getElementById('btaResult');
  if (wrap) wrap.style.display = 'block';
  btaRenderMetrics(result.metrics);
  var canvas = document.getElementById('btaEquityChart');
  if (canvas) btaDrawEquity(canvas, result);
  btaRenderStats(btaGroupStats(result.trades));
  btaRenderMonthly(result.monthlyReturns);
  btaRenderYearly(result.yearlyReturns);
  btaRenderTrades(result.trades);
  btaRenderWarnings(result.warnings);
}

async function btaSearchSymbol() {
  var input = document.getElementById('btaSymbol');
  var q = (input ? input.value : '').trim();
  if (!q) { if (typeof showToast === 'function') showToast('请输入代码或名称', 'info'); return; }
  try {
    var res = await btaFetch('/api/market/search?q=' + encodeURIComponent(q));
    var data = await res.json();
    var list = (data && data.results) || [];
    if (!list.length) { if (typeof showToast === 'function') showToast('未找到匹配标的', 'info'); return; }
    var first = list[0];
    if (input) input.value = first.symbol;
    var nameEl = document.getElementById('btaSymbolName');
    if (nameEl) nameEl.textContent = first.name || '';
    if (typeof showToast === 'function') showToast('已选择 ' + first.symbol + ' ' + (first.name || ''), 'success');
  } catch (e) {
    if (typeof showToast === 'function') showToast('搜索失败：' + e.message, 'error');
  }
}

async function btaRun() {
  var statusEl = document.getElementById('btaStatus');
  var runBtn = document.getElementById('btaRunBtn');
  var symInput = document.getElementById('btaSymbol');
  var symbol = (symInput ? symInput.value : '').trim().toLowerCase();
  if (!symbol) { if (typeof showToast === 'function') showToast('请输入标的代码', 'error'); return; }
  if (runBtn) { runBtn.disabled = true; runBtn.textContent = '⏳ 运行中...'; }
  if (statusEl) statusEl.textContent = '加载数据中...';
  try {
    var years = document.getElementById('btaYears').value;
    var count = BTA_YEARS_TO_COUNT[years] || 2500;
    var adjust = document.getElementById('btaAdjust').value;
    var loaded = await btaLoadBars(symbol, count, adjust);
    if (!loaded.bars.length) throw new Error('没有 K 线数据');
    if (statusEl) statusEl.textContent = '计算指标与信号...';
    var strategyId = document.getElementById('btaStrategy').value;
    var strat = btaGetStrategy(strategyId);
    var params = btaGetStrategyParams(strat);
    var cfg = btaReadConfig();
    var signals = strat.gen(loaded.bars, params, cfg);
    if (statusEl) statusEl.textContent = '撮合与统计...';
    var result = btaRunBacktest(loaded.bars, cfg, signals);
    result.symbol = loaded.symbol;
    result.name = loaded.name;
    result.strategyId = strategyId;
    result.strategyName = strat.name;
    btaRenderResult(result);
    if (statusEl) statusEl.textContent = '完成：' + loaded.bars.length + ' 根 K 线，' + result.trades.length + ' 笔交易';
    btaSaveSettings();
  } catch (e) {
    if (statusEl) statusEl.textContent = '失败：' + e.message;
    if (typeof showToast === 'function') showToast('回测失败：' + e.message, 'error');
  } finally {
    if (runBtn) { runBtn.disabled = false; runBtn.textContent = '▶ 运行回测'; }
  }
}

function btaInit() {
  var sel = document.getElementById('btaStrategy');
  if (sel) {
    sel.innerHTML = BTA_STRATEGIES.map(function (s) {
      return '<option value="' + s.id + '">' + s.name + '</option>';
    }).join('');
  }
  btaRenderParams();
  btaRestoreSettings();
  var symInput = document.getElementById('btaSymbol');
  if (symInput && !symInput.value && typeof btSharedGetSymbol === 'function') {
    var shared = btSharedGetSymbol();
    if (shared && shared.symbol) {
      symInput.value = shared.symbol;
      var nameEl = document.getElementById('btaSymbolName');
      if (nameEl) nameEl.textContent = shared.name || '';
    }
  }
  window.performGlobalSearch = function (q) {
    var ql = String(q || '').trim().toLowerCase();
    if (!ql) return [];
    var pool = [];
    try {
      if (typeof btSharedGetRecent === 'function') {
        btSharedGetRecent().forEach(function (x) { pool.push([x.symbol, x.name]); });
      }
    } catch (e) {}
    var seen = {}, out = [];
    pool.forEach(function (x) {
      if (seen[x[0]]) return;
      if (x[0].indexOf(ql) === -1 && String(x[1] || '').indexOf(ql) === -1) return;
      seen[x[0]] = 1;
      out.push({
        label: '🤖 ' + x[0] + ' · ' + (x[1] || ''),
        sublabel: '用它运行策略回测',
        onClick: function () {
          var inp = document.getElementById('btaSymbol');
          if (inp) inp.value = x[0];
          var n = document.getElementById('btaSymbolName');
          if (n) n.textContent = x[1] || '';
        }
      });
    });
    return out.slice(0, 8);
  };
  if (typeof window.openLoginModal !== 'function') {
    window.openLoginModal = function () { window.location.href = 'index.html'; };
  }
  if (typeof window.handleLogout !== 'function') {
    window.handleLogout = function () { window.location.href = 'index.html'; };
  }
}

if (typeof document !== 'undefined') {
  try { btaInit(); } catch (e) { /* 测试环境无真实 DOM 时忽略 */ }
}
