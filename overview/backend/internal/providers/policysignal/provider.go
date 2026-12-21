// Package policysignal 合成「政策风向标」面板（L3）的数据：
// 降准与 LPR 调整的事件时间线、近 12 个月的政策松紧计数，
// 以及 CPI / PPI / PMI / GDP 这些用来对照政策效果的价格与景气读数。
//
// 事件严格按上游报表的真实变动生成：只有 LPR 报价真的变了才记一条事件，
// 存款准备金率只取报表里列出的历次调整。方向（宽松/收紧）由变动符号决定，
// 不做任何主观评级或预测。
package policysignal

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"easy-stock/backend/internal/foundation"
)

// Source 是本面板需要的数据来源（测试可替换）。
type Source interface {
	LPRSeries(ctx context.Context) ([]foundation.LPRPoint, foundation.SourceMeta, error)
	ReserveRequirementEvents(ctx context.Context) ([]foundation.ReserveRequirementEvent, foundation.SourceMeta, error)
	GDPQuarters(ctx context.Context) ([]foundation.GDPQuarter, foundation.SourceMeta, error)
	CPISeries(ctx context.Context) ([]foundation.CPIReading, foundation.SourceMeta, error)
	PPISeries(ctx context.Context) ([]foundation.PPIReading, foundation.SourceMeta, error)
	PMISeries(ctx context.Context) ([]foundation.PMIReading, foundation.SourceMeta, error)
}

// 事件窗口与展示窗口。
const (
	// eventWindowMonths 是时间线保留的月数（24 个月），计数窗口用 12 个月。
	eventWindowMonths = 24
	countWindowMonths = 12
	// eventLimit 是时间线最多下发的条数（最近 N 条）。
	eventLimit = 40
	// macroWindow 是宏观序列展示的月数。
	macroWindow = 36
	gdpWindow   = 12
	// lprWindow 是 LPR 曲线展示的报价数（月频，约 3 年）。
	lprWindow = 36
)

// Provider 聚合政策信号数据。
type Provider struct {
	source Source
}

// New 构造 Provider。
func New(source Source) *Provider {
	return &Provider{source: source}
}

// Board 拉取一次政策风向标快照。
func (p *Provider) Board(ctx context.Context) (foundation.PolicySignalBoard, foundation.SourceMeta, error) {
	if p == nil || p.source == nil {
		return foundation.PolicySignalBoard{}, foundation.SourceMeta{}, fmt.Errorf("policy signal source is not configured")
	}
	started := time.Now()
	var board foundation.PolicySignalBoard
	var failures []string
	var latestDates []string
	var sources []string

	rrr, rrrMeta, err := p.source.ReserveRequirementEvents(ctx)
	if err != nil {
		failures = append(failures, "存款准备金率："+err.Error())
	} else if len(rrr) > 0 {
		sources = append(sources, rrrMeta.Source)
		latestDates = append(latestDates, latestEventDate(rrr))
	}

	lpr, lprMeta, err := p.source.LPRSeries(ctx)
	if err != nil {
		failures = append(failures, "LPR："+err.Error())
	} else if len(lpr) > 0 {
		sources = append(sources, lprMeta.Source)
		latestDates = append(latestDates, lprMeta.TradeDate)
		board.LPR = tail(lpr, lprWindow)
	}

	if gdp, meta, err := p.source.GDPQuarters(ctx); err != nil {
		failures = append(failures, "GDP："+err.Error())
	} else if len(gdp) > 0 {
		sources = append(sources, meta.Source)
		latestDates = append(latestDates, meta.TradeDate)
		board.GDP = tail(gdp, gdpWindow)
	}
	if cpi, meta, err := p.source.CPISeries(ctx); err != nil {
		failures = append(failures, "CPI："+err.Error())
	} else if len(cpi) > 0 {
		sources = append(sources, meta.Source)
		latestDates = append(latestDates, meta.TradeDate)
		board.CPI = tail(cpi, macroWindow)
	}
	if ppi, meta, err := p.source.PPISeries(ctx); err != nil {
		failures = append(failures, "PPI："+err.Error())
	} else if len(ppi) > 0 {
		sources = append(sources, meta.Source)
		latestDates = append(latestDates, meta.TradeDate)
		board.PPI = tail(ppi, macroWindow)
	}
	if pmi, meta, err := p.source.PMISeries(ctx); err != nil {
		failures = append(failures, "PMI："+err.Error())
	} else if len(pmi) > 0 {
		sources = append(sources, meta.Source)
		latestDates = append(latestDates, meta.TradeDate)
		board.PMI = tail(pmi, macroWindow)
	}

	events := buildEvents(rrr, lpr)
	board.Events = trimEvents(events, eventLimit)
	// 计数窗口以最新事件日期（没有事件则用最新宏观观测）为基准往前推 12 个月。
	anchor := latestDates
	if len(anchor) == 0 {
		anchor = []string{time.Now().In(foundation.AStockLocation).Format("2006-01-02")}
	}
	board.Counts = countPolicyMoves(events, latestDate(anchor))

	if len(board.Events) == 0 && len(board.GDP) == 0 && len(board.CPI) == 0 && len(board.PPI) == 0 && len(board.PMI) == 0 {
		return foundation.PolicySignalBoard{}, foundation.SourceMeta{}, fmt.Errorf("policy signal board has no usable data: %s", strings.Join(failures, "；"))
	}
	meta := foundation.SourceMeta{
		Source: "eastmoney:policy",
		AvailableFields: []string{
			"events", "lpr", "gdp", "cpi", "ppi", "pmi", "policy_counts",
		},
		FetchedAt: time.Now(),
		LatencyMS: time.Since(started).Milliseconds(),
		TradeDate: latestDate(latestDates),
	}
	if len(sources) > 0 {
		meta.Source = strings.Join(uniqueStrings(sources), "+")
	}
	if len(failures) > 0 {
		meta.FallbackReason = "部分政策/宏观序列不可用：" + strings.Join(failures, "；")
	}
	next := time.Now().Add(30 * time.Minute)
	meta.NextRefreshAt = &next
	board.Meta = meta
	return board, meta, nil
}

