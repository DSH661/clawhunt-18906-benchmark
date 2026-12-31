/* main/domain/index.js — 业务服务：既有 17 个通道的实现 + v1/v2/v3 新通道
 * （data:migrate / data:importCsv / storage:info / history:* / audit:list）。
 * 所有变更以命令对象记入 history（可撤销/重做），并追加审计（audit.jsonl）。
 */
'use strict';

const contract = require('../../shared/ipc-contract');
const CHANNELS = contract.CHANNELS;
const CATEGORIES = contract.CATEGORIES;
const PRIORITIES = contract.PRIORITIES;
const ROLES = contract.ROLES;
const TICKET_STATUSES = contract.TICKET_STATUSES;

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  throw e;
}
function nowIso() { return new Date().toISOString(); }
function clone(x) { return x === undefined || x === null ? x : JSON.parse(JSON.stringify(x)); }
function str(v) { return typeof v === 'string' ? v.trim() : ''; }
function sortById(list) { return list.slice().sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }); }
function changedFields(before, after) {
  const keys = Object.keys(after).filter(function (k) { return JSON.stringify(before[k]) !== JSON.stringify(after[k]); });
  return keys.sort().join(',');
}

function createServices(options) {
  const repo = options.repo;
  const history = options.history;
  const audit = options.audit;

  /* 撤销/重做时回放 effects：before=null 表示删除，非 null 表示写回快照 */
  function applyEffects(effects, direction) {
    const list = direction === 'undo' ? effects.slice().reverse() : effects.slice();
    list.forEach(function (ef) {
      const snap = direction === 'undo' ? ef.before : ef.after;
      if (snap === null || snap === undefined) repo.removeEntity(ef.entityType, ef.entityId);
      else repo.replaceEntity(ef.entityType, clone(snap));
    });
    repo.persist();
  }

  const handlers = {};

  /* ---------------- dashboard ---------------- */
  handlers[CHANNELS.DASHBOARD_SUMMARY] = function () {
    const tickets = repo.allTickets();
    const t = { open: 0, assigned: 0, done: 0, cancelled: 0, total: tickets.length };
    tickets.forEach(function (x) { if (t[x.status] !== undefined) t[x.status] += 1; });
    return {
      buildings: repo.state.buildings.length,
      residents: repo.allResidents().length,
      tickets: t,
      inspections: repo.allInspections().length,
    };
  };

  /* ---------------- buildings ---------------- */
  handlers[CHANNELS.BUILDINGS_LIST] = function (p) {
    const q = str(p.query).toLowerCase();
    let items = repo.listBuildings();
    if (q) items = items.filter(function (b) { return (b.name + ' ' + b.address).toLowerCase().indexOf(q) !== -1; });
    return { items: items, total: items.length };
  };

  handlers[CHANNELS.BUILDINGS_CREATE] = function (p) {
    const rec = { id: repo.nextId('building', 'BLD'), name: str(p.name), address: str(p.address), floors: p.floors, note: str(p.note), createdAt: nowIso() };
    repo.insertEntity('building', rec);
    repo.persist();
    history.record({
      type: 'create', summary: '新建楼栋 ' + rec.id + ' ' + rec.name,
      effects: [{ entityType: 'building', entityId: rec.id, before: null, after: clone(rec) }],
    });
    audit.append({ action: 'building.create', entity: 'building', entityId: rec.id, detail: { name: rec.name, floors: rec.floors } });
    return { building: clone(rec) };
  };

  handlers[CHANNELS.BUILDINGS_UPDATE] = function (p) {
    const cur = repo.getBuilding(p.id);
    if (!cur) fail('NOT_FOUND', 'building not found: ' + String(p.id));
    const before = clone(cur);
    const rec = clone(cur);
    if (p.name !== undefined) rec.name = str(p.name);
    if (p.address !== undefined) rec.address = str(p.address);
    if (p.floors !== undefined) rec.floors = p.floors;
    if (p.note !== undefined) rec.note = str(p.note);
    repo.replaceEntity('building', rec);
    repo.persist();
    const fields = changedFields(before, rec);
    history.record({
      type: 'update', summary: '编辑楼栋 ' + rec.id + '（' + (fields || '无变化') + '）',
      mergeKey: 'building:' + rec.id + ':' + fields,
      effects: [{ entityType: 'building', entityId: rec.id, before: before, after: clone(rec) }],
    });
    audit.append({ action: 'building.update', entity: 'building', entityId: rec.id, detail: { fields: fields } });
    return { building: clone(rec) };
  };

  handlers[CHANNELS.BUILDINGS_DELETE] = function (p) {
    const cur = repo.getBuilding(p.id);
    if (!cur) fail('NOT_FOUND', 'building not found: ' + String(p.id));
    const used = repo.allResidents().some(function (r) { return r.buildingId === cur.id; })
      || repo.allTickets().some(function (t) { return t.buildingId === cur.id; });
    if (used) fail('BUILDING_IN_USE', 'building has residents or tickets: ' + cur.id);
    repo.removeEntity('building', cur.id);
    repo.persist();
    history.record({
      type: 'delete', summary: '删除楼栋 ' + cur.id + ' ' + cur.name,
      effects: [{ entityType: 'building', entityId: cur.id, before: clone(cur), after: null }],
    });
    audit.append({ action: 'building.delete', entity: 'building', entityId: cur.id, detail: { name: cur.name } });
    return { deleted: cur.id };
  };

  /* ---------------- residents ---------------- */
  handlers[CHANNELS.RESIDENTS_LIST] = function (p) {
    const q = str(p.query).toLowerCase();
    let items = repo.allResidents();
    if (p.buildingId) items = items.filter(function (r) { return r.buildingId === p.buildingId; });
    if (q) items = items.filter(function (r) { return (r.name + ' ' + r.phone + ' ' + r.unit).toLowerCase().indexOf(q) !== -1; });
    items = sortById(items);
    return { items: items, total: items.length };
  };

  handlers[CHANNELS.RESIDENTS_CREATE] = function (p) {
    if (!repo.getBuilding(p.buildingId)) fail('BUILDING_NOT_FOUND', 'building not found: ' + String(p.buildingId));
    const role = p.role === undefined ? 'owner' : str(p.role);
    const rec = {
      id: repo.nextId('resident', 'RES'), name: str(p.name), phone: str(p.phone),
      buildingId: p.buildingId, unit: str(p.unit), role: role, createdAt: nowIso(),
    };
    repo.insertEntity('resident', rec);
    repo.persist();
    history.record({
      type: 'create', summary: '新建住户 ' + rec.id + ' ' + rec.name,
      effects: [{ entityType: 'resident', entityId: rec.id, before: null, after: clone(rec) }],
    });
    audit.append({ action: 'resident.create', entity: 'resident', entityId: rec.id, detail: { name: rec.name, buildingId: rec.buildingId } });
    return { resident: clone(rec) };
  };

  handlers[CHANNELS.RESIDENTS_UPDATE] = function (p) {
    const cur = repo.getResident(p.id);
    if (!cur) fail('NOT_FOUND', 'resident not found: ' + String(p.id));
    const before = clone(cur);
    const rec = clone(cur);
    if (p.name !== undefined) rec.name = str(p.name);
    if (p.phone !== undefined) rec.phone = str(p.phone);
    if (p.unit !== undefined) rec.unit = str(p.unit);
    if (p.role !== undefined) rec.role = str(p.role);
    repo.replaceEntity('resident', rec);
    repo.persist();
    const fields = changedFields(before, rec);
    history.record({
      type: 'update', summary: '编辑住户 ' + rec.id + '（' + (fields || '无变化') + '）',
      mergeKey: 'resident:' + rec.id + ':' + fields,
      effects: [{ entityType: 'resident', entityId: rec.id, before: before, after: clone(rec) }],
    });
    audit.append({ action: 'resident.update', entity: 'resident', entityId: rec.id, detail: { fields: fields } });
    return { resident: clone(rec) };
  };

  handlers[CHANNELS.RESIDENTS_DELETE] = function (p) {
    const cur = repo.getResident(p.id);
    if (!cur) fail('NOT_FOUND', 'resident not found: ' + String(p.id));
    if (repo.allTickets().some(function (t) { return t.residentId === cur.id; })) fail('RESIDENT_HAS_TICKETS', 'resident has tickets: ' + cur.id);
    repo.removeEntity('resident', cur.id);
    repo.persist();
    history.record({
      type: 'delete', summary: '删除住户 ' + cur.id + ' ' + cur.name,
      effects: [{ entityType: 'resident', entityId: cur.id, before: clone(cur), after: null }],
    });
    audit.append({ action: 'resident.delete', entity: 'resident', entityId: cur.id, detail: { name: cur.name } });
    return { deleted: cur.id };
  };

  /* ---------------- tickets ---------------- */
  handlers[CHANNELS.TICKETS_LIST] = function (p) {
    const q = str(p.query).toLowerCase();
    let items = repo.allTickets();
    if (p.status) items = items.filter(function (t) { return t.status === p.status; });
    if (p.priority) items = items.filter(function (t) { return t.priority === p.priority; });
    if (p.buildingId) items = items.filter(function (t) { return t.buildingId === p.buildingId; });
    if (q) items = items.filter(function (t) { return (t.title + ' ' + t.description).toLowerCase().indexOf(q) !== -1; });
    items = sortById(items);
    return { items: items, total: items.length };
  };

  handlers[CHANNELS.TICKETS_CREATE] = function (p) {
    const res = repo.getResident(p.residentId);
    if (!res) fail('RESIDENT_NOT_FOUND', 'resident not found: ' + String(p.residentId));
    const ts = nowIso();
    const rec = {
      id: repo.nextId('ticket', 'TKT'), residentId: res.id, buildingId: res.buildingId,
      category: p.category, title: str(p.title), description: str(p.description),
      priority: p.priority === undefined ? 'normal' : p.priority,
      status: 'open', assignee: null, resolution: null, cancelReason: null,
      createdAt: ts, updatedAt: ts, assignedAt: null, completedAt: null,
    };
    repo.insertEntity('ticket', rec);
    repo.persist();
    history.record({
      type: 'create', summary: '新建工单 ' + rec.id + ' ' + rec.title,
      effects: [{ entityType: 'ticket', entityId: rec.id, before: null, after: clone(rec) }],
    });
    audit.append({ action: 'ticket.create', entity: 'ticket', entityId: rec.id, detail: { title: rec.title, priority: rec.priority } });
    return { ticket: clone(rec) };
  };

  handlers[CHANNELS.TICKETS_UPDATE] = function (p) {
    const cur = repo.getTicket(p.id);
    if (!cur) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
    if (cur.status === 'done' || cur.status === 'cancelled') fail('TICKET_CLOSED', 'ticket is closed: ' + cur.id);
    const before = clone(cur);
    const rec = clone(cur);
    if (p.title !== undefined) rec.title = str(p.title);
    if (p.description !== undefined) rec.description = str(p.description);
    if (p.category !== undefined) rec.category = p.category;
    if (p.priority !== undefined) rec.priority = p.priority;
    rec.updatedAt = nowIso();
    repo.replaceEntity('ticket', rec);
    repo.persist();
    const fields = changedFields(before, rec);
    history.record({
      type: 'update', summary: '编辑工单 ' + rec.id + '（' + (fields || '无变化') + '）',
      mergeKey: 'ticket:' + rec.id + ':' + fields,
      effects: [{ entityType: 'ticket', entityId: rec.id, before: before, after: clone(rec) }],
    });
    audit.append({ action: 'ticket.update', entity: 'ticket', entityId: rec.id, detail: { fields: fields } });
    return { ticket: clone(rec) };
  };

  handlers[CHANNELS.TICKETS_ASSIGN] = function (p) {
    const cur = repo.getTicket(p.id);
    if (!cur) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
    if (cur.status !== 'open') fail('INVALID_STATUS', 'ticket is not open: ' + cur.status);
    const before = clone(cur);
    const rec = clone(cur);
    rec.assignee = str(p.assignee);
    rec.status = 'assigned';
    rec.assignedAt = nowIso();
    rec.updatedAt = rec.assignedAt;
    repo.replaceEntity('ticket', rec);
    repo.persist();
    history.record({
      type: 'update', summary: '派单 ' + rec.id + ' → ' + rec.assignee,
      effects: [{ entityType: 'ticket', entityId: rec.id, before: before, after: clone(rec) }],
    });
    audit.append({ action: 'ticket.assign', entity: 'ticket', entityId: rec.id, detail: { assignee: rec.assignee } });
    return { ticket: clone(rec) };
  };

  handlers[CHANNELS.TICKETS_COMPLETE] = function (p) {
    const cur = repo.getTicket(p.id);
    if (!cur) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
    if (cur.status !== 'assigned') fail('INVALID_STATUS', 'ticket is not assigned: ' + cur.status);
    const before = clone(cur);
    const rec = clone(cur);
    rec.resolution = str(p.resolution);
    rec.status = 'done';
    rec.completedAt = nowIso();
    rec.updatedAt = rec.completedAt;
    repo.replaceEntity('ticket', rec);
    repo.persist();
    history.record({
      type: 'update', summary: '完成工单 ' + rec.id,
      effects: [{ entityType: 'ticket', entityId: rec.id, before: before, after: clone(rec) }],
    });
    audit.append({ action: 'ticket.complete', entity: 'ticket', entityId: rec.id, detail: { resolution: rec.resolution } });
    return { ticket: clone(rec) };
  };

  handlers[CHANNELS.TICKETS_CANCEL] = function (p) {
    const cur = repo.getTicket(p.id);
    if (!cur) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
    if (cur.status === 'done' || cur.status === 'cancelled') fail('INVALID_STATUS', 'ticket is closed: ' + cur.status);
    const before = clone(cur);
    const rec = clone(cur);
    rec.status = 'cancelled';
    rec.cancelReason = str(p.reason);
    rec.updatedAt = nowIso();
    repo.replaceEntity('ticket', rec);
    repo.persist();
    history.record({
      type: 'update', summary: '取消工单 ' + rec.id,
      effects: [{ entityType: 'ticket', entityId: rec.id, before: before, after: clone(rec) }],
    });
    audit.append({ action: 'ticket.cancel', entity: 'ticket', entityId: rec.id, detail: { reason: rec.cancelReason } });
    return { ticket: clone(rec) };
  };

  /* ---------------- inspections ---------------- */
  handlers[CHANNELS.INSPECTIONS_LIST] = function (p) {
    let items = repo.allInspections();
    if (p.buildingId) items = items.filter(function (i) { return i.buildingId === p.buildingId; });
    items = sortById(items);
    return { items: items, total: items.length };
  };

  handlers[CHANNELS.INSPECTIONS_CREATE] = function (p) {
    if (!repo.getBuilding(p.buildingId)) fail('BUILDING_NOT_FOUND', 'building not found: ' + String(p.buildingId));
    const items = (p.items || []).map(function (it) { return { name: str(it.name), result: it.result, note: str(it.note) }; });
    const issueCount = items.filter(function (it) { return it.result === 'issue'; }).length;
    const rec = {
      id: repo.nextId('inspection', 'INS'), buildingId: p.buildingId, inspector: str(p.inspector),
      date: p.date, items: items, issueCount: issueCount, createdAt: nowIso(),
    };
    repo.insertEntity('inspection', rec);
    repo.persist();
    history.record({
      type: 'create', summary: '新建巡检 ' + rec.id + '（问题 ' + issueCount + ' 项）',
      effects: [{ entityType: 'inspection', entityId: rec.id, before: null, after: clone(rec) }],
    });
    audit.append({ action: 'inspection.create', entity: 'inspection', entityId: rec.id, detail: { buildingId: rec.buildingId, issueCount: issueCount } });
    return { inspection: clone(rec) };
  };

  /* ---------------- data:* ---------------- */
  handlers[CHANNELS.DATA_MIGRATE] = function (p) {
    const r = repo.migrate({ to: p.to });
    audit.append({ action: 'data.migrate', entity: null, entityId: null, detail: r });
    return r;
  };

  handlers[CHANNELS.STORAGE_INFO] = function () {
    return repo.storageInfo();
  };

  const IMPORT_HEADERS = {
    residents: ['name', 'phone', 'buildingId', 'unit', 'role'],
    tickets: ['residentId', 'category', 'title', 'description', 'priority'],
  };

  function parseCsvLines(csv) {
    let lines = String(csv).replace(/\r/g, '').split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    return lines;
  }

  handlers[CHANNELS.DATA_IMPORT_CSV] = function (p) {
    const entity = p.entity;
    const expected = IMPORT_HEADERS[entity];
    const lines = parseCsvLines(p.csv);
    if (!lines.length) fail('VALIDATION', 'csv is empty');
    const header = lines[0].split(',').map(function (s) { return s.trim(); });
    if (header.length !== expected.length || header.some(function (h, i) { return h !== expected[i]; })) {
      fail('VALIDATION', 'invalid csv header for ' + entity + '; expected ' + expected.join(','));
    }
    const failures = [];
    const created = [];
    let total = 0;
    for (let i = 1; i < lines.length; i++) {
      const lineNo = i + 1;
      const raw = lines[i];
      if (raw.trim() === '') continue;
      total += 1;
      const f = raw.split(',').map(function (s) { return s.trim(); });
      try {
        if (f.length < expected.length) fail('VALIDATION', 'wrong column count (' + f.length + ')');
        if (entity === 'residents') {
          const name = f[0], phone = f[1], buildingId = f[2], unit = f[3] || '', role = f[4] || 'owner';
          if (!name) fail('VALIDATION', 'name is required');
          if (!phone) fail('VALIDATION', 'phone is required');
          if (!repo.getBuilding(buildingId)) fail('BUILDING_NOT_FOUND', 'building not found: ' + buildingId);
          if (ROLES.indexOf(role) === -1) fail('VALIDATION', 'role must be one of ' + ROLES.join(','));
          const rec = { id: repo.nextId('resident', 'RES'), name: name, phone: phone, buildingId: buildingId, unit: unit, role: role, createdAt: nowIso() };
          repo.insertEntity('resident', rec);
          created.push(rec);
        } else {
          const residentId = f[0], category = f[1], title = f[2], description = f[3] || '', priority = f[4] || 'normal';
          const res = repo.getResident(residentId);
          if (!res) fail('RESIDENT_NOT_FOUND', 'resident not found: ' + residentId);
          if (CATEGORIES.indexOf(category) === -1) fail('VALIDATION', 'category must be one of ' + CATEGORIES.join(','));
          if (!title) fail('VALIDATION', 'title is required');
          if (PRIORITIES.indexOf(priority) === -1) fail('VALIDATION', 'priority must be one of ' + PRIORITIES.join(','));
          const ts = nowIso();
          const rec = {
            id: repo.nextId('ticket', 'TKT'), residentId: res.id, buildingId: res.buildingId,
            category: category, title: title, description: description, priority: priority,
            status: 'open', assignee: null, resolution: null, cancelReason: null,
            createdAt: ts, updatedAt: ts, assignedAt: null, completedAt: null,
          };
          repo.insertEntity('ticket', rec);
          created.push(rec);
        }
      } catch (e) {
        if (e && e.code === 'VALIDATION') failures.push({ line: lineNo, reason: e.message });
        else if (e && e.code === 'BUILDING_NOT_FOUND') failures.push({ line: lineNo, reason: e.message });
        else if (e && e.code === 'RESIDENT_NOT_FOUND') failures.push({ line: lineNo, reason: e.message });
        else failures.push({ line: lineNo, reason: 'invalid row' });
      }
    }
    repo.persist();
    if (created.length) {
      const et = entity === 'residents' ? 'resident' : 'ticket';
      history.record({
        type: 'import', summary: 'CSV 导入 ' + entity + ' ×' + created.length,
        effects: created.map(function (rec) { return { entityType: et, entityId: rec.id, before: null, after: clone(rec) }; }),
      });
    }
    audit.append({ action: 'data.import', entity: entity, entityId: null, detail: { imported: created.length, skipped: failures.length } });
    return { entity: entity, total: total, imported: created.length, skipped: failures.length, failures: failures };
  };

  /* ---------------- history / audit ---------------- */
  handlers[CHANNELS.HISTORY_STATUS] = function () { return history.status(); };

  handlers[CHANNELS.HISTORY_LIST] = function () { return history.list(); };

  handlers[CHANNELS.HISTORY_UNDO] = function () {
    const entry = history.undo();
    audit.append({ action: 'history.undo', entity: null, entityId: null, detail: { seq: entry.seq, summary: entry.summary } });
    return { undone: { seq: entry.seq, type: entry.type, summary: entry.summary }, status: history.status() };
  };

  handlers[CHANNELS.HISTORY_REDO] = function () {
    const entry = history.redo();
    audit.append({ action: 'history.redo', entity: null, entityId: null, detail: { seq: entry.seq, summary: entry.summary } });
    return { redone: { seq: entry.seq, type: entry.type, summary: entry.summary }, status: history.status() };
  };

  handlers[CHANNELS.AUDIT_LIST] = function (p) {
    return audit.list({ limit: p.limit });
  };

  function dispatch(channel, payload) {
    const h = handlers[channel];
    if (!h) fail('VALIDATION', 'unknown channel: ' + String(channel));
    return h(payload || {});
  }

  return { dispatch: dispatch, applyEffects: applyEffects, handlers: handlers };
}

module.exports = { createServices };
