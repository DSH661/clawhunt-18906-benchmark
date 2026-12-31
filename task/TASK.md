# #09893 物业报修与巡检台 — Electron 桌面端 · 重构迁移（困难）

## 0. 一句话

在既有**遗留** Electron 31 + Node 22 桌面应用「物业报修与巡检台」上，按三轮评审反馈完成：
（v1）安全与契约重构 →（v2）数据层迁移（分片、原子写、版本化迁移链）→（v3）命令式撤销/重做与审计日志；
既有 24 项行为测试保持全绿（逐字节冻结，不得修改）。

## 1. 现状（initial workspace）

```
main.js                      遗留单文件主进程：webPreferences { nodeIntegration: true, contextIsolation: false }
renderer/index.html          5 个视图 tab：dashboard / buildings / residents / tickets / inspections
renderer/store.js            遗留数据层：直接 require('fs') 读写 userData/repairs-v1.json（单文件 JSON，schema v1）
renderer/app.js              遗留渲染层：点击 tab → invoke → 整块 innerHTML 重绘 #view-root
renderer/styles.css
tests/legacy/behaviors.test.js   24 项既有行为测试（L01–L24，冻结）
tests/harness/boot.cjs       无头启动器（冻结）
scripts/smoke.js             真实 Electron 冒烟（npm run smoke）
```

数据模型（`repairs-v1.json`，`version: 1`）：

```
{ "version": 1, "seq": { building, resident, ticket, inspection },
  "buildings": [ { id:"BLD-0001", name, address, floors, note, createdAt } ],
  "residents": [ { id:"RES-0001", name, phone, buildingId, unit, role:"owner|tenant", createdAt } ],
  "tickets":   [ { id:"TKT-0001", residentId, buildingId, category, title, description, priority,
                   status:"open|assigned|done|cancelled", assignee, resolution, cancelReason,
                   createdAt, updatedAt, assignedAt, completedAt } ],
  "inspections": [ { id:"INS-0001", buildingId, inspector, date:"YYYY-MM-DD",
                     items:[{name, result:"ok|issue|na", note}], issueCount, createdAt } ] }
```

既有 17 个通道（**名称与语义冻结**，信封 `{ok:true,data}` | `{ok:false,error:{code,message}}`）：

| 通道 | 入参 | 出参 |
|---|---|---|
| `dashboard:summary` | `{}` | `{buildings, residents, tickets:{open,assigned,done,cancelled,total}, inspections}` |
| `buildings:list` | `{query?}` | `{items, total}`（按 id 升序；query 匹配 name/address） |
| `buildings:create` | `{name, address?, floors, note?}` | `{building}` |
| `buildings:update` | `{id, name?, address?, floors?, note?}` | `{building}` |
| `buildings:delete` | `{id}` | `{deleted}`；有住户/工单引用 → `BUILDING_IN_USE` |
| `residents:list` | `{buildingId?, query?}` | `{items, total}` |
| `residents:create` | `{name, phone, buildingId, unit?, role?}` | `{resident}`；role 默认 `owner` |
| `residents:update` | `{id, name?, phone?, unit?, role?}` | `{resident}` |
| `residents:delete` | `{id}` | `{deleted}`；有工单 → `RESIDENT_HAS_TICKETS` |
| `tickets:list` | `{status?, priority?, buildingId?, query?}` | `{items, total}` |
| `tickets:create` | `{residentId, category, title, description?, priority?}` | `{ticket}`（status=open；buildingId 取住户快照） |
| `tickets:update` | `{id, title?, description?, category?, priority?}` | `{ticket}`；done/cancelled → `TICKET_CLOSED` |
| `tickets:assign` | `{id, assignee}` | `{ticket}`；仅 open → assigned |
| `tickets:complete` | `{id, resolution?}` | `{ticket}`；仅 assigned → done |
| `tickets:cancel` | `{id, reason?}` | `{ticket}`；done/cancelled → `INVALID_STATUS` |
| `inspections:list` | `{buildingId?}` | `{items, total}` |
| `inspections:create` | `{buildingId, inspector, date, items}` | `{inspection}` |

