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

	it('explains every metric with a hover hint (指标解读)', () => {
		const markup = renderToStaticMarkup(<IndexValuationView board={board()} meta={meta} />);
		// 每张摘要卡与表格列头都带 ⓘ 提示
		expect(markup).toContain('metric-hint');
		expect(markup).toContain('指标说明：');
		// 具体解读内容
		for (const text of [
			'无风险利率',
			'市盈率（PE）＝ 指数总市值 ÷ 成分股净利润',
			'市净率（PB）＝ 指数总市值 ÷ 成分股净资产',
			'股息率 ＝ 成分股近 12 个月现金分红 ÷ 指数总市值',
			'股债差 ＝ 股息率 − 10 年期国债收益率',
			'0 分位＝历史最便宜',
			'历史 P20–P80 区间',
			'历史中位数 P50',
		]) {
			expect(markup).toContain(text);
		}
		// 图例也带 title 说明
		expect(markup).toContain('过去大多数时间指标落在这一带');
		expect(markup).toContain('一半时间比它高');
	});

	it('says what a rise and a fall mean for each valuation metric', () => {
		const markup = renderToStaticMarkup(<IndexValuationView board={board()} meta={meta} />);
		for (const text of [
			// 10Y 国债：利率上下
			'上升：无风险利率抬高，股票相对债券的吸引力下降',
			'下降：无风险利率走低，股债差被垫厚',
			// PE / PB / 股息率
			'上升：为同样的盈利付更贵的价',
			'下降：同样的盈利更便宜',
			'上升：市场愿意为每 1 元净资产付更多钱',
			'上升：分红变多或股价跌下来',
			'下降：股价涨得比分红快',
			// 股债差
			'上升（扩大）：分红回报相对国债变厚',
			'下降（收窄甚至转负）：股票相对债券变贵',
			// 分位
			'走高：比过去大多数时间都贵',
			'走低：比过去大多数时间都便宜',
			'走高：股债性价比处在自身历史的偏高水位',
			// 书内大底区与图例
			'跌破区间下限：比书上写的大底还便宜',
			'向上穿出 P80＝转贵',
			'向下跌破 P20＝转便宜',
		]) {
			expect(markup).toContain(text);
		}
	});

	it('puts the hint bubble on metric labels without changing the value text', () => {
		const markup = renderToStaticMarkup(<IndexValuationView board={board()} meta={meta} />);
		// 指标名仍然原样在 <small> 里，ⓘ 是并列的 span，不把文案拼进标签
		expect(markup).toContain('<small>上证50 PE 历史分位');
		expect(markup).toContain('<small>上证50 股息率');
		expect(markup).toContain('<small>10 年期国债收益率');
	});
});
