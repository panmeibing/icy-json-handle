# Chrome Web Store 上架文案与提审资料

> 适用版本：**1.3.0** · 素材与文案均由扩展真实渲染/实现生成，可直接复制到 Chrome Web Store Developer Dashboard 对应字段。
> 文中所有“中文”内容用于默认语言（简体中文），“English” 用于第二语言（英语，可选但建议填写）。

---

## 0. 提交前检查清单

### 账号与付款提示（个人开发者）

- **注册费**：Chrome Web Store 开发者账号为一次性 **US$5**（无年费）；需开启 Google 账号两步验证。
- **付费地区**：Google Payments 的国家/地区列表不包含中国大陆；请在付款页选择实际支持的地区（如中国香港）并使用可用的 Visa / Mastercard 外币信用卡，以提交当天后台提供的选项为准，不要填写与持卡人不符的虚假信息。
- **Trader / Non-Trader 声明（欧盟 DSA）**：纯个人、免费、非商业经营选 **Non-Trader**；若后续收费或导流需补充 Trader 信息。
- **发布数量**：新账号默认最多同时发布 2 个扩展，后续可在后台申请提升。

### 必做步骤

- [ ] **推送代码**：把本轮新增文件（`PRIVACY.md`、`docs/`、`store/`、`scripts/`、`.gitignore` 等）提交并推送到 GitHub。
- [ ] **开启 GitHub Pages**：仓库 `Settings → Pages → Build and deployment`，Source 选 `Deploy from a branch`，Branch 选 `main` / `/docs`，保存后访问并确认隐私政策可公开打开：
  `https://panmeibing.github.io/icy-json-handle/privacy.html`
- [ ] **打包**：在仓库根目录运行 `node scripts/package.mjs`，生成 `dist/icy-json-handle-1.3.0.zip`；确认终端输出的“文件清单”不含 `test/`、`store/`、`scripts/`、`docs/`。
- [ ] **真实安装回归**：用生成的 ZIP 或“加载已解压的扩展程序”在 Chrome 中重新加载；按下方「Test instructions」走一遍（JSON 页面接管、搜索、折叠、修改、独立窗口粘贴/拖入/URL、多窗口并排）。
- [ ] **创建商店项目**：Chrome Web Store Developer Dashboard → 新建项目 → 上传 ZIP。
- [ ] **填写商品详情**：复制本文件 §1 的字段，上传 §2 的图片素材。
- [ ] **填写隐私权惯例**：复制 §3 的单一用途、权限理由、数据使用说明。
- [ ] **填写测试说明**：复制 §4 的 Test instructions。
- [ ] **提交审核**：新开发者 + `<all_urls>` 通常需要几天到 1–2 周，留意注册邮箱。

---

## 1. 商品详情（Store listing）

| 字段 | 填写内容 |
|---|---|
| 名称（≤45 字符） | `Icy JSON Handle` |
| 简短说明（≤132 字符） | `流畅查看、搜索、折叠、复制和编辑大型 JSON：虚拟滚动 + Worker 解析，支持多开独立窗口并排对比。`（54 字符） |
| Short description (English, ≤132 chars) | `View, search, collapse, copy, and edit huge JSON with virtual scrolling, Worker parsing, and standalone compare windows.`（120 字符） |
| 类别 | `Developer Tools`（开发者工具） |
| 语言 | 中文（简体）与 English；界面自动跟随浏览器语言 |
| 官方网站 | `https://github.com/panmeibing/icy-json-handle` |
| 支持网站 | `https://github.com/panmeibing/icy-json-handle/issues` |
| 隐私政策网址 | `https://panmeibing.github.io/icy-json-handle/privacy.html` |
| 图标（128×128） | `store/icon-store-128.png`（也可用 `icons/icon128.png`） |

### 详细说明（中文）

