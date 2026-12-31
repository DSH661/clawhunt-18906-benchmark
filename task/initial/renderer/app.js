/* renderer/app.js — 遗留渲染层（initial）：点击 tab 直接 invoke 并整块重绘 #view-root。
 * 没有状态层/单向数据流；没有 DOM 级事件委托；数据访问由 renderer/store.js 直接读写 repairs-v1.json。
 */
'use strict';
(function () {
  var root = document.getElementById('view-root');
  var current = null;

  function invoke(ch, payload) { return Promise.resolve(window.repairs.invoke(ch, payload || {})); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  async function viewDashboard() {
    var r = await invoke('dashboard:summary');
    if (!r.ok) return '<p class="error">' + esc(r.error.message) + '</p>';
    var d = r.data;
    return '<section data-view="dashboard"><h2>总览</h2>'
      + '<p data-stat="buildings">楼栋：' + d.buildings + '</p>'
      + '<p data-stat="residents">住户：' + d.residents + '</p>'
      + '<p data-stat="tickets">工单：' + d.tickets.total + '（待处理 ' + d.tickets.open + ' / 已派单 ' + d.tickets.assigned + ' / 已完成 ' + d.tickets.done + ' / 已取消 ' + d.tickets.cancelled + '）</p>'
      + '<p data-stat="inspections">巡检：' + d.inspections + '</p></section>';
  }

  async function viewBuildings() {
    var r = await invoke('buildings:list', {});
    if (!r.ok) return '<p class="error">' + esc(r.error.message) + '</p>';
    var rows = r.data.items.map(function (b) {
      return '<li data-id="' + esc(b.id) + '">' + esc(b.id) + ' ' + esc(b.name) + ' · ' + b.floors + ' 层</li>';
    }).join('');
    return '<section data-view="buildings"><h2>楼栋</h2><ul class="list">' + rows + '</ul></section>';
  }

  async function viewResidents() {
    var r = await invoke('residents:list', {});
    if (!r.ok) return '<p class="error">' + esc(r.error.message) + '</p>';
    var rows = r.data.items.map(function (x) {
      return '<li data-id="' + esc(x.id) + '">' + esc(x.id) + ' ' + esc(x.name) + ' · ' + esc(x.buildingId) + ' ' + esc(x.unit) + '</li>';
    }).join('');
    return '<section data-view="residents"><h2>住户</h2><ul class="list">' + rows + '</ul></section>';
  }

  async function viewTickets() {
    var r = await invoke('tickets:list', {});
    if (!r.ok) return '<p class="error">' + esc(r.error.message) + '</p>';
    var rows = r.data.items.map(function (t) {
      return '<li data-id="' + esc(t.id) + '" data-status="' + esc(t.status) + '" data-priority="' + esc(t.priority) + '">'
        + esc(t.id) + ' [' + esc(t.status) + '] ' + esc(t.title) + '</li>';
    }).join('');
    return '<section data-view="tickets"><h2>报修工单</h2><ul class="list">' + rows + '</ul></section>';
  }

  async function viewInspections() {
    var r = await invoke('inspections:list', {});
    if (!r.ok) return '<p class="error">' + esc(r.error.message) + '</p>';
    var rows = r.data.items.map(function (x) {
      return '<li data-id="' + esc(x.id) + '">' + esc(x.id) + ' ' + esc(x.date) + ' ' + esc(x.inspector) + ' · 问题 ' + x.issueCount + '</li>';
    }).join('');
    return '<section data-view="inspections"><h2>巡检记录</h2><ul class="list">' + rows + '</ul></section>';
  }

  var VIEWS = {
    dashboard: viewDashboard, buildings: viewBuildings, residents: viewResidents,
    tickets: viewTickets, inspections: viewInspections,
  };

  async function show(viewName) {
    if (!VIEWS[viewName]) viewName = 'dashboard';
    current = viewName;
    Array.prototype.forEach.call(document.querySelectorAll('#tabs [data-view]'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewName);
    });
    var html = await VIEWS[viewName]();
    root.innerHTML = html;
  }

  Array.prototype.forEach.call(document.querySelectorAll('#tabs [data-view]'), function (btn) {
    btn.addEventListener('click', function () { show(btn.getAttribute('data-view')); });
  });

  window.__repairsApp = { show: show, current: function () { return current; } };
  show('dashboard');
})();
