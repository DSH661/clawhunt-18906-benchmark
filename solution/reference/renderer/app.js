/* renderer/app.js — 应用装配：store 订阅 render；tab 点击 = 一次动作（invoke 取数 → setState）；无 Node 访问。 */
'use strict';
(function () {
  var VIEW_CHANNEL = {
    dashboard: 'dashboard:summary',
    buildings: 'buildings:list',
    residents: 'residents:list',
    tickets: 'tickets:list',
    inspections: 'inspections:list',
  };

  var store = window.RepairsStore.createStore({ view: 'dashboard', data: {}, error: null });
  store.subscribe(function (s) { window.RepairsRender.render(s); });

  function invoke(channel, payload) {
    return Promise.resolve(window.repairs.invoke(channel, payload || {}));
  }

  async function load(view) {
    if (!VIEW_CHANNEL[view]) view = 'dashboard';
    var r = await invoke(VIEW_CHANNEL[view], {});
    if (r && r.ok) store.setState({ view: view, data: r.data, error: null });
    else store.setState({ view: view, data: {}, error: (r && r.error && r.error.message) || 'request failed' });
  }

  Array.prototype.forEach.call(document.querySelectorAll('#tabs [data-view]'), function (btn) {
    btn.addEventListener('click', function () { load(btn.getAttribute('data-view')); });
  });

  window.__repairsApp = { show: load, current: function () { return store.getState().view; } };
  load('dashboard');
})();
