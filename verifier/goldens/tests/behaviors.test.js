/* tests/legacy/behaviors.test.js — 24 项既有行为测试（L01–L24，initial 与 reference 都必须全过；verifier 冻结字节比对）。
 * 只使用既有对外契约（window.repairs.invoke 信封 + 既有 DOM 视图），不触碰迁移新增通道。
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot, flush } = require('../harness/boot.cjs');

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'repairs-test-' + tag + '-'));
}

async function withApp(fn, opts) {
  const app = await boot(opts || {});
  try { await fn(app); } finally { await app.close(); }
}

async function addBuilding(app, over) {
  const res = await app.invoke('buildings:create', Object.assign({ name: '1 号楼', address: '幸福路 1 号', floors: 6 }, over || {}));
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.data.building;
}
async function addResident(app, buildingId, over) {
  const res = await app.invoke('residents:create', Object.assign({ name: '张三', phone: '13800000001', buildingId: buildingId, unit: '1-101' }, over || {}));
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.data.resident;
}
async function addTicket(app, residentId, over) {
  const res = await app.invoke('tickets:create', Object.assign({ residentId: residentId, category: 'plumbing', title: '厨房水管漏水', description: '水槽下方滴水', priority: 'normal' }, over || {}));
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.data.ticket;
}
async function addInspection(app, buildingId, over) {
  const res = await app.invoke('inspections:create', Object.assign({
    buildingId: buildingId, inspector: '李工', date: '2026-12-01',
    items: [{ name: '消防栓', result: 'ok' }, { name: '应急灯', result: 'issue', note: '3 层东侧不亮' }],
  }, over || {}));
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.data.inspection;
}

/* L01 */
test('L01 buildings:create 返回 BLD-0001 + 默认值并落库（list 可见）', async () => {
  await withApp(async (app) => {
    const b = await addBuilding(app);
    assert.equal(b.id, 'BLD-0001');
    assert.equal(b.name, '1 号楼');
    assert.equal(b.address, '幸福路 1 号');
    assert.equal(b.floors, 6);
    assert.equal(b.note, '');
    assert.equal(typeof b.createdAt, 'string');
    const list = await app.invoke('buildings:list', {});
    assert.equal(list.ok, true);
    assert.equal(list.data.total, 1);
    assert.equal(list.data.items[0].id, 'BLD-0001');
  });
});

/* L02 */
test('L02 buildings:list 按 id 升序并支持 query 过滤（名称/地址）', async () => {
  await withApp(async (app) => {
    await addBuilding(app, { name: '2 号楼', address: '幸福路 2 号' });
    await addBuilding(app, { name: '1 号楼', address: '幸福路 1 号' });
    await addBuilding(app, { name: '3 号楼', address: '平安街 9 号' });
    const all = await app.invoke('buildings:list', {});
    assert.deepEqual(all.data.items.map((b) => b.id), ['BLD-0001', 'BLD-0002', 'BLD-0003']);
    const q1 = await app.invoke('buildings:list', { query: '平安' });
    assert.deepEqual(q1.data.items.map((b) => b.name), ['3 号楼']);
    const q2 = await app.invoke('buildings:list', { query: '幸福路' });
    assert.equal(q2.data.total, 2);
  });
});

/* L03 */
test('L03 buildings:update 更新 name/address/floors/note 并持久化', async () => {
  await withApp(async (app) => {
    const b = await addBuilding(app);
    const r = await app.invoke('buildings:update', { id: b.id, name: '1 号楼（东）', floors: 8, note: '加装电梯' });
    assert.equal(r.ok, true);
    assert.equal(r.data.building.name, '1 号楼（东）');
    assert.equal(r.data.building.floors, 8);
    assert.equal(r.data.building.note, '加装电梯');
    const list = await app.invoke('buildings:list', {});
    assert.equal(list.data.items[0].name, '1 号楼（东）');
    const miss = await app.invoke('buildings:update', { id: 'BLD-9999', name: 'x' });
    assert.equal(miss.ok, false);
    assert.equal(miss.error.code, 'NOT_FOUND');
  });
});

/* L04 */
test('L04 buildings:delete 成功删除；有住户引用时返回 BUILDING_IN_USE', async () => {
  await withApp(async (app) => {
    const b1 = await addBuilding(app);
    await addBuilding(app, { name: '2 号楼' });
    const del1 = await app.invoke('buildings:delete', { id: b1.id });
    assert.equal(del1.ok, true);
    assert.equal(del1.data.deleted, 'BLD-0001');
    const left = await app.invoke('buildings:list', {});
    assert.deepEqual(left.data.items.map((b) => b.id), ['BLD-0002']);
    await addResident(app, 'BLD-0002');
    const del2 = await app.invoke('buildings:delete', { id: 'BLD-0002' });
    assert.equal(del2.ok, false);
    assert.equal(del2.error.code, 'BUILDING_IN_USE');
  });
});

