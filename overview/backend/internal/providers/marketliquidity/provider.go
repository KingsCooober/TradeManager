// Package marketliquidity 合成「资金面」面板（L2）的数据：
// 货币供应量（M0/M1/M2）、人民币贷款增量、贷款市场报价利率（LPR）与巴菲特指数。
//
// 全部来自东方财富数据中心的宏观报表（见 eastmoney/macro.go 的字段对照），
// 不做任何估算填充：报表里某月缺值，对应字段就是 nil。
//
// 巴菲特指数 = 沪深两市总市值 ÷ 最近四个季度名义 GDP 合计（均亿元，乘 100 得百分比）。
// 书里给的参考线：超过 120% 要小心、超过 130% 要非常小心、超过 150% 要极其谨慎，
// 这里只作为参考线随数据下发，不生成买卖结论。
package marketliquidity

import (
	"context"
	"fmt"
	"math"
	"time"

	"easy-stock/backend/internal/foundation"
)

// Source 是本面板需要的宏观报表能力（测试可替换）。
type Source interface {
	MoneySupplySeries(ctx context.Context) ([]foundation.MoneySupplyPoint, foundation.SourceMeta, error)
	RMBLoanSeries(ctx context.Context) ([]foundation.RMBLoanPoint, foundation.SourceMeta, error)
	LPRSeries(ctx context.Context) ([]foundation.LPRPoint, foundation.SourceMeta, error)
	GDPQuarters(ctx context.Context) ([]foundation.GDPQuarter, foundation.SourceMeta, error)
	StockMarketCapSeries(ctx context.Context) ([]foundation.StockMarketCapPoint, foundation.SourceMeta, error)
}

// 各序列下发给前端的窗口长度（分位与 TTM 计算仍在完整序列上做）。
const (
	moneySupplyWindow    = 36
	loanWindow           = 36
	lprWindow            = 36
	buffettQuarterWindow = 20
)

// 书里给出的巴菲特指数参考线（百分比）。
const (
	buffettCaution     = 120.0
	buffettVeryCaution = 130.0
	buffettExtreme     = 150.0
)

// Provider 聚合资金面数据。
type Provider struct {
	source Source
}

// New 构造 Provider。source 为 nil 时 Board 会报错而不是返回空数据。
func New(source Source) *Provider {
	return &Provider{source: source}
}

// Board 拉取一次资金面板快照。
func (p *Provider) Board(ctx context.Context) (foundation.MarketLiquidityBoard, foundation.SourceMeta, error) {
	if p == nil || p.source == nil {
		return foundation.MarketLiquidityBoard{}, foundation.SourceMeta{}, fmt.Errorf("liquidity source is not configured")
	}
	started := time.Now()
	var board foundation.MarketLiquidityBoard
	var failures []string
	var latestDates []string
	var sourceParts []string

	money, moneyMeta, err := p.source.MoneySupplySeries(ctx)
	if err != nil {
		failures = append(failures, "货币供应量："+err.Error())
	} else if len(money) > 0 {
		sourceParts = append(sourceParts, moneyMeta.Source)
		latestDates = append(latestDates, moneyMeta.TradeDate)
		board.MoneySupply = tail(money, moneySupplyWindow)
	}

	loans, loanMeta, err := p.source.RMBLoanSeries(ctx)
	if err != nil {
		failures = append(failures, "人民币贷款："+err.Error())
	} else if len(loans) > 0 {
		sourceParts = append(sourceParts, loanMeta.Source)
		latestDates = append(latestDates, loanMeta.TradeDate)
		board.Loans = tail(loans, loanWindow)
	}

	lpr, lprMeta, err := p.source.LPRSeries(ctx)
	if err != nil {
		failures = append(failures, "LPR："+err.Error())
	} else if len(lpr) > 0 {
		sourceParts = append(sourceParts, lprMeta.Source)
		latestDates = append(latestDates, lprMeta.TradeDate)
		board.LPR = tail(lpr, lprWindow)
	}

	// 巴菲特指数要用到完整季度 GDP 与市值序列，任一缺失只是没这块，不影响其它面板。
	gdp, gdpMeta, gdpErr := p.source.GDPQuarters(ctx)
	cap, capErr := []foundation.StockMarketCapPoint(nil), error(nil)
	var capMeta foundation.SourceMeta
	if gdpErr == nil {
		cap, capMeta, capErr = p.source.StockMarketCapSeries(ctx)
	}
	switch {
	case gdpErr != nil:
		failures = append(failures, "GDP："+gdpErr.Error())
	case capErr != nil:
		failures = append(failures, "总市值："+capErr.Error())
	default:
		sourceParts = append(sourceParts, gdpMeta.Source+"/"+capMeta.Source)
		if indicator := buildBuffett(gdp, cap); indicator != nil {
			board.Buffett = indicator
			if indicator.CapMonth != "" {
				latestDates = append(latestDates, indicator.CapMonth)
			}
		}
	}

	if len(board.MoneySupply) == 0 && len(board.Loans) == 0 && len(board.LPR) == 0 && board.Buffett == nil {
		return foundation.MarketLiquidityBoard{}, foundation.SourceMeta{}, fmt.Errorf("liquidity board has no usable data: %v", failures)
	}
	meta := foundation.SourceMeta{
		Source: "eastmoney:macro",
		AvailableFields: []string{
			"money_supply", "m1_yoy", "m2_yoy", "rmb_loan", "lpr", "buffett",
		},
		FetchedAt: time.Now(),
		LatencyMS: time.Since(started).Milliseconds(),
		TradeDate: latestOf(latestDates),
	}
	if len(sourceParts) > 0 {
		meta.Source = joinSources(sourceParts)
	}
	if len(failures) > 0 {
		meta.FallbackReason = "部分宏观序列不可用：" + joinFailures(failures)
	}
	next := time.Now().Add(30 * time.Minute)
	meta.NextRefreshAt = &next
	board.Meta = meta
	return board, meta, nil
}

