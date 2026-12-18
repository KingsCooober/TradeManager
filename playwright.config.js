// playwright.config.js
// Trade Manager E2E 测试配置
// 跨浏览器支持 + 多维度报告 + 错误截图/视频
const { defineConfig, devices } = require('@playwright/test');
const path = require('path');
const fs = require('fs');

// 本机有什么浏览器就用什么：开发机装的是 Chrome，另一台旧机器是 Edge。
// 两个都没有时退回默认值，让 playwright 报出明确的「需安装」错误。
const EDGE_BINARY = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const CHROME_BINARY = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browserChannel = fs.existsSync(EDGE_BINARY) ? 'msedge' : fs.existsSync(CHROME_BINARY) ? 'chrome' : 'msedge';

module.exports = defineConfig({
  testDir: './tests/e2e/specs',
  // 不匹配 utils/ pages/ fixtures/ 目录作为测试
  testIgnore: ['**/utils/**', '**/pages/**', '**/fixtures/**', '**/helpers/**'],

  // 全局超时：单个测试最长运行时间
  timeout: 30 * 1000,
  // 断言超时
  expect: { timeout: 5000 },

  // 并行执行（本地开发时）
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // CI 模式下重试 2 次，本地 0 次
  retries: process.env.CI ? 2 : 0,
  // CI 模式单 worker 避免冲突，本地多 worker
  workers: process.env.CI ? 1 : undefined,

  // 多格式报告
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never', title: 'Trade Manager E2E' }],
    ['json', { outputFile: 'playwright-report/results.json' }],
    ['junit', { outputFile: 'playwright-report/junit.xml' }],
  ],

  // 全局共享配置
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:3000',
    headless: true,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10 * 1000,
    navigationTimeout: 15 * 1000,
    // 视口默认设置
    viewport: { width: 1280, height: 720 },
    // 接受下载
    acceptDownloads: true,
  },

  // 仅使用 Edge 浏览器（用户机器只安装了 Edge）
  projects: [
    {
      // 项目名沿用 'edge'（npm scripts 里 --project=edge 引用它），实际通道按上面探测结果走。
      name: 'edge',
      use: {
        // 两者都基于 Chromium，指定本机实际存在的通道即可
        ...devices['Desktop Chrome'],
        channel: browserChannel,
      },
    },
    
  ],

  // 自动启动服务器
  webServer: {
    command: 'node server/server.js',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 30 * 1000,
    stdout: 'ignore',
    stderr: 'pipe',
  },

  // 输出目录
  outputDir: 'test-results/',
});
