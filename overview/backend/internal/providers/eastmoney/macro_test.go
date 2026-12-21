package eastmoney

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// macroServer 按 reportName 分派假的 datacenter 响应，供多张报表共用。
func macroServer(t *testing.T, byReport map[string]string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		report := r.URL.Query().Get("reportName")
		body, ok := byReport[report]
		if !ok {
			t.Errorf("unexpected reportName %q", report)
			http.NotFound(w, r)
			return
		}
		// 分页参数必须被显式带上，否则下游永远只拿第一页。
		if r.URL.Query().Get("pageNumber") == "" || r.URL.Query().Get("pageSize") == "" {
			t.Error("pagination parameters missing")
		}
		_, _ = w.Write([]byte(body))
	}))
}

func TestMoneySupplySeriesMapsM2M1M0FromConfirmedColumns(t *testing.T) {
	upstream := macroServer(t, map[string]string{
		"RPT_ECONOMY_CURRENCY_SUPPLY": `{"success":true,"message":"ok","result":{"pages":1,"data":[
			{"REPORT_DATE":"2026-11-01 00:00:00","TIME":"2026年11月份","BASIC_CURRENCY":3610439.85,"BASIC_CURRENCY_SAME":7.1,"CURRENCY":1176742.12,"CURRENCY_SAME":4.2,"FREE_CASH":151276.12,"FREE_CASH_SAME":10.1,"BASIC_CURRENCY_SEQUENTIAL":0.55},
			{"REPORT_DATE":"2026-10-01 00:00:00","TIME":"2026年10月份","BASIC_CURRENCY":3590550.61,"BASIC_CURRENCY_SAME":7.1,"CURRENCY":1168959.97,"CURRENCY_SAME":4.4,"FREE_CASH":149971.13,"FREE_CASH_SAME":10.7,"BASIC_CURRENCY_SEQUENTIAL":-0.16}
		]}}`,
	})
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, meta, err := client.MoneySupplySeries(context.Background())
	if err != nil {
		t.Fatalf("MoneySupplySeries: %v", err)
	}
	if len(points) != 2 {
		t.Fatalf("points = %d, want 2", len(points))
	}
	// 升序：早的月份在前。
	if points[0].Month != "2026-10" || points[1].Month != "2026-11" {
		t.Fatalf("not ascending: %+v", points)
	}
	latest := points[1]
	// 字段对照必须是 M2=BASIC_CURRENCY、M1=CURRENCY、M0=FREE_CASH。
	if latest.M2 == nil || *latest.M2 != 3610439.85 || latest.M2YoY == nil || *latest.M2YoY != 7.1 {
		t.Fatalf("M2 mapping wrong: %+v", latest)
	}
	if latest.M1 == nil || *latest.M1 != 1176742.12 || latest.M1YoY == nil || *latest.M1YoY != 4.2 {
		t.Fatalf("M1 mapping wrong: %+v", latest)
	}
	if latest.M0 == nil || *latest.M0 != 151276.12 || latest.M0YoY == nil || *latest.M0YoY != 10.1 {
		t.Fatalf("M0 mapping wrong: %+v", latest)
	}
	if meta.TradeDate != "2026-11" || meta.Source != "eastmoney:money-supply" {
		t.Fatalf("meta = %+v", meta)
	}
}

func TestMoneySupplySeriesDropsZeroAsMissing(t *testing.T) {
	upstream := macroServer(t, map[string]string{
		"RPT_ECONOMY_CURRENCY_SUPPLY": `{"success":true,"result":{"pages":1,"data":[
			{"REPORT_DATE":"2026-11-01 00:00:00","BASIC_CURRENCY":0,"BASIC_CURRENCY_SAME":0,"CURRENCY":null,"CURRENCY_SAME":4.2,"FREE_CASH":151276.12,"FREE_CASH_SAME":10.1}
		]}}`,
	})
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, _, err := client.MoneySupplySeries(context.Background())
	if err != nil {
		t.Fatalf("MoneySupplySeries: %v", err)
	}
	point := points[0]
	// 上游把缺失写成 0：必须当缺失，不能当成「M2 = 0 元」。
	if point.M2 != nil || point.M2YoY != nil || point.M1 != nil {
		t.Fatalf("zero/null must be dropped: %+v", point)
	}
	if point.M1YoY == nil || *point.M1YoY != 4.2 {
		t.Fatalf("valid M1YoY lost: %+v", point)
	}
}

