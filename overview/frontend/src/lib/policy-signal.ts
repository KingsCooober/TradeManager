// 「政策风向标」面板（L3）的纯计算：事件方向文案、政策松紧计数、宏观读数取值。
import type { PolicyCounts, PolicyEvent } from './backend';

export type PolicyStance = 'easing' | 'tightening' | 'neutral' | 'unknown';

export const eventKindLabels: Record<string, string> = {
	rrr: '存款准备金率',
	lpr: '贷款市场报价利率',
};

export const eventDirectionLabels: Record<string, string> = {
	easing: '宽松',
	tightening: '收紧',
	neutral: '不变',
};

/** 把 12 个月内的政策变动次数归纳成一句话。 */
export function stanceFromCounts(counts: PolicyCounts | null | undefined): PolicyStance {
	if (!counts) return 'unknown';
	const easing = counts.reserve_cuts + counts.lpr_cuts;
	const tightening = counts.reserve_raises + counts.lpr_raises;
	if (easing === 0 && tightening === 0) return 'neutral';
	if (easing > tightening) return 'easing';
	if (tightening > easing) return 'tightening';
	return 'neutral';
}

export const stanceLabels: Record<PolicyStance, string> = {
	easing: '宽松方向',
	tightening: '收紧方向',
	neutral: '无明显变化',
	unknown: '暂不可用',
};

export const stanceNotes: Record<PolicyStance, string> = {
	easing: '窗口内降准 / 降息次数多于收紧次数',
	tightening: '窗口内提准 / 上调次数多于宽松次数',
	neutral: '窗口内没有变动，或宽松与收紧次数相当',
	unknown: '缺少政策事件数据',
};

/** 统计窗口内宽松与收紧的合计次数。 */
export function easingAndTightening(counts: PolicyCounts | null | undefined) {
	if (!counts) return { easing: 0, tightening: 0, total: 0 };
	const easing = counts.reserve_cuts + counts.lpr_cuts;
	const tightening = counts.reserve_raises + counts.lpr_raises;
	return { easing, tightening, total: easing + tightening };
}

/** 只取事件流里某种类型的事件。 */
export function eventsOfKind(events: PolicyEvent[] | null | undefined, kind: string): PolicyEvent[] {
	if (!events) return [];
	return events.filter((event) => event.kind === kind);
}

/** 最新一条某个方向的变动（用于摘要卡文案）。 */
export function latestEventOf(events: PolicyEvent[] | null | undefined, kind: string): PolicyEvent | null {
	if (!events) return null;
	return events.find((event) => event.kind === kind) || null;
}

/** 事件方向对应的色值类名。 */
export function directionTone(direction: string): string {
	if (direction === 'easing') return 'easing';
	if (direction === 'tightening') return 'tightening';
	return 'neutral';
}

/** PMI 的荣枯线判断：50 以上扩张、50 以下收缩。 */
export function pmiTone(value?: number | null): 'above' | 'below' | 'unknown' {
	if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
	if (value > 50) return 'above';
	if (value < 50) return 'below';
	return 'above';
}

export const pmiToneLabels: Record<string, string> = {
	above: '在荣枯线 50 上方',
	below: '在荣枯线 50 下方',
	unknown: '暂无数据',
};

/** 每个指标「是什么 / 数值升降各代表什么」的解释；挂在页面指标名的 ⓘ 上。 */
export const policyHints = {
	stance: '把近 12 个月里降准/降息（宽松）与提准/加息（收紧）的次数放在一起比。宽松次数变多 → 方向转为「宽松」，意味着后面还会有更多流动性投放、利率往下；收紧次数变多 → 方向转为「收紧」，意味着开始收水、利率往上。是事后计数，不是预测。',
	rrr: '存款准备金率：央行要求商业银行按存款比例缴存的准备金。下调（降准）＝ 银行能放贷的钱变多、市场流动性更充足，通常利好股债；上调（提准）＝ 抽走可贷资金，收缩信用。它是最直接的货币宽松/收紧工具。',
	lpr: '贷款市场报价利率（LPR）。下调 ＝ 降息，贷款与房贷成本下降，鼓励借钱、支撑资产价格；上调 ＝ 加息，融资和还贷压力上升，压制需求与股市估值。这里只记录真实发生过的调整，不是预期。',
	counts: '窗口内「降准次数 + LPR 下调次数」与「提准次数 + LPR 上调次数」的合计。宽松次数多＝政策在往松走（宽松方向），收紧次数多＝在往紧走；两边相等或都为 0＝方向不明。同一天两种工具同时变动会各记一次。',
	cpi: '居民消费价格指数同比，衡量居民消费端的价格涨幅。数值上升：消费端物价涨得更快，通胀压力增大，往往迫使央行收紧、压股市估值；数值下降：通胀降温，政策有空间宽松（但持续为负＝通缩，意味着需求和盈利疲弱）。',
	ppi: '工业生产者出厂价格指数同比，衡量企业出厂端价格。数值上升：上游（资源/原材料）景气改善、企业涨价能力变强，通常领先于工业利润回升；数值下降：工业品通缩、企业利润受挤压。与 CPI 的差值反映成本传导压力（PPI 高而 CPI 低＝上游涨价但下游转嫁不出去）。',
	pmi: '采购经理指数，环比性质的扩散指数：数值上升＝制造业比上月更有活力，下降＝比上月收缩。以 50 为荣枯线，50 以上＝扩张、50 以下＝收缩；站上 50 往往意味着景气拐点。',
	gdp: '国内生产总值同比，国家统计局季度累计口径（如“第 1-3 季度”是年初至 Q3 的累计同比）。数值上升：经济增速加快，企业盈利与需求改善，对股市偏正面；数值下降：增长放缓，可能触发更多宽松政策。',
} as const;

