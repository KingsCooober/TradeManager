#!/bin/bash
# TradeManager 部署脚本
# 由 GitHub Actions 在 push 到 master 后自动调用，也可在服务器上手动执行
# 注意：代码同步（git reset）由 workflow 完成，本脚本只负责重启与验证

set -e
cd /var/www/trademanager/server

# ★ Node 版本必须与服务实际运行的版本一致。
#   服务器上同时存在两套 node：/usr/bin/node (v18) 和 nvm 的 v22，
#   而 node_modules/sqlite3 的原生模块 (node_sqlite3.node) 是针对 v22 编译的。
#   若用 v18 跑脚本，require('sqlite3') 会直接 Segmentation fault ——
#   表现为「回填脚本静默失败、数据库一行没写」，而主服务（nohup 起的同一 PATH）
#   反而可能起不来或崩在 EADDRINUSE。这里显式锁定服务实际使用的 node。
NODE_BIN="${NODE_BIN:-}"
if [ -z "$NODE_BIN" ]; then
  # 优先复用当前正在跑的服务的 node（最贴近真实运行环境）
  RUNNING_PID=$(pgrep -f 'node .*trademanager/server/server\.js' | head -1 || true)
  if [ -n "$RUNNING_PID" ] && [ -e "/proc/$RUNNING_PID/exe" ]; then
    NODE_BIN=$(readlink -f "/proc/$RUNNING_PID/exe" 2>/dev/null || true)
  fi
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  # 退回 nvm 的 v22，再退回 PATH 上的 node
  if [ -x /root/.nvm/versions/node/v22.22.2/bin/node ]; then
    NODE_BIN=/root/.nvm/versions/node/v22.22.2/bin/node
  else
    NODE_BIN=$(command -v node)
  fi
fi
echo "[deploy] 使用 node: $NODE_BIN ($($NODE_BIN -v 2>/dev/null))"

echo "[deploy] 停止旧服务..."
# ★ 这台服务器上 trade server 由 PM2 守护（pm2-root.service → pm2 resurrect →
#   trademanager，autorestart=true）。直接 pkill 会被 PM2 立刻拉起来占住 3000，
#   接着 nohup 起的新 node 全部撞 EADDRINUSE（曾因此部署失败、后端没起来）。
#   所以：能识别到 PM2 托管的就交给 pm2 重启，否则退回 pkill + nohup。
PM2_BIN=""
for cand in /root/.nvm/versions/node/v22.22.2/bin/pm2 "$(command -v pm2 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then PM2_BIN="$cand"; break; fi
done
PM2_APP=""
if [ -n "$PM2_BIN" ]; then
  # 找 pm_exec_path 指向本目录 server.js 的进程名
  PM2_APP=$("$PM2_BIN" jlist 2>/dev/null | "$NODE_BIN" -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      try{const a=JSON.parse(s);const p=a.find(x=>(x.pm2_env||{}).pm_exec_path==="/var/www/trademanager/server/server.js");
      if(p)console.log(p.name);}catch(e){}
    });' 2>/dev/null || true)
fi

# ★ easy-stock 后端必须单独收掉，且要在 node 重启**之前**。
#   它本是 node 的子进程、随 node 退出，但 node 被 SIGKILL 或 exit handler 没跑完时
#   它会变成 PPID=1 的孤儿，继续占着 20081 跑**已被替换的旧二进制**；新 node 的
#   overview-proxy 探测到 20081 有响应就按「已在跑则复用」跳过拉起，于是永远不换新版。
#   （曾因此出现「部署显示成功、二进制也换了，但线上还是旧行为」。）
#   放在 node 重启之后也不行：那会把新 node 刚拉起的新 easy-stock 又杀掉。
#
# ★ 不能用 pkill -f 'scripts/easy-stock-server'：CI 的 ssh-action 把整个脚本内联成
#   `sh -c '...'` 执行，命令行里就含有这段字面量，pkill -f 会连 SSH 会话自己一起杀掉
#   （实测退出码 143 = SIGTERM，部署步骤莫名失败）。改为锚定路径 + 排除自身进程。
echo "[deploy] 停止 easy-stock 后端..."
stop_easy_stock() {
  local sig="$1" pids p
  pids=$(pgrep -f '^/var/www/trademanager/scripts/easy-stock-server(/main)?$' 2>/dev/null || true)
  [ -z "$pids" ] && return 0
  for p in $pids; do
    [ "$p" = "$$" ] && continue
    [ "$p" = "$PPID" ] && continue
    kill "-$sig" "$p" 2>/dev/null || true
  done
}
stop_easy_stock TERM
for i in $(seq 1 10); do
  if ! ss -lnt 2>/dev/null | grep -q ':20081 '; then break; fi
  sleep 1
done
if ss -lnt 2>/dev/null | grep -q ':20081 '; then
  echo "[deploy] ⚠ 20081 仍被占用，强制结束残留 easy-stock 进程"
  stop_easy_stock KILL
  sleep 2
fi

