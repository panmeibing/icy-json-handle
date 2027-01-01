// worker.js — Worker 入口。核心逻辑在 core.js（同目录，需先于本文件执行）：
// 由独立窗口 / 网页版直接同源加载，或由扩展源隐藏 iframe（content/worker-host.html）加载，
// 在文件开头通过 importScripts('core.js') 引入核心。
'use strict';

if (typeof __ICY_I18N__ === 'undefined' && typeof importScripts === 'function') {
  importScripts('i18n.js');
}
if (typeof __ICY_CORE__ === 'undefined' && typeof importScripts === 'function') {
  importScripts('core.js');
}

const I18N = self.__ICY_I18N__;
const tr = (key, vars) => (I18N ? I18N.t(key, vars) : key);
const C = self.__ICY_CORE__;
let parsedValue = null;
let lineRefs = null;   // 行号 → 节点引用（flatten 时顺带记录，取值 O(1)，不必每次遍历整棵树）
let hasValue = false;
// 当前行模型（供 Worker 内搜索使用；与回传主线程的模型同源）
let modelKeys = null, modelPreviews = null, modelKinds = null;
let searchGen = 0;     // 搜索代次：新搜索 / 文档变更时递增，用于中止仍在分块扫描的旧搜索
const SEARCH_CHUNK = 50000;

// 把值压平为行模型并回传主线程（refs 留在 Worker 内，不能随消息克隆出去）
function buildModel(value, parseMs) {
  const t1 = performance.now();
  const m = C.flatten(value);
  const flattenMs = performance.now() - t1;
  lineRefs = m.refs;
  modelKeys = m.keys;
  modelPreviews = m.previews;
  modelKinds = m.kinds;
  searchGen++;   // 文档已变：中止可能仍在分块扫描的旧搜索

  const kinds = Uint8Array.from(m.kinds);
  const indents = Int32Array.from(m.indents);
  const close = Int32Array.from(m.close);
  const parent = Int32Array.from(m.parent);
  const counts = Int32Array.from(m.counts);

  return {
    total: m.total,
    depth: m.depth,
    parseMs,
    flattenMs,
    keys: m.keys,     // 普通数组（可 null），结构化克隆
    previews: m.previews,
    kinds, indents, close, parent, counts, // typed arrays，零拷贝转移
    _buffers: [kinds.buffer, indents.buffer, close.buffer, parent.buffer, counts.buffer],
  };
}

