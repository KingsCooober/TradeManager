# Data Sources

This document tracks the stock-related data sources that form the `easy-stock` data foundation.

## Implemented In MVP

| Source | Domain | Current API | Data |
| --- | --- | --- | --- |
| Sina Finance | `hq.sinajs.cn` | `/api/v1/quotes/realtime` | A-share realtime quote. |
| EastMoney | `push2his.eastmoney.com` | `/api/v1/quotes/kline` | A-share K-line data. |
| EastMoney | `push2.eastmoney.com` | `/api/v1/sector-map` | Board list, board quote, board fund flow, board constituents. |
| EastMoney Datacenter | `datacenter-web.eastmoney.com` | `/api/v1/market/margin-balance` | Shanghai, Shenzhen, and Beijing financing balance, securities-lending balance, total margin balance, and financing net purchases. |
| CLS | `www.cls.cn` | `/api/v1/market/news` | Market telegraph news. |
| 短线侠 / 开盘啦 | `duanxianxia.com`, `ds.duanxianxia.com` | `/api/v1/themes/overview`, `/api/v1/themes/screen`, `/api/v1/short-term/limit-up-ladder` | 开盘啦题材排名、龙一至龙五、涨停/连板池与逐股炒作题材。 |
| 蛋卷基金 | `danjuanfunds.com` | `/api/v1/market/index-valuation` | 指数 PE / PB / 股息率 / PE·PB 历史分位快照（网页端公开接口，无需登录，周频）；指数 PE 周频历史用于画分位带。 |
| EastMoney Datacenter | `datacenter-web.eastmoney.com` | `/api/v1/market/index-valuation` | 中债国债到期收益率：10 年期（列 `EMM00166466`，`RPTA_WEB_TREASURYYIELD` 报表）。按自然日给行、节假日为 null，取序列时跳过而不补值。 |

## Index Valuation & Equity-Bond Spread

- 股债差 = 指数股息率 − 10 年期国债收益率，单位百分点；当前值是当期股息率与当期国债直接相减，不是近似。
- 蛋卷把股息率 / ROE 给成小数（`0.0334` = 3.34%），后端换算成百分点，与国债收益率同口径再交给前端。
- 蛋卷的股息率历史 / 股债差历史接口需要登录（`result_code 300001`），因此历史分支按恒定派息率近似：`yield_t = yield_now × PE_now / PE_t`。每个数据点都带 `spread_approximate` 标记，UI 上必须如实写明是近似趋势参考。
- 国债序列按估值日取「最近一个不晚于该日的交易日」，不做插值、不前值填充到未来日期。
- 蛋卷 PE 为 0 表示亏损/未计算，这类指数直接剔除并把原因写进 `meta.fallback_reason`，不会当成 0 倍 PE 参与分位。
- 覆盖指数：上证50、沪深300、中证500、中证红利、中证银行、恒生指数（`indexvaluation.trackedIndexes`）。央企指数蛋卷无数据。

## Macro Liquidity (L2) & Policy Signal (L3)

全部来自 `datacenter-web.eastmoney.com` 的宏观报表（`data.eastmoney.com/cjsj` 页面背后的表），
列名到中文标题的映射逐项对照过其网页端脚本，不是按字段名猜的：

| 报表 | 字段 → 含义 |
| --- | --- |
| `RPT_ECONOMY_CURRENCY_SUPPLY` | `BASIC_CURRENCY` = M2、`CURRENCY` = M1、`FREE_CASH` = M0（余额亿元，`*_SAME` 为同比 %） |
| `RPT_ECONOMY_RMB_LOAN` | `RMB_LOAN` = 当月新增、`RMB_LOAN_ACCUMULATE` = 年内累计（亿元，`RMB_LOAN_SAME` 为同比 %） |
| `RPT_ECONOMY_DEPOSIT_RESERVE` | `INTEREST_RATE_BB/BA` = 大型机构调整前/后、`INTEREST_RATE_SB/SA` = 中小型，`CHANGE_RATE_B/S` = 变动（百分点）；`REMARK` 为央行公告原文 |
| `RPTA_WEB_RATE` | `LPR1Y` / `LPR5Y` = 一年期 / 五年期以上 LPR，`RATE_1/2` = 同口径基准利率；**只有 `TRADE_DATE` 可排序**，且需 `filter` 限定起点（否则 527 页） |
| `RPT_ECONOMY_GDP` | `DOMESTICL_PRODUCT_BASE` = 现价累计总量、`SUM_SAME` = 同比（季度累计） |
| `RPT_ECONOMY_CPI` | `NATIONAL_SAME` = 同比、`NATIONAL_SEQUENTIAL` = 环比 |
| `RPT_ECONOMY_PPI` | `BASE_SAME` = 同比 |
| `RPT_ECONOMY_PMI` | `MAKE_INDEX` = 制造业、`NMAKE_INDEX` = 非制造业（50 为荣枯线） |
| `RPT_ECONOMY_STOCK_STATISTICS` | `TOTAL_MARKE_SH` / `TOTAL_MARKE_SZ` = 沪深月度总市值（亿元）；未披露月份为 null，跳过不用 0 顶 |

