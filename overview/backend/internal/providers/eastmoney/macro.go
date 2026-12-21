package eastmoney

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"easy-stock/backend/internal/foundation"
)

// 东财宏观数据（data.eastmoney.com/cjsj）背后的 datacenter 报表。
//
// 每个报表都是「一个月/季度/工作日一行」的固定结构，列名到中文标题的映射
// 取自其网页端脚本里的列定义（已逐项对照确认，不靠字段名猜测）：
//
//	RPT_ECONOMY_CURRENCY_SUPPLY  M2=BASIC_CURRENCY、M1=CURRENCY、M0=FREE_CASH（余额单位：亿元）
//	RPT_ECONOMY_RMB_LOAN         RMB_LOAN=当月新增、RMB_LOAN_ACCUMULATE=累计新增（亿元）
//	RPT_ECONOMY_DEPOSIT_RESERVE  INTEREST_RATE_BB/BA=大型机构调整前/后、INTEREST_RATE_SB/SA=中小型
//	RPTA_WEB_RATE                LPR1Y/LPR5Y=一年期/五年期以上 LPR；RATE_1/RATE_2=同口径基准利率
//	RPT_ECONOMY_GDP              DOMESTICL_PRODUCT_BASE=现价累计总量、SUM_SAME=同比
//	RPT_ECONOMY_CPI              NATIONAL_SAME/YoY、NATIONAL_SEQUENTIAL=环比
//	RPT_ECONOMY_PPI              BASE_SAME=同比
//	RPT_ECONOMY_PMI              MAKE_INDEX=制造业、NMAKE_INDEX=非制造业
//	RPT_ECONOMY_STOCK_STATISTICS TOTAL_MARKE_SH/SZ=沪深月度总市值（亿元）

const macroPageSize = 500

// macroSort 是各报表的排序列。日期列名各不相同：多数是 REPORT_DATE，
// 而 LPR（RPTA_WEB_RATE）只有 TRADE_DATE。
const (
	macroSortReportDate = "REPORT_DATE"
	macroSortTradeDate  = "TRADE_DATE"
)

// macroRow 是 datacenter 每行的通用表示（列名→原始 JSON 值）。
// 用 map 而不是按列建结构体，是为了让同一个分页函数覆盖 9 张结构各异的报表。
type macroRow map[string]any

func (r macroRow) text(column string) string {
	value, ok := r[column]
	if !ok || value == nil {
		return ""
	}
	text, _ := value.(string)
	return strings.TrimSpace(text)
}

func (r macroRow) number(column string) *float64 {
	value, ok := r[column]
	if !ok || value == nil {
		return nil
	}
	switch typed := value.(type) {
	case float64:
		if typed == 0 {
			return nil
		}
		result := typed
		return &result
	case string:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		if err != nil || parsed == 0 {
			return nil
		}
		return &parsed
	default:
		return nil
	}
}

// dateColumn 返回该行里可用的日期（统一取 YYYY-MM-DD 前缀）。
func (r macroRow) date(column string) string {
	text := r.text(column)
	if text == "" {
		return ""
	}
	if len(text) >= 10 {
		return text[:10]
	}
	return text
}

// monthColumn 把日期压成 YYYY-MM。
func (r macroRow) month(column string) string {
	date := r.date(column)
	if len(date) < 7 {
		return ""
	}
	return date[:7]
}

// macroSeries 拉取一张报表的全部分页，按日期升序返回。
func (c *Client) macroSeries(ctx context.Context, reportName string, sortColumn string, filter string) ([]macroRow, string, error) {
	endpoint := c.datacenterBaseURL + "/api/data/v1/get"
	rows := make([]macroRow, 0, macroPageSize)
	lastRequestURL := ""
	for page := 1; page <= 40; page++ {
		params := url.Values{}
		params.Set("reportName", reportName)
		params.Set("columns", "ALL")
		params.Set("sortColumns", sortColumn)
		params.Set("sortTypes", "-1")
		params.Set("pageNumber", fmt.Sprintf("%d", page))
		params.Set("pageSize", fmt.Sprintf("%d", macroPageSize))
		params.Set("source", "WEB")
		params.Set("client", "WEB")
		if filter != "" {
			params.Set("filter", filter)
		}
		requestURL := endpoint + "?" + params.Encode()
		lastRequestURL = requestURL
		var payload struct {
			Success bool   `json:"success"`
			Message string `json:"message"`
			Result  struct {
				Pages int              `json:"pages"`
				Data  []map[string]any `json:"data"`
			} `json:"result"`
		}
		if err := c.getJSONWithRetry(ctx, requestURL, &payload); err != nil {
			return nil, lastRequestURL, err
		}
		if !payload.Success {
			return nil, lastRequestURL, fmt.Errorf("eastmoney %s unavailable: %s", reportName, firstString(payload.Message, "unknown response"))
		}
		for _, raw := range payload.Result.Data {
			rows = append(rows, macroRow(raw))
		}
		if len(payload.Result.Data) < macroPageSize || (payload.Result.Pages > 0 && page >= payload.Result.Pages) {
			break
		}
	}
	if len(rows) == 0 {
		return nil, lastRequestURL, fmt.Errorf("eastmoney %s returned no rows", reportName)
	}
	// 上游按降序给，统一反转为升序（同一天只有一到两行，稳定排序即可）。
	for left, right := 0, len(rows)-1; left < right; left, right = left+1, right-1 {
		rows[left], rows[right] = rows[right], rows[left]
	}
	return rows, lastRequestURL, nil
}

