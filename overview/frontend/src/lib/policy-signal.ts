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
