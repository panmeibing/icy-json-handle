// worker-host.js — 扩展源上的 Worker 桥接页脚本。
// 由 content/viewer.js 以隐藏 iframe 嵌入 JSON 页面：页面 CSP 会拦截页面源（含 blob:）的
// Worker，但不会拦截扩展源 iframe；这里在扩展源创建真正的解析 Worker（src/worker.js），
// 并用 postMessage 与父页面里的 viewer 双向转发消息。
'use strict';
(() => {
  const FLAG = '__icyWorkerBridge';

  const send = (payload) => {
    try { parent.postMessage(payload, '*'); } catch (e) { /* 父页面已关闭则忽略 */ }
  };

  let worker = null;
  try {
    worker = new Worker(chrome.runtime.getURL('src/worker.js'));
  } catch (e) {
    send({ [FLAG]: true, hostError: '创建 Worker 失败：' + ((e && e.message) || e) });
    return;
  }

  worker.onmessage = (ev) => {
    const d = ev.data;
    // 把 Worker 转移过来的 typed array 再转移给父页面，避免整份模型再复制一次
    const transfer = [];
    if (d && typeof d === 'object') {
      if (d.kinds && d.kinds.buffer) transfer.push(d.kinds.buffer);
      if (d.indents && d.indents.buffer) transfer.push(d.indents.buffer);
      if (d.close && d.close.buffer) transfer.push(d.close.buffer);
      if (d.parent && d.parent.buffer) transfer.push(d.parent.buffer);
      if (d.counts && d.counts.buffer) transfer.push(d.counts.buffer);
      if (d.matches && d.matches.buffer) transfer.push(d.matches.buffer);
    }
    try {
      parent.postMessage({ [FLAG]: true, msg: d }, '*', transfer);
    } catch (e) {
      // 极少数环境不支持跨源转移时会让上层降级到后台解析
      send({ [FLAG]: true, hostError: '转发 Worker 结果失败：' + ((e && e.message) || e) });
    }
  };

  worker.onerror = (e) => {
    send({ [FLAG]: true, hostError: 'Worker 内部错误：' + ((e && e.message) || 'unknown') });
  };

  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const d = e.data;
    if (!d || d[FLAG] !== true) return;
    try {
      worker.postMessage(d.msg);
    } catch (err) {
      send({ [FLAG]: true, hostError: '向 Worker 发送消息失败：' + ((err && err.message) || err) });
    }
  });

  // 先挂好 message 监听再通知就绪，父页面收到后立刻发出的请求不会丢
  send({ [FLAG]: true, ready: true });
})();
