package nationalteam

import (
	"math"
	"testing"
	"time"
)

func TestHoldersSeedCoversWholePoolWithAnnualDisclosures(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	if snapshot.SchemaVersion != 1 {
		t.Fatalf("schema_version = %d", snapshot.SchemaVersion)
	}
	catalog := SubscriptionCatalog()
	if len(snapshot.Items) != len(catalog) {
		t.Fatalf("items = %d, want %d (whole pool)", len(snapshot.Items), len(catalog))
	}
	if snapshot.PoolSize != len(catalog) {
		t.Fatalf("pool_size = %d, want %d", snapshot.PoolSize, len(catalog))
	}
	// 池里每只都必须有年报数据，缺一只都不算全池。
	byCode := make(map[string]HolderReport, len(snapshot.Items))
	for _, item := range snapshot.Items {
		byCode[item.Code] = item
	}
	for _, expected := range catalog {
		item, ok := byCode[expected.Code]
		if !ok {
			t.Fatalf("missing annual report for %s %s", expected.Code, expected.Name)
		}
		if item.Name != expected.Name {
			t.Errorf("%s name = %q, want %q", expected.Code, item.Name, expected.Name)
		}
		if len(item.Top10) == 0 {
			t.Errorf("%s has empty top10", expected.Code)
		}
		if item.ReportDate != snapshot.ReportPeriod {
			t.Errorf("%s report_date = %q, want %q", expected.Code, item.ReportDate, snapshot.ReportPeriod)
		}
		if item.NAV <= 0 || item.TotalShares <= 0 {
			t.Errorf("%s nav=%v total_shares=%v", expected.Code, item.NAV, item.TotalShares)
		}
		// 前十大持有人份额合计不能超过总份额（否则解析出了错行）。
		total := 0.0
		for _, row := range item.Top10 {
			if row.Shares <= 0 {
				t.Errorf("%s serial %d shares = %v", expected.Code, row.Serial, row.Shares)
			}
			if row.Percent < 0 || row.Percent > 100 {
				t.Errorf("%s serial %d percent = %v", expected.Code, row.Serial, row.Percent)
			}
			total += row.Shares
		}
		if total > item.TotalShares*1.001 {
			t.Errorf("%s top10 sum %.0f exceeds total shares %.0f", expected.Code, total, item.TotalShares)
		}
	}
}

func TestHoldersSeedSerialNumbersAreContinuous(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	for _, item := range snapshot.Items {
		for index, row := range item.Top10 {
			if row.Serial != index+1 {
				t.Errorf("%s serial at %d = %d, want %d", item.Code, index, row.Serial, index+1)
			}
		}
	}
}

func TestHoldersSeedClassifiesHuijinEntitiesOnly(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	var directRows, planRows, otherRows int
	for _, item := range snapshot.Items {
		for _, row := range item.Top10 {
			switch row.Kind {
			case HolderKindHuijinDirect:
				directRows++
				if row.Amount == nil || math.Abs(*row.Amount-row.Shares*item.NAV) > 1 {
					t.Errorf("%s %s amount = %v, want shares×nav", item.Code, row.Name, row.Amount)
				}
			case HolderKindHuijinPlan:
				planRows++
			case "":
				otherRows++
			default:
				t.Errorf("%s unknown kind %q for %q", item.Code, row.Kind, row.Name)
			}
		}
	}
	if directRows == 0 || planRows == 0 || otherRows == 0 {
		t.Fatalf("kinds not all represented: direct=%d plan=%d other=%d", directRows, planRows, otherRows)
	}
	// 非汇金系不能因为「国资 / 保险 / 信托」被误算成汇金。
	for _, item := range snapshot.Items {
		for _, row := range item.Top10 {
			if row.Kind != "" {
				continue
			}
			for _, excluded := range []string{"诚通", "诚旸", "证券金融", "中国人寿", "平安"} {
				if containsAny(row.Name, excluded) && containsAny(row.Name, "汇金") {
					t.Errorf("%s %q looks like 汇金 but not classified", item.Code, row.Name)
				}
			}
		}
	}
}

