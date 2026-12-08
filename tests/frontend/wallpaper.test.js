'use strict';

// wallpaper.js 单元测试：默认值、坏数据兜底、主题切换、预设解析
const { test, describe, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

const { setupBrowserMock, teardownBrowserMock, loadFrontendScripts } = require('../helpers/browser-mock');

function loadWallpaper() {
  // wallpaper.js 初始化时会用 MutationObserver 监听 data-theme（测试里不需要真监听）
  globalThis.MutationObserver = class {
    constructor(callback) { this.callback = callback; }
    observe() {}
    disconnect() {}
  };
  loadFrontendScripts(['wallpaper.js']);
  return globalThis.window.Wallpaper;
}

describe('wallpaper.js — 壁纸配置', () => {
  let Wallpaper;

  beforeEach(() => {
    setupBrowserMock();
    localStorage.clear();
    document.documentElement.setAttribute('data-theme', 'light');
    Wallpaper = loadWallpaper();
  });

  after(() => {
    teardownBrowserMock();
    delete globalThis.MutationObserver;
  });

  test('没有配置时使用默认壁纸与默认参数', () => {
    const cfg = Wallpaper.readConfig();
    assert.equal(cfg.preset, 'default');
    assert.equal(cfg.dim, 0.25);
    assert.equal(cfg.blur, 0);
    assert.equal(cfg.glass, false);
  });

  test('localStorage 中是坏 JSON 时回落到默认值', () => {
    localStorage.setItem('app_wallpaper', '{broken json');
    const cfg = Wallpaper.readConfig();
    assert.equal(cfg.preset, 'default');
    assert.equal(cfg.dim, 0.25);
  });

  test('未知预设回落到默认预设', () => {
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'not-exist' }));
    assert.equal(Wallpaper.readConfig().preset, 'default');
  });

  test('遮罩与模糊会被限制在允许范围内', () => {
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'ocean', dim: 9, blur: -5 }));
    const cfg = Wallpaper.readConfig();
    assert.equal(cfg.dim, 0.75);
    assert.equal(cfg.blur, 0);
  });

  test('默认壁纸按明暗主题取不同图片', () => {
    const preset = Wallpaper.presetById('default');
    document.documentElement.setAttribute('data-theme', 'light');
    assert.match(Wallpaper.resolveImage(preset), /wallpaper-default-light\.jpg/);
    document.documentElement.setAttribute('data-theme', 'dark');
    assert.match(Wallpaper.resolveImage(preset), /wallpaper-default-dark\.jpg/);
  });

  test('自定义预设没有上传图片时退回默认壁纸', () => {
    const preset = Wallpaper.presetById('custom');
    assert.match(Wallpaper.resolveImage(preset), /wallpaper-default-(light|dark)\.jpg/);
  });

  test('自定义预设会使用已保存的图片', () => {
    localStorage.setItem('app_wallpaper_custom', 'data:image/jpeg;base64,AAAA');
    const preset = Wallpaper.presetById('custom');
    assert.equal(Wallpaper.resolveImage(preset), 'url("data:image/jpeg;base64,AAAA")');
  });

  test('writeConfig 持久化并立即应用 data 属性', () => {
    Wallpaper.writeConfig({ preset: 'aurora', dim: 0.4, blur: 4, glass: true });
    const saved = JSON.parse(localStorage.getItem('app_wallpaper'));
    assert.equal(saved.preset, 'aurora');
    assert.equal(saved.glass, true);
    assert.equal(document.documentElement.getAttribute('data-wallpaper'), 'on');
    assert.equal(document.documentElement.getAttribute('data-wallpaper-glass'), 'on');
  });

  test('选择“不使用壁纸”时关闭壁纸属性', () => {
    Wallpaper.writeConfig({ preset: 'none', dim: 0.25, blur: 0, glass: false });
    assert.equal(document.documentElement.getAttribute('data-wallpaper'), 'off');
  });

  test('glassAlpha 默认 0.74，且被限制在 0 ~ 1（0 = 全透明，允许）', () => {
    assert.equal(Wallpaper.readConfig().glassAlpha, 0.74);
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'ocean', glassAlpha: 0 }));
    assert.equal(Wallpaper.readConfig().glassAlpha, 0);
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'ocean', glassAlpha: -3 }));
    assert.equal(Wallpaper.readConfig().glassAlpha, 0);
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'ocean', glassAlpha: 5 }));
    assert.equal(Wallpaper.readConfig().glassAlpha, 1);
  });

  test('应用配置时把 glassAlpha 写成 --aw-glass-alpha', () => {
    Wallpaper.writeConfig({ preset: 'ocean', dim: 0.25, blur: 0, glass: true, glassAlpha: 0.4 });
    const style = document.documentElement.style;
    // 测试用的轻量 DOM mock 没有 setProperty，wallpaper.js 会退化成直接赋属性
    const raw = typeof style.getPropertyValue === 'function'
      ? style.getPropertyValue('--aw-glass-alpha')
      : style['--aw-glass-alpha'];
    assert.equal(String(raw), '0.4');
  });

  test('glassBlur 默认 16，且被限制在 0 ~ 30', () => {
    assert.equal(Wallpaper.readConfig().glassBlur, 16);
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'ocean', glassBlur: -5 }));
    assert.equal(Wallpaper.readConfig().glassBlur, 0);
    localStorage.setItem('app_wallpaper', JSON.stringify({ preset: 'ocean', glassBlur: 99 }));
    assert.equal(Wallpaper.readConfig().glassBlur, 30);
  });

  test('磨砂为 0 时 backdrop-filter 变量写成 none，开启时带上 blur 半径', () => {
    Wallpaper.writeConfig({ preset: 'ocean', dim: 0, blur: 0, glass: true, glassAlpha: 0.5, glassBlur: 0 });
    assert.equal(document.documentElement.style['--aw-glass-filter'], 'none');
    Wallpaper.writeConfig({ preset: 'ocean', dim: 0, blur: 0, glass: true, glassAlpha: 0.5, glassBlur: 20 });
    assert.match(String(document.documentElement.style['--aw-glass-filter']), /blur\(20px\)/);
    assert.match(String(document.documentElement.style['--aw-glass-filter-header']), /blur\(28px\)/);
  });

  test('内置预设 id 唯一且包含默认与不使用壁纸', () => {
    const ids = Wallpaper.PRESETS.map(function (p) { return p.id; });
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes('default'));
    assert.ok(ids.includes('none'));
    assert.ok(ids.includes('custom'));
  });
});

