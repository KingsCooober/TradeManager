import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ETFHolderDashboard, SourceMeta } from '../../lib/backend';
import { NationalTeamHolderContent } from './NationalTeamHolderPanel';

const meta: SourceMeta = { source: 'fund-annual-report:top10-holder', fetched_at: '2026-12-21T00:00:00Z', latency_ms: 0, stale: false, trade_date: '2025-12-31', next_refresh_at: '2027-03-31T23:59:59+08:00' };

function dashboard(): ETFHolderDashboard {
	return {
		report_period: '2025-12-31',
		generated_at: '2026-12-21T23:30:00+08:00',
		source_name: '基金年度报告「期末上市基金前十名持有人」',
		pool_size: 2,
		huijin_present_count: 1,
		huijin_total_shares: 73_513_073_833,
		huijin_total_amount: 73_513_073_833 * 4.7536,
		items: [
			{
				code: '510300', name: '华泰柏瑞沪深300ETF', index: '沪深300', exchange: 'SSE',
				report_date: '2025-12-31', nav: 4.7536, total_shares: 88_829_587_690,
				top10: [
					{ serial: 1, name: '中央汇金资产管理有限责任公司', shares: 37_858_474_974, percent: 42.62, kind: 'huijin', amount: 37_858_474_974 * 4.7536 },
					{ serial: 2, name: '中央汇金投资有限责任公司', shares: 35_654_598_859, percent: 40.14, kind: 'huijin', amount: 35_654_598_859 * 4.7536 },
					{ serial: 3, name: '太平人寿保险有限公司', shares: 272_999_551, percent: 0.31 },
				],
				huijin_shares: 73_513_073_833, huijin_plan_shares: 0, huijin_total_shares: 73_513_073_833,
				huijin_amount: 73_513_073_833 * 4.7536, huijin_percent: 82.76, huijin_present: true,
			},
			{
				code: '510100', name: '易方达上证50ETF', index: '上证50', exchange: 'SSE',
				report_date: '2025-12-31', nav: 3.0265, total_shares: 15_728_068_300,
				top10: [{ serial: 1, name: '威海银行股份有限公司－快乐享盈系列人民币理财产品', shares: 314_285_102, percent: 19.98 }],
				huijin_shares: 0, huijin_plan_shares: 0, huijin_total_shares: 0, huijin_present: false,
			},
		],
		meta,
	};
}

describe('NationalTeamHolderPanel content', () => {
	it('renders annual report holdings with report period and totals', () => {
		const markup = renderToStaticMarkup(<NationalTeamHolderContent dashboard={dashboard()} />);
		for (const text of ['2025-12-31', '3,494.52 亿', '735.13 亿份', '1 / 2', '华泰柏瑞沪深300ETF', '82.76%', '4.7536']) {
			expect(markup).toContain(text);
		}
		expect(markup).toContain('年报前十大持有人');
	});

	it('keeps funds without 汇金 in top10 visible and honest', () => {
		const markup = renderToStaticMarkup(<NationalTeamHolderContent dashboard={dashboard()} />);
		expect(markup).toContain('易方达上证50ETF');
		expect(markup).toContain('未进前十');
		expect(markup).toContain('未出现在前十大');
		expect(markup).toContain('未上榜不等于 0');
	});

	it('states the top10-only and annual-report caveats', () => {
		const markup = renderToStaticMarkup(<NationalTeamHolderContent dashboard={dashboard()} />);
		expect(markup).toContain('只披露前十大持有人');
		expect(markup).toContain('每年 3–4 月披露');
		expect(markup).toContain('不是买入成本');
	});

	it('shows the data cutoff date on the national-team holding columns', () => {
		const markup = renderToStaticMarkup(<NationalTeamHolderContent dashboard={dashboard()} now={Date.parse('2026-12-21T12:00:00+08:00')} />);
		// 列头带截止日（份额列与市值列各一行小字），报告期卡与合计也带
		expect(markup).toContain('汇金系份额<small>截止 2025-12-31</small>');
		expect(markup).toContain('汇金系市值<small>截止 2025-12-31</small>');
		expect(markup).toContain('数据截止日');
		expect(markup).toContain('数据截止 2025-12-31');
		expect(markup).not.toContain('年报快照已过期');
	});

	it('warns when the snapshot is past its refresh deadline', () => {
		const markup = renderToStaticMarkup(
			<NationalTeamHolderContent dashboard={dashboard()} now={Date.parse('2027-04-02T12:00:00+08:00')} />,
		);
		expect(markup).toContain('年报快照已过期');
		expect(markup).toContain('2027-03-31');
		expect(markup).toContain('market-source-notice stale');
	});

	it('warns when the backend marks the snapshot stale', () => {
		const staleDashboard = { ...dashboard(), meta: { ...meta, stale: true } };
		const markup = renderToStaticMarkup(<NationalTeamHolderContent dashboard={staleDashboard} now={Date.parse('2026-12-21T12:00:00+08:00')} />);
		expect(markup).toContain('缓存快照');
		expect(markup).toContain('market-source-notice stale');
	});

	it('expands only when a row is toggled (static render stays collapsed)', () => {
		const markup = renderToStaticMarkup(<NationalTeamHolderContent dashboard={dashboard()} />);
		// 未展开时不渲染明细行，但汇总里已经有汇金主体名
		expect(markup).not.toContain('太平人寿保险有限公司');
		expect(markup).toContain('汇金公司');
	});
});
