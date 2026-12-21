// src/core.js — 解析核心，与运行环境无关：
//   1. 作为 content script 注入主线程（viewer.js 的兜底解析路径）
//   2. 在 Worker 中使用（worker.js 拼接加载 / importScripts）
//   3. 在 background service worker 中使用（importScripts）
// 暴露：__ICY_CORE__ = { flatten, stringifyNode, parseEditedText, replaceAt, ... }
(function (global) {
  'use strict';

  const K_KV = 0;        // "key": value 原始值行
  const K_OPEN_OBJ = 1;  // 对象开始 {
  const K_OPEN_ARR = 2;  // 数组开始 [
  const K_CLOSE = 3;     // } 或 ]（单独一行）
  const K_EMPTY = 4;     // 空对象/空数组，单行显示 {} 或 []

  // 单个节点值在面板中展示 / 复制的上限（超出则截断，避免巨大文本卡死 UI）
  const MAX_VALUE_CHARS = 2 * 1024 * 1024;
  const TRUNCATE_SUFFIX = '\n…（超过 2MB，已截断）';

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

  // 序列化单个节点（含整个子树）为带缩进的 JSON 文本，超长自动截断。
  // 传 undefined（闭合行 / 越界行号）返回 null。
  function stringifyNode(v) {
    if (v === undefined) return null;
    let s;
    try { s = JSON.stringify(v, null, 2); } catch (e) { s = String(v); }
    if (s.length > MAX_VALUE_CHARS) s = s.slice(0, MAX_VALUE_CHARS) + TRUNCATE_SUFFIX;
    return s;
  }

  function isTruncated(s) {
    return typeof s === 'string' && s.length >= TRUNCATE_SUFFIX.length &&
      s.lastIndexOf(TRUNCATE_SUFFIX) === s.length - TRUNCATE_SUFFIX.length;
  }

  // 解析面板里编辑后的文本（必须是合法 JSON；字符串带引号）
  function parseEditedText(s) {
    const t = String(s).trim();
    if (t === '') throw new Error('内容为空');
    try {
      return JSON.parse(t);
    } catch (e) {
      throw new Error('JSON 格式错误：' + e.message);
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

  global.__ICY_CORE__ = {
    K_KV, K_OPEN_OBJ, K_OPEN_ARR, K_CLOSE, K_EMPTY,
    MAX_VALUE_CHARS, TRUNCATE_SUFFIX,
    flatten, stringifyNode, isTruncated, parseEditedText, replaceAt,
  };
})(typeof self !== 'undefined' ? self : this);