// buildBuffett 用季度 GDP 与月度总市值算出巴菲特指数及其历史分位。
//
// 历史点（可比的同月配对）：季度末月 M 的 TTM 名义 GDP 配 M 月自己的总市值。
// 只要任一侧在该月缺失，那个季度就不出点 —— 不拿上一季度、也不插值。
//
// 头部读数（最新）：最新一个月的总市值 ÷ 最新一期的 TTM GDP。
// 月度市值比季度 GDP 更新，两者日期分别写在 CapMonth / GDPQuarter 里，
// 最新月份与历史最后一个点不同时，会作为「当期」补进曲线尾部。
func buildBuffett(gdp []foundation.GDPQuarter, cap []foundation.StockMarketCapPoint) *foundation.BuffettIndicator {
	if len(gdp) == 0 || len(cap) == 0 {
		return nil
	}
	byQuarter := make(map[string]foundation.GDPQuarter, len(gdp))
	for _, item := range gdp {
		if item.Date != "" && item.Amount != nil {
			byQuarter[item.Date] = item
		}
	}
	capByMonth := make(map[string]float64, len(cap))
	latestCapMonth := ""
	for _, item := range cap {
		if item.Month == "" || item.Total == nil {
			continue
		}
		capByMonth[item.Month] = *item.Total
		if item.Month > latestCapMonth {
			latestCapMonth = item.Month
		}
	}
	if latestCapMonth == "" {
		return nil
	}

	// 季度序列（按月份升序）：记录每个季度的 TTM GDP，供历史点与头部读数共用。
	type quarterTTM struct {
		month string
		label string
		ttm   float64
	}
	quarters := make([]quarterTTM, 0, len(gdp))
	lastTTM := (*quarterTTM)(nil)
	for _, quarter := range gdp {
		if quarter.Amount == nil || len(quarter.Date) < 7 {
			continue
		}
		month := quarter.Date[:7]
		year, quarterMonth, ok := splitYearMonth(month)
		if !ok {
			continue
		}
		ttm := ttmGDP(quarter, year, quarterMonth, byQuarter)
		if ttm == nil || *ttm <= 0 || math.IsNaN(*ttm) || math.IsInf(*ttm, 0) {
			continue
		}
		entry := quarterTTM{month: month, label: quarter.Label, ttm: *ttm}
		quarters = append(quarters, entry)
		if lastTTM == nil || entry.month > lastTTM.month {
			copied := entry
			lastTTM = &copied
		}
	}
	if lastTTM == nil {
		return nil
	}

	points := make([]foundation.BuffettPoint, 0, len(quarters)+1)
	for _, entry := range quarters {
		capValue, ok := capByMonth[entry.month]
		if !ok {
			continue
		}
		if point, ok := buffettPoint(entry.month, capValue, entry.ttm); ok {
			points = append(points, point)
		}
	}
	// 头部读数：最新市值 ÷ 与它同期（不晚于该月）的最新 TTM GDP。
	// 市值数据一旦比 GDP 季度陈旧（latestCapMonth 早于最新季度），
	// 就不能拿陈旧市值配最新 GDP——退回该月能对上的最新季度；仍对不上就不出读数。
	headTTM := lastTTM
	if lastTTM.month > latestCapMonth {
		aligned := (*quarterTTM)(nil)
		for index := range quarters {
			if quarters[index].month > latestCapMonth {
				break
			}
			copied := quarters[index]
			aligned = &copied
		}
		if aligned == nil {
			return nil
		}
		headTTM = aligned
	}
	latestCap := capByMonth[latestCapMonth]
	headline, ok := buffettPoint(latestCapMonth, latestCap, headTTM.ttm)
	if !ok {
		return nil
	}
	// 最新月份晚于历史最后一个季度时，作为当期点补到曲线尾部（同月则复用）。
	if len(points) == 0 || points[len(points)-1].Month < latestCapMonth {
		points = append(points, headline)
	} else {
		points[len(points)-1] = headline
	}

	indicator := &foundation.BuffettIndicator{
		Cap:           headline.Cap,
		GDPTTM:        headline.GDP,
		Ratio:         headline.Ratio,
		CapMonth:      latestCapMonth,
		GDPQuarter:    headTTM.label,
		CautionAt:     floatPointer(buffettCaution),
		VeryCautionAt: floatPointer(buffettVeryCaution),
		ExtremeAt:     floatPointer(buffettExtreme),
	}
	if headline.Ratio != nil {
		if percentile, ok := ratioPercentile(points, *headline.Ratio); ok {
			indicator.Percentile = &percentile
		}
	}
	indicator.Series = tail(points, buffettQuarterWindow)
	return indicator
}

