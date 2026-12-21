package indexvaluation

import (
	"context"
	"os"
	"testing"
	"time"

	"easy-stock/backend/internal/providers/danjuan"
	"easy-stock/backend/internal/providers/eastmoney"
)

// 联网验证：用真实蛋卷 + 东财中债数据跑一遍 Board，确认股债差与分位都能出数。
// 与其它 live 测试同一开关（A_STOCK_LIVE_TEST=1），默认跳过。
func TestLiveBoardRealUpstreams(t *testing.T) {
	if os.Getenv("A_STOCK_LIVE_TEST") != "1" {
		t.Skip("set A_STOCK_LIVE_TEST=1 to run live data-source tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	provider := New(danjuan.NewClient(), eastmoney.NewClient())
	board, meta, err := provider.Board(ctx)
	if err != nil {
		t.Fatalf("Board: %v", err)
	}
	if board.BondYield == nil || *board.BondYield <= 0 {
		t.Fatalf("bond yield = %v, want positive", board.BondYield)
	}
	if len(board.Items) == 0 {
		t.Fatalf("items empty; meta=%+v", meta)
	}
	for _, item := range board.Items {
		if item.PE == nil || *item.PE <= 0 {
			t.Errorf("%s: PE = %v", item.Name, item.PE)
		}
		if item.DividendYield == nil || *item.DividendYield <= 0 {
			t.Errorf("%s: dividend yield = %v", item.Name, item.DividendYield)
		}
		// 股债差必须能由股息率与国债收益率复算出来，不允许是别的东西。
		if item.BondYield == nil || item.Spread == nil {
			t.Errorf("%s: bond=%v spread=%v", item.Name, item.BondYield, item.Spread)
			continue
		}
		if delta := *item.DividendYield - *item.BondYield - *item.Spread; delta > 0.0001 || delta < -0.0001 {
			t.Errorf("%s: spread %.4f != yield %.4f - bond %.4f", item.Name, *item.Spread, *item.DividendYield, *item.BondYield)
		}
		if len(item.Series) == 0 {
			t.Errorf("%s: series empty", item.Name)
		}
		if item.SpreadPercentile == nil {
			t.Errorf("%s: spread percentile missing for %d points", item.Name, len(item.Series))
		}
		t.Logf("%-8s pe=%.2f dy=%.2f%% bond=%.3f spread=%.2f pct=%.0f series=%d",
			item.Name, *item.PE, *item.DividendYield, *item.BondYield, *item.Spread, *item.SpreadPercentile, len(item.Series))
	}
}
