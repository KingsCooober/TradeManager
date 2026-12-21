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

type fakeLiquidity struct {
	board foundation.MarketLiquidityBoard
	meta  foundation.SourceMeta
	err   error
	calls int
}

func (f *fakeLiquidity) Board(context.Context) (foundation.MarketLiquidityBoard, foundation.SourceMeta, error) {
	f.calls++
	if f.err != nil {
		return foundation.MarketLiquidityBoard{}, foundation.SourceMeta{}, f.err
	}
	return f.board, f.meta, nil
}

type fakePolicySignal struct {
	board foundation.PolicySignalBoard
	meta  foundation.SourceMeta
	err   error
	calls int
}

func (f *fakePolicySignal) Board(context.Context) (foundation.PolicySignalBoard, foundation.SourceMeta, error) {
	f.calls++
	if f.err != nil {
		return foundation.PolicySignalBoard{}, foundation.SourceMeta{}, f.err
	}
	return f.board, f.meta, nil
}

func sampleLiquidityBoard() (foundation.MarketLiquidityBoard, foundation.SourceMeta) {
	m2yoy := 7.1
	ratio := 69.65
	meta := foundation.SourceMeta{Source: "eastmoney:macro", TradeDate: "2026-12-21", AvailableFields: []string{"money_supply", "buffett"}}
	board := foundation.MarketLiquidityBoard{
		MoneySupply: []foundation.MoneySupplyPoint{{Month: "2026-11", M2YoY: &m2yoy}},
		Buffett:     &foundation.BuffettIndicator{Ratio: &ratio, CapMonth: "2026-11"},
		Meta:        meta,
	}
	return board, meta
}

func samplePolicyBoard() (foundation.PolicySignalBoard, foundation.SourceMeta) {
	meta := foundation.SourceMeta{Source: "eastmoney:policy", TradeDate: "2026-12-21"}
	board := foundation.PolicySignalBoard{
		Events: []foundation.PolicyEvent{{Date: "2025-05-15", Kind: "rrr", Direction: "easing", Title: "降准 0.5 个百分点"}},
		Counts: foundation.PolicyCounts{WindowStart: "2025-12-21", ReserveCuts: 1, LPRCuts: 2},
		Meta:   meta,
	}
	return board, meta
}

func TestMarketLiquidityReturnsBoardWithMeta(t *testing.T) {
	board, meta := sampleLiquidityBoard()
	provider := &fakeLiquidity{board: board, meta: meta}
	server := NewServer(Config{Liquidity: provider})

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/liquidity", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.MarketLiquidityBoard `json:"data"`
		Meta foundation.SourceMeta           `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(payload.Data.MoneySupply) != 1 || payload.Data.MoneySupply[0].Month != "2026-11" {
		t.Fatalf("money supply = %+v", payload.Data.MoneySupply)
	}
	if payload.Data.Buffett == nil || payload.Data.Buffett.Ratio == nil {
		t.Fatalf("buffett = %+v", payload.Data.Buffett)
	}
	if payload.Meta.Source != "eastmoney:macro" {
		t.Fatalf("meta = %+v", payload.Meta)
	}
}

func TestMarketLiquidityCachesBetweenRequests(t *testing.T) {
	board, meta := sampleLiquidityBoard()
	provider := &fakeLiquidity{board: board, meta: meta}
	server := NewServer(Config{Liquidity: provider})
	for attempt := 0; attempt < 3; attempt++ {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/liquidity", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d status = %d", attempt, rec.Code)
		}
	}
	if provider.calls != 1 {
		t.Fatalf("provider calls = %d, want 1 (cached)", provider.calls)
	}
	if server.liquiditySnapshots.ttl != 30*time.Minute {
		t.Fatalf("liquidity cache ttl = %s, want 30m", server.liquiditySnapshots.ttl)
	}
	if server.liquiditySnapshots == server.marketSnapshots || server.liquiditySnapshots == server.valuationSnapshots {
		t.Fatal("liquidity cache must not share the market snapshot or valuation cache")
	}
}

func TestMarketLiquidityKeepsStaleBoardWhenRefreshFails(t *testing.T) {
	board, meta := sampleLiquidityBoard()
	provider := &fakeLiquidity{board: board, meta: meta}
	server := NewServer(Config{Liquidity: provider})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/liquidity", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("initial status = %d", rec.Code)
	}
	server.liquiditySnapshots.mu.Lock()
	for key, entry := range server.liquiditySnapshots.items {
		entry.expiresAt = time.Now().Add(-time.Minute)
		server.liquiditySnapshots.items[key] = entry
	}
	server.liquiditySnapshots.mu.Unlock()
	provider.err = errors.New("eastmoney macro down")

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/liquidity", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.MarketLiquidityBoard `json:"data"`
		Meta foundation.SourceMeta           `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !payload.Meta.Stale || len(payload.Data.MoneySupply) != 1 {
		t.Fatalf("stale board not preserved: meta=%+v data=%+v", payload.Meta, payload.Data)
	}
}

