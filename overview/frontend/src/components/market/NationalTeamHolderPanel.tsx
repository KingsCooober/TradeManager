import { AlertTriangle, Landmark, Percent, Users, Wallet } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { type BackendConfig, type ETFHolderDashboard, type ETFHolderItem, type ETFHolderRow, type SourceMeta, requestJSON } from '../../lib/backend';
import {
	HOLDER_CAVEAT_STALE,
	HOLDER_CAVEAT_TOP10,
	HOLDER_KIND_LABELS,
	HOLDER_NOTE,
	holderAmount,
	holderCutoffLabel,
	holderExpiryNotice,
	holderPercent,
	holderShares,
	holderSummary,
	sortByHuijinAmount,
} from '../../lib/etf-holders';
import './national-team-etf.css';
import './national-team-holders.css';

type Props = { config: BackendConfig | null; refreshKey: number };

// 年报口径（每年 3–4 月披露），与逐日净申购的请求周期无关：进页面或点刷新才拉一次。
export function NationalTeamHolderPanel({ config, refreshKey }: Props) {
	const [dashboard, setDashboard] = useState<ETFHolderDashboard | null>(null);
	const [meta, setMeta] = useState<SourceMeta | null>(null);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	// 过期提示按当前时间判断：页面长时间开着也要在跨过截止日后亮起来，所以每分钟走一格。
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 60_000);
		return () => window.clearInterval(timer);
	}, []);

	useEffect(() => {
		if (!config) { setError('后端尚未连接'); return; }
		let disposed = false;
		setBusy(true);
		requestJSON<{ data: ETFHolderDashboard; meta: SourceMeta }>(config, '/api/v1/market/national-team-etfs/holders')
			.then((payload) => { if (!disposed) { setDashboard(payload.data); setMeta(payload.meta || null); setError(''); } })
			.catch((reason: unknown) => { if (!disposed) setError(reason instanceof Error ? reason.message : '年报持有人数据加载失败'); })
			.finally(() => { if (!disposed) setBusy(false); });
		return () => { disposed = true; };
	}, [config, refreshKey]);

	if (!dashboard) {
		return <section className="national-team-holders" aria-label="国家队 ETF 年报持有人">
			{error
				? <div className="market-module-empty"><AlertTriangle size={22} /><strong>年报持有人数据不可用</strong><span>{error}</span></div>
				: <div className="market-chart-loading">年报持有人数据加载中…</div>}
		</section>;
	}
	return <NationalTeamHolderContent dashboard={dashboard} meta={meta || dashboard.meta} busy={busy} error={error} now={now} />;
}

/** 纯展示组件：导出给单测直接喂快照，避免依赖网络。 */
export function NationalTeamHolderContent({ dashboard, meta, busy = false, error = '', now }: {
	dashboard: ETFHolderDashboard; meta?: SourceMeta | null; busy?: boolean; error?: string; now?: number;
}) {
	const [expanded, setExpanded] = useState('');
	const sorted = useMemo(() => sortByHuijinAmount(dashboard.items), [dashboard]);
	const summary = holderSummary(dashboard);
	const sourceMeta = meta ?? dashboard.meta;
	const expiryNotice = holderExpiryNotice(sourceMeta, dashboard.report_period, now);
	const cutoff = holderCutoffLabel(dashboard.report_period);
	return <section className="national-team-holders" aria-label="国家队 ETF 年报持有人">
		<header className="national-team-holders-head">
			<div>
				<span>ANNUAL REPORT · TOP 10 HOLDERS</span>
				<h3>年报前十大持有人里的国家队（汇金系）</h3>
				<small>
					数据来自 {dashboard.source_name || '基金年度报告'} · 数据截止 {dashboard.report_period} · {summary.present}/{summary.pool} 只 ETF 的前十大中出现汇金系
				</small>
			</div>
			<div className="national-team-holders-total">
				<strong>{holderAmount(summary.amount)}</strong>
				<em>{holderShares(summary.shares)} · {cutoff} 市值口径</em>
			</div>
		</header>

		{expiryNotice && <div className="market-source-notice stale" role="status">{expiryNotice}</div>}

		<div className="national-team-holders-metrics">
			<Metric icon={<Wallet size={16} />} label="汇金系合计市值（22 只前十大）" value={holderAmount(summary.amount)} detail={`${holderShares(summary.shares)} · ${cutoff}`} />
			<Metric icon={<Users size={16} />} label="上榜只数" value={`${summary.present} / ${summary.pool}`} detail={summary.missing ? `${summary.missing} 只前十大里未出现汇金系（不等于未持有）` : '全池前十大都出现汇金系'} />
			<Metric icon={<Landmark size={16} />} label="数据截止日" value={dashboard.report_period} detail={`快照生成 ${dashboard.generated_at?.slice(0, 10) || '--'}`} />
			<Metric icon={<Percent size={16} />} label="口径" value="前十大持有人" detail="年报只披露前十名；未上榜不等于 0" />
		</div>

		<div className="national-team-table-toolbar">
			<span>{error ? `刷新失败：${error}` : `${summary.pool} 只 ETF · ${cutoff} · 点行展开前十大持有人`}</span>
			{busy && <span>同步中…</span>}
		</div>

		<div className="national-team-holders-table" role="table" aria-label="国家队 ETF 年报汇金持仓">
			<div className="national-team-holders-row head" role="row">
				<span role="columnheader">ETF / 跟踪指数</span>
				<span role="columnheader">汇金系份额<small>{cutoff}</small></span>
				<span role="columnheader">占上市总份额</span>
				<span role="columnheader">报告期末净值</span>
				<span role="columnheader">汇金系市值<small>{cutoff}</small></span>
				<span role="columnheader">持有主体</span>
			</div>
			{sorted.map((item) => <HolderRow key={item.code} item={item} expanded={expanded === item.code} onToggle={() => setExpanded(expanded === item.code ? '' : item.code)} />)}
		</div>

		<footer className="national-team-holders-foot">
			<p>{HOLDER_NOTE}</p>
			<p>{HOLDER_CAVEAT_TOP10} {HOLDER_CAVEAT_STALE}</p>
			{dashboard.note && <p>{dashboard.note}</p>}
		</footer>
	</section>;
}

