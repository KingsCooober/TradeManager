package indexvaluation

import (
	"context"
	"errors"
	"testing"
	"time"

	"easy-stock/backend/internal/foundation"
	"easy-stock/backend/internal/providers/danjuan"
)

type fakeValuation struct {
	snapshots  []danjuan.Snapshot
	pe         map[string][]danjuan.HistoryPoint
	err        error
	historyErr map[string]error
}

func (f *fakeValuation) Snapshots(context.Context) ([]danjuan.Snapshot, string, error) {
	if f.err != nil {
		return nil, "", f.err
	}
	return f.snapshots, "https://danjuanfunds.com/djapi/index_eva/dj", nil
}

func (f *fakeValuation) History(_ context.Context, code string, metric string) ([]danjuan.HistoryPoint, string, error) {
	if metric != "pe" {
		return nil, "", errors.New("unexpected metric")
	}
	if err := f.historyErr[code]; err != nil {
		return nil, "", err
	}
	points := f.pe[code]
	if len(points) == 0 {
		return nil, "", errors.New("no history")
	}
	return points, "https://danjuanfunds.com/djapi/index_eva/pe_history/" + code, nil
}

type fakeTreasury struct {
	points []foundation.TreasuryYieldPoint
	meta   foundation.SourceMeta
	err    error
}

func (f *fakeTreasury) TreasuryYieldSeries(context.Context) ([]foundation.TreasuryYieldPoint, foundation.SourceMeta, error) {
	if f.err != nil {
		return nil, foundation.SourceMeta{}, f.err
	}
	return f.points, f.meta, nil
}

func float(value float64) *float64 { return &value }

func day(offset int) int64 {
	return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, offset).UnixMilli()
}

// everyTracked 给六个被跟踪指数各造一份快照与 60 个周频 PE 点。
func everyTracked() (*fakeValuation, *fakeTreasury) {
	valuation := &fakeValuation{pe: map[string][]danjuan.HistoryPoint{}}
	for index, tracked := range trackedIndexes {
		valuation.snapshots = append(valuation.snapshots, danjuan.Snapshot{
			Code: tracked.Code, Name: tracked.Name,
			PE: 10 + float64(index), PB: 1.2, PEPercentile: 0.3, PBPercentile: 0.4,
			ROE: 0.12, Yield: 0.04, EvaType: "mid", Date: "01-05", Timestamp: time.Date(2026, 1, 5, 0, 0, 0, 0, time.FixedZone("CST", 8*3600)).UnixMilli(),
		})
		points := make([]danjuan.HistoryPoint, 0, 60)
		for i := 0; i < 60; i++ {
			points = append(points, danjuan.HistoryPoint{Value: 12, TS: day(i * 7)})
		}
		valuation.pe[tracked.Code] = points
	}
	treasury := &fakeTreasury{
		points: []foundation.TreasuryYieldPoint{
			{Date: "2024-01-05", TenYear: float(2.4)},
			{Date: "2025-01-05", TenYear: float(1.6)},
		},
		meta: foundation.SourceMeta{Source: "eastmoney:treasury-yield", TradeDate: "2025-01-05"},
	}
	return valuation, treasury
}

func TestBoardComputesSpreadFromAlignedBondYield(t *testing.T) {
	valuation, treasury := everyTracked()
	provider := New(valuation, treasury)
	board, meta, err := provider.Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.Items) != len(trackedIndexes) {
		t.Fatalf("items = %d, want %d", len(board.Items), len(trackedIndexes))
	}
	first := board.Items[0]
	if first.Code != "SH000016" || first.Name != "上证50" {
		t.Fatalf("first item = %+v", first)
	}
	// 估值日是 2026-01-05，晚于最后一个国债观测 2025-01-05，只能前向取到 1.6%。
	if first.BondYield == nil || *first.BondYield != 1.6 {
		t.Fatalf("bond yield = %v, want 1.6", first.BondYield)
	}
	// 股息率 0.04（4%）折算成百分点 4.0，股债差 = 4.0 - 1.6 = 2.4。
	if first.Spread == nil || !almost(*first.Spread, 2.4) {
		t.Fatalf("spread = %v, want 2.4", first.Spread)
	}
	if first.PEPercentile == nil || *first.PEPercentile != 30 {
		t.Fatalf("pe percentile = %v, want 30", first.PEPercentile)
	}
	if board.BondYield == nil || *board.BondYield != 1.6 || board.BondYieldDate != "2025-01-05" {
		t.Fatalf("board bond yield = %v @ %q", board.BondYield, board.BondYieldDate)
	}
	if meta.Source != "danjuan+eastmoney:treasury-yield" || meta.TradeDate == "" {
		t.Fatalf("meta = %+v", meta)
	}
	if !first.SpreadApproximate {
		t.Fatal("spread must be flagged as using constant-payout approximation for history")
	}
}

