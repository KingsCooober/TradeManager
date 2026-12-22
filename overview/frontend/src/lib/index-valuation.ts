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

/** 每个指标「是什么 / 怎么读」的一句话解释；挂在页面指标名的 ⓘ 上。 */
export const valuationHints = {
	bondYield: '中国 10 年期国债到期收益率（中债口径）。它是「无风险利率」的常用代理：收益率越高，股票相对债券的吸引力越低。',
	pe: '市盈率（PE）＝ 指数总市值 ÷ 成分股净利润，trailing 口径（含最近四个季度）。数值越低，代表市场为每 1 元盈利付的价格越便宜。',
	pb: '市净率（PB）＝ 指数总市值 ÷ 成分股净资产。适合银行、周期等重资产行业；对轻资产行业参考意义较弱。',
	dividendYield: '股息率 ＝ 成分股近 12 个月现金分红 ÷ 指数总市值。它只反映已实施的现金分红，不构成预期收益率。',
	spread: '股债差 ＝ 股息率 − 10 年期国债收益率。数值越大，股票相对债券越便宜（正的越大越偏向股票）。',
	pePercentile: '当前 PE 在历史样本里的排位：0 分位＝历史最便宜，100 分位＝历史最贵。它只描述「相对自己过去的位置」，不判断绝对值贵不贵。',
	spreadPercentile: '当前股债差在历史序列里的排位（基于恒定派息率近似推算的历史序列）。描述的是相对位置，不是买卖信号。',
	bookBand: '书里给出的历史大底 PE 读数区间，仅作对照参考，不是买入信号，也不是预测。',
} as const;

/** 图表图例里各条线分别代表什么（PE 走势 / 股债差面板的提示）。 */
export const valuationLegendHints = {
	main: '当前指标的历史走势曲线（PE 或股债差，取决于上方切换）。',
	band: '历史 P20–P80 区间：过去大多数时间指标落在这一带；带外才属于历史少见的偏高/偏低。',
	median: '历史中位数 P50：一半时间比它高、一半时间比它低。',
	book: '书内历史大底 PE 参考线（只对 PE 模式有意义；切到股债差时不会混进同一根轴）。',
} as const;

