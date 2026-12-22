import { Activity, AlertTriangle, Landmark, Percent, Scale } from 'lucide-react';
import { type MouseEvent as ReactMouseEvent, type ReactNode, useMemo, useState } from 'react';
import type { IndexValuationBoard, IndexValuationItem, SourceMeta } from '../../lib/backend';
import {
	bookBandPosition,
	percentileBands,
	spreadPercentileLabel,
	valuationHints,
	valuationLegendHints,
	valuationLevel,
	valuationLevelLabels,
} from '../../lib/index-valuation';
import { MetricHint } from './MetricHint';
import { SourceNotice } from './MarketDataViews';
import './index-valuation.css';

type Metric = 'pe' | 'spread';

type Props = {
	board: IndexValuationBoard | null;
	meta: SourceMeta | null;
};

export function IndexValuationView({ board, meta }: Props) {
	const [selectedCode, setSelectedCode] = useState('');
	const [metric, setMetric] = useState<Metric>('pe');
	const items = board?.items || [];
	const selected = items.find((item) => item.code === selectedCode) || items[0];
	return <div className="market-data-view index-valuation-view">
		<SourceNotice meta={meta} />
		{board && (items.length
			? <>
				<div className="market-margin-toolbar">
					<div>
						<strong>估值 / 股债差</strong>
						<span>估值快照 {board.report_date || '--'} · 10 年期国债 {formatYield(board.bond_yield)}（{board.bond_yield_date || '--'}）· 周频更新</span>
					</div>
					<nav aria-label="估值指标切换">
						<button type="button" className={metric === 'pe' ? 'active' : ''} onClick={() => setMetric('pe')}>PE 走势</button>
						<button type="button" className={metric === 'spread' ? 'active' : ''} onClick={() => setMetric('spread')}>股债差</button>
					</nav>
				</div>
				<section className="market-flow-summary market-margin-summary">
					<SummaryCard icon={<Landmark size={17} />} label="10 年期国债收益率" value={formatYield(board.bond_yield)} detail={board.bond_yield_date ? `${board.bond_yield_date} · 中债到期收益率` : '等待数据'} hint={valuationHints.bondYield} />
					<SummaryCard icon={<Percent size={17} />} label={`${selected?.name || '--'} 股息率`} value={formatYield(selected?.dividend_yield)} detail={selected?.trade_date ? `${selected.trade_date} · 蛋卷估值口径` : '等待数据'} hint={valuationHints.dividendYield} />
					<SummaryCard icon={<Scale size={17} />} label="股债差（股息率 − 10Y 国债）" value={formatSpread(selected?.spread)} detail={`${spreadPercentileLabel(selected?.spread_percentile)}${typeof selected?.spread_percentile === 'number' ? ` · ${selected.spread_percentile.toFixed(0)} 分位` : ''}`} hint={valuationHints.spread} />
					<SummaryCard icon={<Activity size={17} />} label={`${selected?.name || '--'} PE 历史分位`} value={formatPercentile(selected?.pe_percentile)} detail={`${valuationLevelLabels[valuationLevel(selected?.pe_percentile)]}${selected?.pe ? ` · PE ${selected.pe.toFixed(2)}` : ''}`} hint={valuationHints.pePercentile} />
				</section>
				<div className="index-valuation-selector" role="tablist" aria-label="选择指数">
					{items.map((item) => <button type="button" role="tab" aria-selected={item.code === selected?.code} className={item.code === selected?.code ? 'active' : ''} key={item.code} onClick={() => setSelectedCode(item.code)}>
						<span>{item.style || item.region || '指数'}</span>
						<strong>{item.name}</strong>
						<em>{formatPercentile(item.pe_percentile)}</em>
					</button>)}
				</div>
				{selected && <section className="market-margin-panel index-valuation-panel">
					<header>
						<div>
							<span>{metric === 'pe' ? 'PE BAND' : 'EQUITY-BOND SPREAD'}</span>
							<h3>{selected.name} · {metric === 'pe' ? 'PE 历史走势与分位带' : '股债差历史（恒定派息近似）'}</h3>
						</div>
						<div className="market-margin-legend">
							<span className="valuation-main" title={valuationLegendHints.main}>{metric === 'pe' ? 'PE' : '股债差'}</span>
							<span className="valuation-band" title={valuationLegendHints.band}>历史 P20 / P80 区间</span>
							<span className="valuation-median" title={valuationLegendHints.median}>历史中位 P50</span>
							{metric === 'pe' && selected.book_pe_low != null && <span className="valuation-book" title={valuationLegendHints.book}>书内大底区</span>}
						</div>
					</header>
					<ValuationChart item={selected} metric={metric} />
					<footer>
						{metric === 'pe'
							? `PE 取自蛋卷基金周频估值（trailing 口径）。${selected.book_pe_low != null ? `参考线是书里给出的历史大底读数 ${formatBand(selected)} 倍，仅作对照，不是买卖信号。` : '书里没有给出该指数的历史大底读数，因此不画参考线。'}`
							: '历史股债差用「当前股息率 × 当前 PE ÷ 历史 PE」按恒定派息率近似推算（上游不提供股息率历史），是趋势参考而非历史真值；当前股债差为当期股息率与当期 10 年期国债直接相减。'}
					</footer>
				</section>}
				<ValuationTable items={items} selectedCode={selected?.code || ''} onSelect={setSelectedCode} />
			</>
			: <div className="market-module-empty"><AlertTriangle size={22} /><strong>暂无指数估值</strong><span>蛋卷估值快照或中债收益率暂不可用，请稍后刷新。</span></div>)}
	</div>;
}