```text
Icy JSON Handle 是一款专注大型 JSON 的浏览器查看器：即使面对数十万行、数 MB 的 JSON，也能像浏览普通网页一样流畅地滚动、搜索和折叠。

【为什么更快？】
• 虚拟滚动：无论 JSON 有多少行，页面始终只渲染视口附近的少量节点，DOM 节点数保持恒定。
• Worker 解析：解析与扁平化在后台线程完成，不阻塞页面和滚动。
• 扁平行模型：折叠大型数组只需一次标记，无需遍历内部内容。

【主要功能】
• 自动接管 JSON 页面：访问 Content-Type 为 application/json 的地址，即可直接以树形查看，键名、字符串、数字、布尔值、null 清晰着色。
• 独立窗口：点击工具栏图标打开独立解析窗口，不依赖浏览器标签页；可粘贴 JSON 文本、选择或拖入本地文件，或加载 http/https JSON 地址。再次点击图标可打开多个窗口并排对比，关闭窗口即释放内存。查看器顶部提供「← 返回输入」（或 Alt+←），可随时回到输入页继续编辑、格式化或复制。
• 树形查看与折叠：点击方框图标或双击整行折叠/展开；支持折叠当前、展开当前、折叠全部、展开全部。
• 选中与详情面板：点击节点显示 Path / Key / Value，一键复制路径、键名或值；URL 字符串可直接点击 Link 跳转；面板可收起为右上角小方块。
• 全文搜索：同时搜索键名与值，命中自动展开祖先，Enter / Shift+Enter 逐个跳转，按 / 快速聚焦搜索框。
• 轻量编辑：在面板中修改节点值并写回当前查看的文档，支持多步撤销与重做；修改后自动重映射折叠状态与搜索结果。
• 键盘导航与帮助：树内方向键移动、←/→ 折叠与父子跳转、Home/End、PageUp/PageDown、Enter/Space 折叠展开，`/` 搜索、`?` 打开快捷键帮助；入口页右上角也有「帮助」按钮集中展示使用提示与快捷键。
• 宽松 JSON：粘贴 Python 对象或 JS 对象字面量（单引号、`None` / `True` / `False`、未加引号的键、尾逗号、注释等）也能直接查看与格式化，自动输出标准 JSON。
• 文本工具：粘贴后直接在输入框下方一键格式化（2 空格缩进）、压缩（单行）、去转义、Unicode转中文、复制全文，结果写回输入框，确认后再查看树形结构；查看器面板底部也可继续使用（超过 5 MB 的文档会提示跳过，以保证流畅）。
• 显示选项：显示值、显示数组长度、类型图标（{} [] "" # ✓ ∅）、文件夹风格；自动适配系统深色模式。
• 中英双语：界面自动跟随浏览器语言（中文环境显示简体中文，其他语言显示英文），入口页、查看器、帮助、按钮提示与报错信息均为对应语言。
• 状态信息：体积 · 总行数 · 嵌套深度 · 解析耗时；超长字符串以 120 字符预览呈现，完整值可随时复制。
• 隐私友好：所有解析与编辑都在你的浏览器本地内存中完成，不联网、不上传、不保存你的数据。

【使用提示】
• 打开本地 file:// 的 JSON 文件前，需在扩展详情页开启「允许访问文件网址」。
• 超长字符串在树中仅显示前 120 个字符的预览；在面板中可查看/复制完整值。
• 修改仅作用于当前查看的内存副本，不会回写原始网页或服务器；如需保留请自行复制。

Icy JSON Handle 是独立开发的第三方扩展，与任何其他产品无关联，也不代表任何第三方。
```

### Description (English)

