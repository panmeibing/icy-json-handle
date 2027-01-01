// background.js — 后台脚本（Chrome MV3 service worker / Firefox MV3 事件页通用）。
// 运行在扩展自己的源上，加载 core.js 不受页面 CORS / CSP 限制，
// 是 content script 无法创建 Worker / 无法 fetch 时的可靠解析通道。
// Chrome 使用 service worker，通过 importScripts 加载依赖；
// Firefox 使用事件页，由 manifest.background.scripts 按顺序预加载同一组依赖。
'use strict';

const IS_GECKO = typeof browser !== 'undefined';

let coreLoadError = '';
if (typeof importScripts === 'function') {
  try {
    importScripts('src/i18n.js', 'src/core.js');
  } catch (e) {
    coreLoadError = String((e && e.message) || e);
  }
}
const I18N = (typeof self !== 'undefined' && self.__ICY_I18N__) || null;
const tr = (key, vars) => (I18N ? I18N.t(key, vars) : key);
const CORE = (typeof self !== 'undefined' && self.__ICY_CORE__) || null;

// Firefox 内置的 JSON 查看器会接管 application/json 页面（文档是 null principal，WebExtension
// 的 content script 无法注入）。这里在 Firefox 版中把顶层 JSON 响应的 Content-Type 改为
// text/plain，让普通页面渲染链路生效，再由 content.js 通过 icy-json-page 消息确认后接管。
// 仅修改响应头里的 Content-Type 用于显示，不读取/阻断/转发任何请求或响应内容。
const firefoxJsonPages = new Map(); // 't<tabId>' / 'u<url>' -> 时间戳
const FIREFOX_JSON_TTL = 20000;
if (IS_GECKO && chrome.webRequest && chrome.webRequest.onHeadersReceived) {
  chrome.webRequest.onHeadersReceived.addListener((details) => {
    if (details.type !== 'main_frame') return;
    const headers = details.responseHeaders || [];
    let isJson = false;
    for (const h of headers) {
      if (String(h.name || '').toLowerCase() !== 'content-type') continue;
      if (/^\s*(?:application\/json|text\/json|application\/[\w.+-]*\+json)\b/i.test(String(h.value || ''))) isJson = true;
    }
    if (!isJson) return;
    const now = Date.now();
    if (details.tabId >= 0) firefoxJsonPages.set('t' + details.tabId, now);
    if (details.url) firefoxJsonPages.set('u' + String(details.url).split('#')[0], now);
    // 顺带清理过期标记，避免 Map 长期累积
    for (const [k, t] of firefoxJsonPages) if (now - t > FIREFOX_JSON_TTL) firefoxJsonPages.delete(k);
    const out = headers.map((h) => {
      if (String(h.name || '').toLowerCase() !== 'content-type') return h;
      return { name: h.name, value: 'text/plain; charset=utf-8' };
    });
    return { responseHeaders: out };
  }, { urls: ['<all_urls>'], types: ['main_frame'] }, ['blocking', 'responseHeaders']);
}

// 点击工具栏图标：打开一个独立的解析窗口（不依赖浏览器标签页，多开即可并排对比 JSON）
chrome.action.onClicked.addListener(() => {
  chrome.windows.create({
    url: chrome.runtime.getURL('standalone.html'),
    type: 'popup',
    width: 1180,
    height: 820,
    focused: true,
  }, () => {
    const err = chrome.runtime.lastError;
    if (err) console.warn('[Icy JSON] 打开独立窗口失败:', err.message || err);
  });
});

// 每个标签页的解析结果缓存（LRU，最多 8 个）：{ root, refs }
// refs = 行号 → 节点引用，取节点值时 O(1) 定位
const docCache = new Map();

function cacheDoc(tabId, root, refs) {
  docCache.delete(tabId);
  docCache.set(tabId, { root, refs });
  while (docCache.size > 8) {
    docCache.delete(docCache.keys().next().value);
  }
}

// 注意：refs 绝不能放进响应里（会被结构化克隆，深拷贝整棵树）
function toModel(m, parseMs) {
  return {
    total: m.total,
    depth: m.depth,
    parseMs,
    flattenMs: m.flattenMs || 0,
    keys: m.keys,
    previews: m.previews,
    kinds: m.kinds,
    indents: m.indents,
    close: m.close,
    parent: m.parent,
    counts: m.counts,
  };
}