// buildEvents 把降准事件与 LPR 变动合成一条时间线（新的在前）。
func buildEvents(rrr []foundation.ReserveRequirementEvent, lpr []foundation.LPRPoint) []foundation.PolicyEvent {
	events := make([]foundation.PolicyEvent, 0, len(rrr)+8)
	for _, item := range rrr {
		change := pickChange(item.LargeChange, item.SmallChange)
		if change == nil && item.LargeBefore == nil && item.SmallBefore == nil {
			continue
		}
		date := effectiveDateOf(item)
		if date == "" {
			continue
		}
		title := rrrTitle(change)
		events = append(events, foundation.PolicyEvent{
			Date:          date,
			EffectiveDate: item.EffectiveDate,
			Kind:          "rrr",
			Direction:     directionOf(change),
			Title:         title,
			Detail:        rrrDetail(item),
			Change:        change,
		})
	}
	// LPR：只在报价真的变化时记事件。
	for index := 1; index < len(lpr); index++ {
		previous, current := lpr[index-1], lpr[index]
		events = append(events, lprEvents(previous, current)...)
	}
	sort.SliceStable(events, func(left, right int) bool {
		if events[left].Date == events[right].Date {
			// 同一天：降准排在 LPR 前（主要政策工具优先）。
			return events[left].Kind == "rrr" && events[right].Kind != "rrr"
		}
		return events[left].Date > events[right].Date
	})
	return events
}

func effectiveDateOf(event foundation.ReserveRequirementEvent) string {
	if event.EffectiveDate != "" {
		return event.EffectiveDate
	}
	return event.AnnounceDate
}

func pickChange(large, small *float64) *float64 {
	if large != nil {
		return large
	}
	return small
}

func directionOf(change *float64) string {
	if change == nil {
		return "neutral"
	}
	if *change < 0 {
		return "easing"
	}
	if *change > 0 {
		return "tightening"
	}
	return "neutral"
}

func rrrTitle(change *float64) string {
	if change == nil {
		return "存款准备金率调整"
	}
	magnitude := math.Abs(*change)
	if *change < 0 {
		return fmt.Sprintf("降准 %.2g 个百分点", magnitude)
	}
	if *change > 0 {
		return fmt.Sprintf("提准 %.2g 个百分点", magnitude)
	}
	return "存款准备金率维持"
}

