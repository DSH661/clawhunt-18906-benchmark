/* renderer/render.js — 渲染层：只读 state（view + data + error），把对应视图 HTML 写入 #view-root 并同步 tab 激活态。 */
'use strict';
(function () {
  function render(state) {
    var root = document.getElementById('view-root');
    if (!root) return;
    var view = state.view || 'dashboard';
    var data = state.data || {};
    var html;
    if (state.error) {
      html = window.RepairsViews.error(state.error);
    } else if (view === 'dashboard') {
      html = window.RepairsViews.dashboard(data);
    } else if (view === 'buildings') {
      html = window.RepairsViews.buildings(data.items || []);
    } else if (view === 'residents') {
      html = window.RepairsViews.residents(data.items || []);
    } else if (view === 'tickets') {
      html = window.RepairsViews.tickets(data.items || []);
    } else if (view === 'inspections') {
      html = window.RepairsViews.inspections(data.items || []);
    } else {
      html = window.RepairsViews.error('unknown view: ' + String(view));
    }
    root.innerHTML = html;
    Array.prototype.forEach.call(document.querySelectorAll('#tabs [data-view]'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-view') === view);
    });
  }
  window.RepairsRender = { render: render };
})();
