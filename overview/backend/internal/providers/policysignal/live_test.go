package policysignal

import (
	"context"
	"os"
	"testing"
	"time"

	"easy-stock/backend/internal/providers/eastmoney"
)

// 联网验证：用真实东财宏观报表跑一遍政策风向标。
// 与其它 live 测试同一开关（A_STOCK_LIVE_TEST=1），默认跳过。
func TestLiveBoardRealPolicySources(t *testing.T) {
	if os.Getenv("A_STOCK_LIVE_TEST") != "1" {
		t.Skip("set A_STOCK_LIVE_TEST=1 to run live data-source tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	board, meta, err := New(eastmoney.NewClient()).Board(ctx)
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.Events) == 0 {
		t.Fatal("events empty")
	}
	if len(board.CPI) == 0 || len(board.PMI) == 0 || len(board.PPI) == 0 || len(board.GDP) == 0 {
		t.Fatalf("macro series missing: cpi=%d ppi=%d pmi=%d gdp=%d", len(board.CPI), len(board.PPI), len(board.PMI), len(board.GDP))
	}
	// 事件时间线必须新→旧，且日期都带完整年月日。
	for index, event := range board.Events {
		if len(event.Date) != 10 {
			t.Errorf("event %d date = %q, want YYYY-MM-DD", index, event.Date)
		}
		if index > 0 && board.Events[index-1].Date < event.Date {
			t.Errorf("events not newest-first at %d", index)
		}
	}
	// 事件必须来自真实变动：降准事件的变动不为 0。
	for _, event := range board.Events {
		if event.Kind == "rrr" && (event.Change == nil || *event.Change == 0) {
			t.Errorf("rrr event without a real change: %+v", event)
		}
		if event.Kind == "lpr" && (event.Change == nil || *event.Change == 0) {
			t.Errorf("lpr event without a real change: %+v", event)
		}
	}
	t.Logf("source=%s trade_date=%s events=%d cpi=%d ppi=%d pmi=%d gdp=%d",
		meta.Source, meta.TradeDate, len(board.Events), len(board.CPI), len(board.PPI), len(board.PMI), len(board.GDP))
	latest := board.Events[0]
	t.Logf("latest event: %s %s %s %s", latest.Date, latest.Kind, latest.Direction, latest.Title)
	t.Logf("counts: %+v", board.Counts)
}