```text
Icy JSON Handle is a JSON viewer built for large payloads: scroll, search, and collapse hundreds of thousands of lines as smoothly as an ordinary web page.

WHY IT'S FAST
• Virtual scrolling keeps the DOM tiny no matter how large the JSON is.
• Parsing and flattening run in a Web Worker so the page stays responsive.
• A flat row model collapses huge arrays with a single marker, without walking their contents.

FEATURES
• Automatic JSON page takeover: pages served with Content-Type: application/json are rendered as a color-coded, collapsible tree.
• Standalone windows: click the toolbar icon to open an independent viewer window. Paste JSON text, pick or drop a local file, or load an http/https JSON URL. Open as many windows as you like to compare files side by side; closing a window frees its memory. A "← Back to input" bar (or Alt+←) at the top of the viewer returns to the input screen with the current document filled in.
• Tree viewing and collapsing: click the box icon or double-click a row; collapse/expand current, collapse all, expand all.
• Details panel: click a node to see Path / Key / Value and copy any of them; URL strings get a Link shortcut; collapse the panel into a small corner button.
• Full-text search over keys and values: matches auto-expand their ancestors, Enter / Shift+Enter jumps between hits, press / to focus the search box.
• Light editing: edit a node value in the panel, with multi-step undo and redo; collapse state and search results are remapped after edits.
• Keyboard navigation & help: arrow keys move / collapse / expand, Home/End, PageUp/PageDown, Enter/Space; `/` focuses search and `?` opens the shortcut sheet; the entry page also has a Help button at the top-right.
• Forgiving JSON: paste Python objects or JS object literals (single quotes, `None` / `True` / `False`, unquoted keys, trailing commas, comments) and view or format them as standard JSON.
• Text tools: right under the paste box, one-click Format (2-space indent), Minify, Unescape, Unicode-to-Chinese, and Copy write the result back into the input before viewing; the same tools also remain at the bottom of the viewer panel. Documents over 5 MB are skipped with a notice to stay responsive.
• Display options: values, array lengths, type icons, folder style; automatic dark mode.
• Bilingual UI: follows your browser language automatically (Simplified Chinese for Chinese, English otherwise) across the entry page, viewer, help, tooltips and error messages.
• Stats: size, total lines, nesting depth, parse time. Very long strings are previewed at 120 characters; the full value is available on demand.
• Privacy-friendly: all parsing and editing happen locally in your browser's memory. Nothing is uploaded, stored, or shared.

TIPS
• To open local file:// JSON files, enable "Allow access to file URLs" on the extension details page.
• Edits change only the in-memory copy shown in the viewer; the original page or server is never modified.

Icy JSON Handle is an independently developed extension and is not affiliated with or endorsed by any third-party product.
```

### 版本说明（What's new，中文）

```text
版本 1.3.0 更新
• 中英双语界面：自动跟随浏览器界面语言，中文环境显示简体中文，英文及其他语言环境显示英文；覆盖入口页、独立窗口、查看器、帮助与快捷键面板、按钮提示，以及解析 / 转换错误信息。
• 扩展清单本地化：扩展名称、简介与工具栏提示通过 _locales 提供中英文，Chrome / Edge 会根据浏览器语言自动显示对应文案。
• 错误信息同步语言：Worker 与后台解析失败、文本转换失败的提示与当前界面语言保持一致。
• 其他功能保持不变：快捷键与键盘导航、搜索、折叠、编辑、宽松 JSON、文本工具、网页版记住上次内容等均照常使用。
```

### Release notes (English)

```text
What's new in 1.3.0
• Bilingual interface (Chinese & English): follows your browser language automatically — Simplified Chinese for Chinese UI, English for English and all other languages — across the entry page, standalone window, viewer, help and shortcut sheets, button tooltips, and parse/convert errors.
• Localized extension manifest: the extension name, description and toolbar tooltip are provided in Chinese and English via _locales; Chrome/Edge picks the right one for your browser language.
• Errors follow the UI language: Worker and background failures for parsing or text tools now report messages in the active interface language.
• Everything else works as before: keyboard shortcuts, search, collapse, editing, forgiving JSON, text tools, and web-version restore.
```

---

## 2. 图片素材清单

| 文件 | 尺寸 / 格式 | 用途 | 画面说明 |
|---|---|---|---|
| `store/icon-store-128.png` | 128×128 PNG（满底不透明） | 商店图标 | 蓝色圆角方块 + 白色 `{ J }`，无透明边角，避免商店裁切露白 |
| `store/screenshots/01-tree-panel.png` | 1280×800 PNG | 截图 1 | 树形主视图：面板展开、节点选中、Path/Key/Value 与统计信息 |
| `store/screenshots/02-search.png` | 1280×800 PNG | 截图 2 | 全文搜索：关键词高亮、命中计数、面板展开 |
| `store/screenshots/03-collapse-style.png` | 1280×800 PNG | 截图 3 | 折叠 + 图标/文件夹风格：展示折叠能力与显示开关 |
| `store/screenshots/04-standalone-entry.png` | 1280×800 PNG | 截图 4 | 独立窗口入口页：输入框与文本工具（格式化 / 压缩 / 去转义 / Unicode转中文）、复制 / 清空 / 查看 JSON、选择文件、加载 URL |
| `store/screenshots/05-large-json.png` | 1280×800 PNG | 截图 5 | 约 34 万行 / 4MB 大 JSON：体积、行数、深度、解析耗时 |
| `store/promo/small-440x280.png` | 440×280 PNG | 小宣传图（Chrome / Edge **必填**） | 图标 + 名称 + 一句话卖点 |
| `store/promo/large-1400x560.png` | 1400×560 PNG | 大宣传图（Microsoft Edge 应用商店**必填**） | 品牌卖点 + 文本工具标签 + 真实界面预览 |

