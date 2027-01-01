# v1.3.0 — 中英双语界面 + Firefox 适配

本次更新为扩展、独立窗口与网页版加入中英文双语界面：界面会自动跟随浏览器语言，中文环境显示简体中文，英文及其他语言环境显示英文；同时新增 Firefox（Firefox 140+）版本。建议所有 1.2.0 用户升级。

## 中英双语界面

- **自动选择语言**：扩展读取 `chrome.i18n.getUILanguage()`（浏览器界面语言），网页版读取 `navigator.language`；以 `zh` 开头显示简体中文，其余语言（英语、日语、德语等）显示英文。
- **全界面覆盖**：入口页（`standalone.html` / 网页版 `index.html`）、独立窗口、查看器工具栏、详情面板、搜索栏、文本工具结果弹层、帮助与快捷键弹层、按钮提示、Toast 与状态栏均接入多语言，共 278 条中英文案。
- **错误信息同步语言**：解析失败（严格 / 宽松 JSON）、文本工具失败、Worker 与后台通道错误均按当前界面语言显示；入口页、Worker 与后台之间会传递当前语言，保证错误提示不会中英文混杂。
- **扩展清单本地化**：新增 `_locales/zh_CN/messages.json`（默认语言）与 `_locales/en/messages.json`；`manifest.json` 设置 `default_locale: "zh_CN"`，扩展名称、简介与工具栏提示改为 `__MSG_extName__`、`__MSG_extDescription__`、`__MSG_extActionTitle__`，Chrome / Edge 按浏览器语言显示对应文案。
- **网页版同步支持**：`src/i18n.js` 同时用于扩展与网页版，`scripts/build-web.mjs` 已将其纳入 `dist/web/`；静态页面文案改为 `data-i18n` 属性由脚本按语言替换。
- **便于扩展新语言**：所有界面文案集中在 `src/i18n.js`（中英两份语言表），后续新增语言只需补充该文件与 `_locales/<locale>/messages.json`。

## Firefox 适配（同一版本号）

- **新增 Firefox 版本**：`node scripts/package.mjs --firefox` 生成 `dist/icy-json-handle-1.3.0-firefox.zip` 与解压目录 `dist/firefox/`（Chrome / Edge 的 ZIP 与 CRX 不变）。
- **事件页后台**：Firefox 版清单使用 `background.scripts` 按顺序预加载 `src/i18n.js`、`src/core.js`、`background.js`，并写入 `browser_specific_settings.gecko`（ID `icy-json-handle@panmeibing.github.io`、`strict_min_version: 140.0`、`data_collection_permissions.required: ["none"]`）。
- **绕开内置 JSON 查看器**：Firefox 内置 JSON 查看器会阻止内容脚本注入，Firefox 版由后台把顶层 JSON 响应（`application/json`、`text/json`、`application/*+json`）的 `Content-Type` 改写为 `text/plain`（仅影响显示，不读取、不阻断、不转发内容），内容脚本向后台确认原本是 JSON 后才接管；普通 `text/plain` 页面不受影响。
- **主机权限提示**：Firefox MV3 默认将 `host_permissions` 视为可选权限。独立窗口新增「允许访问网页」提示条，授权后隐藏并反馈结果；可在 `about:addons` 的扩展权限中撤销/恢复，状态实时同步；未授权时「加载 URL」会提示先授权。
- **跨浏览器兼容**：Firefox 注入查看器时不使用 `scripting` 的 `documentIds`；内容脚本沙箱中 `src/i18n.js` 同时将 `__ICY_I18N__` 挂载到 `self` 与 `window`。
- **权限与隐私**：Firefox 版额外申请 `webRequest` 与 `webRequestBlocking`（仅用于上述顶层 JSON 响应头改写）；`PRIVACY.md` / `docs/privacy.html` 已同步说明。

## 兼容与修复

- 原有功能与快捷键保持不变：虚拟滚动、Worker 解析与搜索、折叠、复制、编辑与撤销 / 重做、宽松 JSON、文本工具、网页版记住上次内容、键盘导航与 ARIA 均不受影响。
- 构建与打包脚本同步校验 `src/i18n.js`、`_locales` 与 `default_locale`，缺失时打包会直接报错。
- 商店截图的示例版本号更新为 1.3.0（截图界面保持中文，与默认语言一致）。

## 升级方式

- **Chrome 扩展**：在 Chrome 应用商店更新，或下载 `icy-json-handle-1.3.0.zip` 解压后在 `chrome://extensions` 加载 / 上传；从源码加载的请在扩展管理页点击「刷新」。
- **360 浏览器**：上传 `icy-json-handle-1.3.0.crx`（与 ZIP 同一份代码，扩展 ID 保持不变）。
- **Firefox**：使用 `node scripts/package.mjs --firefox` 生成的 `dist/icy-json-handle-1.3.0-firefox.zip`（AMO 签名后的 `.xpi` 正式安装），或 `about:debugging#/runtime/this-firefox` 临时载入 `dist/firefox/manifest.json`。
- **网页版**：重新部署仓库内的 `dist/web/` 目录（可用 `node scripts/build-web.mjs` 生成）。
- Chrome / Edge 版权限未新增；Firefox 版额外使用 `webRequest` + `webRequestBlocking` 做顶层 JSON 响应头改写（详见隐私政策）；隐私政策已更新适用版本、注入脚本说明（补充 `src/i18n.js`）与 Firefox 权限说明。
