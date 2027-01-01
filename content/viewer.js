// viewer.js — JSON-handle 风格 UI + 虚拟滚动内核。
// 交互对齐 JSON-handle：
//   · 点击节点 → 选中（.cur 蓝底白字）+ 右侧面板显示 Path / Key / Value
//   · 悬停节点 → 底部 #pathTips 显示该节点路径
//   · 点击箭头 / 双击行 → 折叠/展开；面板按钮 定位当前 / 折叠当前 / 展开当前 / 折叠全部 / 展开全部
//   · 面板支持"修改"节点值 + 撤销/前进
//   · 开关：显示值 / 显示数组长度 / 图标 / 文件夹风格
// 性能内核不变：Worker/后台解析 + 扁平行模型 + 虚拟滚动（只渲染视口 ±BUFFER 行）。
(() => {
  'use strict';
  if (window.__ICY_VIEWER__) return;

  const ROW_H = 28;      // 行高（20px 文本行 + 上下各 4px 选中内边距）
  const BUFFER = 30;     // 视口上下额外渲染行数
  const RAW_ROW_H = 20;  // 原始文本视图行高（与 .icy-rawrow 保持一致）
  const RAW_CHUNK = 240; // 原始文本单行最多渲染字符数：超长行切成多段虚拟行，避免单行排版卡顿
  const INDENT_W = 20;   // 每层缩进宽度（与 viewer.css 的 .icy-g 保持一致）
  const K_KV = 0, K_OPEN_OBJ = 1, K_OPEN_ARR = 2, K_CLOSE = 3, K_EMPTY = 4;

  // 大文本 / 文本工具阈值统一取自 core.js（与入口页共用同一份定义）
  const LIMITS = window.__ICY_CORE__ && window.__ICY_CORE__.LIMITS;
  if (!LIMITS) throw new Error('[Icy JSON] src/core.js 需先于 content/viewer.js 加载');
  const I18N = window.__ICY_I18N__;
  if (!I18N) throw new Error('[Icy JSON] src/i18n.js 需先于 content/viewer.js 加载');
  const tr = (k, vars) => I18N.t(k, vars);
  const TX_MAX_BYTES = LIMITS.TX_MAX_BYTES;
  const TX_MAIN_MAX_BYTES = LIMITS.TX_MAIN_MAX_BYTES;
  const TX_PREVIEW_CHARS = LIMITS.TX_PREVIEW_CHARS;
  const PANEL_VALUE_PREVIEW = LIMITS.PANEL_VALUE_PREVIEW;
  const TX_OPS = {
    format: { label: tr('tool.format'), file: 'pretty' },
    compact: { label: tr('tool.compact'), file: 'compact' },
    unescape: { label: tr('tool.unescape'), file: 'unescaped', raw: true },
    unicode: { label: tr('tool.unicode'), file: 'unicode', raw: true },
  };

  const st = {
    mounted: false, worker: null, rawText: '', url: '', channel: null,
    total: 0, kinds: null, indents: null, keys: null, previews: null,
    close: null, parent: null, counts: null, depth: 0, parseMs: 0,
    collapsed: new Set(),
    isLast: null,              // Uint8Array：是否为父容器最后一个子节点（树形线用）
    visible: null,            // Int32Array：渲染行号 → 模型行号
    lineRefs: null,           // 主线程通道：行号 → 节点引用（取值 O(1)）
    rootValue: null,          // 主线程通道的解析结果（用于"修改"）
    bgTried: false,
    standalone: false,        // 独立窗口（扩展页面）模式：直接同源 Worker，不走 background 兜底
    web: false,               // 网页版模式（非扩展环境）：同独立窗口直连 Worker，但在错误提示中给出静态部署说明
    workerUrl: '',            // 独立窗口 / 网页版的同源 Worker 地址（网页版由入口脚本传入）
    root: null, body: null, spacer: null, panel: null, pathTips: null, toastEl: null,
    pathEl: null, keyEl: null, valueEl: null, linkEl: null, msgEl: null,
    countEl: null, statsEl: null, rawBtn: null, searchInput: null,
    undoBtn: null, redoBtn: null,
    toolBtns: null,
    transforming: false, autoUnescaped: false, txToken: 0,
    tx: null, txOverlay: null, txTitle: null, txMeta: null, txPreview: null,
    txMore: null, txMsg: null, txClose: null, txCopy: null, txDownload: null, txApply: null,
    helpOverlay: null, helpClose: null, helpBtn: null, helpReturn: null,
    lastStart: -1, lastEnd: -1,
    selLine: -1, selParts: [], selFlags: [], selValueText: '',
    valueState: 'idle',       // idle | loading | ready | truncated | error
    busy: false,              // 正在提交一次"修改"，期间禁止再次提交
    dirty: false,             // rawText 落后于当前文档（仅主线程通道修改后会置位；Worker/后台随 replace 回传全文同步）
    backBusy: false, rawBusy: false, textPromise: null,
    rawBytes: -1,
    opts: { showValue: true, showArrLeng: true, showIco: false, folderIco: false },
    search: { q: '', lineMatches: [], rows: [], matchSet: null, idx: -1, curRow: -1, curLine: -1, pendingId: 0 },
    history: [], hIndex: -1,
    pending: new Map(), reqSeq: 0, reselectParts: null,
    rawMode: false, parseFailed: false, looseParsed: false, panelMin: true,   // 面板默认收起（刷新后保持收起，节省横向空间）
    rawRows: null, rawRowCount: 0,   // 原始文本视图虚拟行索引：rawRows[2r]=起始偏移，rawRows[2r+1]=结束偏移
    // 入口页（网页版 / 独立窗口）点「查看 JSON」时传入 onBack：查看器顶部显示返回条，可退回入口页继续编辑
    onBack: null, prevTitle: '', evAbort: null, searchDebTimer: 0, backBar: null,
    // 网页版入口页传入 onDocChange：文档因「修改 / 撤销 / 前进 / 重新载入」变化时回传最新全文，用于本地记住上次内容
    onDocChange: null, docChangeTimer: 0,
  };

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);

  window.__ICY_VIEWER__ = { mount, back: backToEntry };

  // opts.standalone：独立窗口（standalone.html）以扩展页面身份运行 viewer
  // opts.web / opts.workerUrl：网页版入口页（web/index.html）运行 viewer，直接加载同源 Worker
  // opts.onBack：入口页传入的返回回调（viewer 销毁后调用，参数为当前文档全文）；提供时顶部显示「返回输入」条
  function mount(text, url, opts) {
    if (st.mounted) return;
    st.mounted = true;
    st.standalone = !!(opts && opts.standalone);
    st.web = !!(opts && opts.web);
    st.workerUrl = (opts && opts.workerUrl) || '';
    st.autoUnescaped = !!(opts && opts.autoUnescaped);
    st.looseParsed = false;
    st.onBack = (opts && typeof opts.onBack === 'function') ? opts.onBack : null;
    st.onDocChange = (opts && typeof opts.onDocChange === 'function') ? opts.onDocChange : null;
    st.prevTitle = document.title;
    st.rawText = String(text == null ? '' : text);
    st.url = url || '';
    st.rawBytes = -1;
    st.dirty = false; st.backBusy = false; st.rawBusy = false; st.textPromise = null;
    buildDom();
    startWorker();
  }

  // 返回入口页：先彻底销毁查看器（Worker / 监听 / 定时器 / DOM），再回调入口页恢复输入界面
  function backToEntry() {
    if (!st.mounted || typeof st.onBack !== 'function' || st.backBusy) return;
    if (st.busy) { showMsg(tr('viewer.modSavingWait')); return; }
    const cb = st.onBack;
    const finish = (text) => {
      if (!st.mounted) return;
      teardownViewer();
      try { cb(text); } catch (e) { icyLog('返回输入页回调失败:', (e && e.message) || e); }
    };
    if (!st.dirty) { finish(st.rawText); return; }
    // 查看器里修改过节点：先取回当前文档全文，否则返回输入页会丢掉修改
    st.backBusy = true;
    showMsg(tr('viewer.syncingDoc'));
    syncRawText().then(
      (text) => { st.backBusy = false; finish(text); },
      (e) => {
        st.backBusy = false;
        if (st.mounted) showMsg(tr('viewer.backFailed', { msg: (e && e.message) || e }));
      }
    );
  }

  function teardownViewer() {
    st.mounted = false;
    clearTimeout(st.searchDebTimer); st.searchDebTimer = 0;
    clearTimeout(st.docChangeTimer); st.docChangeTimer = 0;
    clearTimeout(st.msgTimer); st.msgTimer = 0;
    clearTimeout(st.toastTimer); st.toastTimer = 0;
    for (const t of flashTimers.values()) clearTimeout(t);
    flashTimers.clear();
    if (st.txCopy && st.txCopy._timer) { clearTimeout(st.txCopy._timer); st.txCopy._timer = 0; }
    if (st.evAbort) {
      try { st.evAbort.abort(); } catch (e) { /* 忽略 */ }
      st.evAbort = null;
    }
    if (st.worker) {
      try { st.worker.onmessage = null; st.worker.onerror = null; st.worker.terminate(); } catch (e) { /* 忽略 */ }
      st.worker = null;
    }
    st.pending.clear();
    const root = document.getElementById('icy-root');
    if (root) root.remove();
    if (measureEl) { try { measureEl.remove(); } catch (e) { /* 忽略 */ } measureEl = null; }

    // 复位状态：同一个 viewer 实例可在返回入口页后再次 mount
    st.rawText = ''; st.url = ''; st.channel = null;
    st.total = 0; st.depth = 0; st.parseMs = 0;
    st.kinds = null; st.indents = null; st.keys = null; st.previews = null;
    st.close = null; st.parent = null; st.counts = null;
    st.collapsed = new Set();
    st.isLast = null; st.visible = null; st.lineRefs = null; st.rootValue = null;
    st.bgTried = false; st.workerUrl = ''; st.standalone = false; st.web = false;
    st.autoUnescaped = false; st.transforming = false; st.txToken++;
    st.rawBytes = -1; st.rawMode = false; st.parseFailed = false; st.looseParsed = false; st.panelMin = true;
    st.rawRows = null; st.rawRowCount = 0;
    st.opts = { showValue: true, showArrLeng: true, showIco: false, folderIco: false };
    st.lastStart = -1; st.lastEnd = -1;
    st.selLine = -1; st.selParts = []; st.selFlags = []; st.selValueText = '';
    st.valueState = 'idle'; st.busy = false;
    st.dirty = false; st.backBusy = false; st.rawBusy = false; st.textPromise = null;
    st.search = { q: '', lineMatches: [], rows: [], matchSet: null, idx: -1, curRow: -1, curLine: -1, pendingId: 0 };
    st.history = []; st.hIndex = -1;
    st.reqSeq = 0; st.reselectParts = null;
    st.tx = null; st.txOverlay = null; st.txTitle = null; st.txMeta = null;
    st.txPreview = null; st.txMore = null; st.txMsg = null; st.txClose = null;
    st.txCopy = null; st.txDownload = null; st.txApply = null;
    st.helpOverlay = null; st.helpClose = null; st.helpBtn = null; st.helpReturn = null;
    st.root = null; st.body = null; st.spacer = null; st.panel = null;
    st.pathTips = null; st.toastEl = null; st.pathEl = null; st.keyEl = null;
    st.valueEl = null; st.linkEl = null; st.msgEl = null; st.countEl = null;
    st.statsEl = null; st.rawBtn = null; st.searchInput = null; st.undoBtn = null;
    st.redoBtn = null; st.toolBtns = null; st.backBar = null;
    st.onBack = null;
    st.onDocChange = null;
    document.title = st.prevTitle || 'Icy JSON Handle';
    st.prevTitle = '';
  }

  /* ---------------- DOM 构建（布局对齐 JSON-handle.html） ---------------- */

  // 查看器快捷键帮助列表（与入口页帮助共用 help.k.* 文案）
  function viewerHelpKeysHTML() {
    const rows = [
      ['<kbd>/</kbd>', 'help.k.focusSearch'],
      ['<kbd>Enter</kbd> / <kbd>Shift</kbd> + <kbd>Enter</kbd>', 'help.k.prevNext'],
      ['<kbd>↑</kbd> / <kbd>↓</kbd>', 'help.k.move'],
      ['<kbd>←</kbd> / <kbd>→</kbd>', 'help.k.leftRight'],
      ['<kbd>Enter</kbd> / <kbd>Space</kbd>', 'help.k.toggle'],
      ['<kbd>Home</kbd> / <kbd>End</kbd>', 'help.k.homeEnd'],
      ['<kbd>PageUp</kbd> / <kbd>PageDown</kbd>', 'help.k.page'],
      ['<kbd>Alt</kbd> + <kbd>←</kbd>', 'help.k.backViewer'],
      ['<kbd>?</kbd>', 'help.k.helpToggle'],
      ['<kbd>Esc</kbd>', 'help.k.esc'],
    ];
    return rows.map(([keys, key]) =>
      `<li><span class="icy-keys">${keys}</span><span class="icy-key-desc">${esc(tr(key))}</span></li>`).join('');
  }

  function buildDom() {
    document.documentElement.lang = I18N.locale === 'zh' ? 'zh-CN' : 'en';
    document.title = st.standalone
      ? ('Icy JSON Handle' + (st.url ? ' · ' + st.url : (st.web ? ' · ' + tr('common.webVersion') : ' · ' + tr('common.standaloneWindow'))))
      : 'Icy JSON Handle';
    const old = document.getElementById('icy-root');
    if (old) old.remove();
    const body = document.body;
    while (body.firstChild) body.removeChild(body.firstChild);

    const hasBack = typeof st.onBack === 'function';
    const root = document.createElement('div');
    root.id = 'icy-root';
    if (hasBack) root.classList.add('icy-has-back');
    root.innerHTML = `
      ${hasBack ? `<div class="icy-backbar" id="icy-backbar">
        <button id="icy-back" type="button" title="${esc(tr('viewer.backTitle'))}"><svg class="icy-back-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M9.6 3.4 5 8l4.6 4.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${esc(tr('viewer.backBtn'))}</span></button>
        <span class="icy-back-label">${esc(tr('viewer.backLabel'))}</span>
        <kbd class="icy-back-kbd">Alt + ←</kbd>
      </div>` : ''}
      <div class="icy-body" id="icy-body"><div class="icy-spacer" id="icy-spacer" role="tree" aria-label="${esc(tr('viewer.treeLabel'))}" tabindex="0"></div></div>
      <div class="icy-panel min" id="icy-panel">
        <span class="icy-minbtn" id="icy-minbtn" title="${esc(tr('viewer.panelExpand'))}"></span>
        <div class="icy-valueAct">
          <div class="icy-topBox">
            <div class="icy-rowLine">
              <span class="icy-inputTitle">Path:</span>
              <input type="text" id="icy-path" readonly class="icy-textInput icy-auto" title="" />
              <button id="icy-copypath" type="button" title="${esc(tr('viewer.copyPathTitle'))}">${esc(tr('common.copy'))}</button>
            </div>
            <div class="icy-rowLine">
              <span class="icy-inputTitle">Key:</span>
              <input type="text" id="icy-key" readonly class="icy-textInput icy-auto" title="" />
              <button id="icy-copykey" type="button" title="${esc(tr('viewer.copyKeyTitle'))}">${esc(tr('common.copy'))}</button>
            </div>
          </div>
          <textarea id="icy-value" class="icy-value-textarea" spellcheck="false"></textarea><br />
          <div class="icy-msgbox" id="icy-msgbox"></div>
          <div class="icy-bottomBox">
            <div class="icy-mainrow">
              <a href="#" target="_blank" id="icy-link" class="icy-link">Link</a>
              <button id="icy-save" type="button" title="${esc(tr('viewer.saveTitle'))}">${esc(tr('viewer.saveBtn'))}</button>
              <button id="icy-copy" type="button" title="${esc(tr('viewer.copyValueTitle'))}">${esc(tr('viewer.copyValueBtn'))}</button>
              <button id="icy-undo" type="button" disabled title="${esc(tr('viewer.undoTitle'))}">${esc(tr('viewer.undoBtn'))}</button>
              <button id="icy-redo" type="button" disabled title="${esc(tr('viewer.redoTitle'))}">${esc(tr('viewer.redoBtn'))}</button>
            </div>
            <div class="icy-actrow">
              <button id="icy-gotocur" type="button" title="${esc(tr('viewer.gotoCurTitle'))}">${esc(tr('viewer.gotoCur'))}</button>
              <button id="icy-collapsecur" type="button" title="${esc(tr('viewer.collapseCurTitle'))}">${esc(tr('viewer.collapseCur'))}</button>
              <button id="icy-expandcur" type="button" title="${esc(tr('viewer.expandCurTitle'))}">${esc(tr('viewer.expandCur'))}</button>
              <button id="icy-collapseall" type="button" title="${esc(tr('viewer.collapseAllTitle'))}">${esc(tr('viewer.collapseAll'))}</button>
              <button id="icy-expandall" type="button" title="${esc(tr('viewer.expandAllTitle'))}">${esc(tr('viewer.expandAll'))}</button>
            </div>
            <div class="icy-opts">
              <input type="checkbox" id="icy-opt-value" checked /><label for="icy-opt-value">${esc(tr('viewer.optValue'))}</label>
              <input type="checkbox" id="icy-opt-leng" checked /><label for="icy-opt-leng">${esc(tr('viewer.optArrLen'))}</label>
              <input type="checkbox" id="icy-opt-ico" /><label for="icy-opt-ico">${esc(tr('viewer.optIco'))}</label>
              <span id="icy-folderbox" style="visibility:hidden;"><input type="checkbox" id="icy-opt-folder" /><label for="icy-opt-folder">${esc(tr('viewer.optFolder'))}</label></span>
            </div>
            <div class="icy-tools2">
              <input type="text" id="icy-q" placeholder="${esc(tr('viewer.searchPlaceholder'))}" spellcheck="false" />
              <button id="icy-prev" type="button" title="${esc(tr('viewer.prevTitle'))}">↑</button>
              <button id="icy-next" type="button" title="${esc(tr('viewer.nextTitle'))}">↓</button>
              <span class="icy-count" id="icy-count"></span>
              <button id="icy-raw" type="button" title="${esc(tr('viewer.rawTitle'))}">${esc(tr('viewer.raw'))}</button>
              <button id="icy-help" type="button" title="${esc(tr('viewer.helpBtnTitle'))}" aria-haspopup="dialog" aria-controls="icy-help-overlay" aria-expanded="false" aria-label="${esc(tr('viewer.helpBtnAria'))}">?</button>
            </div>
            <div class="icy-tools3">
              <span class="icy-tools-title">${esc(tr('viewer.toolsTitle'))}</span>
              <button id="icy-fmt" type="button" title="${esc(tr('viewer.fmtTitle'))}">${esc(tr('tool.format'))}</button>
              <button id="icy-min" type="button" title="${esc(tr('viewer.minTitle'))}">${esc(tr('tool.compact'))}</button>
              <button id="icy-unesc" type="button" title="${esc(tr('viewer.unescTitle'))}">${esc(tr('tool.unescape'))}</button>
              <button id="icy-u2c" type="button" title="${esc(tr('viewer.u2cTitle'))}">${esc(tr('tool.unicode'))}</button>
            </div>
            <div class="icy-stats" id="icy-stats">${esc(tr('viewer.statsParsing'))}</div>
          </div>
        </div>
      </div>
      <div class="icy-pathTips" id="icy-pathtips"></div>
      <div class="icy-tx-overlay" id="icy-tx-overlay">
        <div class="icy-tx" id="icy-tx-box" role="dialog" aria-modal="true" aria-labelledby="icy-tx-title">
          <div class="icy-tx-head">
            <span class="icy-tx-title" id="icy-tx-title"></span>
            <button id="icy-tx-close" type="button" title="${esc(tr('viewer.txCloseTitle'))}">✕</button>
          </div>
          <div class="icy-tx-meta" id="icy-tx-meta"></div>
          <pre class="icy-tx-preview" id="icy-tx-preview"></pre>
          <div class="icy-tx-more" id="icy-tx-more"></div>
          <div class="icy-tx-actions">
            <button id="icy-tx-copy" type="button" title="${esc(tr('viewer.txCopyTitle'))}">${esc(tr('viewer.txCopyBtn'))}</button>
            <button id="icy-tx-download" type="button" title="${esc(tr('viewer.txDownloadTitle'))}">${esc(tr('viewer.txDownloadBtn'))}</button>
            <button id="icy-tx-apply" type="button" title="${esc(tr('viewer.txApplyTitle'))}">${esc(tr('viewer.txApplyBtn'))}</button>
            <span class="icy-tx-msg" id="icy-tx-msg"></span>
          </div>
        </div>
      </div>
      <div class="icy-tx-overlay icy-help-overlay" id="icy-help-overlay">
        <div class="icy-tx icy-help" id="icy-help-box" role="dialog" aria-modal="true" aria-labelledby="icy-help-title">
          <div class="icy-tx-head">
            <span class="icy-tx-title" id="icy-help-title">${esc(tr('viewer.helpTitle'))}</span>
            <button id="icy-help-close" type="button" title="${esc(tr('viewer.helpCloseTitle'))}" aria-label="${esc(tr('viewer.helpCloseAria'))}">✕</button>
          </div>
          <div class="icy-help-body">
            <p class="icy-help-lead">${esc(tr('viewer.helpLeadPre'))}<kbd>?</kbd>${esc(tr('viewer.helpLeadPost'))}</p>
            <ul class="icy-help-keys">${viewerHelpKeysHTML()}</ul>
          </div>
        </div>
      </div>
      <div class="icy-toast" id="icy-toast"></div>`;
    document.body.appendChild(root);

    const q = (sel) => root.querySelector(sel);
    st.root = root;
    st.backBar = q('#icy-backbar');
    st.body = q('#icy-body');
    st.spacer = q('#icy-spacer');
    st.panel = q('#icy-panel');
    st.pathTips = q('#icy-pathtips');
    st.toastEl = q('#icy-toast');
    st.pathEl = q('#icy-path');
    st.keyEl = q('#icy-key');
    st.valueEl = q('#icy-value');
    st.linkEl = q('#icy-link');
    st.msgEl = q('#icy-msgbox');
    st.countEl = q('#icy-count');
    st.statsEl = q('#icy-stats');
    st.rawBtn = q('#icy-raw');
    st.searchInput = q('#icy-q');
    st.undoBtn = q('#icy-undo');
    st.redoBtn = q('#icy-redo');
    st.toolBtns = [q('#icy-fmt'), q('#icy-min'), q('#icy-unesc'), q('#icy-u2c')];
    st.txOverlay = q('#icy-tx-overlay');
    st.txTitle = q('#icy-tx-title');
    st.txMeta = q('#icy-tx-meta');
    st.txPreview = q('#icy-tx-preview');
    st.txMore = q('#icy-tx-more');
    st.txMsg = q('#icy-tx-msg');
    st.txClose = q('#icy-tx-close');
    st.txCopy = q('#icy-tx-copy');
    st.txDownload = q('#icy-tx-download');
    st.txApply = q('#icy-tx-apply');
    st.helpOverlay = q('#icy-help-overlay');
    st.helpClose = q('#icy-help-close');
    st.helpBtn = q('#icy-help');
    wireEvents(q);
  }

  function wireEvents(q) {
    const evAbort = new AbortController();
    st.evAbort = evAbort;
    const sig = evAbort.signal;
    if (st.backBar) q('#icy-back').addEventListener('click', () => backToEntry());
    // 面板最小化 / 还原
    const applyPanelState = () => {
      st.panel.classList.toggle('min', st.panelMin);
      st.body.classList.toggle('panel-open', !st.panelMin);
      q('#icy-minbtn').title = st.panelMin ? tr('viewer.panelExpand') : tr('viewer.panelCollapse');
    };
    const togglePanel = () => {
      st.panelMin = !st.panelMin;
      applyPanelState();
      render(true);
    };
    applyPanelState(); // 初始状态与 st.panelMin 保持一致（默认收起）
    q('#icy-minbtn').addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });
    // 收起后整个小方块都可点（按钮之外的边角也有效）
    st.panel.addEventListener('click', (e) => { if (st.panelMin && e.target === st.panel) togglePanel(); });

    // 树：点击 / 悬停 / 键盘导航
    st.spacer.addEventListener('click', onRowsClick);
    st.spacer.addEventListener('keydown', onTreeKeydown);
    st.spacer.addEventListener('mouseover', (e) => {
      const row = e.target.closest('.icy-row');
      if (!row) { st.pathTips.textContent = ''; return; }
      const info = pathInfoOf(+row.dataset.i);
      st.pathTips.textContent = pathString(info.parts, info.flags);
    });
    st.spacer.addEventListener('mouseleave', () => { st.pathTips.textContent = ''; });

    // 滚动 → rAF 节流增量渲染
    let tick = false;
    st.body.addEventListener('scroll', () => {
      if (!tick) {
        tick = true;
        requestAnimationFrame(() => { tick = false; render(false); });
      }
    });
    window.addEventListener('resize', () => render(true), { signal: sig });

    // 面板按钮
    q('#icy-copy').addEventListener('click', copySelectedValue);
    q('#icy-copypath').addEventListener('click', copySelectedPath);
    q('#icy-copykey').addEventListener('click', copySelectedKey);
    q('#icy-save').addEventListener('click', doSave);
    st.undoBtn.addEventListener('click', doUndo);
    st.redoBtn.addEventListener('click', doRedo);
    q('#icy-gotocur').addEventListener('click', gotoCur);
    q('#icy-collapsecur').addEventListener('click', collapseCur);
    q('#icy-expandcur').addEventListener('click', expandCur);
    q('#icy-collapseall').addEventListener('click', () => applyCollapse(0));
    q('#icy-expandall').addEventListener('click', () => applyCollapse(null));

    // 开关
    q('#icy-opt-value').addEventListener('change', (e) => {
      st.opts.showValue = e.target.checked;
      st.root.classList.toggle('icy-hideValue', !st.opts.showValue);
    });
    q('#icy-opt-leng').addEventListener('change', (e) => {
      st.opts.showArrLeng = e.target.checked;
      st.root.classList.toggle('icy-hideLeng', !st.opts.showArrLeng);
    });
    q('#icy-opt-ico').addEventListener('change', (e) => {
      st.opts.showIco = e.target.checked;
      st.root.classList.toggle('icy-showIco', st.opts.showIco);
      q('#icy-folderbox').style.visibility = st.opts.showIco ? 'visible' : 'hidden';
    });
    q('#icy-opt-folder').addEventListener('change', (e) => {
      st.opts.folderIco = e.target.checked;
      st.root.classList.toggle('icy-folderIco', st.opts.folderIco);
    });

    // 搜索
    st.searchInput.addEventListener('input', () => {
      clearTimeout(st.searchDebTimer);
      st.searchDebTimer = setTimeout(() => {
        st.searchDebTimer = 0;
        if (st.mounted) doSearch(st.searchInput.value.trim());
      }, 250);
    });
    st.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { st.searchInput.value = ''; doSearch(''); st.searchInput.blur(); }
    });
    q('#icy-prev').addEventListener('click', () => step(-1));
    q('#icy-next').addEventListener('click', () => step(1));
    st.rawBtn.addEventListener('click', toggleRaw);

    // 文本工具（格式化 / 压缩 / 去转义 / Unicode转中文）与结果弹层
    st.toolBtns[0].addEventListener('click', () => runTransform('format'));
    st.toolBtns[1].addEventListener('click', () => runTransform('compact'));
    st.toolBtns[2].addEventListener('click', () => runTransform('unescape'));
    st.toolBtns[3].addEventListener('click', () => runTransform('unicode'));
    st.txClose.addEventListener('click', closeTx);
    st.txOverlay.addEventListener('click', (e) => { if (e.target === st.txOverlay) closeTx(); });
    st.txCopy.addEventListener('click', copyTxResult);
    st.txDownload.addEventListener('click', downloadTxResult);
    st.txApply.addEventListener('click', () => { if (st.tx) reloadDocument(st.tx.text); });
    st.helpBtn.addEventListener('click', () => openHelp(st.helpBtn));
    st.helpClose.addEventListener('click', closeHelp);
    st.helpOverlay.addEventListener('click', (e) => { if (e.target === st.helpOverlay) closeHelp(); });
    // Esc：优先关闭快捷键帮助弹层，其次关闭文本工具结果弹层
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isHelpOpen()) {
        e.preventDefault();
        closeHelp();
      } else if (e.key === 'Escape' && st.txOverlay && st.txOverlay.classList.contains('show')) {
        e.preventDefault();
        closeTx();
      }
    }, { signal: sig });
    // 帮助弹层内 Tab 焦点循环
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || !isHelpOpen() || !st.helpOverlay) return;
      const box = q('#icy-help-box');
      if (!box) return;
      const items = Array.prototype.filter.call(
        box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        (el) => !el.disabled && el.offsetParent !== null
      );
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      const cur = document.activeElement;
      if (!box.contains(cur)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && cur === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
    }, { signal: sig });
    // Alt+← 返回输入页（仅入口页模式，宿主网页接管时不拦截浏览器后退）
    document.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && st.onBack) {
        e.preventDefault();
        backToEntry();
      }
    }, { signal: sig });

    // 在输入框/可编辑区域里打字时不抢 '/' 快捷键（面板的值文本域、搜索框、宿主页面输入框等）
    const isEditable = (el) => {
      if (!el || !el.tagName) return false;
      return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' || el.isContentEditable === true;
    };
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
      if (st.rawMode || isHelpOpen()) return;
      if (isEditable(document.activeElement) || isEditable(e.target)) return;
      e.preventDefault();
      // 搜索框在面板里：面板收起时先展开，否则 focus() 对 display:none 元素无效
      if (st.panelMin) togglePanel();
      st.searchInput.focus();
    }, { signal: sig });
    // ? 打开 / 关闭快捷键帮助（输入框内不触发）
    document.addEventListener('keydown', (e) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
      if (isEditable(document.activeElement) || isEditable(e.target)) return;
      if (st.txOverlay && st.txOverlay.classList.contains('show')) return;
      e.preventDefault();
      if (isHelpOpen()) closeHelp();
      else openHelp();
    }, { signal: sig });
  }

  /* ---------------- 解析：三层通道 ----------------
     1. Worker（独立线程解析，界面不阻塞，性能最好）
        · 独立窗口 / 网页版：页面与 worker.js 同源，直接 new Worker(...)
        · JSON 页面接管模式：很多站点的 CSP 会拦截页面源（含 blob:）的 Worker，直接创建会在
          扩展错误页留下 CSP 报错；改为嵌入扩展源的隐藏 iframe（content/worker-host.html），
          在扩展源里创建 Worker 再转发消息，彻底绕开页面 CSP
     2. background service worker（chrome.runtime 消息，扩展源上解析，最可靠）
     3. 主线程 core.js（content script 注入，最后兜底） */

  const BRIDGE_FLAG = '__icyWorkerBridge';
  const BRIDGE_READY_TIMEOUT = 8000;   // 桥接页迟迟未就绪（约 8 秒）→ 转后台解析

  function icyLog() {
    try {
      const args = Array.prototype.slice.call(arguments);
      args.unshift('[Icy JSON]');
      console.log.apply(console, args);
    } catch (e) { /* 忽略 */ }
  }

  function attachWorker(w, onFail) {
    st.worker = w;
    st.channel = 'worker';
    w.onmessage = (ev) => { onWorkerMsg(ev); };
    w.onerror = (e) => {
      icyLog('Worker 内部错误，转备用通道:', (e && e.message) || 'unknown');
      try { w.terminate(); } catch (e2) { /* 忽略 */ }
      st.worker = null;
      flushPending(tr('viewer.parseInterrupted'));
      onFail();
    };
  }

  // 在扩展源隐藏 iframe 里创建 Worker（content/worker-host.html），通过 postMessage 转发消息。
  // 返回与 Worker 同接口的对象：postMessage / terminate / onmessage / onerror。
  // 页面 CSP 不作用于扩展源 iframe，因此不会触发 CSP 拦截与扩展错误页报错。
  function createBridgeWorker() {
    const iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('content/worker-host.html');
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');

    let ready = false;
    let dead = false;
    let readyTimer = 0;
    const queue = [];   // 桥接页就绪前先缓存请求（parse 紧跟创建发出）

    const proxy = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        if (dead) return;
        if (!ready) { queue.push(msg); return; }
        iframe.contentWindow.postMessage({ [BRIDGE_FLAG]: true, msg }, '*');
      },
      terminate() {
        if (dead) return;
        dead = true;
        clearTimeout(readyTimer);
        window.removeEventListener('message', onMsg);
        queue.length = 0;
        try { iframe.remove(); } catch (e) { /* 忽略 */ }
      },
    };

    const fail = (message) => {
      if (dead) return;
      icyLog('Worker 桥接失败，转后台解析:', message);
      if (typeof proxy.onerror === 'function') proxy.onerror({ message });
      else { proxy.terminate(); startBackground(); }
    };

    const onMsg = (ev) => {
      if (ev.source !== iframe.contentWindow) return;   // 只认桥接 iframe 发来的消息
      const d = ev.data;
      if (!d || d[BRIDGE_FLAG] !== true) return;
      if (d.ready) {
        if (ready || dead) return;
        ready = true;
        clearTimeout(readyTimer);
        icyLog('Worker 桥接页就绪，已启用扩展源 Worker');
        for (const m of queue) iframe.contentWindow.postMessage({ [BRIDGE_FLAG]: true, msg: m }, '*');
        queue.length = 0;
        return;
      }
      if (d.hostError) { fail(String(d.hostError)); return; }
      if (typeof proxy.onmessage === 'function') proxy.onmessage({ data: d.msg });
    };

    window.addEventListener('message', onMsg);
    (document.documentElement || document.body).appendChild(iframe);
    readyTimer = setTimeout(() => fail('桥接页 ' + (BRIDGE_READY_TIMEOUT / 1000) + ' 秒内未就绪'), BRIDGE_READY_TIMEOUT);
    return proxy;
  }

  function startWorker() {
    icyLog('JSON 页面, 文本大小:', fmtBytes(st.rawText.length),
      '| 主线程 core 已注入:', typeof window.__ICY_CORE__ !== 'undefined');

    // 独立窗口运行在扩展页面（chrome-extension://）：与 src/worker.js 同源，可直接加载；
    // 也不能走 background 兜底（其缓存按 tabId 区分，扩展窗口没有 tabId 会串缓存），
    // Worker 失败时直接用页面已加载的 core.js 在主线程解析。
    if (st.standalone) {
      let w = null;
      try {
        // 网页版由入口脚本传入 workerUrl；独立窗口仍是扩展页面内的同源资源
        const url = st.workerUrl || chrome.runtime.getURL('src/worker.js');
        w = new Worker(url);
        icyLog((st.web ? tr('common.webVersion') : tr('common.standaloneWindow')) + ' Worker 创建成功');
      } catch (e) {
        icyLog('Worker 创建失败，转主线程解析:', e.message);
      }
      if (w) {
        attachWorker(w, startMainThread);
        w.postMessage({ type: 'parse', text: st.rawText, locale: I18N.locale });
        return;
      }
      startMainThread();
      return;
    }

    // JSON 页面接管模式：把 Worker 放进扩展源隐藏 iframe，避免页面 CSP 拦截并产生扩展报错
    let w = null;
    try {
      w = createBridgeWorker();
    } catch (e) {
      icyLog('Worker 桥接创建失败，转后台解析:', (e && e.message) || e);
    }
    if (w) {
      attachWorker(w, startBackground);
      w.postMessage({ type: 'parse', text: st.rawText, locale: I18N.locale });
      return;
    }
    startBackground();
  }

  // 通道中断时把悬挂中的请求全部回调掉，避免面板永远停在"加载中…"
  function flushPending(errMsg) {
    if (!st.pending.size) return;
    const items = Array.from(st.pending.values());
    st.pending.clear();
    for (const p of items) {
      try {
        if (p.kind === 'replace' || p.kind === 'transform') p.fn(errMsg || tr('viewer.parseChannelInterrupted'), null);
        else p.fn(null);
      } catch (e) { /* 忽略单个回调异常 */ }
    }
  }

  function startBackground() {
    if (st.bgTried) { startMainThread(); return; }
    st.bgTried = true;
    st.channel = 'background';
    icyLog('使用 background service worker 解析');
    try {
      chrome.runtime.sendMessage({ type: 'icy-parse', text: st.rawText, locale: I18N.locale }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err || !resp) {
          icyLog('后台解析不可用，转主线程:', err ? err.message : '无响应');
          startMainThread();
          return;
        }
        if (resp.type === 'error') { showParseError(resp.message); return; }
        icyLog('后台解析完成: ' + resp.total.toLocaleString() + ' 行, ' + Math.round(resp.parseMs) + 'ms');
        onParsed(resp);
      });
    } catch (e) {
      icyLog('后台消息发送异常，转主线程:', e.message);
      startMainThread();
    }
  }

  function startMainThread() {
    st.channel = 'main';
    const C = window.__ICY_CORE__;
    if (!C) {
      showFatal(tr('viewer.mainNoCoreFatal'));
      return;
    }
    icyLog('使用主线程 core.js 解析');
    setTimeout(() => {
      if (!st.mounted) return;
      try {
        const t0 = performance.now();
        let value, loose = false;
        try {
          const parsed = C.parseJsonAny
            ? C.parseJsonAny(st.rawText)
            : { value: JSON.parse(st.rawText), loose: false };
          value = parsed.value;
          loose = parsed.loose;
        } catch (err) {
          showParseError(String((err && err.message) || err));
          return;
        }
        const parseMs = performance.now() - t0;
        const t1 = performance.now();
        const m = C.flatten(value);
        const flattenMs = performance.now() - t1;
        st.rootValue = value;
        st.lineRefs = m.refs;
        onParsed({
          total: m.total, depth: m.depth, parseMs, flattenMs, loose,
          keys: m.keys, previews: m.previews,
          kinds: m.kinds, indents: m.indents, close: m.close, parent: m.parent, counts: m.counts,
        });
      } catch (e) {
        showFatal(tr('viewer.mainParseFailed', { msg: e.message }));
      }
    }, 30);
  }

  function onWorkerMsg(e) {
    if (!st.mounted) return;
    const m = e.data || {};
    if (m.type === 'error') { showParseError(m.message); return; }
    if (m.type === 'parsed') { onParsed(m); return; }
    if (m.type === 'search-result') {
      const p = st.pending.get(m.id);
      st.pending.delete(m.id);
      if (p && p.kind === 'search') p.fn(m.matches || null);
      return;
    }
    if (m.type === 'transform-result') {
      const p = st.pending.get(m.id);
      st.pending.delete(m.id);
      if (p) p.fn(m.ok ? null : (m.message || tr('common.transformFailed')), m.text, m.ms);
      return;
    }
    if (m.type === 'subtree-result' || m.type === 'replace-result') {
      const p = st.pending.get(m.id);
      st.pending.delete(m.id);
      if (!p) return;
      if (m.type === 'subtree-result') p.fn(m.text);
      else p.fn(m.ok ? null : m.message, m.model || null, m.text);
    }
  }

  // onParsed(m, pre)：pre 为"修改"前的现场信息（用于折叠状态重映射）
  function onParsed(m, pre) {
    st.parseFailed = false;
    // 修改 / 撤销后回传的模型不带 loose 字段：保持上次初始解析的结果即可（修改成功时会在 sendReplace 里清掉）
    if (typeof m.loose === 'boolean') st.looseParsed = m.loose;
    st.total = m.total;
    st.depth = m.depth; st.parseMs = m.parseMs;
    st.keys = m.keys; st.previews = m.previews;
    st.kinds = m.kinds instanceof Uint8Array ? m.kinds : Uint8Array.from(m.kinds);
    st.indents = m.indents instanceof Int32Array ? m.indents : Int32Array.from(m.indents);
    st.close = m.close instanceof Int32Array ? m.close : Int32Array.from(m.close);
    st.parent = m.parent instanceof Int32Array ? m.parent : Int32Array.from(m.parent);
    st.counts = m.counts instanceof Int32Array ? m.counts : Int32Array.from(m.counts);
    if (pre) remapCollapsed(pre);
    st.selLine = -1;
    computeLast();
    rebuildVisible();
    updateStats();
    render(true);
  }

  // 修改 / 撤销 / 前进后行号会整体偏移，折叠状态必须跟着重映射，
  // 否则原来折叠的节点会"跑到"别的节点上。
  function remapCollapsed(pre) {
    const { line, oldEnd, collapsed } = pre;
    const isC = (i) =>
      i >= 0 && i < st.total && (st.kinds[i] === K_OPEN_OBJ || st.kinds[i] === K_OPEN_ARR);
    const newEnd = isC(line) ? st.close[line] : line;
    const delta = newEnd - oldEnd;
    const c = new Set();
    for (const L of collapsed) {
      if (L < line) { if (isC(L)) c.add(L); }
      else if (L === line) { if (isC(line)) c.add(line); }
      else if (L > oldEnd) { const n = L + delta; if (isC(n)) c.add(n); }
      // 落在被替换子树内部（line < L <= oldEnd）的折叠状态直接丢弃
    }
    st.collapsed = c;
  }

  /* ---------------- 行模型：可见行映射 ---------------- */

  // 跳过被折叠区间；不渲染闭合行（JSON-handle 树形没有闭合括号行）
  function rebuildVisible() {
    const { kinds, close, total, collapsed } = st;
    const vis = new Int32Array(total);
    let n = 0, i = 0;
    while (i < total) {
      const k = kinds[i];
      if (k === K_CLOSE) { i++; continue; }
      vis[n++] = i;
      if ((k === K_OPEN_OBJ || k === K_OPEN_ARR) && collapsed.has(i)) i = close[i] + 1;
      else i++;
    }
    st.visible = vis.subarray(0, n);
    st.lastStart = -1; st.lastEnd = -1;
  }

  function rowOfLine(li) {
    const vis = st.visible;
    let lo = 0, hi = vis.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = vis[mid];
      if (v === li) return mid;
      if (v < li) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  /* ---------------- 虚拟滚动渲染 ---------------- */

  function render(force) {
    if (!st.mounted || !st.body) return;
    if (st.rawMode) { renderRaw(force); return; }
    if (!st.visible) return;
    const totalRows = st.visible.length;
    st.spacer.style.height = (totalRows * ROW_H) + 'px';

    const top = st.body.scrollTop;
    const h = st.body.clientHeight;
    let start = Math.floor(top / ROW_H) - BUFFER;
    let end = Math.ceil((top + h) / ROW_H) + BUFFER;
    if (start < 0) start = 0;
    if (end > totalRows) end = totalRows;
    if (!force && start === st.lastStart && end === st.lastEnd) return;
    st.lastStart = start; st.lastEnd = end;

    let html = '';
    for (let r = start; r < end; r++) html += rowHTML(r);
    st.spacer.innerHTML = html;
    // aria-activedescendant 只能指向当前已渲染的行；选中行滚出渲染窗口时移除
    const selRow = st.selLine >= 0 ? rowOfLine(st.selLine) : -1;
    if (selRow >= start && selRow < end) {
      st.spacer.setAttribute('aria-activedescendant', 'icy-row-' + st.selLine);
    } else {
      st.spacer.removeAttribute('aria-activedescendant');
    }
  }

  /* ---------------- 原始文本视图（虚拟滚动） ----------------
     直接把全文塞进一个 <pre> 会让浏览器排版百万级字符而卡死，
     这里按「行 + 超长行分段」建立偏移索引，只渲染视口 ±BUFFER 段文本。 */

  function buildRawRows() {
    const text = st.rawText;
    const n = text.length;
    const rows = [];
    let lineStart = 0;
    while (lineStart < n) {
      let lineEnd = text.indexOf('\n', lineStart);
      if (lineEnd === -1) lineEnd = n;
      for (let p = lineStart; p < lineEnd; p += RAW_CHUNK) {
        rows.push(p, Math.min(p + RAW_CHUNK, lineEnd));
      }
      lineStart = lineEnd + 1;
    }
    if (!rows.length) rows.push(0, 0); // 空文档也保留 1 行
    st.rawRows = Int32Array.from(rows);
    st.rawRowCount = rows.length >> 1;
  }

  function renderRaw(force) {
    if (!st.mounted || !st.body || !st.rawRows) return;
    const totalRows = st.rawRowCount;
    st.spacer.style.height = (totalRows * RAW_ROW_H) + 'px';

    const top = st.body.scrollTop;
    const h = st.body.clientHeight;
    let start = Math.floor(top / RAW_ROW_H) - BUFFER;
    let end = Math.ceil((top + h) / RAW_ROW_H) + BUFFER;
    if (start < 0) start = 0;
    if (end > totalRows) end = totalRows;
    if (!force && start === st.lastStart && end === st.lastEnd) return;
    st.lastStart = start; st.lastEnd = end;

    const text = st.rawText;
    const frag = document.createDocumentFragment();
    for (let r = start; r < end; r++) {
      const a = st.rawRows[r * 2], b = st.rawRows[r * 2 + 1];
      const div = document.createElement('div');
      div.className = 'icy-rawrow';
      div.style.top = (r * RAW_ROW_H) + 'px';
      div.textContent = text.slice(a, b);
      frag.appendChild(div);
    }
    st.spacer.textContent = '';
    st.spacer.appendChild(frag);
  }

  function parentIsArray(i) {
    const p = st.parent[i];
    return p !== -1 && st.kinds[p] === K_OPEN_ARR;
  }

  function valType(p) {
    if (p === 'null') return 'null';
    if (p === 'true' || p === 'false') return 'boolean';
    if (p.charAt(0) === '"') return 'string';
    return 'number';
  }

  // 新版 JSON-handle 的字符串值不带引号：去掉首尾引号并反转义。
  // 必须单次扫描处理转义（先扫 \\u 再扫 \\" 会把 "\\\\u0041" 这种字面反斜杠误转义）。
  // 控制字符（\n \r \t \b \f）保持字面显示，避免破坏单行布局。
  const UNESC = {
    '"': '"', '\\': '\\', '/': '/',
    b: '\\b', f: '\\f', n: '\\n', r: '\\r', t: '\\t',
  };
  function unquote(p) {
    let s = p, tail = '';
    if (s.charAt(s.length - 1) === '…') { tail = '…'; s = s.slice(0, -1); }
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') {
      s = s.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|.)/g, (m, g) => {
        if (g.charAt(0) === 'u' && g.length === 5) {
          const code = parseInt(g.slice(1), 16);
          return isNaN(code) ? m : String.fromCharCode(code);
        }
        return Object.prototype.hasOwnProperty.call(UNESC, g) ? UNESC[g] : m;
      });
    }
    return s + tail;
  }

  // 预计算每行是否为其父容器的最后一个子节点（树形线 └ 与竖线是否收尾要用）
  function computeLast() {
    const total = st.total, kinds = st.kinds, parent = st.parent;
    const isLast = new Uint8Array(total);
    const seen = new Uint8Array(total);
    for (let i = total - 1; i >= 0; i--) {
      if (kinds[i] === K_CLOSE) continue;
      const p = parent[i];
      if (p === -1) continue;
      if (!seen[p]) { isLast[i] = 1; seen[p] = 1; }
    }
    st.isLast = isLast;
  }

  // 树形引导线：外层祖先决定竖线是否贯穿，本行父层决定 ├ / └
  function guidesHTML(i) {
    const depth = st.indents[i];
    if (depth <= 0) return '';
    const chain = [];
    let p = st.parent[i];
    while (p !== -1) { chain.push(p); p = st.parent[p]; }
    chain.reverse(); // chain[k] = 缩进为 k 的祖先，chain[length-1] = 父行
    let h = '';
    for (let k = 0; k < chain.length - 1; k++) {
      h += st.isLast[chain[k + 1]] ? '<span class="icy-g"></span>' : '<span class="icy-g on"></span>';
    }
    h += st.isLast[i] ? '<span class="icy-g end"></span>' : '<span class="icy-g mid"></span>';
    return h;
  }

  function rowHTML(r) {
    const i = st.visible[r];
    const kind = st.kinds[i];
    const key = st.keys[i];
    const collapsible = kind === K_OPEN_OBJ || kind === K_OPEN_ARR;
    const collapsed = collapsible && st.collapsed.has(i);
    const inArray = parentIsArray(i);
    const isRoot = st.parent[i] === -1;

    let cls = 'icy-row';
    if (i === st.selLine) cls += ' cur';
    if (st.search.matchSet && st.search.matchSet.has(r)) cls += ' icy-match';
    if (r === st.search.curRow) cls += ' icy-cur';

    // 扁平化的虚拟滚动列表：层级由 aria-level 表达，aria-selected / aria-expanded 表达状态；
    // 不写 aria-posinset / aria-setsize（它们应描述同父节点的兄弟位置，而模型里没有该信息，
    // 用可见行号冒充会让读屏把嵌套节点念成"第 4 个，共 20 个"）
    let h = `<div class="${cls}" id="icy-row-${i}" role="treeitem" aria-level="${st.indents[i] + 1}"` +
      ` aria-selected="${i === st.selLine ? 'true' : 'false'}"` +
      (collapsible ? ` aria-expanded="${collapsed ? 'false' : 'true'}"` : '') +
      ` data-i="${i}" data-r="${r}" style="top:${r * ROW_H}px">`;
    h += guidesHTML(i);
    h += `<span class="icy-elmBox">`;
    h += collapsible
      ? `<span class="icy-arrow ${collapsed ? 'closed' : 'open'}" data-act="toggle"></span>`
      : `<span class="icy-arrow leaf"></span>`;

    // 类型图标
    let icoType = '';
    if (kind === K_OPEN_OBJ) icoType = 'object';
    else if (kind === K_OPEN_ARR) icoType = 'array';
    else if (kind === K_EMPTY) icoType = st.previews[i] === '{}' ? 'object' : 'array';
    else icoType = valType(st.previews[i]);
    h += `<span class="icy-ico ${icoType}"></span>`;

    h += `<span class="icy-elmSpan">`;
    // 根节点显示 "JSON :"，数组内的叶子节点不显示下标键（对齐 JSON-handle）
    if (isRoot) {
      h += `<span class="icy-elm root-key">JSON</span><span class="icy-colon">:</span>`;
    } else if (key !== null && !(inArray && !collapsible)) {
      const kcls = inArray ? 'array-key' : '';
      h += `<span class="icy-elm ${kcls}">${esc(key)}</span><span class="icy-colon">:</span>`;
    }
    if (kind === K_KV) {
      const p = st.previews[i];
      const t = valType(p);
      h += `<span class="icy-value ${t}">${esc(t === 'string' ? unquote(p) : p)}</span>`;
    } else if (kind === K_EMPTY) {
      h += `<span class="icy-value icy-empty">${st.previews[i]}</span>`;
    } else if (collapsed) {
      h += `<span class="icy-more">…</span>`;
    }
    // 长度徽标：仅数组
    if (kind === K_OPEN_ARR) h += `<span class="icy-array-leng">${st.counts[i]}</span>`;
    h += `</span></span></div>`;
    return h;
  }

  /* ---------------- 路径 ---------------- */

  function pathInfoOf(i) {
    const parts = [], flags = [];
    let cur = i;
    while (typeof cur === 'number' && cur >= 0 && cur < st.total) {
      const k = st.keys[cur];
      if (k !== null) {
        const p = st.parent[cur];
        parts.unshift(k);
        // flags[i] = true 表示这一段是数组下标（区分对象里的数字键）
        flags.unshift(p !== -1 && st.kinds[p] === K_OPEN_ARR);
      }
      cur = st.parent[cur];
    }
    return { parts, flags };
  }

  // JSON-handle 风格路径：data.items[0].name（非标识符键用 ["key"]）
  // flags 缺省时按"纯数字即下标"的旧规则推断
  function pathString(parts, flags) {
    let s = '';
    for (let n = 0; n < parts.length; n++) {
      const p = parts[n];
      const isIdx = flags ? !!flags[n] : /^\d+$/.test(p);
      if (isIdx) s += '[' + p + ']';
      else if (/^[a-zA-Z_$][\w$]*$/.test(p)) s += (s ? '.' : '') + p;
      else s += '["' + p.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
    }
    return s;
  }

  function findLineByPath(parts) {
    for (let i = 0; i < st.total; i++) {
      if (st.kinds[i] === K_CLOSE) continue;
      if (parts.length === 0) {
        if (st.parent[i] === -1) return i;
        continue;
      }
      if (st.keys[i] !== parts[parts.length - 1]) continue;
      let cur = i, ok = true;
      for (let p = parts.length - 1; p >= 0; p--) {
        if (cur === -1 || st.keys[cur] !== parts[p]) { ok = false; break; }
        cur = st.parent[cur];
      }
      // 路径段消耗完后必须正好停在根行（根行无键且无父节点）
      if (ok && cur !== -1 && st.parent[cur] === -1 && st.keys[cur] === null) return i;
    }
    return -1;
  }

  /* ---------------- 选中与面板 ---------------- */

  // 双击识别：单击会重渲染 DOM（节点被替换），原生 dblclick 可能丢失，
  // 因此用「同一行 350ms 内两次单击」手动判定。
  let lastClickLine = -1, lastClickTime = 0;
  const DBL_MS = 350;

  function onRowsClick(e) {
    const row = e.target.closest('.icy-row');
    if (!row) return;
    // 点击行后把焦点收进树容器，便于继续用方向键浏览
    if (document.activeElement !== st.spacer) {
      try { st.spacer.focus({ preventScroll: true }); } catch (err) { st.spacer.focus(); }
    }
    const i = +row.dataset.i;
    const kind = st.kinds[i];
    const collapsible = kind === K_OPEN_OBJ || kind === K_OPEN_ARR;

    const now = performance.now();
    const isDouble = i === lastClickLine && now - lastClickTime < DBL_MS;
    lastClickLine = isDouble ? -1 : i; // 三击不重复触发
    lastClickTime = now;

    const actEl = e.target.closest('[data-act]');
    if (actEl && actEl.dataset.act === 'toggle' && collapsible) {
      if (!isDouble) toggleLine(i); // 箭头快速连点两次只算一次
      selectLine(i);
      return;
    }
    // 双击整行 → 折叠 / 展开
    if (isDouble && collapsible) {
      toggleLine(i);
      selectLine(i);
      return;
    }
    selectLine(i);
  }

  function selectLine(i) {
    st.selLine = i;
    const info = pathInfoOf(i);
    st.selParts = info.parts;
    st.selFlags = info.flags;
    render(true);
    updatePanel();
  }

  // 键盘导航：按可见行号移动选中项，先滚动保证目标行在视口内再重渲染
  function moveSelRow(r) {
    const vis = st.visible;
    if (!vis || !vis.length) return;
    if (r < 0) r = 0;
    if (r >= vis.length) r = vis.length - 1;
    const body = st.body, h = body.clientHeight;
    const y = r * ROW_H;
    if (y < body.scrollTop) body.scrollTop = y;
    else if (y + ROW_H > body.scrollTop + h) body.scrollTop = y + ROW_H - h;
    selectLine(vis[r]);
  }

  // 方向键 / Home / End / PageUp / PageDown / Enter / Space
  function onTreeKeydown(e) {
    if (st.rawMode) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const vis = st.visible;
    if (!vis || !vis.length) return;
    const key = e.key;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'ArrowRight' &&
        key !== 'ArrowLeft' && key !== 'Home' && key !== 'End' &&
        key !== 'PageDown' && key !== 'PageUp' && key !== 'Enter' && key !== ' ') return;
    const curRow = st.selLine >= 0 ? rowOfLine(st.selLine) : -1;
    const page = Math.max(1, Math.floor(st.body.clientHeight / ROW_H) - 1);
    if (key === 'ArrowDown') moveSelRow(curRow < 0 ? 0 : curRow + 1);
    else if (key === 'ArrowUp') moveSelRow(curRow < 0 ? vis.length - 1 : curRow - 1);
    else if (key === 'PageDown') moveSelRow((curRow < 0 ? 0 : curRow) + page);
    else if (key === 'PageUp') moveSelRow((curRow < 0 ? 0 : curRow) - page);
    else if (key === 'Home') moveSelRow(0);
    else if (key === 'End') moveSelRow(vis.length - 1);
    else if (key === 'ArrowRight') {
      if (curRow < 0) { moveSelRow(0); }
      else {
        const i = vis[curRow], k = st.kinds[i];
        const collapsible = k === K_OPEN_OBJ || k === K_OPEN_ARR;
        if (collapsible && st.collapsed.has(i)) {
          // 折叠的容器 → 展开
          st.collapsed.delete(i);
          rebuildVisible(); remapSearch(); render(true); updateCount();
        } else if (collapsible && curRow + 1 < vis.length && st.parent[vis[curRow + 1]] === i) {
          // 已展开的容器 → 进入第一个子节点
          moveSelRow(curRow + 1);
        }
      }
    } else if (key === 'ArrowLeft') {
      if (curRow < 0) { moveSelRow(0); }
      else {
        const i = vis[curRow], k = st.kinds[i];
        const collapsible = k === K_OPEN_OBJ || k === K_OPEN_ARR;
        if (collapsible && !st.collapsed.has(i)) {
          // 展开的容器 → 折叠
          st.collapsed.add(i);
          rebuildVisible(); remapSearch(); render(true); updateCount();
        } else {
          // 折叠容器或叶子 → 跳到父节点
          const p = st.parent[i];
          if (p !== -1) {
            const pr = rowOfLine(p);
            if (pr >= 0) moveSelRow(pr);
          }
        }
      }
    } else if (key === 'Enter' || key === ' ') {
      if (curRow >= 0) {
        const i = vis[curRow], k = st.kinds[i];
        if (k === K_OPEN_OBJ || k === K_OPEN_ARR) toggleLine(i);
      }
    }
    e.preventDefault();
  }

  // 输入框宽度随内容自适应：用一个隐藏 span 测量文本宽度，写回 input 的 width。
  // 上限由 CSS 的 max-width 兜底（超出时 input 内部滚动，不撑破面板）。
  let measureEl = null;
  function fitInput(input) {
    if (!input) return;
    if (!measureEl) {
      measureEl = document.createElement('span');
      measureEl.setAttribute('aria-hidden', 'true');
      measureEl.style.cssText =
        'position:absolute;left:-99999px;top:0;visibility:hidden;white-space:pre;';
      document.body.appendChild(measureEl);
    }
    const cs = getComputedStyle(input);
    measureEl.style.font = cs.font || `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    measureEl.textContent = input.value || '';
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) +
                parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    input.style.width = Math.ceil(measureEl.offsetWidth + pad + 2) + 'px';
    input.title = input.value;
  }

  function updatePanel() {
    const i = st.selLine;
    if (i < 0 || i >= st.total) {
      st.pathEl.value = ''; st.keyEl.value = ''; st.valueEl.value = '';
      st.valueEl.readOnly = false;
      fitInput(st.pathEl); fitInput(st.keyEl);
      st.linkEl.style.display = 'none';
      st.selValueText = '';
      st.valueState = 'idle';
      return;
    }
    st.pathEl.value = pathString(st.selParts, st.selFlags);
    st.keyEl.value = st.keys[i] !== null ? st.keys[i] : '';
    fitInput(st.pathEl); fitInput(st.keyEl);
    st.linkEl.style.display = 'none';
    st.valueEl.style.color = '';
    st.valueEl.readOnly = false;
    showMsg('');
    st.valueEl.value = tr('viewer.loadingValue');
    st.selValueText = '';
    st.valueState = 'loading';

    requestValue(i, (text) => {
      if (st.selLine !== i) return;
      if (text == null) {
        st.valueEl.readOnly = false;
        st.valueEl.value = tr('viewer.valueUnavailable');
        st.valueState = 'error';
        return;
      }
      const C = window.__ICY_CORE__;
      st.selValueText = text;
      if (text.length > PANEL_VALUE_PREVIEW) {
        st.valueEl.readOnly = true;
        st.valueEl.value = text.slice(0, PANEL_VALUE_PREVIEW) +
          tr('viewer.valuePreviewNote', {
            total: text.length.toLocaleString(),
            shown: fmtBytes(PANEL_VALUE_PREVIEW),
            omitted: (text.length - PANEL_VALUE_PREVIEW).toLocaleString(),
          });
        st.valueState = 'truncated';
        showMsg(tr('viewer.valuePreviewMsg'), true);
      } else {
        st.valueEl.readOnly = false;
        st.valueEl.value = text;
        st.valueState = C && C.isTruncated(text) ? 'truncated' : 'ready';
      }
      const t = text.trim();
      if (/^"https?:\/\//.test(t)) {
        st.linkEl.href = t.slice(1, -1);
        st.linkEl.style.display = 'inline-flex';
      }
    });
  }

  // 取节点完整值：Worker → 主线程 refs → background
  function requestValue(i, cb) {
    const id = ++st.reqSeq;
    if (st.worker) {
      st.pending.set(id, { fn: cb, kind: 'subtree' });
      st.worker.postMessage({ type: 'subtree', id, line: i });
      return;
    }
    if (st.lineRefs) { cb(valueTextOf(i)); return; }
    st.pending.set(id, { fn: cb, kind: 'subtree' });
    try {
      chrome.runtime.sendMessage({ type: 'icy-subtree', id, line: i }, (resp) => {
        const err = chrome.runtime.lastError;
        const p = st.pending.get(id);
        st.pending.delete(id);
        if (p) p.fn(!err && resp ? resp.text : null);
      });
    } catch (e) {
      st.pending.delete(id);
      cb(null);
    }
  }

  // 主线程通道：按行号直接取节点引用序列化（O(1)）
  function valueTextOf(i) {
    const C = window.__ICY_CORE__;
    if (!C || !st.lineRefs || i < 0 || i >= st.lineRefs.length) return null;
    try { return C.stringifyNode(st.lineRefs[i]); } catch (e) { return null; }
  }

  // 「复制值」的文本格式：完整 JSON 字符串会先解析为实际内容（去外层引号并反转义
  // \n / \" / \\ / \uXXXX 等）；截断或无法整体解析的文本退回只去首尾引号，避免抛错。
  function valueForCopy(raw) {
    if (raw.length > 1 && raw.charAt(0) === '"' && raw.charAt(raw.length - 1) === '"') {
      try {
        const v = JSON.parse(raw);
        if (typeof v === 'string') return v;
      } catch (e) { /* 落回只去外层引号 */ }
      return raw.slice(1, -1);
    }
    return raw;
  }

  function copySelectedValue() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    if (st.valueState === 'loading') { showMsg(tr('viewer.valueStillLoading')); return; }
    if (st.valueState === 'error') { showMsg(tr('viewer.valueErrorMsg')); return; }
    const raw = st.selValueText;
    if (!raw) { showMsg(tr('viewer.noValueToCopy')); return; }
    const t = valueForCopy(raw);
    copyText(t).then((ok) => {   // 空字符串也要复制（否则会误报"请先选择节点"）
      if (ok) flashCopied('#icy-copy');
      else showMsg(tr('viewer.copyDenied'));
    });
  }

  function copySelectedPath() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    copyText(pathString(st.selParts, st.selFlags)).then((ok) => {
      if (ok) flashCopied('#icy-copypath');
      else showMsg(tr('viewer.copyDenied'));
    });
  }

  function copySelectedKey() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    const k = st.keys[st.selLine];
    if (k === null || k === undefined) { showMsg(tr('viewer.noKey')); return; }
    copyText(String(k)).then((ok) => {
      if (ok) flashCopied('#icy-copykey');
      else showMsg(tr('viewer.copyDenied'));
    });
  }

  // 复制成功后按钮短暂变成"已复制"，1.2 秒后恢复原文案
  const flashTimers = new Map();
  function flashCopied(sel) {
    const btn = st.root && st.root.querySelector(sel);
    if (!btn) return;
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = tr('common.copied');
    btn.classList.add('icy-copied');
    clearTimeout(flashTimers.get(btn));
    flashTimers.set(btn, setTimeout(() => {
      btn.textContent = btn.dataset.label;
      btn.classList.remove('icy-copied');
    }, 1200));
  }

  /* ---------------- 折叠 / 展开 ---------------- */

  function toggleLine(i) {
    if (st.collapsed.has(i)) st.collapsed.delete(i);
    else st.collapsed.add(i);
    rebuildVisible();
    remapSearch();
    render(true);
    updateCount();
  }

  function applyCollapse(minIndent) {
    const c = new Set();
    if (minIndent != null) {
      for (let i = 0; i < st.total; i++) {
        const k = st.kinds[i];
        if ((k === K_OPEN_OBJ || k === K_OPEN_ARR) && st.indents[i] >= minIndent) c.add(i);
      }
    }
    st.collapsed = c;
    rebuildVisible();
    remapSearch();
    render(true);
    updateCount();
  }

  // collapseCur：折叠当前选中节点；选中叶子/空节点时折叠其最近的容器祖先
  function collapseCur() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    let target = st.selLine;
    let k = st.kinds[target];
    if (k !== K_OPEN_OBJ && k !== K_OPEN_ARR) {
      let p = st.parent[target];
      while (p !== -1 && st.kinds[p] !== K_OPEN_OBJ && st.kinds[p] !== K_OPEN_ARR) p = st.parent[p];
      if (p === -1) { showMsg(tr('viewer.collapseNoContainer')); return; }
      target = p;
    }
    if (st.collapsed.has(target)) { showMsg(tr('viewer.alreadyCollapsed')); return; }
    if (rowOfLine(target) < 0) { showMsg(tr('viewer.nodeNotVisible')); return; }
    showMsg('');
    st.collapsed.add(target);
    rebuildVisible();
    remapSearch();
    // 选中的叶子若被收进折叠区间，把选中移到被折叠的容器行上，避免选中行消失
    if (rowOfLine(st.selLine) < 0) selectLine(target);
    else render(true);
    updateCount();
  }

  // expandCur：全部折叠后只展开当前节点及其祖先链
  function expandCur() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    showMsg('');
    const c = new Set();
    for (let i = 0; i < st.total; i++) {
      const k = st.kinds[i];
      if (k === K_OPEN_OBJ || k === K_OPEN_ARR) c.add(i);
    }
    st.collapsed = c;
    let p = st.parent[st.selLine];
    while (p !== -1) { st.collapsed.delete(p); p = st.parent[p]; }
    const k = st.kinds[st.selLine];
    if (k === K_OPEN_OBJ || k === K_OPEN_ARR) st.collapsed.delete(st.selLine);
    rebuildVisible();
    remapSearch();
    render(true);
    updateCount();
    gotoCur();
  }

  function gotoCur() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    showMsg('');
    let r = rowOfLine(st.selLine);
    if (r < 0) {
      // 选中节点被折叠隐藏 → 展开祖先后定位
      let p = st.parent[st.selLine];
      while (p !== -1) { st.collapsed.delete(p); p = st.parent[p]; }
      rebuildVisible();
      remapSearch();
      r = rowOfLine(st.selLine);
      updateCount();
    }
    if (r >= 0) jumpTo(r);
    render(true);
  }

  /* ---------------- 搜索 ---------------- */

  function doSearch(q) {
    if (!st.total) return;
    const prev = st.search;
    // 上一轮搜索若仍在 Worker 中扫描，先撤掉它的待回调（旧结果到达时会被直接忽略）
    if (prev && prev.pendingId) st.pending.delete(prev.pendingId);
    const s = { q, lineMatches: [], rows: [], matchSet: null, idx: -1, curRow: -1, curLine: -1, pendingId: 0 };
    st.search = s;

    if (q) {
      if (st.worker) {
        // 搜索下放 Worker：主线程不做全量扫描；先清掉旧高亮并显示"搜索中…"，结果回来再回填
        const id = ++st.reqSeq;
        s.pendingId = id;
        st.pending.set(id, {
          kind: 'search',
          fn: (matches) => {
            if (!st.mounted || st.search !== s) return;
            s.pendingId = 0;
            // Worker 通道中断（matches 为 null）时退回主线程扫描同一份模型
            finishSearch(s, matches == null ? scanMatches(q.toLowerCase()) : matches);
          },
        });
        st.worker.postMessage({ type: 'search', id, q });
        rebuildVisible();
        remapSearch();
        render(true);
        updateCount();
        return;
      }
      finishSearch(s, scanMatches(q.toLowerCase()));
      return;
    }

    // 清空搜索框：通知 Worker 中止可能仍在分块扫描的旧搜索
    if (prev && prev.pendingId && st.worker) {
      try { st.worker.postMessage({ type: 'search-cancel' }); } catch (e) { /* 忽略 */ }
    }
    rebuildVisible();
    remapSearch();
    render(true);
    updateCount();
  }

  // 主线程兜底扫描（无 Worker 时）：与 Worker 端共用 core.searchLines 的匹配规则
  function scanMatches(ql) {
    const out = [];
    const C = window.__ICY_CORE__;
    if (C && C.searchLines) C.searchLines(st.keys, st.previews, st.kinds, ql, 0, st.total, out);
    return out;
  }

  // 回填搜索结果：展开命中节点的祖先，重建可见行并定位当前命中项
  function finishSearch(s, lineMatches) {
    s.lineMatches = lineMatches;
    const parent = st.parent, collapsed = st.collapsed;
    for (let n = 0; n < lineMatches.length; n++) {
      let p = parent[lineMatches[n]];
      while (p !== -1) { collapsed.delete(p); p = parent[p]; }
    }
    rebuildVisible();
    remapSearch();
    render(true);
    updateCount();
  }

  // 折叠/展开/搜索重算后重建「可见命中」列表：
  // 用 curLine 记住当前命中的模型行号，重映射后尽量停留在原来那一项上；
  // 原命中项被折叠隐藏时，改取其后第一个可见命中；都没有才回到第一项。
  function remapSearch() {
    const s = st.search;
    if (!s.lineMatches.length) {
      s.rows = []; s.matchSet = null; s.idx = -1; s.curRow = -1; s.curLine = -1;
      return;
    }
    s.rows = [];
    for (const li of s.lineMatches) {
      const r = rowOfLine(li);
      if (r >= 0) s.rows.push(r);
    }
    s.matchSet = new Set(s.rows);
    if (!s.rows.length) {
      s.idx = -1; s.curRow = -1; s.curLine = -1;
      return;
    }
    const curLine = s.curLine;
    let idx = -1;
    if (curLine >= 0) {
      let after = -1;
      for (let k = 0; k < s.rows.length; k++) {
        const line = st.visible[s.rows[k]];
        if (line === curLine) { idx = k; break; }
        if (line > curLine) { after = k; break; }   // rows 按行号递增，首个更大的就是最近后继
      }
      if (idx === -1) idx = after;
    }
    if (idx === -1) idx = 0;
    s.idx = idx;
    s.curRow = s.rows[idx];
    s.curLine = st.visible[s.curRow];
  }

  function step(d) {
    const s = st.search;
    if (!s.rows.length) return;
    s.idx = (s.idx + d + s.rows.length) % s.rows.length;
    s.curRow = s.rows[s.idx];
    s.curLine = st.visible[s.curRow];
    jumpTo(s.curRow);
    updateCount();
  }

  function updateCount() {
    const s = st.search;
    if (!s.q) { st.countEl.textContent = ''; return; }
    if (s.pendingId) { st.countEl.textContent = tr('viewer.searching'); return; }
    st.countEl.textContent = s.rows.length ? `${s.idx + 1}/${s.rows.length}` : tr('viewer.noResults');
  }

  function jumpTo(r) {
    st.body.scrollTop = Math.max(0, r * ROW_H - st.body.clientHeight / 3);
    render(true);
  }

  /* ---------------- 修改 / 撤销 / 前进 ---------------- */

  // 在查看器里修改节点后，st.rawText 仍是修改前的原文。返回输入页、切到「原始」视图、
  // 或对原文做「去转义 / Unicode转中文」之前，先从当前解析结果取回最新全文并缓存回 rawText，
  // 否则这些操作会看到（或带回入口页）修改前的旧内容。
  function syncRawText() {
    if (!st.dirty) return Promise.resolve(st.rawText);
    if (st.textPromise) return st.textPromise;
    st.textPromise = new Promise((resolve, reject) => {
      const settle = (err, text) => {
        st.textPromise = null;
        if (!st.mounted) { reject(new Error(tr('viewer.viewerClosed'))); return; }
        if (err) { reject(new Error(String((err && err.message) || err))); return; }
        if (typeof text !== 'string') { reject(new Error(tr('viewer.noDocText'))); return; }
        st.rawText = text;
        st.rawBytes = -1;
        st.dirty = false;
        st.looseParsed = false;   // 取回的全文是格式化后的标准 JSON
        if (st.statsEl) updateStats();
        resolve(text);
      };
      const op = 'format';   // 与查看器展示一致的 2 空格缩进文本
      if (st.worker) {
        const id = ++st.reqSeq;
        st.pending.set(id, { fn: settle, kind: 'transform' });
        st.worker.postMessage({ type: 'transform', id, op, locale: I18N.locale });
        return;
      }
      if (st.channel === 'main' && st.rootValue != null) {
        try {
          const C = window.__ICY_CORE__;
          if (!C) throw new Error(tr('viewer.coreMissingSync'));
          settle(null, C.transformValue(st.rootValue, op));
        } catch (e) {
          settle(String((e && e.message) || e), null);
        }
        return;
      }
      if (st.channel === 'background') {
        const id = ++st.reqSeq;
        try {
          chrome.runtime.sendMessage({ type: 'icy-transform', id, op, locale: I18N.locale }, (resp) => {
            const err = chrome.runtime.lastError;
            if (err || !resp) { settle(err ? (err.message || String(err)) : tr('viewer.bgNoResponse'), null); return; }
            if (resp.type !== 'transform-result') { settle(tr('viewer.bgBadFormat'), null); return; }
            settle(resp.ok ? null : (resp.message || tr('common.transformFailed')), resp.text);
          });
        } catch (e) {
          settle(String((e && e.message) || e), null);
        }
        return;
      }
      settle(null, st.rawText);
    });
    return st.textPromise;
  }

  function doSave() {
    if (st.selLine < 0) { showMsg(tr('viewer.selectNodeFirst')); return; }
    if (st.busy) { showMsg(tr('viewer.busyPrev')); return; }
    // 值还在加载 / 取不到 / 被截断时禁止写回，否则会把空串或截断文本写进文档
    if (st.valueState === 'loading') { showMsg(tr('viewer.valueStillLoading')); return; }
    if (st.valueState === 'error') { showMsg(tr('viewer.valueErrorSave')); return; }
    if (st.valueState === 'truncated') { showMsg(tr('viewer.valueTruncatedSave')); return; }
    const before = st.selValueText;
    const after = st.valueEl.value;
    if (before === after) { showMsg(tr('viewer.noChange')); return; }
    const parts = st.selParts.slice();   // 异步回调里不能再读 st.selParts（可能已变）
    st.reselectParts = parts.slice();
    sendReplace(st.selLine, after, (err, model, info) => {
      if (err) {
        showMsg(err);
        st.valueEl.style.color = 'red';
        return;
      }
      st.history = st.history.slice(0, st.hIndex + 1);
      st.history.push({ parts, before, after });
      st.hIndex = st.history.length - 1;
      updateHistoryButtons();
      onReplaceDone(model, info);
    });
  }

  function doUndo() {
    const e = st.history[st.hIndex];
    if (!e) return;
    if (st.busy) { showMsg(tr('viewer.busyPrev')); return; }
    const li = findLineByPath(e.parts);
    if (li < 0) { showMsg(tr('viewer.undoNotFound')); return; }
    st.reselectParts = e.parts.slice();
    sendReplace(li, e.before, (err, model, info) => {
      if (err) { showMsg(err); return; }
      st.hIndex--;
      updateHistoryButtons();
      onReplaceDone(model, info);
    });
  }

  function doRedo() {
    const e = st.history[st.hIndex + 1];
    if (!e) return;
    if (st.busy) { showMsg(tr('viewer.busyPrev')); return; }
    const li = findLineByPath(e.parts);
    if (li < 0) { showMsg(tr('viewer.redoNotFound')); return; }
    st.reselectParts = e.parts.slice();
    sendReplace(li, e.after, (err, model, info) => {
      if (err) { showMsg(err); return; }
      st.hIndex++;
      updateHistoryButtons();
      onReplaceDone(model, info);
    });
  }

  function updateHistoryButtons() {
    // 不可用时保持占位并置灰禁用，避免按钮忽隐忽现导致排版跳动
    st.undoBtn.disabled = st.hIndex < 0;
    st.redoBtn.disabled = st.hIndex >= st.history.length - 1;
  }

  function onReplaceDone(model, info) {
    showMsg('');
    // 异步修改期间用户可能已改选了别的节点：按"当前选中的路径"在替换后重新定位，
    // 不能无条件把选中抢回被修改的节点；只有当前没有选中时才退回被修改节点。
    const keepParts = st.selLine >= 0 && st.selParts ? st.selParts.slice() : null;
    const editedParts = st.reselectParts || [];
    onParsed(model, info);
    // 行号已变，搜索结果必须重新计算，否则高亮与计数都会错位
    if (st.search.q) doSearch(st.search.q);
    let li = keepParts ? findLineByPath(keepParts) : -1;
    if (li < 0) li = findLineByPath(editedParts);
    st.reselectParts = null;
    st.selLine = li;
    if (li >= 0) {
      const pi = pathInfoOf(li);
      st.selParts = pi.parts;
      st.selFlags = pi.flags;
    } else {
      st.selParts = [];
      st.selFlags = [];
    }
    render(true);
    updatePanel();
  }

  // 文档全文发生变化时通知入口页（网页版用来更新本地记住的内容）；独立窗口 / 扩展页内模式未传回调时为空操作
  function notifyDocChange(text) {
    if (typeof st.onDocChange !== 'function' || typeof text !== 'string') return;
    try { st.onDocChange(text); } catch (e) { icyLog('文档变更回调失败:', (e && e.message) || e); }
  }

  // 主线程通道的修改不随结果回传全文：稍候从当前解析结果同步出最新全文再通知，避免每次按键都全量格式化
  function scheduleDocChangeSync() {
    if (typeof st.onDocChange !== 'function') return;
    clearTimeout(st.docChangeTimer);
    st.docChangeTimer = setTimeout(() => {
      st.docChangeTimer = 0;
      if (!st.mounted || typeof st.onDocChange !== 'function') return;
      syncRawText().then((text) => {
        if (st.mounted) notifyDocChange(text);
      }, () => { /* 取不到全文时忽略，返回输入页或下次同步再保存 */ });
    }, 400);
  }

  function sendReplace(line, text, cb) {
    // 修改前的现场：被替换节点的结束行 + 当前折叠集合（用于修改后重映射折叠状态）
    const k = st.kinds[line];
    const info = {
      line,
      oldEnd: (k === K_OPEN_OBJ || k === K_OPEN_ARR) ? st.close[line] : line,
      collapsed: new Set(st.collapsed),
    };
    st.busy = true;
    const done = (err, model, latestText) => {
      st.busy = false;
      if (!err) {
        st.looseParsed = false;   // 修改后文档已是标准 JSON 结构
        if (typeof latestText === 'string') {
          // Worker / 后台随 replace 结果回传最新全文：同步缓存回 rawText（含 stats 刷新）。
          // 这样即使该通道随后崩溃降级、用 rawText 重新解析，也不会退回修改前的旧内容。
          st.rawText = latestText;
          st.rawBytes = -1;
          st.dirty = false;
          notifyDocChange(latestText);
        } else {
          // 主线程通道不随结果回传全文（避免阻塞），按需再同步
          st.dirty = true;
          scheduleDocChangeSync();
        }
      }
      cb(err, model, info);
    };

    const id = ++st.reqSeq;
    if (st.worker) {
      st.pending.set(id, { fn: done, kind: 'replace' });
      st.worker.postMessage({ type: 'replace', id, line, text, locale: I18N.locale });
      return;
    }
    if (st.rootValue) {
      try {
        const C = window.__ICY_CORE__;
        const v = C.parseEditedText(text);
        st.rootValue = C.replaceAt(st.rootValue, line, v);
        const m = C.flatten(st.rootValue);
        st.lineRefs = m.refs;
        done(null, {
          total: m.total, depth: m.depth, parseMs: 0, flattenMs: 0,
          keys: m.keys, previews: m.previews,
          kinds: m.kinds, indents: m.indents, close: m.close, parent: m.parent, counts: m.counts,
        });
      } catch (e) {
        done(String((e && e.message) || e), null);
      }
      return;
    }
    st.pending.set(id, { fn: done, kind: 'replace' });
    try {
      chrome.runtime.sendMessage({ type: 'icy-replace', id, line, text, locale: I18N.locale }, (resp) => {
        const err = chrome.runtime.lastError;
        const p = st.pending.get(id);
        st.pending.delete(id);
        if (!p) return;
        if (err || !resp) return p.fn(err ? err.message : tr('viewer.bgNoResponse'), null);
        p.fn(resp.ok ? null : resp.message, resp.model || null, resp.text);
      });
    } catch (e) {
      st.pending.delete(id);
      done(e.message, null);
    }
  }

  /* ---------------- 文本工具（格式化 / 压缩 / 去转义 / Unicode转中文） ---------------- */

  function byteSize(text) {
    try { return new Blob([text]).size; } catch (e) { return text.length; }
  }

  function setToolBusy(b) {
    st.transforming = b;
    if (!st.toolBtns) return;
    for (const btn of st.toolBtns) btn.disabled = b;
  }

  function runTransform(op) {
    const info = TX_OPS[op];
    if (!info) return;
    if (st.busy || st.transforming) { showMsg(tr('viewer.txBusy')); return; }
    // 修改过的文档：先在后台同步出最新全文，「去转义 / Unicode转中文」处理的是当前内容而不是修改前原文
    if (info.raw && st.dirty) {
      showMsg(tr('viewer.syncingDoc'));
      syncRawText().then(
        () => runTransform(op),
        (e) => { if (st.mounted) showMsg(tr('viewer.txSyncFailed', { msg: (e && e.message) || e })); }
      );
      return;
    }
    // 大文档保护：转换结果往往是原文的数倍，且要整段生成、复制或下载；
    // Worker 虽不阻塞界面，但 5MB 以上的转换耗时和内存都不划算，直接提示不做。
    if (rawByteSize() > TX_MAX_BYTES) {
      showMsg(tr('viewer.txTooLarge', { size: fmtBytes(rawByteSize()) }));
      return;
    }
    if ((op === 'format' || op === 'compact') && st.parseFailed) {
      showMsg(tr(op === 'format' ? 'tool.cantFormat' : 'tool.cantCompact'));
      return;
    }
    if (!st.worker && st.channel === 'main' && rawByteSize() > TX_MAIN_MAX_BYTES) {
      showMsg(tr('viewer.txNoWorker1MB'));
      return;
    }

    closeTx();
    showMsg(tr('tool.progress.' + op));
    setToolBusy(true);
    const t0 = performance.now();
    const rawText = st.rawText;
    const token = ++st.txToken;
    let finished = false;
    const done = (err, text, ms) => {
      // 已返回入口页 / 文档已重新载入 / 本次请求已结束：丢弃迟到的回调，避免操作已销毁的 DOM
      if (finished || !st.mounted || st.txToken !== token || !st.transforming) return;
      finished = true;
      setToolBusy(false);
      if (err) { showMsg(String(err)); return; }
      if (typeof text !== 'string') { showMsg(tr('viewer.txNoResult', { label: info.label })); return; }
      showMsg('');
      openTxResult(op, text, ms == null ? performance.now() - t0 : ms);
    };

    if (st.worker) {
      const id = ++st.reqSeq;
      st.pending.set(id, { fn: done, kind: 'transform' });
      const msg = { type: 'transform', id, op, locale: I18N.locale };
      if (info.raw) msg.text = rawText;
      st.worker.postMessage(msg);
      return;
    }

    if (st.channel === 'background') {
      const id = ++st.reqSeq;
      const msg = { type: 'icy-transform', id, op, locale: I18N.locale };
      if (info.raw) msg.text = rawText;
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          const err = chrome.runtime.lastError;
          if (err || !resp) { done(err ? (err.message || String(err)) : tr('viewer.bgNoResponse'), null); return; }
          if (resp.type !== 'transform-result') { done(tr('viewer.bgBadFormat'), null); return; }
          done(resp.ok ? null : (resp.message || tr('common.transformFailed')), resp.text, resp.ms);
        });
      } catch (e) {
        done(String((e && e.message) || e), null);
      }
      return;
    }

    // 主线程兜底（没有 Worker / 后台时）：已有 1MB 上限保护，放到宏任务里让界面先刷新
    setTimeout(() => {
      if (!st.mounted || finished || !st.transforming || st.txToken !== token) return;
      try {
        const C = window.__ICY_CORE__;
        if (!C) throw new Error(tr('viewer.txNoCore'));
        let text;
        if (info.raw) {
          text = C.transformRawText(rawText, op);
        } else {
          if (st.rootValue == null) throw new Error(tr('viewer.txNoResultAccess'));
          text = C.transformValue(st.rootValue, op);
        }
        done(null, text, performance.now() - t0);
      } catch (e) {
        done(String((e && e.message) || e), null);
      }
    }, 0);
  }

  function openTxResult(op, text, ms) {
    const info = TX_OPS[op];
    const inBytes = rawByteSize();
    const outBytes = byteSize(text);
    st.tx = { op, label: info.label, text, inBytes, outBytes, ms: Math.max(0, Math.round(ms || 0)) };
    st.txTitle.textContent = tr('viewer.txResultTitle', { label: info.label });
    st.txMeta.textContent = tr('viewer.txMeta', {
      inSize: fmtBytes(inBytes), outSize: fmtBytes(outBytes), ms: st.tx.ms,
    });
    const cut = Math.min(text.length, TX_PREVIEW_CHARS);
    st.txPreview.textContent = text.slice(0, cut);
    if (text.length > cut) {
      st.txMore.textContent = tr('viewer.txPreviewMore', { outSize: fmtBytes(outBytes) });
      st.txMore.style.display = '';
    } else {
      st.txMore.textContent = '';
      st.txMore.style.display = 'none';
    }
    st.txMsg.textContent = '';
    st.txCopy.disabled = false;
    st.txDownload.disabled = false;
    clearTimeout(st.txCopy._timer);
    st.txCopy.textContent = tr('viewer.txCopyBtn');
    st.txCopy.classList.remove('icy-copied');
    // 原文解析失败（或去转义得到新文档）时提供「解析此结果」
    st.txApply.style.display = (st.parseFailed || op === 'unescape') ? '' : 'none';
    st.txOverlay.classList.add('show');
  }

  function closeTx() {
    if (!st.txOverlay) return;
    st.txOverlay.classList.remove('show');
    st.tx = null;
    st.txPreview.textContent = '';
    st.txMore.textContent = '';
    st.txMsg.textContent = '';
  }

  // 快捷键帮助弹层
  function isHelpOpen() {
    return !!(st.helpOverlay && st.helpOverlay.classList.contains('show'));
  }

  function openHelp(opener) {
    if (!st.helpOverlay || isHelpOpen()) return;
    if (opener) {
      st.helpReturn = opener;
    } else {
      const ae = document.activeElement;
      st.helpReturn = (ae && ae !== document.body) ? ae : null;
    }
    st.helpOverlay.classList.add('show');
    if (st.helpBtn) st.helpBtn.setAttribute('aria-expanded', 'true');
    try { st.helpClose.focus(); } catch (e) { /* 忽略 */ }
  }

  function closeHelp() {
    if (!st.helpOverlay || !isHelpOpen()) return;
    st.helpOverlay.classList.remove('show');
    if (st.helpBtn) st.helpBtn.setAttribute('aria-expanded', 'false');
    const back = st.helpReturn && st.helpReturn.isConnected && typeof st.helpReturn.focus === 'function'
      ? st.helpReturn : st.helpBtn;
    st.helpReturn = null;
    if (back) { try { back.focus(); } catch (e) { /* 忽略 */ } }
  }

  function copyTxResult() {
    if (!st.tx) return;
    const text = st.tx.text;
    const sizeText = fmtBytes(st.tx.outBytes);
    const ok = () => {
      st.txCopy.textContent = tr('common.copied');
      st.txCopy.classList.add('icy-copied');
      clearTimeout(st.txCopy._timer);
      st.txCopy._timer = setTimeout(() => {
        st.txCopy.textContent = tr('viewer.txCopyBtn');
        st.txCopy.classList.remove('icy-copied');
      }, 1200);
      st.txMsg.textContent = tr('viewer.txCopyOk', { size: sizeText });
    };
    const fail = (e) => {
      st.txMsg.textContent = tr('viewer.txCopyFail', { msg: (e && e.message) || e });
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, () => {
        if (legacyCopy(text)) ok();
        else fail(new Error(tr('common.clipboardDenied')));
      });
    } else if (legacyCopy(text)) {
      ok();
    } else {
      fail(new Error(tr('common.clipboardDenied')));
    }
  }

  function downloadTxResult() {
    if (!st.tx) return;
    const info = TX_OPS[st.tx.op];
    let url = '';
    try {
      const blob = new Blob([st.tx.text], { type: 'application/json;charset=utf-8' });
      url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'icy-' + info.file + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      st.txMsg.textContent = tr('viewer.txDownloadStarted', { file: info.file });
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* 忽略 */ } }, 10000);
    } catch (e) {
      if (url) { try { URL.revokeObjectURL(url); } catch (e2) { /* 忽略 */ } }
      st.txMsg.textContent = tr('viewer.txDownloadFail', { msg: (e && e.message) || e });
    }
  }

  // 用转换结果替换当前文档并重新解析（解析失败 → 去转义 → 查看树的链路）
  function reloadDocument(text) {
    closeTx();
    setToolBusy(false);
    st.txToken++;
    if (st.worker) {
      try { st.worker.onmessage = null; st.worker.onerror = null; st.worker.terminate(); } catch (e) { /* 忽略 */ }
      st.worker = null;
    }
    // 先替换搜索状态：flushPending 触发的搜索回调会因对象已变而直接返回，不会回写旧模型
    st.search = { q: '', lineMatches: [], rows: [], matchSet: null, idx: -1, curRow: -1, curLine: -1, pendingId: 0 };
    flushPending(tr('viewer.docReloaded'));
    st.pending.clear();
    const errBox = st.root.querySelector('.icy-error');
    if (errBox) errBox.remove();
    st.rawMode = false;
    st.rawRows = null; st.rawRowCount = 0;
    setTreeA11y(true);
    st.rawBtn.classList.remove('icy-active');
    st.spacer.style.display = '';
    st.spacer.style.height = '0px';
    st.spacer.innerHTML = '';
    st.body.scrollTop = 0;
    st.parseFailed = false;
    st.autoUnescaped = false;
    st.looseParsed = false;
    st.dirty = false; st.backBusy = false; st.rawBusy = false; st.textPromise = null;
    st.rawText = String(text == null ? '' : text);
    st.rawBytes = -1;
    notifyDocChange(st.rawText);
    st.total = 0; st.depth = 0; st.parseMs = 0;
    st.kinds = null; st.indents = null; st.keys = null; st.previews = null;
    st.close = null; st.parent = null; st.counts = null;
    st.visible = null; st.isLast = null;
    st.collapsed = new Set();
    st.lineRefs = null; st.rootValue = null;
    st.selLine = -1; st.selParts = []; st.selFlags = [];
    st.selValueText = ''; st.valueState = 'idle';
    st.history = []; st.hIndex = -1;
    updateHistoryButtons();
    if (st.searchInput) st.searchInput.value = '';
    st.countEl.textContent = '';
    st.lastStart = -1; st.lastEnd = -1;
    st.busy = false;
    st.bgTried = false;
    st.channel = null;
    st.statsEl.textContent = tr('viewer.statsParsing');
    st.pathTips.textContent = '';
    showMsg('');
    updatePanel();
    startWorker();
  }

  /* ---------------- 杂项 ---------------- */

  // 原始视图下容器不再是树：临时移除 tree 角色与键盘可聚焦性；切回树视图恢复
  function setTreeA11y(on) {
    if (!st.spacer) return;
    if (on) {
      st.spacer.setAttribute('role', 'tree');
      st.spacer.setAttribute('aria-label', tr('viewer.treeLabel'));
      st.spacer.setAttribute('tabindex', '0');
    } else {
      if (document.activeElement === st.spacer) st.spacer.blur();
      st.spacer.removeAttribute('role');
      st.spacer.removeAttribute('aria-label');
      st.spacer.removeAttribute('tabindex');
      st.spacer.removeAttribute('aria-activedescendant');
    }
  }

  // 切到原始文本视图（幂等）：解析失败时这是唯一能展示的视图
  function showRawView() {
    st.rawMode = true;
    setTreeA11y(false);
    st.rawBtn.classList.add('icy-active');
    buildRawRows();
    st.spacer.style.display = '';
    st.spacer.textContent = '';
    st.spacer.style.height = (st.rawRowCount * RAW_ROW_H) + 'px';
    st.lastStart = -1; st.lastEnd = -1;
    renderRaw(true);
  }

  function hideRawView() {
    st.rawMode = false;
    setTreeA11y(true);
    st.rawBtn.classList.remove('icy-active');
    st.spacer.style.display = '';
    st.spacer.textContent = '';
    st.rawRows = null; st.rawRowCount = 0;
    st.lastStart = -1; st.lastEnd = -1;
    render(true);
  }

  function toggleRaw() {
    if (st.busy) { toast(tr('viewer.toastModSaving')); return; }
    if (st.rawMode) {
      // 没有行模型时退回树视图只会是一片空白：保持原始文本并提示原因
      if (st.parseFailed) { toast(tr('viewer.cannotParseRaw')); return; }
      if (!st.visible) { toast(tr('viewer.parsingWaitSwitch')); return; }
      hideRawView();
      return;
    }
    if (st.rawBusy) return;
    if (!st.dirty) { showRawView(); return; }
    // 修改过的文档：先取回最新全文再展示原始视图，避免看到修改前的旧文本
    st.rawBusy = true;
    st.rawBtn.disabled = true;
    syncRawText().then(
      () => {
        st.rawBusy = false;
        st.rawBtn.disabled = false;
        if (st.mounted && !st.rawMode) showRawView();
      },
      (e) => {
        st.rawBusy = false;
        st.rawBtn.disabled = false;
        if (st.mounted) toast(tr('viewer.getDocFailed', { msg: (e && e.message) || e }));
      }
    );
  }

  function showMsg(msg, info) {
    st.msgEl.textContent = msg || '';
    st.msgEl.classList.toggle('icy-msg-info', !!info);
    clearTimeout(st.msgTimer);
    if (msg) st.msgTimer = setTimeout(() => { st.msgEl.textContent = ''; }, 4000);
  }

  function updateStats() {
    st.statsEl.textContent = tr('viewer.stats', {
      size: fmtBytes(rawByteSize()),
      lines: st.total.toLocaleString(),
      depth: st.depth,
      ms: Math.round(st.parseMs),
    }) +
      (st.looseParsed ? tr('viewer.statsLoose') : '') +
      (st.autoUnescaped ? tr('viewer.statsAutoUnescaped') : '');
    // Chrome 单个元素高度上限约 3355 万像素，超出后虚拟滚动的定位会失真
    if (st.visible && st.visible.length * ROW_H > 33000000) {
      st.statsEl.textContent += tr('viewer.statsTooLarge');
    }
  }

  // 原始文本字节数只算一次（每次"修改/撤销"都会重算统计，不能反复构造几十 MB 的 Blob）
  function rawByteSize() {
    if (st.rawBytes >= 0) return st.rawBytes;
    st.rawBytes = byteSize(st.rawText);
    return st.rawBytes;
  }

  function fmtBytes(n) {
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  // 复制文本到剪贴板：优先异步 Clipboard API，失败或不可用时退回 execCommand。
  // 返回 Promise<boolean>，调用方据此决定是否提示成功/失败（不会在写入被拒时仍显示「已复制」）。
  function copyText(s) {
    return new Promise((resolve) => {
      const useLegacy = () => resolve(legacyCopy(s));
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          const p = navigator.clipboard.writeText(s);
          if (p && typeof p.then === 'function') p.then(() => resolve(true), useLegacy);
          else useLegacy();
        } catch (e) {
          useLegacy();   // 某些环境 writeText 会同步抛错
        }
      } else {
        useLegacy();
      }
    });
  }

  // 退回方案：临时只读 textarea + execCommand('copy')；检查 execCommand 返回值确认真实复制成功，
  // 结束后还原原焦点，避免抢走树 / 面板的键盘焦点。
  function legacyCopy(s) {
    const active = document.activeElement;
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    let ok = false;
    try {
      ta.select();
      ok = !!document.execCommand('copy');
    } catch (e) {
      ok = false;
    } finally {
      ta.remove();
      if (active && typeof active.focus === 'function' && document.contains(active)) {
        try { active.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
      }
    }
    return ok;
  }

  function toast(msg) {
    st.toastEl.textContent = msg;
    st.toastEl.classList.add('show');
    clearTimeout(st.toastTimer);
    st.toastTimer = setTimeout(() => st.toastEl.classList.remove('show'), 1500);
  }

  function showErrorBox(title, msg, tip) {
    const old = st.root.querySelector('.icy-error');
    if (old) old.remove();
    const div = document.createElement('div');
    div.className = 'icy-error';
    div.innerHTML =
      `<span class="icy-err-close">☓</span>` +
      `<div class="icy-err-title">${esc(title)}</div>` +
      `<div class="icy-err-msg">${esc(msg)}</div>` +
      (tip ? `<div class="icy-err-tip">${esc(tip)}</div>` : '');
    div.querySelector('.icy-err-close').addEventListener('click', () => div.remove());
    st.root.appendChild(div);
  }

  function showParseError(msg) {
    st.parseFailed = true;
    st.statsEl.textContent = tr('viewer.parseFailedStats');
    showErrorBox(tr('viewer.parseErrorTitle'), msg, tr('viewer.parseErrorTip'));
    showRawView();
  }

  function showFatal(msg) {
    st.parseFailed = true;
    showErrorBox(tr('viewer.fatalTitle'), msg,
      st.web ? tr('viewer.fatalTipWeb') : tr('viewer.fatalTipExt'));
  }
})();
