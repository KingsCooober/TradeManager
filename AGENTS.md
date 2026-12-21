# TradeManager — Agent 指南

## 项目简介

单页原生 JS 应用（交易日志 / 仓位管理器）+ Node.js/Express 后端。
中文 UI（`lang="zh-CN"`）。无构建步骤、无打包器、无 TypeScript、无测试框架。

## 架构

### 前端（根目录）

`index.html` 通过 `<script>` 标签按严格顺序加载模块：

```
utils.js → database.js → sync.js → storage.js → calculator.js → table.js → charts.js → main.js
```

**加载顺序至关重要。** 后面的文件依赖前面文件的全局变量。新增模块需在 `index.html` 中按正确位置添加 `<script>` 标签。

### 壁纸主题（`wallpaper.js` / `wallpaper.css`）

- 全站共享的背景壁纸功能，入口是顶栏的 🖼️ 按钮，也挂在「⚙️ 设置 → 外观」里。
- **`js/wallpaper.js` 必须在 `<head>` 中加载**（早于 body 渲染），这样刷新时不会先闪默认底色再出现壁纸。
  它只往 `<html>` 上写 `data-wallpaper` / `data-wallpaper-glass` 和 `--aw-*` 变量；具体怎么画在 `css/wallpaper.css`。
- **叠加层必须挂在 `html::before`（图片）/ `html::after`（遮罩）上，不能挂 `body::before`。**
  实测 Chrome 里 `body::before` 的负 `z-index` 会被排到画布底色之下，壁纸整页看不见；
  换成 `html::before/::after`、都用 `z-index: -1`（同层级下 `::after` 后绘制，正好叠在图片上）才正常。
  因此 `html[data-wallpaper="on"] body` 必须保持透明背景，否则壁纸会被 body 自己的底色盖住。
- **壁纸跟随用户账户**：登录后配置写进 `user_data` 表（`collection='wallpaper'`、`item_id='current'`），
  走通用接口 `GET/POST /api/data/wallpaper`，按 `user_id` 隔离，换设备登录自动拉取；未登录只写本机。
  冲突用配置里的 `ts`（毫秒时间戳）做后写胜出：远端新则覆盖本机，本机新则推上去。
- 玻璃态（卡片半透明）除了开关还带**透明度滑杆**：配置字段 `glassAlpha`（0~1，越小越透，0 = 完全透明），
  `apply()` 把它写成 `--aw-glass-alpha`，`wallpaper.css` 里卡片 / 输入框 / 顶栏的 rgba alpha
  全部由这个变量 + `calc()` 推导 —— 包括 `.app-header` 的 `--header-bg`（比卡片多 0.10，略实一点）。
  顶部标签栏 `.header-tab` 的纯色底在 `main.css` 里用 `color-mix(...#hex var(--aw-tab-alpha,100%), transparent)`
  写，玻璃态下 `--aw-tab-alpha: calc(var(--aw-glass-alpha) * 80% + 20%)`（留 20% 地板保证白字可读），所以标签也跟着变通透；
  改标签配色时记得保留「纯色兜底 + color-mix」两行。
  新增需要跟随玻璃态的容器时，颜色也必须写成 `rgba(..., var(--aw-glass-alpha))`，别再硬编码 alpha。
- 磨砂（卡片背后的模糊）是**独立于透明度**的第二个旋钮：配置字段 `glassBlur`（0~30px，默认 16），
  `apply()` 拼好整套 filter 写进 `--aw-glass-filter` / `--aw-glass-filter-header`（0 时写 `none`），
  CSS 里只 `backdrop-filter: var(--aw-glass-filter, ...)`。所以「透明度 100% + 磨砂 0」= 完全透明玻璃，
  壁纸透过卡片是清晰的；「透明度 100% + 磨砂 16px」= 只有模糊、没有白底。
- 另一个容易混的旋钮：`blur`（面板里的「壁纸模糊」）作用于 `html::before` 的壁纸图层本身，
  会把整张背景图糊掉，与卡片的磨砂完全无关。
- 本机 `localStorage` 仍作为首屏缓存，key 按账号加后缀（`app_wallpaper` / `app_wallpaper::<userId>`，
  自定义图同理 `app_wallpaper_custom[::userId]`），同一浏览器换账号不会串图；
  `sync.js` 在登录/注册/退出/登录态失效时派发 `app-user-change` 事件，`wallpaper.js` 据此切作用域并重新拉取。
- 自定义图片会随配置上传，所以压缩得更狠（长边 1920、体积 ≤1.6MB），不是原图直传。
- 默认壁纸按明暗主题各一张：`public/img/wallpaper-default-light.jpg` / `-dark.jpg`；
  `wallpaper.js` 用 MutationObserver 监听 `data-theme`，切主题时自动换图。
- 内置预设 = 2 张默认图 + 5 个渐变 + 2 个纯色 + 自定义上传 + 不使用壁纸，新增预设只需改 `PRESETS` 数组。

### 后端（`server/`）

`server/server.js` — Express + SQLite（`sqlite3`），端口 3000。将根目录作为静态文件提供。所有 API 路由在 `/api/` 下。

