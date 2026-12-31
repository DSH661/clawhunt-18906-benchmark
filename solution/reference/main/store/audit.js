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
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(e) + '\n');
  return e;
}

function createAudit(options) {
  const file = options.file;
  function append(entry) { return appendRaw(file, entry); }
  function list(opts) {
    const limit = Math.min((opts && opts.limit) || 50, 200);
    const all = readEntries(file);
    return { items: all.slice(-limit), total: all.length };
  }
  return { file: file, append: append, list: list };
}

module.exports = { createAudit, appendRaw, readEntries };
