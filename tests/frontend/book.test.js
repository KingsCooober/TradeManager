'use strict';

// 书籍阅读页（book.html）静态约束测试：
// 这几条是踩过的坑，防止后续改动回归。
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..', 'public');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('book 阅读器', () => {
  test('book.html 引入 pdf.js、book.js 与共享 header', () => {
    const html = read('book.html');
    assert.match(html, /vendor\/pdfjs\/pdf\.min\.js/);
    assert.match(html, /js\/book\.js/);
    assert.match(html, /js\/header\.js/);
    assert.match(html, /renderAppHeader\('book'\)/);
  });

  test('header.js 有书籍导航入口，且为 book 页跳过依赖 sync.js 的控件', () => {
    const js = read('js/header.js');
    assert.match(js, /href="book\.html"[^>]*data-page="book"/);
    assert.match(js, /page === 'book'/);
    // book 页未加载 sync.js：不能渲染同步指示器/同步按钮/全局搜索
    assert.match(js, /page === 'research' \|\| page === 'tutorial' \|\| page === 'strategies' \|\| page === 'book'/);
  });

  test('main.css 给 book 标签配了颜色（纯色兜底 + color-mix 玻璃态）', () => {
    const css = read('css/main.css');
    const line = css.split('\n').find((l) => l.includes('.header-tab[data-page="book"]'));
    assert.ok(line, '缺少 book 标签配色');
    assert.match(line, /background: #[0-9a-f]{6};/);
    assert.match(line, /color-mix\(in srgb, #[0-9a-f]{6} var\(--aw-tab-alpha, 100%\), transparent\)/);
  });

  test('进度同步使用 DataStore 集合，鉴权 token 每次读取（登录后立即生效）', () => {
    const js = read('js/book.js');
    assert.match(js, /COLLECTION = 'book_progress'/);
    assert.match(js, /DataStore\.collection\(COLLECTION\)/);
    assert.match(js, /DataStore\.onLogin\(\)/);
    // authFetch 里不能只捕获页面启动时的 token
    assert.match(js, /var tk = readToken\(\) \|\| token;/);
  });

  test('PDF 与目录资源存在', () => {
    const pdf = path.join(root, 'book', 'lida-xiao-investment-strategy-3e.pdf');
    assert.ok(fs.existsSync(pdf), '缺少 PDF 文件');
    const toc = JSON.parse(read('book/toc.json'));
    assert.equal(toc.totalPages, 259);
    assert.ok(Array.isArray(toc.toc) && toc.toc.length > 50);
    // 目录按页码升序，跳转逻辑依赖这一点
    for (let i = 1; i < toc.toc.length; i++) {
      assert.ok(toc.toc[i].page >= toc.toc[i - 1].page, '目录页码必须升序');
    }
  });
});
