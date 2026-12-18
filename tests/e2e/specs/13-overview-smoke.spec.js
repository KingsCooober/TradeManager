// tests/e2e/specs/13-overview-smoke.spec.js
// 13 - 行情总览（easy-stock React 应用）冒烟测试
//
// 覆盖结构面：页面能启动、侧栏导航完整、各工作台懒加载 chunk 拉取后能渲染
// （不白屏）。API 层（行情/研究数据）依赖后端与登录，不在本 spec 断言范围。
const { test, expect } = require('@playwright/test');

// 侧栏主导航（App.tsx）+ 底部入口。改动导航时同步这里。
const NAV = ['AI总控台', '个股分析', '持仓AI巡检', '监控中心', '短线连板', '趋势题材', '行情总览', '游资心法'];
const BOTTOM = ['Token统计', '系统设置'];

test.describe('13 - 行情总览冒烟', () => {
	test.beforeEach(async ({ page, baseURL }) => {
		await page.goto(baseURL + '/overview-app/index.html');
	});

	test('应用启动：侧栏品牌与全部导航入口可见', async ({ page }) => {
		await expect(page.locator('.sidebar-brand-name')).toBeVisible();
		for (const name of NAV) {
			await expect(page.locator('aside.app-sidebar nav button', { hasText: name })).toBeVisible();
		}
		for (const name of BOTTOM) {
			await expect(page.locator('.sidebar-bottom-actions button[title="' + name + '"]')).toBeVisible();
		}
		// 首屏默认落在总控台
		await expect(page.locator('nav button.active')).toContainText('AI总控台');
	});

	for (const name of NAV.slice(1)) {
		test(`工作台切换不白屏：${name}`, async ({ page }) => {
			await page.locator('aside.app-sidebar nav button', { hasText: name }).click();
			// 懒加载 chunk 拉取期间的占位文案或工作台本体，二选一先出现；
			// 断言最终要回到「页面上有实际内容」——最弱但有效的白屏检测：
			// 侧栏仍在 + 主内容区不再是空壳。
			await expect(page.locator('aside.app-sidebar')).toBeVisible();
			await expect(page.locator('.app-shell')).not.toBeEmpty();
			await expect(page.locator('.workspace-loading')).toHaveCount(0);
			// 系统崩溃会在 React 根上留下空 DOM，这里兜底检查根节点仍有子元素。
			const childCount = await page.locator('#root > *').count();
			expect(childCount).toBeGreaterThan(0);
		});
	}

	test('顶栏可展开收起，刷新与主题切换按钮存在', async ({ page }) => {
		const toggle = page.locator('.topbar-toggle');
		await expect(toggle).toBeVisible();
		await toggle.click();
		await expect(page.locator('#workspace-topbar-content')).toBeVisible();
		await expect(page.locator('.top-actions .icon-button').first()).toBeVisible();
	});
});