function SummaryCard({ icon, label, value, detail, tone = '', hint }: { icon: ReactNode; label: string; value: string; detail: string; tone?: string; hint?: string }) {
	return <article><i>{icon}</i><span><small>{label}{hint && <MetricHint text={hint} />}</small><strong className={tone}>{value}</strong><em>{detail}</em></span></article>;
}

type ChartPoint = { date: string; value: number; pe?: number; spread?: number; dividend?: number; bond?: number };

function ValuationChart({ item, metric }: { item: IndexValuationItem; metric: Metric }) {
	const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
	const series = item.series || [];
	const points = useMemo<ChartPoint[]>(() => series.flatMap((point) => {
		const value = metric === 'pe' ? point.pe : point.spread;
		if (typeof value !== 'number' || !Number.isFinite(value)) return [];
		return [{ date: point.date, value, pe: point.pe, spread: point.spread, dividend: point.dividend_yield, bond: point.bond_yield }];
	}), [series, metric]);
	const bands = useMemo(() => percentileBands(points.map((point) => point.value)), [points]);
	if (points.length < 2) return <div className="market-chart-loading">暂无足够的历史数据用于绘制{metric === 'pe' ? ' PE' : '股债差'}曲线</div>;
	const width = 960;
	const height = 360;
	const left = 70;
	const right = 24;
	const top = 26;
	const bottom = 300;
	const plotWidth = width - left - right;
	const plotHeight = bottom - top;
	// 书里的大底参考线只对 PE 有意义，切到股债差时不混进同一根轴。
	const referenceLines = metric === 'pe' && item.book_pe_low != null && item.book_pe_high != null
		? [item.book_pe_low, item.book_pe_high].filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
		: [];
	const extent = paddedExtent([...points.map((point) => point.value), ...(bands ? [bands.p20, bands.p80] : []), ...referenceLines]);
	const x = (index: number) => left + index / (points.length - 1) * plotWidth;
	const y = (value: number) => top + (extent.max - value) / (extent.max - extent.min) * plotHeight;
	const linePath = points.map((point, index) => `${index ? 'L' : 'M'} ${x(index).toFixed(2)} ${y(point.value).toFixed(2)}`).join(' ');
	const areaPath = `${linePath} L ${x(points.length - 1).toFixed(2)} ${bottom} L ${left} ${bottom} Z`;
	const labelIndexes = Array.from(new Set([0, Math.floor((points.length - 1) / 4), Math.floor((points.length - 1) / 2), Math.floor((points.length - 1) * 3 / 4), points.length - 1]));
	const hovered = hoveredIndex == null ? null : points[hoveredIndex];
	const hoveredX = hoveredIndex == null ? null : x(hoveredIndex);
	const handleMove = (event: ReactMouseEvent<SVGRectElement>) => {
		const bounds = event.currentTarget.getBoundingClientRect();
		if (!bounds.width) return;
		const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
		setHoveredIndex(Math.round(ratio * (points.length - 1)));
	};
	const zeroVisible = extent.min < 0 && extent.max > 0;
	return <div className="market-margin-chart-wrap">
		<svg className="market-margin-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${item.name} ${metric === 'pe' ? 'PE' : '股债差'}历史走势`}>
			<defs>
				<linearGradient id="indexValuationArea" x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor="var(--blue)" stopOpacity=".18" />
					<stop offset="1" stopColor="var(--blue)" stopOpacity=".01" />
				</linearGradient>
			</defs>
			{bands && <rect className="index-valuation-band" x={left} y={y(bands.p80)} width={plotWidth} height={Math.max(1, y(bands.p20) - y(bands.p80))} />}
			{Array.from({ length: 5 }, (_, index) => {
				const ratio = index / 4;
				const gridY = top + ratio * plotHeight;
				const value = extent.max - ratio * (extent.max - extent.min);
				return <g key={index}>
					<line className="market-margin-grid" x1={left} x2={width - right} y1={gridY} y2={gridY} />
					<text className="market-margin-axis" x={left - 10} y={gridY + 4} textAnchor="end">{formatAxis(value, metric)}</text>
				</g>;
			})}
			{zeroVisible && <line className="index-valuation-zero" x1={left} x2={width - right} y1={y(0)} y2={y(0)} />}
			{bands && <line className="market-margin-percentile-grid index-valuation-median" x1={left} x2={width - right} y1={y(bands.p50)} y2={y(bands.p50)} />}
			{referenceLines.map((value) => <g key={`book-${value}`}>
				<line className="index-valuation-book-line" x1={left} x2={width - right} y1={y(value)} y2={y(value)} />
				<text className="index-valuation-book-label" x={width - right - 4} y={y(value) - 6} textAnchor="end">{value.toFixed(2)}（书内大底）</text>
			</g>)}
			<path className="market-margin-area" d={areaPath} />
			<path className="market-margin-line total" d={linePath} />
			{labelIndexes.map((index) => <text className="market-margin-date" x={x(index)} y={height - 25} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} key={points[index].date}>{formatMonthDay(points[index].date)}</text>)}
			{hovered && hoveredIndex != null && hoveredX != null && <g className="market-margin-crosshair">
				<line x1={hoveredX} x2={hoveredX} y1={top} y2={bottom} />
				<circle className="total" cx={hoveredX} cy={y(hovered.value)} r="4" />
			</g>}
			<rect className="market-margin-hover-layer" x={left} y={top} width={plotWidth} height={plotHeight} onMouseMove={handleMove} onMouseLeave={() => setHoveredIndex(null)} />
		</svg>
		{hovered && hoveredIndex != null && <div className={`market-margin-tooltip ${hoveredIndex > points.length / 2 ? 'left' : 'right'}`}>
			<strong>{hovered.date}</strong>
			{typeof hovered.pe === 'number' && <div><span>PE</span><b>{hovered.pe.toFixed(2)}</b></div>}
			{typeof hovered.dividend === 'number' && <div><span>股息率（近似）</span><b>{hovered.dividend.toFixed(2)}%</b></div>}
			{typeof hovered.bond === 'number' && <div><span>10Y 国债</span><b>{hovered.bond.toFixed(2)}%</b></div>}
			{typeof hovered.spread === 'number' && <div><span>股债差</span><b>{formatSpread(hovered.spread)}</b></div>}
		</div>}
	</div>;
}

