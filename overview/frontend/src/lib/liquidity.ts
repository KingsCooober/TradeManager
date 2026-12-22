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

/** 每个指标「是什么 / 怎么读」的一句话解释；挂在页面指标名的 ⓘ 上。 */
export const liquidityHints = {
	m2: 'M2（广义货币）＝ 流通中现金 ＋ 企业活期/定期存款 ＋ 居民储蓄存款 ＋ 其他存款。M2 同比高＝货币总量扩张快。',
	m1: 'M1（狭义货币）＝ 流通中现金 ＋ 企业活期存款等（2025 年起口径按新规调整）。M1 同比反映企业“活钱”的松紧，常被当作活跃度的先行指标。',
	loan: '金融机构口径的人民币贷款当月新增。正数＝当月净增，负数＝当月净减少（如还贷多、投放少）。',
	loanAccumulate: '年初至当月的累计新增，用来消除月度节奏带来的波动。',
	lpr: '贷款市场报价利率：每月 20 日左右报价，1 年期是短期贷款定价基准，5 年期以上与房贷利率挂钩。',
	lprReform: '2019 年 8 月 LPR 形成机制改革后才按月报价，更早的月份没有可比报价。',
	buffett: '巴菲特指数 ＝ 沪深两市总市值 ÷ TTM 名义 GDP。用一国股市总市值与实体经济规模的比例，衡量整体泡沫化程度。',
	buffettTtm: 'TTM 名义 GDP ＝ 最近四个季度现价 GDP 合计（Q4 直接取全年）。总市值取月末口径，两者日期可能不同月。',
	buffettLines: '三条参考线来自书里的原话：总市值超过 GDP 的 120% 要小心、超过 130% 要非常小心、超过 150% 要极其谨慎。只画线，不是买卖信号。',
} as const;

