/* main/store/history.js — ALT 第二套正确实现：快照式 undo/redo（整库快照回放，不使用 effects diff）。
 * 与 reference 的命令式 effects 实现结构不同：每条命令保存 before/after 全库快照（通过 repo.exportState/importState）。
 */
'use strict';

function createHistory(options) {
  const repo = options.repo;
  const limit = options.limit || 100;
  let applyEffects = options.applyEffects || null;
  function setApplier(fn) { applyEffects = fn; }

  let h = { seq: 0, undo: [], redo: [] };
  let lastSnap = null;

  function snapNow() {
    if (typeof repo.exportState === 'function') return repo.exportState();
    return JSON.parse(JSON.stringify(repo.state));
  }
  function restore(snap) {
    if (typeof repo.importState === 'function') repo.importState(snap);
    else { repo.state = JSON.parse(JSON.stringify(snap)); repo.persist(); }
  }

  function load() {
    const d = repo.readJsonFile(repo.historyPath);
    if (d && Array.isArray(d.undo)) {
      h = { seq: d.seq || 0, undo: d.undo, redo: Array.isArray(d.redo) ? d.redo : [] };
    } else {
      h = { seq: 0, undo: [], redo: [] };
    }
    lastSnap = snapNow();
    return h;
  }

  function save() { repo.writeJsonFile(repo.historyPath, h); }

  function record(cmd) {
    const ts = new Date().toISOString();
    if (cmd.type === 'update' && cmd.mergeKey && h.undo.length) {
      const top = h.undo[h.undo.length - 1];
      if (top.type === 'update' && top.mergeKey === cmd.mergeKey) {
        top.after = snapNow();
        top.summary = cmd.summary;
        top.ts = ts;
        h.redo = [];
        lastSnap = top.after;
        save();
        return { merged: true, seq: top.seq };
      }
    }
    h.seq += 1;
    const after = snapNow();
    const entry = { seq: h.seq, ts: ts, type: cmd.type, summary: cmd.summary, mergeKey: cmd.mergeKey || null, before: lastSnap, after: after };
    h.undo.push(entry);
    if (h.undo.length > limit) h.undo.shift();
    h.redo = [];
    lastSnap = after;
    save();
    return { merged: false, seq: entry.seq };
  }

  function undo() {
    if (!h.undo.length) { const e = new Error('nothing to undo'); e.code = 'NOTHING_TO_UNDO'; throw e; }
    const entry = h.undo.pop();
    restore(entry.before);
    lastSnap = entry.before;
    h.redo.push(entry);
    save();
    return entry;
  }

  function redo() {
    if (!h.redo.length) { const e = new Error('nothing to redo'); e.code = 'NOTHING_TO_REDO'; throw e; }
    const entry = h.redo.pop();
    restore(entry.after);
    lastSnap = entry.after;
    h.undo.push(entry);
    save();
    return entry;
  }

  function status() {
    return { canUndo: h.undo.length > 0, canRedo: h.redo.length > 0, undoDepth: h.undo.length, redoDepth: h.redo.length, limit: limit };
  }

  function list() {
    const items = h.undo.slice().reverse().map(function (e) {
      return { seq: e.seq, ts: e.ts, type: e.type, summary: e.summary, entityType: null, entityId: null, effectCount: 0 };
    });
    return { items: items, limit: limit, undoDepth: h.undo.length, redoDepth: h.redo.length };
  }

  return { load: load, record: record, undo: undo, redo: redo, status: status, list: list, setApplier: setApplier };
}

module.exports = { createHistory };