> Firefox 版（`node scripts/package.mjs --firefox`，见 `docs/release.md`）同样可复用本文件中的名称、简介、详细说明与截图；AMO 在线提交无需上传宣传图，Summary 限 250 字符。

> 说明：Chrome Web Store 要求至少 1 张、最多 5 张截图，尺寸 1280×800 或 640×400；小宣传图 440×280 为必填。Microsoft Edge 应用商店另外要求一张大宣传图 1400×560。截图与宣传图全部由扩展真实渲染生成，演示数据为虚构内容，不含第三方素材。

---

## 3. 隐私权惯例（Privacy practices）

### 3.1 单一用途说明（Single purpose）

**中文：**
```text
查看、搜索、折叠、复制和编辑 JSON 数据：Icy JSON Handle 将 JSON 页面（以及在独立窗口中打开的 JSON 文本、文件或 URL）渲染为适合超大数据量的交互式树形视图，并提供搜索、折叠、复制和本地编辑能力。
```

**English:**
```text
View, search, collapse, copy and edit JSON data: Icy JSON Handle renders JSON pages (and JSON text, files or URLs opened in its standalone window) as an interactive tree view optimized for very large payloads.
```

### 3.2 权限理由（Permission justification）

**中文参考：**

- **主机权限 `<all_urls>`**：扩展仅有一个轻量内容脚本，在页面 `document_start` 时检查 `document.contentType` 是否为 JSON；若不是 JSON，脚本立即返回，不读取页面内容、不注入任何东西。若确认为 JSON，才由后台按需注入安装包内的查看器（`viewer.css`、`core.js`、`viewer.js`）来渲染树形视图。因为 JSON 可能由任意域名或路径返回，且只有先运行脚本才能判断页面是否为 JSON，所以需要覆盖所有网站的主机权限。
- **`scripting`**：确认当前页面为 JSON 后，向该标签页注入安装包内置的 `content/viewer.css`、`src/core.js`、`content/viewer.js`。只注入随包分发的文件，不加载、不执行任何远程或动态生成的代码。
- **`web_accessible_resources`（`content/worker-host.html`）**：扩展源上的 Worker 桥接页。内容脚本把它作为隐藏 iframe 嵌入 JSON 页面，在扩展源内加载同包脚本创建解析用 Web Worker，避免页面 CSP 拦截 Worker 并在扩展错误页产生报错。不请求任何外部资源。

**English（建议直接粘贴到后台权限理由输入框）：**

```text
Host permission (<all_urls>):
The extension's only content script runs at document_start on all pages solely to check document.contentType. If the page is not served as JSON, the script returns immediately without reading page content and without injecting anything. If the page is JSON, the script asks the background service worker to inject the bundled viewer (content/viewer.css, src/core.js, content/viewer.js) into that tab to display the JSON tree. Broad host access is required because JSON can be served from any domain or path, and the content script must run first to detect it; there is no narrower match pattern that covers arbitrary JSON endpoints.

Scripting permission:
Used to inject the bundled content/viewer.css, src/core.js and content/viewer.js into the current tab after document.contentType confirms the page is JSON. Only files packaged inside the extension are injected; no remote or dynamically evaluated code is used.

web_accessible_resources (content/worker-host.html):
This extension-origin bridge page is embedded by the content script as a hidden iframe on JSON pages. It creates the parsing Web Worker from bundled scripts inside the extension origin, so the page's Content Security Policy cannot block the Worker or leave CSP errors in the extension's error page. No external or remote resources are loaded.
```

