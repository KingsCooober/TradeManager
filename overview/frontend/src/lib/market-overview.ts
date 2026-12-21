export type MarketOverviewView =
	| 'pulse'
	| 'core-indexes'
	| 'index-valuation'
	| 'macro-liquidity'
	| 'policy-signal'
	| 'sector-flow'
	| 'national-team'
	| 'industry-momentum'
	| 'industry-flow'
	| 'theme-flow'
	| 'stock-flow'
	| 'margin-balance'
	| 'futures-position'
	| 'billboard'
	| 'announcements'
	| 'institution-reports'
	| 'industry-research'
	| 'theme-library'
	| 'local-reports';

export type MarketOverviewModule = {
	id: MarketOverviewView;
	name: string;
	description: string;
	status: 'ready';
};

export type MarketOverviewGroup = {
	id: 'overview' | 'flow' | 'research';
	name: string;
	modules: MarketOverviewModule[];
};

export const marketOverviewGroups: MarketOverviewGroup[] = [
	{
		id: 'overview',
		name: '市场总览',
		modules: [
			{ id: 'pulse', name: '新闻快讯', description: '市场新闻、题材与数据源状态', status: 'ready' },
			{ id: 'core-indexes', name: '市场核心指数', description: '全球核心指数（A/H/日韩/美欧等）走势与强弱', status: 'ready' },
			{ id: 'index-valuation', name: '估值 / 股债差', description: '核心指数 PE、PB、股息率与 10 年期国债的股债差', status: 'ready' },
			{ id: 'macro-liquidity', name: '资金面', description: 'M0/M1/M2、人民币贷款、LPR 与巴菲特指数', status: 'ready' },
			{ id: 'policy-signal', name: '政策风向标', description: '降准与 LPR 调整时间线、CPI/PPI/PMI/GDP 读数', status: 'ready' },
		],
	},
	{
		id: 'flow',
		name: '资金结构',
		modules: [
			{ id: 'sector-flow', name: '资金流向', description: '板块资金流向趋势研判', status: 'ready' },
			{ id: 'industry-momentum', name: '行业趋势强度', description: '行业多周期趋势强弱与领涨结构', status: 'ready' },
			{ id: 'industry-flow', name: '行业资金', description: '行业资金净流入与持续性', status: 'ready' },
			{ id: 'theme-flow', name: '题材概念', description: '题材概念资金强度与领涨结构', status: 'ready' },
			{ id: 'stock-flow', name: '个股资金流入流出', description: '个股总资金、主力与散户流向排名', status: 'ready' },
			{ id: 'margin-balance', name: '融资融券余额', description: '全市场两融余额与融资、融券趋势', status: 'ready' },
			{ id: 'futures-position', name: '机构多空单', description: '股指期货前20会员多空单共识统计', status: 'ready' },
			{ id: 'national-team', name: '国家队 ETF 观察', description: '宽基ETF净申购与份额核验', status: 'ready' },
			{ id: 'billboard', name: '龙虎榜', description: '机构席位、营业部和上榜原因', status: 'ready' },
		],
	},
	{
		id: 'research',
		name: '研究信号',
		modules: [
			{ id: 'announcements', name: '公告雷达', description: '重要公告分类与影响线索', status: 'ready' },
			{ id: 'institution-reports', name: '机构观点', description: '评级、目标价与观点变化', status: 'ready' },
			{ id: 'industry-research', name: '产业透视', description: '行业景气、产业链与研究证据', status: 'ready' },
			{ id: 'theme-library', name: '题材库', description: '开盘啦题材、产业链与相关标的', status: 'ready' },
			{ id: 'local-reports', name: '行业研报', description: '本地沉淀的机构研报全文检索', status: 'ready' },
		],
	},
];

export const defaultMarketOverviewView: MarketOverviewView = 'pulse';

export function resolveMarketOverviewView(hash: string): MarketOverviewView {
	if (/^#sector-flow(?:[?&]|$)/.test(hash)) return 'sector-flow';
	const candidate = hash.replace(/^#market\/?/, '').split(/[?&]/)[0] as MarketOverviewView;
	return marketOverviewGroups.some((group) => group.modules.some((module) => module.id === candidate))
		? candidate
		: defaultMarketOverviewView;
}

export function findMarketOverviewModule(view: MarketOverviewView): MarketOverviewModule {
	return marketOverviewGroups.flatMap((group) => group.modules).find((module) => module.id === view)
		|| marketOverviewGroups[0].modules[0];
}
