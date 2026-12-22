const express = require('express');
const cors = require('cors');
const path = require('path');
const http = require('http');
const https = require('https');
const dns = require('dns');
const crypto = require('crypto');
// ★ 强制 IPv4：服务器无 IPv6 出口，DNS 同时返回 A/AAAA 时 Node 默认先试 IPv6 会 ENETUNREACH
// 兜底：各 market-* 模块自己也设了，这里再保一次，防止未来新增模块漏写
try { dns.setDefaultResultOrder('ipv4first'); } catch (e) {}
const sqlite3 = require('sqlite3').verbose();
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');

// P0-1: 引入自实现的轻量 JWT 认证模块（与标准 JWT 兼容）
const auth = require('./auth');
const aihotProxy = require('./aihot-proxy');
const aiSettings = require('./ai-settings');
// 行情数据代理（腾讯股票 API 免 Key）
const market = require('./market-quote');
const klineStore = require('./kline-store');
// 资金面数据代理（北向资金 + 融资融券 + 沪深两市总成交额）
const marketFund = require('./market-fund');
// 情绪面数据代理（涨跌停统计 + 评分）
const marketSentiment = require('./market-sentiment');
// 市场数据历史快照（每天拉到数据时自动写入 market_history 表，供折线图展示）
const marketHistory = require('./market-history');
// 成交额历史回补（成交额缺失会让 0 混进百分位样本，把估值温度整体抬高，见下方 history 接口）
const amountBackfill = require('./backfill-amount');
// 指数估值快照（蛋卷基金指数估值：PE/PB/百分位/评级，落 valuation_history 表）
const marketValuation = require('./market-valuation');
marketValuation.initValuationTable();

const app = express();
const PORT = process.env.PORT || 3000;

// 中间件
app.use(cors());

// 研报库：/research/* 反向代理到独立的研报服务，并随交易台一起启动/关闭（见 research-proxy.js）
// ★ 必须挂在 express.json() 之前：否则 POST/PATCH 的 JSON body 会先被解析消费，
//   转发给上游时变成空 body，上游会一直等直到超时 —— 研报库的写操作会全部失效。
try {
  // 注入 auth：代理层要用登录 Cookie 给研报库做鉴权闸门
  require('./research-proxy').mount(app, { autostart: require.main === module, auth: auth });
} catch (e) {
  console.warn('  研报库代理未加载（不影响主站）：', e.message);
}

// 行情总览：/overview/* 反向代理到 easy-stock 后端 + 它的前端构建产物（见 overview-proxy.js）
// ★ 同样必须挂在 express.json() 之前（原因同上）。
try {
  // autostart 传 require.main === module：被测试 require 时不会误启子进程（同 research-proxy）
  require('./overview-proxy').mount(app, { auth: auth, autostart: require.main === module });
} catch (e) {
  console.warn('  行情总览代理未加载（不影响主站）：', e.message);
}

// 请求体解析。默认上限只有 100KB，而 /api/sync 会一次性上传用户的全部
// 交易/入金/出金记录，数据量一大就会 413。这里放宽到 10MB。
app.use(express.json({ limit: '10mb' }));

// 文本响应 gzip 压缩（零依赖，见 server/gzip.js）。
// 实测：tutorial/content.html 1.3MB → 254KB，main.css 81KB → 16KB。
// 挂在静态中间件与 API 之前；两个反向代理（/research、/overview）在此之前已经
// 自己 pipe 掉响应、不会 next()，所以不会被这里二次包装。
app.use(require('./gzip').gzipMiddleware);

