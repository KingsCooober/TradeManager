import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IndexValuationBoard, SourceMeta } from '../../lib/backend';
import { IndexValuationView } from './IndexValuationView';

const meta: SourceMeta = {
	source: 'danjuan+eastmoney:treasury-yield',
	fetched_at: '2026-12-21T18:03:03+08:00',
	latency_ms: 780,
	stale: false,
	trade_date: '2026-12-18',
};

function series(base: number, spreadBase: number) {
	return Array.from({ length: 24 }, (_, index) => ({
		date: `2026-${String(Math.floor(index / 2) + 1).padStart(2, '0')}-${index % 2 ? '08' : '01'}`,
		pe: base + index * 0.01,
		dividend_yield: 3.34,
		bond_yield: 1.5,
		spread: spreadBase + index * 0.01,
	}));
}

function board(): IndexValuationBoard {
	return {
		bond_yield: 1.5054,
		bond_yield_date: '2026-12-21',
		report_date: '2026-12-18',
		items: [
			{
				code: 'SH000016', name: '上证50', region: 'A股', style: '宽基', trade_date: '2026-12-18', eva_type: 'high',
				pe: 11.88, pb: 1.29, pe_percentile: 89, pb_percentile: 72, dividend_yield: 3.34, roe: 10.83,
				bond_yield: 1.5054, spread: 1.83, spread_percentile: 89, spread_approximate: true,
				book_pe_low: 8.3, book_pe_high: 8.5, series: series(11.8, 1.8),
			},
			{
				code: 'SH000905', name: '中证500', region: 'A股', style: '宽基', trade_date: '2026-12-18',
				pe: 25.77, pb: 1.9, pe_percentile: 49, dividend_yield: 1.84, bond_yield: 1.5054, spread: 0.33,
				series: series(25.7, 0.3),
			},
		],
		meta,
	};
}

describe('IndexValuationView', () => {
	it('renders valuation snapshot, bond yield and spread with honest approximations', () => {
		const markup = renderToStaticMarkup(<IndexValuationView board={board()} meta={meta} />);
		// 快照与股债差
		for (const text of ['上证50', '中证500', '11.88 倍', '1.29 倍', '3.34%', '1.51%', '+1.83 pct', '1.51%']) {
			expect(markup).toContain(text);
		}
		// 恒生/中证红利之类不在数据里就不该出现
		expect(markup).not.toContain('恒生指数');
	});

	it('keeps the book band and 10-year bond provenance visible', () => {
		const markup = renderToStaticMarkup(<IndexValuationView board={board()} meta={meta} />);
		expect(markup).toContain('书内大底区');
		expect(markup).toContain('8.30');
		expect(markup).toContain('8.50（书内大底）');
		// 书里没给中证500 的读数：不画参考线也不编造区段文字
		expect(markup).not.toContain('中证500 的历史大底');
		expect(markup).toContain('中债到期收益率');
		expect(markup).toContain('2026-12-21');
		expect(markup).toContain('2026-12-18');
	});

	it('marks the spread history as a constant-payout approximation', () => {
		const markup = renderToStaticMarkup(<IndexValuationView board={board()} meta={meta} />);
		expect(markup).toContain('恒定派息');
		expect(markup).toContain('不是买卖信号');
		expect(markup).toContain('蛋卷基金周频估值');
	});

	it('renders an explicit empty state instead of a fake board', () => {
		const empty: IndexValuationBoard = { report_date: '2026-12-18', items: [], meta };
		const markup = renderToStaticMarkup(<IndexValuationView board={empty} meta={meta} />);
		expect(markup).toContain('暂无指数估值');
		expect(markup).not.toContain('+0.00 pct');
		// 未加载时不应凭空绘图
		const loading = renderToStaticMarkup(<IndexValuationView board={null} meta={null} />);
		expect(loading).not.toContain('核心指数估值对照');
	});
});
