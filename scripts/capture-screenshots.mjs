#!/usr/bin/env node
// capture-screenshots.mjs — 用无头 Chrome 重新生成商店素材（Chrome Web Store / Microsoft Edge 应用商店）。
// 用法：node scripts/capture-screenshots.mjs
// 产出：
//   store/screenshots/01-tree-panel.png ... 05-large-json.png   （1280×800）
//   store/promo/small-440x280.png                                （440×280）
//   store/promo/large-1400x560.png                               （1400×560，Edge 应用商店）
//   store/icon-store-128.png                                     （128×128 满底不透明）
//
// 说明：截图里运行的是扩展真实代码（viewer.css / core.js / viewer.js / worker.js），
// 仅通过本地静态服务模拟独立窗口的 chrome-extension:// 环境。
// 需要本机已安装 Chrome 或 Edge；也可用环境变量 CHROME_PATH 指定浏览器可执行文件。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 静态服务器 ---------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      } catch (e) {
        res.writeHead(400); res.end('bad request'); return;
      }
      if (pathname === '/') pathname = '/scripts/screenshot-harness.html';
      const abs = path.resolve(ROOT, '.' + pathname);
      if (!abs.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
      fs.readFile(abs, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/* ---------------- 查找浏览器 ---------------- */

function findBrowser() {
  const env = process.env.CHROME_PATH;
  const candidates = [
    env,
    ...(process.platform === 'win32' ? [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe') : '',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    ] : process.platform === 'darwin' ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ] : [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    ]),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('找不到 Chrome / Edge；请设置环境变量 CHROME_PATH 后重试');
}

/* ---------------- 启动 Chrome + CDP ---------------- */

async function launchBrowser() {
  const exe = findBrowser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'icy-shots-'));
  const child = spawn(exe, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--force-device-scale-factor=1',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  const portFile = path.join(profile, 'DevToolsActivePort');
  let port = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const txt = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      port = parseInt(txt[0], 10);
      if (port > 0) break;
    } catch (e) { /* 等待写入 */ }
    await sleep(120);
  }
  if (!port) throw new Error('Chrome 远程调试端口未就绪');

  let list = [];
  const t1 = Date.now();
  while (Date.now() - t1 < 15000) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      list = await resp.json();
      if (list.some((t) => t.type === 'page')) break;
    } catch (e) { /* 等待服务 */ }
    await sleep(150);
  }
  let page = list.find((t) => t.type === 'page');
  if (!page) {
    const resp = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    page = await resp.json();
  }
  if (!page || !page.webSocketDebuggerUrl) throw new Error('找不到可调试的页面 target');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
  });

  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else resolve(msg.result);
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');

  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面脚本异常: ' + ((d.exception && d.exception.description) || d.text || 'unknown'));
    }
    return r.result ? r.result.value : undefined;
  }

  async function settleReady(expectedUrlPart, timeout = 45000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      let state;
      try {
        state = await evaluate(`JSON.stringify({
          href: location.href,
          ready: document.documentElement ? document.documentElement.dataset.sceneReady === '1' : false,
          err: document.documentElement ? (document.documentElement.dataset.sceneError || '') : '',
          state: document.readyState
        })`);
      } catch (e) { state = '{}'; }
      let s;
      try { s = JSON.parse(state); } catch (e) { s = {}; }
      if (s.err) throw new Error('场景执行失败: ' + s.err);
      if (s.ready && (!expectedUrlPart || String(s.href).includes(expectedUrlPart))) return;
      await sleep(120);
    }
    throw new Error(`等待场景超时（${expectedUrlPart || ''}）`);
  }

  async function setViewport(width, height) {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false,
    });
  }

  async function navigate(url) {
    await send('Page.navigate', { url });
  }

  async function screenshot() {
    await sleep(200);
    const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    return Buffer.from(r.data, 'base64');
  }

  async function close() {
    try { await send('Browser.close'); } catch (e) { /* 忽略 */ }
    try { ws.close(); } catch (e) { /* 忽略 */ }
    await sleep(300);
    if (!child.killed) { try { child.kill(); } catch (e) { /* 忽略 */ } }
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch (e) { /* 清理失败不阻断 */ }
  }

  return { send, evaluate, settleReady, setViewport, navigate, screenshot, close, port };
}

/* ---------------- PNG 校验 ---------------- */

function pngSize(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25] };
}

