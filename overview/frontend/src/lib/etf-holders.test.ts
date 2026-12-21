import { describe, expect, it } from 'vitest';
import type { ETFHolderDashboard, ETFHolderItem } from './backend';
import {
	holderAmount,
	holderPercent,
	holderShares,
	huijinRows,
	huijinHolderNames,
	holderSummary,
	sortByHuijinAmount,
	holderCutoffLabel,
	holderExpiryAt,
	holderSnapshotExpired,
	holderExpiryNotice,
} from './etf-holders';

function item(overrides: Partial<ETFHolderItem> = {}): ETFHolderItem {
	return {
		code: '510300', name: '华泰柏瑞沪深300ETF', index: '沪深300', exchange: 'SSE',
		report_date: '2025-12-31', nav: 4.7536, total_shares: 88_829_587_690,
		top10: [
			{ serial: 1, name: '中央汇金资产管理有限责任公司', shares: 37_858_474_974, percent: 42.62, kind: 'huijin' },
			{ serial: 2, name: '中央汇金投资有限责任公司', shares: 35_654_598_859, percent: 40.14, kind: 'huijin' },
			{ serial: 3, name: '太平人寿保险有限公司', shares: 272_999_551, percent: 0.31 },
		],
		huijin_shares: 73_513_073_833, huijin_plan_shares: 0, huijin_total_shares: 73_513_073_833,
		huijin_amount: 73_513_073_833 * 4.7536, huijin_percent: 82.76, huijin_present: true,
		...overrides,
	};
}

describe('etf holders helpers', () => {
	it('formats shares, amount and percent with the right unit', () => {
		expect(holderShares(73_513_073_833)).toBe('735.13 亿份');
		expect(holderShares(undefined)).toBe('--');
		expect(holderAmount(73_513_073_833 * 4.7536)).toBe('3,494.52 亿');
		expect(holderAmount(1_529_448_000_000)).toBe('1.53 万亿');
		expect(holderAmount(null)).toBe('--');
		expect(holderPercent(82.756)).toBe('82.76%');
		expect(holderPercent(undefined)).toBe('--');
	});

	it('only counts rows classified as 汇金 or 汇金资管计划', () => {
		const rows = huijinRows(item());
		expect(rows).toHaveLength(2);
		expect(huijinHolderNames(item())).toEqual(['中央汇金资产管理有限责任公司', '中央汇金投资有限责任公司']);
	});

	it('does not treat a fund without 汇金 in top10 as holding zero', () => {
		const without = item({
			code: '510100', name: '易方达上证50ETF',
			top10: [{ serial: 1, name: '威海银行股份有限公司－快乐享盈系列人民币理财产品', shares: 314_285_102, percent: 19.98 }],
			huijin_shares: 0, huijin_plan_shares: 0, huijin_total_shares: 0,
			huijin_amount: undefined, huijin_percent: undefined, huijin_present: false,
		});
		expect(huijinRows(without)).toEqual([]);
		expect(sortByHuijinAmount([without, item()])[0].code).toBe('510300');
		// 未上榜的排在最后，不按 0 金额排
		expect(sortByHuijinAmount([without, item()])[1].code).toBe('510100');
	});

	it('reports summary counts including funds missing from top10', () => {
		const dashboard: ETFHolderDashboard = {
			report_period: '2025-12-31', pool_size: 22, huijin_present_count: 1,
			huijin_total_shares: 73_513_073_833, huijin_total_amount: 3.49e11,
			items: [item(), item({ code: '510100', huijin_present: false, huijin_total_shares: 0, huijin_amount: undefined })],
			meta: { source: 'fund-annual-report:top10-holder', fetched_at: '2026-12-21T00:00:00Z', latency_ms: 0, stale: false },
		};
		const summary = holderSummary(dashboard);
		expect(summary.present).toBe(1);
		expect(summary.pool).toBe(2);
		expect(summary.missing).toBe(1);
		expect(summary.shares).toBe(73_513_073_833);
		expect(holderSummary(null)).toEqual({ present: 0, pool: 0, shares: 0, amount: 0, missing: 0 });
	});

	it('labels the column with the snapshot cutoff date', () => {
		expect(holderCutoffLabel('2025-12-31')).toBe('截止 2025-12-31');
		expect(holderCutoffLabel(undefined)).toBe('截止日未知');
	});

	it('treats a snapshot as expired after the next annual disclosure deadline', () => {
		// 停在 2025 年度报告，最迟 2027-03-31 应换成 2026 年度报告；用 Y 年报告 → Y+2-03-31 兜底。
		expect(holderExpiryAt({}, '2025-12-31')).toBe('2027-03-31T23:59:59+08:00');
		// 后端给了 next_refresh_at 就以它为准。
		expect(holderExpiryAt({ next_refresh_at: '2027-04-30T00:00:00+08:00' }, '2025-12-31')).toBe('2027-04-30T00:00:00+08:00');
		const before = Date.parse('2027-03-31T23:00:00+08:00');
		const after = Date.parse('2027-04-01T00:00:01+08:00');
		expect(holderSnapshotExpired({}, '2025-12-31', before)).toBe(false);
		expect(holderSnapshotExpired({}, '2025-12-31', after)).toBe(true);
		expect(holderSnapshotExpired({ next_refresh_at: '2027-04-30T00:00:00+08:00' }, '2025-12-31', after)).toBe(false);
	});

	it('stays quiet when fresh and warns on expiry or cached snapshot', () => {
		const fresh = Date.parse('2026-12-21T12:00:00+08:00');
		const expired = Date.parse('2027-04-02T12:00:00+08:00');
		expect(holderExpiryNotice({ stale: false }, '2025-12-31', fresh)).toBe('');
		const late = holderExpiryNotice({ stale: false }, '2025-12-31', expired);
		expect(late).toContain('年报快照已过期');
		expect(late).toContain('2027-03-31');
		expect(late).toContain('2025-12-31');
		expect(late).toContain('不是最新持仓');
		const cached = holderExpiryNotice({ stale: true }, '2025-12-31', fresh);
		expect(cached).toContain('缓存快照');
		expect(cached).toContain('2025-12-31');
	});
});
