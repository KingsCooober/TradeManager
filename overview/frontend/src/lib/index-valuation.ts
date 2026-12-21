// 估值 / 股债差面板的纯计算：分位带、档位判定、序列对齐。
// 全部函数不依赖 DOM，便于单测；视图组件只负责画。

export type ValuationLevel = 'low' | 'mid' | 'high' | 'unknown';

export type SpreadPoint = { date: string; spread: number };

export type PercentileBands = { p20: number; p50: number; p80: number };

/** 估值档位：以 PE 历史分位（0-100）划分，低 ≤30、高 ≥70。 */
export function valuationLevel(pePercentile?: number | null): ValuationLevel {
	if (typeof pePercentile !== 'number' || !Number.isFinite(pePercentile)) return 'unknown';
	if (pePercentile <= 30) return 'low';
	if (pePercentile >= 70) return 'high';
	return 'mid';
}

export const valuationLevelLabels: Record<ValuationLevel, string> = {
	low: 'PE 处历史低位',
	mid: 'PE 居中',
	high: 'PE 处历史高位',
	unknown: '分位不可用',
};

/** 股债差分位读数：只描述当前位置，不构成买卖结论。 */
export function spreadPercentileLabel(percentile?: number | null): string {
	if (typeof percentile !== 'number' || !Number.isFinite(percentile)) return '历史分位不可用';
	if (percentile >= 75) return '股债差处历史高位区';
	if (percentile <= 25) return '股债差处历史低位区';
	return '股债差居中';
}

/** 升序分位数（线性插值，与常见四分位口径一致）。空序列返回 null。 */
export function quantile(sorted: number[], q: number): number | null {
	if (!sorted.length) return null;
	if (q <= 0) return sorted[0];
	if (q >= 1) return sorted[sorted.length - 1];
	const position = (sorted.length - 1) * q;
	const lower = Math.floor(position);
	const upper = Math.ceil(position);
	if (lower === upper) return sorted[lower];
	return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/** 取序列里的 P20 / P50 / P80，用于在图上画历史分位带。 */
export function percentileBands(values: number[]): PercentileBands | null {
	const usable = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
	if (usable.length < 12) return null;
	return {
		p20: quantile(usable, 0.2) as number,
		p50: quantile(usable, 0.5) as number,
		p80: quantile(usable, 0.8) as number,
	};
}

/** 取序列里最后一个有效值。 */
export function latestValue(values: Array<number | undefined | null>): number | null {
	for (let index = values.length - 1; index >= 0; index -= 1) {
		const value = values[index];
		if (typeof value === 'number' && Number.isFinite(value)) return value;
	}
	return null;
}

/** 当前值在样本里的分位（0-100，含自身）；样本不足 12 个返回 null。 */
export function rankInSample(values: number[], current: number): number | null {
	const usable = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
	if (usable.length < 12 || !Number.isFinite(current)) return null;
	let below = 0;
	for (const value of usable) if (value <= current) below += 1;
	return below * 100 / usable.length;
}

/** 把当前值落到书里的历史大底 PE 区间上：区间内/低于/高于。 */
export function bookBandPosition(value?: number | null, low?: number | null, high?: number | null): 'inside' | 'below' | 'above' | 'unknown' {
	if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
	if (typeof low !== 'number' || typeof high !== 'number' || !Number.isFinite(low) || !Number.isFinite(high)) return 'unknown';
	const bottom = Math.min(low, high);
	const top = Math.max(low, high);
	if (value < bottom) return 'below';
	if (value > top) return 'above';
	return 'inside';
}
