// Package indexvaluation 把两路上游合成「估值 / 股债差」工作台的数据。
//
// 上游 A：蛋卷基金公开估值接口（PE/PB/股息率快照 + PE 周频历史）
// 上游 B：东方财富数据中心的中债国债到期收益率（10 年期）
//
// 股债差 = 指数股息率 − 10 年期国债收益率，单位百分点。
// 上游蛋卷把股息率与 ROE 给成小数（0.0334 = 3.34%），这里统一换成百分点，
// 与国债收益率（本来就是百分点）同一口径，前端不再做二次换算。
//
// 上游不提供股息率历史（需要登录），所以历史分支按「恒定派息」近似：
//
//	yield_t = yield_now × PE_now / PE_t
//
// 这个近似在派息率变化不大时成立，因此每个点都带 SpreadApproximate 标记，
// 主快照上的 Spread（当前值）不是近似值，直接用当期股息率与当期国债收益率相减。
package indexvaluation

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"easy-stock/backend/internal/foundation"
	"easy-stock/backend/internal/providers/danjuan"
)

// ValuationSource 是蛋卷侧需要的能力（测试可替换）。
type ValuationSource interface {
	Snapshots(ctx context.Context) ([]danjuan.Snapshot, string, error)
	History(ctx context.Context, code string, metric string) ([]danjuan.HistoryPoint, string, error)
}

// TreasurySource 是中债 10 年期收益率来源（东财）。
type TreasurySource interface {
	TreasuryYieldSeries(ctx context.Context) ([]foundation.TreasuryYieldPoint, foundation.SourceMeta, error)
}

// Threshold 是书里给的 PE 历史大底区（低估值）参考区间。
type Threshold struct {
	Low  float64
	High float64
}

// Tracked 描述一个要展示的指数。顺序即前端展示顺序。
type Tracked struct {
	Code      string
	Name      string
	Region    string
	Style     string
	Threshold *Threshold
}

// trackedIndexes 是「估值 / 股债差」面板固定跟踪的六个指数。
// 参考区间来自《李大霄投资战略（第三版）》各页给出的历史大底 PE 读数；
// 书里没有给中证500 的读数，这里就不填，宁缺勿造。
var trackedIndexes = []Tracked{
	{Code: "SH000016", Name: "上证50", Region: "A股", Style: "宽基", Threshold: &Threshold{Low: 8.3, High: 8.5}},
	{Code: "SH000300", Name: "沪深300", Region: "A股", Style: "宽基", Threshold: &Threshold{Low: 10.5, High: 12}},
	{Code: "SH000905", Name: "中证500", Region: "A股", Style: "宽基"},
	{Code: "SH000922", Name: "中证红利", Region: "A股", Style: "红利", Threshold: &Threshold{Low: 5.9, High: 6.5}},
	{Code: "SZ399986", Name: "中证银行", Region: "A股", Style: "行业", Threshold: &Threshold{Low: 5, High: 5}},
	{Code: "HKHSI", Name: "恒生指数", Region: "港股", Style: "港股", Threshold: &Threshold{Low: 7.7, High: 8.3}},
}

// seriesTransportLimit 是下发给前端的周频点数上限（约 5 年）。分位统计仍用全历史。
const seriesTransportLimit = 260

// Provider 是聚合后的估值数据来源。
type Provider struct {
	valuation ValuationSource
	treasury  TreasurySource
}

// New 构造 Provider。上游缺失时仍返回可用对象，由 Board 报错而不是 nil 接口。
func New(valuation ValuationSource, treasury TreasurySource) *Provider {
	return &Provider{valuation: valuation, treasury: treasury}
}