func buffettPoint(month string, capValue float64, gdpValue float64) (foundation.BuffettPoint, bool) {
	if gdpValue <= 0 || capValue <= 0 {
		return foundation.BuffettPoint{}, false
	}
	ratio := capValue / gdpValue * 100
	if math.IsNaN(ratio) || math.IsInf(ratio, 0) {
		return foundation.BuffettPoint{}, false
	}
	capCopy := capValue
	gdpCopy := gdpValue
	ratioCopy := ratio
	return foundation.BuffettPoint{Month: month, Cap: &capCopy, GDP: &gdpCopy, Ratio: &ratioCopy}, true
}

// ttmGDP 计算最近四个季度名义 GDP 合计。
func ttmGDP(current foundation.GDPQuarter, year int, month int, byQuarter map[string]foundation.GDPQuarter) *float64 {
	if current.Amount == nil {
		return nil
	}
	if month == 12 {
		value := *current.Amount
		return &value
	}
	previousYearQ4, okQ4 := byQuarter[fmt.Sprintf("%d-12", year-1)]
	previousYearSame, okSame := byQuarter[fmt.Sprintf("%d-%02d", year-1, month)]
	if !okQ4 || !okSame || previousYearQ4.Amount == nil || previousYearSame.Amount == nil {
		return nil
	}
	value := *current.Amount + *previousYearQ4.Amount - *previousYearSame.Amount
	return &value
}

func splitYearMonth(month string) (int, int, bool) {
	if len(month) < 7 {
		return 0, 0, false
	}
	var year, mm int
	if _, err := fmt.Sscanf(month, "%d-%d", &year, &mm); err != nil {
		return 0, 0, false
	}
	if year <= 0 || mm <= 0 || mm > 12 {
		return 0, 0, false
	}
	return year, mm, true
}

// latestCapAtOrBefore 取不晚于 month 的最近一个月总市值。
func latestCapAtOrBefore(months []string, byMonth map[string]float64, month string) (string, float64, bool) {
	best := ""
	bestValue := 0.0
	for _, candidate := range months {
		if candidate > month {
			break
		}
		if candidate > best {
			best = candidate
			bestValue = byMonth[candidate]
		}
	}
	if best == "" {
		return "", 0, false
	}
	return best, bestValue, true
}

func ratioPercentile(points []foundation.BuffettPoint, current float64) (float64, bool) {
	values := make([]float64, 0, len(points))
	for _, point := range points {
		if point.Ratio != nil {
			values = append(values, *point.Ratio)
		}
	}
	if len(values) < 8 {
		return 0, false
	}
	below := 0
	for _, value := range values {
		if value <= current {
			below++
		}
	}
	return float64(below) * 100 / float64(len(values)), true
}

func tail[T any](items []T, limit int) []T {
	if limit <= 0 || len(items) <= limit {
		return items
	}
	return items[len(items)-limit:]
}

func latestOf(values []string) string {
	latest := ""
	for _, value := range values {
		if value > latest {
			latest = value
		}
	}
	return latest
}

func joinSources(parts []string) string {
	unique := make([]string, 0, len(parts))
	seen := make(map[string]bool, len(parts))
	for _, part := range parts {
		if part == "" || seen[part] {
			continue
		}
		seen[part] = true
		unique = append(unique, part)
	}
	result := ""
	for index, part := range unique {
		if index > 0 {
			result += "+"
		}
		result += part
	}
	return result
}

func joinFailures(failures []string) string {
	result := ""
	for index, item := range failures {
		if index > 0 {
			result += "；"
		}
		result += item
	}
	return result
}

func floatPointer(value float64) *float64 {
	return &value
}