// 静态资源禁用浏览器缓存（避免 JS 修改后用户还得硬刷新）
// ★ 例外：图片 / 字体 / vendor 第三方库按内容哈希或版本号命名，且体积大
//   （tutorial 310 张图 24MB、pdfjs 1.6MB），统一 no-store 会让每次进页都重下。
//   它们按扩展名/目录给 7 天强缓存；JS/CSS/HTML 仍保持 no-store（改完即生效）。
app.use(express.static(path.join(__dirname, '../public'), {
  etag: false,
  lastModified: false,
  setHeaders: function(res, filePath) {
    const p = String(filePath || '').replace(/\\/g, '/');
    const isImmutable =
      /\.(?:jpg|jpeg|png|webp|gif|ico|svg|woff2?|ttf|otf|eot|mp4|webm|pdf)$/i.test(p) ||
      p.indexOf('/vendor/') !== -1;
    if (isImmutable) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

// 数据库初始化
const db = new sqlite3.Database(path.join(__dirname, 'data.db'));

// ★ 并发设置：同一个 data.db 还会被 market-history.js（独立连接）、
//   aihot-translate.js（只读连接）以及 cron-fill / fill-* / apply-activity 等
//   sqlite3 CLI 脚本并发访问。默认 rollback journal 下极易 SQLITE_BUSY。
//   WAL 允许读写并发，busy_timeout 让写冲突时等待而不是立刻失败。
db.serialize(() => {
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA busy_timeout = 5000');
  db.run('PRAGMA synchronous = NORMAL');
});

// P0-1: 向 auth 模块注入 db 实例（避免循环依赖）
auth.setDb(db);

// 导出 db 供测试使用
module.exports = { app, db };

db.serialize(() => {
  // 用户表
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT DEFAULT 'user',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  
  // 尝试添加管理员字段（忽略已存在的错误）
  db.run(`ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'user'`, (err) => {
    if (err && !err.message.includes('duplicate column name')) {
      console.warn('添加 role 字段失败:', err.message);
    }
  });

  // 交易记录表
  db.run(`CREATE TABLE IF NOT EXISTS trades (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    open_date TEXT,
    close_date TEXT,
    symbol TEXT,
    type TEXT,
    direction TEXT,
    entry_price REAL,
    stop_loss REAL,
    break_even_price REAL,
    take_profit REAL,
    stop_distance_pct REAL,
    tp_distance_pct REAL,
    position_size REAL,
    actual_lots REAL,
    actual_amount REAL,
    r_amount REAL,
    close_price REAL,
    exit_type TEXT,
    pnl_amount REAL,
    pnl_r REAL,
    hold_days INTEGER,
    status TEXT,
    notes TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  // 迁移：为已有表添加 exit_type 列
  db.run(`ALTER TABLE trades ADD COLUMN exit_type TEXT DEFAULT ''`, function(err) {
    if (err && !err.message.includes('duplicate column')) console.error('迁移 exit_type 失败:', err.message);
  });
  db.run(`ALTER TABLE trades ADD COLUMN break_even_price REAL DEFAULT 0`, function(err) {
    if (err && !err.message.includes('duplicate column')) console.error('迁移 break_even_price 失败:', err.message);
  });

  // 入金记录表
  db.run(`CREATE TABLE IF NOT EXISTS deposits (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount REAL NOT NULL,
    date TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  // 出金记录表
  db.run(`CREATE TABLE IF NOT EXISTS withdrawals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount REAL NOT NULL,
    date TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  // 账户设置表
  db.run(`CREATE TABLE IF NOT EXISTS settings (
    user_id TEXT PRIMARY KEY,
    init_capital REAL DEFAULT 100000,
    risk_pct REAL DEFAULT 1,
    max_risk REAL DEFAULT 1000,
    fee_rate REAL DEFAULT 0.03,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`, function() {
    // 兼容旧库：增加 discipline_rules_json 列
    db.run(`ALTER TABLE settings ADD COLUMN discipline_rules_json TEXT`, function(err) {
      // 列已存在时会报错，忽略
    });
  });

  // 复盘总结表
  db.run(`CREATE TABLE IF NOT EXISTS diary2 (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    symbol TEXT,
    pnl_percent REAL,
    trade_logic TEXT,
    mood TEXT,
    follow_system TEXT DEFAULT '否',
    lesson TEXT,
    improvement TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  // 每日复盘表
  db.run(`CREATE TABLE IF NOT EXISTS daily_reviews (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    review_date TEXT NOT NULL,
    market_json TEXT,
    themes_json TEXT,
    trade_reviews_json TEXT,
    discipline_json TEXT,
    summary_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`, function() {
    // 一次性数据修复：删除同 (user_id, review_date) 的重复记录，保留 updated_at 最新的
    db.run(`
      DELETE FROM daily_reviews
      WHERE id NOT IN (
        SELECT id FROM (
          SELECT id,
                 ROW_NUMBER() OVER (
                   PARTITION BY user_id, review_date
                   ORDER BY updated_at DESC, created_at DESC
                 ) AS rn
          FROM daily_reviews
        ) WHERE rn = 1
      )
    `, function(err) {
      if (err) console.error('清理重复复盘记录失败:', err.message);
      else if (this.changes > 0) console.log('已清理 ' + this.changes + ' 条重复复盘记录');
    });
  });

  // P1-6: 创建关键索引（消除全表扫描，提升按 user_id 过滤 + 按日期排序的性能）
  // 索引策略：单列 user_id 索引（最常 WHERE 过滤）+ 复合 (user_id, date) 索引（覆盖 ORDER BY）
  // 使用 CREATE INDEX IF NOT EXISTS 确保幂等（重复启动不会报错）
  db.run('CREATE INDEX IF NOT EXISTS idx_trades_user_id ON trades(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_trades_user_open_date ON trades(user_id, open_date DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deposits_user_id ON deposits(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deposits_user_date ON deposits(user_id, date DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_withdrawals_user_id ON withdrawals(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_withdrawals_user_date ON withdrawals(user_id, date DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_diary2_user_id ON diary2(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_diary2_user_trade_date ON diary2(user_id, trade_date DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_reviews_user_id ON daily_reviews(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_daily_reviews_user_review_date ON daily_reviews(user_id, review_date DESC)');
  // 市场数据历史快照表（每天拉到资金面/情绪面数据时自动写入）
  db.run(`CREATE TABLE IF NOT EXISTS market_history (
    date TEXT PRIMARY KEY,
    rzye REAL DEFAULT 0,
    rzrqye REAL DEFAULT 0,
    margin_change_pct REAL DEFAULT 0,
    amount_sh_yi REAL DEFAULT 0,
    amount_sz_yi REAL DEFAULT 0,
    amount_total_yi REAL DEFAULT 0,
    zt_count INTEGER DEFAULT 0,
    dt_count INTEGER DEFAULT 0,
    zt_dt_diff INTEGER DEFAULT 0,
    up_count INTEGER DEFAULT 0,
    down_count INTEGER DEFAULT 0,
    flat_count INTEGER DEFAULT 0,
    sample_size INTEGER DEFAULT 0,
    north_net_yi REAL DEFAULT 0,
    fetched_at TEXT,
    source TEXT
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_market_history_date ON market_history(date DESC)');

  // ★ 通用数据表：所有新功能的数据统一存这里，无需为每个功能建表
  // 设计：按 (user_id, collection, item_id) 三元组定位，data_json 存任意 JSON
  // 使用场景：回测交易记录、回测历史、未来新增的所有用户数据
  db.run(`CREATE TABLE IF NOT EXISTS user_data (
    user_id TEXT NOT NULL,
    collection TEXT NOT NULL,
    item_id TEXT NOT NULL,
    data_json TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, collection, item_id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_user_data_user_collection ON user_data(user_id, collection)');
  console.log('关键索引已就绪');
});

// ===== API 路由 =====

// AIHOT：官方公开只读 API 的内部阅读代理；要求登录，缓存遵循上游 Cache-Control。
aihotProxy.mount(app, auth);

// 全局 AI 大模型配置（研报库摘要、AIHOT 翻译共用同一份），带登录鉴权。
aiSettings.mount(app, auth);

// 用户注册
app.post('/api/register', (req, res) => {
  const { username, password } = req.body;
  const userId = uuidv4();

  // ★ 安全修复：公开注册接口一律创建普通用户，绝不接受客户端传入的 role。
  //   之前用 `role === 'admin' && username !== 'admin'` 判断，等于"谁抢到 admin 这个
  //   用户名谁就是管理员"——首次部署用户表为空时，任何人都能直接注册成管理员。
  //   创建管理员只能走 /api/admin/register（已挂 authMiddleware + requireAdmin）。
  const role = 'user';

  if (!username || !password) {
    return res.status(400).json({ error: '请提供用户名和密码' });
  }

  const hashedPassword = bcrypt.hashSync(password, 10);

  db.run(
    'INSERT INTO users (id, username, password, role) VALUES (?, ?, ?, ?)',
    [userId, username, hashedPassword, role],
    function(err) {
      if (err) {
        if (err.message.includes('UNIQUE constraint failed')) {
          return res.status(400).json({ error: '用户名已存在' });
        }
        return res.status(500).json({ error: err.message });
      }
      db.run('INSERT INTO settings (user_id) VALUES (?)', [userId]);
      // P0-1: 注册成功后自动签发 token，实现注册即登录
      const token = auth.sign({ userId: userId, username: username, role: role });
      auth.setSessionCookie(res, token);
      res.json({ userId, username, role, token, message: '注册成功' });
    }
  );
});

// 用 Bearer token 换一个 httpOnly 会话 Cookie。
// ★ 为什么需要：/overview/（easy-stock 整站）在代理层用 Cookie 鉴权，
//   而顶层导航 / 新标签页**带不了 Authorization 头** —— 光有 localStorage 里的 token
//   进不去（返回 401 JSON，页面看起来"没有内容"）。
//   前端点「行情总览」时先调本接口种 Cookie 再打开新标签，token 就不必出现在 URL 里。
app.post('/api/auth/session', auth.authMiddleware, (req, res) => {
  const tk = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (tk) auth.setSessionCookie(res, tk);
  res.json({ ok: true, userId: (req.user && req.user.userId) || null });
});

// 用户登录
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;

  db.get(
    'SELECT * FROM users WHERE username = ?',
    [username],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!row) return res.status(401).json({ error: '用户名或密码错误' });

      const isPasswordValid = bcrypt.compareSync(password, row.password);
      if (!isPasswordValid) return res.status(401).json({ error: '用户名或密码错误' });

      // P0-1: 登录成功签发 JWT
      const token = auth.sign({ userId: row.id, username: row.username, role: row.role });
      // 同时下发 httpOnly 会话 Cookie：iframe 内嵌的研报库靠它鉴权
      auth.setSessionCookie(res, token);
      res.json({ userId: row.id, username: row.username, role: row.role, token, message: '登录成功' });
    }
  );
});

// 退出登录：清除会话 Cookie（否则退出后 iframe 内嵌的研报库仍能凭旧 Cookie 访问）
app.post('/api/logout', (req, res) => {
  auth.clearSessionCookie(res);
  res.json({ message: '已退出登录' });
});

// 修改密码（P0-1: 加 token 鉴权）
app.post('/api/change-password', auth.authMiddleware, (req, res) => {
  const { oldPassword, newPassword } = req.body;
  const userId = req.user.userId;

  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: '请提供旧密码和新密码' });
  }

  if (newPassword.length < 6) {
    return res.status(400).json({ error: '新密码至少需要6位' });
  }

  db.get('SELECT * FROM users WHERE id = ?', [userId], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(401).json({ error: '用户不存在' });

    const isOldPasswordValid = bcrypt.compareSync(oldPassword, row.password);
    if (!isOldPasswordValid) {
      return res.status(401).json({ error: '旧密码错误' });
    }

    const hashedPassword = bcrypt.hashSync(newPassword, 10);

    db.run(
      'UPDATE users SET password = ? WHERE id = ?',
      [hashedPassword, userId],
      function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: '密码修改成功' });
      }
    );
  });
});

// 获取用户所有数据
app.get('/api/sync/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const result = { trades: [], deposits: [], withdrawals: [], settings: null, version: '' };
  
  db.get('SELECT * FROM settings WHERE user_id = ?', [userId], (err, settings) => {
    if (err) return res.status(500).json({ error: err.message });
    if (settings) result.settings = settings;
    
    db.all('SELECT * FROM trades WHERE user_id = ? ORDER BY open_date DESC', [userId], (err, trades) => {
      if (err) return res.status(500).json({ error: err.message });
      result.trades = trades || [];
      
      db.all('SELECT * FROM deposits WHERE user_id = ? ORDER BY date DESC', [userId], (err, deposits) => {
        if (err) return res.status(500).json({ error: err.message });
        result.deposits = deposits || [];
        
        db.all('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY date DESC', [userId], (err, withdrawals) => {
          if (err) return res.status(500).json({ error: err.message });
          result.withdrawals = withdrawals || [];

          // 版本号：整份数据的哈希。自动同步轮询会带 ?since=<version>，
          // 相同就回 304 —— 省掉整份 JSON 下载和前端整表重写。
          // ★ 四个查询都必须先判错再返回：旧代码忽略 err，DB 出错时仍 200 返回空数组，
          //   前端会当成"服务器上没数据"而清空本地（防误清逻辑在 sync.js）。
          result.version = crypto.createHash('sha1').update(JSON.stringify(result)).digest('hex').slice(0, 16);
          if (req.query.since && String(req.query.since) === result.version) {
            return res.status(304).end();
          }
          res.json(result);
        });
      });
    });
  });
});

