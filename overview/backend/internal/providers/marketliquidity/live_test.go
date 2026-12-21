package marketliquidity

import (
	"context"
	"os"
	"testing"
	"time"

	"easy-stock/backend/internal/providers/eastmoney"
)

// 联网验证：用真实东财宏观报表跑一遍资金面板。
// 与其它 live 测试同一开关（A_STOCK_LIVE_TEST=1），默认跳过。
func TestLiveBoardRealMacroSources(t *testing.T) {
	if os.Getenv("A_STOCK_LIVE_TEST") != "1" {
		t.Skip("set A_STOCK_LIVE_TEST=1 to run live data-source tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	board, meta, err := New(eastmoney.NewClient()).Board(ctx)
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if len(board.MoneySupply) == 0 || len(board.Loans) == 0 || len(board.LPR) == 0 {
		t.Fatalf("missing series: money=%d loans=%d lpr=%d", len(board.MoneySupply), len(board.Loans), len(board.LPR))
	}
	latestMoney := board.MoneySupply[len(board.MoneySupply)-1]
	if latestMoney.M2YoY == nil || latestMoney.M1YoY == nil {
		t.Errorf("latest money supply missing YoY: %+v", latestMoney)
	}
	// 升序必须成立。
	for index := 1; index < len(board.MoneySupply); index++ {
		if board.MoneySupply[index-1].Month >= board.MoneySupply[index].Month {
			t.Errorf("money supply not ascending at %d", index)
		}
	}
	if board.Buffett == nil {
		t.Fatal("buffett indicator missing")
	}
	if board.Buffett.Ratio == nil || *board.Buffett.Ratio <= 0 {
		t.Fatalf("buffett ratio = %v", board.Buffett.Ratio)
	}
	t.Logf("source=%s trade_date=%s money=%d loans=%d lpr=%d buffett=%.2f%% cap=%s gdp=%s",
		meta.Source, meta.TradeDate, len(board.MoneySupply), len(board.Loans), len(board.LPR),
		*board.Buffett.Ratio, board.Buffett.CapMonth, board.Buffett.GDPQuarter)
	t.Logf("latest M2=%.2f亿 yoy=%.1f%% M1 yoy=%.1f%%", *latestMoney.M2, *latestMoney.M2YoY, *latestMoney.M1YoY)
	if board.Buffett.GDPTTM != nil {
		t.Logf("buffett cap=%.2f亿 gdp_ttm=%.2f亿", *board.Buffett.Cap, *board.Buffett.GDPTTM)
	}
}
