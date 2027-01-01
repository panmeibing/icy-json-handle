#!/usr/bin/env node
// package.mjs — 生成可直接上传 Chrome Web Store 的 ZIP（零依赖，跨平台）。
// 用法：node scripts/package.mjs
// 输出：dist/icy-json-handle-<version>.zip
//
// 只打包运行时必需文件（白名单），自动排除 test / store / scripts / docs / .git / .idea / .workbuddy 等；
// 打包前校验 manifest 引用的全部资源都在包内，打包后回读 ZIP 校验每个条目的 CRC 与解压内容。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

// --firefox：生成 Firefox（addons.mozilla.org）版本。
// 与 Chrome 版共用全部源码，只替换 manifest 里平台相关的后台声明并补充 Gecko 元数据：
//   - background.scripts（Firefox MV3 使用事件页，不支持 service_worker）
//   - browser_specific_settings.gecko（扩展 ID、最低版本、数据收集声明）
const FIREFOX = process.argv.includes('--firefox');
const FIREFOX_GECKO = {
  id: 'icy-json-handle@panmeibing.github.io',
  strict_min_version: '140.0',
  data_collection_permissions: { required: ['none'] },
};

// 运行时必需、但未被 manifest 直接列举的文件（由 background / standalone 使用）
// 入口页逻辑在 src/entry.js，随 src/ 目录一并打入
const EXTRA_FILES = [
  'background.js',
  'standalone.html',
  'standalone.css',
  'web/web.css',   // 独立窗口与网页版共用的入口页响应式布局
];
const INCLUDE_DIRS = [
  { dir: 'content', exts: ['.js', '.css'] },
  { dir: 'src', exts: ['.js'] },
  { dir: 'icons', exts: ['.png'] },   // icon.svg 仅作矢量源，不进包
  // 多语言预留：_locales/<locale>/messages.json；目录当前可以不存在，存在时递归纳入
  { dir: '_locales', exts: ['.json'], match: /^messages\.json$/, recursive: true, optional: true },
];

const FORBIDDEN = [
  /(^|\/)test\//, /(^|\/)store\//, /(^|\/)scripts\//, /(^|\/)docs\//,
  /(^|\/)\.git\//, /(^|\/)\.idea\//, /(^|\/)\.workbuddy\//,
  /\.miora$/, /\.zip$/, /\.md$/, /\.svg$/, /(^|\/)package(-lock)?\.json$/,
];

function fail(msg) {
  console.error('✗ 打包失败：' + msg);
  process.exit(1);
}

function readManifestRefs(m) {
  const refs = new Set();
  if (m.background && m.background.service_worker) refs.add(m.background.service_worker);
  for (const p of (m.background && m.background.scripts) || []) refs.add(p);
  for (const p of Object.values(m.icons || {})) refs.add(p);
  if (m.action) {
    for (const p of Object.values(m.action.default_icon || {})) refs.add(p);
    if (m.action.default_popup) refs.add(m.action.default_popup);
  }
  for (const cs of m.content_scripts || []) {
    for (const p of cs.js || []) refs.add(p);
    for (const p of cs.css || []) refs.add(p);
  }
  for (const war of m.web_accessible_resources || []) {
    for (const p of war.resources || []) refs.add(p);
  }
  return refs;
}

// background.js 动态注入 / 独立窗口引用的运行期文件（在 JS 中出现即视为必需）
function readDynamicRefs() {
  const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  const refs = new Set();
  for (const p of ['src/i18n.js', 'src/core.js', 'src/worker.js', 'content/viewer.css', 'content/viewer.js']) {
    if (bg.includes(`'${p}'`)) refs.add(p);
  }
  if (bg.includes("getURL('standalone.html')")) refs.add('standalone.html');
  return refs;
}

function collectFiles(manifest) {
  const files = new Set();
  const add = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) fail('缺少文件：' + rel);
    files.add(rel);
  };

  add('manifest.json');
  for (const f of EXTRA_FILES) add(f);
  const walk = (absDir, relDir, cfg) => {
    for (const name of fs.readdirSync(absDir).sort()) {
      const abs = path.join(absDir, name);
      const rel = `${relDir}/${name}`;
      if (fs.statSync(abs).isDirectory()) {
        if (cfg.recursive) walk(abs, rel, cfg);
        continue;
      }
      if (cfg.exts.includes(path.extname(name)) && (!cfg.match || cfg.match.test(name))) add(rel);
    }
  };
  for (const dir of INCLUDE_DIRS) {
    const absDir = path.join(ROOT, dir.dir);
    if (!fs.existsSync(absDir)) {
      if (dir.optional) continue;
      fail('缺少目录：' + dir.dir);
    }
    walk(absDir, dir.dir, dir);
  }
  for (const rel of readManifestRefs(manifest)) add(rel);
  for (const rel of readDynamicRefs()) add(rel);

  for (const rel of files) {
    if (FORBIDDEN.some((re) => re.test(rel))) fail('包内出现禁止文件：' + rel);
  }
  // _locales 与 manifest.default_locale 必须成对出现且默认语言包存在
  const localeFiles = [...files].filter((rel) => rel.startsWith('_locales/'));
  if (localeFiles.length && !manifest.default_locale) {
    fail('包含 _locales 但 manifest.json 未声明 default_locale');
  }
  if (manifest.default_locale) {
    const defaultMsg = `_locales/${manifest.default_locale}/messages.json`;
    if (!files.has(defaultMsg)) fail('缺少默认语言包：' + defaultMsg);
  }
  return [...files].sort();
}