### 数据流

- **IndexedDB**（浏览器）是主要本地存储 — `database.js`
- **localStorage** 是后备/备份 — `storage.js`
- **服务器 SQLite**（`server/data.db`）用于云端同步 — `server/server.js`
- 前端 ↔ 服务器同步通过 `sync.js`，两侧字段名不同（服务器 snake_case，前端 camelCase）

### 页面

- `index.html` — 主交易日志页面
- `diary2.html` — 复盘总结（独立页面，加载 `diary2.js`、`diary2.css`）
- `tutorial.html` — 量化教程 3.0 在线阅读（左侧目录 + 正文，进度存 `DataStore('tutorial_progress')`）
- `book.html` — 李大霄投资战略（第三版）阅读器（`js/book.js`、`css/book.css`、`vendor/pdfjs/`），
  **默认进文字版**，工具栏可切到「PDF 原页」对照（`?view=text|pdf` 可强制，模式记在 `localStorage.book_view_mode`）
  - PDF 在 `public/book/lida-xiao-investment-strategy-3e.pdf`，**已 gitignore**（版权内容 + 53MB，不进公开仓库），
    部署到新机器时要单独 `scp` 到服务器 `public/book/` 下，否则阅读页会报 PDF 加载失败；
    目录 `public/book/toc.json` 随仓库提交（来自 PDF 书签，116 条）。
  - 文字版 `public/book/content.html` + `public/book/pages/*.jpg` 同样**已 gitignore**（OCR 自同一本版权书），
    由 `scripts/build-book-html.py` 从 `.ocrtmp/paddle/*.json`（PaddleOCR 逐页结果）与 `.ocrtmp/pages/*.png` 生成；
    这两处中间产物也在 gitignore 里，换机器要重新 OCR 或连 `.ocrtmp/` 一起拷。
  - 文字版每页一个 `<section class="bp" id="bp-N" data-page="N">`，**N 就是 PDF 页序（1..259）**，
    与 `toc.json` 的 `page` 同一口径；所以两种模式共用同一份进度 `DataStore('book_progress')`
    （`{id, page, maxPage, percent, updatedAt}`，按 `updatedAt` 较新者为准与云端合并）。
  - 整页保留为图片的只有：封面/扉页/版权（1-3）、书内目录（18-22）、篇章隔页（23/55/71/93/115）、
    图表页（128）、封底（258/259）；33 与 123 只裁出表格/图表区域，正文仍是文字。
    8 个扫描白页（24/54/56/72/92/94/114/116）渲染成「（本页为空白页）」占位，页码不跳号。
    section 会带 `bp-image` / `bp-blankpage` 附加 class（图片页铺满整页、空白页居中提示）。
  - **文字版按原 PDF 版式还原**（改样式前先看 `public/css/book.css` 的 `.book-text` 注释）：
    纸页比例 471:704（`--bp-w` 一页宽，字号/边距全部是它的百分比，窄屏等比缩放）；
    正文宋体 30+ 字/行、行距 1.763、段首缩进 2em、段间无留白；章标题黑体 1.8 倍左对齐；
    居中加粗小标题 1.22 倍；页眉绝对定位在页顶（**奇数页靠右写「第 X 部分」（“第 X 部分”加粗）、
    偶数页靠左写书名**，书名后「（第三版）」字号更小更浅）；页脚绝对定位在页底，原书页码按奇偶贴外侧，
    PDF 页序 `.bp-pdf` 悬停才显形（窄屏常显）。
  - 正文字号定为页宽的 **2.38%**，不是实测的 2.56%：OCR 补了中英文之间空格、又合并了段内换行，
    按原字号重排每页多 1–3 行、页面被撑高，就不再是「一页 = 一个纸页」；2.38% 时 259 页实测 **0 页溢出**，
    翻页节奏才与 PDF 模式一致。改这个值时用 Playwright 全量量一遍 `offsetHeight > 900*1.4934`。
  - 目录里带 `——` 的长标题拆成「主标题 + 副标题」（原书两行，`h2.has-sub` + `h3.bp-lead`，宋体 1.4 倍）；
    带双空格的是标题折行（`h2.has-cont` + `h3.bp-lead-cont`，与原标题同黑体 1.8 倍）；
    拆出副标题后要吃掉 OCR 对应的那一行，否则会重复成正文（`lead_pending` / `title_norm`）。
  - 编号列表项（`1.xxx`）不能判成小标题：居中判断必须同时看「左右余量是否对称」（`balanced`）。
  - 窄屏 ≤700px 放弃「一页 = 一纸页」，改流式排版（否则整页等比缩放后正文只有 9px）。
  - 本页未加载 `sync.js`，登录弹窗、`authFetch`、`handleLogout` 都在 `book.js` 里自实现。
  - 53MB 扫描件必须保留 `disableAutoFetch` / `disableStream` / `rangeChunkSize`，否则 pdf.js 会一口气下完整本；
    PDF 文档只在切到 PDF 模式时才 `getDocument`（`ensurePdf()`），默认文字版不加载 pdf.js 文档。
  - 吸顶高度是量出来的（`syncStickyTop()` 写 `--book-sticky-top`，`stickyOffset()` 供滚动定位用），
    窄屏 header/toolbar 换行后更高，写死像素会让标题被工具栏盖住、页码判成上一页。
