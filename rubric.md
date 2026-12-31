# rubric.md — 验收 rubric（是/否判定，逐项有自动检查 id）

> 对应 5 条验收标准，共 32 条是/否判定项（每项：判据 / 判定方法 / 证据）。

## 完整题

- [R01] **task/TASK.md 含三轮评审反馈、非目标、验收、规则**（标准 1. 一道完整的题：任务说明、初始 workspace、参考解、verifier 齐全）
  - 判定：check_package 检查 + 人工核对 → 是/否
  - 证据：`task/TASK.md`
- [R02] **task/docs 含 baseline.md 与 repro.md**（标准 1. 完整题）
  - 判定：check_package 文件存在性 → 是/否
  - 证据：`task/docs/`
- [R03] **initial 含遗留应用（单文件 main.js, nodeIntegration:true）与 24 项既有行为测试**（标准 1. 完整题）
  - 判定：check_package 静态检查 → 是/否
  - 证据：`task/initial/`
- [R04] **solution 含 reference、patch、DESIGN.md、BENCHMARKS.md**（标准 1. 完整题）
  - 判定：check_package 检查 + git apply --check → 是/否
  - 证据：`solution/`
- [R05] **reference-solution.patch 应用后与 reference 逐字节一致**（标准 1. 完整题）
  - 判定：git -c core.autocrlf=false apply 后对比 → 是/否
  - 证据：`logs/clean-repro.log`
- [R06] **verifier 含 run_verifier.py、harness、goldens、variants、3 份报告**（标准 1. 完整题）
  - 判定：check_package 检查 → 是/否
  - 证据：`verifier/`
## 启动与复现

- [R07] **initial npm ci 后 npm test 24 pass / 0 fail**（标准 2. 环境能独立启动并稳定复现）
  - 判定：真实运行并留存 TAP 输出 → 是/否
  - 证据：`logs/initial-tests.log`
- [R08] **reference npm test 24 pass / 0 fail**（标准 2. 启动与复现）
  - 判定：真实运行并留存 TAP 输出 → 是/否
  - 证据：`logs/reference-tests.log`
- [R09] **initial 真实 Electron 冒烟 exit=0、consoleErrors=0、PNG 非空**（标准 2. 启动与复现）
  - 判定：node scripts/smoke.js → 是/否
  - 证据：`logs/smoke-initial.log/.png`
- [R10] **reference 真实 Electron 冒烟 exit=0、consoleErrors=0、PNG 非空**（标准 2. 启动与复现）
  - 判定：node scripts/smoke.js → 是/否
  - 证据：`logs/smoke-reference.log/.png`
- [R11] **无 Docker/数据库/账号依赖，仅 electron+jsdom 两个 devDependencies**（标准 2. 启动与复现）
  - 判定：package.json / lock 检查 → 是/否
  - 证据：`task/initial/package.json`
- [R12] **全新拷贝 clean-repro：npm ci → 24 pass ×2 → verifier 64/64 → check_package 4/4 + manifest ok**（标准 2. 启动与复现）
  - 判定：logs/clean-repro.log 原始输出 → 是/否
  - 证据：`logs/clean-repro.log`
## 判分器

- [R13] **verifier 不 import 被测内部符号，仅走 contract 信封/DOM/文件**（标准 3. verifier 由工程师独立设计复核，覆盖功能与回归、正确性检查）
  - 判定：check_package 静态检查 + 代码复核 → 是/否
  - 证据：`verifier/harness/checks.cjs`
- [R14] **reference 64/64 PASS 且 id 集合精确等于设计集合**（标准 3. verifier 独立设计）
  - 判定：run_verifier --target solution/reference → 是/否
  - 证据：`verifier/report.json`
- [R15] **initial 33/64，失败集精确等于设计失败集（31 项）**（标准 3. verifier 独立设计）
  - 判定：run_verifier --target task/initial → 是/否
  - 证据：`verifier/initial-report.json`
- [R16] **A 组 8 项覆盖架构安全（静态+运行期）**（标准 3. verifier 独立设计）
  - 判定：checks.cjs A01–A08 → 是/否
  - 证据：`verifier/report.json`