func (c *Client) macroMeta(source string, requestURL string, started time.Time, tradeDate string) foundation.SourceMeta {
	return foundation.SourceMeta{
		Source:    source,
		SourceURL: requestURL,
		FetchedAt: time.Now(),
		LatencyMS: time.Since(started).Milliseconds(),
		TradeDate: tradeDate,
	}
}

// MoneySupplySeries 返回货币供应量月度序列（升序）。
// M2 余额单位亿元；同比为百分比（7.1 = 7.1%）。
func (c *Client) MoneySupplySeries(ctx context.Context) ([]foundation.MoneySupplyPoint, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_CURRENCY_SUPPLY", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.MoneySupplyPoint, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		points = append(points, foundation.MoneySupplyPoint{
			Month: month,
			M2:    row.number("BASIC_CURRENCY"),
			M2YoY: row.number("BASIC_CURRENCY_SAME"),
			M1:    row.number("CURRENCY"),
			M1YoY: row.number("CURRENCY_SAME"),
			M0:    row.number("FREE_CASH"),
			M0YoY: row.number("FREE_CASH_SAME"),
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney money supply returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Month < points[right].Month })
	meta := c.macroMeta("eastmoney:money-supply", requestURL, started, points[len(points)-1].Month)
	meta.AvailableFields = []string{"m0", "m1", "m2", "yoy"}
	return points, meta, nil
}

// RMBLoanSeries 返回人民币贷款月度增量（升序）。
// Amount 是当月新增（亿元），Accumulate 是年内累计（亿元）。
func (c *Client) RMBLoanSeries(ctx context.Context) ([]foundation.RMBLoanPoint, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_RMB_LOAN", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.RMBLoanPoint, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		points = append(points, foundation.RMBLoanPoint{
			Month:      month,
			Amount:     row.number("RMB_LOAN"),
			YoY:        row.number("RMB_LOAN_SAME"),
			Sequential: row.number("RMB_LOAN_SEQUENTIAL"),
			Accumulate: row.number("RMB_LOAN_ACCUMULATE"),
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney RMB loan returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Month < points[right].Month })
	meta := c.macroMeta("eastmoney:rmb-loan", requestURL, started, points[len(points)-1].Month)
	meta.AvailableFields = []string{"amount", "yoy", "accumulate"}
	return points, meta, nil
}

// ReserveRequirementEvents 返回存款准备金率历次调整（升序，按生效日）。
func (c *Client) ReserveRequirementEvents(ctx context.Context) ([]foundation.ReserveRequirementEvent, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_DEPOSIT_RESERVE", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	events := make([]foundation.ReserveRequirementEvent, 0, len(rows))
	for _, row := range rows {
		announce := row.date("REPORT_DATE")
		if announce == "" {
			continue
		}
		event := foundation.ReserveRequirementEvent{
			AnnounceDate:  announce,
			EffectiveDate: firstNonEmptyText(row.date("TRADE_DATE_NEW"), row.date("TRADE_DATE")),
			LargeBefore:   row.number("INTEREST_RATE_BB"),
			LargeAfter:    row.number("INTEREST_RATE_BA"),
			LargeChange:   row.number("CHANGE_RATE_B"),
			SmallBefore:   row.number("INTEREST_RATE_SB"),
			SmallAfter:    row.number("INTEREST_RATE_SA"),
			SmallChange:   row.number("CHANGE_RATE_S"),
			Note:          row.text("REMARK"),
		}
		events = append(events, event)
	}
	if len(events) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney reserve requirement returned no usable rows")
	}
	sort.SliceStable(events, func(left, right int) bool {
		if events[left].EffectiveDate == events[right].EffectiveDate {
			return events[left].AnnounceDate < events[right].AnnounceDate
		}
		return effectiveKey(events[left]) < effectiveKey(events[right])
	})
	last := events[len(events)-1]
	meta := c.macroMeta("eastmoney:reserve-requirement", requestURL, started, effectiveKey(last))
	meta.AvailableFields = []string{"large_change", "small_change", "effective_date"}
	return events, meta, nil
}

func effectiveKey(event foundation.ReserveRequirementEvent) string {
	if event.EffectiveDate != "" {
		return event.EffectiveDate
	}
	return event.AnnounceDate
}