口径与降级规则：

- 上游把缺失值写成 `0`（如某些月份 M2 余额/同比为 0），一律按**缺失**处理，不当 0 值参与计算。
- 巴菲特指数 = 沪深总市值 ÷ TTM 名义 GDP（均亿元，×100 得百分比）。TTM = 最近四个季度现价 GDP 合计；
  Q4 累计量本身就是全年，不再叠加上年 Q4。
- 历史点只在「季度末月与该月总市值都存在」时出点；任一侧缺失就跳过，不拿上一季、不插值。
  头部读数用最新月份总市值 ÷ 不晚于该月的最新 TTM GDP，两者日期分别写在 `cap_month` / `gdp_quarter`。
- 政策事件只在**真实变动**时生成：存款准备金率取报表里的历次调整，LPR 仅相邻两次报价不同才记一条
  （一年期与五年期分别记）。方向由变动符号决定（下调 = easing、上调 = tightening），不是评级或预测。
- 政策松紧计数窗口是「最新观测日往前推 12 个月」；比锚点更晚的生效日（尚未到生效日的降准）不计入。
- 各序列分别降级：任一报表失败只让对应块为空并写入 `meta.fallback_reason`，其余照常返回。

## Trend Theme Radar Priority

- 开盘啦当天快照优先，题材榜和领涨股作为同一来源快照使用。
- 第三方刷新批次全局至少间隔 5 分钟，限制时间与最近成功快照持久化到 `theme-radar.db`，重启不会重置。
- 趋势题材雷达将行业趋势强度与开盘啦题材按相同权重融合；两边先各自标准化，再分别生成当日与 5 日融合强度。
- 行业独有题材与开盘啦独有题材按强度约束交替展示；同一题材命中两套来源时合并为一条，并保留开盘啦龙头与行业多周期指标。
- 本地趋势榜不再参与正常候选和补位。开盘啦沿用历史快照时按交易日衰减，超过两个交易日后只展示行业趋势强度。
- 开盘啦龙一至龙五保留来源排序，同时通过本地维护的“开盘啦题材 → 东财题材”对照表补充完整候选股池。
- 当前对照表覆盖开盘啦近 20 个交易日出现的 60 个题材；只维护题材级板块、行业和概念关键词，不维护个股一一映射，个股始终从映射后的东财题材实时成分中获取。
- 没有任何可用开盘啦快照时，完整回退到现有趋势题材识别。
- 开盘啦只负责题材归属和龙一至龙五，实时行情、K 线及领导力指标继续由现有行情源计算。
- 默认缓存路径由 `A_STOCK_THEME_RADAR_DB` 覆盖；测试环境可用 `A_STOCK_DUANXIANXIA_BASE_URL` 指向模拟服务。

## Short-Term Limit-Up Radar Priority

- 当日涨停池、连续板数、首封/末封时间、开板次数、板型和逐股炒作题材优先使用开盘啦股票池。
- 开盘啦板块轮动与涨停池共用同一个持久化 5 分钟刷新闸门；页面重复刷新、切换工作台和服务重启均不会突破限制。
- 东方财富补充开盘啦缺少的价格、换手率、行业等字段，并提供历史交易日、昨日梯队与开盘啦缺失股票。
- 开盘啦尚未更新到当日时，当日梯队使用东方财富兜底，开盘啦最近成功快照仍用于对应历史交易日；接口元数据会标记兜底原因。
- 个股题材直接使用开盘啦逐股标签，不维护个股映射；仅当某只股票没有开盘啦题材时，才使用东方财富动态概念目录。

## Sector Map Data

The industry chain map is deliberately split into two layers:

| Layer | Owner | Data |
| --- | --- | --- |
| Theme rule layer | Local code in `backend/internal/sector/theme.go` | Theme IDs, tabs, group names, node names, and board matching rules. |
| Market hydration layer | EastMoney board APIs | Real-time board涨跌幅, 主力净流入, and top constituent stocks when `push2` is reachable. |
| Stock fallback layer | Sina realtime quotes | Representative node stocks when EastMoney board constituents are temporarily unavailable. |

EastMoney does not provide the exact screenshot-style fine-grained tree in one stable public endpoint. The stable approach is to keep the fine-grained taxonomy locally, then match each node to a real EastMoney board by board code or board name keyword.

Current EastMoney board endpoints:

