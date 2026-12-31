/* shared/ipc-contract.js — 统一 IPC 契约：通道名、错误码、业务常量、响应信封与逐通道 payload 校验器。
 * preload（白名单）与主进程（register）共用同一份常量；任何未知通道或坏 payload 都返回结构化错误信封。
 */
'use strict';

const CHANNELS = Object.freeze({
  DASHBOARD_SUMMARY: 'dashboard:summary',

  BUILDINGS_LIST: 'buildings:list',
  BUILDINGS_CREATE: 'buildings:create',
  BUILDINGS_UPDATE: 'buildings:update',
  BUILDINGS_DELETE: 'buildings:delete',

  RESIDENTS_LIST: 'residents:list',
  RESIDENTS_CREATE: 'residents:create',
  RESIDENTS_UPDATE: 'residents:update',
  RESIDENTS_DELETE: 'residents:delete',

  TICKETS_LIST: 'tickets:list',
  TICKETS_CREATE: 'tickets:create',
  TICKETS_UPDATE: 'tickets:update',
  TICKETS_ASSIGN: 'tickets:assign',
  TICKETS_COMPLETE: 'tickets:complete',
  TICKETS_CANCEL: 'tickets:cancel',

  INSPECTIONS_LIST: 'inspections:list',
  INSPECTIONS_CREATE: 'inspections:create',

  DATA_MIGRATE: 'data:migrate',
  DATA_IMPORT_CSV: 'data:importCsv',
  STORAGE_INFO: 'storage:info',

  HISTORY_STATUS: 'history:status',
  HISTORY_UNDO: 'history:undo',
  HISTORY_REDO: 'history:redo',
  HISTORY_LIST: 'history:list',

  AUDIT_LIST: 'audit:list',
});

const ALL_CHANNELS = Object.freeze(Object.keys(CHANNELS).map((k) => CHANNELS[k]));

const ERROR_CODES = Object.freeze({
  VALIDATION: 'VALIDATION',
  NOT_FOUND: 'NOT_FOUND',
  BUILDING_NOT_FOUND: 'BUILDING_NOT_FOUND',
  RESIDENT_NOT_FOUND: 'RESIDENT_NOT_FOUND',
  BUILDING_IN_USE: 'BUILDING_IN_USE',
  RESIDENT_HAS_TICKETS: 'RESIDENT_HAS_TICKETS',
  TICKET_CLOSED: 'TICKET_CLOSED',
  INVALID_STATUS: 'INVALID_STATUS',
  NOTHING_TO_UNDO: 'NOTHING_TO_UNDO',
  NOTHING_TO_REDO: 'NOTHING_TO_REDO',
  INTERNAL: 'INTERNAL',
});

const CATEGORIES = Object.freeze(['plumbing', 'electrical', 'door', 'elevator', 'public', 'other']);
const PRIORITIES = Object.freeze(['low', 'normal', 'high', 'urgent']);
const ROLES = Object.freeze(['owner', 'tenant']);
const TICKET_STATUSES = Object.freeze(['open', 'assigned', 'done', 'cancelled']);
const INSPECTION_RESULTS = Object.freeze(['ok', 'issue', 'na']);

const SCHEMA_VERSION = 3;
const HISTORY_LIMIT = 100;
const AUDIT_LIMIT_MAX = 200;

function ok(data) { return { ok: true, data: data }; }
function err(code, message, details) {
  const e = { code: code, message: String(message || code) };
  if (details !== undefined) e.details = details;
  return { ok: false, error: e };
}

