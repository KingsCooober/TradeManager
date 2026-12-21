package foundation

// MoneySupplyPoint 是货币供应量的一个月度观测。
// 余额单位为亿元，同比为百分比（7.1 表示 7.1%）。
// 东方财富的 RPT_ECONOMY_CURRENCY_SUPPLY 报表里：M2=BASIC_CURRENCY、
// M1=CURRENCY、M0=FREE_CASH（已对照其网页端列标题确认）。
type MoneySupplyPoint struct {
	Month string   `json:"month"`
	M2    *float64 `json:"m2,omitempty"`
	M2YoY *float64 `json:"m2_yoy,omitempty"`
	M1    *float64 `json:"m1,omitempty"`
	M1YoY *float64 `json:"m1_yoy,omitempty"`
	M0    *float64 `json:"m0,omitempty"`
	M0YoY *float64 `json:"m0_yoy,omitempty"`
}

// RMBLoanPoint 是金融机构人民币贷款月度增量（亿元）。
type RMBLoanPoint struct {
	Month      string   `json:"month"`
	Amount     *float64 `json:"amount,omitempty"`
	YoY        *float64 `json:"yoy,omitempty"`
	Sequential *float64 `json:"sequential,omitempty"`
	Accumulate *float64 `json:"accumulate,omitempty"`
}

// ReserveRequirementEvent 是一次存款准备金率调整。
// Large* 是大型存款类金融机构、Small* 是中小型；变动单位为百分点。
type ReserveRequirementEvent struct {
	AnnounceDate  string   `json:"announce_date"`
	EffectiveDate string   `json:"effective_date,omitempty"`
	LargeBefore   *float64 `json:"large_before,omitempty"`
	LargeAfter    *float64 `json:"large_after,omitempty"`
	LargeChange   *float64 `json:"large_change,omitempty"`
	SmallBefore   *float64 `json:"small_before,omitempty"`
	SmallAfter    *float64 `json:"small_after,omitempty"`
	SmallChange   *float64 `json:"small_change,omitempty"`
	Note          string   `json:"note,omitempty"`
}

// LPRPoint 是贷款市场报价利率的一次报价（单位：%）。
// Benchmark* 是同日的一年期/五年期以上贷款基准利率。
type LPRPoint struct {
	Date              string   `json:"date"`
	OneYear           *float64 `json:"one_year,omitempty"`
	FiveYear          *float64 `json:"five_year,omitempty"`
	BenchmarkOneYear  *float64 `json:"benchmark_one_year,omitempty"`
	BenchmarkFiveYear *float64 `json:"benchmark_five_year,omitempty"`
}

// GDPQuarter 是季度 GDP 的累计现价总量（亿元）与同比（%）。
type GDPQuarter struct {
	Date   string   `json:"date"`
	Label  string   `json:"label"`
	Amount *float64 `json:"amount,omitempty"`
	YoY    *float64 `json:"yoy,omitempty"`
}

// CPIReading 是居民消费价格指数的一个月度观测（同比/环比为 %）。
type CPIReading struct {
	Month string   `json:"month"`
	YoY   *float64 `json:"yoy,omitempty"`
	MoM   *float64 `json:"mom,omitempty"`
}

// PPIReading 是工业生产者出厂价格指数的一个月度观测（同比为 %）。
type PPIReading struct {
	Month string   `json:"month"`
	YoY   *float64 `json:"yoy,omitempty"`
}

// PMIReading 是采购经理指数的一个月度观测（指数值本身，50 为荣枯线）。
type PMIReading struct {
	Month            string   `json:"month"`
	Manufacturing    *float64 `json:"manufacturing,omitempty"`
	NonManufacturing *float64 `json:"non_manufacturing,omitempty"`
}

// StockMarketCapPoint 是沪深两市月度总市值（亿元）。
type StockMarketCapPoint struct {
	Month    string   `json:"month"`
	Total    *float64 `json:"total,omitempty"`
	Shanghai *float64 `json:"shanghai,omitempty"`
	Shenzhen *float64 `json:"shenzhen,omitempty"`
}
