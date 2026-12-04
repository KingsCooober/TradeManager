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

// ---------- 补充源：蛋卷未收录但用户关心的指数 ----------
// 科创综指 SH000680：蛋卷 63 清单没有；中证官网 perf 接口有每日 PE-TTM（2024-10 起有数据）。
// 当日 PE 从中证官网拿；PE 百分位用库里 valuation_history 的该指数 PE 序列现算（与回填同口径）。

const CSINDEX_PERF_URL = 'https://www.csindex.com.cn/csindex-home/perf/index-perf';
// 2026-12-01：科创综指 SH000680 曾接入，但中证官网该指数 peg 数据不自洽
// （10 月末两次盈利口径跳变 58→47→35，且绝对值 38.87 远低于科创50 的 64.37），已撤销。
// 如未来官网修正或找到可信源，可在此追加 { code, name, csCode }。
const EXTRA_INDICES = [];

// 从 valuation_history 重建某指数的 PE 序列（升序日期），返回 {dates, values}
function loadIndexPESeries(code) {
  return new Promise(function (resolve) {
    const db = getDB();
    db.all('SELECT date, payload FROM valuation_history ORDER BY date', [], function (err, rows) {
      if (err || !rows || !rows.length) return resolve({ dates: [], values: [] });
      const dates = [];
      const values = [];
      rows.forEach(function (r) {
        try {
          const parsed = JSON.parse(r.payload);
          const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.items) ? parsed.items : []);
          const hit = items.find(function (i) { return i.code === code && i.pe != null; });
          if (hit) { dates.push(r.date); values.push(hit.pe); }
        } catch (e) { /* 跳过坏行 */ }
      });
      resolve({ dates: dates, values: values });
    });
  });
}

// 序列 + 当日 PE → 百分位（bisect_right / n，与回填脚本同口径）
function pePercentileFromSeries(series, pe) {
  const values = (series && series.values) || [];
  if (!values.length || pe == null) return null;
  const sorted = values.slice().sort(function (a, b) { return a - b; });
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= pe) lo = mid + 1; else hi = mid; }
  return Math.round((lo / sorted.length) * 1000) / 1000;
}

// 拉中证官网某指数最近一个交易日的 PE-TTM
function fetchCSIndexPE(csCode) {
  const end = new Date();
  const start = new Date(end.getTime() - 14 * 24 * 3600 * 1000);
  const fmt = function (d) { return d.toISOString().slice(0, 10).replace(/-/g, ''); };
  const url = CSINDEX_PERF_URL + '?indexCode=' + csCode + '&startDate=' + fmt(start) + '&endDate=' + fmt(end);
  return httpsGetJSON(url).then(function (raw) {
    const rows = (raw && raw.data) || [];
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i] && rows[i].peg) {
        const d = rows[i].tradeDate; // yyyyMMdd
        return { pe: Math.round(rows[i].peg * 100) / 100, date: d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) };
      }
    }
    return null;
  }).catch(function () { return null; });
}

// 蛋卷清单追加补充指数（SH000680 等）；并发拉取，失败静默跳过
function appendExtraIndices(list) {
  return Promise.all(EXTRA_INDICES.map(function (meta) {
    if (list.some(function (i) { return i.code === meta.code; })) return null; // 蛋卷已有则不重复
    return Promise.all([fetchCSIndexPE(meta.csCode), loadIndexPESeries(meta.code)])
      .then(function (rs) {
        const peInfo = rs[0];
        const series = rs[1];
        if (!peInfo || !series.values.length) return null;
        const pePct = pePercentileFromSeries(series, peInfo.pe);
        return {
          code: meta.code,
          name: meta.name,
          pe: peInfo.pe,
          pePct: pePct,
          pb: null,
          pbPct: null,
          roe: null,
          dividendYield: null,
          evaType: pePct == null ? '' : (pePct < 0.3 ? 'low' : (pePct < 0.7 ? 'mid' : 'high')),
          ts: Date.now()
        };
      }).catch(function () { return null; });
  })).then(function (extras) {
    extras.forEach(function (e) { if (e) list.push(e); });
    return list;
  });
}

// 拉取全量快照（带 2h 内存缓存）；force=true 强制绕缓存
async function getValuationSnapshot(force) {
  if (!force && _cache && (Date.now() - _cache.ts) < CACHE_TTL) {
    return _cache.data;
  }
  const raw = await httpsGetJSON(DANJUAN_URL);
  const items = (raw && raw.data && raw.data.items) || [];
  if (!items.length) throw new Error('蛋卷估值接口返回空列表');
  let list = items.map(normalizeItem).filter(Boolean);
  list = await appendExtraIndices(list);   // 追加科创综指等蛋卷未收录指数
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
