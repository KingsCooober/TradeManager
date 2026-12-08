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

  test('内置预设 id 唯一且包含默认与不使用壁纸', () => {
    const ids = Wallpaper.PRESETS.map(function (p) { return p.id; });
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes('default'));
    assert.ok(ids.includes('none'));
    assert.ok(ids.includes('custom'));
  });
});