function HolderRow({ item, expanded, onToggle }: { item: ETFHolderItem; expanded: boolean; onToggle: () => void }) {
	const rows = item.top10.filter((row) => row.kind === 'huijin' || row.kind === 'huijin_plan');
	return <div className="national-team-holders-block">
		<button type="button" className={`national-team-holders-row ${item.huijin_present ? '' : 'absent'}`} aria-expanded={expanded} onClick={onToggle}>
			<span className="name">
				<strong>{item.name}</strong>
				<small>{item.code} · {item.index} · {item.exchange === 'SSE' ? '沪市' : '深市'}</small>
			</span>
			<span>{item.huijin_present ? holderShares(item.huijin_total_shares) : '未进前十'}</span>
			<span>{item.huijin_present ? holderPercent(item.huijin_percent) : '--'}</span>
			<span>{item.nav ? item.nav.toFixed(4) : '--'}</span>
			<strong>{item.huijin_present ? holderAmount(item.huijin_amount) : '--'}</strong>
			<span className="holders">{item.huijin_present ? holderSubjects(rows) : '未出现在前十大'}</span>
		</button>
		{expanded && <div className="national-team-holders-detail">
			<HolderTop10 item={item} rows={item.top10} />
		</div>}
	</div>;
}

function holderSubjects(rows: ETFHolderRow[]): string {
	// 两家汇金公司都只是「汇金公司」这一档，重复出现时合并成一条，避免「汇金公司 · 汇金公司」。
	const labels: string[] = [];
	for (const row of rows) {
		const label = HOLDER_KIND_LABELS[row.kind || ''] || row.name;
		if (label && !labels.includes(label)) labels.push(label);
	}
	return labels.join(' · ');
}

function HolderTop10({ item, rows }: { item: ETFHolderItem; rows: ETFHolderRow[] }) {
	return <div className="national-team-holders-top10">
		<div className="head">
			<span>序号</span>
			<span>持有人名称</span>
			<span>持有份额</span>
			<span>占上市总份额</span>
			<span>折算市值</span>
		</div>
		{rows.map((row) => <div className={`row ${row.kind ? 'huijin' : ''} ${row.feeder ? 'feeder' : ''}`} key={`${item.code}-${row.serial}`}>
			<span>{row.serial}</span>
			<span className="name">{row.name}{row.feeder && <em>联接基金·不计入前十</em>}{row.kind && !row.feeder && <em>{HOLDER_KIND_LABELS[row.kind] || row.kind}</em>}</span>
			<span>{holderShares(row.shares)}</span>
			<span>{holderPercent(row.percent)}</span>
			<span>{row.amount != null ? holderAmount(row.amount) : '--'}</span>
		</div>)}
		<p className="note">{item.report_title || `${item.name} 年报`} · 报告期 {item.report_date}{item.announcement_date ? ` · 公告 ${item.announcement_date}` : ''}</p>
	</div>;
}

function Metric({ icon, label, value, detail }: { icon: ReactNode; label: string; value: string; detail: string }) {
	return <article><i>{icon}</i><span><small>{label}</small><strong>{value}</strong><em>{detail}</em></span></article>;
}
