import { describe, expect, it } from 'vitest';
import { marketOverviewGroups, resolveMarketOverviewView } from './market-overview';

describe('market overview navigation', () => {
	it('uses the approved product names and grouping', () => {
		expect(marketOverviewGroups.map((group) => group.name)).toEqual(['市场总览', '资金结构', '研究信号']);
		expect(marketOverviewGroups.flatMap((group) => group.modules.map((module) => module.name))).toContain('市场核心指数');
		expect(marketOverviewGroups.flatMap((group) => group.modules.map((module) => module.name))).toContain('融资融券余额');
		expect(marketOverviewGroups.flatMap((group) => group.modules.map((module) => module.name))).toContain('龙虎榜');
		expect(marketOverviewGroups.flatMap((group) => group.modules.map((module) => module.name))).not.toContain('全球温度');
		expect(marketOverviewGroups.flatMap((group) => group.modules.every((module) => module.status === 'ready'))).toEqual([true, true, true]);
	});

	it('resolves supported market hashes and falls back to pulse', () => {
		expect(resolveMarketOverviewView('#market/core-indexes')).toBe('core-indexes');
		expect(resolveMarketOverviewView('#market/billboard')).toBe('billboard');
		expect(resolveMarketOverviewView('#market/margin-balance')).toBe('margin-balance');
		expect(resolveMarketOverviewView('#market/global')).toBe('pulse');
		expect(resolveMarketOverviewView('#market/unknown')).toBe('pulse');
	});
});