- `debug_*.html` — 本地存储调试页面（非生产环境使用）

### 研报库（集成功能，独立进程）

- `research-hub/` 是一个独立的 Python（FastAPI）服务 + 原生 JS 前端，**不属于 Node 应用**，
  前端共享的 `public/js/header.js` 里有一个指向它的导航入口 `📑 研报库` → `/research/`。
- `server/research-proxy.js` 把 `/research/*` 反向代理到 `127.0.0.1:8765`，让两者同源同端口。
  - 只挂在 `/research` 前缀下，**不要**把代理挪到根路径或 `/api`，否则会盖掉既有路由；
  - 上游未启动时返回 503（页面给引导页、`/research/api/*` 给 JSON），不得抛异常影响主站。
- 研报库前端是「子路径感知」的：`web/app.js` 顶部用 `BASE` 推导挂载前缀，所有请求走 `BASE + path`。
  直接以根路径运行该服务时 `BASE` 为空串，行为不变 —— 改动那边代码时保持这个约定。
- **随交易台一起启动**：`server.js` 启动时 `research-proxy.mount()` 会把研报库作为子进程拉起
  （已在跑则复用、挂了 5 秒后自动重启、交易台退出时一并 kill）。不需要额外 npm 脚本，
  也不要再给 deploy.sh 加单独的启动步骤 —— 否则会起两个实例抢 8765 端口。
- `RESEARCH_AUTOSTART=0` 可关闭自动启动；`mount()` 传入 `autostart: require.main === module`，
  这样被测试 require 时不会误启子进程。
- `GET /api/research/status`、`POST /api/research/start` 是引导页的重试通道，**只接受本机请求**
  （`isLocalRequest()` 同时校验 socket IP 与 `X-Forwarded-For` / `X-Real-IP`，防反代穿透），
  外部 IP 一律 403。改这块务必保留这个闸门。子进程日志在 `server/research.log`（已 gitignore）。
- **静态资源缓存**：研报库的 Python 服务对**所有响应**加了
  `Cache-Control: no-store, no-cache, must-revalidate`（与交易台 `express.static` 的约定一致）。
  不加的话浏览器会按启发式缓存留下旧的 `style.css`，改完样式用户看到的还是旧版（表现为"页面像没样式"）。
  改研报库前端资源时，若担心用户手上还有旧缓存，可同步把 `web/index.html` 里的 `?v=N` 递增。
- ⚠ 代理必须挂在 `express.json()` **之前**：否则 POST/PATCH 的 JSON body 会先被解析消费，
  转发给上游变成空 body，上游一直等直到超时（研报库写操作全废）。代理内部还有一层兜底：
  检测到 `req.body` 已解析时重新序列化转发。
- 数据在 `research-hub/data/`，与 `server/data.db` 无关，互不影响。

## 启动方式

```bash
# 后端
cd server
npm install        # 首次运行
node server.js     # 启动在端口 3000
# 或在 Windows 上：双击 server/start.bat

# 仅前端（无需同步/API）
# 直接在浏览器中打开 index.html（IndexedDB + localStorage 无需服务器即可工作）
```

## 注意事项

- **不存在 lint、typecheck 或 test 命令。** 不要虚构它们。
- **`data.db` 已被 gitignore。** 服务器首次运行时自动创建。不要提交数据库文件。
- **字段名不匹配：** 前端使用 `date`、`dir`、`entry`、`stop`、`pnl`、`pnlR` 等。服务器使用 `open_date`、`direction`、`entry_price`、`stop_loss`、`pnl_amount`、`pnl_r`。映射关系见 `sync.js`（`tradeToServerFormat` / `tradeFromServerFormat`）。
- **脚本版本号：** `index.html` 中的 `<script>` 标签使用 `?v=N` 防缓存。修改任何 JS 文件时需递增版本号。
- **全局作用域污染：** 所有 JS 文件共享全局作用域。变量/函数名没有命名空间。避免冲突 — 添加新的全局变量前先检查已有名称。
- **仅中文 UI。** 所有用户可见的字符串均为中文硬编码。没有国际化系统。
- **无模块系统。** 文件通过全局函数和变量通信（`trades`、`deposits`、`withdrawals` 等）。

## 代码规范

- 前端代码大部分使用 `var`（而非 `const`/`let`）— 旧代码风格。`sync.js` 中新增的异步代码使用 `let`/`const`。
- 暴露给 HTML `onclick` 的函数必须是全局的（不能在闭包/模块内）。
- 弹窗通过 `style.display = 'flex'` / `'none'` 切换 — 无框架。
- 日期格式：`YYYY-MM-DD` 字符串。
- 货币：人民币（￥），通过 `utils.js` 中的 `CNY()` 工具函数格式化。
