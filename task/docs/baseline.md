# baseline.md — 初始状态（initial）与基线数字

## initial 结构（遗留，待重构迁移）

- `main.js`：单文件主进程；`BrowserWindow` 的 `webPreferences` 为 `nodeIntegration: true, contextIsolation: false, sandbox: false`；不加载 preload。
- `renderer/store.js`：直接 `require('fs')` 读写 `userData/repairs-v1.json`（单文件 JSON，`version: 1`）。
- `renderer/app.js`：点击 tab → `window.repairs.invoke` → 整块 `#view-root.innerHTML` 重绘。
- `renderer/index.html`：5 个 `data-view` tab：dashboard / buildings / residents / tickets / inspections。
- `tests/legacy/behaviors.test.js`：24 项既有行为测试（L01–L24，冻结字节）。
- `tests/harness/boot.cjs`：无头 jsdom 启动器（冻结字节）。

## 遗留缺陷（本轮迁移要修的点）

1. 安全：`nodeIntegration: true` + `contextIsolation: false`，renderer 拥有 Node 原生能力（`require('fs')` 可直接改库）。
2. 契约：没有 `shared/ipc-contract.js`，没有逐通道 payload 校验器，未知通道只在 store.js 里返回一条 VALIDATION。
3. 存储：单文件 `repairs-v1.json`，`fs.writeFileSync` 直写，无原子写、无 `.bak`、无损坏回退、无 schema 版本链。
4. 缺失 v2/v3 能力：`data:migrate / data:importCsv / storage:info / history:* / audit:list` 全部未实现。
5. 无撤销/重做、无审计日志；`renderer` 没有单向数据流分层。

## 基线实测（真实运行，本机 Windows 11；Node v22.23.2 / npm 12.0.2；Electron 31.7.7；jsdom 24.1.3）

| 项目 | 命令 | 结果 |
|---|---|---|
| 既有测试 | `node --test tests/legacy/behaviors.test.js` | **24 pass / 0 fail**（initial） |
| 真实 Electron 冒烟 | `node scripts/smoke.js` | exit=0，~1.3s，PNG≈18.7KB，consoleErrors=0 |
| 独立判分器（initial） | `python verifier/run_verifier.py --target task/initial --out verifier/initial-report.json` | **33/64 PASS → FAIL**（31 项设计失败，见 `logs/verifier-initial.log`） |
| 独立判分器（reference） | `python verifier/run_verifier.py --target solution/reference --out verifier/report.json` | **64/64 PASS**（见 `logs/verifier-reference.log`） |

## initial 上仍通过（预期）的检查

- 既有行为回归 R00–R24（24 项测试 + golden）、S01（真实冒烟）、S02（jsdom 启动）、S03（性能）； 
- A07（未知通道 → VALIDATION，遗留 store 已返回）、B02（遗留 v1 就是它的原生格式）、B13（未知通道 → VALIDATION）、
  C01（基础摘要一致）、C08（v1 + 新增数据持久化）。
其余 31 项（A01–A06/A08、B01/B03–B12/B14–B20、C02–C07）在 initial 上按设计失败。

## 数据规模（v1 样例 `fixtures/repairs-v1.sample.json`）

2 栋楼、2 位住户、2 张工单（open / done）、1 条巡检记录（2 项检查，1 项 issue）。
