'use strict';

// 书籍阅读页（book.html）静态约束测试：
// 这几条是踩过的坑，防止后续改动回归。
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..', 'public');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 书籍 PDF 与 OCR 文字版都是版权内容 + 大文件，在 .gitignore 里，不进仓库。
// 干净克隆（CI / 新机器）上这两份文件不存在 —— 相关断言必须跳过而不是失败，
// 否则 npm test 在任何没手工拷过资源的机器上必红（之前就是 4 条 fail）。
const BOOK_PDF = path.join(root, 'book', 'lida-xiao-investment-strategy-3e.pdf');
const BOOK_HTML = path.join(root, 'book', 'content.html');
const hasPdf = fs.existsSync(BOOK_PDF);
const hasText = fs.existsSync(BOOK_HTML);
const SKIP_NO_PDF = hasPdf ? false : '缺少本地书籍 PDF（已 gitignore，不进仓库）';
const SKIP_NO_TEXT = hasText ? false : '缺少本地书籍文字版 content.html（已 gitignore，不进仓库）';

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

  test('PDF 与目录资源存在', { skip: SKIP_NO_PDF }, () => {
    assert.ok(fs.existsSync(BOOK_PDF), '缺少 PDF 文件');
    const toc = JSON.parse(read('book/toc.json'));
    assert.equal(toc.totalPages, 259);
    assert.ok(Array.isArray(toc.toc) && toc.toc.length > 50);
    // 目录按页码升序，跳转逻辑依赖这一点
    for (let i = 1; i < toc.toc.length; i++) {
      assert.ok(toc.toc[i].page >= toc.toc[i - 1].page, '目录页码必须升序');
    }
  });

  test('文字版 content.html 有 259 个与 PDF 页序一致的 section', { skip: SKIP_NO_TEXT }, () => {
    const html = read('book/content.html');
    // section 可带附加 class（bp-image / bp-blankpage），但 id 与 data-page 必须成对
    const pages = [...html.matchAll(/<section class="bp[^"]*" id="bp-(\d+)" data-page="(\d+)"/g)]
      .map((m) => ({ id: Number(m[1]), page: Number(m[2]) }));
    assert.equal(pages.length, 259, '应正好 259 页');
    for (let i = 0; i < pages.length; i++) {
      assert.equal(pages[i].page, i + 1, `第 ${i + 1} 页页码必须与 PDF 页序一致`);
      assert.equal(pages[i].id, i + 1);
    }
    // 目录里出现过的页，正文必须有对应锚点
    const toc = JSON.parse(read('book/toc.json'));
    const set = new Set(pages.map((p) => p.page));
    for (const item of toc.toc) {
      assert.ok(set.has(item.page), `目录「${item.title}」指向的第 ${item.page} 页在 content.html 中缺失`);
    }
    // 引用的页面图片必须真实存在
    const imgs = [...html.matchAll(/src="book\/pages\/([^"]+)"/g)].map((m) => m[1]);
    assert.ok(imgs.length > 0, '文字版应保留少量图片页（封面/目录/图表）');
    for (const name of imgs) {
      assert.ok(fs.existsSync(path.join(root, 'book', 'pages', name)), `缺少文字版图片 book/pages/${name}`);
    }
  });

  test('book.html 有文字版 / PDF 双模式切换入口', () => {
    const html = read('book.html');
    assert.match(html, /id="bookViewText"/);
    assert.match(html, /id="bookViewPdf"/);
    assert.match(html, /id="bookText"/);
    const js = read('js/book.js');
    // 文字版加载器与切换函数
    assert.match(js, /var TEXT_URL = 'book\/content\.html'/);
    assert.match(js, /async function switchView\(/);
    // 切换模式不能丢页码：先定页宽再测量再滚动
    assert.match(js, /if \(mode === 'pdf'\) applyPageWidth\(\);\s*\n\s*measurePages\(\);/);
  });

  test('文字版正文结构与章节标题来自 TOC（OCR 常丢引号）', { skip: SKIP_NO_TEXT }, () => {
    const html = read('book/content.html');
    const chapters = [...html.matchAll(/<h2 class="bp-chapter[^"]*">([^<]+)<\/h2>/g)].map((m) => m[1]);
    // 目录里的长标题会被拆成「主标题 + 副标题」两行（原书就是两行），
    // 副标题单独在 <h3 class="bp-lead">，拼回去才是完整标题
    const leads = [...html.matchAll(/<h3 class="bp-lead[^"]*">([^<]+)<\/h3>/g)].map((m) => m[1]);
    assert.ok(chapters.length > 80, `章节标题过少：${chapters.length}`);
    // 目录里的 level-2 标题必须都能在正文里找到（引号/空格差异用包含判断）
    const toc = JSON.parse(read('book/toc.json'));
    const strip = (s) => s.replace(/[\s“”"'‘’（）()\-—－一/·:：、，。？?！!]/g, '');
    const body = strip(chapters.concat(leads).join('|'));
    let missing = 0;
    for (const item of toc.toc.filter((t) => t.level === 2)) {
      const key = strip(item.title).slice(0, 8);
      if (key && !body.includes(key)) missing += 1;
    }
    assert.ok(missing <= 3, `有 ${missing} 个目录章节标题在正文里找不到`);
  });

  test('文字版版式按 PDF 实测比例还原（页面比例 / 字号 / 页眉页脚位置）', () => {
    const css = read('css/book.css');
    // 纸页比例与原 PDF 一致：471 × 704
    assert.match(css, /min-height:\s*calc\(var\(--bp-w\)\s*\*\s*1\.4934\)/);
    // 正文字号、行距、缩进
    assert.match(css, /font-size:\s*calc\(var\(--bp-w\)\s*\*\s*0\.0238\)/);
    assert.match(css, /line-height:\s*1\.763/);
    assert.match(css, /\.book-text p \{[^}]*text-indent:\s*2em/s);
    // 章标题黑体、小标题居中加粗、正文宋体
    assert.match(css, /\.book-text \.bp-chapter \{[^}]*font-size:\s*1\.8em/s);
    assert.match(css, /\.book-text \.bp-sub \{[^}]*text-align:\s*center/s);
    assert.match(css, /font-family:\s*"Songti SC",\s*"SimSun"/);
    // 页眉页脚用绝对定位贴在纸页上下（与原书位置一致），不再排在正文流里
    assert.match(css, /\.book-text \.bp-run \{[^}]*position:\s*absolute/s);
    assert.match(css, /\.book-text \.bp-foot \{[^}]*position:\s*absolute/s);
    // 窄屏改成流式，避免整页缩放把正文压到 9px
    assert.match(css, /@media \(max-width: 700px\)/);
  });

  test('文字版页眉页脚遵循原书奇偶页规则', { skip: SKIP_NO_TEXT }, () => {
    const html = read('book/content.html');
    // 奇数页页眉 = 所属「第 X 部分」（靠右），偶数页 = 书名（靠左）
    const oddRun = /<section class="bp[^"]*" id="bp-25"[^>]*><div class="bp-run bp-run-part">/;
    const evenRun = /<section class="bp[^"]*" id="bp-26"[^>]*><div class="bp-run bp-run-book">/;
    assert.match(html, oddRun);
    assert.match(html, evenRun);
    // 页脚带奇偶标记，CSS 据此把原书页码贴到外侧
    assert.match(html, /id="bp-25"[\s\S]*?<div class="bp-foot is-odd">/);
    assert.match(html, /id="bp-26"[\s\S]*?<div class="bp-foot is-even">/);
    // 长标题拆成主标题 + 副标题（原书两行），两种副标题分别标记
    assert.match(html, /<h2 class="bp-chapter has-sub">讲与听<\/h2><h3 class="bp-lead">——3000点需要坚持<\/h3>/);
    assert.match(html, /<h2 class="bp-chapter has-cont">新股破发预示市场转弱<\/h2><h3 class="bp-lead bp-lead-cont">宜从进攻变为防御<\/h3>/);
  });
});
