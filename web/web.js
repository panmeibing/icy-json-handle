// web.js — 网页版入口页逻辑（纯静态站点，不依赖扩展 API）。
// 读取 JSON（粘贴 / 文件 / 拖拽 / URL）后交给 content/viewer.js 的 mount 渲染；
// 渲染后整个页面由 viewer 接管（buildDom 会清空 body），交互与扩展独立窗口一致。
(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const card = byId('sa-card');
  const input = byId('sa-input');
  const goBtn = byId('sa-go');
  const clearBtn = byId('sa-clear');
  const msgEl = byId('sa-msg');
  const fileInput = byId('sa-file');
  const fileBtn = byId('sa-file-btn');
  const urlInput = byId('sa-url');
  const urlBtn = byId('sa-url-btn');

  // Worker 与 core.js 始终同目录：从 core.js 的 <script src> 推导 worker.js 的绝对地址，
  // 这样源码目录（web/ 下 ../src/）与打包产物（dist/web/ 下 ./src/）用同一份脚本都能定位。
  function resolveWorkerUrl() {
    const scripts = document.querySelectorAll('script[src]');
    for (let i = 0; i < scripts.length; i++) {
      const attr = scripts[i].getAttribute('src') || '';
      if (/(^|\/)core\.js(?:[?#]|$)/.test(attr)) {
        try { return new URL('worker.js', scripts[i].src).href; } catch (e) { /* 继续查找 */ }
      }
    }
    return 'src/worker.js';
  }
  const workerUrl = resolveWorkerUrl();

  let busy = false;

  // 超大文本不能整段放进 <textarea>：浏览器对几 MB 的文本做排版、滚动和光标定位会明显卡顿
  // （文件与 URL 本来就不经过输入框，所以它们一直流畅）。超过阈值的粘贴 / 拖入文本完整保存在内存里，
  // 输入框只读展示开头一小段预览 + 末尾提示，点击「查看 JSON」时再把这整段文本交给 Worker。
  const LARGE_TEXT_LIMIT = 256 * 1024;
  // 预览长度取 64 KB：无头 Chrome 实测写入 + 排版约 6ms（单行）/ 22ms（多行），
  // 100 KB 多行约 35ms，256 KB 达 16~103ms；64 KB 肉眼无感，同时足够辨认内容。
  const PREVIEW_LIMIT = 64 * 1024;
  let pendingText = null;

  const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
    : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';

  const setMsg = (m) => {
    msgEl.textContent = m || '';
    msgEl.classList.remove('sa-info');
  };
  const setInfo = (m) => {
    msgEl.textContent = m || '';
    msgEl.classList.add('sa-info');
  };
  const resetInputState = () => {
    pendingText = null;
    input.readOnly = false;
    input.classList.remove('sa-preview');
    goBtn.textContent = '查看 JSON';
    msgEl.classList.remove('sa-info');
    msgEl.textContent = '';
  };
  const clearPending = () => {
    if (pendingText == null) return;
    resetInputState();
    input.value = '';   // 输入框里只是截断预览，不能当作完整内容留下
  };
  const buildPreview = (text) => {
    let cut = Math.min(PREVIEW_LIMIT, text.length);
    const nl = text.lastIndexOf('\n', cut);
    if (nl > cut * 0.8) cut = nl;               // 多行 JSON 尽量在行尾截断
    if (cut > 0 && cut < text.length) {         // 不把 emoji 等代理对切成半个字符
      const c = text.charCodeAt(cut - 1);
      if (c >= 0xD800 && c <= 0xDBFF) cut--;
    }
    const rest = text.length - cut;
    return {
      shown: cut,
      value: text.slice(0, cut) +
        '\n\n…… 为了避免卡顿，剩余 ' + fmtSize(rest) + ' 的数据不显示（点击「查看 JSON」仍会解析完整内容）……',
    };
  };
  const acceptLargeText = (text, source) => {
    pendingText = text;
    const pv = buildPreview(text);
    input.readOnly = true;   // 预览不完整，禁止在预览里编辑；要重输请点「清空」
    input.classList.add('sa-preview');
    input.value = pv.value;
    try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
    input.scrollTop = 0;
    input.scrollLeft = 0;
    const size = fmtSize(text.length);
    setInfo('已接收 ' + size + ' 大段' + source + '文本：输入框仅只读预览前 ' + fmtSize(pv.shown) +
      '（完整内容保存在内存中）；点击「查看 JSON」或按 Ctrl/⌘ + Enter 解析完整内容，或点「清空」重新输入。');
    goBtn.textContent = '查看 JSON（' + size + '）';
  };

  const setBusy = (b, label) => {
    busy = b;
    goBtn.disabled = b;
    urlBtn.disabled = b;
    fileBtn.disabled = b;
    if (clearBtn) clearBtn.disabled = b;
    goBtn.textContent = b ? (label || '处理中…') : '查看 JSON';
  };

  function clearAll() {
    if (busy) return;
    resetInputState();
    input.value = '';
    input.focus();
  }

  // 中小文本先在入口页校验语法，格式错误时留在输入页可直接修改；
  // 大文本不重复解析，直接交给 Worker（解析失败会在 viewer 的原始文本页提示）。
  const PRE_VALIDATE_MAX = 2 * 1024 * 1024;

  function mountText(raw, label) {
    const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
    if (!text.trim()) { setMsg('内容为空：请粘贴 JSON 文本、选择文件或加载 URL。'); return false; }
    if (text.length <= PRE_VALIDATE_MAX) {
      try {
        JSON.parse(text);
      } catch (e) {
        setMsg('JSON 格式错误：' + ((e && e.message) || e));
        return false;
      }
    }
    const V = window.__ICY_VIEWER__;
    if (!V || !V.mount) { setMsg('查看器脚本未加载成功，请刷新页面重试。'); return false; }
    try {
      V.mount(text, label || '网页版', { standalone: true, web: true, workerUrl });
      return true;
    } catch (e) {
      setMsg('打开失败：' + ((e && e.message) || e));
      return false;
    }
  }

  function viewFromTextarea() {
    if (busy) return;
    setMsg('');
    const raw = pendingText != null ? pendingText : input.value;
    if (mountText(raw, '粘贴的 JSON')) pendingText = null;
  }

  function readFile(file) {
    if (!file || busy) return;
    clearPending();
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
    if (location.protocol === 'https:' && u.protocol === 'http:') {
      setMsg('当前页面是 HTTPS，无法加载 HTTP 链接（浏览器混合内容限制）；请改用 HTTPS 地址。');
      return;
    }
    setMsg('');
    clearPending();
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
        const m = String((e && e.message) || e);
        const hint = /^HTTP \d+/.test(m)
          ? ''
          : '（请确认地址可访问；跨域地址需要目标服务器允许 CORS，可先下载 JSON 文件再拖入）';
        setMsg('加载 URL 失败：' + m + hint);
      });
  }

  goBtn.addEventListener('click', viewFromTextarea);
  if (clearBtn) clearBtn.addEventListener('click', clearAll);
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

  // 大段粘贴不整段写入 textarea：完整文本存内存，输入框只读展示开头一小段预览；小文本沿用浏览器默认粘贴
  input.addEventListener('paste', (e) => {
    if (busy) return;
    const cd = e.clipboardData;
    if (!cd) return;
    let text = '';
    try { text = cd.getData('text/plain') || ''; } catch (err) { return; }
    if (text.length > LARGE_TEXT_LIMIT) { e.preventDefault(); acceptLargeText(text, '粘贴'); return; }
    if (pendingText != null) {
      // 预览态下粘贴小文本：替换整段预览，避免小文本插进只读预览里
      e.preventDefault();
      resetInputState();
      input.value = text;
      try { input.setSelectionRange(text.length, text.length); } catch (err) { /* 忽略 */ }
      input.scrollTop = 0;
      return;
    }
    setMsg('');
  });

  // 用户手工输入或粘贴小文本时，丢弃之前的提示与状态；
  // 同时兜底：若有粘贴路径没被上方 paste 拦截（如中键粘贴 / 自动填充 / 撤销），
  // 文本落入输入框后立刻转为「内存 + 64 KB 预览」，避免后续滚动与编辑持续卡顿。
  input.addEventListener('input', () => {
    if (input.value.length > LARGE_TEXT_LIMIT) { acceptLargeText(input.value, '粘贴'); return; }
    if (pendingText != null) {
      // 只读预览态下仍收到 input（如自动填充 / 撤销）：丢弃截断预览对应的暂存文本，按当前可见内容处理
      resetInputState();
      return;
    }
    if (msgEl.textContent) setMsg('');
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
      if (t.length > LARGE_TEXT_LIMIT) {
        acceptLargeText(t, '拖入');
        input.focus();
        input.scrollTop = 0;
        return;
      }
      clearPending();
      input.value = t;
      input.focus();
      setMsg('已填入拖入的文本，按「查看 JSON」或 Ctrl/⌘ + Enter 解析。');
    }
  });

  // 打开页面后直接聚焦输入框，便于粘贴
  input.focus();
})();
