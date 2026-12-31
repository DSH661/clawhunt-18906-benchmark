/* renderer/store.js — 单向数据流状态层：单一 state + setState + 订阅（无 Node 访问、无 DOM 访问）。 */
'use strict';
(function () {
  function createStore(initialState) {
    var state = initialState || {};
    var listeners = [];
    return {
      getState: function () { return state; },
      setState: function (patch) {
        var next = {};
        Object.keys(state).forEach(function (k) { next[k] = state[k]; });
        Object.keys(patch || {}).forEach(function (k) { next[k] = patch[k]; });
        state = next;
        listeners.slice().forEach(function (fn) { fn(state); });
      },
      subscribe: function (fn) {
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (x) { return x !== fn; }); };
      },
    };
  }
  window.RepairsStore = { createStore: createStore };
})();