| Purpose | Endpoint | Important Params | Fields |
| --- | --- | --- | --- |
| Board list | `https://push2.eastmoney.com/api/qt/clist/get` | `fs=m:90+t:2+f:!50` | `f12` code, `f14` name, `f3` pct change, `f20` total cap, `f21` float cap, `f62` main net inflow. |
| Board constituents | `https://push2.eastmoney.com/api/qt/clist/get` | `fs=b:<BK code>` | `f12` stock code, `f14` name, `f2` price, `f3` pct change, `f4` change, `f5` volume, `f6` amount, `f20`, `f21`, `f62`. |

For example, the local node `photoresist / 光刻胶` matches the EastMoney board name `光刻胶`, then hydrates `BK0891` constituents through `fs=b:BK0891`.

If EastMoney `push2` closes the constituent connection, the node falls back to `StockSymbols` in `theme.go` and uses Sina realtime quotes. The stock list is then a curated representative sample, but the price, change, and quote metadata are still live market data.

## Planned Sources

| Source | Domain | Planned Data |
| --- | --- | --- |
| Tencent Finance | `qt.gtimg.cn`, `web.ifzq.gtimg.cn`, `proxy.finance.qq.com` | HK/US quote, index, minute data, global indexes. |
| Tushare | `api.tushare.pro` | Stock basics, index basics, A/HK/US daily bars. Requires token. |
| EastMoney Datacenter | `datacenter.eastmoney.com`, `datacenter-web.eastmoney.com` | Additional F10, finance, shareholder, macro, and stock-selection datasets. |
| EastMoney Report | `reportapi.eastmoney.com`, `np-anotice-stock.eastmoney.com` | Research reports and announcements. |
| Iwencai | `openapi.iwencai.com` | Screening, report/news/investor/announcement search. Requires API key. |
| Xueqiu | `xueqiu.com`, `stock.xueqiu.com` | Hot stocks, hot events, finance pages. May require browser cookies. |
| TradingView | `news-mediator.tradingview.com`, `news-headlines.tradingview.com` | Global Chinese news flow and details. |
| Wallstreetcn | `api-one-wscn.awtmt.com`, `api-ddc-wscn.awtmt.com` | Live news, global markets, K-line, calendar. |
| Juyangongshe | `app.jiuyangongshe.com` | Investment calendar. |
| CNInfo IRM | `irm.cninfo.com.cn` | Investor interaction answers. |

## 国家队 ETF 年报持有人（汇金持仓）

- 来源：22 只宽基 ETF 的**年度报告 §9.2「期末上市基金前十名持有人」**，经
  `scripts/build-etf-holders-snapshot.py` 抓取并解析，生成 `internal/nationalteam/holders_seed.json`
  后 `go:embed` 进二进制。运行时**不联网**，每年 3–4 月年报季重跑脚本更新。
- 上游链路：`api.fund.eastmoney.com/f10/JJGG?type=3` 找最新年度报告 → `pdf.dfcfw.com/pdf/H2_{art}_1.pdf`
  下 PDF（用 `pypdf` 抽取文本；PDF 尾部若在 `%%EOF` 之后还残留字节需先截断）→ 解析 §9.2 表格，
  并从 §3.1 / §7 取期末份额净值（`nav`）与期末份额总额。
- 头部字段：序号、持有人名称、持有份额（份）、占上市总份额比例（%）。另按年报附注把
  **本基金联接基金**（单独排在第 11 行）标 `feeder`，它**不属于前十名**，不计入汇金或前十合计。
- 汇金系归类（go 侧 `holderKind`，只在名称命中时成立）：
  `中央汇金投资有限责任公司` / `中央汇金资产管理有限责任公司` → `huijin`；
  名称含「汇金」且含「单一资产管理计划 / 资管单一 / 汇金资管」→ `huijin_plan`。
  证金、诚通、诚旸等有国资背景但不同属汇金，不算进来。
- 金额换算：`shares × nav`，是**报告期末时点市值**，不是买入成本；`huijin_percent` =
  汇金系份额 ÷ 期末总份额。
- **口径限制**：年报只披露前十名持有人，掉出前十就看不到；所以对 `huijin_present=false`
  的 ETF 只能写「未进前十 / 未出现在前十大」，**不能写成 0**；全池合计也只代表「至少这么多」。
  中期报告没有这张表（§8 只有机构/个人汇总），所以最新可对比时点是上一年 12-31。

## Source Reliability Rules

- A provider must expose normal unit tests with mocked upstream responses.
- A provider that reaches the public internet must expose opt-in live tests.
- Live test failures should identify whether the cause is HTTP status, parse failure, auth missing, no data, or timeout.
- API consumers should read `meta.source` rather than assuming one fixed upstream.
- Sector map nodes must have at least one board matching rule before they are exposed in a theme.