- [R17] **B 组 20 项覆盖 v2/v3 行为（迁移/备份/回退/审计/导入/撤销重做）**（标准 3. verifier 独立设计）
  - 判定：checks.cjs B01–B20 → 是/否
  - 证据：`verifier/report.json`
- [R18] **C 组 8 项覆盖一致性与边界**（标准 3. verifier 独立设计）
  - 判定：checks.cjs C01–C08 → 是/否
  - 证据：`verifier/report.json`
- [R19] **R 组 25 项：golden 逐字节 + 24 项既有行为在目标 workspace 实跑**（标准 3. verifier 独立设计）
  - 判定：R00 sha256 比对 + TAP 解析 → 是/否
  - 证据：`verifier/report.json`
- [R20] **S 组：真实冒烟 + jsdom 启动 + 性能预算（150 create < 8000ms）**（标准 3. verifier 独立设计）
  - 判定：S01–S03 → 是/否
  - 证据：`verifier/report.json`
## 区分度

- [R21] **ALT（快照式 undo/redo 第二套正确实现）64/64 PASS**（标准 4. 不完整实现与规避测试不通过；不同正确实现均通过）
  - 判定：check_discrimination.py → 是/否
  - 证据：`verifier/discrimination-report.json`
- [R22] **S1 跳过 v1 迁移：FAIL 且命中 B02/B03/B04/C08**（标准 4. 区分度）
  - 判定：check_discrimination.py → 是/否
  - 证据：`verifier/discrimination-report.json`
- [R23] **S2 跳过 payload 校验：FAIL 且命中 A08/B13**（标准 4. 区分度）
  - 判定：check_discrimination.py → 是/否
  - 证据：`verifier/discrimination-report.json`
- [R24] **S3 无撤销/重做：FAIL 且命中 B14–B20/C02–C06**（标准 4. 区分度）
  - 判定：check_discrimination.py → 是/否
  - 证据：`verifier/discrimination-report.json`
- [R25] **S4 无审计：FAIL 且命中 B09/B10/C07**（标准 4. 区分度）
  - 判定：check_discrimination.py → 是/否
  - 证据：`verifier/discrimination-report.json`
- [R26] **S5–S8（安全假修复/盲导入/无备份回退/历史不持久化）：各自 FAIL 且命中 must_fail**（标准 4. 区分度）
  - 判定：check_discrimination.py → 是/否
  - 证据：`verifier/discrimination-report.json`
## 来源授权

- [R27] **LICENSE 为 MIT 且明确允许 AI 训练/评测/改写**（标准 5. 附来源与授权说明）
  - 判定：check_package 文本检查 → 是/否
  - 证据：`LICENSE`
- [R28] **SOURCES.md 声明原创 + 纯合成数据 + 无真实数据/凭证/PII**（标准 5. 来源授权）
  - 判定：check_package 文本检查 → 是/否
  - 证据：`SOURCES.md`
- [R29] **THIRD-PARTY.md 列明 electron/jsdom 版本与许可（不随包分发）**（标准 5. 来源授权）
  - 判定：check_package 检查 → 是/否
  - 证据：`THIRD-PARTY.md`
- [R30] **UNIQUENESS.md 说明选题去重与原创性**（标准 5. 来源授权）
  - 判定：check_package 检查 → 是/否
  - 证据：`UNIQUENESS.md`
- [R31] **fixtures 为合成样例（repairs-v1.sample.json / 两份 CSV）**（标准 5. 来源授权）
  - 判定：check_package 检查 → 是/否
  - 证据：`fixtures/`
- [R32] **MANIFEST.sha256 + package-report.json 自检：4/4 parts present + manifest ok**（标准 5. 来源授权）
  - 判定：tools/check_package.py --no-write → 是/否
  - 证据：`logs/check_package.log`

## 汇总

- 全部 32 项均为「是」→ 通过（对应 package-report.json 的 checks_passed == checks_total 且 manifest ok）。
