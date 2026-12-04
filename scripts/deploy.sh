#!/bin/bash
# TradeManager 部署脚本
# 由 GitHub Actions 在 push 到 master 后自动调用，也可在服务器上手动执行
# 注意：代码同步（git reset）由 workflow 完成，本脚本只负责重启与验证

set -e
cd /var/www/trademanager/server

echo "[deploy] 停止旧服务..."
pkill -f 'node /var/www/trademanager/server/server.js' 2>/dev/null || true
sleep 1

# 成交额历史回填：market_history.amount_* 若为 0/NULL，会被前端百分位当成
# 「历史最低样本」，把当天的估值温度分位从真实值抬高（线上曾因此 P68 显示成 P87）。
# 这里在重启前跑一次全量校验式回填：无缺口时秒退，有缺口才联网补。
# 失败不阻断部署（server.js 启动时和 history 接口还会各自动重试一次）。
echo "[deploy] 校验并回填成交额历史..."
node backfill-amount.js 2020-01-01 || echo "[deploy] ⚠ 成交额回填失败，继续部署（服务启动后会重试）"

# 估值历史回填：valuation_history 原本靠「每日首次访问落一行」自积累，
# 新库/新机器上是空的，估值温度模块的温度计走势图和详情弹窗都没有历史可画。
# 用蛋卷的单指数 PE 历史接口（2016 年起）回填，只补空行、不覆盖真实快照。
# 联网逐指数拉取约 30~60 秒；失败不阻断部署（页面仍显示当日快照）。
echo "[deploy] 校验并回填估值历史..."
node backfill-valuation.js || echo "[deploy] ⚠ 估值历史回填失败，继续部署"

echo "[deploy] 启动新服务..."
# JWT 密钥：优先用环境变量（多机部署/需要共用时在服务器上导出 JWT_SECRET）。
# 未设置时 server/auth.js 会在 server/.jwt-secret 生成并持久化一份本机专用密钥，
# 该文件已 gitignore，不会被部署覆盖，因此重启后登录态依然有效。
# 若站点走 HTTPS，建议同时导出 COOKIE_SECURE=1，让会话 Cookie 带上 Secure 标记。
nohup node server.js >> out.log 2>&1 < /dev/null &
sleep 4

if curl -sf http://localhost:3000/ > /dev/null; then
  NEW_PID=$(pgrep -f 'node /var/www/trademanager/server/server.js' | head -1)
  echo "[deploy] ✅ 部署成功，服务运行中 (PID: $NEW_PID)"
else
  echo "[deploy] ❌ 服务未响应，请检查 server/out.log"
  exit 1
fi