// Board 拉取一次完整快照。
func (p *Provider) Board(ctx context.Context) (foundation.IndexValuationBoard, foundation.SourceMeta, error) {
	if p == nil || p.valuation == nil || p.treasury == nil {
		return foundation.IndexValuationBoard{}, foundation.SourceMeta{}, fmt.Errorf("index valuation upstream is not configured")
	}
	started := time.Now()
	snapshots, snapshotURL, err := p.valuation.Snapshots(ctx)
	if err != nil {
		return foundation.IndexValuationBoard{}, foundation.SourceMeta{}, err
	}
	byCode := make(map[string]danjuan.Snapshot, len(snapshots))
	for _, item := range snapshots {
		byCode[strings.ToUpper(strings.TrimSpace(item.Code))] = item
	}

	bondPoints, bondMeta, err := p.treasury.TreasuryYieldSeries(ctx)
	if err != nil {
		return foundation.IndexValuationBoard{}, foundation.SourceMeta{}, err
	}
	if len(bondPoints) == 0 {
		return foundation.IndexValuationBoard{}, foundation.SourceMeta{}, fmt.Errorf("treasury yield series is empty")
	}
	bondLookup := newBondLookup(bondPoints)

	latestBond := bondPoints[len(bondPoints)-1]

	type historyOutcome struct {
		code   string
		points []danjuan.HistoryPoint
		url    string
		err    error
	}
	outcomes := make([]historyOutcome, len(trackedIndexes))
	var pending sync.WaitGroup
	for index, tracked := range trackedIndexes {
		pending.Go(func() {
			points, url, err := p.valuation.History(ctx, tracked.Code, "pe")
			outcomes[index] = historyOutcome{code: tracked.Code, points: points, url: url, err: err}
		})
	}
	pending.Wait()

	items := make([]foundation.IndexValuationItem, 0, len(trackedIndexes))
	var failures []string
	boardDate := ""
	for index, tracked := range trackedIndexes {
		snapshot, present := byCode[strings.ToUpper(tracked.Code)]
		if !present {
			failures = append(failures, tracked.Name+"缺少估值快照")
			continue
		}
		if snapshot.PE <= 0 {
			// 上游 PE 为 0 表示亏损/未计算，不能当作估值。
			failures = append(failures, tracked.Name+"当期 PE 不可用")
			continue
		}
		item := foundation.IndexValuationItem{
			Code:              tracked.Code,
			Name:              tracked.Name,
			Region:            tracked.Region,
			Style:             tracked.Style,
			EvaType:           strings.TrimSpace(snapshot.EvaType),
			TradeDate:         resolveTradeDate(snapshot.Date, snapshot.Timestamp),
			PE:                floatPointer(snapshot.PE),
			PB:                optionalPositive(snapshot.PB),
			PEPercentile:      percentPointer(snapshot.PEPercentile),
			PBPercentile:      percentPointer(snapshot.PBPercentile),
			DividendYield:     fractionToPercent(snapshot.Yield),
			ROE:               fractionToPercent(snapshot.ROE),
			SpreadApproximate: true,
		}
		if tracked.Threshold != nil {
			item.BookPELow = floatPointer(tracked.Threshold.Low)
			item.BookPEHigh = floatPointer(tracked.Threshold.High)
		}
		if item.TradeDate != "" && (boardDate == "" || item.TradeDate > boardDate) {
			boardDate = item.TradeDate
		}
		// 股债差要用与估值同一时点的国债收益率（最近一个 ≤ 估值日的交易日）。
		bondYield := bondLookup.at(item.TradeDate)
		if bondYield != nil {
			item.BondYield = bondYield
			if item.DividendYield != nil {
				spread := *item.DividendYield - *bondYield
				item.Spread = &spread
			}
		}

		outcome := outcomes[index]
		if outcome.err != nil {
			failures = append(failures, tracked.Name+"历史序列不可用："+outcome.err.Error())
			items = append(items, item)
			continue
		}
		series := buildSeries(outcome.points, snapshot.PE, snapshot.Yield*100, bondLookup)
		if item.Spread != nil {
			if percentile, ok := spreadPercentile(series, *item.Spread); ok {
				item.SpreadPercentile = &percentile
			}
		}
		// 分位按全历史算完，下发只带最近若干年：516 个周频点全发给前端没有额外信息量。
		if len(series) > seriesTransportLimit {
			series = series[len(series)-seriesTransportLimit:]
		}
		item.Series = series
		items = append(items, item)
	}
	if len(items) == 0 {
		return foundation.IndexValuationBoard{}, foundation.SourceMeta{}, fmt.Errorf("index valuation board has no usable index: %s", strings.Join(failures, "；"))
	}

	meta := foundation.SourceMeta{
		Source:    "danjuan+eastmoney:treasury-yield",
		SourceURL: snapshotURL,
		AvailableFields: []string{
			"pe", "pb", "pe_percentile", "pb_percentile", "dividend_yield", "roe",
			"valuation_date",
			"bond_yield", "spread", "spread_percentile",
			"series", "book_pe_low", "book_pe_high",
		},
		FetchedAt:    time.Now(),
		LatencyMS:    time.Since(started).Milliseconds(),
		TradeDate:    boardDate,
		SnapshotID:   bondMeta.TradeDate,
		CarryForward: false,
	}
	if len(failures) > 0 {
		meta.FallbackReason = "部分指数估值缺失：" + strings.Join(failures, "；")
	}
	next := time.Now().Add(30 * time.Minute)
	meta.NextRefreshAt = &next

	board := foundation.IndexValuationBoard{
		BondYield:     latestBond.TenYear,
		BondYieldDate: latestBond.Date,
		ReportDate:    boardDate,
		Items:         items,
		Meta:          meta,
	}
	return board, meta, nil
}

