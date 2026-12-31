/* main/store/history.js — 命令式撤销/重做栈（持久化到 data/history.json）。
 *   - 每条命令 = {seq, ts, type, summary, mergeKey, effects:[{entityType, entityId, before, after}]}
 *   - 撤销/重做按 effects 的 before/after 快照回放（null 表示不存在）；
 *   - 连续的同实体同字段集合 update 合并为一条（mergeKey 相同）；
 *   - 栈上限 100（超出丢弃最旧）；新命令清空 redo；
 *   - 撤销/重做由 services 的 applyEffects 回调执行，并写审计。
 */
'use strict';

function createHistory(options) {
  const repo = options.repo;
  const limit = options.limit || 100;
  let applyEffects = options.applyEffects || null;
  function setApplier(fn) { applyEffects = fn; }

  let h = { seq: 0, undo: [], redo: [] };

  function load() {
    const d = repo.readJsonFile(repo.historyPath);
    if (d && Array.isArray(d.undo)) {
      h = { seq: d.seq || 0, undo: d.undo, redo: Array.isArray(d.redo) ? d.redo : [] };
    } else {
      h = { seq: 0, undo: [], redo: [] };
    }
    return h;
  }

  function save() { repo.writeJsonFile(repo.historyPath, h); }

  function record(cmd) {
    const ts = new Date().toISOString();
    if (cmd.type === 'update' && cmd.mergeKey && h.undo.length) {
      const top = h.undo[h.undo.length - 1];
      if (top.type === 'update' && top.mergeKey === cmd.mergeKey && top.effects.length === 1 && cmd.effects.length === 1) {
        top.effects[0].after = cmd.effects[0].after;
        top.summary = cmd.summary;
        top.ts = ts;
        h.redo = [];
        save();
        return { merged: true, seq: top.seq };
      }
    }
    h.seq += 1;
    const entry = { seq: h.seq, ts: ts, type: cmd.type, summary: cmd.summary, mergeKey: cmd.mergeKey || null, effects: cmd.effects };
    h.undo.push(entry);
    if (h.undo.length > limit) h.undo.shift();
    h.redo = [];
    save();
    return { merged: false, seq: entry.seq };
  }

  function undo() {
    if (!h.undo.length) { const e = new Error('nothing to undo'); e.code = 'NOTHING_TO_UNDO'; throw e; }
    const entry = h.undo.pop();
    applyEffects(entry.effects, 'undo');
    h.redo.push(entry);
    save();
    return entry;
  }

  function redo() {
    if (!h.redo.length) { const e = new Error('nothing to redo'); e.code = 'NOTHING_TO_REDO'; throw e; }
    const entry = h.redo.pop();
    applyEffects(entry.effects, 'redo');
    h.undo.push(entry);
    save();
    return entry;
  }

  function status() {
    return { canUndo: h.undo.length > 0, canRedo: h.redo.length > 0, undoDepth: h.undo.length, redoDepth: h.redo.length, limit: limit };
  }

  function list() {
    const items = h.undo.slice().reverse().map(function (e) {
      const one = e.effects.length === 1 ? e.effects[0] : null;
      return {
        seq: e.seq, ts: e.ts, type: e.type, summary: e.summary,
        entityType: one ? one.entityType : null, entityId: one ? one.entityId : null,
        effectCount: e.effects.length,
      };
    });
    return { items: items, limit: limit, undoDepth: h.undo.length, redoDepth: h.redo.length };
  }

  return { load: load, record: record, undo: undo, redo: redo, status: status, list: list, setApplier: setApplier };
}

module.exports = { createHistory };