func TestReserveRequirementEventsParseBothInstitutionSizes(t *testing.T) {
	upstream := macroServer(t, map[string]string{
		"RPT_ECONOMY_DEPOSIT_RESERVE": `{"success":true,"result":{"pages":1,"data":[
			{"REPORT_DATE":"2025-05-07 00:00:00","TRADE_DATE":"2025年05月15日","TRADE_DATE_NEW":"2025-05-15 00:00:00","INTEREST_RATE_BB":9.5,"INTEREST_RATE_BA":9,"CHANGE_RATE_B":-0.5,"INTEREST_RATE_SB":6.5,"INTEREST_RATE_SA":6,"CHANGE_RATE_S":-0.5,"REMARK":"下调金融机构存款准备金率0.5个百分点"},
			{"REPORT_DATE":"2024-01-24 00:00:00","TRADE_DATE_NEW":"2024-02-05 00:00:00","INTEREST_RATE_BB":10.5,"INTEREST_RATE_BA":10,"CHANGE_RATE_B":-0.5,"INTEREST_RATE_SB":7.5,"INTEREST_RATE_SA":7,"CHANGE_RATE_S":-0.5,"REMARK":""}
		]}}`,
	})
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	events, meta, err := client.ReserveRequirementEvents(context.Background())
	if err != nil {
		t.Fatalf("ReserveRequirementEvents: %v", err)
	}
	if len(events) != 2 {
		t.Fatalf("events = %d, want 2", len(events))
	}
	if events[0].AnnounceDate != "2024-01-24" || events[1].AnnounceDate != "2025-05-07" {
		t.Fatalf("not ascending by effective date: %+v", events)
	}
	latest := events[1]
	if latest.EffectiveDate != "2025-05-15" {
		t.Fatalf("effective date = %q, want 2025-05-15", latest.EffectiveDate)
	}
	if latest.LargeBefore == nil || *latest.LargeBefore != 9.5 || latest.LargeAfter == nil || *latest.LargeAfter != 9 || latest.LargeChange == nil || *latest.LargeChange != -0.5 {
		t.Fatalf("large bank rates wrong: %+v", latest)
	}
	if latest.SmallBefore == nil || *latest.SmallBefore != 6.5 || latest.SmallChange == nil || *latest.SmallChange != -0.5 {
		t.Fatalf("small bank rates wrong: %+v", latest)
	}
	if latest.Note == "" {
		t.Fatal("note must be preserved")
	}
	if meta.Source != "eastmoney:reserve-requirement" || meta.TradeDate != "2025-05-15" {
		t.Fatalf("meta = %+v", meta)
	}
}

func TestLPRSeriesUsesTradeDateAndSkipsRowsWithoutQuotes(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("filter") == "" {
			t.Error("LPR series must be bounded by a date filter to avoid 527 pages")
		}
		if r.URL.Query().Get("sortColumns") != "TRADE_DATE" {
			t.Errorf("sortColumns = %q, want TRADE_DATE", r.URL.Query().Get("sortColumns"))
		}
		_, _ = w.Write([]byte(`{"success":true,"result":{"pages":1,"data":[
			{"TRADE_DATE":"2026-12-21 00:00:00","LPR1Y":3,"LPR5Y":3.5,"RATE_1":4.35,"RATE_2":4.9},
			{"TRADE_DATE":"2025-05-20 00:00:00","LPR1Y":3,"LPR5Y":3.5,"RATE_1":4.35,"RATE_2":4.9},
			{"TRADE_DATE":"2019-07-20 00:00:00","LPR1Y":null,"LPR5Y":null,"RATE_1":4.35,"RATE_2":4.9}
		]}}`))
	}))
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, meta, err := client.LPRSeries(context.Background())
	if err != nil {
		t.Fatalf("LPRSeries: %v", err)
	}
	// 没有报价的行（2019-07-20）必须被跳过。
	if len(points) != 2 {
		t.Fatalf("points = %+v, want 2", points)
	}
	if points[0].Date != "2025-05-20" || points[1].Date != "2026-12-21" {
		t.Fatalf("not ascending: %+v", points)
	}
	if points[1].OneYear == nil || *points[1].OneYear != 3 || points[1].FiveYear == nil || *points[1].FiveYear != 3.5 {
		t.Fatalf("LPR values wrong: %+v", points[1])
	}
	if meta.TradeDate != "2026-12-21" || meta.Source != "eastmoney:lpr" {
		t.Fatalf("meta = %+v", meta)
	}
}

