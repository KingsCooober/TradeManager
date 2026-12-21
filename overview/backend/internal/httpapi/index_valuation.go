package httpapi

import (
	"context"
	"net/http"
	"time"

	"easy-stock/backend/internal/foundation"
)

// marketIndexValuationHandler 返回「估值 / 股债差」面板数据。
//
// 上游是两类低频数据（蛋卷周频估值 + 中债日频 10 年期国债收益率），
// 因此单独用 20 分钟的缓存，不复用行情快照那块 45 秒的 TTL——
// 45 秒一刷会把两个上游的请求量放大 30 倍而拿不到任何新值。
func (s *Server) marketIndexValuationHandler(w http.ResponseWriter, r *http.Request) {
	if s.indexValuation == nil {
		writeError(w, http.StatusServiceUnavailable, "index valuation provider is unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	board, meta, err := loadMarketOverview(ctx, s.valuationSnapshots, "index-valuation:board", func(loadCtx context.Context) (foundation.IndexValuationBoard, foundation.SourceMeta, error) {
		value, valueMeta, loadErr := s.indexValuation.Board(loadCtx)
		return value, valueMeta, loadErr
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	board.Meta = meta
	writeJSON(w, http.StatusOK, map[string]any{"data": board, "meta": meta})
}