/* L05 */
test('L05 buildings:create 校验：name 必填、floors 为正整数', async () => {
  await withApp(async (app) => {
    const r1 = await app.invoke('buildings:create', { name: '  ', floors: 3 });
    assert.equal(r1.ok, false);
    assert.equal(r1.error.code, 'VALIDATION');
    const r2 = await app.invoke('buildings:create', { name: 'A', floors: 0 });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, 'VALIDATION');
    const r3 = await app.invoke('buildings:create', { name: 'A', floors: 2.5 });
    assert.equal(r3.ok, false);
    assert.equal(r3.error.code, 'VALIDATION');
    const r4 = await app.invoke('buildings:create', { name: 'A', floors: 3 });
    assert.equal(r4.ok, true);
    assert.equal(r4.data.building.floors, 3);
  });
});

/* L06 */
test('L06 residents:create 返回 RES-0001，role 默认 owner', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001', { name: '李四', phone: '13900000002', unit: '2-202' });
    assert.equal(r.id, 'RES-0001');
    assert.equal(r.name, '李四');
    assert.equal(r.phone, '13900000002');
    assert.equal(r.buildingId, 'BLD-0001');
    assert.equal(r.unit, '2-202');
    assert.equal(r.role, 'owner');
    assert.equal(typeof r.createdAt, 'string');
    const t = await addResident(app, 'BLD-0001', { name: '王五', phone: '13900000003', role: 'tenant' });
    assert.equal(t.id, 'RES-0002');
    assert.equal(t.role, 'tenant');
  });
});

/* L07 */
test('L07 residents:list 支持 buildingId 过滤与 query（name/phone/unit）', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    await addBuilding(app, { name: '2 号楼' });
    await addResident(app, 'BLD-0001', { name: '赵六', phone: '13800000011', unit: '1-101' });
    await addResident(app, 'BLD-0002', { name: '钱七', phone: '13800000022', unit: '2-202' });
    const byB = await app.invoke('residents:list', { buildingId: 'BLD-0001' });
    assert.deepEqual(byB.data.items.map((r) => r.id), ['RES-0001']);
    const q = await app.invoke('residents:list', { query: '00000022' });
    assert.deepEqual(q.data.items.map((r) => r.name), ['钱七']);
    const all = await app.invoke('residents:list', {});
    assert.equal(all.data.total, 2);
  });
});

/* L08 */
test('L08 residents:update 更新 phone/unit/role', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const up = await app.invoke('residents:update', { id: r.id, phone: '13800009999', unit: '1-102', role: 'tenant' });
    assert.equal(up.ok, true);
    assert.equal(up.data.resident.phone, '13800009999');
    assert.equal(up.data.resident.unit, '1-102');
    assert.equal(up.data.resident.role, 'tenant');
    const bad = await app.invoke('residents:update', { id: r.id, role: 'admin' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'VALIDATION');
    const miss = await app.invoke('residents:update', { id: 'RES-9999', phone: '1' });
    assert.equal(miss.ok, false);
    assert.equal(miss.error.code, 'NOT_FOUND');
  });
});

/* L09 */
test('L09 residents:delete 删除；有工单引用时返回 RESIDENT_HAS_TICKETS', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r1 = await addResident(app, 'BLD-0001');
    const r2 = await addResident(app, 'BLD-0001', { name: '孙八', phone: '13800000088' });
    const d1 = await app.invoke('residents:delete', { id: r1.id });
    assert.equal(d1.ok, true);
    assert.equal(d1.data.deleted, r1.id);
    await addTicket(app, r2.id);
    const d2 = await app.invoke('residents:delete', { id: r2.id });
    assert.equal(d2.ok, false);
    assert.equal(d2.error.code, 'RESIDENT_HAS_TICKETS');
    const left = await app.invoke('residents:list', {});
    assert.deepEqual(left.data.items.map((x) => x.id), [r2.id]);
  });
});

