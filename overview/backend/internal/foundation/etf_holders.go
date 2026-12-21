package foundation

// ETFHolderRow 是年报 §9.2「期末上市基金前十名持有人」表里的一行。
type ETFHolderRow struct {
	Serial  int     `json:"serial"`
	Name    string  `json:"name"`
	Shares  float64 `json:"shares"`  // 份
	Percent float64 `json:"percent"` // 占上市总份额比例（%）
	// Feeder 表示这是本基金联接基金（年报附注：前十名持有人为除联接基金之外的），
	// 它排在序号 11，不属于前十名。
	Feeder bool `json:"feeder,omitempty"`
	// Kind 是汇金系归类：huijin（两家汇金公司）/ huijin_plan（汇金单一资管计划）；非汇金为空。
	Kind string `json:"kind,omitempty"`
	// Amount 是 shares × NAV（元），仅汇金行有值。
	Amount *float64 `json:"amount,omitempty"`
}

// ETFHolderItem 是单只 ETF 的年报持有人数据 + 汇金系聚合。
type ETFHolderItem struct {
	Code             string         `json:"code"`
	Name             string         `json:"name"`
	Index            string         `json:"index"`
	Exchange         string         `json:"exchange"`
	ReportDate       string         `json:"report_date"`
	ReportTitle      string         `json:"report_title,omitempty"`
	AnnouncementDate string         `json:"announcement_date,omitempty"`
	ArtCode          string         `json:"art_code,omitempty"`
	NAV              float64        `json:"nav"`
	TotalShares      float64        `json:"total_shares"`
	Top10            []ETFHolderRow `json:"top10"`
	// HuijinShares / HuijinPlanShares 是两类汇金系份额（份）；
	// HuijinTotalShares 是两者合计。注意是「前十大里出现的」份额，不是汇金全部持仓的上限。
	HuijinShares      float64  `json:"huijin_shares"`
	HuijinPlanShares  float64  `json:"huijin_plan_shares"`
	HuijinTotalShares float64  `json:"huijin_total_shares"`
	HuijinAmount      *float64 `json:"huijin_amount,omitempty"`
	HuijinPercent     *float64 `json:"huijin_percent,omitempty"`
	// HuijinPresent 表示前十大里是否出现了汇金系；false 时不能当成汇金持仓为 0。
	HuijinPresent bool `json:"huijin_present"`
}

// ETFHolderDashboard 是「国家队 ETF 观察 · 年报持有人」面板的完整快照。
type ETFHolderDashboard struct {
	ReportPeriod  string `json:"report_period"`
	GeneratedAt   string `json:"generated_at,omitempty"`
	SourceName    string `json:"source_name,omitempty"`
	Note          string `json:"note,omitempty"`
	PoolSize      int    `json:"pool_size"`
	HuijinPresent int    `json:"huijin_present_count"`
	// HuijinTotalShares / HuijinTotalAmount 是全池 22 只前十大里汇金系份额与金额合计。
	HuijinTotalShares float64         `json:"huijin_total_shares"`
	HuijinTotalAmount float64         `json:"huijin_total_amount"`
	Items             []ETFHolderItem `json:"items"`
	Meta              SourceMeta      `json:"meta"`
}
