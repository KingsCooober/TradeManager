// 估值历史回填 —— valuation_history 表
//
// 问题：valuation_history 是 2026-12-01 上线的，靠「每日首次访问落一行」慢慢积累，
//   上线即空白。用户打开每日复盘的「估值温度」模块时，温度计走势图和详情弹窗
//   只有 1~2 个点，画不出任何历史走势，看起来就是「看不到历史估值」。
//
// 解法：蛋卷另有一个「单指数 PE 历史」接口（快照接口不带历史）：
//   https://danjuanfunds.com/djapi/index_eva/pe_history/{code}?day=all
//   返回该指数 2016-12 以来逐月 PE 序列（约 516 点），真实历史，非拟合。
//   用它回填 valuation_history 的月频行，并自行算 expanding 百分位（口径与蛋卷一致：
//   样本 = 上市/起始以来截至当日，百分位 = 前缀中 ≤ 当日值的占比）。
//
// 用法：
//   node server/backfill-valuation.js                  # 全量回填（63 指数，2016 起）
//   node server/backfill-valuation.js --codes=SH000300 # 只回填指定指数
//   node server/backfill-valuation.js --dry             # 只统计不写库
//
// ★ 只写 valuation_history，不触碰 market_history / trades 等任何其它表。
// ★ 回填行的 payload 用 {date, items:[...]} 包装形状（getValuationHistory 已兼容）。

const path = require('path');
const https = require('https');
const sqlite3 = require('sqlite3').verbose();

try { require('dns').setDefaultResultOrder('ipv4first'); } catch (e) {}

const DB_PATH = path.join(__dirname, 'data.db');
const SNAPSHOT_URL = 'https://danjuanfunds.com/djapi/index_eva/dj';
const PE_HISTORY_URL = 'https://danjuanfunds.com/djapi/index_eva/pe_history/';

