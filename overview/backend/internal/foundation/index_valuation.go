package foundation

// TreasuryYieldPoint 是中债国债到期收益率的一个交易日观测。
// 数值为百分比（1.5054 表示 1.5054%），缺失的期限为 nil，绝不用 0 顶替。
type TreasuryYieldPoint struct {
	Date    string   `json:"date"`
	TenYear *float64 `json:"ten_year,omitempty"`
}

// IndexValuationItem 是单个指数的估值快照 + 股债差。
//
// PE/PB/股息率/分位来自蛋卷基金估值快照（trailing 口径，周频更新）；
// 10 年期国债收益率来自数据中心的中债报表。任一路上游缺字段时对应字段为 nil。
type IndexValuationItem struct {
	Code   string `json:"code"`
	Name   string `json:"name"`
	Region string `json:"region,omitempty"`
	// Style 是索引自身的风格标签（宽基 / 红利 / 行业 / 港股），仅用于展示分组。
	Style     string `json:"style,omitempty"`
	TradeDate string `json:"trade_date,omitempty"`
	// EvaType 是上游给的估值档位（low / mid / high），只描述上游自己的口径。
	EvaType       string   `json:"eva_type,omitempty"`
	PE            *float64 `json:"pe,omitempty"`
	PB            *float64 `json:"pb,omitempty"`
	PEPercentile  *float64 `json:"pe_percentile,omitempty"`
	PBPercentile  *float64 `json:"pb_percentile,omitempty"`
	DividendYield *float64 `json:"dividend_yield,omitempty"`
	ROE           *float64 `json:"roe,omitempty"`
	// BondYield 是该指数最新交易日对齐到的 10 年期国债收益率（百分比）。
	BondYield *float64 `json:"bond_yield,omitempty"`
	// Spread = 股息率 − 10 年期国债收益率（百分点）。优质资产的股息率相对无风险利率的补偿。
	Spread *float64 `json:"spread,omitempty"`
	// SpreadPercentile 是 spread 在自身历史中的分位（0-100，越高代表股票相对债券越便宜）。
	// 因为上游不提供股息率历史，历史分支由「当前股息率 × 当前 PE ÷ 历史 PE」反推，
	// 属于恒定派息率的近似，所以 SpreadApproximate 恒为 true 并随数据一起下发。
	SpreadPercentile  *float64 `json:"spread_percentile,omitempty"`
	SpreadApproximate bool     `json:"spread_approximate,omitempty"`
	// BookPELow / BookPEHigh 是书里给出的历史大底 PE 区间（参考线），书里没给的为 nil。
	BookPELow  *float64 `json:"book_pe_low,omitempty"`
	BookPEHigh *float64 `json:"book_pe_high,omitempty"`
	// Series 是该指数的历史序列（周频），用于画走势与分位带。
	Series []IndexValuationPoint `json:"series,omitempty"`
}

// IndexValuationPoint 是历史序列上的一个点。
// DividendYield 与 Spread 同样是近似值（见 IndexValuationItem.SpreadPercentile 的说明）。
type IndexValuationPoint struct {
	Date          string   `json:"date"`
	PE            *float64 `json:"pe,omitempty"`
	DividendYield *float64 `json:"dividend_yield,omitempty"`
	BondYield     *float64 `json:"bond_yield,omitempty"`
	Spread        *float64 `json:"spread,omitempty"`
}

// IndexValuationBoard 是「估值 / 股债差」工作台的一次完整快照。
type IndexValuationBoard struct {
	// BondYield 是最新一期 10 年期国债收益率；BondYieldDate 是它对应的日期。
	BondYield     *float64 `json:"bond_yield,omitempty"`
	BondYieldDate string   `json:"bond_yield_date,omitempty"`
	// ReportDate 是指数估值快照的日期（上游给的是 MM-DD，统一补成 YYYY-MM-DD）。
	ReportDate string               `json:"report_date,omitempty"`
	Items      []IndexValuationItem `json:"items"`
	Meta       SourceMeta           `json:"meta"`
}
