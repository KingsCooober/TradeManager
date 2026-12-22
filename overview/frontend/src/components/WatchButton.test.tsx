// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMonitorWatch, removeMonitorWatch } from '../lib/monitor';
import { markWatched, setWatchSymbols, unmarkWatched } from '../lib/watchlist-registry';
import { WatchButton } from './WatchButton';

vi.mock('../lib/monitor', () => ({
	addMonitorWatch: vi.fn(),
	removeMonitorWatch: vi.fn(),
}));

const config = { backendUrl: 'http://localhost', token: '' };

beforeEach(() => {
	setWatchSymbols([]);
	vi.mocked(addMonitorWatch).mockImplementation(async (_config, item) => {
		// 真实实现会在成功后回写镜像，这里照样模拟，才能验证星标自动变成填充黄。
		markWatched(item.symbol, item.name);
		return { data: [] } as never;
	});
	vi.mocked(removeMonitorWatch).mockImplementation(async (_config, symbol) => {
		unmarkWatched(symbol);
		return { data: { ok: true } } as never;
	});
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('WatchButton', () => {
	it('未关注是空心星：点击后写入关注仓并变成已关注（填充星）', async () => {
		render(<WatchButton config={config} symbol="600519.SH" name="贵州茅台" />);
		const button = screen.getByRole('button', { name: '关注 贵州茅台' });
		expect(button.getAttribute('aria-pressed')).toBe('false');
		expect(button.querySelector('svg')?.getAttribute('fill')).toBe('none');
		await act(async () => { fireEvent.click(button); });
		expect(addMonitorWatch).toHaveBeenCalledWith(config, { symbol: '600519.SH', name: '贵州茅台', note: '' });
		const watched = screen.getByRole('button', { name: '取消关注 贵州茅台' });
		expect(watched.getAttribute('aria-pressed')).toBe('true');
		expect(watched.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
		expect(watched.className).toContain('is-watched');
	});

	it('已关注时再点一次即取消关注，星标回到空心', async () => {
		setWatchSymbols([{ symbol: '000001.SZ', name: '平安银行' }]);
		render(<WatchButton config={config} symbol="000001" name="平安银行" />);
		const button = screen.getByRole('button', { name: '取消关注 平安银行' });
		await act(async () => { fireEvent.click(button); });
		expect(removeMonitorWatch).toHaveBeenCalledWith(config, '000001');
		const unwatched = screen.getByRole('button', { name: '关注 平安银行' });
		expect(unwatched.getAttribute('aria-pressed')).toBe('false');
		expect(unwatched.querySelector('svg')?.getAttribute('fill')).toBe('none');
	});

	it('后端未配置或没有代码时不渲染', () => {
		const { container } = render(<WatchButton config={null} symbol="600519.SH" name="贵州茅台" />);
		expect(container.innerHTML).toBe('');
		const empty = render(<WatchButton config={config} symbol="  " name="贵州茅台" />);
		expect(empty.container.innerHTML).toBe('');
	});

	it('加入失败时给出提示，星标仍保持未关注可重试', async () => {
		vi.mocked(addMonitorWatch).mockRejectedValueOnce(new Error('网络异常'));
		render(<WatchButton config={config} symbol="300750.SZ" name="宁德时代" />);
		const button = screen.getByRole('button', { name: '关注 宁德时代' });
		await act(async () => { fireEvent.click(button); });
		expect(screen.getByRole('button', { name: '关注 宁德时代' })).toBeTruthy();
		const notice = document.getElementById('stock-menu-notice');
		expect(notice?.textContent).toContain('加入关注仓失败');
	});

	it('取消关注失败时提示，星标仍为已关注', async () => {
		setWatchSymbols([{ symbol: '300750.SZ', name: '宁德时代' }]);
		vi.mocked(removeMonitorWatch).mockRejectedValueOnce(new Error('服务不可用'));
		render(<WatchButton config={config} symbol="300750.SZ" name="宁德时代" />);
		await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消关注 宁德时代' })); });
		expect(screen.getByRole('button', { name: '取消关注 宁德时代' })).toBeTruthy();
		expect(document.getElementById('stock-menu-notice')?.textContent).toContain('取消关注失败');
	});
});