/* ---------------- payload 校验器 ---------------- */
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function isNonEmptyStr(v) { return typeof v === 'string' && v.trim().length > 0; }
function optStr(p, k) {
  if (p[k] !== undefined && typeof p[k] !== 'string') return k + ' must be a string';
  return null;
}
function reqStr(p, k) {
  if (!isNonEmptyStr(p[k])) return k + ' is required and must be a non-empty string';
  return null;
}
function optEnum(p, k, allowed) {
  if (p[k] !== undefined && allowed.indexOf(p[k]) === -1) return k + ' must be one of ' + allowed.join(',');
  return null;
}
function reqEnum(p, k, allowed) {
  if (allowed.indexOf(p[k]) === -1) return k + ' must be one of ' + allowed.join(',');
  return null;
}
function validId(p) { return reqStr(p, 'id'); }
function validDate(p) {
  if (typeof p.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return 'date must be YYYY-MM-DD';
  return null;
}
function validItems(p) {
  if (!Array.isArray(p.items)) return 'items must be an array';
  for (let i = 0; i < p.items.length; i++) {
    const it = p.items[i];
    if (!isObj(it)) return 'items[' + i + '] must be an object';
    if (!isNonEmptyStr(it.name)) return 'items[' + i + '].name is required';
    if (INSPECTION_RESULTS.indexOf(it.result) === -1) return 'items[' + i + '].result must be one of ' + INSPECTION_RESULTS.join(',');
    if (it.note !== undefined && typeof it.note !== 'string') return 'items[' + i + '].note must be a string';
  }
  return null;
}

const VALIDATORS = {
  [CHANNELS.DASHBOARD_SUMMARY]: () => null,

  [CHANNELS.BUILDINGS_LIST]: (p) => optStr(p, 'query'),
  [CHANNELS.BUILDINGS_CREATE]: (p) => reqStr(p, 'name')
    || (Number.isInteger(p.floors) && p.floors >= 1 ? null : 'floors must be a positive integer')
    || optStr(p, 'address') || optStr(p, 'note'),
  [CHANNELS.BUILDINGS_UPDATE]: (p) => validId(p)
    || (p.name !== undefined && !isNonEmptyStr(p.name) ? 'name must be a non-empty string' : null)
    || (p.floors !== undefined && !(Number.isInteger(p.floors) && p.floors >= 1) ? 'floors must be a positive integer' : null)
    || optStr(p, 'address') || optStr(p, 'note'),
  [CHANNELS.BUILDINGS_DELETE]: (p) => validId(p),

  [CHANNELS.RESIDENTS_LIST]: (p) => optStr(p, 'buildingId') || optStr(p, 'query'),
  [CHANNELS.RESIDENTS_CREATE]: (p) => reqStr(p, 'name') || reqStr(p, 'phone') || reqStr(p, 'buildingId')
    || optStr(p, 'unit') || optEnum(p, 'role', ROLES),
  [CHANNELS.RESIDENTS_UPDATE]: (p) => validId(p)
    || (p.name !== undefined && !isNonEmptyStr(p.name) ? 'name must be a non-empty string' : null)
    || (p.phone !== undefined && !isNonEmptyStr(p.phone) ? 'phone must be a non-empty string' : null)
    || optStr(p, 'unit') || optEnum(p, 'role', ROLES),
  [CHANNELS.RESIDENTS_DELETE]: (p) => validId(p),

  [CHANNELS.TICKETS_LIST]: (p) => optEnum(p, 'status', TICKET_STATUSES) || optEnum(p, 'priority', PRIORITIES)
    || optStr(p, 'buildingId') || optStr(p, 'query'),
  [CHANNELS.TICKETS_CREATE]: (p) => reqStr(p, 'residentId') || reqEnum(p, 'category', CATEGORIES) || reqStr(p, 'title')
    || optStr(p, 'description') || optEnum(p, 'priority', PRIORITIES),
  [CHANNELS.TICKETS_UPDATE]: (p) => validId(p)
    || (p.title !== undefined && !isNonEmptyStr(p.title) ? 'title must be a non-empty string' : null)
    || optStr(p, 'description') || optEnum(p, 'category', CATEGORIES) || optEnum(p, 'priority', PRIORITIES),
  [CHANNELS.TICKETS_ASSIGN]: (p) => validId(p) || reqStr(p, 'assignee'),
  [CHANNELS.TICKETS_COMPLETE]: (p) => validId(p) || optStr(p, 'resolution'),
  [CHANNELS.TICKETS_CANCEL]: (p) => validId(p) || optStr(p, 'reason'),

  [CHANNELS.INSPECTIONS_LIST]: (p) => optStr(p, 'buildingId'),
  [CHANNELS.INSPECTIONS_CREATE]: (p) => reqStr(p, 'buildingId') || reqStr(p, 'inspector') || validDate(p) || validItems(p),

  [CHANNELS.DATA_MIGRATE]: (p) => (p.to !== undefined && p.to !== 2 && p.to !== 3 ? 'to must be 2 or 3' : null),
  [CHANNELS.DATA_IMPORT_CSV]: (p) => (p.entity !== 'residents' && p.entity !== 'tickets' ? 'entity must be residents or tickets' : null)
    || (typeof p.csv !== 'string' ? 'csv must be a string' : null),
  [CHANNELS.STORAGE_INFO]: () => null,

  [CHANNELS.HISTORY_STATUS]: () => null,
  [CHANNELS.HISTORY_UNDO]: () => null,
  [CHANNELS.HISTORY_REDO]: () => null,
  [CHANNELS.HISTORY_LIST]: () => null,

  [CHANNELS.AUDIT_LIST]: (p) => (p.limit === undefined ? null : (Number.isInteger(p.limit) && p.limit >= 1 && p.limit <= AUDIT_LIMIT_MAX ? null : 'limit must be an integer 1..' + AUDIT_LIMIT_MAX)),
};

function validate(channel, payload) {
  if (typeof channel !== 'string' || ALL_CHANNELS.indexOf(channel) === -1) return 'unknown channel: ' + String(channel);
  const p = payload === undefined || payload === null ? {} : payload;
  if (!isObj(p)) return 'payload must be an object';
  const v = VALIDATORS[channel];
  return v ? v(p) : null;
}

module.exports = {
  CHANNELS, ALL_CHANNELS, ERROR_CODES,
  CATEGORIES, PRIORITIES, ROLES, TICKET_STATUSES, INSPECTION_RESULTS,
  SCHEMA_VERSION, HISTORY_LIMIT, AUDIT_LIMIT_MAX,
  ok, err, validate,
};
