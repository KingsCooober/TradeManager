import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MarketLiquidityBoard, SourceMeta } from '../../lib/backend';
import { LiquidityView } from './LiquidityView';

const meta: SourceMeta = { source: 'eastmoney:macro', fetched_at: '2026-12-21T18:32:11+08:00', latency_ms: 310, stale: false, trade_date: '2026-12-21' };

function board(): MarketLiquidityBoard {
	return {
		money_supply: [
			{ month: '2026-10', m2: 3590550.61, m2_yoy: 7.1, m1: 1168959.97, m1_yoy: 4.4, m0: 149971.13, m0_yoy: 10.7 },
			{ month: '2026-11', m2: 3610439.85, m2_yoy: 7.1, m1: 1176742.12, m1_yoy: 4.2, m0: 151276.12, m0_yoy: 10.1 },
		],
		loans: [
			{ month: '2026-10', amount: -5846, yoy: -3696.1, accumulate: 109149 },
			{ month: '2026-11', amount: 713, yoy: -82.6, accumulate: 109862 },
		],
		lpr: [
			{ date: '2026-11-20', one_year: 3, five_year: 3.5 },
			{ date: '2026-12-21', one_year: 3, five_year: 3.5 },
		],
		buffett: {
			cap: 1016126.24, gdp_ttm: 1458982.5, ratio: 69.6455, cap_month: '2026-11', gdp_quarter: '2026年第1-3季度', percentile: 78.9,
			caution_at: 120, very_caution_at: 130, extreme_at: 150,
			series: [
				{ month: '2025-12', ratio: 77.1 },
				{ month: '2026-06', ratio: 82.2 },
				{ month: '2026-11', ratio: 69.6455 },
			],
		},
		meta,
	};
}

describe('LiquidityView', () => {
	it('renders money supply, loans, LPR and the Buffett indicator', () => {
		const markup = renderToStaticMarkup(<LiquidityView board={board()} meta={meta} />);
		for (const text of ['M2 同比', '+7.1%', 'M1 同比', '+4.2%', '361.04 万亿', '人民币贷款当月新增', '+713 亿', '10.99 万亿', '3.00% / 3.50%']) {
			expect(markup).toContain(text);
		}
		// 巴菲特指数与三条参考线
		expect(markup).toContain('69.6%');
		expect(markup).toContain('低于 120% 参考线');
		expect(markup).toContain('120%');
		expect(markup).toContain('130%');
		expect(markup).toContain('150%');
		expect(markup).toContain('145.90 万亿');
	});

	it('keeps provenance and the honest caveats visible', () => {
		const markup = renderToStaticMarkup(<LiquidityView board={board()} meta={meta} />);
		expect(markup).toContain('不是买卖信号');
		expect(markup).toContain('不是 M1-M2 剪刀差推算值');
		expect(markup).toContain('2019 年 8 月改革后才有报价');
		expect(markup).toContain('东财宏观报表');
	});

	it('renders an explicit empty state instead of fake zeroes', () => {
		const empty: MarketLiquidityBoard = { meta };
		const markup = renderToStaticMarkup(<LiquidityView board={empty} meta={meta} />);
		expect(markup).toContain('暂无资金面数据');
		expect(markup).not.toContain('+0.0%');
		const loading = renderToStaticMarkup(<LiquidityView board={null} meta={null} />);
		expect(loading).not.toContain('货币供应量同比');
	});

	it('explains every liquidity metric with a hover hint (指标解读)', () => {
		const markup = renderToStaticMarkup(<LiquidityView board={board()} meta={meta} />);
		expect(markup).toContain('metric-hint');
		expect(markup).toContain('指标说明：');
		for (const text of [
			'M2（广义货币）＝ 流通中现金',
			'M1（狭义货币）＝ 流通中现金',
			'金融机构口径的人民币贷款当月新增',
			'贷款市场报价利率：每月 20 日左右报价',
			'巴菲特指数 ＝ 沪深两市总市值 ÷ TTM 名义 GDP',
			'最近四个季度现价 GDP 合计',
			'总市值超过 GDP 的 120% 要小心',
		]) {
			expect(markup).toContain(text);
		}
	});

	it('says what a rise and a fall mean for each liquidity metric', () => {
		const markup = renderToStaticMarkup(<LiquidityView board={board()} meta={meta} />);
		for (const text of [
			// M2 / M1
			'同比上行：货币总量扩张加快',
			'同比下行：扩张放缓',
			'同比上行：企业与居民的「活钱」变多',
			'同比下行：资金在定期化、沉淀',
			// 贷款
			'数值变大（同比多增）：企业和居民借钱扩产',
			'数值变小甚至转负（同比少增）：借钱意愿下降',
			// LPR
			'LPR 下调：贷款和房贷利息变便宜',
			'上调：融资成本抬升，是收紧信号',
			// 巴菲特指数
			'上行：股市涨得比实体经济快',
			'下行：市值相对实体经济收缩',
			'低于 100% 属于便宜区间',
		]) {
			expect(markup).toContain(text);
		}
	});
});
