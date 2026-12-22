import { Activity, AlertTriangle, Banknote, Coins, Percent, Waves } from 'lucide-react';
import { type MouseEvent as ReactMouseEvent, type ReactNode, useMemo, useState } from 'react';
import type {
	BuffettIndicator,
	MarketLiquidityBoard,
	MoneySupplyPoint,
	RMBLoanPoint,
	SourceMeta,
} from '../../lib/backend';
import {
	buffettBand,
	buffettBandLabels,
	formatAmount,
	formatMonthLabel,
	formatRate,
	formatSignedPercent,
	latestItem,
	liquidityHints,
} from '../../lib/liquidity';
import { MetricHint } from './MetricHint';
import { SourceNotice } from './MarketDataViews';
import './liquidity.css';

type Props = { board: MarketLiquidityBoard | null; meta: SourceMeta | null };

/** 资金面面板：货币供应量 + 人民币贷款 + LPR + 巴菲特指数。 */
export function LiquidityView({ board, meta }: Props) {
	const [metric, setMetric] = useState<'money' | 'loans'>('money');
	const money = board?.money_supply || [];
	const loans = board?.loans || [];
	const lpr = board?.lpr || [];
	const buffett = board?.buffett || null;
	const latestMoney = latestItem(money, (item) => typeof item.m2_yoy === 'number') || money.at(-1) || null;
	const latestLoan = latestItem(loans, (item) => typeof item.amount === 'number') || loans.at(-1) || null;
	const latestLPR = [...lpr].reverse().find((item) => typeof item.one_year === 'number') || null;
	const hasAny = money.length > 0 || loans.length > 0 || lpr.length > 0 || Boolean(buffett);
	if (!board) return <div className="market-data-view liquidity-view"><SourceNotice meta={meta} /></div>;
	return <div className="market-data-view liquidity-view">
		<SourceNotice meta={meta} />
		{!hasAny
			? <div className="market-module-empty"><AlertTriangle size={22} /><strong>暂无资金面数据</strong><span>货币供应量、贷款、LPR 或市值序列暂不可用，请稍后刷新。</span></div>
			: <>
				<section className="market-flow-summary liquidity-summary">
					<SummaryCard icon={<Waves size={17} />} label="M2 同比" value={formatSignedPercent(latestMoney?.m2_yoy)} detail={latestMoney ? `${latestMoney.month} · M2 ${formatAmount(latestMoney.m2)}` : '等待数据'} hint={liquidityHints.m2} />
					<SummaryCard icon={<Coins size={17} />} label="M1 同比" value={formatSignedPercent(latestMoney?.m1_yoy)} detail={latestMoney ? `${latestMoney.month} · M1 ${formatAmount(latestMoney.m1)}` : '等待数据'} hint={liquidityHints.m1} />
					<SummaryCard icon={<Banknote size={17} />} label="人民币贷款当月新增" value={latestLoan ? formatSignedAmount(latestLoan.amount) : '--'} detail={latestLoan ? `${latestLoan.month} · 年内累计 ${formatAmount(latestLoan.accumulate)}` : '等待数据'} hint={liquidityHints.loan} />
					<SummaryCard icon={<Percent size={17} />} label="LPR（1 年 / 5 年以上）" value={latestLPR ? `${formatRate(latestLPR.one_year)} / ${formatRate(latestLPR.five_year)}` : '--'} detail={latestLPR ? `${latestLPR.date} 报价` : '等待数据'} hint={liquidityHints.lpr} />
				</section>

				{buffett && <BuffettPanel indicator={buffett} />}

				<section className="market-margin-panel liquidity-panel">
					<header>
						<div>
							<span>{metric === 'money' ? 'MONEY SUPPLY' : 'RMB LOANS'}</span>
							<h3>{metric === 'money' ? '货币供应量同比' : '人民币贷款月度增量'}<MetricHint text={metric === 'money' ? liquidityHints.m2 : liquidityHints.loan} /></h3>
						</div>
						<div className="liquidity-panel-head-right">
							{metric === 'money' && <div className="market-margin-legend">
								<span className="valuation-main">M2 同比</span>
								<span className="valuation-median">M1 同比</span>
							</div>}
							<nav className="liquidity-switch" aria-label="资金面指标切换">
								<button type="button" className={metric === 'money' ? 'active' : ''} onClick={() => setMetric('money')}>货币供应量</button>
								<button type="button" className={metric === 'loans' ? 'active' : ''} onClick={() => setMetric('loans')}>人民币贷款</button>
							</nav>
						</div>
					</header>
					{metric === 'money'
						? <MoneySupplyChart points={money} />
						: <LoanChart points={loans} />}
					<footer>
						{metric === 'money'
							? 'M0 / M1 / M2 余额与同比来自东财宏观报表（人民银行口径），月频；单位亿元。M1 同比为货币供应量口径，不是 M1-M2 剪刀差推算值。'
							: '当月新增与年内累计来自东财宏观报表（金融机构人民币贷款口径），单位亿元；负数表示当月净减少。'}
					</footer>
				</section>

				{lpr.length > 0 && <section className="market-margin-panel liquidity-panel">
					<header>
						<div>
							<span>LPR</span>
							<h3>贷款市场报价利率走势<MetricHint text={liquidityHints.lpr} /></h3>
						</div>
						<div className="market-margin-legend">
							<span className="valuation-main">一年期</span>
							<span className="valuation-median">五年期以上</span>
						</div>
					</header>
					<LPRChart points={lpr} />
					<footer>LPR 每月 20 日左右报价（遇节假日顺延），单位 %；2019 年 8 月改革后才有报价，更早的月份不画。</footer>
				</section>}
			</>}
	</div>;
}