// 同步数据（上传本地数据到服务器）
app.post('/api/sync/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { trades, deposits, withdrawals, settings, deletedTradeIds, deletedDepositIds, deletedWithdrawalIds } = req.body || {};

  // ★ 旧代码在 db.serialize 里直接 res.json()：响应先发出去，写操作还在排队，
  //   写失败客户端也不知道。现在收集错误，等队列末尾的哨兵查询完成后再回响应。
  let failed = null;
  const onErr = (err) => { if (err && !failed) failed = err; };

  db.serialize(() => {
    // 更新设置
    // 关键修复：用 ON CONFLICT 增量更新而不是 INSERT OR REPLACE，
    // 否则每 5 秒的自动同步会清空同行的 discipline_rules_json
    if (settings) {
      db.run(
        `INSERT INTO settings (user_id, init_capital, risk_pct, max_risk, fee_rate, updated_at)
         VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET
           init_capital = excluded.init_capital,
           risk_pct = excluded.risk_pct,
           max_risk = excluded.max_risk,
           fee_rate = excluded.fee_rate,
           updated_at = CURRENT_TIMESTAMP`,
        [userId, settings.initCapital, settings.riskPct, settings.maxRisk, settings.feeRate],
        onErr
      );
    }
    
    // 删除服务器上已被删除的交易记录
    if (Array.isArray(deletedTradeIds) && deletedTradeIds.length > 0) {
      const placeholders = deletedTradeIds.map(() => '?').join(',');
      db.run(`DELETE FROM trades WHERE user_id = ? AND id IN (${placeholders})`, [userId, ...deletedTradeIds], onErr);
    }
    
    // 更新交易记录
    if (Array.isArray(trades) && trades.length > 0) {
      const stmt = db.prepare(`INSERT OR REPLACE INTO trades (
        id, user_id, open_date, close_date, symbol, type, direction, entry_price, stop_loss,
        break_even_price, take_profit, stop_distance_pct, tp_distance_pct, position_size, actual_lots,
        actual_amount, r_amount, close_price, exit_type, pnl_amount, pnl_r, hold_days, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      
      trades.forEach(trade => {
        stmt.run([
          trade.id || uuidv4(), userId, trade.openDate, trade.closeDate, trade.symbol,
          trade.type, trade.direction, trade.entryPrice, trade.stopLoss, trade.breakEvenPrice || 0,
          trade.takeProfit, trade.stopDistancePct, trade.tpDistancePct, trade.positionSize, trade.actualLots,
          trade.actualAmount, trade.rAmount, trade.closePrice, trade.exitType || '', trade.pnlAmount, trade.pnlR,
          trade.holdDays, trade.status, trade.notes
        ], onErr);
      });
      stmt.finalize(onErr);
    }
    
    // 删除服务器上已被删除的入金记录
    if (Array.isArray(deletedDepositIds) && deletedDepositIds.length > 0) {
      const placeholders = deletedDepositIds.map(() => '?').join(',');
      db.run(`DELETE FROM deposits WHERE user_id = ? AND id IN (${placeholders})`, [userId, ...deletedDepositIds], onErr);
    }
    
    // 更新入金记录
    if (Array.isArray(deposits) && deposits.length > 0) {
      const stmt = db.prepare('INSERT OR REPLACE INTO deposits (id, user_id, amount, date) VALUES (?, ?, ?, ?)');
      deposits.forEach(d => {
        stmt.run([d.id || uuidv4(), userId, d.amount, d.date], onErr);
      });
      stmt.finalize(onErr);
    }
    
    // 删除服务器上已被删除的出金记录
    if (Array.isArray(deletedWithdrawalIds) && deletedWithdrawalIds.length > 0) {
      const placeholders = deletedWithdrawalIds.map(() => '?').join(',');
      db.run(`DELETE FROM withdrawals WHERE user_id = ? AND id IN (${placeholders})`, [userId, ...deletedWithdrawalIds], onErr);
    }
    
    // 更新出金记录
    if (Array.isArray(withdrawals) && withdrawals.length > 0) {
      const stmt = db.prepare('INSERT OR REPLACE INTO withdrawals (id, user_id, amount, date) VALUES (?, ?, ?, ?)');
      withdrawals.forEach(w => {
        stmt.run([w.id || uuidv4(), userId, w.amount, w.date], onErr);
      });
      stmt.finalize(onErr);
    }

    // 哨兵：排在队列最后，等前面所有写操作真正完成后再回响应
    db.run('SELECT 1', (err) => {
      if (failed || err) {
        const e = failed || err;
        console.error('[sync] 保存失败:', e.message);
        return res.status(500).json({ error: '保存失败: ' + e.message });
      }
      res.json({ message: '同步成功' });
    });
  });
});

// 添加单条交易
app.post('/api/trades/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const trade = req.body;
  const tradeId = trade.id || uuidv4();
  
  db.run(
    `INSERT OR REPLACE INTO trades (
      id, user_id, open_date, close_date, symbol, type, direction, entry_price, stop_loss,
      break_even_price, take_profit, stop_distance_pct, tp_distance_pct, position_size, actual_lots,
      actual_amount, r_amount, close_price, exit_type, pnl_amount, pnl_r, hold_days, status, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tradeId, userId, trade.openDate, trade.closeDate, trade.symbol,
      trade.type, trade.direction, trade.entryPrice, trade.stopLoss, trade.breakEvenPrice || 0,
      trade.takeProfit, trade.stopDistancePct, trade.tpDistancePct, trade.positionSize, trade.actualLots,
      trade.actualAmount, trade.rAmount, trade.closePrice, trade.exitType || '', trade.pnlAmount, trade.pnlR,
      trade.holdDays, trade.status, trade.notes
    ],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: tradeId, message: '交易记录已保存' });
    }
  );
});

// 删除交易
app.delete('/api/trades/:userId/:tradeId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId, tradeId } = req.params;
  db.run('DELETE FROM trades WHERE id = ? AND user_id = ?', [tradeId, userId], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ message: '交易已删除' });
  });
});

// 添加入金
app.post('/api/deposits/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { amount, date } = req.body;
  const depositId = uuidv4();

  db.run(
    'INSERT INTO deposits (id, user_id, amount, date) VALUES (?, ?, ?, ?)',
    [depositId, userId, amount, date],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: depositId, message: '入金记录已保存' });
    }
  );
});

// 添加出金
app.post('/api/withdrawals/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { amount, date } = req.body;
  const withdrawalId = uuidv4();

  db.run(
    'INSERT INTO withdrawals (id, user_id, amount, date) VALUES (?, ?, ?, ?)',
    [withdrawalId, userId, amount, date],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: withdrawalId, message: '出金记录已保存' });
    }
  );
});

// 更新设置
app.post('/api/settings/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { initCapital, riskPct, maxRisk, feeRate } = req.body;

  // 关键修复：使用 ON CONFLICT 增量更新，保留同行的其他字段（如 discipline_rules_json）
  // 之前用 INSERT OR REPLACE 会清空整行，导致每日复盘的交易纪律被误删
  db.run(
    `INSERT INTO settings (user_id, init_capital, risk_pct, max_risk, fee_rate, updated_at)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       init_capital = excluded.init_capital,
       risk_pct = excluded.risk_pct,
       max_risk = excluded.max_risk,
       fee_rate = excluded.fee_rate,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, initCapital, riskPct, maxRisk, feeRate],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ message: '设置已保存' });
    }
  );
});

// ===== 交易纪律（全局） =====
// 获取用户的交易纪律
app.get('/api/discipline-rules/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  db.get(
    'SELECT discipline_rules_json FROM settings WHERE user_id = ?',
    [userId],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });
      let rules = [];
      if (row && row.discipline_rules_json) {
        try { rules = JSON.parse(row.discipline_rules_json) || []; }
        catch(e) { rules = []; }
      }
      res.json({ rules: rules });
    }
  );
});

// 保存用户的交易纪律
app.post('/api/discipline-rules/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { rules } = req.body;
  if (!Array.isArray(rules)) {
    return res.status(400).json({ error: 'rules 必须是数组' });
  }
  const rulesJson = JSON.stringify(rules);
  // 如果 settings 行已存在则更新，否则插入
  db.run(
    `INSERT INTO settings (user_id, discipline_rules_json, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       discipline_rules_json = excluded.discipline_rules_json,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, rulesJson],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ message: '交易纪律已保存' });
    }
  );
});