function flattenWithTiming(value) {
  const t1 = performance.now();
  const m = CORE.flatten(value);
  m.flattenMs = performance.now() - t1;
  return m;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || msg.type.indexOf('icy-') !== 0) return;
  if (msg.locale && I18N) I18N.setLocale(msg.locale);
  const tabId = sender && sender.tab ? sender.tab.id : 0;

  if (msg.type === 'icy-ping') {
    sendResponse({ ok: !!CORE, error: coreLoadError });
    return;
  }

  // Firefox：JSON 页面被 webRequest 改写为 text/plain 后，由 content.js 确认是否接管
  if (msg.type === 'icy-json-page') {
    const now = Date.now();
    const byTab = tabId > 0 ? firefoxJsonPages.get('t' + tabId) : 0;
    const urlKey = 'u' + String(msg.url || '').split('#')[0];
    const byUrl = firefoxJsonPages.get(urlKey);
    const ok = !!((byTab && now - byTab < FIREFOX_JSON_TTL) || (byUrl && now - byUrl < FIREFOX_JSON_TTL));
    if (ok) {
      if (tabId > 0) firefoxJsonPages.delete('t' + tabId);
      firefoxJsonPages.delete(urlKey);
    }
    sendResponse({ ok });
    return;
  }

  // content.js 确认是 JSON 页面后，才按需注入查看器与样式（普通网页不加载 viewer）
  if (msg.type === 'icy-inject') {
    const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : -1;
    if (tabId < 0) { sendResponse({ ok: false, error: tr('bg.noTabId') }); return; }
    // 优先按消息来源的具体文档注入：从新标签页（chrome://newtab）打开链接时，
    // 目标页可能先在后台预渲染/预加载，此时按 tabId 注入会命中仍停在 chrome://newtab 的旧文档，
    // 被 Chrome 拒绝（Cannot access a chrome:// URL）；带上 documentId 则始终注入到发消息的 JSON 文档。
    // Firefox 的 scripting API 不支持 documentIds，直接按 tabId 注入（Firefox 没有 Chrome 新标签页预加载的同类问题）
    const documentId = !IS_GECKO && sender && typeof sender.documentId === 'string' && sender.documentId ? sender.documentId : '';
    // 统一用回调 + lastError 包装成 Promise，不依赖旧版 Chrome 的 Promise 支持
    const callApi = (fn) => new Promise((resolve, reject) => {
      try {
        fn((result) => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve(result);
        });
      } catch (e) { reject(e); }
    });
    const insertCss = (target) => callApi((cb) => chrome.scripting.insertCSS(
      { target, files: ['content/viewer.css'] }, cb));
    const injectScripts = async (target) => {
      // 分两次注入，确保 core.js 一定先于 viewer.js 执行
      await callApi((cb) => chrome.scripting.executeScript(
        { target, files: ['src/i18n.js', 'src/core.js'] }, cb));
      await callApi((cb) => chrome.scripting.executeScript(
        { target, files: ['content/viewer.js'] }, cb));
    };
    (async () => {
      try {
        let cssDone = false;
        if (documentId) {
          const docTarget = { tabId, documentIds: [documentId] };
          try {
            await insertCss(docTarget);
            cssDone = true;
            await injectScripts(docTarget);
            sendResponse({ ok: true });
            return;
          } catch (e) {
            const m = String((e && e.message) || e);
            // 旧版 Chrome 不支持 documentIds（或文档 id 已失效）时，退回按 tabId 注入
            if (!/document|Invalid|Unexpected/i.test(m)) throw e;
          }
        }
        const tabTarget = { tabId };
        if (!cssDone) await insertCss(tabTarget);
        await injectScripts(tabTarget);
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
    })();
    return true;   // 异步 sendResponse，保持消息通道
  }

  if (msg.type === 'icy-parse') {
    if (!CORE) {
      sendResponse({ type: 'error', message: tr('bg.coreLoadFailed', { msg: coreLoadError }) });
      return;
    }
    try {
      const t0 = performance.now();
      let value;
      let loose = false;
      try {
        // 标准 JSON 走原生快路径；失败时才尝试宽松解析（Python 对象等）
        const parsed = CORE.parseJsonAny(msg.text);
        value = parsed.value;
        loose = parsed.loose;
      } catch (err) {
        sendResponse({ type: 'error', message: String((err && err.message) || err) });
        return;
      }
      const parseMs = performance.now() - t0;
      const m = flattenWithTiming(value);
      cacheDoc(tabId, value, m.refs);
      const model = toModel(m, parseMs);
      model.type = 'parsed';
      model.loose = loose;
      sendResponse(model);
    } catch (e) {
      sendResponse({ type: 'error', message: 'background: ' + String((e && e.message) || e) });
    }
    return;
  }

  if (msg.type === 'icy-subtree') {
    const doc = docCache.get(tabId);
    let text = null;
    if (doc && doc.refs && msg.line >= 0 && msg.line < doc.refs.length) {
      try { text = CORE.stringifyNode(doc.refs[msg.line]); } catch (e) { text = null; }
    }
    sendResponse({ type: 'subtree-result', id: msg.id, text });
    return;
  }

  if (msg.type === 'icy-transform') {
    try {
      if (!CORE) throw new Error(tr('bg.coreLoadFailedShort', { msg: coreLoadError }));
      let text;
      if (msg.op === 'format' || msg.op === 'compact') {
        const doc = docCache.get(tabId);
        if (!doc) throw new Error(tr('bg.cacheExpired'));
        text = CORE.transformValue(doc.root, msg.op);
      } else {
        text = CORE.transformRawText(msg.text == null ? '' : msg.text, msg.op);
      }
      sendResponse({ type: 'transform-result', id: msg.id, ok: true, text });
    } catch (e) {
      sendResponse({
        type: 'transform-result', id: msg.id, ok: false,
        message: String((e && e.message) || e),
      });
    }
    return;
  }

  if (msg.type === 'icy-replace') {
    const doc = docCache.get(tabId);
    if (!CORE || !doc) {
      sendResponse({ type: 'replace-result', id: msg.id, ok: false, message: tr('bg.cacheExpired') });
      return;
    }
    try {
      const newValue = CORE.parseEditedText(msg.text);
      const newRoot = CORE.replaceAt(doc.root, msg.line, newValue);
      const m = flattenWithTiming(newRoot);
      cacheDoc(tabId, newRoot, m.refs);
      // 同 Worker：随结果回传最新格式化全文，主线程同步 rawText，避免降级后回到旧原文
      let text = null;
      try { text = CORE.transformValue(newRoot, 'format'); } catch (e) { text = null; }
      sendResponse({ type: 'replace-result', id: msg.id, ok: true, model: toModel(m, 0), text });
    } catch (e) {
      sendResponse({
        type: 'replace-result', id: msg.id, ok: false,
        message: String((e && e.message) || e),
      });
    }
    return;
  }
});
