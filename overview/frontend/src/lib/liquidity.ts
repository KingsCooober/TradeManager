// 「资金面」面板（L2）的纯计算：序列取值、巴菲特指数档位、月度同比格式化。
// 全部不依赖 DOM，便于单测；组件只负责排版。

export type BuffettBand = 'low' | 'mid' | 'caution' | 'very-caution' | 'extreme' | 'unknown';

/** 书里的参考线：>120% 小心、>130% 非常小心、>150% 极其谨慎。 */
export const buffettCaution = 120;
export const buffettVeryCaution = 130;
export const buffettExtreme = 150;

export function buffettBand(ratio?: number | null): BuffettBand {
	if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return 'unknown';
	if (ratio > buffettExtreme) return 'extreme';
	if (ratio > buffettVeryCaution) return 'very-caution';
	if (ratio > buffettCaution) return 'caution';
	return 'low';
}

export const buffettBandLabels: Record<BuffettBand, string> = {
	low: '低于 120% 参考线',
	mid: '区间内',
	caution: '高于 120% 参考线',
	'very-caution': '高于 130% 参考线',
	extreme: '高于 150% 参考线',
	unknown: '暂不可用',
};

/** 最新一个非空值的下标；找不到返回 -1。 */
export function lastIndexWhere<T>(items: T[], predicate: (item: T) => boolean): number {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		if (predicate(items[index])) return index;
	}
	return -1;
}

/** 两个相邻点之间的差分，用于「较上月」之类的对照。 */
export function previousValue<T>(items: T[], valueOf: (item: T) => number | undefined): number | null {
	const index = lastIndexWhere(items, (item) => {
		const value = valueOf(item);
		return typeof value === 'number' && Number.isFinite(value);
	});
	if (index <= 0) return null;
	for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
		const value = valueOf(items[cursor]);
		if (typeof value === 'number' && Number.isFinite(value)) return value;
	}
	return null;
}

export function latestValue<T>(items: T[], valueOf: (item: T) => number | undefined): number | null {
	const index = lastIndexWhere(items, (item) => {
		const value = valueOf(item);
		return typeof value === 'number' && Number.isFinite(value);
	});
	if (index < 0) return null;
	return valueOf(items[index]) as number;
}

export function latestItem<T>(items: T[], predicate: (item: T) => boolean): T | null {
	const index = lastIndexWhere(items, predicate);
	return index < 0 ? null : items[index];
}

/** 同比/环比这类百分比：正负号 + 一位小数。 */
export function formatSignedPercent(value?: number | null): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

/** 利率点值（%）：保留两位。 */
export function formatRate(value?: number | null): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value.toFixed(2)}%`;
}

/** 亿元金额：万亿/亿自动换档。 */
export function formatAmount(value?: number | null): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	const absolute = Math.abs(value);
	if (absolute >= 10000) return `${(value / 10000).toFixed(2)} 万亿`;
	if (absolute >= 1) return `${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 亿`;
	return `${value.toFixed(2)} 亿`;
}

/** 把 YYYY-MM 显示成 YY年MM月 的紧凑写法，用于图表刻度。 */
export function formatMonthLabel(month: string): string {
	const parts = month.split('-');
	if (parts.length < 2) return month;
	return `${parts[0].slice(2)}/${parts[1]}`;
}
