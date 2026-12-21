package httpapi

import (
	"context"
	"net/http"
	"time"

	"easy-stock/backend/internal/foundation"
)

// marketLiquidityHandler 返回「资金面」面板（L2）数据。
//
// 上游是东财宏观报表（月频/季频），所以用 30 分钟缓存：这些数据一个月才更新一次，
// 短 TTL 只会把上游请求量放大而不带来任何新值。
func (s *Server) marketLiquidityHandler(w http.ResponseWriter, r *http.Request) {
	if s.liquidity == nil {
		writeError(w, http.StatusServiceUnavailable, "liquidity provider is unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	board, meta, err := loadMarketOverview(ctx, s.liquiditySnapshots, "liquidity:board", func(loadCtx context.Context) (foundation.MarketLiquidityBoard, foundation.SourceMeta, error) {
		value, valueMeta, loadErr := s.liquidity.Board(loadCtx)
		return value, valueMeta, loadErr
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	board.Meta = meta
	writeJSON(w, http.StatusOK, map[string]any{"data": board, "meta": meta})
}

// marketPolicySignalHandler 返回「政策风向标」面板（L3）数据。
func (s *Server) marketPolicySignalHandler(w http.ResponseWriter, r *http.Request) {
	if s.policySignal == nil {
		writeError(w, http.StatusServiceUnavailable, "policy signal provider is unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	board, meta, err := loadMarketOverview(ctx, s.policySnapshots, "policy-signal:board", func(loadCtx context.Context) (foundation.PolicySignalBoard, foundation.SourceMeta, error) {
		value, valueMeta, loadErr := s.policySignal.Board(loadCtx)
		return value, valueMeta, loadErr
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	board.Meta = meta
	writeJSON(w, http.StatusOK, map[string]any{"data": board, "meta": meta})
}
