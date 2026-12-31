#!/usr/bin/env node
// crx.mjs — 把 package.mjs 生成的 ZIP 打成 CRX3 安装包（零依赖，用于 360 等支持 CRX 的 Chromium 浏览器商店）。
// 用法：node scripts/crx.mjs [--zip path] [--key path] [--out path]
// 默认：zip = dist/icy-json-handle-<version>.zip
//       key = dist/icy-json-handle.pem（首次运行自动生成，请妥善备份；后续更新必须使用同一密钥，扩展 ID 才会保持不变）
//       out = dist/icy-json-handle-<version>.crx
//
// CRX3 结构： "Cr24" | uint32(3) | uint32(headerLen) | CrxFileHeader(protobuf) | zip
// 签名内容： "CRX3 SignedData\0" | uint32(signedHeaderLen) | SignedData | zip

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

function fail(msg) {
  console.error('✗ 生成 CRX 失败：' + msg);
  process.exit(1);
}

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return '';
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) fail('参数 --' + name + ' 缺少取值');
  return v;
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const version = manifest.version;
const zipPath = path.resolve(ROOT, arg('zip') || path.join('dist', `icy-json-handle-${version}.zip`));
const keyPath = path.resolve(ROOT, arg('key') || path.join('dist', 'icy-json-handle.pem'));
const outPath = path.resolve(ROOT, arg('out') || path.join('dist', `icy-json-handle-${version}.crx`));

if (!fs.existsSync(zipPath)) {
  fail(`找不到 ZIP：${zipPath}\n  请先运行 node scripts/package.mjs`);
}

/* ---------------- 签名密钥 ---------------- */
let privateKey;
let createdKey = false;
if (fs.existsSync(keyPath)) {
  privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
} else {
  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  fs.writeFileSync(keyPath, pair.privateKey, { mode: 0o600 });
  privateKey = crypto.createPrivateKey(pair.privateKey);
  createdKey = true;
}
const publicDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });

/* ---------------- protobuf 编码 ---------------- */
function varint(n) {
  const out = [];
  while (n > 127) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
}
function field(tag, buf) {
  return Buffer.concat([varint(tag), varint(buf.length), buf]);
}

const crxId = crypto.createHash('sha256').update(publicDer).digest().subarray(0, 16);
// 与 Chrome 官方打包一致：crx_version 省略（protobuf 默认值即 3），只写 16 字节 crx_id
const signedHeaderData = field((1 << 3) | 2, crxId);

const zipBytes = fs.readFileSync(zipPath);
const signedPayload = Buffer.concat([
  Buffer.from('CRX3 SignedData\0', 'ascii'),
  (() => { const b = Buffer.alloc(4); b.writeUInt32LE(signedHeaderData.length, 0); return b; })(),
  signedHeaderData,
  zipBytes,
]);
const signature = crypto.sign('sha256', signedPayload, privateKey);

const proofMsg = Buffer.concat([
  field((1 << 3) | 2, publicDer),   // AsymmetricKeyProof.public_key
  field((2 << 3) | 2, signature),   // AsymmetricKeyProof.signature
]);
const header = Buffer.concat([
  field((2 << 3) | 2, proofMsg),            // CrxFileHeader.sha256_with_rsa
  field((10000 << 3) | 2, signedHeaderData), // CrxFileHeader.signed_header_data
]);
const prefix = Buffer.alloc(12);
prefix.write('Cr24', 0, 'ascii');
prefix.writeUInt32LE(3, 4);
prefix.writeUInt32LE(header.length, 8);

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, Buffer.concat([prefix, header, zipBytes]));

/* ---------------- 回读校验 ---------------- */
function readVarint(buf, pos) {
  let n = 0, mul = 1;
  for (;;) {
    const b = buf[pos.i++];
    if (b == null) throw new Error('varint 越界');
    n += (b & 0x7f) * mul;
    if (!(b & 0x80)) return n;
    mul *= 128;
  }
}
function readFields(buf) {
  const pos = { i: 0 };
  const out = [];
  while (pos.i < buf.length) {
    const tag = readVarint(buf, pos);
    const fieldNum = Math.floor(tag / 8);
    const wire = tag & 7;
    if (wire === 0) { // varint（如 SignedData.crx_version）
      const v = readVarint(buf, pos);
      out.push({ fieldNum, wire, val: Buffer.from(varint(v)) });
      continue;
    }
    if (wire !== 2) throw new Error('不支持的 wire type ' + wire);
    const len = readVarint(buf, pos);
    const val = buf.subarray(pos.i, pos.i + len);
    pos.i += len;
    out.push({ fieldNum, wire, val });
  }
  return out;
}
const crx = fs.readFileSync(outPath);
if (crx.subarray(0, 4).toString('ascii') !== 'Cr24' || crx.readUInt32LE(4) !== 3) fail('回读校验失败：文件头不正确');
const hLen = crx.readUInt32LE(8);
const headerFields = readFields(crx.subarray(12, 12 + hLen));
const rsa = headerFields.find((f) => f.fieldNum === 2);
const sh = headerFields.find((f) => f.fieldNum === 10000);
if (!rsa || !sh) fail('回读校验失败：header 缺少签名字段');
const proof = readFields(rsa.val);
const pub = proof.find((f) => f.fieldNum === 1).val;
const sig = proof.find((f) => f.fieldNum === 2).val;
const payload = Buffer.concat([
  Buffer.from('CRX3 SignedData\0', 'ascii'),
  (() => { const b = Buffer.alloc(4); b.writeUInt32LE(sh.val.length, 0); return b; })(),
  sh.val,
  crx.subarray(12 + hLen),
]);
const keyObj = crypto.createPublicKey({ key: pub, format: 'der', type: 'spki' });
if (!crypto.verify('sha256', payload, keyObj, sig)) fail('回读校验失败：签名不匹配');
const headerSignedData = readFields(sh.val);
const gotCrxId = headerSignedData.find((f) => f.fieldNum === 1).val;
const expectCrxId = crypto.createHash('sha256').update(pub).digest().subarray(0, 16);
if (!gotCrxId.equals(expectCrxId)) fail('回读校验失败：crx_id 不匹配');

const letters = 'abcdefghijklmnop';
const extId = [...gotCrxId].map((b) => letters[b >> 4] + letters[b & 0xf]).join('');
const kb = (n) => (n / 1024).toFixed(1) + ' KB';

console.log('✓ CRX3 已生成并通过签名回读校验');
console.log('  位置：' + path.relative(ROOT, outPath).replace(/\\/g, '/'));
console.log(`  大小：${kb(crx.length)}（ZIP ${kb(zipBytes.length)}，header ${header.length} B）`);
console.log('  扩展 ID：' + extId + '（由公钥决定，后续版本保持不变）');
if (createdKey) {
  console.log('  ⚠ 已新建签名密钥：' + path.relative(ROOT, keyPath).replace(/\\/g, '/'));
  console.log('    请立即备份该 .pem 文件（不要提交到 Git）——以后更新 360 商店时必须用同一密钥，否则会被视为新扩展。');
} else {
  console.log('  签名密钥：' + path.relative(ROOT, keyPath).replace(/\\/g, '/'));
}