func TestHolderKindRecognisesPlanNames(t *testing.T) {
	cases := map[string]string{
		"中央汇金投资有限责任公司":     HolderKindHuijinDirect,
		"中央汇金资产管理有限责任公司":   HolderKindHuijinDirect,
		"中央汇金 资产管理 有限责任公司": HolderKindHuijinDirect,
		"易方达基金－中央汇金资产管理有限责任公司－易方达基金－汇金资管单一资产管理计划": HolderKindHuijinPlan,
		"华夏基金－中央汇金资产管理有限责任公司－华夏基金－汇金资管单一资产管理计划":   HolderKindHuijinPlan,
		"深圳华泰证券－诚通金控":               "",
		"中国人寿保险股份有限公司":              "",
		"北京诚旸投资有限公司－诚旸灵活配置私募证券投资基金": "",
		"中央汇金": "",
	}
	for name, want := range cases {
		if got := holderKind(name); got != want {
			t.Errorf("holderKind(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestHoldersSeedHuijinAmountsMatchAnnualReportSharesAndNav(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	// 已核对过的锚点：华泰柏瑞沪深300ETF 年报披露两家汇金公司合计 735.13 亿份，
	// 期末份额净值 4.7536，金额约 3494.5 亿元。
	var anchor *HolderReport
	for index := range snapshot.Items {
		if snapshot.Items[index].Code == "510300" {
			anchor = &snapshot.Items[index]
		}
	}
	if anchor == nil {
		t.Fatal("510300 missing")
	}
	if !anchor.HuijinPresent {
		t.Fatal("510300 should have 汇金 in top10")
	}
	if got := anchor.HuijinTotal / 1e8; math.Abs(got-735.13) > 0.01 {
		t.Fatalf("510300 汇金份额 = %.2f 亿份, want 735.13", got)
	}
	if anchor.HuijinAmount == nil {
		t.Fatal("510300 huijin amount nil")
	}
	if got := *anchor.HuijinAmount / 1e8; math.Abs(got-3494.52) > 1 {
		t.Fatalf("510300 汇金金额 = %.2f 亿元, want ~3494.52", got)
	}
	if anchor.HuijinPercent == nil {
		t.Fatal("510300 huijin percent nil")
	}
	// 占比必须与「十大里汇金份额 ÷ 期末总份额」一致。
	a, b := *anchor.HuijinPercent, anchor.HuijinTotal/anchor.TotalShares*100
	if math.Abs(a-b) > 0.001 {
		t.Fatalf("510300 汇金占比 = %.2f, want %.2f", a, b)
	}
}

func TestHoldersSeedAggregatesWholePool(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	var shares, amount float64
	present := 0
	for _, item := range snapshot.Items {
		if !item.HuijinPresent {
			continue
		}
		present++
		shares += item.HuijinTotal
		if item.HuijinAmount != nil {
			amount += *item.HuijinAmount
		}
	}
	if present != len(snapshot.Items) {
		t.Fatalf("汇金 present in %d / %d ETFs", present, len(snapshot.Items))
	}
	// 全池合计已与年报逐只核对：3747.89 亿份、约 1.53 万亿元。
	if got := shares / 1e8; math.Abs(got-3747.89) > 0.5 {
		t.Fatalf("pool 汇金份额 = %.2f 亿份, want ~3747.89", got)
	}
	if got := amount / 1e8; math.Abs(got-15294.48) > 20 {
		t.Fatalf("pool 汇金金额 = %.2f 亿元, want ~15294.48", got)
	}
}

func TestHoldersSeedPlanIsSeparateFromDirectHoldings(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	for _, item := range snapshot.Items {
		if item.HuijinPlan <= 0 {
			continue
		}
		// 计划份额与两家公司份额必须分开统计，合计等于两者之和。
		if math.Abs(item.HuijinTotal-(item.HuijinShares+item.HuijinPlan)) > 1 {
			t.Errorf("%s total %.0f != direct %.0f + plan %.0f", item.Code, item.HuijinTotal, item.HuijinShares, item.HuijinPlan)
		}
	}
}

func TestHoldersSeedMarksFeederFundRowOutsideTop10(t *testing.T) {
	snapshot, err := HoldersSeed()
	if err != nil {
		t.Fatalf("HoldersSeed: %v", err)
	}
	feederCount := 0
	for _, item := range snapshot.Items {
		var top10, feeder int
		for _, row := range item.Top10 {
			if row.Feeder {
				feeder++
				// 联接基金以序号 11 的单列出现，不进前十名计数，也不带汇金归类。
				if row.Serial == 1 {
					t.Errorf("%s feeder row has serial 1", item.Code)
				}
				if row.Kind != "" {
					t.Errorf("%s feeder row %q got huijin kind %q", item.Code, row.Name, row.Kind)
				}
				if !containsAny(row.Name, "联接基金") {
					t.Errorf("%s feeder row name = %q", item.Code, row.Name)
				}
				continue
			}
			top10++
		}
		if feeder != 1 {
			t.Errorf("%s feeder rows = %d, want 1", item.Code, feeder)
		}
		if top10 != 10 {
			// 前十名（不含联接基金）正好 10 行，加联接基金共 11 行。
			t.Errorf("%s top10 rows = %d, want 10", item.Code, top10)
		}
		feederCount += feeder
	}
	if feederCount != len(snapshot.Items) {
		t.Fatalf("feeder rows total = %d, want one per ETF (%d)", feederCount, len(snapshot.Items))
	}
}

// 快照过期时点：停在 Y 年度报告 → 最迟 Y+2 年 3 月 31 日（年度结束 90 日内披露下一期年报）。
func TestHoldersDashboardSetsExpiryFromReportPeriod(t *testing.T) {
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, China)
	dashboard, meta, err := HoldersDashboard(now)
	if err != nil {
		t.Fatalf("HoldersDashboard: %v", err)
	}
	if dashboard.ReportPeriod != "2025-12-31" {
		t.Fatalf("report period = %q", dashboard.ReportPeriod)
	}
	if meta.NextRefreshAt == nil {
		t.Fatal("next_refresh_at must be set so the UI can warn about an expired snapshot")
	}
	want := "2027-03-31T23:59:59+08:00"
	if got := meta.NextRefreshAt.In(China).Format("2006-01-02T15:04:05-07:00"); got != want {
		t.Fatalf("next_refresh_at = %s, want %s", got, want)
	}
	if meta.TradeDate != dashboard.ReportPeriod {
		t.Fatalf("trade_date = %q, want report period %q", meta.TradeDate, dashboard.ReportPeriod)
	}
	// 报告期本身还没到过期时点：现在的快照就是有效的。
	if now.After(*meta.NextRefreshAt) {
		t.Fatalf("snapshot should not be expired at %s", now)
	}
}

func TestHolderNextRefreshAtFallsBackToNilForInvalidPeriod(t *testing.T) {
	if got := holderNextRefreshAt(""); got != nil {
		t.Fatalf("holderNextRefreshAt(\"\") = %v, want nil", got)
	}
	if got := holderNextRefreshAt("not-a-date"); got != nil {
		t.Fatalf("holderNextRefreshAt(bad) = %v, want nil", got)
	}
	// 2024 年度报告 → 2026-03-31
	if got := holderNextRefreshAt("2024-12-31"); got == nil || got.Format("2006-01-02") != "2026-03-31" {
		t.Fatalf("holderNextRefreshAt(2024) = %v", got)
	}
}