> 若后台为每个权限提供单独输入框，按上面的分段分别粘贴即可。
>
> **Firefox 版补充**：`node scripts/package.mjs --firefox` 生成的 Firefox 包额外申请 `webRequest` 与 `webRequestBlocking`，仅用于把顶层 JSON 响应的 `Content-Type` 改写为 `text/plain`（Firefox 内置 JSON 查看器会阻止内容脚本注入；改写只影响显示头，不读取、不阻断、不转发请求或响应体），并在 Firefox 中由用户授予网站访问权限。Chrome / Edge 包不包含这两个权限。AMO 提交时的权限理由可填写：
>
> ```text
> webRequest / webRequestBlocking (Firefox only):
> Firefox's built-in JSON viewer prevents WebExtension content scripts from being injected into JSON documents. When a top-level page response has a JSON Content-Type (application/json, text/json, or application/*+json), the extension rewrites that response's Content-Type header to text/plain so the page renders through the normal pipeline; the content script then confirms the page was originally JSON before taking over. The listener only inspects the Content-Type header of top-level (main_frame) responses and rewrites that display header locally; it does not read, store, block, or transmit any request or response content, and no remote code or external server is involved.
> ```

### 3.3 数据使用披露（Data usage）

**推荐选择：** 数据类型均不勾选（不收集任何用户数据），并勾选三项承诺。

- [ ] 不收集任何数据类型（扩展不向任何服务器传输、也不持久化存储用户数据）
- [x] 我不会将用户数据出售或转让给第三方（除经批准的使用情形外）
- [x] 我不会将用户数据用于与本扩展单一用途无关的目的
- [x] 我不会使用或转让用户数据来确定信用度或用于放贷目的

**若后台提供“数据使用说明”文本框，可填写：**

```text
Icy JSON Handle does not collect or transmit any user data. JSON content is read and processed locally in browser memory only when a page is served as JSON or when the user explicitly pastes/drops/loads content in the standalone window. Nothing is sent to the developer or third parties, and nothing is stored. The extension uses no cookies, localStorage, chrome.storage, analytics, or remote code. (The hosted web version, which is not the extension, optionally saves the most recent input text in the browser's local IndexedDB — falling back to localStorage — to restore it after a reload; it is never uploaded and Clear deletes it.)
```

> 说明：本扩展不使用 Cookie、`localStorage`、`IndexedDB`、`chrome.storage`、统计 SDK 或任何持久化存储；在扩展页面中读取 JSON 文本仅用于当前视图渲染与内存编辑。仓库内另提供的**网页版**（非扩展）会为方便续用而在本机保存最近一次输入的文本（见渠道说明），扩展本体与独立窗口不保存任何内容。

### 3.4 远程代码（Remote code）

- 是否使用远程代码：**否（No, I am not using remote code）**
- 如后台要求说明，可填写：

```text
No remote code. All executable logic is bundled in the extension package. The Web Worker for parsing is created from bundled scripts (src/worker.js + src/core.js) inside a hidden extension-origin iframe, and no eval, remote script loading, or server-delivered code is used.
```

### 3.5 隐私政策

- 隐私政策网址：`https://panmeibing.github.io/icy-json-handle/privacy.html`
- 仓库内源文件：`PRIVACY.md`、`docs/privacy.html`（GitHub Pages 部署自 `docs/`）。

---

## 4. 审核测试说明（Test instructions）

