package marketliquidity

import (
	"context"
	"errors"
	"testing"

	"easy-stock/backend/internal/foundation"
)

type fakeSource struct {
	money    []foundation.MoneySupplyPoint
	loans    []foundation.RMBLoanPoint
	lpr      []foundation.LPRPoint
	gdp      []foundation.GDPQuarter
	cap      []foundation.StockMarketCapPoint
	moneyErr error
	loanErr  error
	lprErr   error
	gdpErr   error
	capErr   error
}

func float(value float64) *float64 { return &value }

func (f *fakeSource) MoneySupplySeries(context.Context) ([]foundation.MoneySupplyPoint, foundation.SourceMeta, error) {
	if f.moneyErr != nil {
		return nil, foundation.SourceMeta{}, f.moneyErr
	}
	return f.money, foundation.SourceMeta{Source: "eastmoney:money-supply", TradeDate: "2026-11"}, nil
}

func (f *fakeSource) RMBLoanSeries(context.Context) ([]foundation.RMBLoanPoint, foundation.SourceMeta, error) {
	if f.loanErr != nil {
		return nil, foundation.SourceMeta{}, f.loanErr
	}
	return f.loans, foundation.SourceMeta{Source: "eastmoney:rmb-loan", TradeDate: "2026-11"}, nil
}

func (f *fakeSource) LPRSeries(context.Context) ([]foundation.LPRPoint, foundation.SourceMeta, error) {
	if f.lprErr != nil {
		return nil, foundation.SourceMeta{}, f.lprErr
	}
	return f.lpr, foundation.SourceMeta{Source: "eastmoney:lpr", TradeDate: "2026-12-21"}, nil
}

func (f *fakeSource) GDPQuarters(context.Context) ([]foundation.GDPQuarter, foundation.SourceMeta, error) {
	if f.gdpErr != nil {
		return nil, foundation.SourceMeta{}, f.gdpErr
	}
	return f.gdp, foundation.SourceMeta{Source: "eastmoney:gdp", TradeDate: "2026-09"}, nil
}

func (f *fakeSource) StockMarketCapSeries(context.Context) ([]foundation.StockMarketCapPoint, foundation.SourceMeta, error) {
	if f.capErr != nil {
		return nil, foundation.SourceMeta{}, f.capErr
	}
	return f.cap, foundation.SourceMeta{Source: "eastmoney:stock-market-cap", TradeDate: "2026-11"}, nil
}

// fullSource 构造一份完整可用的宏观数据。
func fullSource() *fakeSource {
	source := &fakeSource{
		money: []foundation.MoneySupplyPoint{
			{Month: "2026-10", M2: float(3590550.61), M2YoY: float(7.1), M1: float(1168959.97), M1YoY: float(4.4), M0: float(149971.13), M0YoY: float(10.7)},
			{Month: "2026-11", M2: float(3610439.85), M2YoY: float(7.1), M1: float(1176742.12), M1YoY: float(4.2), M0: float(151276.12), M0YoY: float(10.1)},
		},
		loans: []foundation.RMBLoanPoint{
			{Month: "2026-10", Amount: float(-5846), YoY: float(-3696.1), Accumulate: float(109149)},
			{Month: "2026-11", Amount: float(713), YoY: float(-82.6), Accumulate: float(109862)},
		},
		lpr: []foundation.LPRPoint{
			{Date: "2026-11-20", OneYear: float(3), FiveYear: float(3.5)},
			{Date: "2026-12-21", OneYear: float(3), FiveYear: float(3.5)},
		},
		// 2026Q3 TTM = 1071071.2 + 1401879.2 − 1013967.9 = 1458982.5
		gdp: []foundation.GDPQuarter{
			{Date: "2025-09", Label: "2025年第1-3季度", Amount: float(1013967.9), YoY: float(5.2)},
			{Date: "2025-12", Label: "2025年第1-4季度", Amount: float(1401879.2), YoY: float(5)},
			{Date: "2026-06", Label: "2026年第1-2季度", Amount: float(695704), YoY: float(4.7)},
			{Date: "2026-09", Label: "2026年第1-3季度", Amount: float(1071071.2), YoY: float(4.6)},
		},
		cap: []foundation.StockMarketCapPoint{
			{Month: "2026-08", Total: float(950000)},
			{Month: "2026-09", Total: float(1106560.73)},
			{Month: "2026-10", Total: float(993168.03)},
			{Month: "2026-11", Total: float(1016126.2362)},
		},
	}
	return source
}

