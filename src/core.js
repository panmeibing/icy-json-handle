// src/core.js — 解析核心，与运行环境无关：
//   1. 作为 content script 注入主线程（viewer.js 的兜底解析路径）
//   2. 在 Worker 中使用（worker.js 拼接加载 / importScripts）
//   3. 在 background service worker 中使用（importScripts）
// 暴露：__ICY_CORE__ = { flatten, stringifyNode, parseEditedText, replaceAt, ... }
(function (global) {
  'use strict';

  // 多语言：由 src/i18n.js 提供 __ICY_I18N__；未加载时退回 key 本身（便于独立单测 core）
  const I18N = global.__ICY_I18N__ || null;
  const tr = (key, vars) => (I18N ? I18N.t(key, vars) : key);

  const K_KV = 0;        // "key": value 原始值行
  const K_OPEN_OBJ = 1;  // 对象开始 {
  const K_OPEN_ARR = 2;  // 数组开始 [
  const K_CLOSE = 3;     // } 或 ]（单独一行）
  const K_EMPTY = 4;     // 空对象/空数组，单行显示 {} 或 []

  // 单个节点值在面板中展示 / 复制的上限（超出则截断，避免巨大文本卡死 UI）
  const MAX_VALUE_CHARS = 2 * 1024 * 1024;
  function truncateSuffix() { return tr('core.truncatedSuffix'); }

  // 入口页与查看器共用的大文本 / 文本工具阈值（单一来源，避免两处硬编码漂移）
  const LIMITS = {
    // 入口页：超过 256 KB 的粘贴 / 拖入文本完整存内存，输入框只读预览前 64 KB
    // （实测 <textarea> 写入 + 排版：64KB 约 6~22ms；256KB 达 16~103ms）
    LARGE_TEXT_CHARS: 256 * 1024,
    PREVIEW_LIMIT: 64 * 1024,
    // 文本工具：Worker/后台通道最多处理 5 MB 原文（按 UTF-8 字节数）；主线程兜底收紧到 1 MB；
    // 入口页 256 KB 以内同步转换（解析 + 序列化仅几毫秒），不额外付 Worker 启动开销
    TX_MAX_BYTES: 5 * 1024 * 1024,
    TX_MAIN_MAX_BYTES: 1 * 1024 * 1024,
    TX_SYNC_MAX_BYTES: 256 * 1024,
    // 查看器：文本工具结果弹层只预览前 64 KB；面板值文本框只直接展示前 64 KB
    // （实测把 2 MB 文本塞进 <textarea> 排版要 ~1 秒，点击根节点/大数组会像卡死；超出走预览 + 「复制值」）
    TX_PREVIEW_CHARS: 64 * 1024,
    PANEL_VALUE_PREVIEW: 64 * 1024,
    // 入口页挂载前 JSON.parse 预校验上限；更大的文本直接交给 Worker，避免重复解析
    PRE_VALIDATE_MAX: 2 * 1024 * 1024,
  };

  function isPlainObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  // 展示用预览字符串（超长字符串截断，避免主线程处理巨大文本）
  function previewOf(v) {
    if (v === null) return 'null';
    const t = typeof v;
    if (t === 'string') {
      return v.length > 120 ? JSON.stringify(v.slice(0, 117)) + '…' : JSON.stringify(v);
    }
    if (t === 'number' || t === 'boolean') return String(v);
    return '';
  }

  // 深度优先迭代遍历（避免超深嵌套递归栈溢出），把树压平为行模型。
  // refs[i] 记录第 i 行对应的原始节点引用（闭合行为 undefined），
  // 让"取某节点完整值"变成 O(1) 定位，而不必每次从根重新遍历整棵树。
  function flatten(root) {
    const kinds = [], indents = [], keys = [], previews = [], close = [], parent = [], counts = [], refs = [];
    let depth = 0;

    const emit = (kind, indent, key, preview, count, ref) => {
      kinds.push(kind);
      indents.push(indent);
      keys.push(key === undefined ? null : key);
      previews.push(preview);
      close.push(-1);
      parent.push(-1);
      counts.push(count || 0);
      refs.push(ref);
      if (indent > depth) depth = indent;
      return kinds.length - 1;
    };

    const tasks = [{ v: root, k: undefined, indent: 0, po: -1 }];

    while (tasks.length) {
      const t = tasks.pop();

      if (t.close) {
        close[t.oi] = kinds.length; // 闭合行索引回填到开始行
        const ci = emit(K_CLOSE, t.indent, undefined, t.bracket, 0, undefined);
        parent[ci] = t.po;
        continue;
      }

      const v = t.v, k = t.k, indent = t.indent, po = t.po;

      if (isPlainObj(v)) {
        const ks = Object.keys(v);
        const oi = emit(K_OPEN_OBJ, indent, k, '{', ks.length, v);
        parent[oi] = po;
        if (ks.length === 0) {
          kinds[oi] = K_EMPTY;
          previews[oi] = '{}';
        } else {
          tasks.push({ close: true, oi, indent, po, bracket: '}' });
          for (let j = ks.length - 1; j >= 0; j--) {
            tasks.push({ v: v[ks[j]], k: ks[j], indent: indent + 1, po: oi });
          }
        }
      } else if (Array.isArray(v)) {
        const oi = emit(K_OPEN_ARR, indent, k, '[', v.length, v);
        parent[oi] = po;
        if (v.length === 0) {
          kinds[oi] = K_EMPTY;
          previews[oi] = '[]';
        } else {
          tasks.push({ close: true, oi, indent, po, bracket: ']' });
          for (let j = v.length - 1; j >= 0; j--) {
            tasks.push({ v: v[j], k: String(j), indent: indent + 1, po: oi });
          }
        }
      } else {
        const li = emit(K_KV, indent, k, previewOf(v), 0, v);
        parent[li] = po;
      }
    }

    return {
      kinds, indents, keys, previews, close, parent, counts, refs,
      depth: depth + 1,
      total: kinds.length,
    };
  }

  // 在行模型 [start, end) 区间内做键名/值预览搜索，命中行号追加到 out。
  // 查看器（Worker 分块扫描 / 主线程兜底）共用这一份匹配规则，避免两处条件漂移。
  function searchLines(keys, previews, kinds, ql, start, end, out) {
    for (let i = start; i < end; i++) {
      const k = keys[i];
      if (k !== null && k.toLowerCase().includes(ql)) { out.push(i); continue; }
      const kind = kinds[i];
      if (kind !== K_KV && kind !== K_EMPTY) continue;
      const p = previews[i];
      if (p !== '' && p.toLowerCase().includes(ql)) out.push(i);
    }
    return out;
  }

  // 序列化单个节点（含整个子树）为带缩进的 JSON 文本，超长自动截断。
  // 传 undefined（闭合行 / 越界行号）返回 null。
  function stringifyNode(v) {
    if (v === undefined) return null;
    let s;
    try { s = JSON.stringify(v, null, 2); } catch (e) { s = String(v); }
    if (s.length > MAX_VALUE_CHARS) s = s.slice(0, MAX_VALUE_CHARS) + truncateSuffix();
    return s;
  }

  function isTruncated(s) {
    const suffix = truncateSuffix();
    return typeof s === 'string' && s.length >= suffix.length &&
      s.lastIndexOf(suffix) === s.length - suffix.length;
  }

  // 解析面板里编辑后的文本（必须是合法 JSON；字符串带引号）
  function parseEditedText(s) {
    const t = String(s).trim();
    if (t === '') throw new Error(tr('core.empty'));
    try {
      return JSON.parse(t);
    } catch (e) {
      throw new Error(tr('core.jsonFormatError', { msg: e.message }));
    }
  }

  // ---- 宽松 JSON 解析（标准 JSON.parse 失败时的兜底）----
  // 只处理常见、无歧义的非标准写法：单引号字符串（含 \' \xHH \UXXXXXXXX）、
  // Python 的 None / True / False、未加引号的键、数字键、尾逗号、// 与 /* */ 注释、
  // Python 元组 (1, 2)。不做任何表达式求值（不使用 eval / new Function），
  // 只识别白名单字面量，其余内容直接报错并给出行号列号。
  const LOOSE_MAX_DEPTH = 512;

  function parseLooseJson(text) {
    const s = text == null ? '' : String(text);
    const n = s.length;
    let i = 0;

    const isDigit = (c) => c >= 48 && c <= 57;
    const isIdentStart = (c) =>
      (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
    const isIdentPart = (c) => isIdentStart(c) || isDigit(c);

    function describeAt(pos) {
      if (pos >= n) return tr('core.contentEnd');
      const c = s.charCodeAt(pos);
      if (c === 10 || c === 13) return tr('core.newline');
      if (c < 0x20) return '\\x' + (c < 16 ? '0' : '') + c.toString(16);
      return tr('core.quotedChar', { char: s.charAt(pos) });
    }

    function fail(msg, pos) {
      const p = Math.max(0, Math.min(n, typeof pos === 'number' ? pos : i));
      let line = 1, col = 1;
      for (let k = 0; k < p; k++) {
        const c = s.charCodeAt(k);
        if (k === 0 && c === 0xFEFF) continue;   // BOM 不占列
        if (c === 10) { line++; col = 1; }
        else if (c !== 13) col++;
      }
      const err = new Error(tr('core.errorPos', { line, col, msg }));
      err.line = line; err.col = col; err.reason = msg;
      return err;
    }

    function skip() {
      while (i < n) {
        const c = s.charCodeAt(i);
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 ||
            c === 0xFEFF || c === 0xA0) { i++; continue; }
        if (c === 47) {   // '/'
          const d = i + 1 < n ? s.charCodeAt(i + 1) : 0;
          if (d === 47) {   // 行注释
            i += 2;
            while (i < n) {
              const e = s.charCodeAt(i);
              if (e === 10 || e === 13) break;
              i++;
            }
            continue;
          }
          if (d === 42) {   // 块注释
            const start = i;
            i += 2;
            while (i + 1 < n && !(s.charCodeAt(i) === 42 && s.charCodeAt(i + 1) === 47)) i++;
            if (i + 1 >= n) throw fail(tr('core.commentUnclosed'), start);
            i += 2;
            continue;
          }
        }
        break;
      }
    }

    function hexAt(start, len) {
      if (start + len > n) return -1;
      let v = 0;
      for (let k = start; k < start + len; k++) {
        const c = s.charCodeAt(k);
        let d;
        if (c >= 48 && c <= 57) d = c - 48;
        else if (c >= 65 && c <= 70) d = c - 55;
        else if (c >= 97 && c <= 102) d = c - 87;
        else return -1;
        v = v * 16 + d;
      }
      return v;
    }

    function parseString() {
      const quote = s.charCodeAt(i);
      const start = i;
      i++;
      let out = '';
      let seg = i;
      let escaped = false;
      while (i < n) {
        const c = s.charCodeAt(i);
        if (c === quote) {
          const chunk = s.slice(seg, i);
          i++;
          return escaped ? out + chunk : chunk;
        }
        if (c === 92) {   // '\'
          escaped = true;
          out += s.slice(seg, i);
          i++;
          if (i >= n) throw fail(tr('core.escapeUnterminated'), i - 1);
          const e = s.charCodeAt(i);
          if (e === 34) { out += '"'; i++; }
          else if (e === 39) { out += "'"; i++; }
          else if (e === 92) { out += '\\'; i++; }
          else if (e === 47) { out += '/'; i++; }
          else if (e === 98) { out += '\b'; i++; }
          else if (e === 102) { out += '\f'; i++; }
          else if (e === 110) { out += '\n'; i++; }
          else if (e === 114) { out += '\r'; i++; }
          else if (e === 116) { out += '\t'; i++; }
          else if (e === 117) {   // \uXXXX
            const code = hexAt(i + 1, 4);
            if (code < 0) throw fail(tr('core.u4'), i - 1);
            out += String.fromCharCode(code);
            i += 5;
          } else if (e === 120) {   // \xHH（Python 字符串常见）
            const code = hexAt(i + 1, 2);
            if (code < 0) throw fail(tr('core.x2'), i - 1);
            out += String.fromCharCode(code);
            i += 3;
          } else if (e === 85) {   // \UXXXXXXXX（Python 字符串常见）
            const code = hexAt(i + 1, 8);
            if (code < 0) throw fail(tr('core.U8'), i - 1);
            if (code > 0x10FFFF) throw fail(tr('core.UOutRange'), i - 1);
            out += String.fromCodePoint(code);
            i += 9;
          } else {
            throw fail(tr('core.unsupportedEscape', { char: s.charAt(i) }), i - 1);
          }
          seg = i;
          continue;
        }
        if (c < 0x20) throw fail(tr('core.controlChar'), i);
        i++;
      }
      throw fail(tr('core.stringUnclosed'), start);
    }

    function readWord() {
      const start = i;
      i++;
      while (i < n && isIdentPart(s.charCodeAt(i))) i++;
      return s.slice(start, i);
    }

    function parseWord() {
      const start = i;
      const w = readWord();
      if (w === 'true' || w === 'True') return true;
      if (w === 'false' || w === 'False') return false;
      if (w === 'null' || w === 'None') return null;
      if (w === 'undefined') throw fail(tr('core.undefinedUnsupported'), start);
      if (w === 'NaN' || w === 'Infinity' || w === 'inf' || w === 'nan') {
        throw fail(tr('core.literalUnsupported', { word: w }), start);
      }
      const next = i < n ? s.charCodeAt(i) : 0;
      if (next === 40) {
        throw fail(tr('core.expressionUnsupported', { word: w }), start);
      }
      if ((w === 'r' || w === 'b' || w === 'u' || w === 'f' || w === 'R' || w === 'B' || w === 'U' || w === 'F') &&
          (next === 34 || next === 39)) {
        throw fail(tr('core.prefixedString', { sample: w + "'...'" }), start);
      }
      throw fail(tr('core.unrecognizedValue', { word: w }), start);
    }

    function parseNumber() {
      const start = i;
      let c = s.charCodeAt(i);
      if (c === 45 || c === 43) { i++; c = i < n ? s.charCodeAt(i) : 0; }
      if (c === 73 || c === 105) throw fail(tr('core.infinityUnsupported'), start);
      if (!isDigit(c)) throw fail(tr('core.badNumber'), start);
      while (i < n && isDigit(s.charCodeAt(i))) i++;
      if (i < n && s.charCodeAt(i) === 46) {
        i++;
        const f = i;
        while (i < n && isDigit(s.charCodeAt(i))) i++;
        if (i === f) throw fail(tr('core.numberNoDigitAfterDot'), start);
      }
      if (i < n && (s.charCodeAt(i) === 101 || s.charCodeAt(i) === 69)) {
        i++;
        if (i < n) {
          const sg = s.charCodeAt(i);
          if (sg === 43 || sg === 45) i++;
        }
        const es = i;
        while (i < n && isDigit(s.charCodeAt(i))) i++;
        if (i === es) throw fail(tr('core.numberNoDigitExponent'), start);
      }
      const after = i < n ? s.charCodeAt(i) : 0;
      if (after && (isIdentStart(after) || isDigit(after) || after === 46)) {
        throw fail(tr('core.numberBadTrailing', { char: describeAt(i) }), start);
      }
      return Number(s.slice(start, i));
    }

    function setKey(obj, key, val) {
      if (key === '__proto__') {
        // 直接赋值会触发原型 setter，必须按自有属性写入，避免污染原型
        Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true });
      } else {
        obj[key] = val;
      }
    }

    function parseObject(depth) {
      const start = i;
      i++;
      const obj = {};
      skip();
      if (i < n && s.charCodeAt(i) === 125) { i++; return obj; }
      while (true) {
        skip();
        if (i >= n) throw fail(tr('core.objectUnclosed'), start);
        const ks = i;
        const c = s.charCodeAt(i);
        let key;
        if (c === 34 || c === 39) {
          key = parseString();
        } else if (isDigit(c) || c === 45 || c === 43) {
          parseNumber();
          key = s.slice(ks, i);
        } else if (isIdentStart(c)) {
          const w = readWord();
          if (w === 'True') key = 'true';
          else if (w === 'False') key = 'false';
          else if (w === 'None') key = 'null';
          else key = w;
        } else {
          throw fail(tr('core.objectKeyType', { char: describeAt(i) }), i);
        }
        skip();
        if (i >= n || s.charCodeAt(i) !== 58) throw fail(tr('core.objectKeyColon', { key }), ks);
        i++;
        const val = parseValue(depth + 1);
        setKey(obj, key, val);
        skip();
        if (i >= n) throw fail(tr('core.objectUnclosed'), start);
        const d = s.charCodeAt(i);
        if (d === 44) {
          i++;
          skip();
          if (i < n && s.charCodeAt(i) === 125) { i++; return obj; }
          continue;
        }
        if (d === 125) { i++; return obj; }
        throw fail(tr('core.objectNoComma', { char: describeAt(i) }), i);
      }
    }

    function parseArray(depth) {
      const start = i;
      i++;
      const arr = [];
      skip();
      if (i < n && s.charCodeAt(i) === 93) { i++; return arr; }
      while (true) {
        arr.push(parseValue(depth + 1));
        skip();
        if (i >= n) throw fail(tr('core.arrayUnclosed'), start);
        const c = s.charCodeAt(i);
        if (c === 44) {
          i++;
          skip();
          if (i < n && s.charCodeAt(i) === 93) { i++; return arr; }
          continue;
        }
        if (c === 93) { i++; return arr; }
        throw fail(tr('core.arrayNoComma', { char: describeAt(i) }), i);
      }
    }

    function parseTuple(depth) {
      const start = i;
      i++;
      const arr = [];
      skip();
      if (i < n && s.charCodeAt(i) === 41) { i++; return arr; }
      while (true) {
        arr.push(parseValue(depth + 1));
        skip();
        if (i >= n) throw fail(tr('core.tupleUnclosed'), start);
        const c = s.charCodeAt(i);
        if (c === 44) {
          i++;
          skip();
          if (i < n && s.charCodeAt(i) === 41) { i++; return arr; }
          continue;
        }
        if (c === 41) { i++; return arr; }
        throw fail(tr('core.tupleNoComma', { char: describeAt(i) }), i);
      }
    }

    function parseValue(depth) {
      if (depth > LOOSE_MAX_DEPTH) {
        throw fail(tr('core.tooDeep', { max: LOOSE_MAX_DEPTH }), i);
      }
      skip();
      if (i >= n) throw fail(tr('core.unexpectedEnd'), i);
      const c = s.charCodeAt(i);
      if (c === 123) return parseObject(depth);
      if (c === 91) return parseArray(depth);
      if (c === 40) return parseTuple(depth);
      if (c === 34 || c === 39) return parseString();
      if (c === 45 || c === 43 || isDigit(c)) return parseNumber();
      if (isIdentStart(c)) return parseWord();
      throw fail(tr('core.unexpectedChar', { char: describeAt(i) }), i);
    }

    skip();
    if (i >= n) throw fail(tr('core.empty'), 0);
    const value = parseValue(0);
    skip();
    if (i < n) throw fail(tr('core.trailingContent', { char: describeAt(i) }), i);
    return value;
  }

  // 统一解析入口：标准 JSON 始终先走原生 JSON.parse（百万行快路径零回退）；
  // 只有严格解析失败时才尝试宽松解析，返回 { value, loose }。
  function parseJsonAny(text) {
    const s = text == null ? '' : String(text);
    const strictSrc = s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
    try {
      return { value: JSON.parse(strictSrc), loose: false };
    } catch (strictErr) {
      try {
        return { value: parseLooseJson(s), loose: true };
      } catch (looseErr) {
        const err = new Error((looseErr && looseErr.message) || String(looseErr));
        err.looseError = looseErr;
        err.strictError = strictErr;
        throw err;
      }
    }
  }

  // 把第 target 行对应的节点替换为 newValue，返回（可能被替换的）根节点。
  // 遍历顺序与 flatten 完全一致。
  function replaceAt(root, target, newValue) {
    const tasks = [{ v: root, parent: null, key: undefined }];
    let idx = 0;
    while (tasks.length) {
      const t = tasks.pop();
      if (t.close) { idx++; continue; }
      const v = t.v;
      if (idx === target) {
        if (!t.parent) return newValue; // 根节点被整体替换
        t.parent[t.key] = newValue;
        return root;
      }
      if (isPlainObj(v)) {
        const ks = Object.keys(v);
        if (ks.length === 0) { idx++; continue; }
        idx++;
        tasks.push({ close: true });
        for (let j = ks.length - 1; j >= 0; j--) {
          tasks.push({ v: v[ks[j]], parent: v, key: ks[j] });
        }
      } else if (Array.isArray(v)) {
        if (v.length === 0) { idx++; continue; }
        idx++;
        tasks.push({ close: true });
        for (let j = v.length - 1; j >= 0; j--) {
          tasks.push({ v: v[j], parent: v, key: String(j) });
        }
      } else {
        idx++;
      }
    }
    return root;
  }

  // 把4位十六进制转成数值，非法返回 -1
  function hex4At(s, start) {
    if (start + 4 > s.length) return -1;
    let code = 0;
    for (let i = start; i < start + 4; i++) {
      const c = s.charCodeAt(i);
      let v;
      if (c >= 48 && c <= 57) v = c - 48;
      else if (c >= 65 && c <= 70) v = c - 55;
      else if (c >= 97 && c <= 102) v = c - 87;
      else return -1;
      code = (code << 4) | v;
    }
    return code;
  }

  // Unicode 转中文：只替换字符串字面量里可安全落地的 \uXXXX 转义；
  // 引号、反斜杠、控制字符、孤立代理项保持原转义，确保结果仍是合法 JSON。
  // 逐字符扫描只为正确识别字符串边界，命中时才切片拼接，未命中零拷贝返回原串。
  function unicodeToCnText(text) {
    const s = String(text);
    const out = [];
    let last = 0, quote = 0, changed = false;   // quote: 当前字符串的引号类型（双引号或单引号，兼容 Python 对象）
    const n = s.length;
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if (!quote) {
        if (c === 34 || c === 39) quote = c;
        continue;
      }
      if (c === quote) { quote = 0; continue; }
      if (c !== 92) continue; // 只处理反斜杠转义
      const next = i + 1 < n ? s.charCodeAt(i + 1) : 0;
      if (next !== 117) { i++; continue; } // 跳过被转义字符（\"、\\ 等），避免误判字符串结束
      const code = hex4At(s, i + 2);
      if (code < 0) continue; // 不是合法 \uXXXX
      let rep = null, consume = 6;
      if (code >= 0xD800 && code <= 0xDBFF && i + 12 <= n &&
          s.charCodeAt(i + 6) === 92 && s.charCodeAt(i + 7) === 117) {
        const low = hex4At(s, i + 8);
        if (low >= 0xDC00 && low <= 0xDFFF) {
          rep = String.fromCodePoint(0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00));
          consume = 12;
        }
      }
      if (rep === null) {
        if (code < 0x20 || code === 0x22 || code === 0x5C ||
            (code >= 0xD800 && code <= 0xDFFF)) {
          i += 5; // 必须继续转义的码位，原样保留
          continue;
        }
        rep = String.fromCharCode(code);
      }
      out.push(s.slice(last, i), rep);
      last = i + consume;
      i += consume - 1;
      changed = true;
    }
    if (!changed) return { text: s, changed: false };
    out.push(s.slice(last));
    return { text: out.join(''), changed: true };
  }

  // 去转义：把被转义过的 JSON 文本还原（\" -> "、\\ -> \ 等）。
  // 已是合法 JSON 的文本不做有损全文替换，避免破坏引号和结构。
  function unescapeText(text) {
    const s = String(text);
    const t = s.trim();
    if (!t) throw new Error(tr('core.empty'));

    // 1) 整段是带外层引号的转义字符串：\" 等解码后得到里面的文本
    if (t.indexOf('\\') !== -1 && t.length >= 2 &&
        t.charCodeAt(0) === 34 && t.charCodeAt(t.length - 1) === 34) {
      let v;
      try { v = JSON.parse(t); } catch (e) { v = undefined; }
      if (typeof v === 'string') return { text: v, changed: true };
    }

    // 2) 已是可直接解析的结构化文本（标准 JSON / Python 对象、数组等）：拒绝破坏性替换
    let structured = false;
    try {
      JSON.parse(s);
      structured = true;
    } catch (e) {
      try { parseLooseJson(s); structured = true; } catch (e2) { /* 不是结构化文本 */ }
    }
    if (structured) throw new Error(tr('core.unescapeAlreadyStructured'));

    // 3) 没有外层引号、但整段是被转义的 JSON：包一层引号交给 JSON.parse 解码
    if (s.indexOf('\\') !== -1) {
      try {
        const v = JSON.parse('"' + t + '"');
        if (typeof v === 'string') return { text: v, changed: true };
      } catch (e) { /* 含未转义引号或真实换行，走下面的兜底 */ }
    }

    // 4) 兜底：单次扫描去掉 \", \\, \/, \' 的转义（保留 \n 等其余转义与原始换行）
    const out = [];
    let last = 0, changed = false;
    for (let i = 0; i < s.length - 1; i++) {
      if (s.charCodeAt(i) !== 92) continue;
      const n = s.charCodeAt(i + 1);
      if (n === 34 || n === 92 || n === 47 || n === 39) {
        out.push(s.slice(last, i), s.charAt(i + 1));
        last = i + 2;
        i++;
        changed = true;
      }
    }
    if (!changed) throw new Error(tr('core.unescapeNoChange'));
    out.push(s.slice(last));
    return { text: out.join(''), changed: true };
  }

  // 整篇 JSON 文本的格式化 / 压缩（基于已解析的值，语义不变）
  function transformValue(value, op) {
    let s;
    if (op === 'format') s = JSON.stringify(value, null, 2);
    else if (op === 'compact') s = JSON.stringify(value);
    else throw new Error(tr('core.unknownJsonOp', { op }));
    if (typeof s !== 'string') throw new Error(tr('core.cannotSerialize'));
    return s;
  }

  // 整篇原文的字符级转换入口（Unicode转中文 / 去转义）
  function transformRawText(text, op) {
    if (op === 'unicode') {
      const r = unicodeToCnText(text);
      if (!r.changed) throw new Error(tr('core.noUnicodeFound'));
      return r.text;
    }
    if (op === 'unescape') {
      const r = unescapeText(text);
      if (!r.changed) throw new Error(tr('core.unescapeNoChange'));
      return r.text;
    }
    throw new Error(tr('core.unknownTextOp', { op }));
  }

  global.__ICY_CORE__ = {
    K_KV, K_OPEN_OBJ, K_OPEN_ARR, K_CLOSE, K_EMPTY,
    MAX_VALUE_CHARS, get TRUNCATE_SUFFIX() { return truncateSuffix(); }, LIMITS,
    flatten, searchLines, stringifyNode, isTruncated, parseEditedText, parseLooseJson, parseJsonAny, replaceAt,
    unicodeToCnText, unescapeText, transformValue, transformRawText,
  };
})(typeof self !== 'undefined' ? self : this);