func rrrDetail(event foundation.ReserveRequirementEvent) string {
	parts := make([]string, 0, 3)
	if event.LargeBefore != nil && event.LargeAfter != nil {
		parts = append(parts, fmt.Sprintf("大型机构 %.4g%% → %.4g%%", *event.LargeBefore, *event.LargeAfter))
	}
	if event.SmallBefore != nil && event.SmallAfter != nil {
		parts = append(parts, fmt.Sprintf("中小机构 %.4g%% → %.4g%%", *event.SmallBefore, *event.SmallAfter))
	}
	if event.Note != "" {
		// 央行公告原文很长，时间线里只留开头一段；完整原文不在本面板展示。
		parts = append(parts, truncateRunes(event.Note, 80))
	}
	return strings.Join(parts, " · ")
}

// lprEvents 比较相邻两次报价，生成一条或多条 LPR 变动事件（一年期与五年期可能只动一个）。
func lprEvents(previous, current foundation.LPRPoint) []foundation.PolicyEvent {
	events := make([]foundation.PolicyEvent, 0, 2)
	if previous.OneYear != nil && current.OneYear != nil && *previous.OneYear != *current.OneYear {
		change := *current.OneYear - *previous.OneYear
		events = append(events, foundation.PolicyEvent{
			Date:      current.Date,
			Kind:      "lpr",
			Direction: directionOf(&change),
			Title:     lprTitle("一年期 LPR", change),
			Detail:    fmt.Sprintf("%.4g%% → %.4g%%", *previous.OneYear, *current.OneYear),
			Change:    &change,
		})
	}
	if previous.FiveYear != nil && current.FiveYear != nil && *previous.FiveYear != *current.FiveYear {
		change := *current.FiveYear - *previous.FiveYear
		events = append(events, foundation.PolicyEvent{
			Date:      current.Date,
			Kind:      "lpr",
			Direction: directionOf(&change),
			Title:     lprTitle("五年期以上 LPR", change),
			Detail:    fmt.Sprintf("%.4g%% → %.4g%%", *previous.FiveYear, *current.FiveYear),
			Change:    &change,
		})
	}
	return events
}

func lprTitle(label string, change float64) string {
	if change < 0 {
		return fmt.Sprintf("%s 下调 %g 个基点", label, math.Round(math.Abs(change)*100))
	}
	return fmt.Sprintf("%s 上调 %g 个基点", label, math.Round(change*100))
}

// countPolicyMoves 统计窗口内的宽松/收紧次数（按事件条数，LPR 一年期与五年期分别计一次）。
func countPolicyMoves(events []foundation.PolicyEvent, anchor string) foundation.PolicyCounts {
	counts := foundation.PolicyCounts{}
	if len(anchor) < 10 {
		return counts
	}
	end, err := time.Parse("2006-01-02", anchor)
	if err != nil {
		return counts
	}
	start := end.AddDate(0, -countWindowMonths, 0)
	counts.WindowStart = start.Format("2006-01-02")
	// 窗口上界也用 anchor：比 anchor 更晚的事件（例如生效日尚未到的降准）不计入。
	for _, event := range events {
		if len(event.Date) < 10 || event.Date < counts.WindowStart || event.Date > anchor {
			continue
		}
		switch event.Kind {
		case "rrr":
			if event.Direction == "easing" {
				counts.ReserveCuts++
			} else if event.Direction == "tightening" {
				counts.ReserveRaises++
			}
		case "lpr":
			if event.Direction == "easing" {
				counts.LPRCuts++
			} else if event.Direction == "tightening" {
				counts.LPRRaises++
			}
		}
	}
	return counts
}

// trimEvents 保留最近 limit 条事件（events 已按新→旧排序）。
func trimEvents(events []foundation.PolicyEvent, limit int) []foundation.PolicyEvent {
	if limit <= 0 || len(events) <= limit {
		return events
	}
	return events[:limit]
}

func latestEventDate(events []foundation.ReserveRequirementEvent) string {
	latest := ""
	for _, item := range events {
		date := effectiveDateOf(item)
		if date > latest {
			latest = date
		}
	}
	return latest
}

func latestDate(values []string) string {
	latest := ""
	for _, value := range values {
		if value > latest {
			latest = value
		}
	}
	return latest
}

func uniqueStrings(values []string) []string {
	seen := make(map[string]bool, len(values))
	unique := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		unique = append(unique, value)
	}
	return unique
}

func truncateRunes(text string, limit int) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) <= limit {
		return string(runes)
	}
	return string(runes[:limit]) + "…"
}

func tail[T any](items []T, limit int) []T {
	if limit <= 0 || len(items) <= limit {
		return items
	}
	return items[len(items)-limit:]
}
