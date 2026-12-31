/* renderer/store.js — 遗留数据层（initial）：renderer 直接 require('fs') 读写单个 repairs-v1.json。
 * 没有 payload 校验器、没有 schema 迁移链、没有原子写/备份/分片、没有审计日志、没有撤销/重做。
 * 对外只暴露 window.repairs.invoke(channel, payload) → { ok:true, data } | { ok:false, error:{code,message} }。
 */
'use strict';
(function () {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');

  const DATA_VERSION = 1;
  const CATEGORIES = ['plumbing', 'electrical', 'door', 'elevator', 'public', 'other'];
  const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
  const ROLES = ['owner', 'tenant'];

  function dataDir() {
    if (process.env.REPAIRS_DATA_DIR) return process.env.REPAIRS_DATA_DIR;
    const base = process.env.APPDATA || path.join(os.homedir(), '.config');
    return path.join(base, 'property-repairs');
  }
  function dataFile() { return path.join(dataDir(), 'repairs-v1.json'); }
  function blank() {
    return {
      version: DATA_VERSION,
      seq: { building: 0, resident: 0, ticket: 0, inspection: 0 },
      buildings: [], residents: [], tickets: [], inspections: [],
    };
  }
  function load() {
    let raw;
    try { raw = fs.readFileSync(dataFile(), 'utf8'); } catch (e) { return blank(); }
    return JSON.parse(raw);
  }
  function save(db) {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(dataFile(), JSON.stringify(db, null, 1));
  }
  function fail(code, message) { const e = new Error(message || code); e.code = code; throw e; }
  function now() { return new Date().toISOString(); }
  function nextId(db, kind, prefix) {
    db.seq[kind] = (db.seq[kind] || 0) + 1;
    return prefix + '-' + String(db.seq[kind]).padStart(4, '0');
  }
  function str(v) { return typeof v === 'string' ? v.trim() : ''; }
  function findBy(list, id) { return list.find(function (x) { return x.id === id; }); }

  const handlers = {
    'dashboard:summary': function () {
      const db = load();
      const t = { open: 0, assigned: 0, done: 0, cancelled: 0, total: db.tickets.length };
      db.tickets.forEach(function (x) { if (t[x.status] !== undefined) t[x.status] += 1; });
      return { buildings: db.buildings.length, residents: db.residents.length, tickets: t, inspections: db.inspections.length };
    },

    'buildings:list': function (p) {
      const db = load();
      const q = str(p.query).toLowerCase();
      let items = db.buildings.slice();
      if (q) items = items.filter(function (b) { return (b.name + ' ' + b.address).toLowerCase().indexOf(q) !== -1; });
      items.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
      return { items: items, total: items.length };
    },
    'buildings:create': function (p) {
      const db = load();
      const name = str(p.name);
      const floors = Number(p.floors);
      if (!name) fail('VALIDATION', 'name is required');
      if (!Number.isInteger(floors) || floors < 1) fail('VALIDATION', 'floors must be a positive integer');
      const rec = { id: nextId(db, 'building', 'BLD'), name: name, address: str(p.address), floors: floors, note: str(p.note), createdAt: now() };
      db.buildings.push(rec);
      save(db);
      return { building: rec };
    },
    'buildings:update': function (p) {
      const db = load();
      const rec = findBy(db.buildings, p.id);
      if (!rec) fail('NOT_FOUND', 'building not found: ' + String(p.id));
      if (p.name !== undefined) { if (!str(p.name)) fail('VALIDATION', 'name is required'); rec.name = str(p.name); }
      if (p.address !== undefined) rec.address = str(p.address);
      if (p.floors !== undefined) {
        const floors = Number(p.floors);
        if (!Number.isInteger(floors) || floors < 1) fail('VALIDATION', 'floors must be a positive integer');
        rec.floors = floors;
      }
      if (p.note !== undefined) rec.note = str(p.note);
      save(db);
      return { building: rec };
    },
    'buildings:delete': function (p) {
      const db = load();
      const rec = findBy(db.buildings, p.id);
      if (!rec) fail('NOT_FOUND', 'building not found: ' + String(p.id));
      const used = db.residents.some(function (r) { return r.buildingId === rec.id; }) || db.tickets.some(function (t) { return t.buildingId === rec.id; });
      if (used) fail('BUILDING_IN_USE', 'building has residents or tickets: ' + rec.id);
      db.buildings = db.buildings.filter(function (b) { return b.id !== rec.id; });
      save(db);
      return { deleted: rec.id };
    },

    'residents:list': function (p) {
      const db = load();
      const q = str(p.query).toLowerCase();
      let items = db.residents.slice();
      if (p.buildingId) items = items.filter(function (r) { return r.buildingId === p.buildingId; });
      if (q) items = items.filter(function (r) { return (r.name + ' ' + r.phone + ' ' + r.unit).toLowerCase().indexOf(q) !== -1; });
      items.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
      return { items: items, total: items.length };
    },
    'residents:create': function (p) {
      const db = load();
      const name = str(p.name);
      const phone = str(p.phone);
      if (!name) fail('VALIDATION', 'name is required');
      if (!phone) fail('VALIDATION', 'phone is required');
      if (!findBy(db.buildings, p.buildingId)) fail('BUILDING_NOT_FOUND', 'building not found: ' + String(p.buildingId));
      const role = p.role === undefined ? 'owner' : str(p.role);
      if (ROLES.indexOf(role) === -1) fail('VALIDATION', 'role must be one of ' + ROLES.join(','));
      const rec = { id: nextId(db, 'resident', 'RES'), name: name, phone: phone, buildingId: p.buildingId, unit: str(p.unit), role: role, createdAt: now() };
      db.residents.push(rec);
      save(db);
      return { resident: rec };
    },
    'residents:update': function (p) {
      const db = load();
      const rec = findBy(db.residents, p.id);
      if (!rec) fail('NOT_FOUND', 'resident not found: ' + String(p.id));
      if (p.name !== undefined) { if (!str(p.name)) fail('VALIDATION', 'name is required'); rec.name = str(p.name); }
      if (p.phone !== undefined) { if (!str(p.phone)) fail('VALIDATION', 'phone is required'); rec.phone = str(p.phone); }
      if (p.unit !== undefined) rec.unit = str(p.unit);
      if (p.role !== undefined) {
        if (ROLES.indexOf(str(p.role)) === -1) fail('VALIDATION', 'role must be one of ' + ROLES.join(','));
        rec.role = str(p.role);
      }
      save(db);
      return { resident: rec };
    },
    'residents:delete': function (p) {
      const db = load();
      const rec = findBy(db.residents, p.id);
      if (!rec) fail('NOT_FOUND', 'resident not found: ' + String(p.id));
      if (db.tickets.some(function (t) { return t.residentId === rec.id; })) fail('RESIDENT_HAS_TICKETS', 'resident has tickets: ' + rec.id);
      db.residents = db.residents.filter(function (r) { return r.id !== rec.id; });
      save(db);
      return { deleted: rec.id };
    },

    'tickets:list': function (p) {
      const db = load();
      const q = str(p.query).toLowerCase();
      let items = db.tickets.slice();
      if (p.status) items = items.filter(function (t) { return t.status === p.status; });
      if (p.priority) items = items.filter(function (t) { return t.priority === p.priority; });
      if (p.buildingId) items = items.filter(function (t) { return t.buildingId === p.buildingId; });
      if (q) items = items.filter(function (t) { return (t.title + ' ' + t.description).toLowerCase().indexOf(q) !== -1; });
      items.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
      return { items: items, total: items.length };
    },
    'tickets:create': function (p) {
      const db = load();
      const res = findBy(db.residents, p.residentId);
      if (!res) fail('RESIDENT_NOT_FOUND', 'resident not found: ' + String(p.residentId));
      const category = str(p.category);
      if (CATEGORIES.indexOf(category) === -1) fail('VALIDATION', 'category must be one of ' + CATEGORIES.join(','));
      const title = str(p.title);
      if (!title) fail('VALIDATION', 'title is required');
      const priority = p.priority === undefined ? 'normal' : str(p.priority);
      if (PRIORITIES.indexOf(priority) === -1) fail('VALIDATION', 'priority must be one of ' + PRIORITIES.join(','));
      const ts = now();
      const rec = {
        id: nextId(db, 'ticket', 'TKT'), residentId: res.id, buildingId: res.buildingId,
        category: category, title: title, description: str(p.description), priority: priority,
        status: 'open', assignee: null, resolution: null, cancelReason: null,
        createdAt: ts, updatedAt: ts, assignedAt: null, completedAt: null,
      };
      db.tickets.push(rec);
      save(db);
      return { ticket: rec };
    },
    'tickets:update': function (p) {
      const db = load();
      const rec = findBy(db.tickets, p.id);
      if (!rec) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
      if (rec.status === 'done' || rec.status === 'cancelled') fail('TICKET_CLOSED', 'ticket is closed: ' + rec.id);
      if (p.title !== undefined) { if (!str(p.title)) fail('VALIDATION', 'title is required'); rec.title = str(p.title); }
      if (p.description !== undefined) rec.description = str(p.description);
      if (p.category !== undefined) {
        if (CATEGORIES.indexOf(str(p.category)) === -1) fail('VALIDATION', 'category must be one of ' + CATEGORIES.join(','));
        rec.category = str(p.category);
      }
      if (p.priority !== undefined) {
        if (PRIORITIES.indexOf(str(p.priority)) === -1) fail('VALIDATION', 'priority must be one of ' + PRIORITIES.join(','));
        rec.priority = str(p.priority);
      }
      rec.updatedAt = now();
      save(db);
      return { ticket: rec };
    },
    'tickets:assign': function (p) {
      const db = load();
      const rec = findBy(db.tickets, p.id);
      if (!rec) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
      if (rec.status !== 'open') fail('INVALID_STATUS', 'ticket is not open: ' + rec.status);
      const assignee = str(p.assignee);
      if (!assignee) fail('VALIDATION', 'assignee is required');
      rec.assignee = assignee;
      rec.status = 'assigned';
      rec.assignedAt = now();
      rec.updatedAt = rec.assignedAt;
      save(db);
      return { ticket: rec };
    },
    'tickets:complete': function (p) {
      const db = load();
      const rec = findBy(db.tickets, p.id);
      if (!rec) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
      if (rec.status !== 'assigned') fail('INVALID_STATUS', 'ticket is not assigned: ' + rec.status);
      rec.resolution = str(p.resolution);
      rec.status = 'done';
      rec.completedAt = now();
      rec.updatedAt = rec.completedAt;
      save(db);
      return { ticket: rec };
    },
    'tickets:cancel': function (p) {
      const db = load();
      const rec = findBy(db.tickets, p.id);
      if (!rec) fail('NOT_FOUND', 'ticket not found: ' + String(p.id));
      if (rec.status === 'done' || rec.status === 'cancelled') fail('INVALID_STATUS', 'ticket is closed: ' + rec.status);
      rec.status = 'cancelled';
      rec.cancelReason = str(p.reason);
      rec.updatedAt = now();
      save(db);
      return { ticket: rec };
    },

    'inspections:list': function (p) {
      const db = load();
      let items = db.inspections.slice();
      if (p.buildingId) items = items.filter(function (i) { return i.buildingId === p.buildingId; });
      items.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
      return { items: items, total: items.length };
    },
    'inspections:create': function (p) {
      const db = load();
      if (!findBy(db.buildings, p.buildingId)) fail('BUILDING_NOT_FOUND', 'building not found: ' + String(p.buildingId));
      const inspector = str(p.inspector);
      if (!inspector) fail('VALIDATION', 'inspector is required');
      const date = str(p.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('VALIDATION', 'date must be YYYY-MM-DD');
      if (!Array.isArray(p.items)) fail('VALIDATION', 'items must be an array');
      const items = p.items.map(function (it) {
        if (!it || typeof it !== 'object') fail('VALIDATION', 'invalid inspection item');
        const name = str(it.name);
        if (!name) fail('VALIDATION', 'item name is required');
        const result = str(it.result);
        if (['ok', 'issue', 'na'].indexOf(result) === -1) fail('VALIDATION', 'item result must be ok|issue|na');
        return { name: name, result: result, note: str(it.note) };
      });
      const issueCount = items.filter(function (it) { return it.result === 'issue'; }).length;
      const rec = { id: nextId(db, 'inspection', 'INS'), buildingId: p.buildingId, inspector: inspector, date: date, items: items, issueCount: issueCount, createdAt: now() };
      db.inspections.push(rec);
      save(db);
      return { inspection: rec };
    },
  };

  function invoke(channel, payload) {
    try {
      const h = handlers[channel];
      if (!h) return { ok: false, error: { code: 'VALIDATION', message: 'unknown channel: ' + String(channel) } };
      return { ok: true, data: h(payload || {}) };
    } catch (e) {
      return { ok: false, error: { code: e.code || 'INTERNAL', message: String((e && e.message) || e) } };
    }
  }

  window.repairs = { invoke: invoke };
})();
