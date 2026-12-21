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

type fakeIndexValuation struct {
	board foundation.IndexValuationBoard
	meta  foundation.SourceMeta
	err   error
	calls int
}

func (f *fakeIndexValuation) Board(context.Context) (foundation.IndexValuationBoard, foundation.SourceMeta, error) {
	f.calls++
	if f.err != nil {
		return foundation.IndexValuationBoard{}, foundation.SourceMeta{}, f.err
	}
	return f.board, f.meta, nil
}

func sampleValuationBoard() (foundation.IndexValuationBoard, foundation.SourceMeta) {
	pe, pb, spread, percentile := 11.8772, 1.2868, 2.4, 61.5
	bond, dividend := 1.5054, 3.9054
	meta := foundation.SourceMeta{Source: "danjuan+eastmoney:treasury-yield", AvailableFields: []string{"pe", "spread"}, TradeDate: "2025-05-16"}
	board := foundation.IndexValuationBoard{
		BondYield:     &bond,
		BondYieldDate: "2025-05-16",
		ReportDate:    "2025-05-16",
		Items: []foundation.IndexValuationItem{{
			Code: "SH000016", Name: "上证50", Region: "A股", Style: "宽基",
			PE: &pe, PB: &pb, DividendYield: &dividend, BondYield: &bond,
			Spread: &spread, SpreadPercentile: &percentile, SpreadApproximate: true,
			Series: []foundation.IndexValuationPoint{{Date: "2025-05-09", PE: &pe, Spread: &spread}},
		}},
		Meta: meta,
	}
	return board, meta
}

func TestMarketIndexValuationReturnsBoardWithMeta(t *testing.T) {
	board, meta := sampleValuationBoard()
	provider := &fakeIndexValuation{board: board, meta: meta}
	server := NewServer(Config{IndexValuation: provider})

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/index-valuation", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.IndexValuationBoard `json:"data"`
		Meta foundation.SourceMeta          `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(payload.Data.Items) != 1 || payload.Data.Items[0].Code != "SH000016" {
		t.Fatalf("items = %+v", payload.Data.Items)
	}
	if payload.Data.Items[0].Spread == nil || *payload.Data.Items[0].Spread != 2.4 {
		t.Fatalf("spread = %v", payload.Data.Items[0].Spread)
	}
	if payload.Data.BondYield == nil || payload.Data.BondYieldDate != "2025-05-16" {
		t.Fatalf("bond yield fields = %v / %q", payload.Data.BondYield, payload.Data.BondYieldDate)
	}
	if payload.Meta.Source != "danjuan+eastmoney:treasury-yield" {
		t.Fatalf("meta = %+v", payload.Meta)
	}
}

func TestMarketIndexValuationCachesBoardBetweenRequests(t *testing.T) {
	board, meta := sampleValuationBoard()
	provider := &fakeIndexValuation{board: board, meta: meta}
	server := NewServer(Config{IndexValuation: provider})

	for attempt := 0; attempt < 3; attempt++ {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/index-valuation", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d status = %d", attempt, rec.Code)
		}
	}
	// 估值是周频/日频数据：连续请求不应反复打上游。
	if provider.calls != 1 {
		t.Fatalf("provider calls = %d, want 1 (cached)", provider.calls)
	}
	if server.valuationSnapshots.ttl != 20*time.Minute {
		t.Fatalf("valuation cache ttl = %s, want 20m", server.valuationSnapshots.ttl)
	}
	// 估值面板缓存必须与 45 秒的行情快照缓存分开，否则估值会被行情 TTL 驱逐。
	if server.valuationSnapshots == server.marketSnapshots {
		t.Fatal("valuation cache must not reuse the market snapshot cache")
	}
}

func TestMarketIndexValuationKeepsStaleBoardWhenRefreshFails(t *testing.T) {
	board, meta := sampleValuationBoard()
	provider := &fakeIndexValuation{board: board, meta: meta}
	server := NewServer(Config{IndexValuation: provider})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/index-valuation", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("initial status = %d", rec.Code)
	}
	server.valuationSnapshots.mu.Lock()
	for key, entry := range server.valuationSnapshots.items {
		entry.expiresAt = time.Now().Add(-time.Minute)
		server.valuationSnapshots.items[key] = entry
	}
	server.valuationSnapshots.mu.Unlock()
	provider.err = errors.New("danjuan unreachable")

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/index-valuation", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.IndexValuationBoard `json:"data"`
		Meta foundation.SourceMeta          `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !payload.Meta.Stale || len(payload.Data.Items) != 1 {
		t.Fatalf("stale snapshot not preserved: meta=%+v items=%d", payload.Meta, len(payload.Data.Items))
	}
}

func TestMarketIndexValuationReportsUpstreamFailureWithoutCache(t *testing.T) {
	provider := &fakeIndexValuation{err: errors.New("datacenter down")}
	server := NewServer(Config{IndexValuation: provider})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/index-valuation", nil))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body = %s", rec.Code, rec.Body.String())
	}
}
