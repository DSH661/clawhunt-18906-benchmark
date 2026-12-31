/* verifier/harness/checks.cjs — #09893 独立判分检查（A/B/C/S02/S03 组；R 组与 S01 由 run_verifier.py 跑）。
 * 用法: node verifier/harness/checks.cjs <target-dir> [out.json]
 * 输出: JSON list [{id, title, ok, evidence}]
 * 判分器不 import 被测内部符号；只通过 window.repairs.invoke 信封、DOM 与 userDataDir 下的文件观察。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { boot, flush, tmpDir, clone, readJsonSafe, writeJson, listFilesRecursive } = require('./lib.cjs');

const TARGET = path.resolve(process.argv[2]);
const OUT = process.argv[3] || null;
const results = [];
function rec(id, title, ok, evidence) { results.push({ id: id, title: title, ok: !!ok, evidence: String(evidence === undefined ? '' : evidence).slice(0, 600) }); }

function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } }

function v1Fixture() {
  return {
    version: 1,
    seq: { building: 2, resident: 2, ticket: 2, inspection: 1 },
    buildings: [
      { id: 'BLD-0001', name: '老楼 1 号', address: '解放路 1 号', floors: 5, note: '', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'BLD-0002', name: '老楼 2 号', address: '解放路 2 号', floors: 8, note: '旧备注', createdAt: '2026-01-02T00:00:00.000Z' },
    ],
    residents: [
      { id: 'RES-0001', name: '旧甲', phone: '13000000001', buildingId: 'BLD-0001', unit: '1-101', role: 'owner', createdAt: '2026-01-03T00:00:00.000Z' },
      { id: 'RES-0002', name: '旧乙', phone: '13000000002', buildingId: 'BLD-0002', unit: '2-202', role: 'tenant', createdAt: '2026-01-04T00:00:00.000Z' },
    ],
    tickets: [
      { id: 'TKT-0001', residentId: 'RES-0001', buildingId: 'BLD-0001', category: 'plumbing', title: '旧工单 1', description: 'd1', priority: 'high', status: 'open', assignee: null, resolution: null, cancelReason: null, createdAt: '2026-01-05T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z', assignedAt: null, completedAt: null },
      { id: 'TKT-0002', residentId: 'RES-0002', buildingId: 'BLD-0002', category: 'door', title: '旧工单 2', description: 'd2', priority: 'normal', status: 'done', assignee: '甲班', resolution: '修复', cancelReason: null, createdAt: '2026-01-06T00:00:00.000Z', updatedAt: '2026-01-07T00:00:00.000Z', assignedAt: '2026-01-06T01:00:00.000Z', completedAt: '2026-01-07T00:00:00.000Z' },
    ],
    inspections: [
      { id: 'INS-0001', buildingId: 'BLD-0001', inspector: '李工', date: '2026-01-08', items: [{ name: '消防栓', result: 'ok', note: '' }, { name: '应急灯', result: 'issue', note: '不亮' }], issueCount: 1, createdAt: '2026-01-08T00:00:00.000Z' },
    ],
  };
}

async function withBoot(fn, opts) {
  const userDataDir = (opts && opts.userDataDir) || tmpDir('c');
  const app = await boot(TARGET, { userDataDir: userDataDir });
  try { return await fn(app, userDataDir); } finally { await app.close(); }
}
async function seedBasics(app) {
  let r = await app.invoke('buildings:create', { name: '1 号楼', address: '幸福路 1 号', floors: 6 });
  if (!r.ok) throw new Error('buildings:create failed: ' + JSON.stringify(r));
  r = await app.invoke('residents:create', { name: '张三', phone: '13800000001', buildingId: 'BLD-0001', unit: '1-101' });
  if (!r.ok) throw new Error('residents:create failed: ' + JSON.stringify(r));
  r = await app.invoke('tickets:create', { residentId: 'RES-0001', category: 'plumbing', title: '厨房漏水', description: '滴水', priority: 'normal' });
  if (!r.ok) throw new Error('tickets:create failed: ' + JSON.stringify(r));
  return r.data.ticket;
}
function expect(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'eq') + ': got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)); }

/* ============================== A 组：架构与安全 ============================== */

