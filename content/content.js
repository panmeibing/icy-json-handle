// content.js — JSON 页面探测器（唯一常驻注入的脚本）。
// 在 document_start 检查 document.contentType，如果是 JSON 就提前隐藏原始 <pre>（防闪烁），
// 等 DOM 就绪后取出原始 JSON 文本，向后台申请注入查看器（core.js + viewer.js + 样式），
// 注入成功后再交给 viewer.js 接管整个页面。
// 普通网页不会加载/解析渲染器，也不会被注入扩展样式。
(() => {
  'use strict';
  if (window.top !== window) return;        // 只处理顶层页面
  if (window.__ICY_CONTENT__) return;
  window.__ICY_CONTENT__ = true;

  const ct = document.contentType || '';
  const isJsonDoc = /json/i.test(ct);
  // Firefox 版由 background 把顶层 JSON 响应的 Content-Type 改为 text/plain（绕开内置 JSON 查看器），
  // 因此 text/plain 页面需要向 background 确认它原本是否为 JSON，确认后才接管，普通文本页面不受影响。
  const isGecko = typeof browser !== 'undefined';
  if (!isJsonDoc && !(isGecko && /^text\/plain/i.test(ct))) return;

  // 提前隐藏浏览器渲染的原始 <pre>，避免加载时闪一下原始文本。
  // 关键：一旦后续任何一步放弃接管，必须撤销这个隐藏，否则用户会看到一个空白页。
  function start() {
    const style = document.createElement('style');
    style.textContent = 'body > pre { display: none !important; }';
    (document.head || document.documentElement).appendChild(style);
    let hidden = true;
    const unhide = () => {
      if (!hidden) return;
      hidden = false;
      style.remove();
    };

    // 兜底：注入/解析迟迟没有接管就恢复浏览器原始展示，绝不留空白页
    const guard = setTimeout(unhide, 4000);

    // 由后台用 chrome.scripting 在扩展隔离世界里按需注入：
    // 顺序执行 src/core.js → content/viewer.js，并插入 content/viewer.css
    const injectViewer = (cb) => {
      try {
        chrome.runtime.sendMessage({ type: 'icy-inject' }, (resp) => {
          const err = chrome.runtime.lastError;
          if (err || !resp || !resp.ok) {
            cb(false, err ? err.message : (resp && resp.error) || '后台无响应');
            return;
          }
          cb(true, '');
        });
      } catch (e) {
        cb(false, String((e && e.message) || e));
      }
    };

    // 从新标签页打开时，标签页可能仍处于 chrome://newtab 的切换瞬间，注入会暂时被拒
    // （Cannot access a chrome:// URL）；这类错误稍后重试即可，不必直接放弃并报错。
    const TRANSIENT_INJECT_ERROR = /chrome:\/\/|Cannot access|No (?:frame|document) with id/i;
    const injectViewerWithRetry = (cb, attempt = 0) => {
      injectViewer((ok, msg) => {
        if (!ok && attempt < 4 && TRANSIENT_INJECT_ERROR.test(String(msg || ''))) {
          setTimeout(() => injectViewerWithRetry(cb, attempt + 1), 120 * (attempt + 1));
          return;
        }
        cb(ok, msg);
      });
    };

    const run = () => {
      try {
        const pre = document.querySelector('body > pre');
        const text = pre ? pre.textContent : (document.body ? document.body.textContent : '');
        if (!text) { unhide(); return; }

        // 去掉 BOM 和首尾空白，快速判断是否像 JSON（对象/数组/字符串/数字）
        const t = text.replace(/^\uFEFF/, '').trim();
        const c = t.charAt(0);
        const looksLikeJson =
          c === '{' || c === '[' || c === '"' || /^[-\d]/.test(t);
        if (!looksLikeJson) { unhide(); return; }

        injectViewerWithRetry((ok, msg) => {
          try {
            if (!ok) {
              console.warn('[Icy JSON] 注入查看器失败:', msg);
              unhide();
              return;
            }
            if (window.__ICY_VIEWER__ && window.__ICY_VIEWER__.mount) {
              window.__ICY_VIEWER__.mount(t, location.href);
              clearTimeout(guard);   // 已接管，由 viewer 负责展示
              unhide();              // 移除提前隐藏原始 <pre> 的样式（viewer 已重建页面 DOM）
            } else {
              unhide();              // viewer 未加载成功，保留浏览器原始展示
            }
          } catch (e) {
            unhide();                // 出错时保留原始页面
          }
        });
      } catch (e) {
        unhide();                    // 出错时保留原始页面
      }
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run);
    } else {
      run();
    }
  }

  if (isJsonDoc) {
    start();
  } else {
    try {
      chrome.runtime.sendMessage({ type: 'icy-json-page', url: location.href }, (resp) => {
        const err = chrome.runtime.lastError;
        if (!err && resp && resp.ok) start();
      });
    } catch (e) { /* 无法确认时放弃接管，保持原始文本页面 */ }
  }
})();