/* L10 */
test('L10 residents:create 校验：name/phone 必填、buildingId 必须存在、role 合法', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r1 = await app.invoke('residents:create', { name: '', phone: '1', buildingId: 'BLD-0001' });
    assert.equal(r1.ok, false);
    assert.equal(r1.error.code, 'VALIDATION');
    const r2 = await app.invoke('residents:create', { name: 'A', phone: '', buildingId: 'BLD-0001' });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, 'VALIDATION');
    const r3 = await app.invoke('residents:create', { name: 'A', phone: '1', buildingId: 'BLD-9999' });
    assert.equal(r3.ok, false);
    assert.equal(r3.error.code, 'BUILDING_NOT_FOUND');
    const r4 = await app.invoke('residents:create', { name: 'A', phone: '1', buildingId: 'BLD-0001', role: 'boss' });
    assert.equal(r4.ok, false);
    assert.equal(r4.error.code, 'VALIDATION');
  });
});

/* L11 */
test('L11 tickets:create 返回 TKT-0001，status=open，buildingId 取住户所在楼栋快照', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t = await addTicket(app, r.id, { title: '电梯异响', category: 'elevator', priority: 'high' });
    assert.equal(t.id, 'TKT-0001');
    assert.equal(t.status, 'open');
    assert.equal(t.residentId, r.id);
    assert.equal(t.buildingId, 'BLD-0001');
    assert.equal(t.category, 'elevator');
    assert.equal(t.priority, 'high');
    assert.equal(t.assignee, null);
    assert.equal(t.resolution, null);
    assert.equal(t.cancelReason, null);
    assert.equal(t.assignedAt, null);
    assert.equal(t.completedAt, null);
    const t2 = await addTicket(app, r.id, { title: '门锁坏了', category: 'door' });
    assert.equal(t2.id, 'TKT-0002');
    assert.equal(t2.priority, 'normal');
  });
});

/* L12 */
test('L12 tickets:create 校验：住户存在、category/priority 合法、title 必填', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const r1 = await app.invoke('tickets:create', { residentId: 'RES-9999', category: 'door', title: 'x' });
    assert.equal(r1.ok, false);
    assert.equal(r1.error.code, 'RESIDENT_NOT_FOUND');
    const r2 = await app.invoke('tickets:create', { residentId: r.id, category: 'roof', title: 'x' });
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, 'VALIDATION');
    const r3 = await app.invoke('tickets:create', { residentId: r.id, category: 'door', title: ' ' });
    assert.equal(r3.ok, false);
    assert.equal(r3.error.code, 'VALIDATION');
    const r4 = await app.invoke('tickets:create', { residentId: r.id, category: 'door', title: 'x', priority: 'urgent2' });
    assert.equal(r4.ok, false);
    assert.equal(r4.error.code, 'VALIDATION');
  });
});

/* L13 */
test('L13 tickets:list 过滤 status / priority / buildingId / query，按 id 升序', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    await addBuilding(app, { name: '2 号楼' });
    const r1 = await addResident(app, 'BLD-0001');
    const r2 = await addResident(app, 'BLD-0002', { name: '周九', phone: '13800000099' });
    await addTicket(app, r1.id, { title: '水管漏水', priority: 'high' });
    await addTicket(app, r1.id, { title: '门把手松动', category: 'door', priority: 'low' });
    await addTicket(app, r2.id, { title: '电梯停运', category: 'elevator', priority: 'urgent' });
    const all = await app.invoke('tickets:list', {});
    assert.deepEqual(all.data.items.map((t) => t.id), ['TKT-0001', 'TKT-0002', 'TKT-0003']);
    const byB = await app.invoke('tickets:list', { buildingId: 'BLD-0002' });
    assert.deepEqual(byB.data.items.map((t) => t.title), ['电梯停运']);
    const byP = await app.invoke('tickets:list', { priority: 'high' });
    assert.equal(byP.data.total, 1);
    const q = await app.invoke('tickets:list', { query: '门把' });
    assert.deepEqual(q.data.items.map((t) => t.id), ['TKT-0002']);
    const byS = await app.invoke('tickets:list', { status: 'assigned' });
    assert.equal(byS.data.total, 0);
  });
});

/* L14 */
test('L14 tickets:update 可改 title/description/category/priority；已关闭工单返回 TICKET_CLOSED', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t = await addTicket(app, r.id);
    const up = await app.invoke('tickets:update', { id: t.id, title: '厨房水管漏水（急）', priority: 'urgent', category: 'public' });
    assert.equal(up.ok, true);
    assert.equal(up.data.ticket.title, '厨房水管漏水（急）');
    assert.equal(up.data.ticket.priority, 'urgent');
    assert.equal(up.data.ticket.category, 'public');
    await app.invoke('tickets:assign', { id: t.id, assignee: '维修一班' });
    await app.invoke('tickets:complete', { id: t.id, resolution: '更换接头' });
    const closed = await app.invoke('tickets:update', { id: t.id, title: '再改一下' });
    assert.equal(closed.ok, false);
    assert.equal(closed.error.code, 'TICKET_CLOSED');
  });
});