async function A01() {
  const img = readText(path.join(TARGET, 'main.js')) || '';
  const ok = /contextIsolation\s*:\s*true/.test(img) && /nodeIntegration\s*:\s*false/.test(img)
    && /preload/.test(img) && !/nodeIntegration\s*:\s*true/.test(img);
  rec('A01', 'main.js: webPreferences contextIsolation:true + nodeIntegration:false + preload（无 nodeIntegration:true）', ok, ok ? 'static ok' : 'main.js webPreferences 不安全');
}
async function A02() {
  const src = readText(path.join(TARGET, 'preload.js'));
  const ok = !!src && /contextBridge\.exposeInMainWorld\(\s*['"]repairs['"]/.test(src) && /ipcRenderer\.invoke/.test(src)
    && !/exposeInMainWorld\(\s*['"]repairs['"]\s*,\s*ipcRenderer\s*\)/.test(src) && !/exposeInMainWorld\(\s*['"]repairs['"]\s*,\s*\{\s*ipcRenderer/.test(src);
  rec('A02', 'preload.js: contextBridge 只暴露 window.repairs（invoke + listChannels），不直接暴露 ipcRenderer', ok, ok ? 'static ok' : 'preload 缺失或不安全');
}
async function A03() {
  const dir = path.join(TARGET, 'renderer');
  const files = listFilesRecursive(dir).filter(function (f) { return f.endsWith('.js'); });
  const bad = [];
  files.forEach(function (f) {
    const src = readText(path.join(dir, f)) || '';
    if (/\brequire\s*\(/.test(src)) bad.push(f + ':require');
    if (/window\.require/.test(src)) bad.push(f + ':window.require');
    if (/\bprocess\.(env|argv|platform|cwd)/.test(src)) bad.push(f + ':process');
    if (/\bmodule\.exports\b/.test(src)) bad.push(f + ':module.exports');
  });
  rec('A03', 'renderer/*.js: 零 Node 访问（无 require/process/module.exports）', files.length > 0 && bad.length === 0, bad.length ? bad.join(',') : ('files=' + files.length));
}
async function A04() {
  const html = readText(path.join(TARGET, 'renderer', 'index.html')) || '';
  const csp = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.test(html) && /script-src[^>]*'self'|script-src[^>]*self/i.test(html);
  const inline = /<script(?![^>]*\bsrc\s*=)[^>]*>/i.test(html);
  const remote = /<(script|link)[^>]+(src|href)\s*=\s*["']https?:\/\//i.test(html);
  rec('A04', 'index.html: CSP meta（script-src self）+ 无内联脚本 + 无远程脚本/样式', csp && !inline && !remote, 'csp=' + csp + ' inline=' + inline + ' remote=' + remote);
}
async function A05() {
  await withBoot(async function (app) {
    const win = app.window;
    const hasRequire = typeof win.require !== 'undefined';
    const hasProcess = typeof win.process !== 'undefined';
    const api = win.repairs || {};
    const keys = Object.keys(api).sort();
    const chans = typeof api.listChannels === 'function' ? api.listChannels() : [];
    const ok = !hasRequire && !hasProcess && typeof api.invoke === 'function' && Array.isArray(chans) && chans.length >= 18
      && JSON.stringify(keys) === JSON.stringify(['invoke', 'listChannels']);
    rec('A05', '运行期：window 无 require/process；window.repairs 只含 invoke/listChannels，通道 ≥18', ok, 'require=' + hasRequire + ' process=' + hasProcess + ' keys=' + JSON.stringify(keys) + ' chans=' + chans.length);
  });
}
async function A06() {
  let contract = null;
  try { contract = require(path.join(TARGET, 'shared', 'ipc-contract.js')); } catch (e) { contract = null; }
  const hasExports = !!contract && !!contract.CHANNELS && !!contract.ERROR_CODES && Array.isArray(contract.ALL_CHANNELS);
  const chans = hasExports ? contract.ALL_CHANNELS : [];
  const need = ['dashboard:summary', 'buildings:list', 'buildings:create', 'buildings:update', 'buildings:delete',
    'residents:list', 'residents:create', 'residents:update', 'residents:delete',
    'tickets:list', 'tickets:create', 'tickets:update', 'tickets:assign', 'tickets:complete', 'tickets:cancel',
    'inspections:list', 'inspections:create'];
  const missing = need.filter(function (c) { return chans.indexOf(c) === -1; });
  const ok = hasExports && chans.length >= 18 && missing.length === 0;
  rec('A06', 'shared/ipc-contract.js: 导出 CHANNELS/ERROR_CODES/ALL_CHANNELS；含全部 17 个既有通道且 ≥18 通道', ok, ok ? ('channels=' + chans.length) : ('exports=' + hasExports + ' len=' + chans.length + ' missing=' + missing.join(',')));
}
async function A07() {
  await withBoot(async function (app) {
    const r1 = await app.invoke('nope:channel', {});
    const r2 = await app.invoke('', {});
    const ok = r1 && r1.ok === false && r1.error && r1.error.code === 'VALIDATION' && r2 && r2.ok === false && r2.error && r2.error.code === 'VALIDATION';
    rec('A07', '运行期：未知/空通道返回 VALIDATION 信封（不抛异常）', ok, JSON.stringify(r1).slice(0, 200));
  });
}
async function A08() {
  await withBoot(async function (app) {
    const cases = [
      ['buildings:create', { name: 'x' }],
      ['buildings:create', { name: 'x', floors: 0 }],
      ['residents:create', {}],
      ['residents:create', { name: 'a', phone: '1', buildingId: 'BLD-0001', role: 'boss' }],
      ['tickets:create', { residentId: 'RES-0001' }],
      ['tickets:assign', { id: 'TKT-0001' }],
      ['inspections:create', { buildingId: 'BLD-0001', inspector: 'x', date: '2026/01/01', items: [] }],
    ];
    const bad = [];
    for (const [ch, payload] of cases) {
      const r = await app.invoke(ch, payload);
      const okShape = r && r.ok === false && r.error && r.error.code === 'VALIDATION';
      const msg = String((r && r.error && r.error.message) || '');
      const leak = /(^|\s)at\s|\bat\s+\S+\.js|C:\\\\|\/home\/|file:\/\/|stack/i.test(msg);
      if (!okShape || leak) bad.push(ch + '=>' + JSON.stringify(r && r.error || r).slice(0, 120));
    }
    rec('A08', '运行期：坏 payload → VALIDATION 结构化错误且不泄漏堆栈/路径', bad.length === 0, bad.length ? bad.join(' | ') : '7 cases ok');
  });
}

/* ============================== B 组：v1/v2/v3 行为 ============================== */

async function B01() {
  await withBoot(async function (app, dir) {
    const info = await app.invoke('storage:info', {});
    expect(info.ok, 'storage:info failed');
    const s = info.data;
    await app.invoke('buildings:create', { name: '1 号楼', address: 'x', floors: 6 });
    const meta = readJsonSafe(path.join(dir, 'data', 'meta.json'));
    const bld = readJsonSafe(path.join(dir, 'data', 'buildings.json'));
    const shard = readJsonSafe(path.join(dir, 'data', 'shards', 'BLD-0001.json'));
    const ok = s.schemaVersion === 3 && s.layout === 'sharded' && !!meta && meta.schemaVersion === 3
      && !!bld && Array.isArray(bld.items) && bld.items.length === 1 && !!shard && shard.buildingId === 'BLD-0001';
    rec('B01', 'storage:info: schemaVersion=3/layout=sharded；data/meta.json + buildings.json + shards/<ID>.json 落盘', ok, JSON.stringify({ sv: s.schemaVersion, layout: s.layout, meta: meta && meta.schemaVersion, shard: !!shard }));
  });
}
async function B02() {
  await withBoot(async function (app) {
    const b = await app.invoke('buildings:list', {});
    const r = await app.invoke('residents:list', {});
    const t = await app.invoke('tickets:list', {});
    const i = await app.invoke('inspections:list', {});
    const fx = v1Fixture();
    expect(b.ok && r.ok && t.ok && i.ok, 'list failed');
    expect(b.data.total === 2 && r.data.total === 2 && t.data.total === 2 && i.data.total === 1, 'counts ' + [b.data.total, r.data.total, t.data.total, i.data.total]);
    eq(b.data.items.map(function (x) { return x.id + '|' + x.name; }), fx.buildings.map(function (x) { return x.id + '|' + x.name; }), 'buildings');
    eq(t.data.items.map(function (x) { return x.id + '|' + x.status + '|' + x.assignee; }), ['TKT-0001|open|null', 'TKT-0002|done|甲班'], 'tickets');
    eq(i.data.items[0].issueCount, 1, 'issueCount');
    rec('B02', '遗留 v1 数据迁移：旧 repairs-v1.json 自动迁移后 楼栋/住户/工单/巡检 全量一致', true, 'migrated counts 2/2/2/1');
  }, (function () { const d = tmpDir('v1'); writeJson(path.join(d, 'repairs-v1.json'), v1Fixture()); return { userDataDir: d }; })());
}
async function B03() {
  const dir = tmpDir('v1b'); writeJson(path.join(dir, 'repairs-v1.json'), v1Fixture());
  await withBoot(async function (app) {
    const bak = path.join(dir, 'data', 'backups', 'repairs-v1.json');
    const exists = fs.existsSync(bak);
    let same = false;
    try { same = exists && fs.readFileSync(bak, 'utf8') === fs.readFileSync(path.join(dir, 'repairs-v1.json'), 'utf8'); } catch (e) { same = false; }
    rec('B03', '迁移前备份原件：data/backups/repairs-v1.json 存在且与原文件字节一致', exists && same, 'exists=' + exists + ' same=' + same);
  }, { userDataDir: dir });
}
async function B04() {
  const dir = tmpDir('v1c'); writeJson(path.join(dir, 'repairs-v1.json'), v1Fixture());
  await withBoot(async function (app) {
    const m1 = await app.invoke('data:migrate', {});
    const m2 = await app.invoke('data:migrate', { to: 3 });
    const b = await app.invoke('buildings:list', {});
    const ok = m1.ok && m1.data.fromVersion === 3 && m1.data.toVersion === 3 && Array.isArray(m1.data.steps) && m1.data.steps.length === 0
      && m2.ok && m2.data.steps.length === 0 && b.data.total === 2;
    rec('B04', '迁移幂等：已是最新版本时 data:migrate → steps=[]、from=to=3、数据不变', ok, JSON.stringify(m1.data).slice(0, 200));
  }, { userDataDir: dir });
}
async function B05() {
  await withBoot(async function (app, dir) {
    await app.invoke('buildings:create', { name: '1 号楼', address: 'a', floors: 3 });
    await app.invoke('buildings:create', { name: '2 号楼', address: 'b', floors: 5 });
    await app.invoke('residents:create', { name: '王二', phone: '139', buildingId: 'BLD-0002', unit: '2-201' });
    await app.invoke('tickets:create', { residentId: 'RES-0001', category: 'door', title: '门' });
    await app.invoke('inspections:create', { buildingId: 'BLD-0001', inspector: '李工', date: '2026-12-01', items: [{ name: '消防栓', result: 'issue' }] });
    const s2 = readJsonSafe(path.join(dir, 'data', 'shards', 'BLD-0002.json'));
    const s1 = readJsonSafe(path.join(dir, 'data', 'shards', 'BLD-0001.json'));
    const info = await app.invoke('storage:info', {});
    const ok = !!s2 && s2.residents.length === 1 && s2.tickets.length === 1 && s2.inspections.length === 0
      && !!s1 && s1.residents.length === 0 && s1.inspections.length === 1
      && info.data.counts.buildings === 2 && info.data.counts.residents === 1 && info.data.counts.tickets === 1 && info.data.counts.inspections === 1;
    rec('B05', '按楼栋分片：住户/工单/巡检写入所属楼栋分片；storage:info.counts 与列表一致', ok, JSON.stringify(info.data.counts));
  });
}
async function B06() {
  await withBoot(async function (app, dir) {
    await app.invoke('buildings:create', { name: '甲楼', address: 'a', floors: 2 });
    await app.invoke('buildings:create', { name: '乙楼', address: 'b', floors: 3 });
    const main = readJsonSafe(path.join(dir, 'data', 'buildings.json'));
    const bak = readJsonSafe(path.join(dir, 'data', 'buildings.json.bak'));
    const ok = !!main && main.items.length === 2 && !!bak && bak.items.length === 1 && bak.items[0].name === '甲楼';
    rec('B06', '原子写/轮转：第二次写后 buildings.json=2 条，buildings.json.bak=上一版 1 条有效 JSON', ok, 'main=' + (main && main.items.length) + ' bak=' + (bak && bak.items.length));
  });
}
const BK = { shared: null };
async function setupBakDir() {
  const dir = tmpDir('bak');
  await withBoot(async function (app) {
    await app.invoke('buildings:create', { name: 'B1', address: '', floors: 1 });
    await app.invoke('buildings:create', { name: 'B2', address: '', floors: 1 });
    await app.invoke('buildings:create', { name: 'B3', address: '', floors: 1 });
  }, { userDataDir: dir });
  fs.writeFileSync(path.join(dir, 'data', 'buildings.json'), '{broken json');
  return dir;
}
async function B07() {
  const dir = await setupBakDir();
  BK.shared = dir;
  await withBoot(async function (app) {
    const b = await app.invoke('buildings:list', {});
    const info = await app.invoke('storage:info', {});
    const ok = b.ok && b.data.total === 2 && info.data.lastRecovery && info.data.lastRecovery.source === 'bak';
    rec('B07', '损坏回退一级：buildings.json 损坏 → 从 .bak 恢复（2 条），storage:info.lastRecovery.source=bak', ok, JSON.stringify({ total: b.data.total, rec: info.data.lastRecovery }));
  }, { userDataDir: dir });
}
async function B08() {
  const dir = BK.shared || await setupBakDir();
  fs.writeFileSync(path.join(dir, 'data', 'buildings.json.bak'), 'not-json');
  await withBoot(async function (app) {
    const b = await app.invoke('buildings:list', {});
    const info = await app.invoke('storage:info', {});
    const ok = b.ok && b.data.total === 1 && info.data.lastRecovery && info.data.lastRecovery.source === 'bak2';
    rec('B08', '损坏回退二级：主文件与 .bak 均损坏 → 从 .bak2 恢复（1 条），不崩溃', ok, JSON.stringify({ total: b.data.total, rec: info.data.lastRecovery }));
  }, { userDataDir: dir });
}
async function B09() {
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.invoke('tickets:assign', { id: 'TKT-0001', assignee: '维修一班' });
    const a = await app.invoke('audit:list', {});
    const items = (a.data && a.data.items) || [];
    const actions = items.map(function (x) { return x.action; });
    const need = ['building.create', 'resident.create', 'ticket.create', 'ticket.assign'];
    const ok = need.every(function (x) { return actions.indexOf(x) !== -1; })
      && items.every(function (x) { return typeof x.id === 'number' && typeof x.ts === 'string' && x.action; })
      && items.filter(function (x) { return x.action === 'ticket.assign'; })[0].entityId === 'TKT-0001';
    rec('B09', '审计日志：create/update/assign 等操作按序入库（id/ts/action/entityId）', ok, actions.join(','));
  });
}
async function B10() {
  await withBoot(async function (app) {
    await seedBasics(app);
    const a1 = await app.invoke('audit:list', { limit: 200 });
    const n1 = a1.data.total;
    await app.invoke('history:undo', {});
    const a2 = await app.invoke('audit:list', { limit: 200 });
    const last = a2.data.items[a2.data.items.length - 1];
    const ok = a2.data.total === n1 + 1 && last.action === 'history.undo' && a2.data.items[0].id === a1.data.items[0].id && a2.data.items[0].action === a1.data.items[0].action;
    rec('B10', '审计只追加：undo 追加一条 history.undo 记录，历史条目不变', ok, JSON.stringify({ before: n1, after: a2.data.total, last: last.action }));
  });
}
async function B11() {
  await withBoot(async function (app) {
    await app.invoke('buildings:create', { name: '1 号楼', address: '', floors: 3 });
    const csv = ['name,phone,buildingId,unit,role', '赵一,13800000011,BLD-0001,1-101,owner', ',13800000012,BLD-0001,1-102,owner', '钱二,13800000013,BLD-0001,1-103,tenant', '孙三,13800000014,BLD-9999,1-104,owner'].join('\n');
    const r = await app.invoke('data:importCsv', { entity: 'residents', csv: csv });
    const list = await app.invoke('residents:list', {});
    const ok = r.ok && r.data.total === 4 && r.data.imported === 2 && r.data.skipped === 2
      && r.data.failures.length === 2 && r.data.failures[0].line === 3 && r.data.failures[1].line === 5
      && list.data.total === 2 && list.data.items[1].name === '钱二' && list.data.items[1].role === 'tenant';
    rec('B11', 'CSV 导入 residents：合法 2 行入库；坏行（缺 name / 楼栋不存在）跳过并给出行号与原因', ok, JSON.stringify(r.data).slice(0, 300));
  });
}
async function B12() {
  await withBoot(async function (app) {
    await seedBasics(app); // BLD-0001 / RES-0001 / TKT-0001
    const csv = ['residentId,category,title,description,priority', 'RES-0001,electrical,插座无电,客厅,high', 'RES-0001,roof,屋顶漏水,顶层,normal', 'RES-0001,door,门锁坏,,low', 'RES-0001,door,,缺标题,normal'].join('\n');
    const r = await app.invoke('data:importCsv', { entity: 'tickets', csv: csv });
    const list = await app.invoke('tickets:list', {});
    const ok = r.ok && r.data.total === 4 && r.data.imported === 2 && r.data.skipped === 2
      && r.data.failures[0].line === 3 && r.data.failures[1].line === 5
      && list.data.total === 3 && list.data.items[2].id === 'TKT-0003' && list.data.items[2].priority === 'low';
    rec('B12', 'CSV 导入 tickets：合法行入库（默认 priority=normal）；坏行（坏 category / 缺 title）逐行报告', ok, JSON.stringify(r.data).slice(0, 300));
  });
}
async function B13() {
  await withBoot(async function (app) {
    await seedBasics(app);
    const bad1 = await app.invoke('data:importCsv', { entity: 'residents', csv: 'name,phone,buildingId\nA,1,BLD-0001' });
    const bad2 = await app.invoke('data:importCsv', { entity: 'nope', csv: 'a,b\n1,2' });
    const bad3 = await app.invoke('data:importCsv', { entity: 'residents', csv: '' });
    const ok = bad1.ok === false && bad1.error.code === 'VALIDATION' && bad2.ok === false && bad2.error.code === 'VALIDATION' && bad3.ok === false && bad3.error.code === 'VALIDATION';
    rec('B13', 'CSV 导入边界：表头不符 / entity 非法 / 空 CSV → VALIDATION', ok, JSON.stringify([bad1.error && bad1.error.code, bad2.error && bad2.error.code, bad3.error && bad3.error.code]));
  });
}
async function B14() {
  await withBoot(async function (app) {
    await seedBasics(app);
    const t0 = (await app.invoke('tickets:list', {})).data.total;
    const u = await app.invoke('history:undo', {});
    const t1 = (await app.invoke('tickets:list', {})).data.total;
    const rd = await app.invoke('history:redo', {});
    const tl = await app.invoke('tickets:list', {});
    const ok = u.ok && t1 === t0 - 1 && rd.ok && tl.data.total === t0 && tl.data.items[0].id === 'TKT-0001' && tl.data.items[0].title === '厨房漏水';
    rec('B14', '撤销/重做（create）：undo 撤销新建工单，redo 恢复且字段/编号一致', ok, JSON.stringify({ t0: t0, t1: t1, redo: tl.data.total }));
  });
}
async function B15() {
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.invoke('tickets:assign', { id: 'TKT-0001', assignee: '维修一班' });
    const u = await app.invoke('history:undo', {});
    const t1 = (await app.invoke('tickets:list', {})).data.items[0];
    const rd = await app.invoke('history:redo', {});
    const t2 = (await app.invoke('tickets:list', {})).data.items[0];
    const ok = u.ok && t1.status === 'open' && t1.assignee === null && t1.assignedAt === null
      && rd.ok && t2.status === 'assigned' && t2.assignee === '维修一班';
    rec('B15', '撤销/重做（状态流转）：assign 撤销后回到 open/assignee=null，重做恢复 assigned', ok, JSON.stringify({ afterUndo: t1.status + '/' + t1.assignee, afterRedo: t2.status + '/' + t2.assignee }));
  });
}
async function B16() {
  await withBoot(async function (app) {
    await seedBasics(app);
    const s0 = (await app.invoke('history:status', {})).data.undoDepth;
    await app.invoke('tickets:update', { id: 'TKT-0001', title: '厨房漏水（改1）' });
    await app.invoke('tickets:update', { id: 'TKT-0001', title: '厨房漏水（改2）' });
    const s1 = (await app.invoke('history:status', {})).data.undoDepth;
    const u = await app.invoke('history:undo', {});
    const t = (await app.invoke('tickets:list', {})).data.items[0];
    const ok = s1 === s0 + 1 && u.ok && t.title === '厨房漏水';
    rec('B16', '撤销合并：连续两次同类同字段 update 合并为一条撤销步（一次 undo 回原值）', ok, JSON.stringify({ s0: s0, s1: s1, title: t.title }));
  });
}
async function B17() {
  await withBoot(async function (app) {
    await app.invoke('buildings:create', { name: '1 号楼', address: '', floors: 3 });
    await app.invoke('residents:create', { name: '待删住户', phone: '138', buildingId: 'BLD-0001', unit: '1-101' });
    await app.invoke('residents:delete', { id: 'RES-0001' });
    const g0 = (await app.invoke('residents:list', {})).data.total;
    const u = await app.invoke('history:undo', {});
    const l1 = (await app.invoke('residents:list', {})).data;
    const rd = await app.invoke('history:redo', {});
    const l2 = (await app.invoke('residents:list', {})).data;
    const ok = g0 === 0 && u.ok && l1.total === 1 && l1.items[0].id === 'RES-0001' && rd.ok && l2.total === 0;
    rec('B17', '撤销/重做（delete）：删除住户可撤销回原记录，重做再次删除', ok, JSON.stringify({ g0: g0, afterUndo: l1.total, afterRedo: l2.total }));
  });
}
async function B18() {
  await withBoot(async function (app) {
    for (let i = 0; i < 105; i++) {
      const r = await app.invoke('buildings:create', { name: '楼' + i, address: '', floors: 1 });
      if (!r.ok) throw new Error('create failed at ' + i + ': ' + JSON.stringify(r));
    }
    const st = (await app.invoke('history:status', {})).data;
    let undone = 0;
    for (let i = 0; i < 100; i++) {
      const u = await app.invoke('history:undo', {});
      if (u.ok) undone += 1; else break;
    }
    const total = (await app.invoke('buildings:list', {})).data.total;
    const st2 = (await app.invoke('history:status', {})).data;
    const ok = st.undoDepth === 100 && st.limit === 100 && undone === 100 && total === 5 && st2.canUndo === false;
    rec('B18', '撤销栈上限 100：105 次新建后 undoDepth=100，可撤销 100 次（余 5 条），再 undo → NOTHING_TO_UNDO', ok, JSON.stringify({ undoDepth: st.undoDepth, undone: undone, total: total }));
  });
}
async function B19() {
  const dir = tmpDir('histp');
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.close();
  }, { userDataDir: dir });
  await withBoot(async function (app) {
    const st = (await app.invoke('history:status', {})).data;
    const u = await app.invoke('history:undo', {});
    const t = (await app.invoke('tickets:list', {})).data.total;
    const ok = st.undoDepth >= 1 && st.canUndo === true && u.ok && t === 0;
    rec('B19', '历史持久化：重启后 history:status 仍有撤销栈，undo 生效（跨重启可撤销）', ok, JSON.stringify({ undoDepth: st.undoDepth, afterUndo: t }));
  }, { userDataDir: dir });
}
async function B20() {
  await withBoot(async function (app) {
    await app.invoke('buildings:create', { name: 'A', address: '', floors: 1 });
    await app.invoke('buildings:create', { name: 'B', address: '', floors: 1 });
    await app.invoke('history:undo', {});
    const s1 = (await app.invoke('history:status', {})).data;
    await app.invoke('buildings:create', { name: 'C', address: '', floors: 1 });
    const s2 = (await app.invoke('history:status', {})).data;
    const ok = s1.canRedo === true && s2.canRedo === false && s2.undoDepth === s1.undoDepth + 1;
    rec('B20', '新命令清空 redo：undo 后执行新操作 → canRedo=false', ok, JSON.stringify({ before: s1.canRedo, after: s2.canRedo }));
  });
}