function SummaryCard({ icon, label, value, detail, hint }: { icon: ReactNode; label: string; value: string; detail: string; hint?: string }) {
	return <article><i>{icon}</i><span><small>{label}{hint && <MetricHint text={hint} />}</small><strong>{value}</strong><em>{detail}</em></span></article>;
}

/** 巴菲特指数：总市值 ÷ TTM 名义 GDP。三条参考线来自书里的原话。 */
function BuffettPanel({ indicator }: { indicator: BuffettIndicator }) {
	const points = useMemo(() => (indicator.series || []).flatMap((point) => {
		if (typeof point.ratio !== 'number' || !Number.isFinite(point.ratio) || point.ratio <= 0) return [];
		return [{ month: point.month, ratio: point.ratio }];
	}), [indicator.series]);
	const band = buffettBand(indicator.ratio);
	return <section className="market-margin-panel liquidity-panel">
		<header>
			<div>
				<span>BUFFETT INDICATOR</span>
				<h3>巴菲特指数（沪深总市值 ÷ 名义 GDP）<MetricHint text={liquidityHints.buffett} /></h3>
			</div>
			<div className="market-margin-legend">
				<span className="valuation-main">指数</span>
				<span className="valuation-band">历史区间</span>
				<span className="valuation-book" title={liquidityHints.buffettLines}>120% / 130% / 150% 参考线</span>
			</div>
		</header>
		<div className="liquidity-buffett-readout">
			<strong className={`buffett-${band}`}>{typeof indicator.ratio === 'number' ? `${indicator.ratio.toFixed(1)}%` : '--'}</strong>
			<span>
				{buffettBandLabels[band]}
				{typeof indicator.percentile === 'number' ? ` · 自身历史 ${indicator.percentile.toFixed(0)} 分位` : ''}
				{indicator.cap_month ? ` · 市值 ${indicator.cap_month}` : ''}
				{indicator.gdp_quarter ? ` · GDP ${indicator.gdp_quarter}` : ''}
			</span>
			<em title={liquidityHints.buffettTtm}>
				总市值 {formatAmount(indicator.cap)} ÷ TTM 名义 GDP {formatAmount(indicator.gdp_ttm)}
			</em>
		</div>
		<BuffettChart points={points} indicator={indicator} />
		<footer>
			参考线来自书里的原话：总市值超过 GDP 的 120% 要小心、超过 130% 要非常小心、超过 150% 要极其谨慎；这里只画线，不是买卖信号。
			TTM 名义 GDP = 最近四个季度现价 GDP 合计（Q4 直接取全年），总市值取月末口径；两者日期可能不同月，已在读数里分别标出。
		</footer>
	</section>;
}

type RatioPoint = { month: string; ratio: number };