if [ -n "$PM2_APP" ]; then
  echo "[deploy] 检测到 PM2 托管（$PM2_APP），用 pm2 重启"
  # ★ 必须把 v22 的 bin 目录放到 PATH 最前：PM2 用 exec_interpreter=node 拉子进程，
  #   找不到 v22 的 node 时会退回 /usr/bin/node（v18）—— 而 sqlite3 原生模块是为 v22
  #   编译的，v18 加载即崩，PM2 于是反复重启（实测 restarts 涨到 1800+、站点 000）。
  #   pm2 自身是 v22 起的守护进程，但 restart 出来的子进程按当前 PATH 解析 node。
  export PATH="$(dirname "$NODE_BIN"):$PATH"
  "$PM2_BIN" restart "$PM2_APP" --update-env >/dev/null 2>&1 || true
else
  # 同样锚定匹配，避免匹配到 ssh-action 的内联命令行把当前会话一起杀掉。
  stop_trade_server() {
    local sig="$1" pids p
    pids=$(pgrep -f '^node /var/www/trademanager/server/server\.js$' 2>/dev/null || true)
    [ -z "$pids" ] && return 0
    for p in $pids; do
      [ "$p" = "$$" ] && continue
      [ "$p" = "$PPID" ] && continue
      kill "-$sig" "$p" 2>/dev/null || true
    done
  }
  stop_trade_server TERM
  # ★ 必须确认端口真正释放：只 pkill + sleep 1 时，旧进程常在收尾中的 SQLite 事务里
  #   慢一拍退出，新进程紧接着 listen 会撞 EADDRINUSE 直接退出 —— 表现为「部署成功但
  #   线上还是旧代码」。这里最多等 15 秒直到 3000 端口无人监听。
  for i in $(seq 1 15); do
    if ! ss -lnt 2>/dev/null | grep -q ':3000 '; then break; fi
    sleep 1
  done
  if ss -lnt 2>/dev/null | grep -q ':3000 '; then
    echo "[deploy] ⚠ 3000 端口仍被占用，强制结束残留进程"
    stop_trade_server KILL
    sleep 2
  fi
fi

# 成交额历史回填：market_history.amount_* 若为 0/NULL，会被前端百分位当成
# 「历史最低样本」，把当天的估值温度分位从真实值抬高（线上曾因此 P68 显示成 P87）。
# 这里在重启前跑一次全量校验式回填：无缺口时秒退，有缺口才联网补。
# 失败不阻断部署（server.js 启动时和 history 接口还会各自动重试一次）。
echo "[deploy] 校验并回填成交额历史..."
"$NODE_BIN" backfill-amount.js 2020-01-01 || echo "[deploy] ⚠ 成交额回填失败，继续部署（服务启动后会重试）"

# 估值历史回填：valuation_history 原本靠「每日首次访问落一行」自积累，
# 新库/新机器上是空的，估值温度模块的温度计走势图和详情弹窗都没有历史可画。
# 用蛋卷的单指数 PE 历史接口（2016 年起）回填，只补空行、不覆盖真实快照。
# 联网逐指数拉取约 30~60 秒；失败不阻断部署（页面仍显示当日快照）。
echo "[deploy] 校验并回填估值历史..."
"$NODE_BIN" backfill-valuation.js || echo "[deploy] ⚠ 估值历史回填失败，继续部署"

echo "[deploy] 启动新服务..."
# JWT 密钥：优先用环境变量（多机部署/需要共用时在服务器上导出 JWT_SECRET）。
# 未设置时 server/auth.js 会在 server/.jwt-secret 生成并持久化一份本机专用密钥，
# 该文件已 gitignore，不会被部署覆盖，因此重启后登录态依然有效。
# 若站点走 HTTPS，建议同时导出 COOKIE_SECURE=1，让会话 Cookie 带上 Secure 标记。
if [ -n "$PM2_APP" ]; then
  # 已经通过 pm2 restart 拉起（带 autorestart 兜底），不再手动 nohup 抢端口
  for i in $(seq 1 30); do
    if ss -lnt 2>/dev/null | grep -q ':3000 '; then break; fi
    sleep 1
  done
else
  nohup "$NODE_BIN" server.js >> out.log 2>&1 < /dev/null &
  sleep 4
fi

if curl -sf http://localhost:3000/ > /dev/null; then
  NEW_PID=$(pgrep -f 'node .*trademanager/server/server\.js' | head -1)
  echo "[deploy] ✅ 部署成功，服务运行中 (PID: $NEW_PID)"
  # easy-stock 由 overview-proxy 随 node 启动拉起；等它就绪再收尾，
  # 否则部署日志说成功、行情总览其实还在冷启动。
  for i in $(seq 1 20); do
    if curl -sf -m 5 http://127.0.0.1:20081/api/health > /dev/null 2>&1; then
      echo "[deploy] ✅ easy-stock 后端已就绪 (PID: $(pgrep -f '^/var/www/trademanager/scripts/easy-stock-server' | head -1))"
      break
    fi
    if [ "$i" = "20" ]; then
      echo "[deploy] ⚠ easy-stock 后端未就绪，见 server/overview.log"
    fi
    sleep 2
  done
else
  echo "[deploy] ❌ 服务未响应，请检查 server/out.log"
  tail -20 out.log || true
  exit 1
fi