function httpsGetText(url) {
  return new Promise(function (resolve, reject) {
    const u = new URL(url);
    const req = https.get({
      host: u.host,
      path: u.pathname + u.search,
      family: 4,
      timeout: 25000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0',
        'Accept': 'application/json',
        'Accept-Encoding': 'identity',
        'Connection': 'close'
      }
    }, function (res) {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { buf += c; });
      res.on('end', function () { resolve(buf); });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

async function getJSON(url) {
  const text = await httpsGetText(url);
  try { return JSON.parse(text); } catch (e) { throw new Error('JSON 解析失败: ' + text.slice(0, 100)); }
}

// 当前快照的指数清单（code → {name, pe, pb, ...}），回填时用作静态字段来源
async function fetchSnapshotMap() {
  const json = await getJSON(SNAPSHOT_URL);
  const items = (json && json.data && json.data.items) || [];
  const map = {};
  items.forEach(function (it) {
    if (!it || !it.index_code) return;
    map[it.index_code] = {
      code: it.index_code,
      name: it.name || '',
      pb: (it.pb > 0) ? Math.round(it.pb * 1000) / 1000 : null,
      pbPct: (it.pb_percentile > 0) ? Math.round(it.pb_percentile * 1000) / 1000 : null,
      roe: (it.roe > 0) ? Math.round(it.roe * 1000) / 1000 : null,
      dividendYield: (it.yeild > 0) ? Math.round(it.yeild * 1000) / 1000 : null,
      evaType: it.eva_type || ''
    };
  });
  return map;
}

// 单指数 PE 历史：返回 [{date:'YYYY-MM-DD', pe:Number}] 升序
async function fetchPeHistory(code) {
  const json = await getJSON(PE_HISTORY_URL + encodeURIComponent(code) + '?day=all');
  const rows = (json && json.data && json.data.index_eva_pe_growths) || [];
  const out = [];
  rows.forEach(function (r) {
    if (!r || !r.ts || !(r.pe > 0)) return;
    // 蛋卷 ts 是 UTC 毫秒；按东八区取日期，避免月初/月末错位一天
    const d = new Date(r.ts + 8 * 3600 * 1000);
    out.push({ date: d.toISOString().slice(0, 10), pe: Math.round(r.pe * 100) / 100 });
  });
  out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  return out;
}

// expanding 百分位：与蛋卷「上市以来百分位」同口径（前缀 ≤ 当日占比）
function calcExpandingPercentile(peSeries) {
  const sorted = [];
  const out = [];
  peSeries.forEach(function (row) {
    const v = row.pe;
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
    sorted.splice(lo, 0, v);
    let a = 0, b = sorted.length;
    while (a < b) { const m = (a + b) >> 1; if (sorted[m] <= v) a = m + 1; else b = m; }
    out.push({ date: row.date, pe: v, pePct: Math.round((a / sorted.length) * 1000) / 1000 });
  });
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const dry = args.indexOf('--dry') >= 0;
  const codesArg = args.find(function (a) { return a.indexOf('--codes=') === 0; });
  const onlyCodes = codesArg ? codesArg.slice('--codes='.length).split(',').map(s => s.trim()).filter(Boolean) : null;

  console.log('===== 估值历史回填 =====' + (dry ? '（dry-run，不写库）' : ''));

  const db = new sqlite3.Database(DB_PATH);
  const all = (sql, a) => new Promise((res, rej) => db.all(sql, a || [], (e, r) => (e ? rej(e) : res(r))));
  const run = (sql, a) => new Promise((res, rej) => db.run(sql, a || [], function (e) { e ? rej(e) : res(this.changes); }));

  await run(`CREATE TABLE IF NOT EXISTS valuation_history (
    date TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    item_count INTEGER DEFAULT 0,
    fetched_at TEXT,
    source TEXT DEFAULT 'danjuan'
  )`);

  console.log('1) 拉当前快照（取指数清单与静态字段）...');
  let snapshotMap;
  try {
    snapshotMap = await fetchSnapshotMap();
  } catch (e) {
    console.error('   快照接口失败，无法确定指数清单:', e.message);
    db.close();
    process.exit(1);
  }
  let codes = Object.keys(snapshotMap);
  if (onlyCodes) codes = codes.filter(function (c) { return onlyCodes.indexOf(c) >= 0; });
  console.log('   指数 ' + codes.length + ' 个');

  console.log('2) 逐指数拉 PE 历史（day=all，约 516 月/只）...');
  // byDate[date] = { CODE: {pe, pePct, ...} }
  const byDate = {};
  let okCount = 0, failCount = 0;
  for (const code of codes) {
    try {
      const raw = await fetchPeHistory(code);
      if (raw.length === 0) { failCount++; continue; }
      const pct = calcExpandingPercentile(raw);
      const base = snapshotMap[code];
      pct.forEach(function (row) {
        if (!byDate[row.date]) byDate[row.date] = {};
        byDate[row.date][code] = {
          code: code,
          name: base.name,
          pe: row.pe,
          pePct: row.pePct,
          // ★ 蛋卷 PE 历史接口只给 PE，不给当时的 PB/ROE/股息率。
          //   这些字段一律留 null，绝不能填当前值——填了就会在图上画出一条
          //   「十年 PB 温度恒定不动」的假平线，比没有更误导。
          pb: null, pbPct: null, roe: null,
          dividendYield: null, evaType: '',
          ts: null,
          backfilled: true
        };
      });
      okCount++;
    } catch (e) {
      failCount++;
    }
    // 温和限速，别把蛋卷打挂
    await new Promise(r => setTimeout(r, 120));
  }
  console.log('   成功 ' + okCount + ' 个指数，失败/无数据 ' + failCount + ' 个');

  const dates = Object.keys(byDate).sort();
  console.log('3) 待写入日期 ' + dates.length + ' 个：' + (dates[0] || '-') + ' ~ ' + (dates[dates.length - 1] || '-'));

  if (dry) {
    console.log('   dry-run，示例首行:', dates[0], '指数数=', dates[0] ? Object.keys(byDate[dates[0]]).length : 0);
    db.close();
    return;
  }

  console.log('4) 写库（合并到已有行，保留原数据）...');
  // ★ 关键：不能「同一天已有行就跳过」。历史上有两套回填（csindex 的 CSI 代码体系、
  //   蛋卷的 SH/SZ/CSIH 代码体系），它们覆盖的是不同指数集合；若整天跳过，
  //   蛋卷体系那批指数就永远没有历史（表现为某些指数走势图只有 7 个点）。
  //   正确做法：把新指数合并进同一天的 items 里，按 code 去重，已有 code 不覆盖。
  let mergedDays = 0, newDays = 0, addedItems = 0;
  const existingRows = await all('SELECT date, payload, source FROM valuation_history');
  const existingMap = {};
  existingRows.forEach(function (r) {
    let items = [];
    try {
      const p = JSON.parse(r.payload);
      items = Array.isArray(p) ? p : (Array.isArray(p && p.items) ? p.items : []);
    } catch (e) { /* 坏行当空处理 */ }
    existingMap[r.date] = { items: items, source: r.source || '' };
  });

  for (const date of dates) {
    const incoming = Object.keys(byDate[date]).map(function (c) { return byDate[date][c]; });
    if (incoming.length === 0) continue;

    const exist = existingMap[date];
    if (!exist) {
      const payload = JSON.stringify({ date: date, items: incoming, backfilled: true });
      await run(
        `INSERT INTO valuation_history (date, payload, item_count, fetched_at, source)
         VALUES (?, ?, ?, ?, 'danjuan-backfill')
         ON CONFLICT(date) DO NOTHING`,
        [date, payload, incoming.length, new Date().toISOString()]);
      newDays++;
      addedItems += incoming.length;
      continue;
    }

    // 已有该日：只补缺失的 code，不覆盖原有值（原快照可能是真实当日抓取）
    const have = {};
    exist.items.forEach(function (i) { if (i && i.code) have[i.code] = true; });
    const toAdd = incoming.filter(function (i) { return !have[i.code]; });
    if (toAdd.length === 0) continue;

    const mergedItems = exist.items.concat(toAdd);
    // 该日原本就是回填来源 → 保持回填标记；原本是真实快照 → 保留真实来源与形状
    const wasBackfill = /backfill/.test(exist.source);
    const payload = JSON.stringify(
      wasBackfill
        ? { date: date, items: mergedItems, backfilled: true }
        : mergedItems
    );
    await run(
      `UPDATE valuation_history SET payload = ?, item_count = ? WHERE date = ?`,
      [payload, mergedItems.length, date]);
    mergedDays++;
    addedItems += toAdd.length;
  }
  console.log('   新增 ' + newDays + ' 天，合并进已有行 ' + mergedDays + ' 天，累计补充指数点 ' + addedItems);

  const summary = await all('SELECT COUNT(*) n, MIN(date) mn, MAX(date) mx FROM valuation_history');
  console.log('===== 完成：valuation_history 现共 ' + summary[0].n + ' 行（' + summary[0].mn + ' ~ ' + summary[0].mx + '）=====');
  db.close();
}

// 仅作为 CLI 脚本运行：node server/backfill-valuation.js
// （不做 module.exports 自动执行，避免被 require 时误跑全量联网回填）
if (require.main === module) {
  main().catch(function (e) {
    console.error('回填失败:', e.message);
    process.exit(1);
  });
}
