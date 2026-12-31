/* main/ipc/register.js — 在主进程按统一契约注册全部通道 handler：
 * 先做 payload 校验（坏 payload → VALIDATION 信封），再分派到 domain 服务；
 * 未知异常一律收敛为 INTERNAL（不泄漏堆栈/路径）。
 */
'use strict';

const { ipcMain } = require('electron');
const contract = require('../../shared/ipc-contract');

function registerIpc(deps) {
  contract.ALL_CHANNELS.forEach(function (channel) {
    ipcMain.handle(channel, async function (_event, payload) {
      try {
        const p = payload === undefined || payload === null ? {} : payload;
        const invalid = contract.validate(channel, p);
        if (invalid) {
          return { ok: false, error: { code: contract.ERROR_CODES.VALIDATION, message: invalid } };
        }
        const data = await deps.services.dispatch(channel, p);
        return { ok: true, data: data };
      } catch (e) {
        const known = e && e.code && contract.ERROR_CODES[e.code];
        if (known) {
          return { ok: false, error: { code: e.code, message: String(e.message || e.code) } };
        }
        return { ok: false, error: { code: contract.ERROR_CODES.INTERNAL, message: 'internal error' } };
      }
    });
  });
}

module.exports = { registerIpc };
