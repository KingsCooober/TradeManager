// 指数估值页（valuation.html）
// 数据源：/api/market/valuation（后端代理蛋卷基金指数估值，2h 缓存）
//        /api/market/valuation/history?code=SH000300&days=N（自积累的百分位历史序列）
// 交互：分类筛选 + 排序主表、点击行打开详情弹窗（PE/PB 百分位历史折线）。
// 注意：本页依赖 sync.js 暴露的 window.authFetch（带 token 的 fetch）。

// ECharts 懒加载（与 daily-review.js 同款实现，独立页需要自带一份）
var VAL_ECHARTS_CDN = 'https://cdn.jsdelivr.net/npm/echarts@5.5.0/dist/echarts.min.js';
var valEchartsLoadPromise = null;
function loadValEcharts() {
  if (window.echarts) return Promise.resolve(window.echarts);
  if (valEchartsLoadPromise) return valEchartsLoadPromise;
  valEchartsLoadPromise = new Promise(function (resolve, reject) {
    var script = document.createElement('script');
    script.src = VAL_ECHARTS_CDN;
    script.onload = function () { resolve(window.echarts); };
    script.onerror = function () { valEchartsLoadPromise = null; reject(new Error('ECharts 加载失败（请检查网络）')); };
    document.head.appendChild(script);
  });
  return valEchartsLoadPromise;
}

// 估值温度色（与 daily-review.js 的 drValuationColor 同口径）
function valColor(p) {
  if (p == null) return '#8e8e93';
  if (p < 10) return '#32ade6';
  if (p < 30) return '#30d158';
  if (p < 50) return '#a3d977';
  if (p < 70) return '#ff9f0a';
  if (p < 80) return '#ff453a';
  return '#d70015';
}
function valLabel(p) {
  if (p == null) return { text: '--', color: '#8e8e93' };
  if (p < 10) return { text: '极冷', color: '#32ade6' };
  if (p < 30) return { text: '低估', color: '#30d158' };
  if (p < 50) return { text: '偏低', color: '#a3d977' };
  if (p < 70) return { text: '合理', color: '#ff9f0a' };
  if (p < 70 + 10) return { text: '偏热', color: '#ff453a' };
  return { text: '高估', color: '#d70015' };
}

// 分类映射（蛋卷 63 指数按名称关键词归类；未命中归入行业/主题）
var VAL_CATEGORY_RULES = [
  { cat: 'dividend',  keys: ['红利', '股息', '价值', '基本面', '央视', '央企', '国企', '标普红利', '50AH优选'] },
  { cat: 'overseas',  keys: ['标普500', '标普质量', '纳指', '日经', '德国', '法国', '英国', '中概', '恒生', '香港', '中国互联', '海外', '黄金', '原油', '美国', 'MSCI印度'] },
  { cat: 'broad',     keys: ['沪深300', '中证500', '中证800', '中证1000', '中证2000', '中证全指', '上证50', '科创50', '科创创业', '创业板', '北证', '深证', '上证180', 'A50', '双创', 'MSCI中国', '国证A指', '中证100'] }
];
function valCategory(item) {
  var name = item.name || '';
  for (var i = 0; i < VAL_CATEGORY_RULES.length; i++) {
    var rule = VAL_CATEGORY_RULES[i];
    for (var j = 0; j < rule.keys.length; j++) {
      if (name.indexOf(rule.keys[j]) >= 0) return rule.cat;
    }
  }
  return 'industry';
}

// ---------- 数据与状态 ----------

var valData = null;          // { count, updatedAt, items }
var valActiveCat = 'all';    // 当前分类
var valModalChartInst = null;

// 拉取快照并渲染（force=true 绕过服务器 2h 缓存）
function loadValuation(force) {
  var wrap = document.getElementById('valTableWrap');
  if (!wrap) return;
  if (!force) wrap.innerHTML = '<div class="val-loading">估值数据加载中…（数据源：蛋卷基金指数估值，每日更新）</div>';
  return (typeof window.authFetch === 'function' ? window.authFetch : fetch)(
    '/api/market/valuation' + (force ? '?force=1' : ''), { method: 'GET' })
    .then(function (r) {
      if (!r.ok) throw new Error('接口返回 ' + r.status);
      return r.json();
    })
    .then(function (data) {
      valData = data;
      renderValuationThermo();
      renderValuationTable();
      return data;
    })
    .catch(function (e) {
      console.warn('[valuation] 加载失败:', e.message);
      wrap.innerHTML = '<div class="val-loading">加载失败：' + e.message +
        '（<a href="javascript:void(0)" onclick="loadValuation(true);return false;">重试</a>）</div>';
      return null;
    });
}

