#!/usr/bin/env node
// build-web.mjs — 生成可直接部署到 Nginx 等静态服务器的网页版目录（零依赖，跨平台）。
// 用法：node scripts/build-web.mjs
// 输出：dist/web/（index.html + web.css + 复用扩展的 entry / viewer / core / worker / 样式与图标）
//
// 网页版不复制一套查看器代码：直接复用 content/viewer.js、content/viewer.css、src/core.js、
// src/worker.js、src/entry.js 与 standalone.css；网页专用外壳只有 web/index.html 与 web/web.css。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist', 'web');

// [源文件, 产物相对路径, 是否把 ../ 改写为 ./]
const FILES = [
  ['web/index.html', 'index.html', true],
  ['web/web.css', 'web.css', false],
  ['standalone.css', 'standalone.css', false],
  ['content/viewer.css', 'content/viewer.css', false],
  ['content/viewer.js', 'content/viewer.js', false],
  ['src/i18n.js', 'src/i18n.js', false],
  ['src/core.js', 'src/core.js', false],
  ['src/worker.js', 'src/worker.js', false],
  ['src/entry.js', 'src/entry.js', false],
  ['icons/icon16.png', 'icons/icon16.png', false],
  ['icons/icon32.png', 'icons/icon32.png', false],
  ['icons/icon48.png', 'icons/icon48.png', false],
  ['icons/icon128.png', 'icons/icon128.png', false],
];

function fail(msg) {
  console.error('✗ 网页版构建失败：' + msg);
  process.exit(1);
}

// 安全清理旧产物：只允许删除 dist/web
{
  const rel = path.relative(path.join(ROOT, 'dist'), OUT);
  if (rel !== 'web' || rel.startsWith('..') || path.isAbsolute(rel)) fail('输出目录异常：' + OUT);
  if (fs.existsSync(OUT)) fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
}

let total = 0;
for (const [from, to, rewrite] of FILES) {
  const srcAbs = path.join(ROOT, from);
  if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) fail('缺少源文件：' + from);
  let data = fs.readFileSync(srcAbs);
  if (rewrite) {
    const html = data.toString('utf8');
    const built = html.replace(/\b(src|href)="\.\.\//g, '$1="./');
    if (built.includes('../')) fail('产物 HTML 仍包含 ../ 引用：' + to);
    data = Buffer.from(built, 'utf8');
  }
  const dstAbs = path.join(OUT, to);
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
  fs.writeFileSync(dstAbs, data);
  total += data.length;
}

// 校验产物：入口页引用的本地资源全部存在，且运行期不依赖扩展 API
const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
for (const ref of refs) {
  if (/^(?:https?:|data:|#|\/\/)/.test(ref)) continue;
  const clean = ref.split(/[?#]/)[0];
  if (!fs.existsSync(path.join(OUT, clean))) fail('index.html 引用了不存在的资源：' + ref);
}
for (const need of ['index.html', 'web.css', 'standalone.css', 'content/viewer.css', 'content/viewer.js', 'src/i18n.js', 'src/core.js', 'src/worker.js', 'src/entry.js', 'icons/icon48.png']) {
  if (!fs.existsSync(path.join(OUT, need))) fail('缺少产物文件：' + need);
}
if (/\bchrome\./.test(fs.readFileSync(path.join(OUT, 'src/entry.js'), 'utf8'))) {
  fail('入口脚本 src/entry.js 不应依赖 chrome.* API');
}

const count = FILES.length;
console.log(`✓ 网页版已生成：dist/web（${count} 个文件，${(total / 1024).toFixed(1)} KB）`);
console.log('  上传 dist/web/ 下全部内容到 Nginx 站点目录即可（保持 content/、src/、icons/ 的相对结构）。');
console.log('  本地预览：python -m http.server 8080 --directory dist/web');