// LPRSeries 返回贷款市场报价利率序列（升序，按月报价）。
// 2019-08 改革后才有 LPR，更早的报表里为 null，这里过滤掉没有一年期报价的行。
func (c *Client) LPRSeries(ctx context.Context) ([]foundation.LPRPoint, foundation.SourceMeta, error) {
	started := time.Now()
	// 2019-08-20 首次报价；起点略往前留一点余量。
	rows, requestURL, err := c.macroSeries(ctx, "RPTA_WEB_RATE", macroSortTradeDate, "(TRADE_DATE>='2019-07-01')")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.LPRPoint, 0, len(rows))
	for _, row := range rows {
		date := row.date("TRADE_DATE")
		if date == "" {
			continue
		}
		point := foundation.LPRPoint{
			Date:              date,
			OneYear:           row.number("LPR1Y"),
			FiveYear:          row.number("LPR5Y"),
			BenchmarkOneYear:  row.number("RATE_1"),
			BenchmarkFiveYear: row.number("RATE_2"),
		}
		if point.OneYear == nil && point.FiveYear == nil {
			continue
		}
		points = append(points, point)
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney LPR returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Date < points[right].Date })
	meta := c.macroMeta("eastmoney:lpr", requestURL, started, points[len(points)-1].Date)
	meta.AvailableFields = []string{"one_year", "five_year"}
	return points, meta, nil
}

// GDPQuarters 返回季度 GDP 序列（升序）。
func (c *Client) GDPQuarters(ctx context.Context) ([]foundation.GDPQuarter, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_GDP", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.GDPQuarter, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		points = append(points, foundation.GDPQuarter{
			Date:   month,
			Label:  row.text("TIME"),
			Amount: row.number("DOMESTICL_PRODUCT_BASE"),
			YoY:    row.number("SUM_SAME"),
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney GDP returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Date < points[right].Date })
	meta := c.macroMeta("eastmoney:gdp", requestURL, started, points[len(points)-1].Date)
	meta.AvailableFields = []string{"amount", "yoy"}
	return points, meta, nil
}

// CPISeries 返回月度 CPI（升序）。
func (c *Client) CPISeries(ctx context.Context) ([]foundation.CPIReading, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_CPI", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.CPIReading, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		points = append(points, foundation.CPIReading{
			Month: month,
			YoY:   row.number("NATIONAL_SAME"),
			MoM:   row.number("NATIONAL_SEQUENTIAL"),
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney CPI returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Month < points[right].Month })
	meta := c.macroMeta("eastmoney:cpi", requestURL, started, points[len(points)-1].Month)
	meta.AvailableFields = []string{"yoy", "mom"}
	return points, meta, nil
}

// PPISeries 返回月度 PPI（升序）。
func (c *Client) PPISeries(ctx context.Context) ([]foundation.PPIReading, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_PPI", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.PPIReading, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		points = append(points, foundation.PPIReading{
			Month: month,
			YoY:   row.number("BASE_SAME"),
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney PPI returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Month < points[right].Month })
	meta := c.macroMeta("eastmoney:ppi", requestURL, started, points[len(points)-1].Month)
	meta.AvailableFields = []string{"yoy"}
	return points, meta, nil
}

// PMISeries 返回月度 PMI（升序）。
func (c *Client) PMISeries(ctx context.Context) ([]foundation.PMIReading, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_PMI", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.PMIReading, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		points = append(points, foundation.PMIReading{
			Month:            month,
			Manufacturing:    row.number("MAKE_INDEX"),
			NonManufacturing: row.number("NMAKE_INDEX"),
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney PMI returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Month < points[right].Month })
	meta := c.macroMeta("eastmoney:pmi", requestURL, started, points[len(points)-1].Month)
	meta.AvailableFields = []string{"manufacturing", "non_manufacturing"}
	return points, meta, nil
}

// StockMarketCapSeries 返回沪深两市月度总市值（升序，亿元）。
// 当月未披露的行（只有指数高低点、没有总市值）会被跳过，不用 0 顶替。
func (c *Client) StockMarketCapSeries(ctx context.Context) ([]foundation.StockMarketCapPoint, foundation.SourceMeta, error) {
	started := time.Now()
	rows, requestURL, err := c.macroSeries(ctx, "RPT_ECONOMY_STOCK_STATISTICS", macroSortReportDate, "")
	if err != nil {
		return nil, foundation.SourceMeta{}, err
	}
	points := make([]foundation.StockMarketCapPoint, 0, len(rows))
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		month := row.month("REPORT_DATE")
		if month == "" || seen[month] {
			continue
		}
		seen[month] = true
		shanghai := row.number("TOTAL_MARKE_SH")
		shenzhen := row.number("TOTAL_MARKE_SZ")
		if shanghai == nil || shenzhen == nil {
			continue
		}
		total := *shanghai + *shenzhen
		points = append(points, foundation.StockMarketCapPoint{
			Month:    month,
			Total:    &total,
			Shanghai: shanghai,
			Shenzhen: shenzhen,
		})
	}
	if len(points) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney stock market cap returned no usable rows")
	}
	sort.SliceStable(points, func(left, right int) bool { return points[left].Month < points[right].Month })
	meta := c.macroMeta("eastmoney:stock-market-cap", requestURL, started, points[len(points)-1].Month)
	meta.AvailableFields = []string{"total", "shanghai", "shenzhen"}
	return points, meta, nil
}

func firstNonEmptyText(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