func TestMarketLiquidityReportsUpstreamFailureWithoutCache(t *testing.T) {
	server := NewServer(Config{Liquidity: &fakeLiquidity{err: errors.New("macro down")}})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/liquidity", nil))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body = %s", rec.Code, rec.Body.String())
	}
}

func TestMarketPolicySignalReturnsBoardWithEvents(t *testing.T) {
	board, meta := samplePolicyBoard()
	provider := &fakePolicySignal{board: board, meta: meta}
	server := NewServer(Config{PolicySignal: provider})

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/policy-signal", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.PolicySignalBoard `json:"data"`
		Meta foundation.SourceMeta        `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(payload.Data.Events) != 1 || payload.Data.Events[0].Kind != "rrr" {
		t.Fatalf("events = %+v", payload.Data.Events)
	}
	if payload.Data.Counts.ReserveCuts != 1 || payload.Data.Counts.LPRCuts != 2 {
		t.Fatalf("counts = %+v", payload.Data.Counts)
	}
	if payload.Meta.Source != "eastmoney:policy" {
		t.Fatalf("meta = %+v", payload.Meta)
	}
}

func TestMarketPolicySignalCachesBetweenRequests(t *testing.T) {
	board, meta := samplePolicyBoard()
	provider := &fakePolicySignal{board: board, meta: meta}
	server := NewServer(Config{PolicySignal: provider})
	for attempt := 0; attempt < 2; attempt++ {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/policy-signal", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("attempt %d status = %d", attempt, rec.Code)
		}
	}
	if provider.calls != 1 {
		t.Fatalf("provider calls = %d, want 1 (cached)", provider.calls)
	}
	if server.policySnapshots.ttl != 30*time.Minute {
		t.Fatalf("policy cache ttl = %s, want 30m", server.policySnapshots.ttl)
	}
}

func TestMarketPolicySignalKeepsStaleBoardWhenRefreshFails(t *testing.T) {
	board, meta := samplePolicyBoard()
	provider := &fakePolicySignal{board: board, meta: meta}
	server := NewServer(Config{PolicySignal: provider})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/policy-signal", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("initial status = %d", rec.Code)
	}
	server.policySnapshots.mu.Lock()
	for key, entry := range server.policySnapshots.items {
		entry.expiresAt = time.Now().Add(-time.Minute)
		server.policySnapshots.items[key] = entry
	}
	server.policySnapshots.mu.Unlock()
	provider.err = errors.New("policy upstream down")

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/policy-signal", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data foundation.PolicySignalBoard `json:"data"`
		Meta foundation.SourceMeta        `json:"meta"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !payload.Meta.Stale || len(payload.Data.Events) != 1 {
		t.Fatalf("stale board not preserved: meta=%+v events=%d", payload.Meta, len(payload.Data.Events))
	}
}

func TestMarketPolicySignalReportsUpstreamFailure(t *testing.T) {
	server := NewServer(Config{PolicySignal: &fakePolicySignal{err: errors.New("policy down")}})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/market/policy-signal", nil))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502; body = %s", rec.Code, rec.Body.String())
	}
}
