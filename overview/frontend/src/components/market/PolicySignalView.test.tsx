import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PolicySignalBoard, SourceMeta } from '../../lib/backend';
import { PolicySignalView } from './PolicySignalView';

const meta: SourceMeta = { source: 'eastmoney:policy', fetched_at: '2026-12-21T18:32:17+08:00', latency_ms: 280, stale: false, trade_date: '2026-12-21' };

function board(): PolicySignalBoard {
	return {
		events: [
			{ date: '2025-05-20', kind: 'lpr', direction: 'easing', title: '一年期 LPR 下调 10 个基点', detail: '3.1% → 3%', change: -0.1 },
			{ date: '2025-05-15', effective_date: '2025-05-15', kind: 'rrr', direction: 'easing', title: '降准 0.5 个百分点', detail: '大型机构 9.5% → 9%', change: -0.5 },
		],
		cpi: [
			{ month: '2026-10', yoy: 0.7, mom: 0 },
			{ month: '2026-11', yoy: 0.6, mom: -0.2 },
		],
		ppi: [
			{ month: '2026-10', yoy: 5.7 },
			{ month: '2026-11', yoy: 5.3 },
		],
		pmi: [
			{ month: '2026-10', manufacturing: 49.3, non_manufacturing: 49.7 },
			{ month: '2026-11', manufacturing: 49.4, non_manufacturing: 49.7 },
		],
		gdp: [
			{ date: '2026-06', label: '2026年第1-2季度', yoy: 4.7 },
			{ date: '2026-09', label: '2026年第1-3季度', yoy: 4.6 },
		],
		lpr: [
			{ date: '2026-11-20', one_year: 3, five_year: 3.5 },
			{ date: '2026-12-21', one_year: 3, five_year: 3.5 },
		],
		counts: { window_start: '2025-12-21', reserve_cuts: 0, reserve_raises: 0, lpr_cuts: 0, lpr_raises: 0 },
		meta,
	};
}

describe('PolicySignalView', () => {
	it('renders the policy timeline with real events only', () => {
		const markup = renderToStaticMarkup(<PolicySignalView board={board()} meta={meta} />);
		for (const text of ['政策事件时间线', '2025-05-20', '一年期 LPR 下调 10 个基点', '3.1% → 3%', '降准 0.5 个百分点', '存款准备金率', '贷款市场报价利率', '宽松']) {
			expect(markup).toContain(text);
		}
		expect(markup).toContain('不是评级或预测');
	});

	it('reports the 12-month policy counts and the flat stance honestly', () => {
		const markup = renderToStaticMarkup(<PolicySignalView board={board()} meta={meta} />);
		expect(markup).toContain('无明显变化');
		expect(markup).toContain('2025-12-21');
		expect(markup).toContain('降准 0 次');
		expect(markup).toContain('LPR 下调 0 次');
		expect(markup).toContain('最近一次政策变动');
		expect(markup).toContain('2025-05-20');
	});

	it('shows macro readings with the PMI threshold labelled', () => {
		const markup = renderToStaticMarkup(<PolicySignalView board={board()} meta={meta} />);
		for (const text of ['+0.6% / +5.3%', '49.4', '49.7', '+4.6%', '在荣枯线 50 下方', '2026年第1-3季度', '居民消费价格总水平同比', '工业生产者出厂价格指数同比', '季度 GDP 同比']) {
			expect(markup).toContain(text);
		}
		expect(markup).toContain('不生成结论');
	});

	it('renders an explicit empty state when nothing is available', () => {
		const empty: PolicySignalBoard = { counts: { window_start: '', reserve_cuts: 0, reserve_raises: 0, lpr_cuts: 0, lpr_raises: 0 }, meta };
		const markup = renderToStaticMarkup(<PolicySignalView board={empty} meta={meta} />);
		expect(markup).toContain('暂无政策与宏观数据');
		const loading = renderToStaticMarkup(<PolicySignalView board={null} meta={null} />);
		expect(loading).not.toContain('政策事件时间线');
	});

	it('explains every policy metric with a hover hint (指标解读)', () => {
		const markup = renderToStaticMarkup(<PolicySignalView board={board()} meta={meta} />);
		expect(markup).toContain('metric-hint');
		expect(markup).toContain('指标说明：');
		for (const text of [
			'把近 12 个月里降准/降息（宽松）与提准/加息（收紧）的次数放在一起比',
			'存款准备金率：央行要求商业银行按存款比例缴存的准备金',
			'贷款市场报价利率（LPR）',
			'居民消费价格指数同比，衡量居民消费端的价格涨幅',
			'工业生产者出厂价格指数同比，衡量企业出厂端价格',
			'采购经理指数，环比性质的扩散指数',
			'国内生产总值同比，国家统计局季度累计口径',
		]) {
			expect(markup).toContain(text);
		}
		// 事件时间线里的事件类型也带 title 提示
		expect(markup).toContain('title="存款准备金率：央行要求');
	});

	it('says what a rise and a fall mean for each policy metric', () => {
		const markup = renderToStaticMarkup(<PolicySignalView board={board()} meta={meta} />);
		// 升降语义：宽松/收紧计数、CPI、PPI、PMI、GDP 都要写清方向
		for (const text of [
			'宽松次数变多',
			'收紧次数变多',
			'下调（降准）',
			'上调（提准）',
			'LPR 下调',
			'数值上升：消费端物价涨得更快',
			'数值下降：通胀降温',
			'数值上升：上游（资源/原材料）景气改善',
			'数值下降：工业品通缩',
			'数值上升＝制造业比上月更有活力',
			'数值上升：经济增速加快',
			'50 以上＝扩张、50 以下＝收缩',
		]) {
			expect(markup).toContain(text);
		}
	});
});
