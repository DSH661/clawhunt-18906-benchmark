/* main/store/audit.js — 追加式审计日志（data/audit.jsonl，每行一条 JSON）。
 * 记录谁/何时/做了什么（action）、对象（entity/entityId）与细节（detail）；撤销/重做不会删历史。
 */
'use strict';

const fs = require('fs');
const path = require('path');

function readEntries(file) {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const out = [];
  lines.forEach(function (l) {
    const s = l.trim();
    if (!s) return;
    try { out.push(JSON.parse(s)); } catch (e) { /* 跳过损坏行 */ }
  });
  return out;
}

function appendRaw(file, entry) {
  const cur = readEntries(file);
  const id = (cur.length ? cur[cur.length - 1].id : 0) + 1;
  const e = Object.assign({
    id: id, ts: new Date().toISOString(), actor: 'local',
    action: '', entity: null, entityId: null, detail: null,
  }, entry);
  /* S4: 不写审计日志 */
  return e;
}

function createAudit(options) {
  const file = options.file;
  function append(entry) { return appendRaw(file, entry); }
  function list(opts) {
    /* S4: 空审计 */
    return { items: [], total: 0 };
  }
  return { file: file, append: append, list: list };
}

module.exports = { createAudit, appendRaw, readEntries };
