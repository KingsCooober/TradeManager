package danjuan

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSnapshotsParsesIndexValuationItems(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/djapi/index_eva/dj" {
			http.NotFound(w, r)
			return
		}
		// 蛋卷网页端接口只在带浏览器 UA 时返回数据。
		if !strings.Contains(r.Header.Get("User-Agent"), "Mozilla") {
			t.Errorf("user agent = %q, want browser-like", r.Header.Get("User-Agent"))
		}
		if r.Header.Get("Referer") == "" {
			t.Error("referer must be set")
		}
		_, _ = w.Write([]byte(`{"result_code":0,"data":{"items":[
			{"index_code":"SH000016","name":"上证50","pe":11.8772,"pb":1.2868,"pe_percentile":0.8864,"pb_percentile":0.7176,"roe":0.1083,"yeild":0.0334,"eva_type":"high","date":"12-18","ts":1797523200000,"bond_yeild":0.05},
			{"index_code":"SZ399986","name":"中证银行","pe":7.6462,"pb":0.7283,"pe_percentile":0.9672,"pb_percentile":0.568,"roe":0.0931,"yeild":0.0417,"eva_type":"high","date":"12-18","ts":1797523200000,"bond_yeild":0.05}
		]}}`))
	}))
	defer upstream.Close()

	client := NewClient(WithBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	items, requestURL, err := client.Snapshots(context.Background())
	if err != nil {
		t.Fatalf("Snapshots: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("items len = %d, want 2", len(items))
	}
	if items[0].Code != "SH000016" || items[0].PE != 11.8772 || items[0].Yield != 0.0334 {
		t.Fatalf("first item = %+v", items[0])
	}
	// 上游把 yield 拼成 yeild，这里必须落到 Yield 上，不能默默变成 0。
	if items[1].Yield != 0.0417 {
		t.Fatalf("dividend yield = %v, want 0.0417", items[1].Yield)
	}
	if !strings.HasSuffix(requestURL, "/djapi/index_eva/dj") {
		t.Fatalf("request url = %q", requestURL)
	}
}

func TestSnapshotsRejectsUpstreamFailureEnvelope(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"result_code":300001,"message":"请重新登录","data":null}`))
	}))
	defer upstream.Close()

	client := NewClient(WithBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	if _, _, err := client.Snapshots(context.Background()); err == nil {
		t.Fatal("expected error for non-zero result_code")
	}
}

func TestHistoryParsesPEAndPBSeries(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("day") != "all" {
			t.Errorf("day query = %q, want all", r.URL.Query().Get("day"))
		}
		switch r.URL.Path {
		case "/djapi/index_eva/pe_history/SH000016":
			_, _ = w.Write([]byte(`{"result_code":0,"data":{"index_eva_pe_growths":[
				{"pe":10.208,"ts":1484755200000},{"pe":0,"ts":1485360000000},{"pe":11.8772,"ts":1797523200000}
			]}}`))
		case "/djapi/index_eva/pb_history/SH000016":
			_, _ = w.Write([]byte(`{"result_code":0,"data":{"index_eva_pb_growths":[
				{"pb":1.1728,"ts":1484755200000},{"pb":1.2868,"ts":1797523200000}
			]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	client := NewClient(WithBaseURL(upstream.URL), WithHTTPClient(upstream.Client()))
	points, _, err := client.History(context.Background(), "sh000016", "pe")
	if err != nil {
		t.Fatalf("History pe: %v", err)
	}
	// pe=0 的点（无有效盈利口径）必须被过滤，而不是当成 0 倍 PE 参与分位。
	if len(points) != 2 {
		t.Fatalf("pe points len = %d, want 2", len(points))
	}
	if points[0].Value != 10.208 || points[1].Value != 11.8772 {
		t.Fatalf("pe values = %+v", points)
	}
	pb, _, err := client.History(context.Background(), "SH000016", "pb")
	if err != nil {
		t.Fatalf("History pb: %v", err)
	}
	if len(pb) != 2 || pb[0].Value != 1.1728 {
		t.Fatalf("pb points = %+v", pb)
	}
	if date := points[0].Time().UTC().Add(8 * 3600 * 1e9).Format("2006-01-02"); date != "2017-01-19" {
		t.Fatalf("first point date = %q, want 2017-01-19", date)
	}
}

func TestHistoryRejectsUnknownMetric(t *testing.T) {
	client := NewClient()
	if _, _, err := client.History(context.Background(), "SH000016", "roe"); err == nil {
		t.Fatal("expected error for unsupported metric")
	}
}