func TestBoardPercentileIsDefinedForStableSeries(t *testing.T) {
	valuation, treasury := everyTracked()
	provider := New(valuation, treasury)
	board, _, err := provider.Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	first := board.Items[0]
	if first.SpreadPercentile == nil {
		t.Fatal("spread percentile must be present for 60-point series")
	}
	// PE 恒定 ⇒ 近似股息率恒定，历史股债差全部 ≤ 当期值，因此分位应到 100。
	if !almost(*first.SpreadPercentile, 100) {
		t.Fatalf("spread percentile = %v, want 100", *first.SpreadPercentile)
	}
}

func TestBoardBookPELimitsOnlySetWhereBookGivesThem(t *testing.T) {
	valuation, treasury := everyTracked()
	provider := New(valuation, treasury)
	board, _, err := provider.Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	byCode := map[string]foundation.IndexValuationItem{}
	for _, item := range board.Items {
		byCode[item.Code] = item
	}
	sse50 := byCode["SH000016"]
	if sse50.BookPELow == nil || *sse50.BookPELow != 8.3 || sse50.BookPEHigh == nil || *sse50.BookPEHigh != 8.5 {
		t.Fatalf("上证50 book PE band = %v-%v", sse50.BookPELow, sse50.BookPEHigh)
	}
	// 书里没有给中证500 的读数，就不能凭空造一个参考线。
	csi500 := byCode["SH000905"]
	if csi500.BookPELow != nil || csi500.BookPEHigh != nil {
		t.Fatalf("中证500 has fabricated book band: %v-%v", csi500.BookPELow, csi500.BookPEHigh)
	}
}

func TestBoardSkipsIndicesWithoutUsablePEInsteadOfZero(t *testing.T) {
	valuation, treasury := everyTracked()
	// 把中证银行打成 PE=0（上游亏损/未计算口径）。
	for index := range valuation.snapshots {
		if valuation.snapshots[index].Code == "SZ399986" {
			valuation.snapshots[index].PE = 0
		}
	}
	provider := New(valuation, treasury)
	board, meta, err := provider.Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	for _, item := range board.Items {
		if item.Code == "SZ399986" {
			t.Fatalf("index with PE=0 must be dropped, got %+v", item)
		}
	}
	if meta.FallbackReason == "" {
		t.Fatal("dropped index must be reported in fallback_reason")
	}
}

func TestBoardKeepsIndexWhenHistoryFails(t *testing.T) {
	valuation, treasury := everyTracked()
	valuation.historyErr = map[string]error{"SH000300": errors.New("pe history timeout")}
	provider := New(valuation, treasury)
	board, meta, err := provider.Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	var found *foundation.IndexValuationItem
	for index := range board.Items {
		if board.Items[index].Code == "SH000300" {
			found = &board.Items[index]
		}
	}
	if found == nil {
		t.Fatal("index must still appear with snapshot-only data")
	}
	if len(found.Series) != 0 || found.SpreadPercentile != nil {
		t.Fatalf("series must stay empty while spread still works: %+v", found)
	}
	if found.Spread == nil {
		t.Fatal("current spread does not depend on history and must remain available")
	}
	if meta.FallbackReason == "" {
		t.Fatal("history failure must be surfaced")
	}
}

func TestBoardFailsWhenAllIndicesUnusable(t *testing.T) {
	valuation := &fakeValuation{pe: map[string][]danjuan.HistoryPoint{}}
	treasury := &fakeTreasury{points: []foundation.TreasuryYieldPoint{{Date: "2025-01-05", TenYear: float(1.6)}}}
	if _, _, err := New(valuation, treasury).Board(context.Background()); err == nil {
		t.Fatal("expected error when no index is usable")
	}
}

func TestBoardPropagatesTreasuryFailure(t *testing.T) {
	valuation, _ := everyTracked()
	treasury := &fakeTreasury{err: errors.New("datacenter down")}
	if _, _, err := New(valuation, treasury).Board(context.Background()); err == nil {
		t.Fatal("expected error when treasury upstream fails")
	}
}

func TestBoardWithoutUpstreamIsAnErrorNotAPanic(t *testing.T) {
	// 未配置上游时不能返回可用的 board（不能拿空数据冒充「股债差 0」）。
	if _, _, err := (&Provider{}).Board(context.Background()); err == nil {
		t.Fatal("expected error for unconfigured provider")
	}
}

func TestBoardSeriesIsBoundedAndAscending(t *testing.T) {
	valuation, treasury := everyTracked()
	provider := New(valuation, treasury)
	board, _, err := provider.Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	series := board.Items[0].Series
	if len(series) == 0 || len(series) > seriesTransportLimit {
		t.Fatalf("series len = %d, want 1..%d", len(series), seriesTransportLimit)
	}
	for index := 1; index < len(series); index++ {
		if series[index-1].Date >= series[index].Date {
			t.Fatalf("series not ascending at %d: %q then %q", index, series[index-1].Date, series[index].Date)
		}
	}
	last := series[len(series)-1]
	if last.Spread == nil || last.PE == nil {
		t.Fatalf("last point missing derived fields: %+v", last)
	}
}

func almost(left, right float64) bool {
	delta := left - right
	return delta > -0.0001 && delta < 0.0001
}