function ValuationTable({ items, selectedCode, onSelect }: { items: IndexValuationItem[]; selectedCode: string; onSelect: (code: string) => void }) {
	return <section className="market-margin-panel index-valuation-table-panel">
		<header>
			<div>
				<span>VALUATION BOARD</span>
				<h3>核心指数估值对照</h3>
			</div>
			<small>点一行切换上方图表 · 股债差 = 股息率 − 10 年期国债收益率</small>
		</header>
		<div className="index-valuation-table-scroll" role="region" aria-label="核心指数估值与股债差，可横向滚动" tabIndex={0}>
			<div className="index-valuation-table">
				<div className="index-valuation-row head">
					<span>指数</span>
					<span>PE<MetricHint text={valuationHints.pe} /></span>
					<span>PB<MetricHint text={valuationHints.pb} /></span>
					<span>股息率<MetricHint text={valuationHints.dividendYield} /></span>
					<span>10Y 国债<MetricHint text={valuationHints.bondYield} /></span>
					<span>股债差<MetricHint text={valuationHints.spread} /></span>
					<span>PE 分位<MetricHint text={valuationHints.pePercentile} /></span>
					<span>股债差分位<MetricHint text={valuationHints.spreadPercentile} /></span>
				</div>
				{items.map((item) => <button type="button" className={`index-valuation-row ${item.code === selectedCode ? 'active' : ''}`} key={item.code} aria-pressed={item.code === selectedCode} onClick={() => onSelect(item.code)}>
					<span className="index-valuation-name">
						<strong>{item.name}</strong>
						<small>{item.code}{item.style ? ` · ${item.style}` : ''}{item.trade_date ? ` · ${item.trade_date}` : ''}</small>
					</span>
					<span title={bookHintTitle(item)}>{formatMultiple(item.pe)}{bookHint(item)}</span>
					<span>{formatMultiple(item.pb)}</span>
					<span>{formatYield(item.dividend_yield)}</span>
					<span>{formatYield(item.bond_yield)}</span>
					<strong>{formatSpread(item.spread)}</strong>
					<em>{formatPercentile(item.pe_percentile)}</em>
					<em>{formatPercentile(item.spread_percentile)}</em>
				</button>)}
			</div>
		</div>
		<footer>PE / PB / 股息率 / PE 分位来自蛋卷基金周频估值快照；10 年期国债为中债到期收益率（东财数据中心），按估值日取最近一个不晚于该日的交易日。股债差分位基于恒定派息率近似后的历史序列，只描述当前位置。</footer>
	</section>;
}

