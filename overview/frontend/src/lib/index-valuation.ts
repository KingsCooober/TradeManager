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

/** 每个指标「是什么 / 数值升降各代表什么」的解释；挂在页面指标名的 ⓘ 上。 */
export const valuationHints = {
	bondYield: '中国 10 年期国债到期收益率（中债口径），常用的「无风险利率」代理。上升：无风险利率抬高，股票相对债券的吸引力下降、估值承压（常见于流动性收紧或增长/通胀预期改善）；下降：无风险利率走低，股债差被垫厚，股票相对债券更便宜、流动性偏松或避险升温。',
	pe: '市盈率（PE）＝ 指数总市值 ÷ 成分股净利润，trailing 口径（含最近四个季度）。上升：为同样的盈利付更贵的价（或盈利下滑而价格没跌），估值变贵；下降：同样的盈利更便宜（或盈利涨得比价格快），估值变便宜。',
	pb: '市净率（PB）＝ 指数总市值 ÷ 成分股净资产。上升：市场愿意为每 1 元净资产付更多钱（预期回报改善或估值变贵）；下降：折价更深。适合银行、周期等重资产行业，轻资产行业参考意义较弱。',
	dividendYield: '股息率 ＝ 成分股近 12 个月现金分红 ÷ 指数总市值。上升：分红变多或股价跌下来，现金回报变厚（常对应便宜）；下降：股价涨得比分红快、或分红被砍，现金回报变薄。只反映已实施的分红，不是预期收益率。',
	spread: '股债差 ＝ 股息率 − 10 年期国债收益率。上升（扩大）：分红回报相对国债变厚，股票相对债券更便宜、性价比更高；下降（收窄甚至转负）：股票相对债券变贵，资金更愿意待在债上。',
	pePercentile: '当前 PE 在历史样本里的排位（0–100）。走高：比过去大多数时间都贵（越接近 100 越极端）；走低：比过去大多数时间都便宜（0 分位＝历史最便宜）；50 附近＝历史中位。只描述相对自己过去的位置，不看绝对值贵不贵。',
	spreadPercentile: '当前股债差在历史序列里的排位。走高：股债性价比处在自身历史的偏高水位（股票更划算）；走低：处在偏低水位（股票相对更贵）。基于恒定派息率近似推算的历史序列，不是买卖信号。',
	bookBand: '书里给出的历史大底 PE 读数区间。PE 落进区间：到了书里说的历史底部区域；跌破区间下限：比书上写的大底还便宜；高于区间上限：已经贵过大底区。仅作对照参考，不是买入信号，也不是预测。',
} as const;

/** 图表图例里各条线分别代表什么（PE 走势 / 股债差面板的提示）。 */
export const valuationLegendHints = {
	main: '当前指标的历史走势曲线（PE 或股债差，取决于上方切换）。曲线上行＝该指标走高（PE 更贵 / 股债差更厚），下行＝走低。',
	band: '历史 P20–P80 区间：落在带内＝历史常态；向上穿出 P80＝转贵（或股债差偏高），向下跌破 P20＝转便宜。过去大多数时间指标落在这一带。',
	median: '历史中位数 P50：当前值在它上方＝比过去一半时间都高，下方＝比过去一半时间都低。一半时间比它高、一半时间比它低。',
	book: '书内历史大底 PE 参考线（只对 PE 模式有意义；切到股债差时不会混进同一根轴）。PE 越靠近或跌破这条线，越接近书里说的历史大底区域。',
} as const;