// bondLookup 按日期取「最近一个不晚于该日的」10 年期国债收益率。
// 国债报表按自然日给行、节假日为 null，所以只能向前找真实观测。
type bondLookup struct {
	dates  []string
	values []*float64
}

func newBondLookup(points []foundation.TreasuryYieldPoint) *bondLookup {
	lookup := &bondLookup{dates: make([]string, 0, len(points)), values: make([]*float64, 0, len(points))}
	for _, point := range points {
		if point.TenYear == nil {
			continue
		}
		value := *point.TenYear
		lookup.dates = append(lookup.dates, point.Date)
		lookup.values = append(lookup.values, &value)
	}
	return lookup
}

func (l *bondLookup) at(date string) *float64 {
	if l == nil || len(l.dates) == 0 {
		return nil
	}
	if strings.TrimSpace(date) == "" {
		last := l.values[len(l.values)-1]
		return last
	}
	// 找最后一个 ≤ date 的观测；找不到就退回最早一个（历史比指数序列更早时不会发生）。
	index := sort.SearchStrings(l.dates, date)
	if index < len(l.dates) && l.dates[index] == date {
		return l.values[index]
	}
	if index == 0 {
		return l.values[0]
	}
	return l.values[index-1]
}

// buildSeries 把 PE 周频历史展开成带近似股息率与股债差的序列（升序）。
// currentYield 以百分点为单位（3.34 表示 3.34%），与 bondLookup 的值同口径。
func buildSeries(points []danjuan.HistoryPoint, currentPE float64, currentYield float64, bonds *bondLookup) []foundation.IndexValuationPoint {
	sorted := make([]danjuan.HistoryPoint, len(points))
	copy(sorted, points)
	sort.Slice(sorted, func(left, right int) bool { return sorted[left].TS < sorted[right].TS })
	series := make([]foundation.IndexValuationPoint, 0, len(sorted))
	for _, point := range sorted {
		if point.Value <= 0 {
			continue
		}
		date := point.Time().UTC().Add(8 * time.Hour).Format("2006-01-02")
		pe := point.Value
		entry := foundation.IndexValuationPoint{Date: date, PE: &pe}
		if currentYield > 0 && currentPE > 0 {
			// 恒定派息近似：股息率与 PE 成反比。
			yield := currentYield * currentPE / point.Value
			if isFinite(yield) && yield > 0 {
				entry.DividendYield = &yield
				if bond := bonds.at(date); bond != nil {
					spread := yield - *bond
					entry.BondYield = bond
					entry.Spread = &spread
				}
			}
		}
		series = append(series, entry)
	}
	return series
}

// spreadPercentile 返回当前股债差在历史序列中的分位（0-100，含自身）。
func spreadPercentile(series []foundation.IndexValuationPoint, current float64) (float64, bool) {
	values := make([]float64, 0, len(series))
	for _, point := range series {
		if point.Spread != nil {
			values = append(values, *point.Spread)
		}
	}
	if len(values) < 12 {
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

// resolveTradeDate 把上游的 MM-DD + 毫秒时间戳补成完整日期。
func resolveTradeDate(shortDate string, timestamp int64) string {
	if timestamp > 0 {
		return time.UnixMilli(timestamp).UTC().Add(8 * time.Hour).Format("2006-01-02")
	}
	text := strings.TrimSpace(shortDate)
	if parsed, err := time.Parse("01-02", text); err == nil {
		return fmt.Sprintf("%d-%s", time.Now().In(foundation.AStockLocation).Year(), parsed.Format("01-02"))
	}
	return ""
}

func floatPointer(value float64) *float64 {
	if !isFinite(value) {
		return nil
	}
	return &value
}

func optionalPositive(value float64) *float64 {
	if !isFinite(value) || value <= 0 {
		return nil
	}
	return &value
}

// fractionToPercent 把上游的小数比例（0.0334）换成百分点（3.34）。
// 上游把无值写成 0，因此 0 视为缺失而不是 0%。
func fractionToPercent(value float64) *float64 {
	if !isFinite(value) || value <= 0 {
		return nil
	}
	percent := value * 100
	return &percent
}

// percentPointer 把上游 0-1 的分位换成 0-100 的百分位。0 分位也是有效值，不能当缺失。
func percentPointer(value float64) *float64 {
	if !isFinite(value) || value < 0 {
		return nil
	}
	percent := value * 100
	return &percent
}

func isFinite(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}