// 清空用户的所有数据
app.delete('/api/clear/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;

  let failed = null;
  const onErr = (err) => { if (err && !failed) failed = err; };
  
  db.serialize(() => {
    // 清空交易记录
    db.run('DELETE FROM trades WHERE user_id = ?', [userId], onErr);
    // 清空入金记录
    db.run('DELETE FROM deposits WHERE user_id = ?', [userId], onErr);
    // 清空出金记录
    db.run('DELETE FROM withdrawals WHERE user_id = ?', [userId], onErr);
    // 清空日记2
    db.run('DELETE FROM diary2 WHERE user_id = ?', [userId], onErr);
    // 清空每日复盘
    db.run('DELETE FROM daily_reviews WHERE user_id = ?', [userId], onErr);
    // 清空通用数据（壁纸 / 回测记录 / 阅读进度等都存 user_data）
    db.run('DELETE FROM user_data WHERE user_id = ?', [userId], onErr);
    // 清空交易纪律（仅清空 discipline_rules_json 字段，保留 settings 行的其他设置）
    db.run('UPDATE settings SET discipline_rules_json = NULL WHERE user_id = ?', [userId], onErr);

    db.run('SELECT 1', (err) => {
      if (failed || err) {
        const e = failed || err;
        console.error('[清空] 失败:', e.message);
        return res.status(500).json({ error: '清空失败: ' + e.message });
      }
      console.log(`[清空] 用户 ${userId} 的数据已清空`);
      res.json({ message: '所有数据已清空' });
    });
  });
});

// 精准清空：只清空交易记录（不影响入金出金、复盘、纪律）
app.delete('/api/clear-trades/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;

  db.run('DELETE FROM trades WHERE user_id = ?', [userId], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    console.log(`[清空交易] 用户 ${userId} 的交易记录已清空，影响 ${this.changes} 条`);
    res.json({ message: '交易记录已清空', affected: this.changes });
  });
});

// 精准清空：只清空资金记录（入金 + 出金）
app.delete('/api/clear-funds/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;

  db.serialize(() => {
    let depositCount = 0;
    let withdrawalCount = 0;
    db.run('DELETE FROM deposits WHERE user_id = ?', [userId], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      depositCount = this.changes;
      db.run('DELETE FROM withdrawals WHERE user_id = ?', [userId], function(err2) {
        if (err2) return res.status(500).json({ error: err2.message });
        withdrawalCount = this.changes;
        console.log(`[清空资金] 用户 ${userId} 的资金记录已清空：入金 ${depositCount} 条，出金 ${withdrawalCount} 条`);
        res.json({ message: '资金记录已清空', deposits: depositCount, withdrawals: withdrawalCount });
      });
    });
  });
});

// ===== 复盘总结2 API =====

// 获取用户复盘总结2数据
app.get('/api/diary/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  
  db.all(
    'SELECT * FROM diary2 WHERE user_id = ? ORDER BY trade_date DESC',
    [userId],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ diary: rows || [] });
    }
  );
});

// 保存日记2数据
app.post('/api/diary/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { diary } = req.body;
  
  if (!diary || !Array.isArray(diary)) {
    return res.status(400).json({ error: '无效的数据格式' });
  }
  
  db.serialize(() => {
    // 使用 INSERT OR REPLACE 更新或插入记录，保留其他数据
    const stmt = db.prepare(`INSERT OR REPLACE INTO diary2 (
      id, user_id, trade_date, symbol, pnl_percent,
      trade_logic, mood, follow_system, lesson, improvement,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    
    diary.forEach(item => {
      stmt.run([
        item.id || uuidv4(),
        userId,
        item.tradeDate,
        item.symbol,
        item.pnlPercent,
        item.tradeLogic,
        item.mood,
        item.followSystem || '否',
        item.lesson,
        item.improvement,
        item.createdAt || new Date().toISOString(),
        item.updatedAt || new Date().toISOString()
      ]);
    });
    
    stmt.finalize();
    
    res.json({ message: '复盘总结数据已保存', count: diary.length });
  });
});

// ===== 每日复盘 API =====

// 获取用户某日的复盘
app.get('/api/daily-review/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { date } = req.query;

  if (date) {
    db.get(
      'SELECT * FROM daily_reviews WHERE user_id = ? AND review_date = ?',
      [userId, date],
      (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ review: row || null });
      }
    );
  } else {
    db.all(
      'SELECT * FROM daily_reviews WHERE user_id = ? ORDER BY review_date DESC',
      [userId],
      (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ reviews: rows || [] });
      }
    );
  }
});

// 保存每日复盘
app.post('/api/daily-review/:userId', auth.authMiddleware, auth.requireSelfOrAdmin, (req, res) => {
  const { userId } = req.params;
  const { review } = req.body;

  if (!review || !review.date) {
    return res.status(400).json({ error: '无效的数据格式' });
  }

  // 先按 (user_id, review_date) 查找已有记录的 id，避免同日期生成多条
  db.get(
    'SELECT id FROM daily_reviews WHERE user_id = ? AND review_date = ?',
    [userId, review.date],
    (err, row) => {
      if (err) return res.status(500).json({ error: err.message });

      // 优先用前端传的 id，其次用已有记录的 id，最后生成新 uuid
      const reviewId = review.id || (row && row.id) || uuidv4();

      db.run(
        `INSERT OR REPLACE INTO daily_reviews (
          id, user_id, review_date, market_json, themes_json,
          trade_reviews_json, discipline_json, summary_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          reviewId, userId, review.date,
          JSON.stringify(review.market || []),
          JSON.stringify(review.themes || []),
          JSON.stringify(review.tradeReviews || []),
          JSON.stringify(review.discipline || {}),
          JSON.stringify(Object.assign({}, review.summary || {}, {
            overallReason: review.overallReason || '',
            indices: review.indices || null,
            marketRegime: review.marketRegime || null
          })),
          review.createdAt || new Date().toISOString(),
          new Date().toISOString()
        ],
        function(err) {
          if (err) return res.status(500).json({ error: err.message });
          res.json({ id: reviewId, message: '复盘已保存' });
        }
      );
    }
  );
});

// ===== 管理员 API =====

// 管理员获取所有用户列表
app.get('/api/admin/users', auth.authMiddleware, auth.requireAdmin, (req, res) => {
  db.all('SELECT id, username, role, created_at FROM users ORDER BY created_at DESC', (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ users: rows });
  });
});

// 管理员获取指定用户的所有数据
app.get('/api/admin/user/:userId', auth.authMiddleware, auth.requireAdmin, (req, res) => {
  const { userId } = req.params;
  // 注：requireAdmin 已校验管理员身份；管理员可访问任意用户数据，故不再用 requireSelfOrAdmin

  const result = { trades: [], deposits: [], withdrawals: [], diary2: [], settings: null };

  db.get('SELECT * FROM settings WHERE user_id = ?', [userId], (err, settings) => {
    if (settings) result.settings = settings;

    db.all('SELECT * FROM trades WHERE user_id = ? ORDER BY open_date DESC', [userId], (err, trades) => {
      result.trades = trades || [];

      db.all('SELECT * FROM deposits WHERE user_id = ? ORDER BY date DESC', [userId], (err, deposits) => {
        result.deposits = deposits || [];

        db.all('SELECT * FROM withdrawals WHERE user_id = ? ORDER BY date DESC', [userId], (err, withdrawals) => {
          result.withdrawals = withdrawals || [];

          db.all('SELECT * FROM diary2 WHERE user_id = ? ORDER BY trade_date DESC', [userId], (err, diary2) => {
            result.diary2 = diary2 || [];

            db.get('SELECT username FROM users WHERE id = ?', [userId], (err, user) => {
              result.username = user ? user.username : null;
              res.json(result);
            });
          });
        });
      });
    });
  });
});