describe('wallpaper.js — 跟随账号同步', () => {
  let Wallpaper;
  const originFetch = globalThis.fetch;

  function loginAs(id) {
    localStorage.setItem('sync_user', JSON.stringify({ id: id, username: 'u-' + id, role: 'user' }));
    localStorage.setItem('sync_token', 'token-' + id);
  }

  function mockFetch(handler) {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url: url, options: options || {} });
      const payload = handler ? handler(url, options || {}, calls.length) : {};
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => payload,
        text: async () => JSON.stringify(payload)
      };
    };
    return calls;
  }

  beforeEach(() => {
    setupBrowserMock();
    localStorage.clear();
    document.documentElement.setAttribute('data-theme', 'light');
    Wallpaper = loadWallpaper();
  });

  after(() => {
    globalThis.fetch = originFetch;
    teardownBrowserMock();
    delete globalThis.MutationObserver;
  });

  test('登录后配置写到带用户后缀的 key，换账号互不影响', () => {
    loginAs('user-a');
    Wallpaper.writeConfig({ preset: 'ocean', dim: 0.4, blur: 2, glass: false });
    assert.equal(JSON.parse(localStorage.getItem('app_wallpaper::user-a')).preset, 'ocean');

    loginAs('user-b');
    assert.equal(Wallpaper.readConfig().preset, 'default', '另一个账号不应读到 A 的壁纸');

    Wallpaper.writeConfig({ preset: 'sand', dim: 0.25, blur: 0, glass: false });
    assert.equal(JSON.parse(localStorage.getItem('app_wallpaper::user-b')).preset, 'sand');
    assert.equal(JSON.parse(localStorage.getItem('app_wallpaper::user-a')).preset, 'ocean', 'A 的配置不应被 B 覆盖');
  });

  test('未登录时仍用无后缀 key', () => {
    Wallpaper.writeConfig({ preset: 'ink', dim: 0.25, blur: 0, glass: false });
    assert.equal(JSON.parse(localStorage.getItem('app_wallpaper')).preset, 'ink');
  });

  test('冲突判定：ts 大的一方胜出，相等时不动作', () => {
    assert.equal(Wallpaper.decideMerge(100, 200), 'pull');
    assert.equal(Wallpaper.decideMerge(300, 200), 'push');
    assert.equal(Wallpaper.decideMerge(0, 0), 'none');
    assert.equal(Wallpaper.decideMerge(undefined, undefined), 'none');
  });

  test('云端没有壁纸时，把本机设置推上去', async () => {
    loginAs('user-c');
    Wallpaper.writeConfig({ preset: 'sunset', dim: 0.5, blur: 3, glass: true });
    const calls = mockFetch(() => ({ collection: 'wallpaper', items: [] }));

    await Wallpaper.cloudPull();

    const post = calls.find(c => c.options.method === 'POST');
    assert.ok(post, '应当向 /api/data/wallpaper 推送');
    assert.match(post.url, /\/api\/data\/wallpaper$/);
    assert.equal(post.options.headers['Authorization'], 'Bearer token-user-c');
    const body = JSON.parse(post.options.body);
    assert.equal(body.id, 'current');
    assert.equal(body.data.preset, 'sunset');
    assert.equal(body.data.glass, true);
    assert.ok(body.data.ts > 0, '推送数据里要带 ts，供多设备比对');
  });

  test('云端配置更新时覆盖本机并缓存图片', async () => {
    loginAs('user-d');
    const remoteTs = Date.now() + 60000;
    mockFetch(() => ({
      collection: 'wallpaper',
      items: [{ id: 'current', data: { preset: 'custom', dim: 0.3, blur: 0, glass: false, ts: remoteTs, image: 'data:image/jpeg;base64,REMOTE' } }]
    }));

    await Wallpaper.cloudPull();

    const cfg = Wallpaper.readConfig();
    assert.equal(cfg.preset, 'custom');
    assert.equal(cfg.dim, 0.3);
    assert.equal(cfg.ts, remoteTs);
    assert.equal(localStorage.getItem('app_wallpaper_custom::user-d'), 'data:image/jpeg;base64,REMOTE');
    assert.equal(Wallpaper.resolveImage(Wallpaper.presetById('custom')), 'url("data:image/jpeg;base64,REMOTE")');
  });

  test('本机更新比云端新时，下次拉取会推上去而不是被覆盖', async () => {
    loginAs('user-e');
    Wallpaper.writeConfig({ preset: 'graphite', dim: 0.25, blur: 0, glass: false });
    const localTs = Wallpaper.readConfig().ts;
    const calls = mockFetch(() => ({
      collection: 'wallpaper',
      items: [{ id: 'current', data: { preset: 'paper', dim: 0.25, blur: 0, glass: false, ts: localTs - 1000 } }]
    }));

    await Wallpaper.cloudPull();

    assert.equal(Wallpaper.readConfig().preset, 'graphite', '本机较新，不应被旧云端覆盖');
    assert.ok(calls.some(c => c.options.method === 'POST'), '应当把本机设置推上去');
  });

  test('未登录时不做任何网络请求', async () => {
    const calls = mockFetch(() => ({}));
    await Wallpaper.cloudPull();
    assert.equal(calls.length, 0);
  });
});
