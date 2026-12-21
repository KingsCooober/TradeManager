package nationalteam

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"easy-stock/backend/internal/foundation"
)

// 年报持有人快照：由 scripts/build-etf-holders-snapshot.py 从 22 只宽基 ETF
// 最新年度报告的 §9.2「期末上市基金前十名持有人」抓取并生成，go:embed 进二进制。
// 年报每年 3–4 月披露一次，运行时不再联网抓 PDF，所以数据是「报告期末」口径而不是实时口径。
const (
	// HolderKindHuijinDirect 是汇金两家公司：中央汇金投资有限责任公司、中央汇金资产管理有限责任公司。
	HolderKindHuijinDirect = "huijin"
	// HolderKindHuijinPlan 是基金公司管理的汇金单一资产管理计划（名称里含「汇金」+「资管单一/单一资产管理计划」）。
	HolderKindHuijinPlan = "huijin_plan"
)

// HolderRow 是年报 §9.2 表里的一个持有人。
type HolderRow struct {
	Serial  int     `json:"serial"`
	Name    string  `json:"name"`
	Shares  float64 `json:"shares"`  // 份
	Percent float64 `json:"percent"` // 占上市总份额比例（%）
	// Feeder 表示这是本基金的联接基金（年报附注：前十名持有人为除联接基金之外的）。
	// 它排在序号 11 的单独一行，不属于前十名，不应计入汇金系或前十名合计。
	Feeder bool `json:"feeder,omitempty"`
	// Kind 由 go 侧按名称归类：huijin / huijin_plan；空表示非汇金系。
	Kind string `json:"-"`
	// Amount 由 go 侧用 shares × NAV 换算（元）。
	Amount *float64 `json:"-"`
}

// HolderReport 是单只 ETF 的年报持有人数据。
type HolderReport struct {
	Code             string  `json:"code"`
	Name             string  `json:"name"`
	Index            string  `json:"index"`
	Exchange         string  `json:"exchange"`
	ReportDate       string  `json:"report_date"`
	ReportTitle      string  `json:"report_title"`
	AnnouncementDate string  `json:"announcement_date"`
	ArtCode          string  `json:"art_code"`
	NAV              float64 `json:"nav"`
	TotalShares      float64 `json:"total_shares"`

	Top10 []HolderRow `json:"top10"`

	// 以下是聚合值（go 侧计算，便于前端直接用）。
	HuijinShares  float64  `json:"huijin_shares"`
	HuijinPlan    float64  `json:"huijin_plan_shares"`
	HuijinTotal   float64  `json:"huijin_total_shares"`
	HuijinAmount  *float64 `json:"huijin_amount"`
	HuijinPercent *float64 `json:"huijin_percent"`
	// HuijinPresent 表示该 ETF 的前十大持有人里出现了汇金系（否则是「未进前十」，不能当成 0）。
	HuijinPresent bool `json:"huijin_present"`
}

// HolderSnapshot 是内嵌快照文件的根。
type HolderSnapshot struct {
	SchemaVersion int            `json:"schema_version"`
	GeneratedAt   string         `json:"generated_at"`
	Source        string         `json:"source"`
	SourceName    string         `json:"source_name"`
	ReportPeriod  string         `json:"report_period"`
	PoolSize      int            `json:"pool_size"`
	Note          string         `json:"note"`
	Items         []HolderReport `json:"items"`
}

// HoldersProvider 是 ETFHolderProvider 的默认实现：直接读内嵌快照，不联网。
type HoldersProvider struct{}

// Holders 返回年报持有人面板数据（每次读内嵌快照并重算聚合，数据量小）。
func (HoldersProvider) Holders(ctx context.Context) (foundation.ETFHolderDashboard, foundation.SourceMeta, error) {
	return HoldersDashboard(time.Now())
}

// HoldersSeed 解析内嵌快照并补齐归类与金额。
func HoldersSeed() (HolderSnapshot, error) {
	var snapshot HolderSnapshot
	if err := json.Unmarshal(embeddedHolderSeed, &snapshot); err != nil {
		return HolderSnapshot{}, fmt.Errorf("decode embedded holder seed: %w", err)
	}
	for index := range snapshot.Items {
		enrichHolderReport(&snapshot.Items[index])
	}
	return snapshot, nil
}

