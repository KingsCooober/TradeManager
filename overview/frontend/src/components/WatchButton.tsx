import { type MouseEvent, useState, useSyncExternalStore } from 'react';
import { Plus } from 'lucide-react';
import type { BackendConfig } from '../lib/backend';
import { addMonitorWatch } from '../lib/monitor';
import { isWatched, subscribeWatchlist } from '../lib/watchlist-registry';
import { showNotice } from '../lib/notice';

/**
 * 全站「关注」按钮：任何能看到个股行情的地方都能一键把这只票加进监控中心关注仓。
 *
 * 状态取自 watchlist-registry（进程级只读镜像，关注仓清单/写入成功后由
 * lib/monitor.ts 回写），因此弹窗、题材雷达、龙虎榜卡片上的按钮与右键菜单、
 * 关注仓页永远同一口径：已在关注仓就收敛成静态标记，不再给第二个「加入」入口。
 */
export function WatchButton({ config, symbol, name, className = '', compact = false }: {
	config: BackendConfig | null;
	symbol: string;
	name?: string;
	className?: string;
	compact?: boolean;
}) {
	const watched = useSyncExternalStore(subscribeWatchlist, () => isWatched(symbol));
	const [busy, setBusy] = useState(false);
	const code = (symbol || '').trim();
	if (!config || !code) return null;
	const classes = `watch-button${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`;
	if (watched) {
		return <span className={`${classes} is-watched`} title="已在关注仓，可在监控中心关注仓查看">已关注</span>;
	}
	const label = (name || '').trim() || code;
	const onClick = (event: MouseEvent<HTMLButtonElement>) => {
		event.preventDefault();
		event.stopPropagation();
		if (busy) return;
		setBusy(true);
		addMonitorWatch(config, { symbol: code, name: (name || '').trim(), note: '' })
			.then(() => showNotice(`已把 ${label} 加入关注仓`))
			.catch((error: unknown) => showNotice(`加入关注仓失败：${error instanceof Error ? error.message : '请稍后重试'}`))
			.finally(() => setBusy(false));
	};
	return <button
		type="button"
		className={classes}
		title="加入关注仓，持续跟踪"
		disabled={busy}
		onClick={onClick}
	>
		<Plus size={compact ? 11 : 12} aria-hidden="true" />{busy ? '加入中…' : '关注'}
	</button>;
}
