'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setupBrowserMock, teardownBrowserMock, loadFrontendScripts } = require('../helpers/browser-mock');

function makeBars(n) {
  const bars = [];
  for (let i = 0; i < n; i++) {
    const date = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
    const open = i === 0 ? 10 : bars[i - 1].close;
    const close = 10 + Math.sin(i / 6) * 1.5 + i * 0.02;
    bars.push({
      date: date,
      timestamp: Date.parse(date + 'T00:00:00+08:00'),
      open: open,
      high: Math.max(open, close) * 1.005,
      low: Math.min(open, close) * 0.995,
      close: close,
      volume: 1000
    });
  }
  return bars;
}

describe('backtest-auto.js 策略回测引擎', () => {
  before(() => {
    setupBrowserMock();
    loadFrontendScripts(['utils.js', 'backtest-auto.js']);
  });

  after(() => {
    teardownBrowserMock();
  });

  test('btaSanitizeCandles 修复非法值', () => {
    const out = btaSanitizeCandles([
      { date: '2020-01-01', open: NaN, high: 12, low: 8, close: 10, volume: -5 },
      { date: '2020-01-02', open: 10, high: 7, low: 9, close: 15, volume: 100 }
    ]);
    assert.equal(out.length, 2);
    assert.equal(out[0].open, 1);
    assert.equal(out[0].volume, 0);
    assert.equal(out[1].high, 9);
    assert.equal(out[1].low, 7);
    assert.equal(out[1].close, 9);
  });

  test('btaMA 计算正确', () => {
    const ma = btaMA([1, 2, 3, 4, 5], 3);
    assert.equal(ma[0], null);
    assert.equal(ma[1], null);
    assert.equal(ma[2], 2);
    assert.equal(ma[3], 3);
    assert.equal(ma[4], 4);
  });

  test('btaComputeMetrics 胜率/收益/回撤', () => {
    const trades = [
      { netPnl: 100, commission: 10, returnPct: 10, holdingBars: 5 },
      { netPnl: -50, commission: 10, returnPct: -5, holdingBars: 3 },
      { netPnl: 200, commission: 10, returnPct: 20, holdingBars: 7 }
    ];
    const equity = [100000, 101000, 100500, 101200];
    const candles = makeBars(4);
    const m = btaComputeMetrics({ trades, equity, candles, config: { initialCapital: 100000 }, totalBars: 4 });
    assert.equal(m.totalTrades, 3);
    assert.equal(m.winTrades, 2);
    assert.equal(m.lossTrades, 1);
    assert.ok(Math.abs(m.winRate - 2 / 3) < 1e-9);
    assert.equal(m.totalReturn, 250);
    assert.equal(m.totalFees, 30);
    assert.equal(m.grossProfit, 300);
    assert.equal(m.grossLoss, 50);
    assert.equal(m.avgWin, 150);
    assert.equal(m.avgLoss, 50);
    assert.equal(m.profitFactor, 6);
    assert.ok(m.maxDrawdown > 0);
    assert.equal(m.buyHoldReturnPct, (candles[3].close - candles[0].open) / candles[0].open * 100);
  });

  test('btaTradeStats 与 DetailedStatsView 口径一致', () => {
    const trades = [
      { netPnl: 100, returnPct: 10, holdingBars: 5 },
      { netPnl: -50, returnPct: -5, holdingBars: 3 },
      { netPnl: 200, returnPct: 20, holdingBars: 7 }
    ];
    const s = btaTradeStats(trades);
    assert.equal(s.totalTrades, 3);
    assert.equal(s.winTrades, 2);
    assert.equal(s.lossTrades, 1);
    assert.ok(Math.abs(s.winRate - 2 / 3) < 1e-9);
    assert.ok(Math.abs(s.avgPnl - 250 / 3) < 1e-9);
    assert.equal(s.maxWin, 200);
    assert.equal(s.maxLoss, 50);
    assert.ok(Math.abs(s.maxWinOfTotalProfit - 200 / 300 * 100) < 1e-9);
    assert.ok(Math.abs(s.maxLossOfTotalLoss - 50 / 50 * 100) < 1e-9);
    assert.ok(Math.abs(s.avgBars - 5) < 1e-9);
  });

  test('双均线策略在构造数据上产生信号', () => {
    const bars = makeBars(60);
    const sigs = btaStratMaCross(bars, { fast: 3, slow: 10 }, { allowShort: false });
    assert.ok(Array.isArray(sigs));
    assert.ok(sigs.length > 0);
    assert.ok(sigs.every(s => s.barIndex >= 0 && s.barIndex < bars.length));
  });

  test('btaRunBacktest 产生交易与权益序列', () => {
    const bars = makeBars(120);
    const sigs = btaStratMaCross(bars, { fast: 3, slow: 10 }, { allowShort: false });
    const result = btaRunBacktest(bars, { initialCapital: 100000, lotSize: 100 }, sigs);
    assert.equal(result.equity.length, bars.length);
    assert.ok(result.trades.length > 0);
    assert.equal(result.barSnapshots.length, bars.length);
    assert.ok(result.metrics.totalTrades === result.trades.length);
    assert.ok(result.trades.every(t => typeof t.netPnl === 'number'));
  });

  test('btaGroupStats 分组统计', () => {
    const trades = [
      { direction: 'long', netPnl: 100, returnPct: 10, holdingBars: 5 },
      { direction: 'short', netPnl: -50, returnPct: -5, holdingBars: 3 }
    ];
    const g = btaGroupStats(trades);
    assert.equal(g.all.totalTrades, 2);
    assert.equal(g.long.totalTrades, 1);
    assert.equal(g.short.totalTrades, 1);
    assert.equal(g.long.winTrades, 1);
    assert.equal(g.short.lossTrades, 1);
  });
});
