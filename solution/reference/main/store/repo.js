/* main/store/repo.js — 主进程仓储层（v2/v3）：
 *   - 按楼栋分片：data/buildings.json + data/shards/<buildingId>.json + data/meta.json；
 *   - 原子写：<file>.tmp 写完后，旧 <file> 先轮转为 <file>.bak（旧的 .bak 轮为 .bak2），再 rename 覆盖；
 *   - 损坏两级回退：主文件解析失败 → .bak → .bak2 → 空库，并记录 lastRecovery；
 *   - schema v1→v2→v3 版本化迁移链：迁移前备份原件、每步幂等、失败保持原状。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const V3 = 3;

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
function touchDir(p) { fs.mkdirSync(p, { recursive: true }); }
function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
function nowIso() { return new Date().toISOString(); }
function sortById(list) {
  return list.slice().sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
}

function createRepo(options) {
  const dataDir = options.dataDir;
  const dataRoot = path.join(dataDir, 'data');
  const shardsDir = path.join(dataRoot, 'shards');
  const backupDir = path.join(dataRoot, 'backups');
  const metaPath = path.join(dataRoot, 'meta.json');
  const buildingsPath = path.join(dataRoot, 'buildings.json');
  const historyPath = path.join(dataRoot, 'history.json');
  const auditPath = path.join(dataRoot, 'audit.jsonl');
  const legacyPath = path.join(dataDir, 'repairs-v1.json');
  const v2Paths = {
    residents: path.join(dataRoot, 'residents.json'),
    tickets: path.join(dataRoot, 'tickets.json'),
    inspections: path.join(dataRoot, 'inspections.json'),
  };

  const state = {
    schemaVersion: V3,
    seq: { building: 0, resident: 0, ticket: 0, inspection: 0 },
    buildings: [],
    shards: {},
  };
  let lastRecovery = null;
  const bootAuditEvents = [];
  const dirty = { meta: false, buildings: false, shards: new Set() };
  function markDirtyShard(bid) { if (bid) dirty.shards.add(bid); }

  /* ---------- 低层读写 ---------- */
  function readJsonFile(file) {
    const cands = [file, file + '.bak', file + '.bak2'];
    let foundAny = false;
    for (let i = 0; i < cands.length; i++) {
      if (!fs.existsSync(cands[i])) continue;
      foundAny = true;
      try {
        const data = JSON.parse(fs.readFileSync(cands[i], 'utf8'));
        if (i > 0) lastRecovery = { file: path.basename(file), source: i === 1 ? 'bak' : 'bak2', at: nowIso() };
        return data;
      } catch (e) { /* 尝试下一级 */ }
    }
    if (foundAny) lastRecovery = { file: path.basename(file), source: 'empty', at: nowIso() };
    return null;
  }

  function writeJsonFile(file, obj) {
    touchDir(path.dirname(file));
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
    if (fs.existsSync(file)) {
      if (fs.existsSync(file + '.bak')) {
        try { fs.renameSync(file + '.bak', file + '.bak2'); } catch (e) { /* ignore */ }
      }
      fs.renameSync(file, file + '.bak');
    }
    fs.renameSync(tmp, file);
  }

  /* ---------- 迁移 ---------- */
  function backupLegacyFile() {
    touchDir(backupDir);
    const dest = path.join(backupDir, 'repairs-v1.json');
    if (!fs.existsSync(dest)) fs.copyFileSync(legacyPath, dest);
    return 'data/backups/repairs-v1.json';
  }

  function readLegacyV1() {
    const raw = fs.readFileSync(legacyPath, 'utf8');
    const d = JSON.parse(raw);
    return {
      version: d.version || 1,
      seq: Object.assign({ building: 0, resident: 0, ticket: 0, inspection: 0 }, d.seq || {}),
      buildings: Array.isArray(d.buildings) ? d.buildings : [],
      residents: Array.isArray(d.residents) ? d.residents : [],
      tickets: Array.isArray(d.tickets) ? d.tickets : [],
      inspections: Array.isArray(d.inspections) ? d.inspections : [],
    };
  }

  function migrateV1toV2(v1) {
    writeJsonFile(buildingsPath, { items: v1.buildings });
    writeJsonFile(v2Paths.residents, { items: v1.residents });
    writeJsonFile(v2Paths.tickets, { items: v1.tickets });
    writeJsonFile(v2Paths.inspections, { items: v1.inspections });
    writeJsonFile(metaPath, { schemaVersion: 2, seq: v1.seq, updatedAt: nowIso() });
    return v1.seq;
  }

  function migrateV2toV3(seq) {
    const b = readJsonFile(buildingsPath) || { items: [] };
    const r = readJsonFile(v2Paths.residents) || { items: [] };
    const t = readJsonFile(v2Paths.tickets) || { items: [] };
    const i = readJsonFile(v2Paths.inspections) || { items: [] };
    const shards = {};
    function shardFor(bid) {
      if (!shards[bid]) shards[bid] = { buildingId: bid, residents: [], tickets: [], inspections: [] };
      return shards[bid];
    }
    (b.items || []).forEach(function (x) { shardFor(x.id); });
    (r.items || []).forEach(function (x) { shardFor(x.buildingId).residents.push(x); });
    (t.items || []).forEach(function (x) { shardFor(x.buildingId).tickets.push(x); });
    (i.items || []).forEach(function (x) { shardFor(x.buildingId).inspections.push(x); });
    touchDir(shardsDir);
    Object.keys(shards).forEach(function (bid) {
      writeJsonFile(path.join(shardsDir, bid + '.json'), shards[bid]);
    });
    Object.keys(v2Paths).forEach(function (k) {
      const f = v2Paths[k];
      [f, f + '.bak', f + '.bak2'].forEach(function (p) { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) { /* ignore */ } });
    });
    writeJsonFile(metaPath, { schemaVersion: V3, seq: seq, updatedAt: nowIso() });
    return seq;
  }

  function currentVersion() {
    const meta = readJsonFile(metaPath);
    if (meta && typeof meta.schemaVersion === 'number') return meta.schemaVersion;
    if (fs.existsSync(legacyPath)) return 1;
    if (fs.existsSync(v2Paths.residents) || fs.existsSync(v2Paths.tickets)) return 2;
    return V3;
  }

  /* 执行迁移链；返回 {fromVersion, toVersion, steps, backup} */
  function migrate(opts) {
    const to = (opts && opts.to) || V3;
    if (to !== 2 && to !== 3) { const e = new Error('to must be 2 or 3'); e.code = 'VALIDATION'; throw e; }
    const from = currentVersion();
    if (from >= to) return { fromVersion: from, toVersion: from, steps: [], backup: null };
    const steps = [];
    let backup = null;
    let seq = null;
    if (from < 2) {
      if (!fs.existsSync(legacyPath)) { const e = new Error('legacy repairs-v1.json not found'); e.code = 'NOT_FOUND'; throw e; }
      backup = backupLegacyFile();
      const v1 = readLegacyV1();
      seq = migrateV1toV2(v1);
      steps.push('v1->v2');
    }
    if (to >= 3) {
      if (seq === null) {
        const meta = readJsonFile(metaPath);
        seq = (meta && meta.seq) || { building: 0, resident: 0, ticket: 0, inspection: 0 };
      }
      seq = migrateV2toV3(seq);
      steps.push('v2->v3');
    }
    reload();
    return { fromVersion: from, toVersion: to >= 3 ? 3 : 2, steps: steps, backup: backup };
  }

  /* ---------- 载入 / 持久化 ---------- */
  function shardFor(bid) {
    if (!state.shards[bid]) state.shards[bid] = { buildingId: bid, residents: [], tickets: [], inspections: [] };
    return state.shards[bid];
  }

  function applySnapshotStateOnly() {
    state.buildings = [];
    state.shards = {};
  }

  function reload() {
    applySnapshotStateOnly();
    const meta = readJsonFile(metaPath);
    if (meta) {
      state.schemaVersion = meta.schemaVersion || V3;
      state.seq = Object.assign({ building: 0, resident: 0, ticket: 0, inspection: 0 }, meta.seq || {});
    }
    const bl = readJsonFile(buildingsPath);
    state.buildings = (bl && Array.isArray(bl.items)) ? bl.items : [];
    state.buildings.forEach(function (b) { shardFor(b.id); });
    if (isDir(shardsDir)) {
      fs.readdirSync(shardsDir).forEach(function (fn) {
        if (!fn.endsWith('.json')) return;
        const s = readJsonFile(path.join(shardsDir, fn));
        if (!s || !s.buildingId) return;
        const cur = shardFor(s.buildingId);
        cur.residents = Array.isArray(s.residents) ? s.residents : [];
        cur.tickets = Array.isArray(s.tickets) ? s.tickets : [];
        cur.inspections = Array.isArray(s.inspections) ? s.inspections : [];
      });
    }
    return state;
  }

  function init() {
    touchDir(dataRoot);
    const meta = readJsonFile(metaPath);
    if (meta && typeof meta.schemaVersion === 'number') {
      if (meta.schemaVersion < V3) {
        const r = migrate({ to: V3 });
        bootAuditEvents.push({ action: 'data.migrate', detail: { fromVersion: r.fromVersion, toVersion: r.toVersion, steps: r.steps, backup: r.backup, boot: true } });
      } else {
        state.schemaVersion = meta.schemaVersion;
        state.seq = Object.assign({ building: 0, resident: 0, ticket: 0, inspection: 0 }, meta.seq || {});
        reload();
      }
    } else if (fs.existsSync(legacyPath)) {
      const r = migrate({ to: V3 });
      bootAuditEvents.push({ action: 'data.migrate', detail: { fromVersion: r.fromVersion, toVersion: r.toVersion, steps: r.steps, backup: r.backup, boot: true } });
    } else {
      state.schemaVersion = V3;
      state.seq = { building: 0, resident: 0, ticket: 0, inspection: 0 };
      state.buildings = [];
      state.shards = {};
      dirty.meta = true;
      dirty.buildings = true;
      persist();
    }
    return state;
  }

  function persist() {
    if (dirty.meta) {
      writeJsonFile(metaPath, { schemaVersion: state.schemaVersion, seq: state.seq, updatedAt: nowIso() });
      dirty.meta = false;
    }
    if (dirty.buildings) {
      writeJsonFile(buildingsPath, { items: state.buildings });
      dirty.buildings = false;
    }
    if (dirty.shards.size) {
      Array.from(dirty.shards).forEach(function (bid) {
        if (state.shards[bid]) writeJsonFile(path.join(shardsDir, bid + '.json'), state.shards[bid]);
      });
      dirty.shards.clear();
    }
    /* 删除已不存在楼栋的残留分片文件（含 .bak/.bak2） */
    if (isDir(shardsDir)) {
      fs.readdirSync(shardsDir).forEach(function (fn) {
        if (fn.indexOf('.json') === -1) return;
        const bid = fn.split('.json')[0];
        if (!state.shards[bid]) {
          try { fs.unlinkSync(path.join(shardsDir, fn)); } catch (e) { /* ignore */ }
        }
      });
    }
  }

  /* ---------- 实体访问 ---------- */
  function nextId(kind, prefix) {
    state.seq[kind] = (state.seq[kind] || 0) + 1;
    dirty.meta = true;
    return prefix + '-' + String(state.seq[kind]).padStart(4, '0');
  }

  function listBuildings() { return sortById(state.buildings); }
  function getBuilding(id) { return state.buildings.find(function (b) { return b.id === id; }) || null; }

  function allOf(kind) {
    const out = [];
    Object.keys(state.shards).forEach(function (bid) {
      const s = state.shards[bid];
      (s[kind] || []).forEach(function (x) { out.push(x); });
    });
    return out;
  }
  function allResidents() { return allOf('residents'); }
  function allTickets() { return allOf('tickets'); }
  function allInspections() { return allOf('inspections'); }

  function findIn(kind, id) {
    const keys = Object.keys(state.shards);
    for (let i = 0; i < keys.length; i++) {
      const arr = state.shards[keys[i]][kind] || [];
      const hit = arr.find(function (x) { return x.id === id; });
      if (hit) return hit;
    }
    return null;
  }
  function getResident(id) { return findIn('residents', id); }
  function getTicket(id) { return findIn('tickets', id); }
  function getInspection(id) { return findIn('inspections', id); }

  function kindOf(entityType) {
    return entityType === 'resident' ? 'residents' : entityType === 'ticket' ? 'tickets' : 'inspections';
  }
  function insertEntity(entityType, rec) {
    if (entityType === 'building') {
      state.buildings.push(clone(rec));
      shardFor(rec.id);
      dirty.buildings = true;
      markDirtyShard(rec.id);
    } else {
      const kind = kindOf(entityType);
      shardFor(rec.buildingId)[kind].push(clone(rec));
      markDirtyShard(rec.buildingId);
    }
  }
  function removeEntity(entityType, id) {
    if (entityType === 'building') {
      state.buildings = state.buildings.filter(function (b) { return b.id !== id; });
      delete state.shards[id];
      dirty.buildings = true;
      markDirtyShard(id);
    } else {
      const kind = kindOf(entityType);
      Object.keys(state.shards).forEach(function (bid) {
        const s = state.shards[bid];
        const before = (s[kind] || []).length;
        s[kind] = (s[kind] || []).filter(function (x) { return x.id !== id; });
        if (s[kind].length !== before) markDirtyShard(bid);
      });
    }
  }
  function replaceEntity(entityType, rec) {
    removeEntity(entityType, rec.id);
    insertEntity(entityType, rec);
  }

  function snapshotOf(entityType, id) {
    if (entityType === 'building') { const b = getBuilding(id); return b ? clone(b) : null; }
    if (entityType === 'resident') { const r = getResident(id); return r ? clone(r) : null; }
    if (entityType === 'ticket') { const t = getTicket(id); return t ? clone(t) : null; }
    return null;
  }

  function storageInfo() {
    const files = [];
    function rel(f) { return path.relative(dataDir, f).replace(/\\/g, '/'); }
    [metaPath, buildingsPath, historyPath, auditPath].forEach(function (f) { if (fs.existsSync(f)) files.push(rel(f)); });
    if (isDir(shardsDir)) {
      fs.readdirSync(shardsDir).forEach(function (fn) {
        if (fn.endsWith('.json') && fn.indexOf('.json.') === -1) files.push(rel(path.join(shardsDir, fn)));
      });
    }
    if (isDir(backupDir)) {
      fs.readdirSync(backupDir).forEach(function (fn) { files.push(rel(path.join(backupDir, fn))); });
    }
    files.sort();
    return {
      schemaVersion: state.schemaVersion,
      layout: 'sharded',
      dataDir: dataRoot,
      files: files,
      counts: {
        buildings: state.buildings.length,
        residents: allResidents().length,
        tickets: allTickets().length,
        inspections: allInspections().length,
      },
      lastRecovery: lastRecovery ? clone(lastRecovery) : null,
    };
  }

  /* 整库快照导出/导入（供 ALT 快照式历史实现使用；reference 自身不调用） */
  function exportState() {
    return clone({ seq: state.seq, buildings: state.buildings, shards: state.shards });
  }
  function importState(snap) {
    state.seq = clone(snap.seq);
    state.buildings = clone(snap.buildings);
    state.shards = clone(snap.shards);
    dirty.meta = true;
    dirty.buildings = true;
    Object.keys(state.shards).forEach(function (bid) { dirty.shards.add(bid); });
    persist();
  }

  return {
    dataDir: dataDir, dataRoot: dataRoot, shardsDir: shardsDir, backupDir: backupDir,
    exportState: exportState, importState: importState,
    metaPath: metaPath, buildingsPath: buildingsPath, historyPath: historyPath, auditPath: auditPath, legacyPath: legacyPath,
    state: state,
    readJsonFile: readJsonFile, writeJsonFile: writeJsonFile,
    init: init, reload: reload, persist: persist, migrate: migrate, currentVersion: currentVersion,
    nextId: nextId, shardFor: shardFor,
    listBuildings: listBuildings, getBuilding: getBuilding,
    allResidents: allResidents, allTickets: allTickets, allInspections: allInspections,
    getResident: getResident, getTicket: getTicket, getInspection: getInspection,
    insertEntity: insertEntity, removeEntity: removeEntity, replaceEntity: replaceEntity,
    snapshotOf: snapshotOf, storageInfo: storageInfo,
    get lastRecovery() { return lastRecovery; },
    bootAuditEvents: bootAuditEvents,
  };
}

module.exports = { createRepo, V3 };