function BuffettChart({ points, indicator }: { points: RatioPoint[]; indicator: BuffettIndicator }) {
	const [hovered, setHovered] = useState<number | null>(null);
	const ordered = useMemo(() => [...points].sort((left, right) => left.month.localeCompare(right.month)), [points]);
	if (ordered.length < 2) return <div className="market-chart-loading">暂无足够的历史数据用于绘制巴菲特指数</div>;
	const width = 960;
	const height = 320;
	const left = 62;
	const right = 24;
	const top = 24;
	const bottom = 270;
	const plotWidth = width - left - right;
	const plotHeight = bottom - top;
	const reference = [indicator.caution_at, indicator.very_caution_at, indicator.extreme_at].filter((value): value is number => typeof value === 'number');
	const values = [...ordered.map((point) => point.ratio), ...reference];
	const minimum = Math.min(...values);
	const maximum = Math.max(...values);
	const padding = Math.max((maximum - minimum) * 0.1, 5);
	const extent = { min: minimum - padding, max: maximum + padding };
	const x = (index: number) => left + index / (ordered.length - 1) * plotWidth;
	const y = (value: number) => top + (extent.max - value) / (extent.max - extent.min) * plotHeight;
	const line = ordered.map((point, index) => `${index ? 'L' : 'M'} ${x(index).toFixed(2)} ${y(point.ratio).toFixed(2)}`).join(' ');
	const area = `${line} L ${x(ordered.length - 1).toFixed(2)} ${bottom} L ${left} ${bottom} Z`;
	const labelIndexes = Array.from(new Set([0, Math.floor((ordered.length - 1) / 2), ordered.length - 1]));
	const hoveredPoint = hovered == null ? null : ordered[hovered];
	const handleMove = (event: ReactMouseEvent<SVGRectElement>) => {
		const bounds = event.currentTarget.getBoundingClientRect();
		if (!bounds.width) return;
		const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
		setHovered(Math.round(ratio * (ordered.length - 1)));
	};
	return <div className="market-margin-chart-wrap liquidity-chart-wrap">
		<svg className="market-margin-chart liquidity-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="巴菲特指数历史走势">
			<defs>
				<linearGradient id="buffettArea" x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor="var(--blue)" stopOpacity=".18" />
					<stop offset="1" stopColor="var(--blue)" stopOpacity=".01" />
				</linearGradient>
			</defs>
			{Array.from({ length: 4 }, (_, index) => {
				const ratio = index / 3;
				const gridY = top + ratio * plotHeight;
				const value = extent.max - ratio * (extent.max - extent.min);
				return <g key={index}>
					<line className="market-margin-grid" x1={left} x2={width - right} y1={gridY} y2={gridY} />
					<text className="market-margin-axis" x={left - 10} y={gridY + 4} textAnchor="end">{value.toFixed(0)}%</text>
				</g>;
			})}
			{reference.map((value, index) => <g key={`ref-${value}`}>
				<line className={index === reference.length - 1 ? 'index-valuation-book-line' : 'liquidity-ref-line'} x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
				<text className="liquidity-ref-label" x={width - right - 4} y={y(value) - 6} textAnchor="end">{value.toFixed(0)}%</text>
			</g>)}
			<path className="liquidity-area" d={area} />
			<path className="market-margin-line total" d={line} />
			{labelIndexes.map((index) => <text className="market-margin-date" x={x(index)} y={height - 22} textAnchor={index === 0 ? 'start' : index === ordered.length - 1 ? 'end' : 'middle'} key={ordered[index].month}>{formatMonthLabel(ordered[index].month)}</text>)}
			{hoveredPoint && hovered != null && <g className="market-margin-crosshair">
				<line x1={x(hovered)} x2={x(hovered)} y1={top} y2={bottom} />
				<circle className="total" cx={x(hovered)} cy={y(hoveredPoint.ratio)} r="4" />
			</g>}
			<rect className="market-margin-hover-layer" x={left} y={top} width={plotWidth} height={plotHeight} onMouseMove={handleMove} onMouseLeave={() => setHovered(null)} />
		</svg>
		{hoveredPoint && hovered != null && <div className={`market-margin-tooltip ${hovered > ordered.length / 2 ? 'left' : 'right'}`}>
			<strong>{hoveredPoint.month}</strong>
			<div><span>巴菲特指数</span><b>{hoveredPoint.ratio.toFixed(1)}%</b></div>
		</div>}
	</div>;
}

