// Package danjuan 只做一件事：读蛋卷基金公开的指数估值接口。
//
// 接口是网页端公开的、不需要登录的两组路径：
//   - /djapi/index_eva/dj                      全部指数估值快照（63 个）
//   - /djapi/index_eva/pe_history/{code}?day=all 单指数 PE 周频历史（2016-12 起）
//   - /djapi/index_eva/pb_history/{code}?day=all 单指数 PB 周频历史
//
// 股息率历史与股债差历史在蛋卷需要登录（result_code 300001），因此这里只取
// 「当前股息率」这一期快照；历史分支由上层按恒定派息率近似，不在这里编造。
package danjuan

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// Client 是蛋卷公开接口的最小客户端。
type Client struct {
	baseURL    string
	httpClient *http.Client
}

// Option 允许测试替换地址与客户端。
type Option func(*Client)

// WithBaseURL 覆盖上游地址（测试用镜像）。
func WithBaseURL(baseURL string) Option {
	return func(c *Client) { c.baseURL = strings.TrimRight(baseURL, "/") }
}

// WithHTTPClient 覆盖底层客户端。
func WithHTTPClient(client *http.Client) Option {
	return func(c *Client) {
		if client != nil {
			c.httpClient = client
		}
	}
}

// NewClient 返回默认指向 danjuanfunds.com 的客户端。
func NewClient(opts ...Option) *Client {
	c := &Client{baseURL: "https://danjuanfunds.com", httpClient: &http.Client{Timeout: 15 * time.Second}}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

// Snapshot 是指数估值快照的一个条目（上游字段名保持原样，含上游自己拼错的 yeild）。
type Snapshot struct {
	Code         string  `json:"index_code"`
	Name         string  `json:"name"`
	PE           float64 `json:"pe"`
	PB           float64 `json:"pb"`
	PEPercentile float64 `json:"pe_percentile"`
	PBPercentile float64 `json:"pb_percentile"`
	ROE          float64 `json:"roe"`
	// Yield 上游拼写为 yeild，单位是小数（0.0334 = 3.34%）。
	Yield     float64 `json:"yeild"`
	EvaType   string  `json:"eva_type"`
	Date      string  `json:"date"`
	Timestamp int64   `json:"ts"`
	BeginAt   int64   `json:"begin_at"`
	BondYield float64 `json:"bond_yeild"`
}

// HistoryPoint 是 PE/PB 周频历史上的一个点。
type HistoryPoint struct {
	Value float64 `json:"-"`
	PE    float64 `json:"pe,omitempty"`
	PB    float64 `json:"pb,omitempty"`
	TS    int64   `json:"ts"`
}

// Time 返回该点的日期（UTC 毫秒时间戳，蛋卷按东八区零点对齐）。
func (p HistoryPoint) Time() time.Time {
	return time.UnixMilli(p.TS)
}

// Snapshots 拉取全部指数估值快照。
func (c *Client) Snapshots(ctx context.Context) ([]Snapshot, string, error) {
	requestURL := c.baseURL + "/djapi/index_eva/dj"
	var payload struct {
		ResultCode int    `json:"result_code"`
		Message    string `json:"message"`
		Data       struct {
			Items []Snapshot `json:"items"`
		} `json:"data"`
	}
	if err := c.getJSON(ctx, requestURL, &payload); err != nil {
		return nil, requestURL, err
	}
	if payload.ResultCode != 0 {
		return nil, requestURL, fmt.Errorf("danjuan result_code=%d %s", payload.ResultCode, payload.Message)
	}
	if len(payload.Data.Items) == 0 {
		return nil, requestURL, fmt.Errorf("danjuan returned no index valuation snapshot")
	}
	return payload.Data.Items, requestURL, nil
}

// PEHistory 拉取单个指数的 PE 周频历史（metric = "pe" 或 "pb"）。
func (c *Client) History(ctx context.Context, code string, metric string) ([]HistoryPoint, string, error) {
	metric = strings.ToLower(strings.TrimSpace(metric))
	if metric != "pe" && metric != "pb" {
		return nil, "", fmt.Errorf("unsupported danjuan history metric %q", metric)
	}
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, "", fmt.Errorf("index code is required")
	}
	requestURL := fmt.Sprintf("%s/djapi/index_eva/%s_history/%s?day=all", c.baseURL, metric, code)
	var payload struct {
		ResultCode int                        `json:"result_code"`
		Message    string                     `json:"message"`
		Data       map[string]json.RawMessage `json:"data"`
	}
	if err := c.getJSON(ctx, requestURL, &payload); err != nil {
		return nil, requestURL, err
	}
	if payload.ResultCode != 0 {
		return nil, requestURL, fmt.Errorf("danjuan result_code=%d %s", payload.ResultCode, payload.Message)
	}
	key := "index_eva_" + metric + "_growths"
	raw, ok := payload.Data[key]
	if !ok {
		return nil, requestURL, fmt.Errorf("danjuan history for %s has no %s", code, key)
	}
	var items []struct {
		PE float64 `json:"pe"`
		PB float64 `json:"pb"`
		TS int64   `json:"ts"`
	}
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, requestURL, err
	}
	points := make([]HistoryPoint, 0, len(items))
	for _, item := range items {
		value := item.PE
		if metric == "pb" {
			value = item.PB
		}
		if value <= 0 || item.TS <= 0 {
			continue
		}
		points = append(points, HistoryPoint{Value: value, PE: item.PE, PB: item.PB, TS: item.TS})
	}
	if len(points) == 0 {
		return nil, requestURL, fmt.Errorf("danjuan history for %s returned no usable points", code)
	}
	return points, requestURL, nil
}

func (c *Client) getJSON(ctx context.Context, requestURL string, target any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL, nil)
	if err != nil {
		return err
	}
	// 蛋卷网页端接口对没有 UA / Referer 的请求直接拒绝。
	req.Header.Set("User-Agent", "Mozilla/5.0 easy-stock/0.1")
	req.Header.Set("Referer", "https://danjuanfunds.com/")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("danjuan http status %d", resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(target)
}
