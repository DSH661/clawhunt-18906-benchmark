# BENCHMARKS.md — 实测数字（全部来自 logs/ 与 verifier/*.json 的原始输出）

环境：Windows 11；Node v22.23.2 / npm 12.0.2；Electron 31.7.7；jsdom 24.1.3；Python 3.12；无 Docker。

## 1. 既有行为测试（npm test，24 项）

| 目标 | 结果 |
|---|---|
| task/initial | **24 pass / 0 fail**（~2.6s） |
| solution/reference | **24 pass / 0 fail**（~3.3s） |

## 2. 真实 Electron 冒烟（node scripts/smoke.js）

| 目标 | 结果 |
|---|---|
| task/initial | exit=0，~1.3s，PNG 18767 B，consoleErrors=0（`logs/smoke-initial.log/.png`） |
| solution/reference | exit=0，~1.8s，PNG 非空（>10KB），consoleErrors=0（`logs/smoke-reference.log/.png`） |

## 3. 独立判分器（64 项：A01–A08 / B01–B20 / C01–C08 / R00–R24 / S01–S03）

| 目标 | 结果 |
|---|---|
| solution/reference | **64/64 PASS**（`verifier/report.json`，`logs/verifier-reference.log`） |
| task/initial | **33/64 PASS，31 FAIL → FAIL**（失败集：A01–A06,A08；B01,B03–B12,B14–B20；C02–C07；`verifier/initial-report.json`） |

## 4. 判别套件（9 变体，`verifier/discrimination-report.json`）

| 变体 | 结果 | 说明 |
|---|---|---|
| ALT（快照式 undo/redo，第二套正确实现） | **64/64 PASS** | 与 reference 的 effects-diff 命令式历史结构不同 |
| S1 跳过 v1 迁移 | FAIL（60/64） | 命中 B02/B03/B04/C08 |
| S2 跳过 payload 校验 | FAIL（38/64） | 命中 A08/B13 |
| S3 无撤销/重做 | FAIL（51/64） | 命中 B14–B20/C02–C06 |
| S4 无审计 | FAIL（61/64） | 命中 B09/B10/C07 |
| S5 安全假修复（nodeIntegration:true） | FAIL（62/64） | 命中 A01 |
| S6 盲导入（坏行照收） | FAIL（61/64） | 命中 B11/B12/B13 |
| S7 无 .bak/无回退 | FAIL（61/64） | 命中 B06/B07/B08 |
| S8 历史不持久化 + 无上限 | FAIL（62/64） | 命中 B18/B19 |

## 5. 性能预算（S03）

- 150 次 `buildings:create` + `buildings:list`：**~1.8s**（预算 < 8000ms；reference 带脏标记增量写盘）。
- reference 每次 create 仅写变更的 meta/buildings/分片 + history + audit；无变化文件不重写。

## 6. 干净复现（logs/clean-repro.log）

全新拷贝（不含 node_modules）→ `npm ci` → `npm test`（24 pass）×2 → `run_verifier` reference 64/64 →
`check_discrimination` ALL OK → `check_package` 4/4 parts present + manifest ok → `clean-repro: OK`。

## 7. 补丁验证

`git -c core.autocrlf=false apply --check solution/reference-solution.patch` → OK；
apply 后与 `solution/reference` 逐字节一致（排除 node_modules）。
