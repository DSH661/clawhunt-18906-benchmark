# DESIGN.md — 参考解设计（#09893 重构迁移）

范围：`solution/reference` 相对 `task/initial` 的全部改动（见 `reference-solution.patch`，13 个文件）。

## 1. 安全与契约（v1）

- `main.js`：`webPreferences { preload, nodeIntegration:false, contextIsolation:true, sandbox:false }`；
  装配 `createRepo → createAudit → createHistory → createServices → registerIpc`，`history.setApplier(services.applyEffects)`。
- `preload.js`：`contextBridge.exposeInMainWorld('repairs', { invoke, listChannels })`；
  `invoke` 先用 `contract.ALL_CHANNELS` 做白名单，再做 JSON 序列化，转 `ipcRenderer.invoke`；
  未注册 handler 的错误收敛为 VALIDATION，其余异常收敛为 INTERNAL（不泄栈）。
- `shared/ipc-contract.js`：25 个通道常量（17 既有 + 8 新）、`ERROR_CODES`、业务常量、`validate(channel, payload)`
  与逐通道校验器（必需/可选字段、类型、枚举、日期格式、items 数组结构）；未知通道/空 payload/坏字段 → 返回字符串错误。
- `main/ipc/register.js`：`ALL_CHANNELS.forEach(ch => ipcMain.handle(ch, ...))`：
  `validate` 失败 → `{ok:false,error:{code:'VALIDATION'}}`；`services.dispatch` 抛错带 `code` 则原样返回（消息已净化为业务语义）；
  其余 → `INTERNAL` + `'internal error'`。
- `renderer/`：`store.js`（极简 store：getState/setState/subscribe）、`views.js`（纯函数 → HTML）、
  `render.js`（state → `#view-root.innerHTML` + tab 激活）、`app.js`（tab 点击 = 动作：invoke → setState）。
  `index.html` 加 CSP meta（`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'`），
  4 个外链脚本，无内联脚本。

## 2. 数据层（v2）：分片 + 原子写 + 迁移链

`main/store/repo.js`：

- 布局（v3）：`data/meta.json`（schemaVersion/seq）、`data/buildings.json`（`{items}`）、
  `data/shards/<buildingId>.json`（`{buildingId, residents, tickets, inspections}`）、`data/backups/`、`data/history.json`、`data/audit.jsonl`。
- 原子写 `writeJsonFile(file, obj)`：写 `<file>.tmp` → 旧 `.bak` 轮为 `.bak2` → 旧 `<file>` 轮为 `.bak` → rename(tmp→file)。
- 读回退 `readJsonFile(file)`：`file → .bak → .bak2`；成功回退记 `lastRecovery={file,source}`；全坏 → 记录 `source:'empty'` 返回 null（空库启动）。
- 脏标记 `dirty{meta,buildings,shards:Set}`：只有被改动的 meta/buildings/分片才写盘（避免每次全量写）。
- 迁移链 `migrate({to})`：
  - `v1→v2`：备份 `repairs-v1.json` 到 `data/backups/repairs-v1.json` → 写 `buildings/residents/tickets/inspections.json`（`{items}`）+ `meta.json(schemaVersion:2)`；
  - `v2→v3`：按 `buildingId` 分组写 `data/shards/<bid>.json`（无归属记录的兜底建片）→ 删除 v2 平铺文件 → `meta.json(schemaVersion:3)`；
  - 幂等：`from >= to` 直接返回 `{steps:[]}`；启动 `init()` 自动检测 v1（无 meta 时）→ 迁移到 v3，并以 `data.migrate` 审计入账。
- `storageInfo()`：返回 `schemaVersion/layout/dataDir/files[相对 dataDir]/counts/lastRecovery`。
- `exportState()/importState()`：整库快照（供 ALT 快照式历史实现复用）。

## 3. 命令式撤销/重做（v3）

`main/store/history.js`：

- 命令 = `{seq, ts, type:'create'|'update'|'delete'|'import', summary, mergeKey, effects:[{entityType, entityId, before, after}]}`。
- `record(cmd)`：若 `type==='update'` 且 `mergeKey` 与栈顶相同 → 合并（更新 `after`/summary/ts，不新增条目）；否则入栈；
  新命令清空 redo；`undo.length > 100` 时 `shift()` 丢弃最旧。
- `mergeKey` 由 `domain` 计算：`<entityType>:<id>:<changedFields（排序逗号连接）>`；连续两次同实体同字段集合的编辑合并为一条撤销步。
- `undo()`：弹出栈顶 → `applyEffects(effects,'undo')`（逆序：`before===null` 则删除实体，否则 `replaceEntity(before)`）→ 压入 redo → 写盘。
- `redo()`：反向同理（`after`）。
- `load()`：读 `data/history.json` 恢复 undo/redo/seq（跨重启可继续 undo/redo）。
- `status()/list()`：`{canUndo,canRedo,undoDepth,redoDepth,limit:100}` 与 undo 栈（最新在前）。

## 4. 审计（v3）

`main/store/audit.js`：追加式 `data/audit.jsonl`（`appendRaw` 逐行 JSON：`{id,ts,actor:'local',action,entity,entityId,detail}`）；
`audit:list` 取最近 `limit` 条（按 id 升序）并返回 `total`。撤销/重做只追加 `history.undo` / `history.redo`，不改历史。
启动迁移时 repo 收集 `bootAuditEvents`，由 main 在 audit 初始化后补记 `data.migrate`。

## 5. 业务服务（domain）

`main/domain/index.js`：`dispatch(channel,payload)` → handlers。
- 既有 17 通道按第 1 节契约实现（与 initial 行为逐条一致，24 项既有测试冻结通过）。
- 每次变更：先改内存 state → `repo.persist()` → `history.record(...)` → `audit.append(...)`。
- `data:importCsv`：表头精确匹配；逐行业务校验；坏行记 `{line, reason}`（line 为 1 起始物理行号）；
  合法行入库并作为一条 `import` 命令入历史（effects 为全部新建记录），可整体 undo/redo。
- `data:migrate` / `storage:info` / `history:*` / `audit:list` 见 TASK.md 第 3/4 节。

## 6. verifier 设计（为什么这样判）

- **黑盒**：`verifier/harness/lib.cjs` 自建 Mock electron + jsdom 启动被测 main/preload/renderer；
  `checks.cjs` 只通过 `window.repairs.invoke` 信封、DOM、userData 下文件观察，不 import 被测内部模块。
- **独立期望**：所有期望值在判分器内按 TASK.md 规格计算（如迁移后的逐条字段、`.bak` 轮转语义、mergeKey 合并次数、
  undoDepth=100 上限、CSV 失败行号等），不读被测内部状态。
- **覆盖**：A 架构安全（静态+运行期）8 项；B v1/v2/v3 行为 20 项；C 一致性与边界 8 项；R 既有回归 25 项（R00 golden 逐字节 + R01–R24 实跑 TAP）；
  S01 真实 Electron 冒烟 + S02 jsdom 启动 + S03 性能预算（150 次 create < 8000ms）——共 64 项。
- **区分度**：`verifier/check_discrimination.py` 复制 reference 后覆写变体文件再跑 64 项：
  S1–S8 每个偷懒/错误变体必须 FAIL 且命中各自 must_fail；ALT（快照式 undo/redo，第二套正确实现）必须 64/64 PASS。