常量：`CATEGORIES = plumbing|electrical|door|elevator|public|other`；`PRIORITIES = low|normal|high|urgent`；
`ROLES = owner|tenant`；`TICKET_STATUSES = open|assigned|done|cancelled`；检查项结果 `ok|issue|na`。
错误码：`VALIDATION / NOT_FOUND / BUILDING_NOT_FOUND / RESIDENT_NOT_FOUND / BUILDING_IN_USE /
RESIDENT_HAS_TICKETS / TICKET_CLOSED / INVALID_STATUS / NOTHING_TO_UNDO / NOTHING_TO_REDO / INTERNAL`。

**遗留问题（本轮要修）**：`nodeIntegration:true` + `contextIsolation:false`；renderer 直接读写文件；无
payload 校验；单文件 JSON 无原子写/无备份/无 schema 迁移；无撤销/重做；无审计。

## 2. 第 1 轮评审反馈：安全与契约（v1）

1. 窗口安全：`nodeIntegration: false`、`contextIsolation: true`、`preload` 指向 `preload.js`。
2. `preload.js` 用 `contextBridge.exposeInMainWorld('repairs', { invoke, listChannels })` 暴露白名单 API；
   不得向 renderer 暴露 `ipcRenderer` / `require` / `process` / `fs`。
3. 新增 `shared/ipc-contract.js`（CommonJS）：导出 `CHANNELS`、`ALL_CHANNELS`（≥18 个通道，含全部既有通道与
   下文 v2/v3 新通道）、`ERROR_CODES`、业务常量、`validate(channel, payload)`。
4. 每个通道有 payload 校验器：**未知通道 / 空通道 / 缺必填字段 / 错类型 / 越界枚举** 在进入业务层之前返回
   `{ok:false, error:{code:'VALIDATION', message}}`；错误消息不得包含堆栈、绝对路径或 `file://`。
5. 全部通道在主进程 `ipcMain.handle` 注册并分派（建议 `main/ipc/register.js`）；未知异常收敛为
   `{ok:false,error:{code:'INTERNAL', message:'internal error'}}`。
6. renderer 零 Node 访问：`renderer/*.js` 不得出现 `require(` / `process.` / `module.exports`；
   `renderer/index.html` 加 CSP meta（`script-src 'self'`，无内联脚本、无远程脚本/样式）；
   renderer 拆分为 单向数据流：`renderer/store.js`（状态+订阅）、`renderer/views.js`（纯视图）、
   `renderer/render.js`（渲染）、`renderer/app.js`（装配+动作）。
7. 既有 17 个通道的行为、字段、错误码保持与第 1 节一致（24 项既有测试逐字节冻结，必须通过）。

## 3. 第 2 轮评审反馈：数据层迁移（v2）

1. 数据落盘迁到主进程仓储层，**按楼栋分片**：
   - `data/meta.json`：`{schemaVersion: 3, seq:{building,resident,ticket,inspection}}`
   - `data/buildings.json`：`{items:[building,...]}`
   - `data/shards/<buildingId>.json`：`{buildingId, residents:[], tickets:[], inspections:[]}`
   - `data/history.json`（v3 用）、`data/audit.jsonl`（v3 用）、`data/backups/`（迁移备份）
2. **原子写 + 轮转**：每次写 `<file>` 前先写 `<file>.tmp`；若 `<file>` 存在则把旧 `<file>` 轮转为
   `<file>.bak`（旧 `.bak` 先轮为 `<file>.bak2`），再把 tmp rename 为 `<file>`。
3. **损坏两级回退**：读 JSON 时若主文件解析失败 → 依次尝试 `.bak` → `.bak2`；成功回退时
   `storage:info.lastRecovery = {file, source:'bak'|'bak2', at}`；全坏则以空库启动并记录
   `source:'empty'`（不崩溃）。