// 管理员删除指定用户及其所有数据
app.delete('/api/admin/user/:userId', auth.authMiddleware, auth.requireAdmin, (req, res) => {
  const { userId } = req.params;

  let failed = null;
  const onErr = (err) => { if (err && !failed) failed = err; };

  db.serialize(() => {
    db.run('DELETE FROM trades WHERE user_id = ?', [userId], onErr);
    db.run('DELETE FROM deposits WHERE user_id = ?', [userId], onErr);
    db.run('DELETE FROM withdrawals WHERE user_id = ?', [userId], onErr);
    db.run('DELETE FROM settings WHERE user_id = ?', [userId], onErr);
    // P0-4: 修复管理员删除用户漏删复盘数据的 bug
    db.run('DELETE FROM diary2 WHERE user_id = ?', [userId], onErr);
    db.run('DELETE FROM daily_reviews WHERE user_id = ?', [userId], onErr);
    // 通用数据（壁纸 / 回测记录 / 阅读进度等）一并删除，避免删号后残留
    db.run('DELETE FROM user_data WHERE user_id = ?', [userId], onErr);
    db.run('DELETE FROM users WHERE id = ?', [userId], onErr);

    db.run('SELECT 1', (err) => {
      if (failed || err) {
        const e = failed || err;
        console.error('[管理员删除] 失败:', e.message);
        return res.status(500).json({ error: '删除失败: ' + e.message });
      }
      console.log(`[管理员删除] 用户 ${userId} 及其所有数据已删除（含复盘/每日复盘/通用数据）`);
      res.json({ message: '用户及其所有数据已删除' });
    });
  });
});

// 管理员创建管理员账户
app.post('/api/admin/register', auth.authMiddleware, auth.requireAdmin, (req, res) => {
  const { username, password } = req.body;

  const userId = uuidv4();
  const hashedPassword = bcrypt.hashSync(password, 10);

  db.run(
    'INSERT INTO users (id, username, password, role) VALUES (?, ?, ?, ?)',
    [userId, username, hashedPassword, 'admin'],
    function(err) {
      if (err) {
        if (err.message.includes('UNIQUE constraint failed')) {
          return res.status(400).json({ error: '用户名已存在' });
        }
        return res.status(500).json({ error: err.message });
      }
      db.run('INSERT INTO settings (user_id) VALUES (?)', [userId]);
      res.json({ userId, username, role: 'admin', message: '管理员账户创建成功' });
    }
  );
});

// 管理员统计数据
app.get('/api/admin/stats', auth.authMiddleware, auth.requireAdmin, (req, res) => {
  db.get('SELECT COUNT(*) as user_count FROM users', (err, userResult) => {
    db.get('SELECT COUNT(*) as trade_count FROM trades', (err, tradeResult) => {
      db.get('SELECT COUNT(*) as deposit_count, SUM(amount) as total_deposit FROM deposits', (err, depositResult) => {
        db.get('SELECT COUNT(*) as withdrawal_count, SUM(amount) as total_withdrawal FROM withdrawals', (err, withdrawalResult) => {
          res.json({
            user_count: userResult.user_count || 0,
            trade_count: tradeResult.trade_count || 0,
            deposit_count: depositResult.deposit_count || 0,
            total_deposit: depositResult.total_deposit || 0,
            withdrawal_count: withdrawalResult.withdrawal_count || 0,
            total_withdrawal: withdrawalResult.total_withdrawal || 0
          });
        });
      });
    });
  });
});

// ===== 行情数据代理（腾讯 API 免 Key） =====
// 数据延迟约 15 分钟；前端用 authFetch 调用，自动注入 JWT
// 注意：行情数据与用户无关，但保持与前端其他 API 一致的鉴权风格

// 单只指数：实时行情 + 5/10/20/60 日均价
app.get('/api/market/index/:key', auth.authMiddleware, async (req, res) => {
  const { key } = req.params;
  try {
    const data = await market.getIndexMarket(key);
    res.json(data);
  } catch (e) {
    console.error('[market] getIndexMarket 失败:', key, e.message);
    res.status(500).json({ error: '行情获取失败: ' + e.message });
  }
});

// 全部 4 只指数批量：一次拉完，前端轮询用
app.get('/api/market/indices', auth.authMiddleware, async (req, res) => {
  try {
    const data = await market.getAllIndicesMarket();
    res.json(data);
  } catch (e) {
    console.error('[market] getAllIndicesMarket 失败:', e.message);
    res.status(500).json({ error: '行情获取失败: ' + e.message });
  }
});

// 资金面：北向资金 + 融资融券 + 沪深两市总成交额（沪市sh000001 + 深市sz399001）+ 评分
// 沪深两市总成交额由后端内部从行情接口自动获取（前端无需再传 totalAmountWan）
// 入参：date - 可选，YYYY-MM-DD；不传则拉今天实时数据
//   传 date 时：从 market_history 表里查该日数据，避免"今天是非交易日"时所有日期都显示 0
app.get('/api/market/fund', auth.authMiddleware, async (req, res) => {
  try {
    const queryDate = req.query.date;  // YYYY-MM-DD 或 undefined
    if (queryDate) {
      // 查历史快照
      const row = await marketHistory.getRowByDate(queryDate);
      if (!row) {
        return res.json({
          date: queryDate,
          _noData: true,
          message: '该日期无数据',
          north: { error: 'no_data', netInflow: 0, hk2sh: 0, hk2sz: 0 },
          margin: { error: 'no_data', rzye: 0, rzjme: 0, rqye: 0, rzrqye: 0, changePct: 0, prev: { rzye: 0, rzrqye: 0 } },
          amount: { error: 'no_data', totalWan: 0, shWan: 0, szWan: 0, totalYi: 0, shYi: 0, szYi: 0 },
          score: { total: 0, northScore: 0, marginScore: 0, amountScore: 0, details: { northYi: 0, marginChangePct: 0, totalYi: 0 } }
        });
      }
      // 转换成与实时接口一致的结构
      const northYi = (row.north_net_yi != null) ? row.north_net_yi : 0;
      const totalYi = (row.amount_total_yi != null) ? row.amount_total_yi : 0;
      const marginChangePct = (row.margin_change_pct != null) ? row.margin_change_pct : 0;
      // 资金面评分（与 market-fund.js 中 getFundSnapshot 的算法保持一致：每项满分 6.67，共 20 分）
      const northScore = Math.min(6.67, Math.max(0, northYi >= 0 ? Math.log10(1 + northYi) * 4 : -Math.log10(1 + Math.abs(northYi)) * 4));
      const marginScore = Math.max(0, Math.min(6.67, 3.34 + marginChangePct * 1.5));
      const amountScore = Math.max(0, Math.min(6.67, (totalYi / 3000) * 6.67));
      const total = Math.round((northScore + marginScore + amountScore) * 10) / 10;
      return res.json({
        date: row.date,
        _fromHistory: true,
        north: {
          netInflow: Math.round(northYi * 1e8),
          hk2sh: 0, hk2sz: 0,
          netInflowYi: northYi
        },
        margin: {
          rzye: row.rzye || 0,
          rzjme: 0,
          rqye: (row.rzrqye || 0) - (row.rzye || 0),
          rzrqye: row.rzrqye || 0,
          changePct: marginChangePct,
          prev: { rzye: 0, rzrqye: 0 }
        },
        amount: {
          totalWan: Math.round(totalYi * 10000),
          shWan: Math.round((row.amount_sh_yi || 0) * 10000),
          szWan: Math.round((row.amount_sz_yi || 0) * 10000),
          totalYi: totalYi,
          shYi: row.amount_sh_yi || 0,
          szYi: row.amount_sz_yi || 0
        },
        score: {
          total: total,
          northScore: Math.round(northScore * 10) / 10,
          marginScore: Math.round(marginScore * 10) / 10,
          amountScore: Math.round(amountScore * 10) / 10,
          breakdown: '北向:' + Math.round(northScore * 10) / 10 + ' 融资:' + Math.round(marginScore * 10) / 10 + ' 成交:' + Math.round(amountScore * 10) / 10,
          details: { northYi: northYi, marginChangePct: marginChangePct, totalYi: totalYi }
        }
      });
    }
    // 不传 date：拉今天实时数据（保持原行为）
    const data = await marketFund.getFundSnapshot();
    if (data._nonTradingDay) {
      return res.json(data);
    }
    marketHistory.recordFundSnapshot(data).catch(e => console.warn('记录资金面失败:', e.message));
    res.json(data);
  } catch (e) {
    console.error('[market] getFundSnapshot 失败:', e.message);
    res.status(500).json({ error: '资金面获取失败: ' + e.message });
  }
});