// HoldersDashboard 把内嵌快照转成下发给前端的完整面板数据。
// 全池合计只累加「前十大里出现了汇金系」的份额；huijin_present=false 的 ETF 不会贡献 0，
// 因为它可能只是掉出了前十（因此面板里明确写「至少这么多」）。
func HoldersDashboard(now time.Time) (foundation.ETFHolderDashboard, foundation.SourceMeta, error) {
	snapshot, err := HoldersSeed()
	if err != nil {
		return foundation.ETFHolderDashboard{}, foundation.SourceMeta{}, err
	}
	dashboard := foundation.ETFHolderDashboard{
		ReportPeriod: snapshot.ReportPeriod,
		GeneratedAt:  snapshot.GeneratedAt,
		SourceName:   snapshot.SourceName,
		Note:         snapshot.Note,
		PoolSize:     snapshot.PoolSize,
		Items:        make([]foundation.ETFHolderItem, 0, len(snapshot.Items)),
	}
	for _, item := range snapshot.Items {
		rows := make([]foundation.ETFHolderRow, 0, len(item.Top10))
		for _, row := range item.Top10 {
			rows = append(rows, foundation.ETFHolderRow{
				Serial: row.Serial, Name: row.Name, Shares: row.Shares, Percent: row.Percent,
				Feeder: row.Feeder, Kind: row.Kind, Amount: row.Amount,
			})
		}
		dashboard.Items = append(dashboard.Items, foundation.ETFHolderItem{
			Code: item.Code, Name: item.Name, Index: item.Index, Exchange: item.Exchange,
			ReportDate: item.ReportDate, ReportTitle: item.ReportTitle,
			AnnouncementDate: item.AnnouncementDate, ArtCode: item.ArtCode,
			NAV: item.NAV, TotalShares: item.TotalShares, Top10: rows,
			HuijinShares: item.HuijinShares, HuijinPlanShares: item.HuijinPlan,
			HuijinTotalShares: item.HuijinTotal,
			HuijinAmount:      item.HuijinAmount, HuijinPercent: item.HuijinPercent,
			HuijinPresent: item.HuijinPresent,
		})
		if item.HuijinPresent {
			dashboard.HuijinPresent++
			dashboard.HuijinTotalShares += item.HuijinTotal
			if item.HuijinAmount != nil {
				dashboard.HuijinTotalAmount += *item.HuijinAmount
			}
		}
	}
	meta := foundation.SourceMeta{
		Source: "fund-annual-report:top10-holder",
		AvailableFields: []string{
			"nav", "total_shares", "top10", "huijin_shares", "huijin_plan_shares",
			"huijin_amount", "huijin_percent",
		},
		FetchedAt:     now,
		TradeDate:     snapshot.ReportPeriod,
		NextRefreshAt: holderNextRefreshAt(snapshot.ReportPeriod),
	}
	return dashboard, meta, nil
}

// holderNextRefreshAt 是快照过期时点：报告期为 Y 年时，下一期（Y+1 年度）年报
// 须在年度结束 90 日内披露，即 Y+2 年 3 月 31 日（Asia/Shanghai 当天结束）。
// 过了这个时点快照还没更新，前端会据此提示「快照已过期」。
func holderNextRefreshAt(reportPeriod string) *time.Time {
	parsed, err := time.ParseInLocation("2006-01-02", reportPeriod, China)
	if err != nil {
		return nil
	}
	deadline := time.Date(parsed.Year()+2, time.March, 31, 23, 59, 59, 0, China)
	return &deadline
}

func enrichHolderReport(report *HolderReport) {
	report.HuijinShares = 0
	report.HuijinPlan = 0
	report.HuijinTotal = 0
	report.HuijinAmount = nil
	report.HuijinPercent = nil
	report.HuijinPresent = false
	for index := range report.Top10 {
		row := &report.Top10[index]
		row.Feeder = isFeederFund(row.Name)
		row.Kind = holderKind(row.Name)
		if row.Kind == "" {
			continue
		}
		report.HuijinPresent = true
		row.Amount = floatPointer(row.Shares * report.NAV)
		switch row.Kind {
		case HolderKindHuijinDirect:
			report.HuijinShares += row.Shares
		case HolderKindHuijinPlan:
			report.HuijinPlan += row.Shares
		}
		report.HuijinTotal += row.Shares
	}
	if report.HuijinPresent {
		total := report.HuijinTotal * report.NAV
		report.HuijinAmount = &total
		if report.TotalShares > 0 {
			percent := report.HuijinTotal / report.TotalShares * 100
			report.HuijinPercent = &percent
		}
	}
}

// isFeederFund 判断该持有人是不是本基金的联接基金。
// 年报附注写明「前十名持有人为除本基金联接基金之外的前十名持有人」，
// 联接基金单独排在序号 11，不应计入前十名合计。
func isFeederFund(name string) bool {
	return containsAny(squashSpaces(name), "联接基金")
}

// holderKind 按持有人名称归类汇金系。
// 只认年报原文里出现过的三类：两家汇金公司，以及基金公司管理的汇金单一资管计划。
// 证金、诚通、诚旸等有国资背景但不同属汇金，不算进来。
func holderKind(name string) string {
	normalized := squashSpaces(name)
	switch normalized {
	case "中央汇金投资有限责任公司", "中央汇金资产管理有限责任公司":
		return HolderKindHuijinDirect
	}
	if containsAny(normalized, "汇金") && containsAny(normalized, "单一资产管理计划", "资管单一", "汇金资管") {
		return HolderKindHuijinPlan
	}
	return ""
}

func squashSpaces(text string) string {
	result := make([]rune, 0, len(text))
	for _, char := range text {
		if char == ' ' || char == '\t' || char == '\n' || char == '\u00a0' || char == '\u3000' {
			continue
		}
		result = append(result, char)
	}
	return string(result)
}

func containsAny(text string, needles ...string) bool {
	for _, needle := range needles {
		if len(needle) > 0 && indexOf(text, needle) >= 0 {
			return true
		}
	}
	return false
}

func indexOf(text, needle string) int {
	if len(needle) > len(text) {
		return -1
	}
	for i := 0; i+len(needle) <= len(text); i++ {
		if text[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}

func floatPointer(value float64) *float64 { return &value }