```text
No account or sign-in is required. Everything works offline except loading a URL the tester explicitly enters.

A. Automatic JSON page view
1. Open https://httpbin.org/json or https://api.github.com/repos/panmeibing/icy-json-handle (both return Content-Type: application/json).
2. The page is replaced by a collapsible JSON tree with a panel in the top-right corner (collapsed by default; click the small square to expand it).
3. Click a node to see Path / Key / Value in the panel. Click the box icon or double-click a row to collapse/expand. Press "/" and type a keyword to search; press Enter / Shift+Enter to jump between matches. Open a non-JSON page (e.g. https://example.com) to confirm the extension does nothing there.

B. Standalone windows (no browser tab required)
1. Click the Icy JSON Handle toolbar icon. A popup window opens with a text area, "Choose file…", and a URL field.
2. Paste any JSON text (e.g. {"hello":"world","items":[1,2,3]}) and click "View JSON" (or Ctrl/Cmd+Enter). The same viewer UI renders inside the window. Click "← 返回输入" at the top-left (or press Alt+←) to return to the input screen with the current document filled in, then view it again.
3. On the entry screen, click "Format" / "Minify" / "Unescape" / "Unicode to Chinese" to the left of "Copy": the result is written back into the input box; "Copy" (next to "Clear") copies the full text (even when showing a 64 KB read-only preview), then click "View JSON" to render it. The same tools also appear at the bottom of the panel after viewing (result dialog with preview + Copy / Download .json; re-parse after unescaping). Documents over 5 MB show a notice instead of running.
4. Paste an escaped JSON text such as {\"a\":1} and click "View JSON": it is automatically unescaped and rendered (the stats line notes the auto unescape).
5. Paste a Python-style object such as {'name': 'demo', 'ok': True, 'items': [1, 2,],} and click "View JSON": it is parsed via the forgiving parser and rendered as a tree. You can also click "Format" or "Minify" and confirm the result is standard JSON instead of an error.
6. Click "Help" at the top-right of the entry page to see usage tips and shortcuts; inside the viewer press "/" to search, arrow keys to move, "?" for the shortcut sheet and Esc to close it.
7. Language check: with Chrome set to English, the entry page, viewer, help and error messages appear in English; with Chrome set to Simplified Chinese they appear in Chinese.
8. Close the window. Click the toolbar icon again to open a second window, load different JSON in each, and compare them side by side.

C. Local processing
Open DevTools → Network and repeat steps A and B: no requests to any server are made by the extension. When testing "Load URL", only the URL entered by the tester is requested, directly by the browser.
```

---

## 5. 提交后的常见审核反馈与应对

| 反馈 | 应对 |
|---|---|
| 询问为什么需要 `<all_urls>` | 指向 §3.2 的英文说明；必要时补充一段 20–30 秒录屏：打开 `https://httpbin.org/json` 自动渲染、打开 `https://example.com` 无任何变化。 |
| 要求说明远程代码 | 使用 §3.4 文案：所有代码随包分发，Worker 仅在扩展源 iframe 内由包内 `src/worker.js`、`src/core.js` 创建。 |
| 要求提供隐私政策可访问 URL | 确认 GitHub Pages 已部署，`https://panmeibing.github.io/icy-json-handle/privacy.html` 未登录可打开；或临时用仓库 Raw 链接。 |
| 提示图标有透明边角 | 上传 `store/icon-store-128.png`（满底不透明版本），不要用带透明圆角外沿的 `icons/icon128.png`。 |
| 提示截图尺寸不符 | 重新用 `node scripts/capture-screenshots.mjs` 生成 1280×800、440×280 与 1400×560 素材。 |

---

## 6. 文件索引

```text
PRIVACY.md                         隐私政策源文件（中英双语）
docs/index.html                    产品落地页（GitHub Pages 首页）
docs/privacy.html                  隐私政策静态页（商店填写的隐私政策 URL）
store/listing.md                   本文件：上架文案、权限理由、提审资料
store/icon-store-128.png           商店图标（128×128，满底不透明）
store/screenshots/01..05*.png      5 张商店截图（1280×800）
store/promo/small-440x280.png      小宣传图（440×280）
store/promo/large-1400x560.png     大宣传图（1400×560，Microsoft Edge 应用商店）
store/demo.json                    截图与演示用虚构 JSON 数据
_locales/zh_CN/messages.json       扩展清单中文本地化（默认语言）
_locales/en/messages.json          扩展清单英文本地化
src/i18n.js                        中英双语界面文案与语言自动选择（扩展 / 网页版共用）
scripts/package.mjs                打包脚本：生成可上传的 ZIP 并校验内容
scripts/capture-screenshots.mjs    截图脚本：无头 Chrome 复现商店素材
```