func TestBoardReturnsAllLiquiditySeries(t *testing.T) {
	board, meta, err := New(fullSource()).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.MoneySupply) != 2 || len(board.Loans) != 2 || len(board.LPR) != 2 {
		t.Fatalf("series lengths = %d/%d/%d", len(board.MoneySupply), len(board.Loans), len(board.LPR))
	}
	// 序列必须升序（最早在前）。
	if board.MoneySupply[0].Month != "2026-10" || board.MoneySupply[1].Month != "2026-11" {
		t.Fatalf("money supply not ascending: %+v", board.MoneySupply)
	}
	latest := board.MoneySupply[1]
	if latest.M2YoY == nil || *latest.M2YoY != 7.1 || latest.M1YoY == nil || *latest.M1YoY != 4.2 {
		t.Fatalf("latest YoY wrong: %+v", latest)
	}
	if meta.TradeDate != "2026-12-21" {
		t.Fatalf("meta trade date = %q, want the newest across series", meta.TradeDate)
	}
	if meta.Source == "" || meta.FetchedAt.IsZero() {
		t.Fatalf("meta = %+v", meta)
	}
	if meta.NextRefreshAt == nil {
		t.Fatal("next_refresh_at must be set for macro data")
	}
}

func TestBoardComputesBuffettIndexWithTTMGDP(t *testing.T) {
	board, _, err := New(fullSource()).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if board.Buffett == nil {
		t.Fatal("buffett indicator missing")
	}
	indicator := board.Buffett
	// 2026Q3 TTM GDP = 1071071.2 + 1401879.2 − 1013967.9 = 1458982.5
	if indicator.GDPTTM == nil || *indicator.GDPTTM != 1458982.5 {
		t.Fatalf("ttm gdp = %v, want 1458982.5", indicator.GDPTTM)
	}
	if indicator.Cap == nil || *indicator.Cap != 1016126.2362 {
		t.Fatalf("cap = %v, want latest month total", indicator.Cap)
	}
	expected := 1016126.2362 / 1458982.5 * 100
	if indicator.Ratio == nil || *indicator.Ratio-expected > 0.0001 || expected-*indicator.Ratio > 0.0001 {
		t.Fatalf("ratio = %v, want %.4f", indicator.Ratio, expected)
	}
	if indicator.CapMonth != "2026-11" {
		t.Fatalf("cap month = %q", indicator.CapMonth)
	}
	if indicator.GDPQuarter == "" {
		t.Fatal("gdp quarter label must be reported so the reader knows which quarter is used")
	}
	// 书里三条参考线要随数据下发。
	if indicator.CautionAt == nil || *indicator.CautionAt != 120 || indicator.VeryCautionAt == nil || *indicator.VeryCautionAt != 130 || indicator.ExtremeAt == nil || *indicator.ExtremeAt != 150 {
		t.Fatalf("book thresholds = %v/%v/%v", indicator.CautionAt, indicator.VeryCautionAt, indicator.ExtremeAt)
	}
}

