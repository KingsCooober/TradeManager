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

/** 每个指标「是什么 / 数值升降各代表什么」的解释；挂在页面指标名的 ⓘ 上。 */
export const liquidityHints = {
	m2: 'M2（广义货币）＝ 流通中现金 ＋ 企业活期/定期存款 ＋ 居民储蓄存款 ＋ 其他存款。同比上行：货币总量扩张加快，流动性更宽（常伴降准降息、信贷放量）；同比下行：扩张放缓，钱变「紧」。高增速长期看是股市的资金基础，但也可能是经济偏弱、需要放水的结果。',
	m1: 'M1（狭义货币）＝ 流通中现金 ＋ 企业活期存款等（2025 年起口径按新规调整）。同比上行：企业与居民的「活钱」变多，交易和投资意愿回升（通常领先于盈利改善）；同比下行：资金在定期化、沉淀，企业不愿开工采购，是需求偏弱的信号。M1 增速超过 M2 常见于景气回升期。',
	loan: '金融机构口径的人民币贷款当月新增。数值变大（同比多增）：企业和居民借钱扩产、买房、消费的意愿变强，信用在扩张，利好实体与股市；数值变小甚至转负（同比少增）：借钱意愿下降、需求不足，常是经济偏冷的信号。注意季节性：1 月冲高、4/7/10 月回落属于常态。',
	loanAccumulate: '年初至当月的累计新增，用来消除月度节奏带来的波动。累计同比多增＝整个年度的信用扩张比去年强；少增＝在收缩。',
	lpr: '贷款市场报价利率：每月 20 日左右报价，1 年期是短期贷款定价基准，5 年期以上与房贷利率挂钩。LPR 下调：贷款和房贷利息变便宜，是货币宽松、刺激信贷与地产的基础手段；上调：融资成本抬升，是收紧信号。',
	lprReform: '2019 年 8 月 LPR 形成机制改革后才按月报价，更早的月份没有可比报价。',
	buffett: '巴菲特指数 ＝ 沪深两市总市值 ÷ TTM 名义 GDP，衡量整体泡沫化程度。上行：股市涨得比实体经济快，估值变贵、泡沫风险积累；下行：市值相对实体经济收缩，估值回到更保守的水位。它适合看长期水位，不适合当择时指标。',
	buffettTtm: 'TTM 名义 GDP ＝ 最近四个季度现价 GDP 合计（Q4 直接取全年）。总市值取月末口径，两者日期可能不同月。GDP 上修会让指数变小（分母变大），市值上涨会让指数变大。',
	buffettLines: '三条参考线来自书里的原话：总市值超过 GDP 的 120% 要小心、超过 130% 要非常小心、超过 150% 要极其谨慎；低于 100% 属于便宜区间。只画线，不是买卖信号。',
} as const;

