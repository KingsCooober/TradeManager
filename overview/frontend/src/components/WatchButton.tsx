import { type MouseEvent, useState, useSyncExternalStore } from 'react';
import { Star } from 'lucide-react';
import type { BackendConfig } from '../lib/backend';
import { addMonitorWatch, removeMonitorWatch } from '../lib/monitor';
import { isWatched, subscribeWatchlist } from '../lib/watchlist-registry';
import { showNotice } from '../lib/notice';

/**
 * 全站「关注」星标：任何能看到个股行情的地方都能一键把这只票收进 / 移出监控中心关注仓。
 *
 * 图标与监控中心「关注仓」页签同一颗五角星：未关注是空心灰星，已关注是填充黄星；
 * 再次点击即取消关注。
 *
 * 状态取自 watchlist-registry（进程级只读镜像，关注仓清单/写入成功后由
 * lib/monitor.ts 回写），因此弹窗、题材雷达、龙虎榜卡片上的星标与右键菜单、
 * 关注仓页永远同一口径。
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
	const label = (name || '').trim() || code;
	const classes = `watch-button${compact ? ' compact' : ''}${watched ? ' is-watched' : ''}${className ? ` ${className}` : ''}`;
	const onClick = (event: MouseEvent<HTMLButtonElement>) => {
		event.preventDefault();
		event.stopPropagation();
		if (busy) return;
		setBusy(true);
		const request = watched
			? removeMonitorWatch(config, code).then(() => showNotice(`已把 ${label} 移出关注仓`))
			: addMonitorWatch(config, { symbol: code, name: (name || '').trim(), note: '' }).then(() => showNotice(`已把 ${label} 加入关注仓`));
		request
			.catch((error: unknown) => showNotice(`${watched ? '取消关注' : '加入关注仓'}失败：${error instanceof Error ? error.message : '请稍后重试'}`))
			.finally(() => setBusy(false));
	};
	return <button
		type="button"
		className={classes}
		aria-pressed={watched}
		aria-label={watched ? `取消关注 ${label}` : `关注 ${label}`}
		title={watched ? `${label} 已在关注仓，点击取消关注` : `把 ${label} 加入关注仓`}
		disabled={busy}
		onClick={onClick}
		// 卡片/行本身可能也是可点区域或带键盘处理（连板卡片 role=button）：
		// 空格/回车只应切换关注，不应顺手把卡片点开。
		onKeyDown={(event) => event.stopPropagation()}
	>
		<Star size={compact ? 14 : 16} fill={watched ? 'currentColor' : 'none'} strokeWidth={watched ? 1.4 : 1.8} aria-hidden="true" />
	</button>;
}