func TestBoardUsesFourthQuarterGDPDirectlyAsTTM(t *testing.T) {
	source := fullSource()
	source.gdp = []foundation.GDPQuarter{
		{Date: "2025-09", Label: "2025年第1-3季度", Amount: float(1013967.9)},
		{Date: "2025-12", Label: "2025年第1-4季度", Amount: float(1401879.2)},
	}
	source.cap = []foundation.StockMarketCapPoint{{Month: "2025-12", Total: float(1080179.4)}}
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	indicator := board.Buffett
	if indicator == nil || indicator.GDPTTM == nil {
		t.Fatalf("buffett = %+v", indicator)
	}
	// Q4 累计量本身就是全年名义 GDP，不能再叠加上年 Q4。
	if *indicator.GDPTTM != 1401879.2 {
		t.Fatalf("ttm gdp = %v, want 1401879.2 for Q4", *indicator.GDPTTM)
	}
}

func TestBoardBuffettSkipsQuartersWithoutCapInsteadOfInterpolating(t *testing.T) {
	source := fullSource()
	// 只有 2025 年的市值：2026 季度的点应该整段不出，而不是沿用旧值。
	source.cap = []foundation.StockMarketCapPoint{{Month: "2025-11", Total: float(1050000)}}
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if board.Buffett != nil {
		t.Fatalf("buffett should be nil when no quarter aligns, got %+v", board.Buffett)
	}
}

func TestBoardSlicesLongSeriesToDisplayWindow(t *testing.T) {
	source := fullSource()
	many := make([]foundation.MoneySupplyPoint, 0, 60)
	for i := 1; i <= 60; i++ {
		month := monthAt(i)
		many = append(many, foundation.MoneySupplyPoint{Month: month, M2: float(1000 + float64(i))})
	}
	source.money = many
	board, _, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.MoneySupply) != moneySupplyWindow {
		t.Fatalf("money supply window = %d, want %d", len(board.MoneySupply), moneySupplyWindow)
	}
	// 保留下来的是最近 N 个月，顺序仍为升序。
	if board.MoneySupply[len(board.MoneySupply)-1].Month != monthAt(60) {
		t.Fatalf("latest month = %q, want %q", board.MoneySupply[len(board.MoneySupply)-1].Month, monthAt(60))
	}
	if board.MoneySupply[0].Month != monthAt(60-moneySupplyWindow+1) {
		t.Fatalf("first month = %q", board.MoneySupply[0].Month)
	}
}

func monthAt(offset int) string {
	year := 2022 + (offset-1)/12
	month := (offset-1)%12 + 1
	if month < 10 {
		return formatYearMonth(year, month)
	}
	return formatYearMonth(year, month)
}

func formatYearMonth(year, month int) string {
	digits := []byte("00")
	digits[0] = byte('0' + month/10)
	digits[1] = byte('0' + month%10)
	return itoa(year) + "-" + string(digits)
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	digits := make([]byte, 0, 4)
	for value > 0 {
		digits = append([]byte{byte('0' + value%10)}, digits...)
		value /= 10
	}
	return string(digits)
}

func TestBoardDegradesPerSeriesWithoutFailing(t *testing.T) {
	source := fullSource()
	source.loans = nil
	source.loanErr = errors.New("RPT_ECONOMY_RMB_LOAN timeout")
	board, meta, err := New(source).Board(context.Background())
	if err != nil {
		t.Fatalf("Board should survive one broken series: %v", err)
	}
	if len(board.Loans) != 0 {
		t.Fatalf("loans should be empty, got %d", len(board.Loans))
	}
	if len(board.MoneySupply) != 2 || board.Buffett == nil {
		t.Fatal("other series must still be returned")
	}
	if meta.FallbackReason == "" {
		t.Fatal("failed series must be reported in fallback_reason")
	}
}

func TestBoardReportsFailureWhenEverythingIsBroken(t *testing.T) {
	source := &fakeSource{
		moneyErr: errors.New("down"),
		loanErr:  errors.New("down"),
		lprErr:   errors.New("down"),
		gdpErr:   errors.New("down"),
		capErr:   errors.New("down"),
	}
	if _, _, err := New(source).Board(context.Background()); err == nil {
		t.Fatal("expected error when no series is available")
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