func TestStockMarketCapSeriesSkipsMonthsWithoutCap(t *testing.T) {
	upstream := macroServer(t, map[string]string{
		"RPT_ECONOMY_STOCK_STATISTICS": `{"success":true,"result":{"pages":1,"data":[
			{"REPORT_DATE":"2026-12-01 00:00:00","TOTAL_MARKE_SH":null,"TOTAL_MARKE_SZ":null,"HIGH_INDEX_SH":3685.6},
			{"REPORT_DATE":"2026-11-01 00:00:00","TOTAL_MARKE_SH":644901.06,"TOTAL_MARKE_SZ":371225.1762},
			{"REPORT_DATE":"2026-10-01 00:00:00","TOTAL_MARKE_SH":629609.47,"TOTAL_MARKE_SZ":363558.5597}
		]}}`,
	})
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, _, err := client.StockMarketCapSeries(context.Background())
	if err != nil {
		t.Fatalf("StockMarketCapSeries: %v", err)
	}
	// 当月未披露（只有指数高低点、总市值为 null）的月份必须被跳过。
	if len(points) != 2 {
		t.Fatalf("points = %+v, want 2", points)
	}
	latest := points[1]
	if latest.Month != "2026-11" {
		t.Fatalf("latest month = %q", latest.Month)
	}
	if latest.Total == nil || *latest.Total != 644901.06+371225.1762 {
		t.Fatalf("total cap = %v, want SH+SZ", latest.Total)
	}
}

func TestMacroSeriesReportsUpstreamMessageOnFailure(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"success":false,"message":"报表配置不存在,RPT_ECONOMY_GDP","result":null}`))
	}))
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	_, _, err := client.GDPQuarters(context.Background())
	if err == nil || !strings.Contains(err.Error(), "报表配置不存在") {
		t.Fatalf("err = %v, want upstream message", err)
	}
}

func TestMacroSeriesPagesBeyondFirstPage(t *testing.T) {
	pages := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pages++
		if r.URL.Query().Get("pageNumber") == "1" {
			// 满页 500 条才触发翻页。
			rows := make([]string, 0, 500)
			for i := 0; i < 500; i++ {
				rows = append(rows, `{"REPORT_DATE":"2026-11-01 00:00:00","TIME":"2026年11月份","NATIONAL_SAME":0.6,"NATIONAL_SEQUENTIAL":-0.2}`)
			}
			_, _ = w.Write([]byte(`{"success":true,"result":{"pages":2,"data":[` + strings.Join(rows, ",") + `]}}`))
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"result":{"pages":2,"data":[{"REPORT_DATE":"2026-10-01 00:00:00","TIME":"2026年10月份","NATIONAL_SAME":0.7,"NATIONAL_SEQUENTIAL":0}]}}`))
	}))
	defer upstream.Close()
	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, _, err := client.CPISeries(context.Background())
	if err != nil {
		t.Fatalf("CPISeries: %v", err)
	}
	if pages != 2 {
		t.Fatalf("pages fetched = %d, want 2", pages)
	}
	// 同月 500 行只保留一个月度点（按月份去重）。
	if len(points) != 2 {
		t.Fatalf("points = %d, want 2 months", len(points))
	}
	if points[0].Month != "2026-10" || points[1].Month != "2026-11" {
		t.Fatalf("not ascending: %+v", points)
	}
}