/* ---------------- 最小 ZIP 写入（deflate + CRC32） ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const year = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = data;
    const comp = zlib.deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const { time, date } = dosDateTime(now);
    const FLAGS = 0x0800; // UTF-8 文件名

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);      // local file header signature
    local.writeUInt16LE(20, 4);              // version needed
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(8, 8);               // method: deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);              // extra len
    chunks.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);         // central directory signature
    cd.writeUInt16LE(0x031e, 4);             // version made by (unix, 3.0)
    cd.writeUInt16LE(20, 6);                 // version needed
    cd.writeUInt16LE(FLAGS, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);                 // extra len
    cd.writeUInt16LE(0, 32);                 // comment len
    cd.writeUInt16LE(0, 34);                 // disk start
    cd.writeUInt16LE(0, 36);                 // internal attrs
    cd.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs
    cd.writeUInt32LE(offset, 42);            // local header offset
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, cdBuf, eocd]);
}

// 回读 ZIP（仅支持本脚本写出的 stored/deflate 无 zip64 格式），校验 CRC 与内容
function verifyZip(zipBuf, original) {
  let eocdPos = zipBuf.length - 22;
  while (eocdPos >= 0 && zipBuf.readUInt32LE(eocdPos) !== 0x06054b50) eocdPos--;
  if (eocdPos < 0) fail('ZIP 校验失败：找不到 EOCD');
  const count = zipBuf.readUInt16LE(eocdPos + 10);
  let pos = zipBuf.readUInt32LE(eocdPos + 16);
  if (count !== original.length) fail(`ZIP 条目数不符：${count} vs ${original.length}`);

  for (let i = 0; i < count; i++) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) fail('ZIP 校验失败：中央目录签名错误');
    const method = zipBuf.readUInt16LE(pos + 10);
    const crc = zipBuf.readUInt32LE(pos + 16);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const uncompSize = zipBuf.readUInt32LE(pos + 24);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localOff = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const lNameLen = zipBuf.readUInt16LE(localOff + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = zipBuf.slice(dataStart, dataStart + compSize);
    const raw = method === 0 ? comp : zlib.inflateRawSync(comp);
    if (raw.length !== uncompSize) fail(`ZIP 校验失败：${name} 大小不符`);
    if (crc32(raw) !== crc) fail(`ZIP 校验失败：${name} CRC 不符`);
    const expect = original.find((e) => e.name === name);
    if (!expect) fail(`ZIP 校验失败：出现意外条目 ${name}`);
    if (!raw.equals(expect.data)) fail(`ZIP 校验失败：${name} 内容不一致`);
  }
}

/* ---------------- 主流程 ---------------- */

const manifestPath = path.join(ROOT, 'manifest.json');
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
  fail('manifest.json 解析失败：' + e.message);
}
if (!manifest.version) fail('manifest.json 缺少 version');
if (manifest.version !== manifest.version.trim()) fail('manifest.version 含空白字符');

if (FIREFOX) {
  if (!manifest.background || !manifest.background.service_worker) {
    fail('Firefox 版本需要 manifest.json 中声明 background.service_worker 作为源配置');
  }
  // 事件页按顺序预加载依赖，background.js 通过 globalThis.__ICY_I18N__ / __ICY_CORE__ 读取
  manifest.background = { scripts: ['src/i18n.js', 'src/core.js', 'background.js'] };
  // Firefox 需要 webRequest 把顶层 JSON 响应的 Content-Type 改为纯文本，绕开内置 JSON 查看器
  manifest.permissions = Array.from(new Set([...(manifest.permissions || []), 'webRequest', 'webRequestBlocking']));
  manifest.browser_specific_settings = { gecko: FIREFOX_GECKO };
}
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const files = collectFiles(manifest);
const entries = files.map((rel) => ({
  name: rel,
  data: rel === 'manifest.json' ? manifestBytes : fs.readFileSync(path.join(ROOT, rel)),
}));
const zipBuf = buildZip(entries);
verifyZip(zipBuf, entries);

fs.mkdirSync(DIST, { recursive: true });
const outName = FIREFOX
  ? `icy-json-handle-${manifest.version}-firefox.zip`
  : `icy-json-handle-${manifest.version}.zip`;
const outPath = path.join(DIST, outName);
fs.writeFileSync(outPath, zipBuf);

// Firefox 版本同时输出解压目录，便于用 about:debugging 临时加载或 web-ext run
if (FIREFOX) {
  const outDir = path.join(DIST, 'firefox');
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const e of entries) {
    const dest = path.join(outDir, e.name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, e.data);
  }
}

const rawTotal = entries.reduce((n, e) => n + e.data.length, 0);
console.log(`✓ ${outName} 已生成`);
console.log(`  位置：${path.relative(ROOT, outPath).replace(/\\/g, '/')}`);
if (FIREFOX) console.log('  目录：dist/firefox（可直接在 Firefox about:debugging 临时加载）');
console.log(`  版本：${manifest.version}`);
console.log(`  大小：${(zipBuf.length / 1024).toFixed(1)} KB（原始 ${(rawTotal / 1024).toFixed(1)} KB，${entries.length} 个文件）`);
console.log('  文件清单：');
for (const e of entries) {
  console.log(`    ${e.name.padEnd(26)} ${(e.data.length / 1024).toFixed(1).padStart(7)} KB`);
}
console.log(`  校验：manifest 引用完整 · 无禁止文件 · ZIP 回读 CRC/内容一致${FIREFOX ? ' · Firefox 事件页后台与 Gecko 元数据已写入' : ''}`);
