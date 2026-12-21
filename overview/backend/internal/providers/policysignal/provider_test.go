package policysignal

import (
	"context"
	"errors"
	"testing"
	"time"

	"easy-stock/backend/internal/foundation"
)

type fakeSource struct {
	lpr    []foundation.LPRPoint
	rrr    []foundation.ReserveRequirementEvent
	gdp    []foundation.GDPQuarter
	cpi    []foundation.CPIReading
	ppi    []foundation.PPIReading
	pmi    []foundation.PMIReading
	lprErr error
	rrrErr error
	gdpErr error
	cpiErr error
	ppiErr error
	pmiErr error
}

func float(value float64) *float64 { return &value }

func (f *fakeSource) LPRSeries(context.Context) ([]foundation.LPRPoint, foundation.SourceMeta, error) {
	if f.lprErr != nil {
		return nil, foundation.SourceMeta{}, f.lprErr
	}
	return f.lpr, foundation.SourceMeta{Source: "eastmoney:lpr", TradeDate: "2026-12-21"}, nil
}

func (f *fakeSource) ReserveRequirementEvents(context.Context) ([]foundation.ReserveRequirementEvent, foundation.SourceMeta, error) {
	if f.rrrErr != nil {
		return nil, foundation.SourceMeta{}, f.rrrErr
	}
	return f.rrr, foundation.SourceMeta{Source: "eastmoney:reserve-requirement", TradeDate: "2025-05-15"}, nil
}

func (f *fakeSource) GDPQuarters(context.Context) ([]foundation.GDPQuarter, foundation.SourceMeta, error) {
	if f.gdpErr != nil {
		return nil, foundation.SourceMeta{}, f.gdpErr
	}
	return f.gdp, foundation.SourceMeta{Source: "eastmoney:gdp", TradeDate: "2026-09"}, nil
}

func (f *fakeSource) CPISeries(context.Context) ([]foundation.CPIReading, foundation.SourceMeta, error) {
	if f.cpiErr != nil {
		return nil, foundation.SourceMeta{}, f.cpiErr
	}
	return f.cpi, foundation.SourceMeta{Source: "eastmoney:cpi", TradeDate: "2026-11"}, nil
}

func (f *fakeSource) PPISeries(context.Context) ([]foundation.PPIReading, foundation.SourceMeta, error) {
	if f.ppiErr != nil {
		return nil, foundation.SourceMeta{}, f.ppiErr
	}
	return f.ppi, foundation.SourceMeta{Source: "eastmoney:ppi", TradeDate: "2026-11"}, nil
}

func (f *fakeSource) PMISeries(context.Context) ([]foundation.PMIReading, foundation.SourceMeta, error) {
	if f.pmiErr != nil {
		return nil, foundation.SourceMeta{}, f.pmiErr
	}
	return f.pmi, foundation.SourceMeta{Source: "eastmoney:pmi", TradeDate: "2026-11"}, nil
}

func fullSource() *fakeSource {
	return &fakeSource{
		lpr: []foundation.LPRPoint{
			{Date: "2024-07-22", OneYear: float(3.35), FiveYear: float(3.85)},
			{Date: "2024-10-21", OneYear: float(3.10), FiveYear: float(3.60)},
			{Date: "2026-11-20", OneYear: float(3.00), FiveYear: float(3.50)},
			{Date: "2026-12-21", OneYear: float(3.00), FiveYear: float(3.50)},
		},
		rrr: []foundation.ReserveRequirementEvent{
			{AnnounceDate: "2024-09-27", EffectiveDate: "2024-09-27", LargeBefore: float(10), LargeAfter: float(9.5), LargeChange: float(-0.5), SmallBefore: float(7), SmallAfter: float(6.5), SmallChange: float(-0.5)},
			{AnnounceDate: "2025-05-07", EffectiveDate: "2025-05-15", LargeBefore: float(9.5), LargeAfter: float(9), LargeChange: float(-0.5), SmallBefore: float(6.5), SmallAfter: float(6), SmallChange: float(-0.5)},
		},
		gdp: []foundation.GDPQuarter{{Date: "2026-09", Label: "2026年第1-3季度", Amount: float(1071071.2), YoY: float(4.6)}},
		cpi: []foundation.CPIReading{{Month: "2026-11", YoY: float(0.6), MoM: float(-0.2)}},
		ppi: []foundation.PPIReading{{Month: "2026-11", YoY: float(5.3)}},
		pmi: []foundation.PMIReading{{Month: "2026-11", Manufacturing: float(49.4), NonManufacturing: float(49.7)}},
	}
}

