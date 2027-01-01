# Icy JSON Handle 隐私政策 / Privacy Policy

**生效日期 / Effective date:** 2027-01-01  
**适用版本 / Applies to:** Icy JSON Handle 1.3.0 及以后版本\
**开发者 / Developer:** Icy JSON Handle（独立开发者 / independent developer）  
**联系方式 / Contact:** [GitHub Issues](https://github.com/panmeibing/icy-json-handle/issues)

> 中文版本在下，English version below.

---

## 中文

### 摘要

**Icy JSON Handle 不收集、不上传、不出售、不共享任何用户数据。** 所有 JSON 解析、渲染、搜索、折叠、复制和编辑都在你的浏览器本地内存中完成，不会离开你的设备。

### 1. 我们处理哪些数据，以及如何处理

本扩展的单一用途是：在浏览器中查看、搜索、折叠、复制和编辑 JSON 数据。为实现该功能，扩展会在本地处理以下内容：

| 数据 | 何时读取 | 用途 | 是否离开设备 / 是否存储 |
|---|---|---|---|
| 当前网页的 JSON 内容 | 仅当页面响应的 `Content-Type` 为 JSON 时，由查看器读取页面文本 | 在浏览器内解析并以树形渲染、搜索、折叠、编辑 | **否**。仅在本地内存中处理，不上传、不写入磁盘或云存储 |
| 页面地址（URL / 域名） | 仅在接管 JSON 页面或独立窗口加载 URL 时读取 | 在窗口标题与界面中显示内容来源；为独立窗口直接请求你输入的 http/https 地址 | **否**。不记录浏览历史，不上传 |
| 你粘贴、拖入或选择的内容 | 仅在你主动操作时读取 | 解析并展示你提供的 JSON 文本或本地文件 | **否**。纯本地处理，不持久化保存 |
| 你在面板中修改的值 | 仅在你点击「修改」时处理 | 更新内存中的 JSON 文档，并支持撤销 / 重做 | **否**。仅修改内存中的副本，不会回写原始网页或服务器（除非你自己复制内容） |
| 本地文件 | 仅在你通过「选择文件」或拖拽主动提供时读取 | 读取文本并在查看器中展示 | **否**。文件不会上传 |

**本扩展不收集**：个人身份信息、健康信息、财务与支付信息、身份验证信息、个人通讯内容、位置信息、网页浏览历史、用户活动（点击、鼠标位置、按键等）以及网站表单内容。

**本扩展不使用**：Cookie、`localStorage`、`IndexedDB`、`chrome.storage` 等任何本地或远程持久化存储；也不集成任何统计、分析、广告、崩溃上报或遥测 SDK。

### 2. 网络通信

- 扩展不会向开发者或任何第三方服务器发送数据。
- 扩展仅在以下两种情况下发起请求，且均由浏览器直接完成：
  1. 读取**扩展安装包内**的本地脚本文件（`src/i18n.js`、`src/core.js`、`src/worker.js`），用于在本机创建解析用 Web Worker，不涉及任何外部网络；
  2. 当你在独立窗口中**主动输入一个 http/https URL** 并点击「加载 URL」时，浏览器直接请求该地址并把响应文本显示在查看器中。该请求不经过开发者服务器，扩展也不会将该地址用于其他目的。
- 扩展不会在后台自动访问任何网站。

### 3. 权限用途说明

| 权限 | 用途 |
|---|---|
| `host_permissions: <all_urls>` | 仅用于在页面加载伊始（`document_start`）运行一个轻量内容脚本，检查页面 `document.contentType` 是否为 JSON。非 JSON 页面不会读取任何页面内容，也不会注入查看器。Firefox 版的主机权限属于可选权限，可在扩展设置中随时撤销或重新授予。 |
| `scripting` | 确认当前页面是 JSON 后，按需向该标签页注入安装包内置的 `content/viewer.css`、`src/i18n.js`、`src/core.js` 与 `content/viewer.js`，用于渲染树形界面。不加载任何远程代码。 |
| `web_accessible_resources`（`content/worker-host.html`） | 扩展源上的 Worker 桥接页：内容脚本把它作为隐藏 iframe 嵌入 JSON 页面，在扩展源内加载同包脚本创建解析用 Web Worker，避免页面 CSP 拦截 Worker 并在扩展错误页产生报错（不发起任何外部请求）。 |
| `webRequest` + `webRequestBlocking`（仅 Firefox 版） | 仅用于在顶层页面响应到达时检查其 `Content-Type`；当它是 `application/json`、`text/json` 或 `application/*+json` 时，把该响应的 `Content-Type` 头改写为 `text/plain; charset=utf-8`，以绕开 Firefox 内置 JSON 查看器对内容脚本注入的阻止，随后由内容脚本确认该页原本是 JSON 后接管渲染。该监听只读取顶层响应的 `Content-Type` 头并在本地改写该显示头，不读取、不存储、不发送任何请求或响应内容，也不阻断或修改任何请求。 |

除上述 Firefox 版专用的响应头改写权限外，扩展没有申请 `tabs`、`cookies`、`downloads`、`history`、`bookmarks`、`management` 等任何额外权限；Chrome / Edge 版不申请 `webRequest` 相关权限。

### 4. 远程代码

本扩展**不使用远程代码**。所有可执行逻辑均随扩展安装包一同分发，不包含 `eval`、动态函数构造、远程脚本加载或由外部服务器下发的可执行内容。

### 5. 数据留存与删除

- 扩展没有任何持久化数据，因此不存在需要删除的账户或云端数据。
- 查看器在内存中的临时数据（当前文档模型、最多 8 个标签页的解析结果缓存、撤销/重做历史、折叠与搜索状态）会随标签页刷新、窗口关闭、扩展重载或浏览器退出而自动清除。
- **关于网页版（非扩展）**：托管在网站上的网页版会为了方便继续上次的工作，在你本机浏览器的 IndexedDB（不可用时退回 localStorage）保存**最近一次输入的 JSON 文本**（最多 1 条、不超过 32M 字符）。数据只存于本机浏览器、不会上传；点「清空」或清空输入框即可删除。扩展本体与独立窗口不保存任何输入内容。

### 6. 数据出售与共享

本扩展不收集数据，因此不会出售、出租、交易或以任何形式向第三方共享用户数据；也不会将数据用于广告、用户画像、信用评估或与本扩展单一用途无关的目的。

### 7. 安全性

- 所有来自 JSON 的内容在渲染时都作为纯文本进行 HTML 转义，不会执行 JSON 中的任何脚本或标记。
- 扩展不加载外部资源，不执行远程代码，攻击面限于浏览器自身的扩展沙箱。

### 8. 儿童隐私

本扩展不面向儿童，也不会有意收集任何人的个人信息（包括 13 岁以下儿童的信息）。

### 9. 政策变更

如果本政策发生变更，我们会在本页面更新内容与生效日期，并在扩展的新版本说明中注明。重大变更会在版本发布前于本页面显著位置提示。

### 10. 联系我们

如对本隐私政策或本扩展的数据处理方式有任何疑问，请通过 GitHub Issues 联系我们：

<https://github.com/panmeibing/icy-json-handle/issues>

---

## English

### Summary

**Icy JSON Handle does not collect, transmit, sell, or share any user data.** All JSON parsing, rendering, searching, collapsing, copying, and editing happen entirely in your browser's local memory and never leave your device.

### 1. What data we process and how

The extension's single purpose is to view, search, collapse, copy, and edit JSON data in the browser. To provide this functionality, the extension processes the following locally:

| Data | When it is accessed | Purpose | Leaves the device / stored? |
|---|---|---|---|
| JSON content of the current page | Only when a page is served with a JSON `Content-Type`; the viewer reads the page text | Parse and render the JSON tree, search, collapse, and edit | **No.** Processed in memory only; never uploaded or written to disk or cloud storage |
| Page address (URL / host) | Only when taking over a JSON page or loading a URL in the popup window | Display the content source in the window title/UI; fetch a URL you explicitly enter directly from the browser | **No.** No browsing history is recorded or uploaded |
| Content you paste, drop, or choose | Only when you explicitly do so | Parse and display the JSON text or local file you provided | **No.** Local processing only; nothing is persisted |
| Values you edit in the panel | Only when you click "Modify" | Update the in-memory JSON document and support undo/redo | **No.** Only the in-memory copy is changed; the original page or server is never written to (unless you copy the content yourself) |
| Local files | Only when you pick or drag a file yourself | Read as text and display in the viewer | **No.** Files are never uploaded |

**The extension does not collect**: personally identifiable information, health information, financial and payment information, authentication information, personal communications, location, web history, user activity (clicks, mouse position, keystrokes, etc.), or website form content.

**The extension does not use**: cookies, `localStorage`, `IndexedDB`, `chrome.storage`, or any other local/remote persistent storage; nor does it embed any analytics, advertising, crash-reporting, or telemetry SDKs.

### 2. Network communication

- The extension sends no data to the developer or any third-party server.
- Requests are made only in the following two cases, both directly by your browser:
  1. Reading **bundled local scripts** (`src/i18n.js`, `src/core.js`, `src/worker.js`) from the extension package to build an on-device Web Worker for parsing. No external network is involved.
  2. When you **explicitly enter an http/https URL** in the popup window and click "Load URL", the browser requests that address directly and shows the response in the viewer. This request does not pass through the developer's servers, and the address is not used for any other purpose.
- The extension never accesses websites automatically in the background.

### 3. Permission justification

| Permission | Why it is needed |
|---|---|
| `host_permissions: <all_urls>` | Used solely to run a tiny content script at `document_start` that checks whether `document.contentType` is JSON. On non-JSON pages no page content is read and no viewer is injected. In Firefox, host permissions are optional and can be revoked or re-granted at any time in the extension settings. |
| `scripting` | After confirming a page is JSON, injects the bundled `content/viewer.css`, `src/i18n.js`, `src/core.js`, and `content/viewer.js` into that tab on demand to render the tree UI. No remote code is loaded. |
| `web_accessible_resources` (`content/worker-host.html`) | An extension-origin worker bridge page: the content script embeds it as a hidden iframe on JSON pages and creates the parsing Web Worker from bundled scripts inside the extension origin, so page CSP cannot block the Worker or leave CSP errors in the extension's error page (no external requests). |
| `webRequest` + `webRequestBlocking` (Firefox version only) | Used solely to inspect the `Content-Type` of top-level page responses; when it is `application/json`, `text/json`, or `application/*+json`, the response's `Content-Type` header is rewritten to `text/plain; charset=utf-8` so that Firefox's built-in JSON viewer does not block the content script from being injected; the content script then confirms the page was originally JSON before taking over rendering. The listener only reads the `Content-Type` header of top-level responses and rewrites that display header locally; it does not read, store, send, block, or otherwise modify any request or response content. |

Apart from the Firefox-only response-header rewrite permission above, the extension does not request `tabs`, `cookies`, `downloads`, `history`, `bookmarks`, `management`, or any other permission; the Chrome / Edge version does not request `webRequest` permissions.

### 4. Remote code

This extension **does not use remote code**. All executable logic ships inside the extension package; there is no `eval`, dynamic function construction, remote script loading, or executable content pushed from an external server.

### 5. Data retention and deletion

- The extension stores no persistent data, so there is no account or cloud data to delete.
- In-memory temporary state (the current document model, a cache of up to 8 parsed tabs, undo/redo history, collapse and search state) is cleared automatically when the tab is refreshed, the window is closed, the extension is reloaded, or the browser exits.
- **Note on the web version (not the extension)**: to make it easy to continue where you left off, the hosted web version saves the **most recent JSON text you entered** in your browser's local IndexedDB (falling back to localStorage if unavailable) — a single record of up to 32M characters. The data stays in your browser and is never uploaded; clearing the input or clicking "Clear" deletes it. The extension itself and its standalone window store nothing.

### 6. Sale and sharing of data

Because no data is collected, it is never sold, rented, traded, or shared with third parties, and is never used for advertising, profiling, creditworthiness, or any purpose unrelated to the extension's single purpose.

### 7. Security

- All JSON-derived content is HTML-escaped as plain text when rendered; scripts or markup inside JSON are never executed.
- The extension loads no external resources and executes no remote code, keeping its attack surface within the browser's extension sandbox.

### 8. Children's privacy

The extension is not directed at children and does not knowingly collect personal information from anyone, including children under 13.

### 9. Changes to this policy

If this policy changes, we will update this page and the effective date, and note the change in the extension's release notes. Material changes will be highlighted on this page before the release.

### 10. Contact

If you have any questions about this privacy policy or how the extension handles data, please contact us via GitHub Issues:

<https://github.com/panmeibing/icy-json-handle/issues>