/* L15 */
test('L15 tickets:assign 仅 open 可派单；第二次派单返回 INVALID_STATUS', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t = await addTicket(app, r.id);
    const a1 = await app.invoke('tickets:assign', { id: t.id, assignee: '维修一班' });
    assert.equal(a1.ok, true);
    assert.equal(a1.data.ticket.status, 'assigned');
    assert.equal(a1.data.ticket.assignee, '维修一班');
    assert.equal(typeof a1.data.ticket.assignedAt, 'string');
    const a2 = await app.invoke('tickets:assign', { id: t.id, assignee: '维修二班' });
    assert.equal(a2.ok, false);
    assert.equal(a2.error.code, 'INVALID_STATUS');
    const bad = await app.invoke('tickets:assign', { id: t.id, assignee: ' ' });
    assert.equal(bad.ok, false);
  });
});

/* L16 */
test('L16 tickets:complete 仅 assigned 可完成；设置 done/resolution/completedAt', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t = await addTicket(app, r.id);
    const c1 = await app.invoke('tickets:complete', { id: t.id, resolution: '已修复' });
    assert.equal(c1.ok, false);
    assert.equal(c1.error.code, 'INVALID_STATUS');
    await app.invoke('tickets:assign', { id: t.id, assignee: '维修一班' });
    const c2 = await app.invoke('tickets:complete', { id: t.id, resolution: '更换接头' });
    assert.equal(c2.ok, true);
    assert.equal(c2.data.ticket.status, 'done');
    assert.equal(c2.data.ticket.resolution, '更换接头');
    assert.equal(typeof c2.data.ticket.completedAt, 'string');
    const c3 = await app.invoke('tickets:complete', { id: t.id, resolution: '再来一次' });
    assert.equal(c3.ok, false);
    assert.equal(c3.error.code, 'INVALID_STATUS');
  });
});

/* L17 */
test('L17 tickets:cancel 可取消 open/assigned；done 返回 INVALID_STATUS', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t1 = await addTicket(app, r.id);
    const c1 = await app.invoke('tickets:cancel', { id: t1.id, reason: '住户自行解决' });
    assert.equal(c1.ok, true);
    assert.equal(c1.data.ticket.status, 'cancelled');
    assert.equal(c1.data.ticket.cancelReason, '住户自行解决');
    const c1b = await app.invoke('tickets:cancel', { id: t1.id, reason: '重复取消' });
    assert.equal(c1b.ok, false);
    assert.equal(c1b.error.code, 'INVALID_STATUS');
    const t2 = await addTicket(app, r.id, { title: '另一单' });
    await app.invoke('tickets:assign', { id: t2.id, assignee: '维修一班' });
    await app.invoke('tickets:complete', { id: t2.id, resolution: '好了' });
    const c2 = await app.invoke('tickets:cancel', { id: t2.id, reason: 'x' });
    assert.equal(c2.ok, false);
    assert.equal(c2.error.code, 'INVALID_STATUS');
  });
});

/* L18 */
test('L18 inspections:create 返回 INS-0001 并按 items 计算 issueCount', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const ins = await addInspection(app, 'BLD-0001');
    assert.equal(ins.id, 'INS-0001');
    assert.equal(ins.buildingId, 'BLD-0001');
    assert.equal(ins.inspector, '李工');
    assert.equal(ins.date, '2026-12-01');
    assert.equal(ins.items.length, 2);
    assert.equal(ins.items[1].result, 'issue');
    assert.equal(ins.items[1].note, '3 层东侧不亮');
    assert.equal(ins.issueCount, 1);
  });
});

/* L19 */
test('L19 inspections:list 支持 buildingId 过滤并按 id 升序', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    await addBuilding(app, { name: '2 号楼' });
    await addInspection(app, 'BLD-0001');
    await addInspection(app, 'BLD-0001', { date: '2026-12-02', items: [{ name: '灭火器', result: 'ok' }] });
    await addInspection(app, 'BLD-0002', { date: '2026-12-03', items: [{ name: '疏散灯', result: 'na' }] });
    const all = await app.invoke('inspections:list', {});
    assert.deepEqual(all.data.items.map((x) => x.id), ['INS-0001', 'INS-0002', 'INS-0003']);
    const byB = await app.invoke('inspections:list', { buildingId: 'BLD-0002' });
    assert.equal(byB.data.total, 1);
    assert.equal(byB.data.items[0].issueCount, 0);
  });
});