// ---------- 顶部全市场温度计 ----------

// 市场温度 = 全部有 PE 百分位的指数取中位数（比均值抗极值；科创50 PE105 这种不拖偏）
function renderValuationThermo() {
  if (!valData || !valData.items) return;
  var items = valData.items.filter(function (i) { return i.pePct != null; });
  if (!items.length) return;
  var pcts = items.map(function (i) { return i.pePct * 100; }).sort(function (a, b) { return a - b; });
  var mid = pcts[Math.floor(pcts.length / 2)];
  var midR = Math.round(mid);
  var color = valColor(midR);
  var label = valLabel(midR);

  var big = document.getElementById('valMarketTemp');
  var sub = document.getElementById('valMarketTempLabel');
  if (big) {
    big.textContent = midR + '°';
    big.style.color = color;
  }
  if (sub) {
    sub.textContent = label.text + ' · ' + items.length + ' 个指数中位 PE 百分位';
    sub.style.color = color;
  }

  // 迷你走势：全部指数中位百分位（valuation_history 只有自积累数据，起步为空，逐步长出来）
  loadValMarketTrendChart(midR, color);
}

// 温度计右侧迷你历史折线（近 365 行，数据不足时只画有点的部分）
function loadValMarketTrendChart(currentMid, currentColor) {
  var el = document.getElementById('valThermoChart');
  if (!el) return;
  loadValEcharts().then(function (echarts) {
    return (typeof window.authFetch === 'function' ? window.authFetch : fetch)(
      '/api/market/valuation/history?code=SH000300&days=365', { method: 'GET' })
      .then(function (r) { return r.ok ? r.json() : { data: [] }; })
      .then(function (hist) {
        if (!el) return;
        if (valModalChartInst && valModalChartInst.dom === el) return; // 复用
        if (!el.__inst) el.__inst = echarts.init(el);
        var chart = el.__inst;
        var series = (hist.data || []).map(function (row) {
          var hit = (row.items || []).find(function (i) { return i.code === 'SH000300'; });
          return hit && hit.pePct != null ? [row.date, Math.round(hit.pePct * 100)] : null;
        }).filter(Boolean);
        chart.clear();
        chart.setOption({
          grid: { left: 34, right: 10, top: 14, bottom: 20 },
          tooltip: {
            show: series.length > 0,
            trigger: 'axis',
            formatter: function (ps) {
              var p = ps[0];
              return p.axisValue + '<br/>沪深300 PE 温度：<b style="color:' + valColor(p.value[1]) + '">' + p.value[1] + '°</b>';
            }
          },
          xAxis: {
            type: 'category',
            data: series.map(function (d) { return d[0]; }),
            axisLabel: { fontSize: 10, color: '#8e8e93', formatter: function (v) { return v.slice(5); } },
            axisLine: { show: false },
            axisTick: { show: false }
          },
          yAxis: {
            type: 'value',
            min: 0,
            max: 100,
            splitLine: { lineStyle: { color: 'rgba(128,128,128,0.12)' } },
            axisLabel: { fontSize: 10, color: '#8e8e93', formatter: '{value}°' }
          },
          series: [{
            type: 'line',
            data: series.map(function (d) { return d[1]; }),
            showSymbol: false,
            lineStyle: { color: currentColor, width: 2 },
            areaStyle: {
              color: {
                type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                colorStops: [
                  { offset: 0, color: currentColor + '44' },
                  { offset: 1, color: currentColor + '05' }
                ]
              }
            }
          }],
          // 暂无历史数据时的占位提示
          graphic: series.length === 0 ? [{
            type: 'text', left: 'center', top: 'middle',
            style: { text: '百分位历史从部署日开始积累（蛋卷只提供当下快照）\n约需 2~4 周形成可见走势', fill: '#8e8e93', fontSize: 12, align: 'center', lineHeight: 20 }
          }] : []
        });
      });
  }).catch(function (e) {
    console.warn('[valuation] 温度走势加载失败:', e.message);
  });
}

// ---------- 主表 ----------

