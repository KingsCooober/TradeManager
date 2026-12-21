package eastmoney

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"time"

	"easy-stock/backend/internal/foundation"
)

// treasuryTenYearColumn 是中债国债到期收益率:10年 在 RMB 收益率报表里的列名。
// 对应关系来自东财中美国债收益率页面的字段表（2年=EMM00588704、5年=EMM00166462、
// 10年=EMM00166466、30年=EMM00166469），这里只用 10 年期。
const treasuryTenYearColumn = "EMM00166466"

// treasuryYieldSinceDate 是取历史序列的起点：蛋卷 PE 历史自 2016-12 起，
// 国债序列比它更长，按同一区间对齐即可，再早的分位也不参与。
const treasuryYieldSinceDate = "2016-12-01"

// treasuryYieldMaxPages 是翻页上限。2016-12 至今约 2700 个自然日 ≈ 6 页（每页 500 条），
// 留 12 页余量；上游若某天加长历史也不会被这段循环悄悄截断。
const treasuryYieldMaxPages = 12

// TreasuryYieldSeries 拉取中国 10 年期国债到期收益率的历史序列（升序）。
//
// 该报表按自然日给行，节假日的收益率列为 null —— 这些行直接跳过，不补值、不前值填充：
// 分位与对齐都只认真实观测到的交易日。
func (c *Client) TreasuryYieldSeries(ctx context.Context) ([]foundation.TreasuryYieldPoint, foundation.SourceMeta, error) {
	endpoint := c.datacenterBaseURL + "/api/data/v1/get"
	start := time.Now()
	pointsByDate := make(map[string]float64, 2900)
	lastRequestURL := ""
	// 按日期倒序拉，某页出现早于 sinceDate 的日期即可停。
	for page := 1; page <= treasuryYieldMaxPages; page++ {
		params := url.Values{}
		params.Set("reportName", "RPTA_WEB_TREASURYYIELD")
		params.Set("columns", "SOLAR_DATE,"+treasuryTenYearColumn)
		params.Set("sortColumns", "SOLAR_DATE")
		params.Set("sortTypes", "-1")
		params.Set("pageNumber", fmt.Sprintf("%d", page))
		params.Set("pageSize", "500")
		params.Set("source", "WEB")
		params.Set("client", "WEB")
		params.Set("filter", fmt.Sprintf("(SOLAR_DATE>='%s')", treasuryYieldSinceDate))
		requestURL := endpoint + "?" + params.Encode()
		lastRequestURL = requestURL
		var payload struct {
			Success bool   `json:"success"`
			Message string `json:"message"`
			Result  struct {
				Pages int `json:"pages"`
				Data  []struct {
					Date  string   `json:"SOLAR_DATE"`
					Yield *float64 `json:"EMM00166466"`
				} `json:"data"`
			} `json:"result"`
		}
		if err := c.getJSONWithRetry(ctx, requestURL, &payload); err != nil {
			return nil, foundation.SourceMeta{}, err
		}
		if !payload.Success {
			message := firstString(payload.Message, "unknown response")
			return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney treasury yield unavailable: %s", message)
		}
		if len(payload.Result.Data) == 0 {
			break
		}
		reachedOlder := false
		for _, raw := range payload.Result.Data {
			tradeDate := strings.TrimSpace(strings.SplitN(raw.Date, " ", 2)[0])
			if tradeDate == "" {
				continue
			}
			if tradeDate < treasuryYieldSinceDate {
				reachedOlder = true
				continue
			}
			if raw.Yield == nil || *raw.Yield <= 0 {
				// 节假日/缺报：跳过，不补 0。
				continue
			}
			pointsByDate[tradeDate] = *raw.Yield
		}
		if reachedOlder || len(payload.Result.Data) < 500 || (payload.Result.Pages > 0 && page >= payload.Result.Pages) {
			break
		}
	}
	if len(pointsByDate) == 0 {
		return nil, foundation.SourceMeta{}, fmt.Errorf("eastmoney returned no treasury yield history")
	}
	dates := make([]string, 0, len(pointsByDate))
	for date := range pointsByDate {
		dates = append(dates, date)
	}
	sort.Strings(dates)
	points := make([]foundation.TreasuryYieldPoint, 0, len(dates))
	for _, date := range dates {
		value := pointsByDate[date]
		points = append(points, foundation.TreasuryYieldPoint{Date: date, TenYear: &value})
	}
	meta := foundation.SourceMeta{
		Source:          "eastmoney:treasury-yield",
		SourceURL:       lastRequestURL,
		AvailableFields: []string{"ten_year", "date"},
		FetchedAt:       time.Now(),
		LatencyMS:       time.Since(start).Milliseconds(),
		TradeDate:       dates[len(dates)-1],
	}
	return points, meta, nil
}
