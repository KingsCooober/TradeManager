// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMonitorWatch } from '../lib/monitor';
import { markWatched, setWatchSymbols } from '../lib/watchlist-registry';
import { WatchButton } from './WatchButton';

vi.mock('../lib/monitor', () => ({
	addMonitorWatch: vi.fn(),
}));

const config = { backendUrl: 'http://localhost', token: '' };

beforeEach(() => {
	setWatchSymbols([]);
	vi.mocked(addMonitorWatch).mockImplementation(async (_config, item) => {
		// 真实实现会在成功后回写镜像，这里照样模拟，才能验证按钮自动收敛成「已关注」。
		markWatched(item.symbol, item.name);
		return { data: [] } as never;
	});
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('WatchButton', () => {
	it('点击后把标的写入关注仓，并就地收敛为「已关注」', async () => {
		render(<WatchButton config={config} symbol="600519.SH" name="贵州茅台" />);
		const button = screen.getByRole('button', { name: '关注' });
		await act(async () => { fireEvent.click(button); });
		expect(addMonitorWatch).toHaveBeenCalledWith(config, { symbol: '600519.SH', name: '贵州茅台', note: '' });
		expect(screen.queryByRole('button', { name: '关注' })).toBeNull();
		expect(screen.getByText('已关注')).toBeTruthy();
	});

	it('已在关注仓时直接显示静态标记，不再给第二个加入入口', () => {
		setWatchSymbols([{ symbol: '000001.SZ', name: '平安银行' }]);
		render(<WatchButton config={config} symbol="000001" name="平安银行" />);
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.getByText('已关注')).toBeTruthy();
	});

	it('后端未配置或没有代码时不渲染', () => {
		const { container } = render(<WatchButton config={null} symbol="600519.SH" name="贵州茅台" />);
		expect(container.innerHTML).toBe('');
		const empty = render(<WatchButton config={config} symbol="  " name="贵州茅台" />);
		expect(empty.container.innerHTML).toBe('');
	});

	it('写入失败时给出提示，按钮仍可重试', async () => {
		vi.mocked(addMonitorWatch).mockRejectedValueOnce(new Error('网络异常'));
		render(<WatchButton config={config} symbol="300750.SZ" name="宁德时代" />);
		const button = screen.getByRole('button', { name: '关注' });
		await act(async () => { fireEvent.click(button); });
		expect(screen.getByRole('button', { name: '关注' })).toBeTruthy();
		const notice = document.getElementById('stock-menu-notice');
		expect(notice?.textContent).toContain('加入关注仓失败');
	});
});