/* L20 */
test('L20 dashboard:summary 汇总各类计数', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t1 = await addTicket(app, r.id, { title: '单 1' });
    const t2 = await addTicket(app, r.id, { title: '单 2' });
    await addTicket(app, r.id, { title: '单 3' });
    await app.invoke('tickets:assign', { id: t1.id, assignee: '维修一班' });
    await app.invoke('tickets:complete', { id: t1.id, resolution: '好了' });
    await app.invoke('tickets:cancel', { id: t2.id, reason: '不用了' });
    await addInspection(app, 'BLD-0001');
    const s = await app.invoke('dashboard:summary', {});
    assert.equal(s.ok, true);
    assert.equal(s.data.buildings, 1);
    assert.equal(s.data.residents, 1);
    assert.equal(s.data.inspections, 1);
    assert.equal(s.data.tickets.total, 3);
    assert.equal(s.data.tickets.open, 1);
    assert.equal(s.data.tickets.assigned, 0);
    assert.equal(s.data.tickets.done, 1);
    assert.equal(s.data.tickets.cancelled, 1);
  });
});

/* L21 */
test('L21 持久化：关闭后以同一数据目录再次启动，数据仍在且编号延续', async () => {
  const dir = tmpDir('persist');
  let b1;
  await withApp(async (app) => {
    b1 = await addBuilding(app, { name: '持久化楼' });
    await addResident(app, b1.id);
  }, { userDataDir: dir });
  await withApp(async (app) => {
    const list = await app.invoke('buildings:list', {});
    assert.equal(list.data.total, 1);
    assert.equal(list.data.items[0].name, '持久化楼');
    const b2 = await addBuilding(app, { name: '第二栋' });
    assert.equal(b2.id, 'BLD-0002');
    const rs = await app.invoke('residents:list', {});
    assert.equal(rs.data.total, 1);
  }, { userDataDir: dir });
});

/* L22 */
test('L22 全新数据目录：各列表为空、summary 为零、未知通道返回 VALIDATION', async () => {
  await withApp(async (app) => {
    for (const ch of ['buildings:list', 'residents:list', 'tickets:list', 'inspections:list']) {
      const r = await app.invoke(ch, {});
      assert.equal(r.ok, true);
      assert.equal(r.data.total, 0);
      assert.deepEqual(r.data.items, []);
    }
    const s = await app.invoke('dashboard:summary', {});
    assert.equal(s.data.buildings, 0);
    assert.equal(s.data.tickets.total, 0);
    const bad = await app.invoke('nope:channel', {});
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'VALIDATION');
  });
});

/* L23 */
test('L23 渲染器：标题、5 个视图 tab、默认总览视图可见', async () => {
  await withApp(async (app) => {
    assert.equal(app.document.getElementById('app-title').textContent.trim(), '物业报修与巡检台');
    const tabs = app.document.querySelectorAll('#tabs [data-view]');
    assert.equal(tabs.length, 5);
    const views = Array.from(tabs).map((b) => b.getAttribute('data-view'));
    assert.deepEqual(views, ['dashboard', 'buildings', 'residents', 'tickets', 'inspections']);
    await flush(30);
    const h2 = app.document.querySelector('#view-root h2');
    assert.ok(h2 && h2.textContent.includes('总览'));
  });
});

/* L24 */
test('L24 渲染器：点击 tab 切换视图；新建工单后工单视图可见行', async () => {
  await withApp(async (app) => {
    await addBuilding(app);
    const r = await addResident(app, 'BLD-0001');
    const t = await addTicket(app, r.id, { title: '渲染测试工单' });
    const ticketsTab = app.document.querySelector('#tabs [data-view="tickets"]');
    ticketsTab.click();
    await flush(40);
    const h2 = app.document.querySelector('#view-root h2');
    assert.ok(h2 && h2.textContent.includes('报修工单'));
    const li = app.document.querySelector('#view-root li[data-id="' + t.id + '"]');
    assert.ok(li, 'ticket row should be rendered');
    assert.ok(li.textContent.includes('渲染测试工单'));
    const bldTab = app.document.querySelector('#tabs [data-view="buildings"]');
    bldTab.click();
    await flush(40);
    assert.ok(app.document.querySelector('#view-root h2').textContent.includes('楼栋'));
    assert.ok(app.document.querySelector('#view-root li[data-id="BLD-0001"]'));
  });
});
