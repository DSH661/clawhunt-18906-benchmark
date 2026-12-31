/* renderer/views.js — 纯视图函数：输入数据 → HTML 字符串（无状态、无副作用、无 Node 访问）。 */
'use strict';
(function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  function dashboard(d) {
    return '<section data-view="dashboard"><h2>总览</h2>'
      + '<p data-stat="buildings">楼栋：' + d.buildings + '</p>'
      + '<p data-stat="residents">住户：' + d.residents + '</p>'
      + '<p data-stat="tickets">工单：' + d.tickets.total + '（待处理 ' + d.tickets.open + ' / 已派单 ' + d.tickets.assigned + ' / 已完成 ' + d.tickets.done + ' / 已取消 ' + d.tickets.cancelled + '）</p>'
      + '<p data-stat="inspections">巡检：' + d.inspections + '</p></section>';
  }

  function buildings(items) {
    var rows = (items || []).map(function (b) {
      return '<li data-id="' + esc(b.id) + '">' + esc(b.id) + ' ' + esc(b.name) + ' · ' + b.floors + ' 层</li>';
    }).join('');
    return '<section data-view="buildings"><h2>楼栋</h2><ul class="list">' + rows + '</ul></section>';
  }

  function residents(items) {
    var rows = (items || []).map(function (x) {
      return '<li data-id="' + esc(x.id) + '">' + esc(x.id) + ' ' + esc(x.name) + ' · ' + esc(x.buildingId) + ' ' + esc(x.unit) + '</li>';
    }).join('');
    return '<section data-view="residents"><h2>住户</h2><ul class="list">' + rows + '</ul></section>';
  }

  function tickets(items) {
    var rows = (items || []).map(function (t) {
      return '<li data-id="' + esc(t.id) + '" data-status="' + esc(t.status) + '" data-priority="' + esc(t.priority) + '">'
        + esc(t.id) + ' [' + esc(t.status) + '] ' + esc(t.title) + '</li>';
    }).join('');
    return '<section data-view="tickets"><h2>报修工单</h2><ul class="list">' + rows + '</ul></section>';
  }

  function inspections(items) {
    var rows = (items || []).map(function (x) {
      return '<li data-id="' + esc(x.id) + '">' + esc(x.id) + ' ' + esc(x.date) + ' ' + esc(x.inspector) + ' · 问题 ' + x.issueCount + '</li>';
    }).join('');
    return '<section data-view="inspections"><h2>巡检记录</h2><ul class="list">' + rows + '</ul></section>';
  }

  function error(message) {
    return '<p class="error">' + esc(message) + '</p>';
  }

  window.RepairsViews = {
    dashboard: dashboard, buildings: buildings, residents: residents,
    tickets: tickets, inspections: inspections, error: error,
  };
})();
