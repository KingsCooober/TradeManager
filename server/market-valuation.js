// 指数估值快照（蛋卷基金指数估值 API）
// 数据源：https://danjuanfunds.com/djapi/index_eva/dj
//   一次返回 63 个指数：index_code(SH000300) name(沪深300) pe pe_percentile(0~1)
//   pb pb_percentile roe yeild(股息率) eva_type(low/mid/high) ts(更新时间戳)
//   百分位是蛋卷基于上市以来数据算好的，直接可用；每日更新一次（ts 字段可见）。
// 落库：valuation_history 表（date PK, payload JSON）——自存历史后才能画「百分位走势」，
//   蛋卷只给当下快照，历史序列必须自己积累。
// 缓存：内存 2 小时；蛋卷数据每日一更，无需高频拉取。

const path = require('path');
const https = require('https');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = path.join(__dirname, 'data.db');
let _db = null;
function getDB() {
  if (!_db) {
    _db = new sqlite3.Database(DB_PATH);
    _db.run('PRAGMA journal_mode = WAL');
    _db.run('PRAGMA busy_timeout = 5000');
  }
  return _db;
}

// 与 market-history 同款：周六回退周五、周日回退上周五
function getLastTradingDate() {
  const now = new Date();
  const day = now.getDay();
  if (day === 0) now.setDate(now.getDate() - 2);
  else if (day === 6) now.setDate(now.getDate() - 1);
  return now.toISOString().slice(0, 10);
}

const CACHE_TTL = 2 * 60 * 60 * 1000; // 2 小时
let _cache = null; // { data, ts }

const DANJUAN_URL = 'https://danjuanfunds.com/djapi/index_eva/dj';

function httpsGetJSON(url) {
  return new Promise(function (resolve, reject) {
    const u = new URL(url);
    const req = https.get({
      host: u.host,
      path: u.pathname + u.search,
      family: 4,
      timeout: 15000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0',
        'Accept': 'application/json'
      }
    }, function (res) {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      let buf = '';
      res.on('data', function (c) { buf += c; });
      res.on('end', function () {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('JSON 解析失败: ' + e.message)); }
      });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

// 蛋卷单条 → 归一化结构；pe/pb/百分位为 0 或缺失时保留 null（部分指数无 PE 如地产）
function normalizeItem(it) {
  if (!it || !it.index_code) return null;
  const pct = function (v) { return (v === null || v === undefined || v <= 0) ? null : Math.round(v * 1000) / 1000; };
  return {
    code: it.index_code,                // SH000300 / SZ399006 / CSIH30533 / HKHSI / SP500
    name: it.name || '',
    pe: (it.pe > 0) ? Math.round(it.pe * 100) / 100 : null,
    pePct: pct(it.pe_percentile),       // 0~1，蛋卷基于上市以来
    pb: (it.pb > 0) ? Math.round(it.pb * 1000) / 1000 : null,
    pbPct: pct(it.pb_percentile),
    roe: (it.roe > 0) ? Math.round(it.roe * 1000) / 1000 : null,
    dividendYield: (it.yeild > 0) ? Math.round(it.yeild * 1000) / 1000 : null,
    evaType: it.eva_type || '',         // low / mid / high（蛋卷评级）
    ts: it.ts || 0
  };
}

// 拉取全量快照（带 2h 内存缓存）；force=true 强制绕缓存
async function getValuationSnapshot(force) {
  if (!force && _cache && (Date.now() - _cache.ts) < CACHE_TTL) {
    return _cache.data;
  }
  const raw = await httpsGetJSON(DANJUAN_URL);
  const items = (raw && raw.data && raw.data.items) || [];
  if (!items.length) throw new Error('蛋卷估值接口返回空列表');
  const list = items.map(normalizeItem).filter(Boolean);
  const data = {
    count: list.length,
    updatedAt: Math.max.apply(null, list.map(function (i) { return i.ts || 0; })),
    fetchedAt: new Date().toISOString(),
    items: list
  };
  _cache = { data: data, ts: Date.now() };
  return data;
}

// ---------- 落库（每日一行，payload 存全量 JSON） ----------

function initValuationTable() {
  const db = getDB();
  db.run(`CREATE TABLE IF NOT EXISTS valuation_history (
    date TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    item_count INTEGER DEFAULT 0,
    fetched_at TEXT,
    source TEXT DEFAULT 'danjuan'
  )`);
}

// 把快照写入当日行（非交易日写入上一交易日，与 market_history 口径一致）
function recordValuationSnapshot(snapshot) {
  const date = getLastTradingDate();
  const db = getDB();
  return new Promise(function (resolve) {
    db.run(`INSERT INTO valuation_history (date, payload, item_count, fetched_at, source)
      VALUES (?, ?, ?, ?, 'danjuan')
      ON CONFLICT(date) DO UPDATE SET
        payload=excluded.payload,
        item_count=excluded.item_count,
        fetched_at=excluded.fetched_at`,
      [date, JSON.stringify(snapshot.items), snapshot.count, new Date().toISOString()],
      function (err) {
        if (err) console.warn('[market-valuation] 快照记录失败:', err.message);
        resolve(err ? false : true);
      });
  });
}

// 取历史行（date ASC，最近 days 行）；rows=[{date, items:[...]}, ...]
function getValuationHistory(days) {
  const n = Math.min(Math.max(days || 365, 1), 2600);
  const db = getDB();
  return new Promise(function (resolve, reject) {
    db.all('SELECT date, payload, item_count, fetched_at FROM valuation_history ORDER BY date DESC LIMIT ?',
      [n], function (err, rows) {
        if (err) return reject(err);
        const out = (rows || []).reverse().map(function (r) {
          let items = [];
          try {
            const parsed = JSON.parse(r.payload);
            // 兼容两种形状：蛋卷快照行 payload = items 数组；回填行 payload = {date, items:[...]} 包装对象
            items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.items) ? parsed.items : []);
          } catch (e) { /* 跳过坏行 */ }
          return { date: r.date, itemCount: r.item_count, items: items };
        });
        resolve(out);
      });
  });
}

// 取某指数的百分位时间序列（供前端画折线）
// 返回 [{date, pe, pePct, pb, pbPct}]（该指数在每行里的值，缺失日期跳过）
function getIndexTrend(code, days) {
  return getValuationHistory(days).then(function (rows) {
    const out = [];
    rows.forEach(function (r) {
      const hit = (r.items || []).find(function (i) { return i.code === code; });
      if (hit) {
        out.push({ date: r.date, pe: hit.pe, pePct: hit.pePct, pb: hit.pb, pbPct: hit.pbPct });
      }
    });
    return out;
  });
}

module.exports = {
  getValuationSnapshot,
  recordValuationSnapshot,
  getValuationHistory,
  getIndexTrend,
  initValuationTable,
  getLastTradingDate
};
