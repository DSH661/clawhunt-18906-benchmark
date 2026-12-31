# repro.md — 复现步骤（原生环境，无 Docker 依赖）

环境：Windows 11（或 Linux/macOS 同构）；**Node 22**（实测 v22.23.2）+ npm 12.0.2；
devDependencies：`electron@31.7.7` + `jsdom@24.1.3`（package-lock 固定；`.npmrc` 配 npmmirror 的 electron 镜像）。
本包**不依赖 Docker、数据库、账号或网络服务**（`npm ci` 除外）。

## 1. 安装与基线

```bash
cd task/initial
npm ci                 # 安装 electron 31.7.7 + jsdom 24.1.3
npm test               # 24 pass / 0 fail（既有行为 L01–L24）
npm run smoke          # 真实 Electron 启动冒烟：exit=0、PNG、consoleErrors=0
```

## 2. 参考解（reference）

```bash
cd solution/reference
npm ci
npm test               # 24 pass / 0 fail
npm run smoke          # exit=0、consoleErrors=0
```

把 reference 的改动还原成补丁 / 应用补丁（在 initial 的干净副本上）：

```bash
git -c core.autocrlf=false apply --check solution/reference-solution.patch   # 在 initial 干净副本根目录
git -c core.autocrlf=false apply solution/reference-solution.patch
# 应用后与 solution/reference 逐字节一致（排除 node_modules/）
```

## 3. 独立判分器（在题包根目录）

```bash
# 依赖：python 3.12 + node 22；verifier/ 自带 package.json（jsdom），先 npm ci
cd verifier && npm ci && cd ..

python verifier/run_verifier.py --target solution/reference --out verifier/report.json   # 期望 64/64 PASS
python verifier/run_verifier.py --target task/initial       --out verifier/initial-report.json  # 期望 33/64 FAIL
python verifier/check_discrimination.py   # ALT 64/64 PASS；S1–S8 全 FAIL 且命中 must_fail → ALL OK
python tools/check_package.py --no-write  # 4/4 parts present + manifest: ok
```

## 4. 手工验一下关键行为（可选）

```bash
cd solution/reference
node -e "
const {boot} = require('./tests/harness/boot.cjs');
(async () => {
  const app = await boot({});
  console.log(await app.invoke('storage:info', {}));
  await app.invoke('buildings:create', {name:'1 号楼', address:'x', floors:6});
  await app.invoke('residents:create', {name:'张三', phone:'138', buildingId:'BLD-0001', unit:'1-101'});
  await app.invoke('tickets:create', {residentId:'RES-0001', category:'plumbing', title:'厨房漏水'});
  console.log(await app.invoke('history:status', {}));
  console.log(await app.invoke('history:undo', {}));
  console.log((await app.invoke('tickets:list', {})).data.total); // 0
  await app.close();
})();
"
```

## 5. 说明

- 本机无 Docker / make：本包不含 Dockerfile（无数据库/服务依赖，原生 Node 22 即全部运行环境）。
- 所有日志（`logs/`）与报告（`verifier/*.json`）均来自上述命令的真实原始输出；
  `logs/clean-repro.log` 记录「全新拷贝 → npm ci → npm test ×2 → verifier 64/64 → check_package 4/4 + manifest ok」。