/** 货币供应量：M2 与 M1 同比双线（同一单位 %）。 */
function MoneySupplyChart({ points }: { points: MoneySupplyPoint[] }) {
	const [hovered, setHovered] = useState<number | null>(null);
	const ordered = useMemo(() => [...points].filter((point) => typeof point.m2_yoy === 'number' || typeof point.m1_yoy === 'number').sort((left, right) => left.month.localeCompare(right.month)), [points]);
	if (ordered.length < 2) return <div className="market-chart-loading">暂无足够的货币供应量历史</div>;
	const width = 960;
	const height = 320;
	const left = 56;
	const right = 24;
	const top = 24;
	const bottom = 270;
	const plotWidth = width - left - right;
	const plotHeight = bottom - top;
	const values = ordered.flatMap((point) => [point.m2_yoy, point.m1_yoy]).filter((value): value is number => typeof value === 'number');
	const minimum = Math.min(...values);
	const maximum = Math.max(...values);
	const padding = Math.max((maximum - minimum) * 0.12, 0.5);
	const extent = { min: minimum - padding, max: maximum + padding };
	const x = (index: number) => left + index / (ordered.length - 1) * plotWidth;
	const y = (value: number) => top + (extent.max - value) / (extent.max - extent.min) * plotHeight;
	const path = (valueOf: (point: MoneySupplyPoint) => number | undefined) => {
		let result = '';
		let started = false;
		ordered.forEach((point, index) => {
			const value = valueOf(point);
			if (typeof value !== 'number' || !Number.isFinite(value)) { started = false; return; }
			result += `${started ? 'L' : 'M'} ${x(index).toFixed(2)} ${y(value).toFixed(2)} `;
			started = true;
		});
		return result.trim();
	};
	const m2Path = path((point) => point.m2_yoy);
	const m1Path = path((point) => point.m1_yoy);
	const zeroVisible = extent.min < 0 && extent.max > 0;
	const labelIndexes = Array.from(new Set([0, Math.floor((ordered.length - 1) / 2), ordered.length - 1]));
	const hoveredPoint = hovered == null ? null : ordered[hovered];
	const handleMove = (event: ReactMouseEvent<SVGRectElement>) => {
		const bounds = event.currentTarget.getBoundingClientRect();
		if (!bounds.width) return;
		const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
		setHovered(Math.round(ratio * (ordered.length - 1)));
	};
	return <div className="market-margin-chart-wrap liquidity-chart-wrap">
		<svg className="market-margin-chart liquidity-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="货币供应量同比走势">
			{Array.from({ length: 4 }, (_, index) => {
				const ratio = index / 3;
				const gridY = top + ratio * plotHeight;
				const value = extent.max - ratio * (extent.max - extent.min);
				return <g key={index}>
					<line className="market-margin-grid" x1={left} x2={width - right} y1={gridY} y2={gridY} />
					<text className="market-margin-axis" x={left - 10} y={gridY + 4} textAnchor="end">{value.toFixed(1)}%</text>
				</g>;
			})}
			{zeroVisible && <line className="index-valuation-zero" x1={left} x2={width - right} y1={y(0)} y2={y(0)} />}
			<path className="market-margin-line total" d={m2Path} />
			<path className="market-margin-line valuation-median" d={m1Path} />
			{labelIndexes.map((index) => <text className="market-margin-date" x={x(index)} y={height - 22} textAnchor={index === 0 ? 'start' : index === ordered.length - 1 ? 'end' : 'middle'} key={ordered[index].month}>{formatMonthLabel(ordered[index].month)}</text>)}
			{hoveredPoint && hovered != null && <g className="market-margin-crosshair">
				<line x1={x(hovered)} x2={x(hovered)} y1={top} y2={bottom} />
				{typeof hoveredPoint.m2_yoy === 'number' && <circle className="total" cx={x(hovered)} cy={y(hoveredPoint.m2_yoy)} r="4" />}
				{typeof hoveredPoint.m1_yoy === 'number' && <circle className="median" cx={x(hovered)} cy={y(hoveredPoint.m1_yoy)} r="4" />}
			</g>}
			<rect className="market-margin-hover-layer" x={left} y={top} width={plotWidth} height={plotHeight} onMouseMove={handleMove} onMouseLeave={() => setHovered(null)} />
		</svg>
		{hoveredPoint && hovered != null && <div className={`market-margin-tooltip ${hovered > ordered.length / 2 ? 'left' : 'right'}`}>
			<strong>{hoveredPoint.month}</strong>
			<div><span>M2 同比</span><b>{formatSignedPercent(hoveredPoint.m2_yoy)}</b></div>
			<div><span>M1 同比</span><b>{formatSignedPercent(hoveredPoint.m1_yoy)}</b></div>
			<div><span>M2 余额</span><b>{formatAmount(hoveredPoint.m2)}</b></div>
		</div>}
	</div>;
}

