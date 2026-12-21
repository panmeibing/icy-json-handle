// standalone.js — 独立窗口入口页逻辑（扩展页面内运行，不注入任何网页）。
// 读取 JSON（粘贴 / 文件 / 拖拽 / URL）后交给 content/viewer.js 的 mount 渲染；
// 渲染后整个页面由 viewer 接管（buildDom 会清空 body）。
(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const card = byId('sa-card');
  const input = byId('sa-input');
  const goBtn = byId('sa-go');
  const msgEl = byId('sa-msg');
  const fileInput = byId('sa-file');
  const fileBtn = byId('sa-file-btn');
  const urlInput = byId('sa-url');
  const urlBtn = byId('sa-url-btn');

  let busy = false;
  const setMsg = (m) => { msgEl.textContent = m || ''; };
  const setBusy = (b, label) => {
    busy = b;
    goBtn.disabled = b;
    urlBtn.disabled = b;
    fileBtn.disabled = b;
    goBtn.textContent = b ? (label || '处理中…') : '查看 JSON';
  };

  // 中小文本先在入口页校验语法，格式错误时留在输入页可直接修改（避免挂载后原始文本页只读）；
  // 大文本不重复解析，直接交给 Worker（解析失败会在 viewer 的原始文本页提示）。
  const PRE_VALIDATE_MAX = 2 * 1024 * 1024;

  function mountText(raw, label) {
    const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
    if (!text.trim()) { setMsg('内容为空：请粘贴 JSON 文本、选择文件或加载 URL。'); return; }
    if (text.length <= PRE_VALIDATE_MAX) {
      try {
        JSON.parse(text);
      } catch (e) {
        setMsg('JSON 格式错误：' + ((e && e.message) || e));
        return;
      }
    }
    const V = window.__ICY_VIEWER__;
    if (!V || !V.mount) { setMsg('查看器脚本未加载成功，请重新打开窗口。'); return; }
    try {
      V.mount(text, label || '独立窗口', { standalone: true });
    } catch (e) {
      setMsg('打开失败：' + ((e && e.message) || e));
    }
  }

  function viewFromTextarea() {
    if (busy) return;
    setMsg('');
    mountText(input.value, '粘贴的 JSON');
  }

  function readFile(file) {
    if (!file || busy) return;
    setMsg('');
    setBusy(true, '读取文件…');
    const reader = new FileReader();
    reader.onload = () => {
      setBusy(false);
      mountText(String(reader.result || ''), file.name || '本地文件');
    };
    reader.onerror = () => {
      setBusy(false);
      setMsg('读取文件失败：' + ((reader.error && reader.error.message) || '未知错误'));
    };
    reader.readAsText(file);
  }

  function loadUrl() {
    if (busy) return;
    const raw = urlInput.value.trim();
    if (!raw) { setMsg('请输入 JSON URL。'); urlInput.focus(); return; }
    let u;
    try { u = new URL(raw); } catch (e) { setMsg('URL 格式不正确。'); return; }
    if (!/^https?:$/.test(u.protocol)) {
      setMsg('仅支持 http / https 链接；本地文件请用「选择文件」。');
      return;
    }
    setMsg('');
    setBusy(true, '加载 URL…');
    fetch(u.href, { cache: 'no-store' })
      .then((resp) => {
        if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + resp.statusText);
        return resp.text();
      })
      .then((text) => {
        setBusy(false);
        // 防止把 HTML 错误页等当 JSON 挂载后只看到"解析失败"；数字/布尔/null 也放行
        const t = text.replace(/^\uFEFF/, '').trim();
        const c = t.charAt(0);
        const looksJson = c === '{' || c === '[' || c === '"' ||
          /^(-?\d|true\b|false\b|null\b)/.test(t);
        if (!looksJson) {
          setMsg('该 URL 返回的内容看起来不是 JSON（请检查链接是否指向 API / JSON 文件）。');
          return;
        }
        mountText(text, u.href);
      })
      .catch((e) => {
        setBusy(false);
        setMsg('加载 URL 失败：' + ((e && e.message) || e));
      });
  }

  goBtn.addEventListener('click', viewFromTextarea);
  fileBtn.addEventListener('click', () => { if (!busy) fileInput.click(); });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    if (f) readFile(f);
    fileInput.value = '';   // 允许再次选择同一个文件
  });
  urlBtn.addEventListener('click', loadUrl);
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); loadUrl(); }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); viewFromTextarea(); }
  });

  // 拖拽：文件或纯文本（viewer 接管后入口页 DOM 已被移除，拖拽监听不再起作用）
  let dragDepth = 0;
  const active = () => !!(card && card.isConnected);
  const hasFiles = (e) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    return Array.prototype.indexOf.call(dt.types || [], 'Files') !== -1;
  };
  document.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (!active()) return;
    if (hasFiles(e)) { dragDepth++; card.classList.add('dragover'); }
  });
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!active()) return;
    if (hasFiles(e)) {
      e.dataTransfer.dropEffect = 'copy';
      card.classList.add('dragover');
    }
  });
  document.addEventListener('dragleave', (e) => {
    e.preventDefault();
    if (!active()) return;
    if (dragDepth > 0) dragDepth--;
    if (dragDepth === 0) card.classList.remove('dragover');
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!active()) return;
    dragDepth = 0;
    card.classList.remove('dragover');
    if (busy) return;
    const dt = e.dataTransfer;
    if (!dt) return;
    const f = dt.files && dt.files[0];
    if (f) { readFile(f); return; }
    const t = dt.getData('text/plain');
    if (t && t.trim()) {
      input.value = t;
      input.focus();
      setMsg('已填入拖入的文本，按「查看 JSON」或 Ctrl/⌘ + Enter 解析。');
    }
  });

  // 打开窗口后直接聚焦输入框，便于粘贴
  input.focus();
})();