// 情绪面：沪深两市涨跌停统计 + 上涨/下跌家数 + 评分（0-20 分）
// 数据源：东方财富 push2.eastmoney.com/api/qt/idxstat/get（沪市secid=1.000001 / 深市secid=0.399001）
// 入参：date - 可选，YYYY-MM-DD；不传则拉今天实时数据
app.get('/api/market/sentiment', auth.authMiddleware, async (req, res) => {
  try {
    const queryDate = req.query.date;
    if (queryDate) {
      // 查历史快照
      const row = await marketHistory.getRowByDate(queryDate);
      if (!row) {
        return res.json({
          date: queryDate,
          _noData: true,
          message: '该日期无数据',
          zt_count: 0, dt_count: 0, zt_dt_diff: 0,
          up_count: 0, down_count: 0, flat_count: 0, sample_size: 0,
          merged: { zt: 0, dt: 0, up: 0, down: 0, flat: 0 },
          score: { total: 0, sentimentScore: 0, upPctScore: 0, ztAbsScore: 0, details: {} }
        });
      }
      const zt = row.zt_count || 0;
      const dt = row.dt_count || 0;
      const up = row.up_count || 0;
      const down = row.down_count || 0;
      const flat = row.flat_count || 0;
      const sample = row.sample_size || 0;
      // 情绪面评分（与 market-sentiment.js 一致）
      const upPct = sample > 0 ? up / sample : 0;
      const upPctScore = upPct > 0.5 ? 10 : upPct > 0.3 ? 5 : 0;
      const ztAbsScore = zt > 60 ? 10 : zt > 30 ? 5 : 0;
      const total = upPctScore + ztAbsScore;
      return res.json({
        date: row.date,
        _fromHistory: true,
        zt_count: zt, dt_count: dt, zt_dt_diff: row.zt_dt_diff || (zt - dt),
        up_count: up, down_count: down, flat_count: flat, sample_size: sample,
        merged: { zt: zt, dt: dt, up: up, down: down, flat: flat },
        score: {
          total: total,
          sentimentScore: total,
          upPctScore: upPctScore,
          ztAbsScore: ztAbsScore,
          breakdown: '上涨占比:' + upPctScore + ' 涨停数:' + ztAbsScore,
          details: { upPct: upPct, zt: zt }
        }
      });
    }
    // 不传 date：拉实时
    const data = await marketSentiment.getSentimentSnapshot();
    if (data._nonTradingDay) {
      return res.json(data);
    }
    marketHistory.recordSentimentSnapshot(data).catch(e => console.warn('记录情绪面失败:', e.message));
    res.json(data);
  } catch (e) {
    console.error('[market] getSentimentSnapshot 失败:', e.message);
    res.status(500).json({ error: '情绪面获取失败: ' + e.message });
  }
});

// 市场数据历史快照：用于绘制两融余额 / 成交额 / 涨跌停折线图
// 入参：days - 最近 N 天（默认 30，最大 2600 ≈ 2020 年以来全量）
app.get('/api/market/history', auth.authMiddleware, async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 2600);
  try {
    // ★ 关键：进入历史接口时先 await 拉取资金面 + 情绪面，写入 market_history 后再查库
    //   这样保证"用户进入页面调 history"时，今天的最新数据必然已落库，
    //   避免之前在 indices 异步触发时的竞态条件
    //   getFundSnapshot / getSentimentSnapshot 自身有 5 分钟缓存，重复调用开销很低
    await Promise.all([
      marketFund.getFundSnapshot()
        .then(function(fund) {
          if (!fund._nonTradingDay) {
            return marketHistory.recordFundSnapshot(fund);
          }
        })
        .catch(function(e) { console.warn('[market] history 触发资金面失败:', e.message); }),
      marketSentiment.getSentimentSnapshot()
        .then(function(sentiment) {
          if (!sentiment._nonTradingDay) {
            return marketHistory.recordSentimentSnapshot(sentiment);
          }
        })
        .catch(function(e) { console.warn('[market] history 触发情绪面失败:', e.message); })
    ]);
    const rows = await marketHistory.getHistory(days);
    // 顺手侦测并回补近一年的成交额缺口（fire-and-forget，不阻塞本次响应）
    triggerAmountBackfill();
    res.json({ days: days, count: rows.length, data: rows });
  } catch (e) {
    console.error('[market] getHistory 失败:', e.message);
    res.status(500).json({ error: '历史数据获取失败: ' + e.message });
  }
});

// 成交额历史缺口自动回补
// 背景：market_history 里的 amount_* 列曾在多个区间长期为 0（东财接口超时 /
//   历史上未落库）。这些 0 会被前端的百分位计算当成「历史最低值」样本，
//   把当天的分位从真实的 P68 抬到 P87 —— 估值温度整体失真。
// 策略：进程内节流（默认 30 分钟最多跑一次），单次最多补 40 天，异步执行不阻塞响应。
let amountBackfillRunning = false;
let amountBackfillLastAt = 0;
const AMOUNT_BACKFILL_INTERVAL = 30 * 60 * 1000;

function triggerAmountBackfill() {
  if (process.env.AMOUNT_BACKFILL === '0') return;
  if (amountBackfillRunning) return;
  if (Date.now() - amountBackfillLastAt < AMOUNT_BACKFILL_INTERVAL) return;
  amountBackfillRunning = true;
  amountBackfillLastAt = Date.now();
  const since = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  amountBackfill.backfillAmount({ since: since, maxDays: 40 })
    .then(function(r) {
      if (r.filled > 0) {
        console.log('[market] 成交额历史自动回补：补齐 ' + r.filled + ' 天（' + r.firstDate + ' ~ ' + r.lastDate + '）');
      }
    })
    .catch(function(e) {
      console.warn('[market] 成交额历史自动回补失败:', e.message);
    })
    .then(function() {
      amountBackfillRunning = false;
    });
}
// 指数估值快照（蛋卷基金指数估值，63 指数 PE/PB/百分位/评级）
// 入参：force=1 绕过 2h 内存缓存强制重拉；进入时顺带落库当日快照（积累历史序列）
app.get('/api/market/valuation', auth.authMiddleware, async (req, res) => {
  try {
    const force = req.query.force === '1';
    const snapshot = await marketValuation.getValuationSnapshot(force);
    // 落库失败不影响读取（历史序列在每日首次访问时逐步积累）
    marketValuation.recordValuationSnapshot(snapshot)
      .catch(e => console.warn('[market] valuation 落库失败:', e.message));
    res.json(snapshot);
  } catch (e) {
    console.error('[market] getValuationSnapshot 失败:', e.message);
    res.status(502).json({ error: '估值数据获取失败: ' + e.message });
  }
});

// 单指数估值历史序列（PE/PB 百分位走势）
// 入参：code = 蛋卷指数代码（SH000300/SZ399006/...），days = 最近 N 行（默认 365）
app.get('/api/market/valuation/history', auth.authMiddleware, async (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!/^[A-Za-z0-9]{4,20}$/.test(code)) {
    return res.status(400).json({ error: 'code 格式错误，应为蛋卷指数代码如 SH000300' });
  }
  const days = Math.min(Math.max(parseInt(req.query.days) || 365, 1), 2600);
  try {
    const trend = await marketValuation.getIndexTrend(code, days);
    res.json({ code: code, days: days, count: trend.length, data: trend });
  } catch (e) {
    console.error('[market] getIndexTrend 失败:', e.message);
    res.status(500).json({ error: '估值历史获取失败: ' + e.message });
  }
});

// 单只指数 K线完整快照（含 MA5/10/20 + MACD(12,26,9) + 成交额）
// 入参：code = sh|zza500|cyb50|kc50，count = 30~1500（默认 120）
app.get('/api/market/kline/:code', auth.authMiddleware, async (req, res) => {
  const code = req.params.code;
  const count = Math.min(1500, Math.max(30, parseInt(req.query.count) || 120));
  try {
    const data = await market.getKLineSnapshot(code, count);
    res.json(data);
  } catch (e) {
    console.error('[market] getKLineSnapshot 失败:', e.message);
    res.status(500).json({ error: 'K线获取失败: ' + e.message });
  }
});

