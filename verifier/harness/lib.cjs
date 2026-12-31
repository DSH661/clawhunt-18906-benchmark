/* verifier/harness/lib.cjs — 独立判分器的无头启动库（不 import 被测源码；只通过契约/DOM/文件系统观察）。
 *
 * 判分器自建 Mock electron，require(<target>/package.json main)，执行 preload.js（若有），
 * 按 renderer/index.html 的 <script src> 顺序在 jsdom 中执行脚本（无 preload 时以 window.require 模拟 nodeIntegration）。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM, VirtualConsole } = require('jsdom');

function flush(ms = 15) { return new Promise((r) => setTimeout(r, ms)); }

function tmpDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'verify-18906-' + tag + '-')); }
function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
function readJsonSafe(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
function writeJson(p, obj) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj, null, 1)); }
function listFilesRecursive(dir, base) {
  const out = [];
  base = base || dir;
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (st.isDirectory()) out.push(...listFilesRecursive(full, base));
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

async function boot(target, options = {}) {
  const root = path.resolve(target);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const userDataDir = options.userDataDir || tmpDir('boot');
  fs.mkdirSync(userDataDir, { recursive: true });
  process.env.REPAIRS_DATA_DIR = userDataDir;
  const consoleErrors = [];
  const exposed = {};
  const handlers = new Map();
  const windowsCreated = [];

  const ipcMain = {
    handle(ch, fn) { handlers.set(ch, fn); },
    on() {},
    removeHandler(ch) { handlers.delete(ch); },
    removeAllListeners() { handlers.clear(); },
  };
  const ipcRenderer = {
    invoke(ch, payload) {
      const fn = handlers.get(ch);
      if (!fn) return Promise.reject(new Error("No handler registered for '" + ch + "'"));
      try { return Promise.resolve(fn({ sender: null, preventDefault() {} }, payload)); } catch (e) { return Promise.reject(e); }
    },
    on() {}, send() {}, removeAllListeners() {},
  };
  class BrowserWindow {
    constructor(opts) {
      this.opts = opts || {};
      this.webContents = { send() {}, on() {}, once() {}, openDevTools() {}, session: { setPermissionRequestHandler() {} } };
      windowsCreated.push(this);
    }
    loadFile() { return Promise.resolve(); }
    loadURL() { return Promise.resolve(); }
    on() {} once() {} show() {} isDestroyed() { return false; } close() {}
  }
  const electronStub = {
    app: {
      getPath(name) { return name === 'userData' ? userDataDir : path.join(userDataDir, String(name)); },
      whenReady() { return Promise.resolve(); },
      on() {}, once() {}, quit() {}, exit() {},
      getName() { return pkg.name || 'app'; }, getVersion() { return pkg.version || '0.0.0'; }, isPackaged: false,
    },
    BrowserWindow,
    Menu: { setApplicationMenu() {}, buildFromTemplate() { return {}; } },
    ipcMain, ipcRenderer,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 0 }) },
    shell: { openExternal() {} },
    contextBridge: { exposeInMainWorld(name, api) { exposed[name] = api; } },
  };

  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, isMain);
  };
  const rootPrefix = root + path.sep;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(rootPrefix) && !key.includes(path.sep + 'node_modules' + path.sep)) delete require.cache[key];
  }
  let mainError = null;
  try {
    require(path.join(root, pkg.main || 'main.js'));
  } catch (e) {
    mainError = e;
  } finally {
    Module._load = origLoad;
  }
  await flush(25);
  if (mainError) consoleErrors.push('main-error: ' + ((mainError && mainError.stack) || mainError));

  if (fs.existsSync(path.join(root, 'preload.js'))) {
    try {
      const preloadSrc = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
      const preloadRequire = (req) => {
        if (req === 'electron') return electronStub;
        if (req.startsWith('.')) {
          const abs = require.resolve(path.resolve(root, req));
          if (require.cache[abs]) delete require.cache[abs];
          return require(abs);
        }
        return require(req);
      };
      const fn = new Function('require', 'module', 'exports', '__dirname', '__filename', preloadSrc);
      const mod = { exports: {} };
      fn(preloadRequire, mod, mod.exports, root, path.join(root, 'preload.js'));
    } catch (e) {
      consoleErrors.push('preload-error: ' + ((e && e.stack) || e));
    }
  }

  const htmlPath = path.join(root, 'renderer', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => { consoleErrors.push('jsdomError: ' + ((e && e.message) || e)); });
  virtualConsole.on('error', (...args) => { consoleErrors.push('console.error: ' + args.map(String).join(' ')); });
  const dom = new JSDOM(html, {
    url: 'file:///' + htmlPath.replace(/\\/g, '/'),
    runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole,
  });
  const { window } = dom;
  window.addEventListener('error', (ev) => { consoleErrors.push('window.error: ' + ((ev && ev.message) || ev)); });
  if (exposed.repairs) window.repairs = exposed.repairs;

  const scriptSrcs = [];
  const scriptRe = /<script\s+[^>]*src="([^"]+)"/g;
  let m;
  while ((m = scriptRe.exec(html)) !== null) scriptSrcs.push(m[1]);

  if (!exposed.repairs) {
    window.require = function (req) {
      if (req.startsWith('.')) return require(path.resolve(root, 'renderer', req));
      return require(req);
    };
    window.process = process;
  }
  for (const src of scriptSrcs) {
    const p = path.join(root, 'renderer', src);
    try {
      if (!fs.existsSync(p)) { consoleErrors.push('renderer-missing: ' + src); continue; }
      window.eval(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      consoleErrors.push('renderer-error(' + src + '): ' + ((e && e.stack) || e));
    }
  }
  await flush(30);

  function normalize(r) { try { return JSON.parse(JSON.stringify(r)); } catch (e) { return r; } }
  function invoke(channel, payload) {
    const api = exposed.repairs || window.repairs;
    if (!api) return Promise.resolve({ ok: false, error: { code: 'NOT_IMPLEMENTED', message: 'window.repairs not ready' } });
    try {
      const r = api.invoke(channel, payload);
      if (r && typeof r.then === 'function') {
        return r.then(normalize).catch((e) => ({ ok: false, error: { code: 'INTERNAL', message: String((e && e.message) || e) } }));
      }
      return Promise.resolve(normalize(r));
    } catch (e) {
      return Promise.resolve({ ok: false, error: { code: 'INTERNAL', message: String((e && e.message) || e) } });
    }
  }

  async function close() { try { dom.window.close(); } catch (e) { /* ignore */ } }

  return {
    root, userDataDir, invoke, close, consoleErrors, windowsCreated,
    get handlerChannels() { return Array.from(handlers.keys()); },
    get document() { return window.document; },
    get window() { return window; },
    get exposed() { return exposed; },
    get mainError() { return mainError; },
  };
}

module.exports = { boot, flush, tmpDir, clone, readJsonSafe, writeJson, listFilesRecursive };