/** 人民币贷款：当月新增柱状（可为负）。 */
function LoanChart({ points }: { points: RMBLoanPoint[] }) {
	const [hovered, setHovered] = useState<number | null>(null);
	const ordered = useMemo(() => [...points].filter((point) => typeof point.amount === 'number').sort((left, right) => left.month.localeCompare(right.month)), [points]);
	if (ordered.length < 2) return <div className="market-chart-loading">暂无足够的人民币贷款历史</div>;
	const width = 960;
	const height = 320;
	const left = 62;
	const right = 24;
	const top = 24;
	const bottom = 270;
	const plotWidth = width - left - right;
	const plotHeight = bottom - top;
	const values = ordered.map((point) => point.amount as number);
	const maximum = Math.max(...values, 0);
	const minimum = Math.min(...values, 0);
	const span = Math.max(maximum - minimum, 1);
	const zeroY = top + (maximum / span) * plotHeight;
	const barWidth = Math.max(2, Math.min(18, plotWidth / ordered.length * 0.6));
	const x = (index: number) => left + (index + 0.5) / ordered.length * plotWidth;
	const y = (value: number) => top + (maximum - value) / span * plotHeight;
	// 上下两个刻度必须用同一单位，否则一边「万亿」一边「亿」读起来像两个量纲。
	const loanAxisUnit = Math.max(Math.abs(maximum), Math.abs(minimum)) >= 10000 ? '万亿' : '亿';
	const labelIndexes = Array.from(new Set([0, Math.floor((ordered.length - 1) / 2), ordered.length - 1]));
	const hoveredPoint = hovered == null ? null : ordered[hovered];
	const handleMove = (event: ReactMouseEvent<SVGRectElement>) => {
		const bounds = event.currentTarget.getBoundingClientRect();
		if (!bounds.width) return;
		const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
		setHovered(Math.round(ratio * (ordered.length - 1)));
	};
	return <div className="market-margin-chart-wrap liquidity-chart-wrap">
		<svg className="market-margin-chart liquidity-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="人民币贷款当月新增柱状图">
			<line className="market-margin-grid" x1={left} x2={width - right} y1={top} y2={top} />
			<line className="market-margin-grid" x1={left} x2={width - right} y1={bottom} y2={bottom} />
			<line className="index-valuation-zero" x1={left} x2={width - right} y1={zeroY} y2={zeroY} />
			<text className="market-margin-axis" x={left - 10} y={top + 4} textAnchor="end">{formatAxisAmount(maximum, loanAxisUnit)}</text>
			<text className="market-margin-axis" x={left - 10} y={bottom + 4} textAnchor="end">{formatAxisAmount(minimum, loanAxisUnit)}</text>
			<text className="market-margin-axis" x={left - 10} y={zeroY + 4} textAnchor="end">0</text>
			{ordered.map((point, index) => {
				const value = point.amount as number;
				const barTop = Math.min(y(value), zeroY);
				const barHeight = Math.max(1, Math.abs(y(value) - zeroY));
				return <rect className={value >= 0 ? 'liquidity-bar up' : 'liquidity-bar down'} key={point.month} x={x(index) - barWidth / 2} y={barTop} width={barWidth} height={barHeight} />;
			})}
			{labelIndexes.map((index) => <text className="market-margin-date" x={x(index)} y={height - 22} textAnchor={index === 0 ? 'start' : index === ordered.length - 1 ? 'end' : 'middle'} key={ordered[index].month}>{formatMonthLabel(ordered[index].month)}</text>)}
			{hoveredPoint && hovered != null && <g className="market-margin-crosshair">
				<line x1={x(hovered)} x2={x(hovered)} y1={top} y2={bottom} />
			</g>}
			<rect className="market-margin-hover-layer" x={left} y={top} width={plotWidth} height={plotHeight} onMouseMove={handleMove} onMouseLeave={() => setHovered(null)} />
		</svg>
		{hoveredPoint && hovered != null && <div className={`market-margin-tooltip ${hovered > ordered.length / 2 ? 'left' : 'right'}`}>
			<strong>{hoveredPoint.month}</strong>
			<div><span>当月新增</span><b>{formatSignedAmount(hoveredPoint.amount)}</b></div>
			<div><span>同比</span><b>{formatSignedPercent(hoveredPoint.yoy)}</b></div>
			<div><span>年内累计</span><b>{formatAmount(hoveredPoint.accumulate)}</b></div>
		</div>}
	</div>;
}

