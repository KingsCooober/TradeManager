package httpapi

import (
	"context"
	"net/http"
	"time"

	"easy-stock/backend/internal/foundation"
)

type ETFSubscriptionProvider interface {
	ETFSubscriptions(context.Context) (foundation.ETFSubscriptionDashboard, foundation.SourceMeta, error)
}

func (s *Server) etfSubscriptionsHandler(w http.ResponseWriter, r *http.Request) {
	if s.etfSubscriptions == nil {
		writeError(w, http.StatusServiceUnavailable, "ETF subscription provider is unavailable")
		return
	}
	// 预算给足：境外快照源要拉 44 个 series 文件（22 只 × 2 年），外加交易所核验
	// 与收盘价补抓。35 秒会在半途截断，表现为「只有十几天数据」而不是报错。
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	data, meta, err := loadMarketOverview(ctx, s.marketSnapshots, "etf-subscriptions", s.etfSubscriptions.ETFSubscriptions)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": data, "meta": meta})
}