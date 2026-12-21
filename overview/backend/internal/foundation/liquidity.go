package foundation

// PolicyRateChange 是政策利率的一次变动（百分点）。
type PolicyRateChange struct {
	Date     string   `json:"date"`
	Label    string   `json:"label"`
	Previous *float64 `json:"previous,omitempty"`
	Current  *float64 `json:"current,omitempty"`
	Change   *float64 `json:"change,omitempty"`
}

// BuffettPoint 是巴菲特指数（股市总市值 / 名义 GDP）的一个季度观测。
type BuffettPoint struct {
	Month string   `json:"month"`
	Cap   *float64 `json:"cap,omitempty"`
	GDP   *float64 `json:"gdp,omitempty"`
	Ratio *float64 `json:"ratio,omitempty"`
}

// BuffettIndicator 是巴菲特指数快照。
// 书里给的参考线：总市值/GDP 超过 120% 要小心、超过 130% 要非常小心、超过 150% 要极其谨慎。
type BuffettIndicator struct {
	// Cap 是沪深两市总市值（亿元），GDPTTM 是最近四个季度名义 GDP 合计（亿元）。
	Cap           *float64       `json:"cap,omitempty"`
	GDPTTM        *float64       `json:"gdp_ttm,omitempty"`
	Ratio         *float64       `json:"ratio,omitempty"`
	CapMonth      string         `json:"cap_month,omitempty"`
	GDPQuarter    string         `json:"gdp_quarter,omitempty"`
	Percentile    *float64       `json:"percentile,omitempty"`
	CautionAt     *float64       `json:"caution_at,omitempty"`
	VeryCautionAt *float64       `json:"very_caution_at,omitempty"`
	ExtremeAt     *float64       `json:"extreme_at,omitempty"`
	Series        []BuffettPoint `json:"series,omitempty"`
}

// MarketLiquidityBoard 是「资金面」面板的一次完整快照（L2）。
type MarketLiquidityBoard struct {
	// MoneySupply / Loans / LPR 全部按时间升序排列（最早在前）。
	MoneySupply []MoneySupplyPoint `json:"money_supply,omitempty"`
	Loans       []RMBLoanPoint     `json:"loans,omitempty"`
	LPR         []LPRPoint         `json:"lpr,omitempty"`
	Buffett     *BuffettIndicator  `json:"buffett,omitempty"`
	Meta        SourceMeta         `json:"meta"`
}

// PolicyEvent 是「政策风向标」时间线上的一个事件（降准、LPR 调整）。
type PolicyEvent struct {
	Date          string `json:"date"`
	EffectiveDate string `json:"effective_date,omitempty"`
	// Kind: rrr（存款准备金率）或 lpr（贷款市场报价利率）。
	Kind string `json:"kind"`
	// Direction: easing（宽松）/ tightening（收紧）/ neutral。
	Direction string   `json:"direction"`
	Title     string   `json:"title"`
	Detail    string   `json:"detail,omitempty"`
	Change    *float64 `json:"change,omitempty"`
}

// PolicyCounts 是窗口期内的政策变动计数，用于判断政策方向而非评级。
type PolicyCounts struct {
	// WindowStart 是统计窗口起始日（最新观测日往前推 12 个月）。
	WindowStart   string `json:"window_start,omitempty"`
	ReserveCuts   int    `json:"reserve_cuts"`
	ReserveRaises int    `json:"reserve_raises"`
	LPRCuts       int    `json:"lpr_cuts"`
	LPRRaises     int    `json:"lpr_raises"`
}

// PolicySignalBoard 是「政策风向标」面板的一次完整快照（L3）。
type PolicySignalBoard struct {
	Events []PolicyEvent `json:"events,omitempty"`
	GDP    []GDPQuarter  `json:"gdp,omitempty"`
	CPI    []CPIReading  `json:"cpi,omitempty"`
	PPI    []PPIReading  `json:"ppi,omitempty"`
	PMI    []PMIReading  `json:"pmi,omitempty"`
	LPR    []LPRPoint    `json:"lpr,omitempty"`
	Counts PolicyCounts  `json:"counts"`
	Meta   SourceMeta    `json:"meta"`
}
