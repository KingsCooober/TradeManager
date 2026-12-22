import { AlertTriangle, Gavel, LineChart, Percent, TrendingDown, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import type {
	CPIReading,
	GDPQuarter,
	PMIReading,
	PPIReading,
	PolicyEvent,
	PolicySignalBoard,
	SourceMeta,
} from '../../lib/backend';
import {
	directionTone,
	easingAndTightening,
	eventDirectionLabels,
	eventKindLabels,
	latestEventOf,
	pmiTone,
	pmiToneLabels,
	policyHints,
	stanceFromCounts,
	stanceLabels,
	stanceNotes,
} from '../../lib/policy-signal';
import { formatSignedPercent } from '../../lib/liquidity';
import { MetricHint } from './MetricHint';
import { SourceNotice } from './MarketDataViews';
import './policy-signal.css';

type Props = { board: PolicySignalBoard | null; meta: SourceMeta | null };

/** 政策风向标：政策事件时间线 + 政策松紧计数 + CPI/PPI/PMI/GDP 读数。 */
export function PolicySignalView({ board, meta }: Props) {
	const events = board?.events || [];
	const cpi = board?.cpi || [];
	const ppi = board?.ppi || [];
	const pmi = board?.pmi || [];
	const gdp = board?.gdp || [];
	const counts = board?.counts || null;
	const stance = stanceFromCounts(counts);
	const totals = easingAndTightening(counts);
	const latestCPI = lastWith(cpi, (item) => typeof item.yoy === 'number');
	const latestPPI = lastWith(ppi, (item) => typeof item.yoy === 'number');
	const latestPMI = lastWith(pmi, (item) => typeof item.manufacturing === 'number');
	const latestGDP = lastWith(gdp, (item) => typeof item.yoy === 'number');
	const latestRRR = latestEventOf(events, 'rrr');
	const latestLPR = latestEventOf(events, 'lpr');
	const hasAny = events.length > 0 || cpi.length > 0 || ppi.length > 0 || pmi.length > 0 || gdp.length > 0;
	return <div className="market-data-view policy-signal-view">
		<SourceNotice meta={meta} />
		{!board || !hasAny
			? <div className="market-module-empty"><AlertTriangle size={22} /><strong>暂无政策与宏观数据</strong><span>降准 / LPR 事件或 CPI、PPI、PMI、GDP 序列暂不可用，请稍后刷新。</span></div>
			: <>
				<section className="market-flow-summary policy-summary">
					<SummaryCard icon={<Gavel size={17} />} label={`政策方向（近 12 个月）`} value={stanceLabels[stance]} detail={`${stanceNotes[stance]}${counts?.window_start ? ` · 自 ${counts.window_start}` : ''}`} tone={`stance-${stance}`} hint={policyHints.stance} />
					<SummaryCard icon={<TrendingDown size={17} />} label="降准 / 降息次数" value={String(totals.easing)} detail={`降准 ${counts?.reserve_cuts ?? 0} 次 · LPR 下调 ${counts?.lpr_cuts ?? 0} 次`} hint={policyHints.counts} />
					<SummaryCard icon={<TrendingUp size={17} />} label="提准 / 加息次数" value={String(totals.tightening)} detail={`提准 ${counts?.reserve_raises ?? 0} 次 · LPR 上调 ${counts?.lpr_raises ?? 0} 次`} hint={policyHints.counts} />
					<SummaryCard icon={<Percent size={17} />} label="CPI / PPI 同比" value={`${formatSignedPercent(latestCPI?.yoy)} / ${formatSignedPercent(latestPPI?.yoy)}`} detail={`${latestCPI?.month || '--'} · 国家统计局口径`} hint={policyHints.cpi} />
				</section>

				<section className="market-flow-summary policy-macro-summary">
					<SummaryCard icon={<LineChart size={17} />} label="GDP 同比" value={formatSignedPercent(latestGDP?.yoy)} detail={latestGDP ? `${latestGDP.label || latestGDP.date}` : '等待数据'} hint={policyHints.gdp} />
					<SummaryCard icon={<LineChart size={17} />} label="制造业 PMI" value={latestPMI?.manufacturing != null ? latestPMI.manufacturing.toFixed(1) : '--'} detail={`${latestPMI?.month || '--'} · ${pmiToneLabels[pmiTone(latestPMI?.manufacturing)]}`} hint={policyHints.pmi} />
					<SummaryCard icon={<LineChart size={17} />} label="非制造业 PMI" value={latestPMI?.non_manufacturing != null ? latestPMI.non_manufacturing.toFixed(1) : '--'} detail={`${latestPMI?.month || '--'} · ${pmiToneLabels[pmiTone(latestPMI?.non_manufacturing)]}`} hint={policyHints.pmi} />
					<SummaryCard icon={<Gavel size={17} />} label="最近一次政策变动" value={latestLPR?.date || latestRRR?.date || '--'} detail={latestLPR ? `${eventKindLabels.lpr} · ${latestLPR.title}` : latestRRR ? `${eventKindLabels.rrr} · ${latestRRR.title}` : '窗口内无变动'} hint={policyHints.lpr} />
				</section>

				<PolicyTimeline events={events} />

				<section className="policy-macro-grid">
					<CPIChart points={cpi} />
					<PPIChart points={ppi} />
					<PMIChart points={pmi} />
					<GDPChart points={gdp} />
				</section>
			</>}
	</div>;
}

function SummaryCard({ icon, label, value, detail, tone = '', hint }: { icon: ReactNode; label: string; value: string; detail: string; tone?: string; hint?: string }) {
	return <article><i>{icon}</i><span><small>{label}{hint && <MetricHint text={hint} />}</small><strong className={tone}>{value}</strong><em>{detail}</em></span></article>;
}

/** 政策事件时间线：新→旧，按工具类型染色。 */
function PolicyTimeline({ events }: { events: PolicyEvent[] }) {
	if (!events.length) return <section className="market-margin-panel policy-timeline-panel">
		<header><div><span>POLICY TIMELINE</span><h3>政策事件时间线</h3></div></header>
		<div className="market-module-empty"><AlertTriangle size={20} /><strong>附近窗口没有政策变动</strong><span>降准与 LPR 调整均只在真实变动时记一条事件。</span></div>
	</section>;
	return <section className="market-margin-panel policy-timeline-panel">
		<header>
			<div>
				<span>POLICY TIMELINE</span>
				<h3>政策事件时间线</h3>
			</div>
			<small title={policyHints.counts}>只记录真实发生的调整：存款准备金率调整与 LPR 报价变动</small>
		</header>
		<div className="policy-timeline" role="list">
			{events.map((event, index) => <article className={`policy-event tone-${directionTone(event.direction)}`} role="listitem" key={`${event.date}-${event.kind}-${index}`}>
				<time>{event.date}{event.effective_date && event.effective_date !== event.date ? `（${event.effective_date} 生效）` : ''}</time>
				<span className="policy-event-kind" title={event.kind === 'rrr' ? policyHints.rrr : policyHints.lpr}>{eventKindLabels[event.kind] || event.kind}</span>
				<div>
					<strong>{event.title}</strong>
					{event.detail && <small>{event.detail}</small>}
				</div>
				<em>{eventDirectionLabels[event.direction] || event.direction}</em>
			</article>)}
		</div>
		<footer>方向由变动符号决定（下调 = 宽松、上调 = 收紧），不是评级或预测；同一天的降准与 LPR 会各记一条。</footer>
	</section>;
}

/** 通用柱状图：用于 CPI / PPI / GDP 同比（可为负）。 */
function SignedBarChart({ points, valueOf, labelOf, aria, unit = '%' }: {
	points: Array<{ key: string; label: string }>;
	valueOf: (index: number) => number | undefined;
	labelOf: (index: number) => string;
	aria: string;
	unit?: string;
}) {
	const values = points.map((_, index) => valueOf(index));
	return <div className="policy-chart-body">
		<svg className="policy-chart" viewBox="0 0 480 200" role="img" aria-label={aria}>
			<ChartBars values={values} labelOf={labelOf} unit={unit} />
		</svg>
	</div>;
}

function ChartBars({ values, labelOf, unit }: { values: Array<number | undefined>; labelOf: (index: number) => string; unit: string }) {
	const usable = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
	if (usable.length < 2) return <text x="240" y="100" textAnchor="middle" className="policy-chart-empty">历史数据不足</text>;
	const width = 480;
	const height = 200;
	const left = 44;
	const right = 12;
	const top = 16;
	const bottom = 168;
	const plotWidth = width - left - right;
	const maximum = Math.max(...usable, 0);
	const minimum = Math.min(...usable, 0);
	const span = Math.max(maximum - minimum, 0.5);
	const zeroY = top + (maximum / span) * (bottom - top);
	const barWidth = Math.max(2, Math.min(16, plotWidth / values.length * 0.62));
	const x = (index: number) => left + (index + 0.5) / values.length * plotWidth;
	const y = (value: number) => top + (maximum - value) / span * (bottom - top);
	const last = values.length - 1;
	return <>
		<line className="market-margin-grid" x1={left} x2={width - right} y1={top} y2={top} />
		<line className="market-margin-grid" x1={left} x2={width - right} y1={bottom} y2={bottom} />
		<line className="index-valuation-zero" x1={left} x2={width - right} y1={zeroY} y2={zeroY} />
		<text className="market-margin-axis" x={left - 6} y={top + 4} textAnchor="end">{maximum.toFixed(1)}{unit}</text>
		<text className="market-margin-axis" x={left - 6} y={bottom + 4} textAnchor="end">{minimum.toFixed(1)}{unit}</text>
		{values.map((value, index) => {
			if (typeof value !== 'number' || !Number.isFinite(value)) return null;
			const barTop = Math.min(y(value), zeroY);
			const barHeight = Math.max(1, Math.abs(y(value) - zeroY));
			return <rect key={index} className={value >= 0 ? 'policy-bar positive' : 'policy-bar negative'} x={x(index) - barWidth / 2} y={barTop} width={barWidth} height={barHeight} />;
		})}
		<text className="market-margin-date" x={left} y={height - 14} textAnchor="start">{labelOf(0)}</text>
		<text className="market-margin-date" x={left + plotWidth / 2} y={height - 14} textAnchor="middle">{labelOf(Math.floor(values.length / 2))}</text>
		<text className="market-margin-date" x={width - right} y={height - 14} textAnchor="end">{labelOf(last)}</text>
	</>;
}

function macroPoints<T>(items: T[], keyOf: (item: T) => string, valueOf: (item: T) => number | undefined, limit = 24) {
	const usable = [...items].filter((item) => typeof valueOf(item) === 'number').slice(-limit);
	return {
		points: usable.map((item) => ({ key: keyOf(item), label: keyOf(item) })),
		valueOf: (index: number) => valueOf(usable[index]),
		labelOf: (index: number) => {
			const key = keyOf(usable[index]);
			return key.length >= 7 ? key.slice(2, 7).replace('-', '/') : key;
		},
		values: usable.map((item) => valueOf(item)),
		usable,
	};
}

function CPIChart({ points }: { points: CPIReading[] }) {
	const data = useMemo(() => macroPoints(points, (item) => item.month, (item) => item.yoy), [points]);
	const latest = data.usable.at(-1);
	return <MiniPanel eyebrow="CPI" title="居民消费价格总水平同比" hint={latest ? `${latest.month} · ${formatSignedPercent(latest.yoy)}` : '等待数据'} tip={policyHints.cpi}>
		<SignedBarChart points={data.points} valueOf={data.valueOf} labelOf={data.labelOf} aria="CPI 同比" />
		<footer>国家统计局月度 CPI 同比；柱体为正表示同比上涨、为负表示同比下降。</footer>
	</MiniPanel>;
}

function PPIChart({ points }: { points: PPIReading[] }) {
	const data = useMemo(() => macroPoints(points, (item) => item.month, (item) => item.yoy), [points]);
	const latest = data.usable.at(-1);
	return <MiniPanel eyebrow="PPI" title="工业生产者出厂价格指数同比" hint={latest ? `${latest.month} · ${formatSignedPercent(latest.yoy)}` : '等待数据'} tip={policyHints.ppi}>
		<SignedBarChart points={data.points} valueOf={data.valueOf} labelOf={data.labelOf} aria="PPI 同比" />
		<footer>国家统计局月度 PPI 同比；PPI 与 CPI 的差值反映成本传导压力。</footer>
	</MiniPanel>;
}

function PMIChart({ points }: { points: PMIReading[] }) {
	const data = useMemo(() => macroPoints(points, (item) => item.month, (item) => item.manufacturing), [points]);
	const latest = data.usable.at(-1);
	return <MiniPanel eyebrow="PMI" title="制造业 PMI（荣枯线 50）" hint={latest ? `${latest.month} · ${latest.manufacturing?.toFixed(1)}` : '等待数据'} tip={policyHints.pmi}>
		<SignedBarChart points={data.points} valueOf={data.valueOf} labelOf={data.labelOf} aria="制造业 PMI" unit="" />
		<footer>国家统计局月度 PMI；50 为荣枯线，站点只给出数值与位置，不生成结论。</footer>
	</MiniPanel>;
}

function GDPChart({ points }: { points: GDPQuarter[] }) {
	const data = useMemo(() => macroPoints(points, (item) => item.date, (item) => item.yoy, 16), [points]);
	const latest = data.usable.at(-1);
	return <MiniPanel eyebrow="GDP" title="季度 GDP 同比" hint={latest ? `${latest.label || latest.date} · ${formatSignedPercent(latest.yoy)}` : '等待数据'} tip={policyHints.gdp}>
		<SignedBarChart points={data.points} valueOf={data.valueOf} labelOf={data.labelOf} aria="季度 GDP 同比" />
		<footer>国家统计局季度 GDP 同比；季度累计口径，环比不在此处推算。</footer>
	</MiniPanel>;
}

function MiniPanel({ eyebrow, title, hint, tip, children }: { eyebrow: string; title: string; hint: string; tip?: string; children: ReactNode }) {
	return <section className="market-margin-panel policy-macro-panel">
		<header>
			<div>
				<span>{eyebrow}</span>
				<h3>{title}{tip && <MetricHint text={tip} />}</h3>
			</div>
			<small>{hint}</small>
		</header>
		{children}
	</section>;
}

function lastWith<T>(items: T[], predicate: (item: T) => boolean): T | null {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		if (predicate(items[index])) return items[index];
	}
	return null;
}