func TestBoardBuildsPolicyEventsFromRealChanges(t *testing.T) {
	board, meta, err := New(fullSource()).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.Events) == 0 {
		t.Fatal("events must not be empty")
	}
	// 时间线必须是新→旧。
	for index := 1; index < len(board.Events); index++ {
		if board.Events[index-1].Date < board.Events[index].Date {
			t.Fatalf("events not newest-first at %d: %s then %s", index, board.Events[index-1].Date, board.Events[index].Date)
		}
	}
	// 降准 -0.5 应记成 rrr/easing；LPR 下调记成 lpr/easing。
	var rrr *foundation.PolicyEvent
	var lprCuts []foundation.PolicyEvent
	for index := range board.Events {
		event := board.Events[index]
		if event.Kind == "rrr" && event.Date == "2025-05-15" {
			rrr = &board.Events[index]
		}
		if event.Kind == "lpr" && event.Direction == "easing" {
			lprCuts = append(lprCuts, event)
		}
	}
	if rrr == nil {
		t.Fatal("reserve requirement cut not present")
	}
	if rrr.Direction != "easing" || rrr.Change == nil || *rrr.Change != -0.5 {
		t.Fatalf("rrr event = %+v", rrr)
	}
	if rrr.Detail == "" {
		t.Fatal("rrr detail should carry the rate levels")
	}
	if len(lprCuts) == 0 {
		t.Fatal("LPR cuts not recorded")
	}
	for _, event := range lprCuts {
		if event.Change == nil || *event.Change >= 0 {
			t.Fatalf("lpr easing event has non-negative change: %+v", event)
		}
	}
	if meta.TradeDate == "" || meta.Source == "" {
		t.Fatalf("meta = %+v", meta)
	}
}

func TestBoardDoesNotEmitEventWhenLPRIsUnchanged(t *testing.T) {
	source := fullSource()
	// 两次报价完全相同：不能产生任何 LPR 事件。
	source.lpr = []foundation.LPRPoint{
		{Date: "2026-11-20", OneYear: float(3.00), FiveYear: float(3.50)},
		{Date: "2026-12-21", OneYear: float(3.00), FiveYear: float(3.50)},
	}
	source.rrr = nil
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	for _, event := range board.Events {
		if event.Kind == "lpr" {
			t.Fatalf("unchanged LPR produced an event: %+v", event)
		}
	}
}

func TestBoardRecordsFiveYearOnlyLPRCut(t *testing.T) {
	source := fullSource()
	// 一年期不动、五年期下调：只能记一条五年期事件。
	source.lpr = []foundation.LPRPoint{
		{Date: "2024-02-20", OneYear: float(3.45), FiveYear: float(4.20)},
		{Date: "2024-02-21", OneYear: float(3.45), FiveYear: float(3.95)},
	}
	source.rrr = nil
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.Events) != 1 {
		t.Fatalf("events = %+v, want exactly one", board.Events)
	}
	event := board.Events[0]
	if event.Change == nil || *event.Change != -0.25 {
		t.Fatalf("change = %v, want -0.25", event.Change)
	}
	if event.Title == "" || !contains(event.Title, "五年期") {
		t.Fatalf("title = %q, want five-year label", event.Title)
	}
}

func TestBoardCountsPolicyMovesWithinOneYearWindow(t *testing.T) {
	anchor := time.Now().Format("2006-01-02")
	// 构造：一年内 1 次降准 + 2 次 LPR 下调（一年期与五年期）；一年外的降准不计。
	recentCut := time.Now().AddDate(0, -2, 0).Format("2006-01-02")
	oldCut := time.Now().AddDate(-2, 0, 0).Format("2006-01-02")
	source := &fakeSource{
		lpr: []foundation.LPRPoint{
			{Date: time.Now().AddDate(0, -3, 0).Format("2006-01-02"), OneYear: float(3.10), FiveYear: float(3.60)},
			{Date: time.Now().AddDate(0, -1, 0).Format("2006-01-02"), OneYear: float(3.00), FiveYear: float(3.50)},
		},
		rrr: []foundation.ReserveRequirementEvent{
			{AnnounceDate: oldCut, EffectiveDate: oldCut, LargeChange: float(-0.25)},
			{AnnounceDate: recentCut, EffectiveDate: recentCut, LargeChange: float(-0.5)},
		},
		cpi: []foundation.CPIReading{{Month: "2026-11", YoY: float(0.6)}},
	}
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	counts := board.Counts
	if counts.WindowStart == "" {
		t.Fatal("window_start must be reported")
	}
	// anchor 取最新观测（LPR 最新报价日期附近），窗口 12 个月。
	if counts.ReserveCuts != 1 {
		t.Fatalf("reserve cuts in window = %d, want 1 (old cut excluded)", counts.ReserveCuts)
	}
	if counts.LPRCuts != 2 {
		t.Fatalf("lpr cuts in window = %d, want 2 (one-year + five-year)", counts.LPRCuts)
	}
	if counts.ReserveRaises != 0 || counts.LPRRaises != 0 {
		t.Fatalf("unexpected tightening counts: %+v", counts)
	}
	_ = anchor
}