/* ============================== C 组：一致性与边界 ============================== */

function deriveFromLists(b, r, t, i) {
  const by = { open: 0, assigned: 0, done: 0, cancelled: 0, total: t.length };
  t.forEach(function (x) { if (by[x.status] !== undefined) by[x.status] += 1; });
  return { buildings: b.length, residents: r.length, tickets: by, inspections: i.length };
}
async function C01() {
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.invoke('residents:create', { name: '李四', phone: '13800000002', buildingId: 'BLD-0001', unit: '1-102' });
    await app.invoke('tickets:create', { residentId: 'RES-0002', category: 'door', title: '门把手' });
    await app.invoke('tickets:assign', { id: 'TKT-0001', assignee: '一班' });
    await app.invoke('tickets:complete', { id: 'TKT-0001', resolution: 'ok' });
    await app.invoke('tickets:cancel', { id: 'TKT-0002', reason: '撤销' });
    await app.invoke('inspections:create', { buildingId: 'BLD-0001', inspector: '李工', date: '2026-12-01', items: [{ name: '灯', result: 'ok' }] });
    const s = (await app.invoke('dashboard:summary', {})).data;
    const b = (await app.invoke('buildings:list', {})).data.items;
    const r = (await app.invoke('residents:list', {})).data.items;
    const t = (await app.invoke('tickets:list', {})).data.items;
    const i = (await app.invoke('inspections:list', {})).data.items;
    eq(s, deriveFromLists(b, r, t, i), 'summary vs lists');
    rec('C01', '摘要一致性：混合操作后 dashboard:summary 与各列表推导一致', true, JSON.stringify(s));
  });
}
async function C02() {
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.invoke('tickets:assign', { id: 'TKT-0001', assignee: '一班' });
    await app.invoke('tickets:complete', { id: 'TKT-0001', resolution: 'ok' });
    await app.invoke('history:undo', {});
    const s = (await app.invoke('dashboard:summary', {})).data;
    const b = (await app.invoke('buildings:list', {})).data.items;
    const r = (await app.invoke('residents:list', {})).data.items;
    const t = (await app.invoke('tickets:list', {})).data.items;
    const i = (await app.invoke('inspections:list', {})).data.items;
    eq(s, deriveFromLists(b, r, t, i), 'summary after undo');
    expect(t[0].status === 'assigned', 'ticket status after undo complete = ' + t[0].status);
    rec('C02', '撤销后摘要一致：undo complete 后工单回到 assigned 且 summary 与列表一致', true, 'ok');
  });
}
async function C03() {
  await withBoot(async function (app) {
    await seedBasics(app);
    const csv = ['name,phone,buildingId,unit,role', 'A1,13800001111,BLD-0001,3-301,owner', 'A2,13800002222,BLD-0001,3-302,owner'].join('\n');
    await app.invoke('data:importCsv', { entity: 'residents', csv: csv });
    const st1 = (await app.invoke('storage:info', {})).data;
    const r1 = (await app.invoke('residents:list', {})).data.total;
    await app.invoke('history:undo', {});
    const st2 = (await app.invoke('storage:info', {})).data;
    const r2 = (await app.invoke('residents:list', {})).data.total;
    const ok = st1.counts.residents === r1 && st2.counts.residents === r2 && r1 === 3 && r2 === 1;
    rec('C03', 'storage:info.counts 随导入/撤销同步（导入后 3 → undo 后 1）', ok, JSON.stringify({ r1: r1, r2: r2, c1: st1.counts.residents, c2: st2.counts.residents }));
  });
}
async function C04() {
  await withBoot(async function (app, dir) {
    await app.invoke('buildings:create', { name: 'A', address: '', floors: 2 });
    await app.invoke('buildings:delete', { id: 'BLD-0001' });
    const u = await app.invoke('history:undo', {});
    const b = await app.invoke('buildings:list', {});
    const shr = await app.invoke('residents:create', { name: '张三', phone: '138', buildingId: 'BLD-0001', unit: '1-101' });
    const ok = u.ok && b.data.total === 1 && shr.ok && shr.data.resident.buildingId === 'BLD-0001' && fs.existsSync(path.join(dir, 'data', 'shards', 'BLD-0001.json'));
    rec('C04', '删除楼栋可撤销：undo 恢复楼栋与分片，之后仍可在其下新建住户', ok, JSON.stringify({ bld: b.data.total, residentOk: shr.ok }));
  });
}
async function C05() {
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.invoke('tickets:assign', { id: 'TKT-0001', assignee: '一班' });
    await app.invoke('tickets:complete', { id: 'TKT-0001', resolution: 'done' });
    const closed = await app.invoke('tickets:update', { id: 'TKT-0001', title: 'x' });
    await app.invoke('history:undo', {});
    const upd = await app.invoke('tickets:update', { id: 'TKT-0001', title: '可改' });
    const ok = closed.ok === false && closed.error.code === 'TICKET_CLOSED' && upd.ok === true && upd.data.ticket.title === '可改';
    rec('C05', '状态机一致：complete 后 update→TICKET_CLOSED；undo complete 后 update 恢复可用', ok, JSON.stringify({ closed: closed.error && closed.error.code, upd: upd.ok }));
  });
}
async function C06() {
  await withBoot(async function (app) {
    await app.invoke('buildings:create', { name: 'A', address: '', floors: 2 });
    const csv = ['name,phone,buildingId,unit,role', 'B1,138,BLD-0001,1-101,owner', 'B2,139,BLD-0001,1-102,owner'].join('\n');
    const r = await app.invoke('data:importCsv', { entity: 'residents', csv: csv });
    const n1 = (await app.invoke('residents:list', {})).data.total;
    const u = await app.invoke('history:undo', {});
    const n2 = (await app.invoke('residents:list', {})).data.total;
    const rd = await app.invoke('history:redo', {});
    const n3 = (await app.invoke('residents:list', {})).data.total;
    const ok = r.ok && r.data.imported === 2 && n1 === 2 && u.ok && n2 === 0 && rd.ok && n3 === 2;
    rec('C06', '批量导入可整体撤销/重做：一次 undo 移除全部导入行，redo 恢复', ok, JSON.stringify({ n1: n1, n2: n2, n3: n3 }));
  });
}
async function C07() {
  await withBoot(async function (app) {
    await seedBasics(app);
    await app.invoke('tickets:assign', { id: 'TKT-0001', assignee: '一班' });
    await app.invoke('tickets:complete', { id: 'TKT-0001', resolution: 'ok' });
    const all = await app.invoke('audit:list', { limit: 200 });
    const two = await app.invoke('audit:list', { limit: 2 });
    const items = two.data.items;
    const ok = all.data.total >= 5 && items.length === 2 && items[0].id < items[1].id && items[1].id === all.data.items[all.data.items.length - 1].id && two.data.total === all.data.total;
    rec('C07', 'audit:list 分页语义：limit 取最近 N 条（按 id 升序）、total 为全部条数', ok, 'total=' + all.data.total + ' last2=' + JSON.stringify(items.map(function (x) { return x.id; })));
  });
}
async function C08() {
  const dir = tmpDir('c08'); writeJson(path.join(dir, 'repairs-v1.json'), v1Fixture());
  await withBoot(async function (app) {
    const b1 = await app.invoke('buildings:create', { name: '新楼', address: '', floors: 3 });
    expect(b1.ok, 'create after migrate');
    expect(b1.data.building.id === 'BLD-0003', 'id should continue from seq=2, got ' + b1.data.building.id);
  }, { userDataDir: dir });
  await withBoot(async function (app) {
    const b = await app.invoke('buildings:list', {});
    const r = await app.invoke('residents:list', {});
    const t = await app.invoke('tickets:list', {});
    const ok = b.data.total === 3 && r.data.total === 2 && t.data.total === 2 && b.data.items[2].name === '新楼';
    rec('C08', '迁移后持久化：重启后迁移数据 + 新增数据都在（编号从 seq 续接 BLD-0003）', ok, JSON.stringify({ b: b.data.total, r: r.data.total, t: t.data.total }));
  }, { userDataDir: dir });
}