4. **版本化迁移链**：`v1 → v2 → v3`。
   - v1 = 遗留 `repairs-v1.json`（位于 userData 根）；v2 = 分实体文件（`data/buildings.json`、
     `residents.json`、`tickets.json`、`inspections.json`、`meta.json` schemaVersion=2）；
     v3 = 分片布局（上）。
   - 应用启动时若发现 `repairs-v1.json` 且没有 `data/meta.json` → **自动迁移到 v3**（旧文件直接可开）。
   - 迁移前把原 `repairs-v1.json` 备份到 `data/backups/repairs-v1.json`（内容逐字节一致）。
   - 迁移**幂等**：已是最新版本时 `data:migrate` 返回 `{fromVersion:3, toVersion:3, steps:[], backup:null}`。
   - 新通道 `data:migrate`：入参 `{to?: 2|3}`；出参 `{fromVersion, toVersion, steps:[...], backup}`。
5. **CSV 导入校验报告**：新通道 `data:importCsv`：入参 `{entity:'residents'|'tickets', csv}`。
   - 表头必须精确匹配：
     - residents：`name,phone,buildingId,unit,role`
     - tickets：`residentId,category,title,description,priority`
     表头不符 / entity 非法 / 空 CSV → `VALIDATION`。
   - 数据行以逗号分隔（不做引号转义），每行可少于表头列数时缺列按空串处理，但必须满足业务校验：
     residents：name 必填、phone 必填、buildingId 必须存在、role 空则 `owner` 且在 ROLES 内；
     tickets：residentId 必须存在、category 在 CATEGORIES、title 必填、priority 空则 `normal` 且在 PRIORITIES。
   - 合法行入库；坏行跳过并给出 `failures:[{line, reason}]`（`line` 为 1 起始的物理行号，表头=第 1 行）。
   - 出参：`{entity, total, imported, skipped, failures}`。
6. 新通道 `storage:info`：`{schemaVersion, layout:'sharded', dataDir, files:[...相对 dataDir 的路径],
   counts:{buildings,residents,tickets,inspections}, lastRecovery}`。

## 4. 第 3 轮评审反馈：命令式撤销/重做与审计（v3）

1. 所有变更（新建/编辑/删除楼栋、住户、工单、巡检，派单/完成/取消，CSV 导入）以**命令对象**记入
   undo/redo 栈（持久化到 `data/history.json`）：
   - 栈上限 **100**（超出丢弃最旧）；新命令清空 redo；
   - **合并**：连续两次 `update` 若为同一实体且变更字段集合相同（mergeKey 相同）→ 合并为一条撤销步
     （一次 undo 回到最初值）；
   - 撤销/重做覆盖 create/update/delete/assign/complete/cancel/import 全部类型（import 一次 undo 移除
     全部导入行，redo 恢复）。
2. 新通道：
   - `history:status` → `{canUndo, canRedo, undoDepth, redoDepth, limit:100}`
   - `history:undo` → `{undone:{seq,type,summary}, status:{...}}`；空栈 → `NOTHING_TO_UNDO`
   - `history:redo` → `{redone:{seq,type,summary}, status:{...}}`；空栈 → `NOTHING_TO_REDO`
   - `history:list` → `{items:[{seq,ts,type,summary,entityType,entityId,effectCount}], limit, undoDepth, redoDepth}`
     （`items` 为 undo 栈，最新在前）
   - 撤销/重做消息必须跨重启有效：重启后 `history:status.canUndo === true`，可继续 undo。
3. 审计日志（追加式 `data/audit.jsonl`，每行一条 JSON，撤销/重做不删改历史）：
   - 字段：`{id, ts, actor, action, entity, entityId, detail}`
   - `action` 取值：`building.create|building.update|building.delete`、`resident.create|resident.update|resident.delete`、
     `ticket.create|ticket.update|ticket.assign|ticket.complete|ticket.cancel`、`inspection.create`、
     `data.import`、`data.migrate`、`history.undo`、`history.redo`
   - 新通道 `audit:list`：入参 `{limit?:1..200}`（默认 50）→ `{items:[最近 limit 条，按 id 升序], total}`