func TestBoardReportsTighteningWhenRatesRise(t *testing.T) {
	source := fullSource()
	source.lpr = []foundation.LPRPoint{
		{Date: "2026-11-20", OneYear: float(3.00), FiveYear: float(3.50)},
		{Date: "2026-12-21", OneYear: float(3.10), FiveYear: float(3.60)},
	}
	source.rrr = []foundation.ReserveRequirementEvent{
		{AnnounceDate: "2026-01-10", EffectiveDate: "2026-01-10", LargeBefore: float(9), LargeAfter: float(9.5), LargeChange: float(0.5)},
	}
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if board.Counts.LPRRaises != 2 || board.Counts.ReserveRaises != 1 {
		t.Fatalf("counts = %+v, want lpr raises 2 and rrr raise 1", board.Counts)
	}
	if board.Counts.LPRCuts != 0 || board.Counts.ReserveCuts != 0 {
		t.Fatalf("counts = %+v, want no easing", board.Counts)
	}
	for _, event := range board.Events {
		if event.Direction != "tightening" {
			t.Fatalf("event should be tightening: %+v", event)
		}
	}
}

func TestBoardCarriesMacroReadings(t *testing.T) {
	board, _, err := New(fullSource()).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.CPI) != 1 || board.CPI[0].YoY == nil || *board.CPI[0].YoY != 0.6 {
		t.Fatalf("CPI = %+v", board.CPI)
	}
	if len(board.PPI) != 1 || board.PPI[0].YoY == nil || *board.PPI[0].YoY != 5.3 {
		t.Fatalf("PPI = %+v", board.PPI)
	}
	if len(board.PMI) != 1 || board.PMI[0].Manufacturing == nil || *board.PMI[0].Manufacturing != 49.4 {
		t.Fatalf("PMI = %+v", board.PMI)
	}
	if len(board.GDP) != 1 || board.GDP[0].YoY == nil || *board.GDP[0].YoY != 4.6 {
		t.Fatalf("GDP = %+v", board.GDP)
	}
	if len(board.LPR) == 0 {
		t.Fatal("LPR series missing")
	}
}

func TestBoardDegradesPerSeriesWithoutFailing(t *testing.T) {
	source := fullSource()
	source.cpiErr = errors.New("CPI report down")
	board, meta, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board should survive one broken series: %v", err)
	}
	if len(board.CPI) != 0 {
		t.Fatalf("CPI should be empty, got %d", len(board.CPI))
	}
	if len(board.Events) == 0 || len(board.PMI) == 0 {
		t.Fatal("other series must still be available")
	}
	if meta.FallbackReason == "" {
		t.Fatal("failed series must be reported")
	}
}

func TestBoardReportsFailureWhenEverythingIsBroken(t *testing.T) {
	source := &fakeSource{
		lprErr: errors.New("down"),
		rrrErr: errors.New("down"),
		gdpErr: errors.New("down"),
		cpiErr: errors.New("down"),
		ppiErr: errors.New("down"),
		pmiErr: errors.New("down"),
	}
	if _, _, err := New(source).Board(context.Background()); err == nil {
		t.Fatal("expected error when nothing is available")
	}
}

func TestBoardWithoutSourceIsAnErrorNotAPanic(t *testing.T) {
	if _, _, err := New(nil).Board(context.Background()); err == nil {
		t.Fatal("expected error for nil source")
	}
	if _, _, err := (&Provider{}).Board(context.Background()); err == nil {
		t.Fatal("expected error for unconfigured provider")
	}
}

func contains(text, needle string) bool {
	return len(text) >= len(needle) && (func() bool {
		for index := 0; index+len(needle) <= len(text); index++ {
			if text[index:index+len(needle)] == needle {
				return true
			}
		}
		return false
	})()
}
