package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"easy-stock/backend/internal/foundation"
)

type fakeETFHolders struct {
	board foundation.ETFHolderDashboard
	meta  foundation.SourceMeta
	err   error
	calls int
}

func (f *fakeETFHolders) Holders(context.Context) (foundation.ETFHolderDashboard, foundation.SourceMeta, error) {
	f.calls++
	if f.err != nil {
		return foundation.ETFHolderDashboard{}, foundation.SourceMeta{}, f.err
	}
	return f.board, f.meta, nil
}

func sampleHolderDashboard() (foundation.ETFHolderDashboard, foundation.SourceMeta) {
	amount := 3494.52 * 1e8
	percent := 82.76
	meta := foundation.SourceMeta{
		Source:    "fund-annual-report:top10-holder",
		SourceURL: "",
		AvailableFields: []string{
			"nav", "total_shares", "top10", "huijin_shares", "huijin_plan_shares",
			"huijin_amount", "huijin_percent",
		},
		FetchedAt: time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC),
		TradeDate: "2025-12-31",
	}
	board := foundation.ETFHolderDashboard{
		ReportPeriod:      "2025-12-31",
		SourceName:        "基金年度报告「期末上市基金前十名持有人」",
		PoolSize:          22,
		HuijinPresent:     1,
		HuijinTotalShares: 735.13 * 1e8,
		HuijinTotalAmount: amount,
		Items: []foundation.ETFHolderItem{{
			Code: "510300", Name: "华泰柏瑞沪深300ETF", Index: "沪深300", Exchange: "SSE",
			ReportDate: "2025-12-31", NAV: 4.7536, TotalShares: 88829587690,
			Top10: []foundation.ETFHolderRow{{
				Serial: 1, Name: "中央汇金资产管理有限责任公司", Shares: 37858474974, Percent: 42.62, Kind: "huijin",
			}},
			HuijinShares: 735.13 * 1e8, HuijinTotalShares: 735.13 * 1e8,
			HuijinAmount: &amount, HuijinPercent: &percent, HuijinPresent: true,
		}},
	}
	return board, meta
}

func TestETFHoldersReturnsAnnualReportDashboard(t *testing.T) {
	board, meta := sampleHolderDashboard()
	provider := &fakeETFHolders{board: board, meta: meta}
	server := NewServer(Config{ETFHolders: provider})

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/national-team-etfs/holders", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.ETFHolderDashboard `json:"data"`
		Meta foundation.SourceMeta         `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Data.ReportPeriod != "2025-12-31" || payload.Data.PoolSize != 22 {
		t.Fatalf("data = %+v", payload.Data)
	}
	if len(payload.Data.Items) != 1 || payload.Data.Items[0].HuijinTotalShares == 0 {
		t.Fatalf("items = %+v", payload.Data.Items)
	}
	if payload.Meta.TradeDate != "2025-12-31" {
		t.Fatalf("meta = %+v", payload.Meta)
	}
}

func TestETFHoldersCachesBetweenRequests(t *testing.T) {
	board, meta := sampleHolderDashboard()
	provider := &fakeETFHolders{board: board, meta: meta}
	server := NewServer(Config{ETFHolders: provider})
	for attempt := 0; attempt < 3; attempt++ {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/national-team-etfs/holders", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d status = %d", attempt, rec.Code)
		}
	}
	if provider.calls != 1 {
		t.Fatalf("provider calls = %d, want 1 (cached)", provider.calls)
	}
	if server.holderSnapshots.ttl != 6*time.Hour {
		t.Fatalf("holder cache ttl = %s, want 6h", server.holderSnapshots.ttl)
	}
}

func TestETFHoldersKeepsStaleWhenRefreshFails(t *testing.T) {
	board, meta := sampleHolderDashboard()
	provider := &fakeETFHolders{board: board, meta: meta}
	server := NewServer(Config{ETFHolders: provider})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/national-team-etfs/holders", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("initial status = %d", rec.Code)
	}
	server.holderSnapshots.mu.Lock()
	for key, entry := range server.holderSnapshots.items {
		entry.expiresAt = time.Now().Add(-time.Minute)
		server.holderSnapshots.items[key] = entry
	}
	server.holderSnapshots.mu.Unlock()
	provider.err = errors.New("holder seed unreadable")

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/national-team-etfs/holders", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.ETFHolderDashboard `json:"data"`
		Meta foundation.SourceMeta         `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !payload.Meta.Stale || len(payload.Data.Items) != 1 {
		t.Fatalf("stale not preserved: meta=%+v items=%d", payload.Meta, len(payload.Data.Items))
	}
}

func TestETFHoldersReportsFailureWithoutCache(t *testing.T) {
	server := NewServer(Config{ETFHolders: &fakeETFHolders{err: errors.New("seed corrupt")}})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/national-team-etfs/holders", nil))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body = %s", rec.Code, rec.Body.String())
	}
}

// 默认装配必须真的用内嵌快照（不联网）作为 holder 来源。
func TestETFHoldersDefaultProviderIsEmbeddedSeed(t *testing.T) {
	server := NewServer(nil)
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/national-team-etfs/holders", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.ETFHolderDashboard `json:"data"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Data.PoolSize != 22 || len(payload.Data.Items) != 22 {
		t.Fatalf("embedded seed pool = %d items=%d, want 22", payload.Data.PoolSize, len(payload.Data.Items))
	}
	if payload.Data.HuijinTotalAmount <= 0 {
		t.Fatalf("huijin total amount = %v", payload.Data.HuijinTotalAmount)
	}
}