function paddedExtent(values: number[]) {
	const usable = values.filter((value) => Number.isFinite(value));
	if (!usable.length) return { min: 0, max: 1 };
	const minimum = Math.min(...usable);
	const maximum = Math.max(...usable);
	const range = maximum - minimum;
	const padding = range > 0 ? range * 0.08 : Math.max(Math.abs(maximum) * 0.05, 0.5);
	return { min: minimum - padding, max: maximum + padding };
}

function formatMultiple(value?: number | null) {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '--';
	return `${value.toFixed(2)} 倍`;
}

/** 该指数的 PE 相对书里大底区的位置提示；书里没给读数就什么都不说。 */
function bookHint(item: IndexValuationItem) {
	const position = bookBandPosition(item.pe, item.book_pe_low, item.book_pe_high);
	if (position === 'inside') return ' · 书内大底区';
	if (position === 'below') return ' · 低于书内大底';
	return '';
}

/** 书内大底区的 hover 解读：位置标签上的 title，书里没读数就不给提示。 */
function bookHintTitle(item: IndexValuationItem) {
	if (item.book_pe_low == null || item.book_pe_high == null) return undefined;
	return valuationHints.bookBand;
}

function formatBand(item: IndexValuationItem) {
	const low = item.book_pe_low;
	const high = item.book_pe_high;
	if (typeof low !== 'number' || typeof high !== 'number') return '--';
	return low === high ? low.toFixed(1) : `${low}–${high}`;
}

function formatYield(value?: number | null) {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value.toFixed(2)}%`;
}

function formatSpread(value?: number | null) {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value > 0 ? '+' : ''}${value.toFixed(2)} pct`;
}

function formatPercentile(value?: number | null) {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
	return `${value.toFixed(0)} 分位`;
}

function formatAxis(value: number, metric: Metric) {
	return metric === 'pe' ? value.toFixed(1) : value.toFixed(2);
}

function formatMonthDay(value: string) {
	const parts = value.slice(0, 10).split('-');
	return parts.length === 3 ? `${parts[1]}/${parts[2]}` : value;
}
