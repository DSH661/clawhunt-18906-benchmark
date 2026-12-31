# THIRD-PARTY.md — 第三方依赖清单

本包**不随包分发**任何第三方源码或二进制；运行时/判分期仅通过 `npm ci` 安装以下公开 npm 包（package-lock 锁定版本）。
Electron 二进制通过 `.npmrc` 指向 npmmirror 镜像（与官方逐字节同源同校验）。

| 包 | 版本 | 许可证 | 用途 | 是否随包分发 |
|---|---|---|---|---|
| electron | 31.7.7 | MIT | 真实桌面运行时（`npm start` / `npm run smoke`） | 否（npm ci 安装） |
| jsdom | 24.1.3 | MIT | 无头 DOM 环境（`tests/harness/boot.cjs` 与 `verifier/harness/lib.cjs`） | 否（npm ci 安装） |

jsdom 的传递依赖（均 MIT / ISC / BSD-2-Clause / Apache-2.0 等宽松许可）由 package-lock 固化，完整清单见
`task/initial/package-lock.json` 与 `verifier/package-lock.json`。

- 本包不含 GPL/AGPL 代码，不含任何需要署名之外的附加条款的素材。
- 运行期不联网（除 npm 安装阶段）；无外部服务、无 API key、无账号。