// 单只个股 K线（不限 A 股个股，symbol=sh600000 / sz000001 等）
// 入参：symbol = shXXXXXX / szXXXXXX，count = 30~2500（默认 1200，约 5 年；2500 ≈ 10 年）
//       adjust = auto（默认，异常时自动择优）/ qfq（前复权）/ hfq（后复权）/ raw（不复权）
//                ★ 口径选择权在前端：显式指定的口径不会被自动降级替换
app.get('/api/market/kline-stock/:symbol', auth.authMiddleware, async (req, res) => {
  const symbol = req.params.symbol.toLowerCase();
  if (!/^(sh|sz)\d{6}$/.test(symbol)) {
    return res.status(400).json({ error: 'symbol 格式错误，应为 shXXXXXX 或 szXXXXXX' });
  }
  const count = Math.min(3500, Math.max(30, parseInt(req.query.count) || 1200));   // 10 年日 K线 = ~2500 个交易日
  // 复权口径（白名单校验，非法值回退 auto）
  const RAW_ADJUST = String(req.query.adjust || 'auto').toLowerCase();
  const adjust = ['auto', 'qfq', 'hfq', 'raw'].indexOf(RAW_ADJUST) >= 0 ? RAW_ADJUST : 'auto';
  // 起始日期模式：?from=2016-01-01 → 返回 from 至今的全部数据（覆盖 count 语义）
  const RAW_FROM = String(req.query.from || '').trim();
  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(RAW_FROM) ? RAW_FROM : null;
  try {
    const data = await market.getKLineSnapshotForSymbol(symbol, count,
      fromDate ? { adjust: adjust, startDate: fromDate } : { adjust: adjust });
    res.json(data);
  } catch (e) {
    console.error('[market] getKLineSnapshotForSymbol 失败:', e.message);
    res.status(500).json({ error: 'K线获取失败: ' + e.message });
  }
});

// ============================================================
// 回测标的池（bt_universe）：随机标的 + 池子覆盖率
//
// 池子由 server/build-universe.js 按建池时的总市值排名固定（默认前 3500 只），
// K 线由 server/prewarm-kline.js --universe 从 2016-01-04 灌满。
// 这两个接口只读，不写库。
// ============================================================

/** N 天前的 YYYY-MM-DD（本地时区，用于判断"数据是否落后"） */
function isoDaysAgo(n) {
  const d = new Date(Date.now() - n * 86400000);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// 随机取一只回测标的
//   ?exclude=sh600519,sz000001   排除（前端传「近期已抽过的」，避免连点重复）
//   ?minBars=250                 候选最少根数（默认 150，够一局练习）
//   ?ensure=1                    抽中后同步补到最新（默认 1；0 = 只抽不补）
// 出参：{ symbol, name, rank, mcap_yi, bars, firstDate, lastDate, filled, stale, total }
app.get('/api/backtest/universe/random', auth.authMiddleware, async (req, res) => {
  try {
    const exclude = String(req.query.exclude || '').split(',').map(s => s.trim()).filter(Boolean);
    const minBars = Math.min(3000, Math.max(0, parseInt(req.query.minBars, 10) || 150));
    const ensure = String(req.query.ensure || '1') !== '0';

    // 最多抽 3 次：抽到的新股（上市不足一局）在补数后仍不够长就换一只
    let row = null, filled = false, stale = false, bars = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      row = await klineStore.randomUniverseSymbol({ exclude: exclude, minBars: minBars, maxStaleDays: 4 });
      if (!row) break;

      // ★ 「获取时自动补全最近缺失的数据」：
      //   prewarm 是批量灌历史，这里补的是**建池之后才产生的新交易日**。
      //   回源会走 getKLineSnapshotForSymbol 的惰性同步（尾部比对 + append），
      //   顺带处理除权导致的前复权整体重算。
      //   ⚠️ 只在"明显落后"时才补：库里只差 1~3 天是常态（当天还没收盘同步），
      //      为它同步等一次回源要 1~2s，而下面的 kline-stock 请求本身还会再补一次，
      //      等于白等两遍。随机按钮要的是"立刻开局"。
      if (ensure) {
        const needSync = !row.last_date || row.last_date < isoDaysAgo(10);
        if (needSync) {
          try {
            await Promise.race([
              market.getKLineSnapshotForSymbol(row.symbol, 3500,
                { adjust: 'auto', startDate: '2016-01-04', noCache: true }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('补数超时')), 5000)),
            ]);
            filled = true;
          } catch (e) {
            stale = true;
            console.warn('[universe] ' + row.symbol + ' 补数失败: ' + e.message);
          }
        }
      }

      const meta = await klineStore.getMeta(row.symbol);
      bars = (meta && meta.bar_count) || 0;
      row.last_date = (meta && meta.last_date) || row.last_date;
      row.first_date = (meta && meta.first_date) || row.first_date;
      if (bars >= minBars || attempt === 2) break;
      // 数据仍不够 → 把它加进排除名单，换一只
      exclude.push(row.symbol);
    }

    if (!row) {
      return res.status(404).json({
        error: '标的池为空，请先执行 node server/build-universe.js 建池',
        hint: '池子为空时随机按钮无法工作',
      });
    }
    const stats = await klineStore.getUniverseStats();
    res.json({
      symbol: row.symbol,
      name: row.name || '',
      rank: row.rank || 0,
      mcap_yi: row.mcap_yi || 0,
      bars: bars,
      firstDate: row.first_date || null,
      lastDate: row.last_date || null,
      filled: filled,          // 本次是否真的触发过补数
      stale: stale,            // 想补但补失败（前端可提示"数据可能落后"）
      total: stats.total || 0,
      // ★ 练习轮次标记：drawnCount = 这只票被练过几次（本次抽取**之前**的值）。
      //   0 = 没练过；>0 = 池子里没练过的已经抽空了，这是第 drawnCount+1 次。
      //   真正的 +1 由前端在"开局成功"后调 /api/backtest/universe/mark 完成，
      //   所以抽中了但加载失败不会白白消耗掉这只票。
      drawnCount: row.drawn_count || 0,
      round: stats.round || 1,
      drawn: stats.drawn || 0,
      untouched: stats.untouched || 0,
      remaining: stats.remaining || 0,
    });
  } catch (e) {
    console.error('[universe] random 失败:', e.message);
    res.status(500).json({ error: '随机标的失败: ' + e.message });
  }
});

// ============================================================
// 练习轮次标记：给标的打「已练」印记
//
// 随机抽取走 randomUniverseSymbol 的 ORDER BY drawn_count ASC，
// 永远优先挑标记最小的那一档 —— 于是池子被一轮一轮地过完，
// 只有整池都练过一遍后才会重复抽到同一只标的。
//
// ★ 为什么不由 /universe/random 自己计数：
//   抽取 ≠ 练习。抽到了但数据加载失败（停牌、接口抖动）不该消耗这只票，
//   所以 +1 交给前端在"开局成功"之后调这个接口。
//   计数规则（只有最低档才 +1）在 kline-store 里，见 markUniverseDrawn 的注释。
// ============================================================
app.post('/api/backtest/universe/mark', auth.authMiddleware, async (req, res) => {
  try {
    const sym = String((req.body && req.body.symbol) || req.query.symbol || '').trim().toLowerCase();
    if (!/^(sh|sz|bj)\d{6}$/.test(sym)) {
      return res.status(400).json({ error: '标的代码格式不对: ' + sym });
    }
    const r = await klineStore.markUniverseDrawn(sym);
    if (!r) {
      // 不在标的池里（用户手动输入的池外标的）—— 正常情况，不用报错
      return res.json({ ok: false, symbol: sym, inUniverse: false });
    }
    const stats = await klineStore.getUniverseStats();
    res.json({
      ok: true, symbol: r.symbol, inUniverse: true,
      drawnCount: r.drawnCount,   // 该标的当前所处的轮次
      bumped: r.bumped,           // 本次是否真的 +1（false = 已领先当前轮次）
      drawn: stats.drawn || 0,
      untouched: stats.untouched || 0,
      total: stats.total || 0,
      round: stats.round || 1,
      remaining: stats.remaining || 0,   // 当前这一轮还剩多少只没练
    });
  } catch (e) {
    console.error('[universe] mark 失败:', e.message);
    res.status(500).json({ error: '标记失败: ' + e.message });
  }
});

// 池子覆盖率：多少只已灌满 2016 起的历史
app.get('/api/backtest/universe/stats', auth.authMiddleware, async (req, res) => {  try {
    const s = await klineStore.getUniverseStats();
    res.json(s);
  } catch (e) {
    console.error('[universe] stats 失败:', e.message);
    res.status(500).json({ error: '统计失败: ' + e.message });
  }
});