function savePng(absPath, buf, expectW, expectH) {
  const info = pngSize(buf);
  if (!info) throw new Error('生成的不是合法 PNG: ' + absPath);
  if (info.width !== expectW || info.height !== expectH) {
    throw new Error(`尺寸不符: ${absPath} -> ${info.width}x${info.height}，期望 ${expectW}x${expectH}`);
  }
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, buf);
  console.log(`  ✓ ${path.relative(ROOT, absPath).replace(/\\/g, '/')}  ${info.width}x${info.height}  ${(buf.length / 1024).toFixed(1)} KB`);
  return info;
}

/* ---------------- 主流程 ---------------- */

const { server, port } = await startServer();
const base = `http://127.0.0.1:${port}`;
let browser;
try {
  console.log('启动无头浏览器…');
  browser = await launchBrowser();
  const { evaluate, settleReady, setViewport, navigate, screenshot } = browser;

  console.log('生成商店截图（1280×800）…');
  const shots = [
    { file: 'store/screenshots/01-tree-panel.png', scene: 'tree' },
    { file: 'store/screenshots/02-search.png', scene: 'search' },
    { file: 'store/screenshots/03-collapse-style.png', scene: 'collapse' },
    { file: 'store/screenshots/05-large-json.png', scene: 'large' },
  ];
  for (const s of shots) {
    await setViewport(1280, 800);
    await navigate(`${base}/scripts/screenshot-harness.html?scene=${s.scene}`);
    await settleReady('screenshot-harness.html');
    const png = await screenshot();
    savePng(path.join(ROOT, s.file), png, 1280, 800);
  }

  // 04：独立窗口入口页（真实 standalone.html，填入示例文本与 URL）
  {
    await setViewport(1280, 800);
    await navigate(`${base}/standalone.html`);
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const ok = await evaluate(`!!document.getElementById('sa-input') && document.readyState === 'complete'`);
      if (ok) break;
      await sleep(100);
    }
    const snippet = JSON.stringify(
      '{\n' +
      '  "project": "Icy JSON Handle",\n' +
      '  "headline": "百万行 JSON，也能丝滑查看",\n' +
      '  "features": ["虚拟滚动", "Worker 解析", "独立窗口对比"],\n' +
      '  "version": "1.2.0"\n' +
      '}'
    );
    await evaluate(`(() => {
      const input = document.getElementById('sa-input');
      input.value = ${snippet};
      document.getElementById('sa-url').value = 'https://httpbin.org/json';
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      document.documentElement.dataset.sceneReady = '1';
      return true;
    })()`);
    await settleReady('standalone.html');
    const png = await screenshot();
    savePng(path.join(ROOT, 'store/screenshots/04-standalone-entry.png'), png, 1280, 800);
  }

  // 小宣传图 440×280
  console.log('生成小宣传图（440×280）…');
  {
    await setViewport(440, 280);
    await navigate(`${base}/scripts/promo.html`);
    await settleReady('promo.html');
    const png = await screenshot();
    savePng(path.join(ROOT, 'store/promo/small-440x280.png'), png, 440, 280);
  }

  // 大宣传图 1400×560（Microsoft Edge 应用商店）
  console.log('生成大宣传图（1400×560）…');
  {
    await setViewport(1400, 560);
    await navigate(`${base}/scripts/promo-large.html`);
    await settleReady('promo-large.html');
    const png = await screenshot();
    savePng(path.join(ROOT, 'store/promo/large-1400x560.png'), png, 1400, 560);
  }

  // 商店图标 128×128（满底不透明）
  console.log('生成商店图标（128×128）…');
  {
    const svg = fs.readFileSync(path.join(ROOT, 'icons/icon.svg'), 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/rx="30"/, 'rx="0"');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:128px;height:128px;overflow:hidden;background:#577cff}</style></head><body>${svg}<script>document.fonts.ready.then(() => { document.documentElement.dataset.sceneReady = '1'; });</script></body></html>`;
    await setViewport(128, 128);
    await navigate('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      const ok = await evaluate(`document.documentElement.dataset.sceneReady === '1'`).catch(() => false);
      if (ok) break;
      await sleep(80);
    }
    const png = await screenshot();
    savePng(path.join(ROOT, 'store/icon-store-128.png'), png, 128, 128);
  }

  console.log('完成：所有商店素材已生成。');
} catch (e) {
  console.error('✗ 生成失败：' + ((e && e.message) || e));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  server.close();
}