/** LPR：一年期与五年期以上两条线（同单位 %）。 */
function LPRChart({ points }: { points: Array<{ date: string; one_year?: number; five_year?: number }> }) {
	const ordered = useMemo(() => [...points].filter((point) => typeof point.one_year === 'number' || typeof point.five_year === 'number').sort((left, right) => left.date.localeCompare(right.date)), [points]);
	if (ordered.length < 2) return <div className="market-chart-loading">暂无足够的 LPR 历史</div>;
	const width = 960;
	const height = 300;
	const left = 56;
	const right = 24;
	const top = 20;
	const bottom = 256;
	const plotWidth = width - left - right;
	const plotHeight = bottom - top;
	const values = ordered.flatMap((point) => [point.one_year, point.five_year]).filter((value): value is number => typeof value === 'number');
	const minimum = Math.min(...values);
	const maximum = Math.max(...values);
	const padding = Math.max((maximum - minimum) * 0.15, 0.1);
	const extent = { min: minimum - padding, max: maximum + padding };
	const x = (index: number) => left + index / (ordered.length - 1) * plotWidth;
	const y = (value: number) => top + (extent.max - value) / (extent.max - extent.min) * plotHeight;
	const path = (valueOf: (point: { one_year?: number; five_year?: number }) => number | undefined) => {
		let result = '';
		let started = false;
		ordered.forEach((point, index) => {
			const value = valueOf(point);
			if (typeof value !== 'number' || !Number.isFinite(value)) { started = false; return; }
			result += `${started ? 'L' : 'M'} ${x(index).toFixed(2)} ${y(value).toFixed(2)} `;
			started = true;
		});
		return result.trim();
	};
	const oneYear = path((point) => point.one_year);
	const fiveYear = path((point) => point.five_year);
	const labelIndexes = Array.from(new Set([0, Math.floor((ordered.length - 1) / 2), ordered.length - 1]));
	return <div className="market-margin-chart-wrap liquidity-chart-wrap">
		<svg className="market-margin-chart liquidity-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="LPR 走势">
			{Array.from({ length: 3 }, (_, index) => {
				const ratio = index / 2;
				const gridY = top + ratio * plotHeight;
				const value = extent.max - ratio * (extent.max - extent.min);
				return <g key={index}>
					<line className="market-margin-grid" x1={left} x2={width - right} y1={gridY} y2={gridY} />
					<text className="market-margin-axis" x={left - 10} y={gridY + 4} textAnchor="end">{value.toFixed(2)}%</text>
				</g>;
			})}
			<path className="market-margin-line total" d={oneYear} />
			<path className="market-margin-line valuation-median" d={fiveYear} />
			{labelIndexes.map((index) => <text className="market-margin-date" x={x(index)} y={height - 14} textAnchor={index === 0 ? 'start' : index === ordered.length - 1 ? 'end' : 'middle'} key={ordered[index].date}>{ordered[index].date.slice(0, 7)}</text>)}
		</svg>
	</div>;
}

function formatSignedAmount(value?: number) {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value > 0 ? '+' : ''}${formatAmount(value)}`;
}

/** 贷款柱状图的坐标轴刻度：统一用同一个单位（亿或万亿），只换数字不换量纲。 */
function formatAxisAmount(value: number, unit: '亿' | '万亿') {
	if (!Number.isFinite(value)) return '--';
	if (unit === '万亿') return `${(value / 10000).toFixed(1)}万亿`;
	return `${value.toFixed(0)}亿`;
}
