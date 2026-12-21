# overview（easy-stock 行情总览）— 开发约定

> 本文件描述 `overview/` 子项目在本仓库（TradeManager）中的实际约定。
> 此前版本描述的是另一台机器上的开源/商业双远程工作流（jundizhou/easy-stock 等），
> 与本仓库不符，已重写。若那套工作流仍存在于别处，规则在那里维护，不在本文件。

## 本仓库的 git 事实

- 远程只有一个：`origin` → `git@github.com:KingsCooober/TradeManager.git`。
- 分支：`master`，直接跟踪 `origin/master`。
- `overview/` 不是独立 git 仓库，没有自己的 remote、分支或 oss/commercial 之分；
  任何「切换远程 / 切换版本」的操作在本仓库都不适用。
- 提交与推送遵循根目录的约定：用户明确要求时才推送；不自动 push。

## 目录职责

- `overview/frontend/`：React + Vite + TypeScript 工作台（easy-stock UI）。
- `overview/backend/`：Go 服务（module `easy-stock/backend`，端口 20081，
  生产上由交易台 `server/overview-proxy.js` 作为子进程拉起并反向代理 `/overview/*`）。
- `public/overview-app/`：**随 git 提交的前端构建产物**（不是生成目录）。
  CI（`.github/workflows/deploy.yml`）设有闸门：`overview/frontend` 源码有改动
  而 `public/overview-app` 未同步时，部署直接失败。改完源码必须执行
  `npm run publish:overview`（根目录脚本：构建 + 同步产物）并把产物一并提交。
- 本机 `overview/frontend/dist/`、`tsconfig.tsbuildinfo` 已被 gitignore，是构建中间物。

## 前端

- 构建/测试：`cd overview/frontend && npm run build`；`npx tsc -b`；`npx vitest run`。
- 工作台组件在 `App.tsx` 中懒加载（`React.lazy`），首屏只装总控台；
  新增工作台记得沿用 `lazy(() => import(...))` 模式，别退回全量打进主 chunk。
- `vite.config.ts` 的 `manualChunks` 按库分块（klinecharts / html2canvas / markdown /
  lucide / vendor），新增重型依赖时考虑加对应分组。
- localStorage 测试桩统一取 `src/test-helpers/local-storage.ts`
  （jsdom 的 localStorage 是惰性对象，别直接 `window.localStorage.clear()`）。

## 后端（Go）

- toolchain：`go.mod` 要求 go 1.27；CI 里交叉编译 `CGO_ENABLED=0 GOOS=linux GOARCH=amd64`。
- 生产部署走「滚动 Release + 服务器自拉」（见根 `scripts/deploy.sh` 与 deploy.yml），
  服务器上的 `hermes-runtime/`（约 300MB）与 `hermes-src/` 是 easy-stock 依赖的
  Hermes 运行时与 editable 源码，**是生产资产且被 .gitignore 排除，不得清理**。
- 测试：`go vet ./...` + `go test ./internal/...`（网络依赖用 `GOPROXY=https://goproxy.cn,direct`）。
- `internal/nationalteam/holders_seed.json` 是**内嵌年报快照**（22 只宽基 ETF 年报 §9.2 前十名持有人），
  由 `scripts/build-etf-holders-snapshot.py` 生成（需要 `pypdf`）。它每年 3–4 月才变，运行时**不联网、
  不解析 PDF**；要更新就重跑脚本再提交。汇金系归类与金额换算在 Go 里做（`holders.go`），别写回 JSON。
  年报只披露前十名：`huijin_present=false` 的 ETF 是「未进前十」，不是 0。

## 后端文档

- `overview/backend/docs/architecture.md`、`hermes-integration.md` 描述当前实现，
  改动相关行为时同步更新，不要留下已删除功能的描述（如 AI 对话已移除）。
