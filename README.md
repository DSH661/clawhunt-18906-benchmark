# ClawHunt #09893 — 物业报修与巡检台 · Electron 桌面端 · 重构迁移（困难）

一道完整的「Electron 桌面端 · 重构迁移」基准题包（一单一件）：任务说明、初始 workspace、参考解、独立 verifier、
判别变体、日志与来源授权齐全，全部原创 + 纯合成数据，MIT（明确允许 AI 训练 / 评测 / 改写）。

## 目录结构

```
task/                     题目：TASK.md（三轮评审反馈 + 非目标 + 验收 + 规则）、docs/{baseline,repro}.md
task/initial/             遗留 Electron 31 应用「物业报修与巡检台」：单文件 main.js（nodeIntegration:true）,
                          renderer/store.js 直接 fs 读写 repairs-v1.json；24 项既有行为测试（冻结）
solution/reference/       参考解（迁移后）：shared/ipc-contract.js、preload.js、main/{ipc,domain,store}、
                          renderer 单向数据流四件套（store/views/render/app）
solution/reference-solution.patch   13 个文件的 git patch（在 initial 干净副本上 git apply 后与 reference 逐字节一致）
solution/DESIGN.md        设计说明（契约 / 分片存储 / 迁移链 / 撤销重做 / 审计 / verifier 设计）
solution/BENCHMARKS.md    实测数字（全部来自 logs/ 与 verifier/*.json）
verifier/                 独立判分器（64 项）+ 9 个判别变体（ALT + S1–S8）+ goldens + 报告
tools/                    check_package.py（4 部分自检 + manifest 校验）、make_manifest.py
fixtures/                 repairs-v1.sample.json（v1 遗留数据样例）、import-residents.csv、import-tickets.csv
logs/                     全部原始输出（pytest/首次测试、smoke、verifier、discrimination、clean-repro、check_package）
rubric.md / rubric.json   5 条验收标准的逐项是/否判定表（含方法 + 证据）
LICENSE                    MIT + 中英文 AI 训练 / 评测 / 改写授权声明
SOURCES.md / THIRD-PARTY.md / UNIQUENESS.md   来源、第三方依赖、去重说明
MANIFEST.sha256 / package-report.json          文件清单（sha256）与自检报告
```

## 快速验证（在题包根目录）

```bash
cd task/initial && npm ci && npm test && npm run smoke && cd ../..
cd solution/reference && npm ci && npm test && npm run smoke && cd ../..
cd verifier && npm ci && cd ..
python verifier/run_verifier.py --target solution/reference --out verifier/report.json   # 64/64 PASS
python verifier/run_verifier.py --target task/initial --out verifier/initial-report.json  # 33/64 FAIL
python verifier/check_discrimination.py        # ALT 64/64 PASS；S1–S8 全 FAIL → ALL OK
python tools/check_package.py --no-write       # 4/4 parts present + manifest: ok
```

> Node 22（实测 v22.23.2）+ Electron 31.7.7 + jsdom 24.1.3；无 Docker / 数据库 / 账号依赖。
> 细节见 `task/docs/repro.md`。
