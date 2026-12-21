// 国家队 ETF 年报持有人（前十名持有人里出现的汇金系）的纯计算：
// 份额/金额格式化、占比显示、"未进前十"的口径提示。
import type { ETFHolderDashboard, ETFHolderItem, ETFHolderRow } from './backend';

export const HOLDER_KIND_LABELS: Record<string, string> = {
	huijin: '汇金公司',
	huijin_plan: '汇金资管计划',
};

/** 亿元。用于报告期末持仓金额（份额 × 期末净值）。 */
export function holderAmount(value: number | null | undefined): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	const yi = value / 1e8;
	if (Math.abs(yi) >= 10000) return `${(yi / 10000).toFixed(2)} 万亿`;
	return `${yi.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 亿`;
}

/** 亿份。用于份额。 */
export function holderShares(value: number | null | undefined): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${(value / 1e8).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 亿份`;
}

export function holderPercent(value: number | null | undefined): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value.toFixed(2)}%`;
}

/** 汇金系在前十大里的合计（只算表里出现的，不把"未上榜"当作 0）。 */
export function huijinRows(item: ETFHolderItem | null | undefined): ETFHolderRow[] {
	if (!item) return [];
	return item.top10.filter((row) => row.kind === 'huijin' || row.kind === 'huijin_plan');
}

/** 该 ETF 里汇金系的主体名称（用于行内小字说明）。 */
export function huijinHolderNames(item: ETFHolderItem | null | undefined): string[] {
	return huijinRows(item).map((row) => row.name);
}

/** 按汇金系持仓金额从高到低排序；未上榜的排在最后（金额未知）。 */
export function sortByHuijinAmount(items: ETFHolderItem[]): ETFHolderItem[] {
	return [...items].sort((left, right) => {
		const leftAmount = left.huijin_present ? left.huijin_amount ?? 0 : -1;
		const rightAmount = right.huijin_present ? right.huijin_amount ?? 0 : -1;
		if (rightAmount !== leftAmount) return rightAmount - leftAmount;
		return left.code.localeCompare(right.code);
	});
}

/** 汇总：上榜只数、合计份额、合计金额。 */
export function holderSummary(dashboard: ETFHolderDashboard | null | undefined) {
	if (!dashboard) return { present: 0, pool: 0, shares: 0, amount: 0, missing: 0 };
	const present = dashboard.items.filter((item) => item.huijin_present).length;
	return {
		present,
		pool: dashboard.items.length,
		shares: dashboard.huijin_total_shares,
		amount: dashboard.huijin_total_amount,
		missing: dashboard.items.length - present,
	};
}

export const HOLDER_NOTE = '年报前十名持有人只披露前十大持有人，因此这是"至少持有这么多"的口径；未上榜不等于没有持仓，只是没进前十。金额 = 年末份额 × 年末份额净值，是时点市值，不是买入成本。';
export const HOLDER_CAVEAT_TOP10 = '仅前十大可披露：掉出前十就看不到，未上榜不当作 0。';
export const HOLDER_CAVEAT_STALE = '年报口径，每年 3–4 月披露，数据停在报告期末，不是最新持仓。';
