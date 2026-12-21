package eastmoney

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTreasuryYieldSeriesSkipsHolidayNulls(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("reportName") != "RPTA_WEB_TREASURYYIELD" {
			t.Errorf("reportName = %q", r.URL.Query().Get("reportName"))
		}
		if !strings.Contains(r.URL.Query().Get("columns"), "EMM00166466") {
			t.Errorf("columns = %q, want 10-year column", r.URL.Query().Get("columns"))
		}
		if !strings.Contains(r.URL.Query().Get("filter"), "2016-12-01") {
			t.Errorf("filter = %q, want since-date bound", r.URL.Query().Get("filter"))
		}
		// 一页不足 500 条即视为最后一页，所以这里只放一页。
		_, _ = w.Write([]byte(`{"success":true,"message":"ok","result":{"pages":1,"data":[
				{"SOLAR_DATE":"2026-12-18 00:00:00","EMM00166466":1.5054},
				{"SOLAR_DATE":"2026-12-17 00:00:00","EMM00166466":null},
				{"SOLAR_DATE":"2026-12-16 00:00:00","EMM00166466":1.5018},
				{"SOLAR_DATE":"2026-12-15 00:00:00","EMM00166466":0}
			]}}`))
	}))
	defer upstream.Close()

	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, meta, err := client.TreasuryYieldSeries(context.Background())
	if err != nil {
		t.Fatalf("TreasuryYieldSeries: %v", err)
	}
	// null 与 0 都不能进序列：0 是缺报，不是 0% 的国债收益率。
	if len(points) != 2 {
		t.Fatalf("points = %+v, want 2 observations", points)
	}
	if points[0].Date != "2026-12-16" || points[1].Date != "2026-12-18" {
		t.Fatalf("points not ascending: %+v", points)
	}
	if points[1].TenYear == nil || *points[1].TenYear != 1.5054 {
		t.Fatalf("latest yield = %+v", points[1].TenYear)
	}
	if meta.TradeDate != "2026-12-18" || meta.Source != "eastmoney:treasury-yield" {
		t.Fatalf("meta = %+v", meta)
	}
}

func TestTreasuryYieldSeriesStopsAtSinceDateBoundary(t *testing.T) {
	pages := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pages++
		switch r.URL.Query().Get("pageNumber") {
		case "1":
			// 满页（500 条）才会触发翻页；第 500 条刻意落到 since-date 边界内。
			_, _ = w.Write([]byte(`{"success":true,"result":{"pages":5,"data":[` + strings.Repeat(`{"SOLAR_DATE":"2026-12-18 00:00:00","EMM00166466":1.5},`, 499) + `{"SOLAR_DATE":"2026-12-18 00:00:00","EMM00166466":1.5}]}}`))
		case "2":
			// 这一页触到了 sinceDate 之前的行：翻页应就此停止。
			_, _ = w.Write([]byte(`{"success":true,"result":{"pages":5,"data":[{"SOLAR_DATE":"2016-11-30 00:00:00","EMM00166466":3.1}]}}`))
		default:
			t.Errorf("page %q should not be requested after hitting since-date", r.URL.Query().Get("pageNumber"))
			_, _ = w.Write([]byte(`{"success":true,"result":{"pages":5,"data":[]}}`))
		}
	}))
	defer upstream.Close()

	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, _, err := client.TreasuryYieldSeries(context.Background())
	if err != nil {
		t.Fatalf("TreasuryYieldSeries: %v", err)
	}
	if len(points) != 1 {
		t.Fatalf("points len = %d, want 1 (pre-since rows must be dropped)", len(points))
	}
	if pages != 2 {
		t.Fatalf("pages fetched = %d, want 2", pages)
	}
}

func TestTreasuryYieldSeriesReportsEmptyUpstream(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"result":{"pages":1,"data":[]}}`))
	}))
	defer upstream.Close()

	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	if _, _, err := client.TreasuryYieldSeries(context.Background()); err == nil {
		t.Fatal("expected error for empty treasury series")
	}
}

func TestTreasuryYieldSeriesSurfacesUpstreamMessage(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"success":false,"message":"报表不存在","result":null}`))
	}))
	defer upstream.Close()

	client := NewClient(WithDatacenterBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	_, _, err := client.TreasuryYieldSeries(context.Background())
	if err == nil || !strings.Contains(err.Error(), "报表不存在") {
		t.Fatalf("err = %v, want upstream message", err)
	}
}