function setupValFilters() {
  var group = document.getElementById('valFilterGroup');
  if (!group) return;
  group.addEventListener('click', function (e) {
    var btn = e.target.closest('.val-filter-btn');
    if (!btn) return;
    valActiveCat = btn.dataset.cat || 'all';
    group.querySelectorAll('.val-filter-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
    renderValuationTable();
  });
}

function renderValuationTable() {
  var wrap = document.getElementById('valTableWrap');
  if (!wrap || !valData || !valData.items) return;
  var items = valData.items.slice();
  if (valActiveCat !== 'all') {
    items = items.filter(function (i) { return valCategory(i) === valActiveCat; });
  }
  var sortKey = (document.getElementById('valSortSel') || {}).value || 'pePct';
  if (sortKey === 'name') {
    items.sort(function (a, b) { return (a.name || '').localeCompare(b.name || '', 'zh-CN'); });
  } else {
    var desc = sortKey === 'pePctDesc';
    var key = desc ? 'pePct' : sortKey.replace(/Desc$/, '');
    items.sort(function (a, b) {
      var av = a[key], bv = b[key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;   // 无数据排最后
      if (bv == null) return -1;
      return desc ? bv - av : av - bv;
    });
  }

  var html = '<div class="val-table-wrap"><table class="val-table"><thead><tr>' +
    '<th>指数</th><th>代码</th><th>PE</th><th>PE 百分位</th><th>PB</th><th>PB 百分位</th><th>股息率</th><th>蛋卷评级</th><th>温度</th>' +
    '</tr></thead><tbody>';
  items.forEach(function (i) {
    var peP = (i.pePct != null) ? Math.round(i.pePct * 100) : null;
    var pbP = (i.pbPct != null) ? Math.round(i.pbPct * 100) : null;
    var label = valLabel(peP);
    var peColor = valColor(peP);
    var pbColor = valColor(pbP);
    var dy = (i.dividendYield != null) ? (i.dividendYield * 100).toFixed(2) + '%' : '--';
    var evaMap = { low: '低估', mid: '适中', high: '高估' };
    html += '<tr onclick="openValuationModal(\'' + i.code + '\')">' +
      '<td class="val-t-name">' + (i.name || '--') + '</td>' +
      '<td class="val-t-code">' + i.code + '</td>' +
      '<td>' + (i.pe != null ? i.pe : '--') + '</td>' +
      '<td><span class="val-t-cell-val" style="color:' + peColor + ';font-weight:600">' + (peP != null ? peP + '%' : '--') +
        '<span class="val-mini-track"><span class="val-mini-bar" style="width:' + (peP != null ? peP : 0) + '%;background:' + peColor + '"></span></span></span></td>' +
      '<td>' + (i.pb != null ? i.pb : '--') + '</td>' +
      '<td><span class="val-t-cell-val" style="color:' + pbColor + '">' + (pbP != null ? pbP + '%' : '--') +
        '<span class="val-mini-track"><span class="val-mini-bar" style="width:' + (pbP != null ? pbP : 0) + '%;background:' + pbColor + '"></span></span></span></td>' +
      '<td>' + dy + '</td>' +
      '<td>' + (evaMap[i.evaType] || '--') + '</td>' +
      '<td><span class="val-t-label" style="color:' + label.color + ';border-color:' + label.color + '55;background:' + label.color + '18">' + label.text + '</span></td>' +
      '</tr>';
  });
  html += '</tbody></table></div>';
  wrap.innerHTML = html;

  var upd = document.getElementById('valUpdatedAt');
  if (upd && valData.updatedAt) {
    upd.textContent = '数据日期 ' + new Date(valData.updatedAt).toLocaleDateString('zh-CN') + ' · ' + items.length + ' 个指数';
  }
}

// ---------- 详情弹窗 ----------

function openValuationModal(code) {
  if (!valData || !valData.items) return;
  var item = valData.items.find(function (i) { return i.code === code; });
  if (!item) return;
  var mask = document.getElementById('valModalMask');
  if (!mask) return;
  mask.classList.add('open');
  document.getElementById('valModalTitle').textContent = item.name + '（' + item.code + '）';

  var peP = (item.pePct != null) ? Math.round(item.pePct * 100) : null;
  var pbP = (item.pbPct != null) ? Math.round(item.pbPct * 100) : null;
  var meta = 'PE <b>' + (item.pe != null ? item.pe : '--') + '</b>（百分位 <b style="color:' + valColor(peP) + '">' + (peP != null ? peP + '%' : '--') + '</b>）· ' +
    'PB <b>' + (item.pb != null ? item.pb : '--') + '</b>（百分位 <b style="color:' + valColor(pbP) + '">' + (pbP != null ? pbP + '%' : '--') + '</b>）· ' +
    'ROE ' + (item.roe != null ? (item.roe * 100).toFixed(2) + '%' : '--') + ' · ' +
    '股息率 ' + (item.dividendYield != null ? (item.dividendYield * 100).toFixed(2) + '%' : '--');
  document.getElementById('valModalMeta').innerHTML = meta;

  var hint = document.getElementById('valModalHint');
  hint.textContent = '历史序列自服务器部署日起积累（蛋卷仅提供当下快照）；数据不足时以占位提示显示。';

  loadValEcharts().then(function (echarts) {
    return (typeof window.authFetch === 'function' ? window.authFetch : fetch)(
      '/api/market/valuation/history?code=' + encodeURIComponent(code) + '&days=730', { method: 'GET' })
      .then(function (r) { return r.ok ? r.json() : { data: [] }; })
      .then(function (hist) {
        var rows = (hist.data || []).map(function (row) {
          var hit = (row.items || []).find(function (i) { return i.code === code; });
          return hit ? { date: row.date, pe: hit.pe, pePct: hit.pePct, pb: hit.pb, pbPct: hit.pbPct } : null;
        }).filter(Boolean);
        var chartEl = document.getElementById('valModalChart');
        if (valModalChartInst) { valModalChartInst.dispose(); valModalChartInst = null; }
        valModalChartInst = echarts.init(chartEl);
        var peSeries = rows.map(function (r) { return r.pePct != null ? [r.date, Math.round(r.pePct * 100)] : null; }).filter(Boolean);
        var pbSeries = rows.map(function (r) { return r.pbPct != null ? [r.date, Math.round(r.pbPct * 100)] : null; }).filter(Boolean);
        var dates = rows.map(function (r) { return r.date; });
        valModalChartInst.setOption({
          grid: { left: 40, right: 14, top: 30, bottom: 28 },
          legend: {
            top: 2,
            data: ['PE 温度', 'PB 温度'],
            textStyle: { fontSize: 11, color: '#8e8e93' }
          },
          tooltip: {
            trigger: 'axis',
            formatter: function (ps) {
              var out = ps[0].axisValue;
              ps.forEach(function (p) {
                out += '<br/>' + p.marker + p.seriesName + '：<b style="color:' + valColor(p.value[1]) + '">' + p.value[1] + '°</b>';
              });
              return out;
            }
          },
          xAxis: {
            type: 'category',
            data: dates,
            axisLabel: { fontSize: 10, color: '#8e8e93', formatter: function (v) { return v.slice(5); } }
          },
          yAxis: {
            type: 'value', min: 0, max: 100,
            splitLine: { lineStyle: { color: 'rgba(128,128,128,0.12)' } },
            axisLabel: { fontSize: 10, color: '#8e8e93', formatter: '{value}°' }
          },
          series: [
            {
              name: 'PE 温度', type: 'line', data: peSeries, showSymbol: false,
              lineStyle: { color: '#3478f6', width: 2 }
            },
            {
              name: 'PB 温度', type: 'line', data: pbSeries, showSymbol: false,
              lineStyle: { color: '#ab47bc', width: 2 }
            }
          ],
          graphic: rows.length === 0 ? [{
            type: 'text', left: 'center', top: 'middle',
            style: { text: '该指数的历史序列还在积累中\n（首次部署后每日一点，逐步形成走势）', fill: '#8e8e93', fontSize: 13, align: 'center', lineHeight: 22 }
          }] : []
        });
      });
  }).catch(function (e) {
    document.getElementById('valModalHint').textContent = '历史序列加载失败：' + e.message;
  });
}

function closeValuationModal() {
  var mask = document.getElementById('valModalMask');
  if (mask) mask.classList.remove('open');
  if (valModalChartInst) { valModalChartInst.dispose(); valModalChartInst = null; }
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeValuationModal();
});

// ---------- 初始化 ----------

window.addEventListener('DOMContentLoaded', function () {
  setupValFilters();
  loadValuation(false);
});