self.onmessage = (e) => {
  const d = e.data || {};
  // 主线程随请求传入界面语言，保证错误信息与页面一致
  if (d.locale && I18N) I18N.setLocale(d.locale);

  if (d.type === 'parse') {
    const t0 = performance.now();
    let value;
    let loose = false;
    try {
      // 先走原生 JSON.parse（标准 JSON 快路径）；失败时才尝试宽松解析（Python 对象等）
      const parsed = C.parseJsonAny(d.text);
      value = parsed.value;
      loose = parsed.loose;
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
      return;
    }
    const parseMs = performance.now() - t0;

    parsedValue = value;
    hasValue = true;

    const model = buildModel(value, parseMs);
    model.loose = loose;
    const buffers = model._buffers;
    delete model._buffers;
    model.type = 'parsed';
    self.postMessage(model, buffers);
    return;
  }

  if (d.type === 'subtree') {
    let text = null;
    if (hasValue && lineRefs && d.line >= 0 && d.line < lineRefs.length) {
      try { text = C.stringifyNode(lineRefs[d.line]); } catch (e) { text = null; }
    }
    self.postMessage({ type: 'subtree-result', id: d.id, text });
    return;
  }

  // 文本工具：格式化 / 压缩用已解析的值；Unicode转中文 / 去转义直接处理原文
  // （原文由主线程随请求传入，Worker 不长期保留，避免大文档多占一份内存）
  if (d.type === 'transform') {
    try {
      const t0 = performance.now();
      let text;
      if (d.op === 'format' || d.op === 'compact') {
        if (!hasValue) {
          throw new Error(tr(d.op === 'format' ? 'tool.cantFormat' : 'tool.cantCompact'));
        }
        text = C.transformValue(parsedValue, d.op);
      } else {
        text = C.transformRawText(d.text == null ? '' : d.text, d.op);
      }
      self.postMessage({
        type: 'transform-result', id: d.id, ok: true, text,
        ms: performance.now() - t0,
      });
    } catch (err) {
      self.postMessage({
        type: 'transform-result', id: d.id, ok: false,
        message: String((err && err.message) || err),
      });
    }
    return;
  }

  // 入口页文本工具：对尚未解析的原文直接做格式化 / 压缩 / 去转义 / Unicode转中文。
  // 大段文本在这里（Worker 内）解析与转换，避免阻塞入口页界面；只回传结果文本。
  if (d.type === 'transform-text') {
    try {
      const t0 = performance.now();
      const src = d.text == null ? '' : String(d.text);
      let text;
      let loose = false;
      if (d.op === 'format' || d.op === 'compact') {
        let parsed;
        try {
          parsed = C.parseJsonAny(src);
        } catch (err) {
          throw new Error(tr('core.jsonFormatError', { msg: String((err && err.message) || err) }));
        }
        loose = parsed.loose;
        text = C.transformValue(parsed.value, d.op);
      } else {
        text = C.transformRawText(src, d.op);
      }
      self.postMessage({
        type: 'transform-text-result', id: d.id, ok: true, text, loose,
        ms: performance.now() - t0,
      });
    } catch (err) {
      self.postMessage({
        type: 'transform-text-result', id: d.id, ok: false,
        message: String((err && err.message) || err),
      });
    }
    return;
  }

  // 搜索：在 Worker 内扫描行模型，避免主线程对百万行文档做全量扫描时卡顿。
  // 大文档分块扫描，块间通过 setTimeout 让出事件循环：期间若收到新搜索或文档变更，
  // searchGen 递增，旧扫描立即放弃且不再回传结果。
  if (d.type === 'search') {
    const id = d.id;
    const gen = ++searchGen;
    const ql = String(d.q == null ? '' : d.q).toLowerCase();
    const keys = modelKeys, previews = modelPreviews, kinds = modelKinds;
    const total = kinds ? kinds.length : 0;
    const out = [];
    if (!total || !ql) {
      const empty = new Int32Array(0);
      self.postMessage({ type: 'search-result', id, q: d.q, matches: empty }, [empty.buffer]);
      return;
    }
    let i = 0;
    const step = () => {
      if (gen !== searchGen) return;
      const end = Math.min(total, i + SEARCH_CHUNK);
      C.searchLines(keys, previews, kinds, ql, i, end, out);
      i = end;
      if (i < total) { setTimeout(step, 0); return; }
      const matches = Int32Array.from(out);
      self.postMessage({ type: 'search-result', id, q: d.q, matches }, [matches.buffer]);
    };
    step();
    return;
  }

  // 取消当前搜索（例如清空搜索框时，无需等旧扫描跑完）
  if (d.type === 'search-cancel') {
    searchGen++;
    return;
  }

  // 面板"修改"：把第 line 行节点替换为编辑后的 JSON 文本，重新压平并回传新模型。
  // 同时回传最新格式化全文：主线程同步更新 rawText 缓存，之后即使 Worker 崩溃降级
  // （改用后台或主线程通道重新解析），也不会拿到修改前的旧原文。
  if (d.type === 'replace') {
    if (!hasValue) {
      self.postMessage({ type: 'replace-result', id: d.id, ok: false, message: tr('worker.notParsed') });
      return;
    }
    try {
      const newValue = C.parseEditedText(d.text);
      parsedValue = C.replaceAt(parsedValue, d.line, newValue);
      const model = buildModel(parsedValue, 0);
      const buffers = model._buffers;
      delete model._buffers;
      let text = null;
      try { text = C.transformValue(parsedValue, 'format'); } catch (e) { text = null; }
      self.postMessage({ type: 'replace-result', id: d.id, ok: true, model, text }, buffers);
    } catch (err) {
      self.postMessage({
        type: 'replace-result', id: d.id, ok: false,
        message: String((err && err.message) || err),
      });
    }
  }
};
