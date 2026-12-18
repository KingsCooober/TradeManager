import { vi } from 'vitest';

/**
 * 内存版 localStorage 桩（vi.fn 包装，可断言、可临时替换实现）。
 *
 * 为什么需要它：当前 vitest + jsdom 组合下 `window.localStorage` 是无方法的
 * 惰性对象（getItem/setItem/clear 均为 undefined），直接调用会抛
 * "window.localStorage.clear is not a function"。仓库里多个测试各自手写过
 * 这份内存桩（portfolio-draft / theme / apply-portfolio-optimization /
 * PortfolioSetupForm.interaction），现在统一从这里取。
 *
 * 用法 A（jsdom 测试，替换 window.localStorage）：
 *   const ls = localStorageMock();
 *   Object.defineProperty(window, 'localStorage', { value: ls, configurable: true });
 *
 * 用法 B（无 DOM 环境用 stubGlobal）：
 *   vi.stubGlobal('window', { localStorage: localStorageMock(), dispatchEvent: vi.fn() });
 *
 * 模拟写失败（隐私模式 / 配额满）：
 *   ls.setItem.mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
 *
 * 直接查看存储内容：ls.store 是底层 Map。
 */
export function localStorageMock(): Storage & { store: Map<string, string>; getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn> } {
	const store = new Map<string, string>();
	const getItem = vi.fn((key: string) => store.get(key) ?? null);
	const setItem = vi.fn((key: string, value: string) => { store.set(key, value); });
	const stub = {
		store,
		getItem,
		setItem,
		removeItem: vi.fn((key: string) => { store.delete(key); }),
		clear: vi.fn(() => store.clear()),
		key: (index: number) => [...store.keys()][index] ?? null,
		get length() { return store.size; },
	} as unknown as Storage & { store: Map<string, string>; getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn> };
	return stub;
}
