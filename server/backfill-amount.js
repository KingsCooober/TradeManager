// 补齐 market_history 缺失的成交额（amount_sh_yi / amount_sz_yi / amount_total_yi）
// 数据源：东方财富指数日 K（上证 1.000001 + 深证成指 0.399001），row[6] = 成交额（元）
//
// 两种用法：
//   1) 命令行：node server/backfill-amount.js [起始日期]
//   2) 被 server.js require：await backfillAmount({ since: '2026-09-01', maxDays: 30 })
//      —— /api/market/history 发现近期缺口时自动调用，避免「成交额为 0 的日子混进
//         百分位样本、把估值温度整体抬高」的历史问题再次发生。
//
// ★ 只写 amount 三列，绝不触碰 rzye / rzrqye / 涨跌停 / 涨跌家数。

const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const sqlite3 = require('sqlite3').verbose();

// 强制 IPv4：push2his 走 IPv6 时偶发 socket hang up
try { require('dns').setDefaultResultOrder('ipv4first'); } catch (e) {}

const SH_SECID = '1.000001';   // 上证指数
const SZ_SECID = '0.399001';   // 深证成指

// 优先纯 Node https（不依赖外部命令，服务器上一定有）；
// 失败再退回 curl（历史经验：个别机器上 Node 直连会 hang，curl 更稳）
function nodeGet(url) {
  return new Promise(function(resolve, reject) {
    const u = new URL(url);
    const req = https.request({
      host: u.host,
      path: u.pathname + u.search,
      method: 'GET',
      family: 4,
      timeout: 40000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': '*/*',
        'Accept-Encoding': 'identity',
        'Referer': 'https://quote.eastmoney.com/',
        'Connection': 'close'
      }
    }, function(res) {
      const chunks = [];
      res.on('data', function(c) { chunks.push(c); });
      res.on('end', function() { resolve(Buffer.concat(chunks).toString('utf8')); });
    });
    req.on('timeout', function() { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end();
  });
}

function curlGet(url) {
  return new Promise(function(resolve, reject) {
    execFile('curl', ['-4', '-s', '--connect-timeout', '10', '--max-time', '40',
      '-A', 'Mozilla/5.0', '-H', 'Referer: https://quote.eastmoney.com/', url],
      function(err, stdout) {
        if (err) return reject(err);
        resolve(stdout);
      });
  });
}

async function fetchJson(url) {
  let text;
  try {
    text = await nodeGet(url);
  } catch (e) {
    text = await curlGet(url);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('JSON 解析失败: ' + String(text).slice(0, 120));
  }
}

// 返回 { 'YYYY-MM-DD': 成交额(元) }
async function fetchIndexAmount(secid, limit) {
  const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get' +
    '?secid=' + secid +
    '&fields1=f1,f2,f3,f4,f5' +
    '&fields2=f51,f52,f53,f54,f55,f56,f57,f58' +
    '&klt=101&fqt=0&end=20991231&lmt=' + limit;
  const json = await fetchJson(url);
  if (!json.data || !Array.isArray(json.data.klines)) {
    throw new Error('K线接口无数据: secid=' + secid);
  }
  const out = {};
  json.data.klines.forEach(function(line) {
    const f = line.split(',');
    out[f[0]] = parseFloat(f[6]) || 0;
  });
  return out;
}

// 核心：把 [since, 今天] 区间里成交额为空的日期补齐
// 返回 { missing, filled, skipped, firstDate, lastDate }
async function backfillAmount(options) {
  const opts = options || {};
  const since = opts.since || '2020-01-01';
  const maxDays = opts.maxDays || 0;                 // >0 时只补最近的 N 个缺口（供自动回补用）
  const log = typeof opts.log === 'function' ? opts.log : function() {};

  const db = opts.db || new sqlite3.Database(path.join(__dirname, 'data.db'));
  const ownDb = !opts.db;
  const all = function(sql, args) {
    return new Promise(function(resolve, reject) {
      db.all(sql, args || [], function(err, rows) { err ? reject(err) : resolve(rows); });
    });
  };
  const run = function(sql, args) {
    return new Promise(function(resolve, reject) {
      db.run(sql, args || [], function(err) { err ? reject(err) : resolve(this.changes); });
    });
  };

  try {
    let missing = await all(
      `SELECT date FROM market_history
        WHERE date >= ? AND (amount_total_yi IS NULL OR amount_total_yi <= 0)
        ORDER BY date ASC`, [since]);
    if (missing.length === 0) {
      return { missing: 0, filled: 0, skipped: 0, firstDate: '', lastDate: '' };
    }
    if (maxDays > 0 && missing.length > maxDays) {
      missing = missing.slice(-maxDays);            // 只补最近的缺口，控制单次耗时
    }
    const firstDate = missing[0].date;
    const lastDate = missing[missing.length - 1].date;
    log('待补齐 ' + missing.length + ' 天：' + firstDate + ' ~ ' + lastDate);

    // lmt 覆盖到最早缺失日即可，多留一倍余量防节假日
    const spanDays = Math.ceil((Date.now() - new Date(firstDate + 'T00:00:00').getTime()) / 86400000);
    const limit = Math.min(3000, Math.max(200, spanDays * 2));
    const [sh, sz] = await Promise.all([
      fetchIndexAmount(SH_SECID, limit),
      fetchIndexAmount(SZ_SECID, limit)
    ]);

    let filled = 0, skipped = 0;
    for (const row of missing) {
      const shYuan = sh[row.date] || 0;
      const szYuan = sz[row.date] || 0;
      if (shYuan <= 0 && szYuan <= 0) { skipped++; continue; }   // 非交易日，指数无该日 K
      const changes = await run(
        `UPDATE market_history
            SET amount_sh_yi = ?, amount_sz_yi = ?, amount_total_yi = ?
          WHERE date = ?
            AND (amount_total_yi IS NULL OR amount_total_yi <= 0)`,
        [shYuan / 1e8, szYuan / 1e8, (shYuan + szYuan) / 1e8, row.date]);
      if (changes > 0) {
        filled++;
        log('   ' + row.date + ' 合计=' + ((shYuan + szYuan) / 1e8).toFixed(1) + '亿');
      } else {
        skipped++;
      }
    }
    return { missing: missing.length, filled: filled, skipped: skipped, firstDate: firstDate, lastDate: lastDate };
  } finally {
    if (ownDb) db.close();
  }
}

// 启动时一次性全量回填（供 server.js 调用）
// 只做一次、只补「全量缺口」——部署到新机器 / data.db 被重建时，
// 靠 /api/market/history 的 40 天节流慢慢补要好几天，这里直接补齐 2020 年以来。
let bootstrapped = false;
function bootstrapAmount(onDone) {
  if (bootstrapped) return;
  if (process.env.AMOUNT_BACKFILL === '0') return;
  bootstrapped = true;
  backfillAmount({ since: '2020-01-01', log: function() {} })
    .then(function(r) {
      if (r.filled > 0) {
        console.log('[market] 成交额历史回填完成：补齐 ' + r.filled + ' 天（' +
          r.firstDate + ' ~ ' + r.lastDate + '），共待补 ' + r.missing + ' 天');
      } else {
        console.log('[market] 成交额历史无缺口，跳过回填');
      }
      if (typeof onDone === 'function') onDone(null, r);
    })
    .catch(function(e) {
      // 回填失败不影响主站启动（下次 history 接口还会自动重试）
      console.warn('[market] 成交额历史回填失败（不影响主站）:', e.message);
      if (typeof onDone === 'function') onDone(e, null);
    });
}

module.exports = { backfillAmount: backfillAmount, bootstrapAmount: bootstrapAmount };

// CLI 入口
if (require.main === module) {
  const since = process.argv[2] || '2024-01-01';
  console.log('===== 补齐成交额，起始 ' + since + ' =====');
  backfillAmount({ since: since, log: console.log })
    .then(function(r) {
      console.log('===== 完成：待补 ' + r.missing + ' 天，补齐 ' + r.filled + ' 天，跳过 ' +
        r.skipped + ' 天（指数无该日数据，多为非交易日）=====');
    })
    .catch(function(e) {
      console.error('补齐失败:', e.message);
      process.exit(1);
    });
}