4. 24 项既有行为与 v1/v2 的契约全部保持。

## 5. 非目标

- 不做 UI 视觉重设计（保持 5 个视图与既有 DOM 结构：`#app-title`、`#tabs [data-view]`、`#view-root h2` 等）；
- 不引入数据库、网络服务或第三方运行时依赖（devDependencies 仅 electron 31.7.7 + jsdom 24.1.3）；
- 不做多窗口/多用户/云同步；不改既有通道名与错误码含义。

## 6. 验收标准（验收方按此核对，逐条可判 是/否）

1. **完整题**：`task/`（TASK.md + docs + initial）、`solution/`（reference + patch + DESIGN + BENCHMARKS）、
   `verifier/`（独立判分器 64 项 + 9 个判别变体）齐全；`python tools/check_package.py --no-write` 输出
   `4/4 parts present` 与 `manifest: ok`。
2. **环境独立启动并稳定复现**：`npm ci` 后 `npm test`（24 pass）、`npm run smoke`（真实 Electron，exit=0、
   consoleErrors=0、PNG 非空）在 initial 与 reference 均通过；无 Docker/数据库/账号依赖。
3. **verifier 独立设计复核**：`verifier/` 不 import 被测内部符号（只经 contract 信封、DOM、userData 文件观察）；
   覆盖架构与安全（A01–A08）、v1/v2/v3 行为（B01–B20）、一致性与边界（C01–C08）、既有回归（R00–R24）、
   真实冒烟（S01）与性能预算（S02–S03）；reference 64/64 PASS、initial 按设计失败（33/64）。
4. **不完整实现 / 规避测试不通过；不同正确实现均通过**：`verifier/discrimination-report.json` 中
   S1–S8 八个偷懒/错误变体全部 FAIL 且命中各自 must_fail；ALT（快照式 undo/redo，第二套正确实现）64/64 PASS。
5. **来源与授权**：LICENSE（MIT + 明确允许 AI 训练/评测/改写）、SOURCES.md、THIRD-PARTY.md、
   UNIQUENESS.md 齐全；纯合成数据，无真实数据/凭证/隐私。

## 7. 规则

- 允许：新增 `shared/`、`main/`、`preload.js`、拆分 `renderer/`、改 `main.js`、新增通道与存储布局（须符合上文契约）。
- 禁止：修改 `tests/legacy/behaviors.test.js` 与 `tests/harness/boot.cjs`（逐字节冻结）；改既有通道名/错误码/
  字段语义；引入 electron/jsdom 以外的运行时依赖；把数据写回 `repairs-v1.json`（迁移后以 v3 分片为准）。

## 8. 环境与复现

- Node 22（实测 v22.23.2）+ npm 12.0.2；devDependencies：`electron@31.7.7`、`jsdom@24.1.3`（package-lock 固定）。
- `npm ci` → `npm test`（24 项既有测试）→ `npm run smoke`（真实 Electron 冒烟）。
- 判分（在题包根）：`python verifier/run_verifier.py --target solution/reference --out verifier/report.json`；
  `python verifier/check_discrimination.py`；`python tools/check_package.py --no-write`。
- 本机无 Docker / 数据库依赖；`docs/repro.md` 给出逐步复现命令。

## 9. 交付物

```
task/TASK.md  task/docs/{baseline,repro}.md  task/initial/...
solution/reference/...  solution/reference-solution.patch  solution/DESIGN.md  solution/BENCHMARKS.md
verifier/run_verifier.py  verifier/harness/{lib,checks}.cjs  verifier/goldens/  verifier/variants/  verifier/*.json
tools/{check_package,make_manifest}.py  fixtures/  logs/  rubric.md/json  README.md  LICENSE  SOURCES.md
THIRD-PARTY.md  UNIQUENESS.md  MANIFEST.sha256  package-report.json
```