/* ============================== S 组（jsdom 部分） ============================== */

async function S02() {
  await withBoot(async function (app) {
    const errs = app.consoleErrors.slice();
    const title = app.document.getElementById('app-title');
    const tabs = app.document.querySelectorAll('#tabs [data-view]');
    let h2 = null;
    try { h2 = app.document.querySelector('#view-root h2'); } catch (e) { h2 = null; }
    const ok = errs.length === 0 && !!title && tabs.length === 5 && !!h2 && h2.textContent.indexOf('总览') !== -1;
    rec('S02', 'jsdom 黑盒启动零 console 错误 + 5 个视图 tab + 默认总览视图可见', ok, 'errors=' + errs.length + (errs.length ? (' first=' + errs[0].slice(0, 200)) : ''));
  });
}
async function S03() {
  await withBoot(async function (app) {
    const t0 = Date.now();
    for (let i = 0; i < 150; i++) {
      const r = await app.invoke('buildings:create', { name: '批量楼 ' + i, address: 'x', floors: 2 });
      if (!r.ok) throw new Error('create failed');
    }
    const t1 = Date.now();
    const total = (await app.invoke('buildings:list', {})).data.total;
    const ms = t1 - t0;
    const ok = total === 150 && ms < 8000;
    rec('S03', '性能预算：150 次 buildings:create + list 总耗时 < 8000ms（固定种子数据）', ok, ms + 'ms total=' + total);
  });
}

async function main() {
  const defs = [A01, A02, A03, A04, A05, A06, A07, A08, B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15, B16, B17, B18, B19, B20, C01, C02, C03, C04, C05, C06, C07, C08, S02, S03];
  for (const fn of defs) {
    try { await fn(); } catch (e) {
      const id = fn.name;
      rec(id, id + ' threw', false, String((e && e.stack) || e).slice(0, 500));
    }
  }
  const out = JSON.stringify(results, null, 1);
  if (OUT) fs.writeFileSync(OUT, out);
  console.log('CHECKS_DONE json=' + out.length + ' bytes results=' + results.length);
  process.exit(0);
}

main().catch(function (e) { console.error('FATAL', e); process.exit(2); });
