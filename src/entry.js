// src/entry.js — 入口页共享逻辑（扩展独立窗口 standalone.html 与网页版 web/index.html 共用同一份实现）。
// 两边的差异只有文案与查看器的 web 模式标记，由 <body data-entry-mode="web"> 决定（缺省为独立窗口）。
// 读取 JSON（粘贴 / 文件 / 拖拽 / URL）后交给 content/viewer.js 的 mount 渲染；
// 渲染后整个页面由 viewer 接管（buildDom 会清空 body）。
(() => {
  'use strict';

  const I18N = window.__ICY_I18N__;
  if (!I18N) throw new Error('[Icy JSON] src/i18n.js 需先于 src/entry.js 加载');
  const tr = (k, vars) => I18N.t(k, vars);

  const CORE = window.__ICY_CORE__;
  const LIMITS = CORE && CORE.LIMITS;
  if (!LIMITS) throw new Error('[Icy JSON] src/core.js 需先于 src/entry.js 加载');

  const WEB = document.body.getAttribute('data-entry-mode') === 'web';
  const modeLabel = () => tr(WEB ? 'common.webVersion' : 'common.standaloneWindow');
  const coreMissingMsg = () => tr(WEB ? 'entry.coreMissingWeb' : 'entry.coreMissingStandalone');
  const viewerMissingMsg = () => tr(WEB ? 'entry.viewerMissingWeb' : 'entry.viewerMissingStandalone');
  const urlFailHint = (m) => (/^HTTP \d+/.test(m)
    ? ''
    : tr(WEB ? 'entry.urlFailHintWeb' : 'entry.urlFailHintStandalone'));

  // 按浏览器语言本地化入口页静态文案（HTML 中带 data-i18n* 属性的节点）
  function localizeStatic() {
    document.documentElement.lang = I18N.locale === 'zh' ? 'zh-CN' : 'en';
    const each = (sel, fn) => Array.prototype.forEach.call(document.querySelectorAll(sel), fn);
    each('[data-i18n]', (el) => { el.textContent = tr(el.getAttribute('data-i18n')); });
    each('[data-i18n-title]', (el) => { el.title = tr(el.getAttribute('data-i18n-title')); });
    each('[data-i18n-placeholder]', (el) => {
      el.setAttribute('placeholder', tr(el.getAttribute('data-i18n-placeholder')));
    });
    each('[data-i18n-aria-label]', (el) => {
      el.setAttribute('aria-label', tr(el.getAttribute('data-i18n-aria-label')));
    });
    each('meta[data-i18n-content]', (el) => {
      el.setAttribute('content', tr(el.getAttribute('data-i18n-content')));
    });
  }
  localizeStatic();

  const byId = (id) => document.getElementById(id);
  const card = byId('sa-card');
  const input = byId('sa-input');
  const goBtn = byId('sa-go');
  const clearBtn = byId('sa-clear');
  const copyBtn = byId('sa-copy');
  const msgEl = byId('sa-msg');
  const fileInput = byId('sa-file');
  const fileBtn = byId('sa-file-btn');
  const urlInput = byId('sa-url');
  const urlBtn = byId('sa-url-btn');
  const permBox = byId('sa-perm');
  const permBtn = byId('sa-perm-btn');
  let hostPermGranted = null;   // null = 未检测/不适用；false = 缺少网页访问权限（Firefox MV3 默认需用户授权）

  const TOOL_BINDINGS = [
    ['sa-fmt', 'format'],
    ['sa-min', 'compact'],
    ['sa-unesc', 'unescape'],
    ['sa-uni', 'unicode'],
  ];
  const toolBtns = TOOL_BINDINGS.map(([id]) => byId(id)).filter(Boolean);
  const TX_OPS = {
    format: { label: tr('tool.format') },
    compact: { label: tr('tool.compact') },
    unescape: { label: tr('tool.unescape') },
    unicode: { label: tr('tool.unicode') },
  };
  const SOURCE_KEYS = {
    paste: 'entry.sourcePaste',
    drop: 'entry.sourceDrop',
    transform: 'entry.sourceTransform',
  };

  // Worker 与 core.js 始终同目录：从 core.js 的 <script src> 推导 worker.js 的绝对地址，
  // 这样独立窗口（根目录）、源码目录（web/ 下 ../src/）与打包产物（dist/web/ 下 ./src/）都能定位。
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
  let transforming = false;

  // 阈值统一由 core.js 的 LIMITS 提供（入口页与查看器同源）
  const TX_MAX_BYTES = LIMITS.TX_MAX_BYTES;
  const TX_MAIN_MAX_BYTES = LIMITS.TX_MAIN_MAX_BYTES;
  const TX_SYNC_MAX_BYTES = LIMITS.TX_SYNC_MAX_BYTES;
  const LARGE_TEXT_LIMIT = LIMITS.LARGE_TEXT_CHARS;
  const PREVIEW_LIMIT = LIMITS.PREVIEW_LIMIT;
  const PRE_VALIDATE_MAX = LIMITS.PRE_VALIDATE_MAX;
  let pendingText = null;
  let pendingPreview = '';   // 预览态输入框当前的只读预览文本（用于兜底恢复）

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

  // ---- 宿主权限（Firefox MV3 默认把 host_permissions 当可选权限，需要用户主动授予） ----
  // Chrome 安装时已授予 <all_urls>，检测结果为 true，提示条始终隐藏；Firefox 未授权时显示提示条，
  // 用户点击后通过 permissions.request 弹出授权提示；授权状态变化（浏览器扩展面板里撤销/开启）实时同步。
  const extApi = !WEB && typeof chrome !== 'undefined' ? chrome : null;
  const permsApi = extApi && extApi.permissions ? extApi.permissions : null;
  function syncPermBox() {
    if (permBox) permBox.hidden = hostPermGranted !== false;
  }
  function refreshHostPermission() {
    if (!permsApi) return;
    try {
      permsApi.contains({ origins: ['<all_urls>'] }, (granted) => {
        const err = extApi.runtime && extApi.runtime.lastError;
        if (err) return;
        hostPermGranted = !!granted;
        syncPermBox();
      });
    } catch (e) { /* 忽略：权限 API 不可用时按已有状态运行 */ }
  }
  function initPermissions() {
    if (!permsApi || !permBox) return;
    refreshHostPermission();
    if (permBtn) {
      permBtn.addEventListener('click', () => {
        try {
          permsApi.request({ origins: ['<all_urls>'] }, (granted) => {
            const err = extApi.runtime && extApi.runtime.lastError;
            if (err) {
              setMsg(tr('perm.requestFailed', { msg: err.message || String(err) }));
              return;
            }
            hostPermGranted = !!granted;
            syncPermBox();
            if (granted) setInfo(tr('perm.granted'));
            else setMsg(tr('perm.denied'));
          });
        } catch (e) {
          setMsg(tr('perm.requestFailed', { msg: (e && e.message) || e }));
        }
      });
    }
    try {
      if (permsApi.onAdded) permsApi.onAdded.addListener(() => { refreshHostPermission(); });
      if (permsApi.onRemoved) permsApi.onRemoved.addListener(() => { refreshHostPermission(); });
    } catch (e) { /* 忽略 */ }
  }
  initPermissions();
  const resetInputState = () => {
    pendingText = null;
    pendingPreview = '';
    input.readOnly = false;
    input.classList.remove('sa-preview');
    goBtn.textContent = tr('entry.viewJson');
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
      value: text.slice(0, cut) + tr('entry.previewTail', { size: fmtSize(rest) }),
    };
  };
  const acceptLargeText = (text, sourceKey) => {
    pendingText = text;
    const pv = buildPreview(text);
    pendingPreview = pv.value;
    input.readOnly = true;   // 预览不完整，禁止在预览里编辑；要重输请点「清空」
    input.classList.add('sa-preview');
    input.value = pv.value;
    try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
    input.scrollTop = 0;
    input.scrollLeft = 0;
    const size = fmtSize(text.length);
    setInfo(tr('entry.largeInfo', {
      size, source: tr(SOURCE_KEYS[sourceKey] || 'entry.sourcePaste'),
      shown: fmtSize(pv.shown),
    }));
    goBtn.textContent = tr('entry.viewJsonWithSize', { size });
    scheduleSave();
    return pv;
  };

  // ---- 入口页文本工具：格式化 / 压缩 / 去转义 / Unicode转中文 ----
  // 直接处理输入框文本（大文本预览态则处理内存中的全文），转换结果写回输入框，
  // 用户确认后再点「查看 JSON」查看树形结构；不需要先进入查看器再展开面板。
  const byteSize = (text) => {
    try { return new Blob([text]).size; } catch (e) { return text.length; }
  };

  let txWorker = null;
  let txSeq = 0;
  const txPending = new Map();

  function disposeTxWorker() {
    if (txWorker) {
      try { txWorker.terminate(); } catch (e) { /* 忽略 */ }
      txWorker = null;
    }
    for (const p of txPending.values()) {
      clearTimeout(p.timer);
      try { p.reject(new Error(tr('entry.txCancelled'))); } catch (e) { /* 忽略 */ }
    }
    txPending.clear();
  }

  function ensureTxWorker() {
    if (txWorker) return txWorker;
    if (!workerUrl) return null;
    try {
      const w = new Worker(workerUrl);
      w.onmessage = (ev) => {
        const m = ev.data || {};
        if (m.type !== 'transform-text-result') return;
        const p = txPending.get(m.id);
        if (!p) return;
        txPending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) p.resolve({ text: m.text, ms: m.ms, loose: !!m.loose });
        else p.reject(new Error(m.message || tr('common.transformFailed')));
      };
      w.onerror = (ev) => {
        const err = new Error(tr('entry.txWorkerError', { msg: (ev && ev.message) || tr('common.unknownError') }));
        const items = Array.from(txPending.values());
        txPending.clear();
        for (const p of items) {
          clearTimeout(p.timer);
          p.reject(err);
        }
        if (txWorker === w) {
          try { w.terminate(); } catch (e) { /* 忽略 */ }
          txWorker = null;
        }
      };
      txWorker = w;
      return w;
    } catch (e) {
      return null;
    }
  }

  function transformInWorker(text, op) {
    return new Promise((resolve, reject) => {
      const w = ensureTxWorker();
      if (!w) { reject(new Error('WORKER_UNAVAILABLE')); return; }
      const id = ++txSeq;
      const timer = setTimeout(() => {
        const p = txPending.get(id);
        if (!p) return;
        txPending.delete(id);
        reject(new Error(tr('entry.txTimeout')));
        disposeTxWorker();
      }, 30000);
      txPending.set(id, { resolve, reject, timer });
      try {
        w.postMessage({ type: 'transform-text', id, op, text, locale: I18N.locale });
      } catch (e) {
        txPending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  // 返回 { text, loose }：标准 JSON 先走原生 JSON.parse，失败再尝试宽松解析
  // （Python 对象里的单引号 / None / True / False、未加引号的键、尾逗号、注释等）
  function transformSync(text, op) {
    if (!CORE) throw new Error(coreMissingMsg());
    if (op === 'format' || op === 'compact') {
      let parsed;
      try {
        parsed = CORE.parseJsonAny
          ? CORE.parseJsonAny(text)
          : { value: JSON.parse(text), loose: false };
      } catch (e) {
        throw new Error(tr('common.jsonFormatError', { msg: (e && e.message) || e }));
      }
      return { text: CORE.transformValue(parsed.value, op), loose: !!parsed.loose };
    }
    return { text: CORE.transformRawText(text, op), loose: false };
  }

  function setTransformBusy(b) {
    transforming = b;
    const disabled = b || busy;
    goBtn.disabled = disabled;
    urlBtn.disabled = disabled;
    fileBtn.disabled = disabled;
    if (clearBtn) clearBtn.disabled = disabled;
    if (copyBtn) copyBtn.disabled = disabled;
    for (const btn of toolBtns) btn.disabled = disabled;
    if (b) input.readOnly = true;
    else if (!busy) input.readOnly = pendingText != null;
  }

  function applyTransformed(text, note) {
    if (text.length > LARGE_TEXT_LIMIT) {
      const pv = acceptLargeText(text, 'transform');
      setInfo(tr('entry.txLargeInfo', { note, shown: fmtSize(pv.shown) }));
    } else {
      resetInputState();
      input.value = text;
      input.scrollTop = 0;
      input.scrollLeft = 0;
      try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
      setInfo(note);
    }
    scheduleSave();
    try { input.focus(); } catch (e) { /* 忽略 */ }
  }

  async function runTransform(op) {
    const info = TX_OPS[op];
    if (!info || transforming || busy) return;
    const raw = pendingText != null ? pendingText : input.value;
    if (!raw.trim()) {
      setMsg(tr('entry.emptyTransform'));
      input.focus();
      return;
    }
    const inBytes = byteSize(raw);
    if (inBytes > TX_MAX_BYTES) {
      setMsg(tr('entry.tooLargeTransform', { size: fmtSize(inBytes) }));
      return;
    }
    setTransformBusy(true);
    setInfo(tr('tool.progress.' + op));
    const t0 = performance.now();
    try {
      let result = null;
      let ms = 0;
      let loose = false;
      if (inBytes <= TX_SYNC_MAX_BYTES) {
        // 小文本让出一帧，确保"正在…"提示与按钮禁用状态先渲染；同步转换本身只有几毫秒
        await new Promise((resolve) => setTimeout(resolve, 0));
        const r = transformSync(raw, op);
        result = r.text;
        loose = r.loose;
        ms = performance.now() - t0;
      } else {
        let workerErr = null;
        try {
          const r = await transformInWorker(raw, op);
          result = r.text;
          loose = !!r.loose;
          ms = r.ms;
        } catch (e) {
          workerErr = e;
        }
        if (result == null) {
          if (inBytes > TX_MAIN_MAX_BYTES) {
            const wm = (workerErr && workerErr.message) || '';
            throw new Error(wm === 'WORKER_UNAVAILABLE'
              ? tr('entry.noWorker1MB')
              : (wm || tr('common.transformFailed')));
          }
          // Worker 不可用或出错：1 MB 以内退回主线程，避免功能不可用
          await new Promise((resolve) => setTimeout(resolve, 0));
          const r = transformSync(raw, op);
          result = r.text;
          loose = r.loose;
          ms = performance.now() - t0;
        }
      }
      if (typeof result !== 'string') throw new Error(tr('entry.txNoResult', { label: info.label }));
      const outBytes = byteSize(result);
      const note = tr('entry.txDone', {
        label: info.label, inSize: fmtSize(inBytes), outSize: fmtSize(outBytes),
        ms: Math.max(0, Math.round(ms)), loose: loose ? tr('entry.txDoneLoose') : '',
      });
      applyTransformed(result, note);
    } catch (e) {
      setMsg(String((e && e.message) || e));
    } finally {
      setTransformBusy(false);
    }
  }

  const setBusy = (b, label) => {
    busy = b;
    const disabled = b || transforming;
    goBtn.disabled = disabled;
    urlBtn.disabled = disabled;
    fileBtn.disabled = disabled;
    if (clearBtn) clearBtn.disabled = disabled;
    if (copyBtn) copyBtn.disabled = disabled;
    for (const btn of toolBtns) btn.disabled = disabled;
    goBtn.textContent = b ? (label || tr('common.processing'))
      : (pendingText != null
        ? tr('entry.viewJsonWithSize', { size: fmtSize(pendingText.length) })
        : tr('entry.viewJson'));
  };

  // ---- 入口页一键复制：把当前全文写入剪贴板（只读预览态取内存中的完整原文，而非截断预览）----
  let copying = false;
  let copyFlashTimer = 0;
  function resetCopyFlash() {
    if (copyFlashTimer) { clearTimeout(copyFlashTimer); copyFlashTimer = 0; }
    if (copyBtn && !copying) copyBtn.textContent = tr('common.copy');
  }
  function flashCopied() {
    if (!copyBtn) return;
    if (copyFlashTimer) clearTimeout(copyFlashTimer);
    copyBtn.textContent = tr('common.copied');
    copyFlashTimer = setTimeout(() => {
      copyFlashTimer = 0;
      if (copyBtn) copyBtn.textContent = tr('common.copy');
    }, 1400);
  }
  // 非安全上下文（如 http 站点）没有 navigator.clipboard，退回临时 textarea + execCommand
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    let ok = false;
    try {
      ta.focus();
      ta.select();
      ok = document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
    if (!ok) throw new Error(tr('common.clipboardDenied'));
  }
  async function copyCurrentText() {
    if (copying || busy || transforming) return;
    const full = pendingText != null;
    const raw = full ? pendingText : input.value;
    if (!raw || !raw.trim()) {
      setMsg(tr('entry.copyEmpty'));
      input.focus();
      return;
    }
    copying = true;
    if (copyBtn) copyBtn.disabled = true;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(raw);
        } catch (e) {
          fallbackCopy(raw);
        }
      } else {
        fallbackCopy(raw);
      }
      setInfo(tr('entry.copyDone', {
        size: fmtSize(raw.length), full: full ? tr('entry.copyDoneFull') : '',
      }));
      flashCopied();
    } catch (e) {
      setMsg(tr('entry.copyFailed', { msg: (e && e.message) || e }));
    } finally {
      copying = false;
      if (copyBtn) copyBtn.disabled = busy || transforming;
    }
  }

  function clearAll() {
    if (busy || transforming) return;
    resetCopyFlash();
    resetInputState();
    input.value = '';
    clearStoredText();
    input.focus();
  }

  // ---- 查看器「返回输入」：恢复入口页 DOM 与输入状态 ----
  // 查看器挂载时会清空 body（入口页节点被移出文档但仍在内存中，事件监听与引用都保留），
  // 返回时把这些节点按原顺序挂回 body，并把查看器里的当前全文写回输入框（大文本仍走只读预览）。
  let savedNodes = null;
  function captureEntryDom() {
    if (!savedNodes) savedNodes = Array.from(document.body.childNodes);
  }
  function restoreEntryDom() {
    if (!savedNodes) return;
    const nodes = savedNodes;
    savedNodes = null;
    for (const n of nodes) document.body.appendChild(n);
  }
  function onViewerBack(viewedText) {
    disposeTxWorker();
    restoreEntryDom();
    busy = false;
    transforming = false;
    goBtn.disabled = false;
    urlBtn.disabled = false;
    fileBtn.disabled = false;
    if (clearBtn) clearBtn.disabled = false;
    if (copyBtn) copyBtn.disabled = false;
    resetCopyFlash();
    for (const btn of toolBtns) btn.disabled = false;
    const raw = String(viewedText == null ? '' : viewedText).replace(/^\uFEFF/, '');
    if (raw.length > LARGE_TEXT_LIMIT) {
      pendingText = raw;
      const pv = buildPreview(raw);
      pendingPreview = pv.value;
      input.readOnly = true;
      input.classList.add('sa-preview');
      input.value = pv.value;
      try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
      input.scrollTop = 0;
      input.scrollLeft = 0;
      goBtn.textContent = tr('entry.viewJsonWithSize', { size: fmtSize(raw.length) });
      setInfo(tr('entry.backLargeInfo', { size: fmtSize(raw.length), shown: fmtSize(pv.shown) }));
    } else {
      resetInputState();
      input.value = raw;
      input.scrollTop = 0;
      input.scrollLeft = 0;
      try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
      setMsg('');
    }
    persistNow(raw);
    try { input.focus(); } catch (e) { /* 忽略 */ }
  }

  // 中小文本先在入口页校验语法，格式错误时留在输入页可直接修改（避免挂载后原始文本页只读）；
  // 大文本不重复解析，直接交给 Worker（解析失败会在 viewer 的原始文本页提示）。
  function mountViewer(text, label, opts) {
    const V = window.__ICY_VIEWER__;
    if (!V || !V.mount) { setMsg(viewerMissingMsg()); return false; }
    disposeTxWorker();
    captureEntryDom();
    const mountOpts = Object.assign({
      standalone: true, web: WEB, workerUrl, onBack: onViewerBack,
    }, opts || {});
    // 网页版：查看器里修改 / 撤销 / 重新载入文档后，把最新全文写回本地记住的内容
    if (persist) mountOpts.onDocChange = (latest) => { persistNow(latest); };
    V.mount(text, label || modeLabel(), mountOpts);
    persistNow(text);   // 记住本次查看的内容（网页版；独立窗口为空操作）
    return true;
  }

  // 中小文本先在入口页校验语法，格式错误时留在输入页可直接修改（避免挂载后原始文本页只读）；
  // 大文本不重复解析，直接交给 Worker（解析失败会在 viewer 的原始文本页提示）。
  // 标准 JSON 始终先走原生 JSON.parse 快路径；失败后才在 256KB 以内同步尝试宽松解析
  // （Python 对象 / JS 对象字面量等）；更大的非标准文本直接交给 Worker，避免主线程同步扫描。
  function mountViewerOrReport(text, label, opts) {
    try {
      return mountViewer(text, label, opts);
    } catch (e) {
      setMsg(tr('entry.openFailed', { msg: (e && e.message) || e }));
      return false;
    }
  }

  function mountText(raw, label) {
    const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
    if (!text.trim()) { setMsg(tr('entry.emptyView')); return false; }
    if (text.length <= PRE_VALIDATE_MAX) {
      const canLoose = !!(CORE && CORE.parseJsonAny);
      const syncLoose = canLoose && text.length <= TX_SYNC_MAX_BYTES;
      let valid = false;
      let parseErr = null;
      try {
        JSON.parse(text);
        valid = true;
      } catch (e) {
        parseErr = new Error(tr('common.jsonFormatError', { msg: (e && e.message) || e }));
      }
      if (!valid && syncLoose) {
        try {
          CORE.parseJsonAny(text);
          valid = true;
        } catch (e) {
          parseErr = new Error(tr('common.jsonFormatError', { msg: (e && e.message) || e }));
        }
      }
      if (!valid) {
        // 粘贴的是被转义的 JSON（如 {\"a\":1} 或 "{\"a\":1}"）时，自动去转义并校验；
        // 只有去转义后确实是合法 JSON（小文本也允许宽松格式）才自动挂载，普通语法错误仍留在入口页方便修改。
        if (CORE && CORE.transformRawText && text.indexOf('\\') !== -1) {
          let fixed = null;
          try {
            fixed = CORE.transformRawText(text, 'unescape');
            if (syncLoose) CORE.parseJsonAny(fixed);
            else JSON.parse(fixed);
          } catch (e2) { fixed = null; }
          if (fixed != null) return mountViewerOrReport(fixed, label, { autoUnescaped: true });
        }
        // 超过同步宽松校验上限：可能是 Python 对象等非标准格式，交给 Worker 尝试；
        // 若确实是错误文本，会在查看器原始文本视图里显示带定位的错误（可返回入口继续修改）。
        if (canLoose && text.length > TX_SYNC_MAX_BYTES) {
          return mountViewerOrReport(text, label);
        }
        const msg = (parseErr && parseErr.message) || String(parseErr || '');
        setMsg(msg);
        return false;
      }
    }
    return mountViewerOrReport(text, label);
  }

  function viewFromTextarea() {
    if (busy || transforming) return;
    setMsg('');
    const raw = pendingText != null ? pendingText : input.value;
    if (mountText(raw, tr('entry.labelPasted'))) { pendingText = null; pendingPreview = ''; }
  }

  function readFile(file) {
    if (!file || busy || transforming) return;
    clearPending();
    setMsg('');
    setBusy(true, tr('entry.readingFile'));
    const reader = new FileReader();
    reader.onload = () => {
      setBusy(false);
      mountText(String(reader.result || ''), file.name || tr('entry.labelLocalFile'));
    };
    reader.onerror = () => {
      setBusy(false);
      setMsg(tr('entry.readFileFailed', { msg: (reader.error && reader.error.message) || tr('common.unknownError') }));
    };
    reader.readAsText(file);
  }

  function loadUrl() {
    if (busy || transforming) return;
    const raw = urlInput.value.trim();
    if (!raw) { setMsg(tr('entry.pleaseEnterUrl')); urlInput.focus(); return; }
    let u;
    try { u = new URL(raw); } catch (e) { setMsg(tr('entry.invalidUrl')); return; }
    if (!/^https?:$/.test(u.protocol)) {
      setMsg(tr('entry.onlyHttp'));
      return;
    }
    if (location.protocol === 'https:' && u.protocol === 'http:') {
      setMsg(tr('entry.httpsNoHttp'));
      return;
    }
    if (hostPermGranted === false) {
      setMsg(tr('entry.urlNeedPermission'));
      if (permBtn) { try { permBtn.focus(); } catch (e) { /* 忽略 */ } }
      return;
    }
    setMsg('');
    clearPending();
    setBusy(true, tr('entry.loadingUrl'));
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
        const looksJson = c === '{' || c === '[' || c === '"' || c === "'" ||
          /^(-?\d|true\b|false\b|null\b|None\b|True\b|False\b)/.test(t);
        if (!looksJson) {
          setMsg(tr('entry.notJsonContent'));
          return;
        }
        mountText(text, u.href);
      })
      .catch((e) => {
        setBusy(false);
        const m = String((e && e.message) || e);
        setMsg(tr('entry.urlLoadFailed', { msg: m, hint: urlFailHint(m) }));
      });
  }

  goBtn.addEventListener('click', viewFromTextarea);
  if (clearBtn) clearBtn.addEventListener('click', clearAll);
  if (copyBtn) copyBtn.addEventListener('click', copyCurrentText);
  for (const [id, op] of TOOL_BINDINGS) {
    const btn = byId(id);
    if (btn) btn.addEventListener('click', () => { runTransform(op); });
  }
  fileBtn.addEventListener('click', () => { if (!busy && !transforming) fileInput.click(); });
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
    if (busy || transforming) return;
    const cd = e.clipboardData;
    if (!cd) return;
    let text = '';
    try { text = cd.getData('text/plain') || ''; } catch (err) { return; }
    if (text.length > LARGE_TEXT_LIMIT) { e.preventDefault(); acceptLargeText(text, 'paste'); return; }
    if (pendingText != null) {
      // 预览态下粘贴小文本：替换整段预览，避免小文本插进只读预览里
      e.preventDefault();
      resetInputState();
      input.value = text;
      try { input.setSelectionRange(text.length, text.length); } catch (err) { /* 忽略 */ }
      input.scrollTop = 0;
      scheduleSave();
      return;
    }
    setMsg('');
  });

  // 用户手工输入或粘贴小文本时，丢弃之前的提示与状态；
  // 同时兜底：若有粘贴路径没被上方 paste 拦截（如中键粘贴 / 自动填充 / 撤销），
  // 文本落入输入框后立刻转为「内存 + 64 KB 预览」，避免后续滚动与编辑持续卡顿。
  input.addEventListener('input', () => {
    if (input.value.length > LARGE_TEXT_LIMIT) { acceptLargeText(input.value, 'paste'); return; }
    if (pendingText != null) {
      // 预览态只读输入框仍收到 input（如自动填充 / 撤销 / 脚本赋值）：不能把截断预览当成完整内容，
      // 保留内存中的 pendingText 并恢复只读预览，避免全文被静默丢弃；要重输请点「清空」或粘贴新文本
      if (input.value !== pendingPreview) {
        input.value = pendingPreview;
        try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
        input.scrollTop = 0;
        input.scrollLeft = 0;
      }
      return;
    }
    scheduleSave();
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
    if (busy || transforming) return;
    const dt = e.dataTransfer;
    if (!dt) return;
    const f = dt.files && dt.files[0];
    if (f) { readFile(f); return; }
    const t = dt.getData('text/plain');
    if (t && t.trim()) {
      if (t.length > LARGE_TEXT_LIMIT) {
        acceptLargeText(t, 'drop');
        input.focus();
        input.scrollTop = 0;
        return;
      }
      clearPending();
      input.value = t;
      input.focus();
      scheduleSave();
      setMsg(tr('entry.droppedText'));
    }
  });

  // ---- 帮助弹层：收纳原本放在页脚的长段提示，并集中列出输入页 / 查看器快捷键 ----
  // 内容随入口模式（网页版 / 独立窗口）区分；弹层由脚本创建，随 body 一起在进入查看器时保留、返回时恢复。
  const HELP_TIPS = (WEB ? [
    'help.tipWebWorker',
    'help.tipLoose',
    'help.tipWebSave',
    'help.tipLocal',
    'help.tipCors',
  ] : [
    'help.tipStandaloneWorker',
    'help.tipLoose',
    'help.tipStandaloneNoSave',
    'help.tipStandaloneMulti',
  ]).map((k) => tr(k));
  const HELP_KEY_GROUPS = [
    {
      title: tr('help.groupEntry'),
      rows: [
        ['<kbd>Ctrl</kbd> / <kbd>⌘</kbd> + <kbd>Enter</kbd>', tr('help.k.viewJson')],
        ['<kbd>Enter</kbd>' + tr('help.inUrlField'), tr('help.k.loadUrl')],
      ],
    },
    {
      title: tr('help.groupViewer'),
      rows: [
        ['<kbd>/</kbd>', tr('help.k.focusSearch')],
        ['<kbd>Enter</kbd> / <kbd>Shift</kbd> + <kbd>Enter</kbd>', tr('help.k.prevNext')],
        ['<kbd>↑</kbd> / <kbd>↓</kbd>', tr('help.k.move')],
        ['<kbd>←</kbd> / <kbd>→</kbd>', tr('help.k.leftRight')],
        ['<kbd>Enter</kbd> / <kbd>Space</kbd>', tr('help.k.toggle')],
        ['<kbd>Home</kbd> / <kbd>End</kbd>', tr('help.k.homeEnd')],
        ['<kbd>PageUp</kbd> / <kbd>PageDown</kbd>', tr('help.k.page')],
        ['<kbd>Alt</kbd> + <kbd>←</kbd>', tr('help.k.backEntry')],
        ['<kbd>?</kbd>', tr('help.k.helpEntry')],
        ['<kbd>Esc</kbd>', tr('help.k.esc')],
      ],
    },
  ];

  function initHelp() {
    const btn = byId('sa-help');
    if (!btn) return;
    const overlay = document.createElement('div');
    overlay.className = 'sa-help-overlay';
    overlay.id = 'sa-help-overlay';
    const tipsHtml = HELP_TIPS.map((t) => `<li>${t}</li>`).join('');
    const keysHtml = HELP_KEY_GROUPS.map((g) => `
      <section class="sa-help-sec">
        <h3>${g.title}</h3>
        <ul class="sa-help-keys">
          ${g.rows.map(([k, d]) => `<li><span class="sa-keys">${k}</span><span class="sa-key-desc">${d}</span></li>`).join('')}
        </ul>
      </section>`).join('');
    overlay.innerHTML = `
      <div class="sa-help" id="sa-help-box" role="dialog" aria-modal="true" aria-labelledby="sa-help-title">
        <div class="sa-help-head">
          <h2 id="sa-help-title">${tr('help.dialogTitle')}</h2>
          <button type="button" class="sa-help-close" id="sa-help-close" title="${tr('help.closeEsc')}" aria-label="${tr('help.close')}">✕</button>
        </div>
        <div class="sa-help-body">
          <section class="sa-help-sec">
            <h3>${tr('help.tipsTitle')}</h3>
            <ul class="sa-help-tips">${tipsHtml}</ul>
          </section>
          ${keysHtml}
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const box = overlay.querySelector('#sa-help-box');
    const closeBtn = overlay.querySelector('#sa-help-close');
    const bodyEl = overlay.querySelector('.sa-help-body');
    let lastFocus = null;
    const isOpen = () => overlay.classList.contains('show');
    const open = () => {
      if (isOpen()) return;
      lastFocus = btn;   // 弹层只由帮助按钮打开：关闭后焦点回到按钮
      overlay.classList.add('show');
      btn.setAttribute('aria-expanded', 'true');
      if (bodyEl) bodyEl.scrollTop = 0;
      try { closeBtn.focus(); } catch (e) { /* 忽略 */ }
    };
    const close = () => {
      if (!isOpen()) return;
      overlay.classList.remove('show');
      btn.setAttribute('aria-expanded', 'false');
      const back = lastFocus && lastFocus.isConnected && typeof lastFocus.focus === 'function'
        ? lastFocus : btn;
      lastFocus = null;
      try { back.focus(); } catch (e) { /* 忽略 */ }
    };
    btn.addEventListener('click', open);
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', (e) => {
      if (!isOpen()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (e.key !== 'Tab') return;
      // 焦点循环留在弹层内，避免 Tab 跑到背景页面
      const items = Array.prototype.filter.call(
        box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        (el) => !el.disabled && el.offsetParent !== null
      );
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      const cur = document.activeElement;
      if (!box.contains(cur)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && cur === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && cur === last) {
        e.preventDefault();
        first.focus();
      }
    });
  }
  initHelp();

  // ---- 网页版：本地记住上次的文本（仅 web/index.html 启用，扩展独立窗口不保存）----
  // 存在浏览器本机 IndexedDB 的单条记录里（容量远大于 localStorage）；不可用或失败时退回 localStorage。
  // 数据只留在本机浏览器、不会上传；点「清空」、清空输入框或文本超过上限时删除记录。
  const STORE_DB = 'icy-json-handle';
  const STORE_STORE = 'kv';
  const STORE_KEY = 'lastText';
  const STORE_LS_KEY = 'icy.lastText';
  const STORE_MAX_CHARS = 32 * 1024 * 1024;     // 超过 32M 字符不保存（避免一次写入过大）
  const STORE_LS_MAX_CHARS = 2 * 1024 * 1024;   // localStorage 约 5 MB 上限的安全值

  let persist = null;
  let lastSaved = null;     // 最近一次写入存储的内容；null 表示尚未确定（恢复读取完成前）
  let storeLoaded = false;
  let userTouched = false;  // 恢复读取完成前用户已操作过输入框，不再回填旧内容
  let saveTimer = 0;
  if (WEB) persist = createPersist();

  function createPersist() {
    let dbPromise = null;
    const lsRead = () => {
      try { const v = localStorage.getItem(STORE_LS_KEY); return typeof v === 'string' && v ? v : null; } catch (e) { return null; }
    };
    const lsRemove = () => { try { localStorage.removeItem(STORE_LS_KEY); } catch (e) { /* 忽略 */ } };
    const lsWrite = (text) => {
      try {
        if (text.length > STORE_LS_MAX_CHARS) { lsRemove(); return; }
        localStorage.setItem(STORE_LS_KEY, text);
      } catch (e) { lsRemove(); }   // 配额不足等：清掉旧值，避免恢复出过期内容
    };
    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (db) => { if (!settled) { settled = true; resolve(db || null); } };
        if (typeof indexedDB === 'undefined') { finish(null); return; }
        try {
          const req = indexedDB.open(STORE_DB, 1);
          req.onupgradeneeded = () => { try { req.result.createObjectStore(STORE_STORE); } catch (e) { /* 已存在 */ } };
          req.onsuccess = () => finish(req.result);
          req.onerror = () => finish(null);
          req.onblocked = () => finish(null);
          setTimeout(() => finish(null), 3000);   // 打开受阻时退回 localStorage，不阻塞入口页
        } catch (e) { finish(null); }
      });
      return dbPromise;
    }
    function load() {
      return openDb().then((db) => {
        if (!db) return lsRead();
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_STORE, 'readonly');
            let val = null;
            tx.objectStore(STORE_STORE).get(STORE_KEY).onsuccess = (ev) => { val = ev.target.result; };
            tx.oncomplete = () => resolve(typeof val === 'string' && val ? val : null);
            tx.onerror = () => resolve(lsRead());
            tx.onabort = () => resolve(lsRead());
          } catch (e) { resolve(lsRead()); }
        });
      });
    }
    function save(text) {
      return openDb().then((db) => {
        if (!db) { lsWrite(text); return; }
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_STORE, 'readwrite');
            tx.objectStore(STORE_STORE).put(text, STORE_KEY);
            tx.oncomplete = () => { lsRemove(); resolve(); };
            tx.onerror = tx.onabort = () => { lsWrite(text); resolve(); };
          } catch (e) { lsWrite(text); resolve(); }
        });
      });
    }
    function clear() {
      lsRemove();
      return openDb().then((db) => {
        if (!db) return;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_STORE, 'readwrite');
            tx.objectStore(STORE_STORE).delete(STORE_KEY);
            tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
          } catch (e) { resolve(); }
        });
      });
    }
    return { load, save, clear };
  }

  const currentText = () => (pendingText != null ? pendingText : input.value);

  // 立即写入（文本没变则不写）：空文本删除记录；超过上限也删除，避免下次恢复出更早的旧内容
  function persistNow(text) {
    if (!persist) return;
    const t = String(text == null ? '' : text);
    if (t === lastSaved) return;
    if (!t) {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
      if (!storeLoaded) return;   // 恢复读取尚未结束，别把本机保存的内容清掉
      lastSaved = '';
      persist.clear();
      return;
    }
    if (t.length > STORE_MAX_CHARS) {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
      lastSaved = '';
      persist.clear();
      return;
    }
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
    lastSaved = t;
    persist.save(t);
  }

  // 用户在输入框里打字 / 粘贴：防抖后保存当前全文（只读预览态取内存里的完整文本）
  function scheduleSave() {
    if (!persist) return;
    userTouched = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      persistNow(currentText());
    }, 500);
  }

  // 用户主动清空：无论恢复读取是否完成，都以清空为准
  function clearStoredText() {
    if (!persist) return;
    storeLoaded = true;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
    lastSaved = '';
    persist.clear();
  }

  // 把上次保存的文本填回入口页（不自动进入查看器；大文本仍为只读预览 + 内存全文）
  function restoreText(text) {
    if (text.length > LARGE_TEXT_LIMIT) {
      pendingText = text;
      const pv = buildPreview(text);
      pendingPreview = pv.value;
      input.readOnly = true;
      input.classList.add('sa-preview');
      input.value = pv.value;
      try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
      input.scrollTop = 0;
      input.scrollLeft = 0;
      goBtn.textContent = tr('entry.viewJsonWithSize', { size: fmtSize(text.length) });
      setInfo(tr('entry.restoredLarge', { size: fmtSize(text.length), shown: fmtSize(pv.shown) }));
    } else {
      resetInputState();
      input.value = text;
      input.scrollTop = 0;
      input.scrollLeft = 0;
      try { input.setSelectionRange(0, 0); } catch (e) { /* 忽略 */ }
      setInfo(tr('entry.restored', { size: fmtSize(text.length) }));
    }
  }

  function initPersist() {
    if (!persist) return;
    persist.load().then((text) => {
      storeLoaded = true;
      if (text && lastSaved == null && !userTouched) {
        // 读取完成前用户已经开始操作（输入 / 加载 / 查看 / 清空）：不覆盖
        if (savedNodes || busy || transforming || input.value || pendingText != null) return;
        restoreText(text);
        lastSaved = text;
        return;
      }
      if (!text && lastSaved == null) lastSaved = '';
      // 读取期间用户已操作过且还没写入（如刚把输入框删空）：按当前内容补写一次，避免恢复出过期记录
      if (userTouched && lastSaved == null) persistNow(currentText());
    }, () => {
      storeLoaded = true;
      if (lastSaved == null) lastSaved = '';
    });
  }

  // 页面隐藏 / 关闭前把还没到防抖时间的输入落盘（查看器接管期间由 onDocChange 即时保存，不在此覆盖）
  function flushEntrySave() {
    if (!persist) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
    if (savedNodes || !input.isConnected) return;
    persistNow(currentText());
  }
  window.addEventListener('pagehide', flushEntrySave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushEntrySave();
  });

  initPersist();

  // 打开窗口/页面后直接聚焦输入框，便于粘贴
  input.focus();
})();