// 批量查股票名称（轻量接口，不返回 K 线）
// 入参：?symbols=sh600000,sz000001   （最多 50 个，逗号分隔）
// 出参：{ names: { 'sh600000': '浦发银行', 'sz000001': '平安银行' }, missing: [...] }
app.get('/api/market/stock-names', auth.authMiddleware, async (req, res) => {
  const raw = (req.query.symbols || '').toString().trim();
  if (!raw) return res.status(400).json({ error: 'symbols 参数必填' });
  const symbols = raw.split(',').map(s => s.trim().toLowerCase()).filter(s => /^(sh|sz)\d{6}$/.test(s)).slice(0, 50);
  if (!symbols.length) return res.status(400).json({ error: 'symbols 格式错误，应为 shXXXXXX 或 szXXXXXX' });
  try {
    // 数据源优先级：腾讯 → 新浪（fallback）
    //   腾讯 qt.gtimg.cn 对部分股返回 missing（如 prefix 写反的股）
    //   新浪 hq.sinajs.cn 会自动探测 prefix，命中率更高
    let quotes = await market.fetchQuotes(symbols);
    const names = {};
    const missing = [];
    for (const sym of symbols) {
      if (quotes[sym] && quotes[sym].name) names[sym] = quotes[sym].name;
      else missing.push(sym);
    }
    if (missing.length > 0) {
      // 用新浪查 remaining（自动探测 prefix）
      const sinaNames = await market.fetchNamesFromSina(missing);
      for (const sym of missing) {
        if (sinaNames[sym]) names[sym] = sinaNames[sym];
      }
    }
    const finalMissing = symbols.filter(sym => !names[sym]);
    res.json({ names, missing: finalMissing });
  } catch (e) {
    console.error('[market] stock-names 失败:', e.message);
    res.status(500).json({ error: '查名失败: ' + e.message });
  }
});

// 标的搜索（按名称 / 拼音首字母 / 纯数字代码 / 带前缀代码）
//   用于回测页标的输入框的自动补全下拉，解决"必须手输 shXXXXXX"的不便。
//   返回 { results: [{ symbol, code, name, market, pinyin }] }
//   上游失败时返回空列表而不是 500 —— 搜索是辅助功能，
//   不应因为上游抖动把页面搞报错（前端失败时退回手动输入）。
app.get('/api/market/search', auth.authMiddleware, async (req, res) => {
  const q = (req.query.q || '').toString().trim();
  if (!q) return res.json({ results: [] });
  if (q.length > 30) return res.status(400).json({ error: '关键词过长' });
  try {
    const results = await market.searchSymbols(q, 10);
    res.json({ results });
  } catch (e) {
    console.error('[market] 标的搜索失败:', e.message);
    res.json({ results: [], error: '搜索服务暂不可用' });
  }
});

// 标的归一化（纯数字 / 后缀写法 → shXXXXXX / szXXXXXX）
//   前端在提交加载前调用，避免用户为了省事输 600000 而加载失败。
app.get('/api/market/normalize-symbol', auth.authMiddleware, (req, res) => {
  const raw = (req.query.symbol || '').toString().trim();
  const symbol = market.normalizeSymbol(raw);
  res.json({ input: raw, symbol, ok: !!symbol });
});

// K 线本地库状态（供排查"某个标的到底入库没有 / 拉了多少"）
// 设计背景：数据是按需惰性入库的，用户看不到进度，容易误以为"没在拉"。
// 这个接口把名单总数、已入库数量、以及指定标的的详情暴露出来。
app.get('/api/market/kline-store/status', auth.authMiddleware, async (req, res) => {
  try {
    const stats = await klineStore.getStats();
    // 名单里有市值但还没有 K 线的数量
    const meta = await klineStore.getMeta((req.query.symbol || '').toString().trim().toLowerCase());
    res.json({
      listTotal: stats.metas,          // 名单总数（refresh-stock-list 写入）
      storedSymbols: stats.symbols,    // 已有 K 线的标的数
      storedBars: stats.bars,          // K 线总行数
      symbol: meta ? {
        symbol: meta.symbol,
        name: meta.name,
        mcap_yi: meta.mcap_yi,
        bar_count: meta.bar_count,
        first_date: meta.first_date,
        last_date: meta.last_date,
        last_sync: meta.last_sync,
      } : null,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== 通用数据 API（所有新功能的统一存储接口）=====
// 设计理念：前端只需 DataStore.collection('xxx')，后端自动处理存储与同步
// userId 从 JWT token 中获取，无需在 URL 中传递

// 获取某 collection 的全部数据
app.get('/api/data/:collection', auth.authMiddleware, (req, res) => {
  const userId = req.user.userId;
  const collection = req.params.collection;
  db.all(
    'SELECT item_id, data_json, updated_at FROM user_data WHERE user_id = ? AND collection = ? ORDER BY updated_at DESC',
    [userId, collection],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      const items = (rows || []).map(r => {
        try { return { id: r.item_id, data: JSON.parse(r.data_json), updatedAt: r.updated_at }; }
        catch (e) { return null; }
      }).filter(Boolean);
      res.json({ collection, items });
    }
  );
});

// 保存/更新单条数据
app.post('/api/data/:collection', auth.authMiddleware, (req, res) => {
  const userId = req.user.userId;
  const collection = req.params.collection;
  const { id, data } = req.body;
  if (!id || !data) return res.status(400).json({ error: '缺少 id 或 data' });
  db.run(
    `INSERT INTO user_data (user_id, collection, item_id, data_json, updated_at)
     VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, collection, item_id) DO UPDATE SET
       data_json = excluded.data_json, updated_at = CURRENT_TIMESTAMP`,
    [userId, collection, String(id), JSON.stringify(data)],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id, message: '已保存' });
    }
  );
});

// 批量保存（减少请求次数，适用于初次同步）
app.post('/api/data/:collection/batch', auth.authMiddleware, (req, res) => {
  const userId = req.user.userId;
  const collection = req.params.collection;
  const { items } = req.body;
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items 必须是数组' });
  db.serialize(() => {
    const stmt = db.prepare(
      `INSERT INTO user_data (user_id, collection, item_id, data_json, updated_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id, collection, item_id) DO UPDATE SET
         data_json = excluded.data_json, updated_at = CURRENT_TIMESTAMP`
    );
    items.forEach(item => {
      if (item.id && item.data) {
        stmt.run([userId, collection, String(item.id), JSON.stringify(item.data)]);
      }
    });
    stmt.finalize();
    res.json({ message: '批量保存完成', count: items.length });
  });
});

// 删除单条数据
app.delete('/api/data/:collection/:itemId', auth.authMiddleware, (req, res) => {
  const userId = req.user.userId;
  const { collection, itemId } = req.params;
  db.run(
    'DELETE FROM user_data WHERE user_id = ? AND collection = ? AND item_id = ?',
    [userId, collection, itemId],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ message: '已删除' });
    }
  );
});

// 清空某 collection 的全部数据
app.delete('/api/data/:collection', auth.authMiddleware, (req, res) => {
  const userId = req.user.userId;
  const collection = req.params.collection;
  db.run(
    'DELETE FROM user_data WHERE user_id = ? AND collection = ?',
    [userId, collection],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ message: '已清空', affected: this.changes });
    }
  );
});

// ===== 全局错误处理（必须放在所有路由之后）=====
// 没有这个中间件时，express.json() 抛出的 413/400 会返回 HTML 错误页，
// 前端 await res.json() 解析失败，报出与真实原因无关的报错。
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status === 413) {
    return res.status(413).json({ error: '请求体过大，请减少单次提交的数据量' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: '请求体不是合法的 JSON' });
  }
  console.error('[server] 未处理的错误:', err.message);
  res.status(status).json({ error: status >= 500 ? '服务器内部错误' : err.message });
});

// 启动服务器
const httpServer = app.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
  console.log(`本地访问: http://localhost:${PORT}`);
  // 启动后异步补齐成交额历史（不阻塞监听；data.db 被重建/换机器部署时靠这一步补全）
  // AMOUNT_BACKFILL=0 可关闭
  setTimeout(function() {
    amountBackfill.bootstrapAmount();
  }, 3000);
});

// WebSocket 升级必须挂在真正的 http.Server 上 —— 只 mount 路由是不够的。
// 漏了这一步，easy-stock 的实时行情（/overview/api/v1/ws/stream）握手无人处理，
// 前端会一直停留在「实时流待命」状态。
require('./overview-proxy').attachUpgrade(httpServer);
