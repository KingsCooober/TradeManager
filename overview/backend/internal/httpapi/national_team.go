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

// ETFHolderProvider 是年报前十名持有人（汇金持仓）数据的来源。
// 与订阅数据不同，它是年报口径（每年 3–4 月披露），由内嵌快照提供而不是实时联网。
type ETFHolderProvider interface {
	Holders(context.Context) (foundation.ETFHolderDashboard, foundation.SourceMeta, error)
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

// etfHoldersHandler 返回「国家队 ETF 观察 · 年报持有人」数据。
//
// 与订阅面板不同，这份数据来自年报 §9.2「期末上市基金前十名持有人」，每年 3–4 月披露一次，
// 内嵌在二进制里（不联网），因此缓存用长 TTL 也只是为了让刷新按钮不重复读盘。
func (s *Server) etfHoldersHandler(w http.ResponseWriter, r *http.Request) {
	if s.etfHolders == nil {
		writeError(w, http.StatusServiceUnavailable, "ETF holder provider is unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	data, meta, err := loadMarketOverview(ctx, s.holderSnapshots, "etf-holders", s.etfHolders.Holders)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": data, "meta": meta})
}
