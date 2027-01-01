# Icy JSON Handle

一个为**大型 JSON** 优化的浏览器扩展（Chrome / Edge / Firefox，Manifest V3），同时提供**无需安装的网页版**。
灵感来自 JSON-handle，但针对它"数据量大就卡死"的核心痛点重新设计了渲染架构。

## 网页版（无需安装扩展）

直接复用扩展的查看器内核（`content/viewer.js`、`content/viewer.css`、`src/i18n.js`、`src/core.js`、`src/worker.js`、`src/entry.js`、`standalone.css`），
网页专用外壳只有 `web/index.html` 与 `web/web.css`（入口逻辑 `src/entry.js` 与扩展独立窗口共用同一份），可部署到任何静态服务器（Nginx / GitHub Pages / 对象存储）。

```bash
node scripts/build-web.mjs        # 生成 dist/web/（13 个文件，约 274KB）
# 本地预览
python -m http.server 8080 --directory dist/web
```

把 `dist/web/` 里的全部内容上传到 Nginx 站点目录即可（保持 `content/`、`src/`、`icons/` 的相对结构）。

**独立域名 / 根路径：**

```nginx
server {
    listen 80;
    server_name json.example.com;
    root /usr/share/nginx/html/icy-json;   # 指向上传的 dist/web 目录
    index index.html;
    location / {
        try_files $uri $uri/ =404;
    }
}
```

**已有站点下的子路径（如 `https://example.com/icyJsonHandle/`）：**

```nginx
location = /icyJsonHandle {
    return 301 /icyJsonHandle/;
}

location ^~ /icyJsonHandle/ {
    alias /var/www/icy-json-handle/dist/web/;   # 必须以 / 结尾，与 location 的 / 对应
    index index.html;
    try_files $uri $uri/ =404;
}
```

> 注意：`location` 以 `/` 结尾时，`alias` 也必须以 `/` 结尾，否则 Nginx 会把别名与剩余文件名直接拼接
>（`/var/www/.../dist/web` + `index.html` → 去查找 `dist/webindex.html`），表现为 404。
> 若仍然 404，请检查 Nginx 错误日志（`/var/log/nginx/error.log`），并确认运行用户对目录有执行（`x`）和读取（`r`）权限：
> `namei -l /var/www/icy-json-handle/dist/web/index.html`。

- 功能与扩展独立窗口一致：粘贴文本 / 选择文件 / 拖入文件 / 加载 URL，搜索、折叠、复制、修改、撤销及树视图样式全部复用扩展代码。
- 入口页响应式布局（`web/web.css`，网页版与独立窗口共用）：大屏 / 宽屏下自动铺满视口，输入框随窗口高度拉伸；小屏 / 竖屏自动切换为纵向工具区与通栏按钮；矮横屏紧凑排版。
- 输入框优化：粘贴 / 拖入超过 256 KB 的大段文本时，完整文本存入内存，输入框仅只读预览前 64 KB 并在末尾提示「剩余 X 的数据不显示」，按钮上显示完整大小；点击「查看 JSON」或 Ctrl/⌘ + Enter 按与文件相同的路径交给 Worker 解析完整内容，点「清空」可重新输入（扩展独立窗口同步生效）。预览态下若仍收到意外的 `input` 事件（自动填充 / 撤销 / 脚本赋值等），会保留内存中的完整文本并恢复只读预览，不会把截断预览误当全文或丢弃全文。
- 返回输入页：从网页版 / 独立窗口入口页进入查看器后，顶部显示「← 返回输入」条（快捷键 Alt+←），点击即销毁查看器并回到输入页；输入框会带入查看器中的当前文档全文（在查看器里修改节点或「解析此结果」后的内容也会带回），大文本仍以只读 64 KB 预览 + 内存全文保留，可继续格式化 / 压缩 / 复制或再次查看。直接接管 JSON 页面（扩展页内模式）不显示返回条。
- 中英双语：界面自动跟随浏览器语言——扩展读取 `chrome.i18n.getUILanguage()`，网页版读取 `navigator.language`，以 `zh` 开头显示简体中文，其他语言显示英文；覆盖入口页、独立窗口、查看器、帮助与快捷键面板、按钮提示及解析 / 转换错误信息，扩展名称、简介与工具栏提示也通过 `_locales` 本地化。后续新增语言只需在 `src/i18n.js` 与 `_locales/<locale>/messages.json` 补充对应语言包。
- 帮助与快捷键：入口页右上角「帮助」按钮打开弹层，集中展示当前模式（网页版 / 独立窗口）的使用提示与快捷键，底部不再占用一行长提示；查看器面板搜索行末尾的「?」按钮或按 `?` 键可随时打开快捷键帮助，`Esc` 关闭；弹层内 Tab 焦点循环，关闭后焦点回到触发按钮。
- 文本工具：入口页输入框底部（「清空」左侧）直接提供 `格式化`、`压缩`、`去转义`、`Unicode转中文` 和 `复制` 按钮，结果直接写回输入框，可一键复制再点「查看 JSON」；进入查看器后也可在面板底部使用同一组工具（结果弹层预览 64 KB，可复制或下载 `.json`，去转义后可直接「解析此结果」）。转换在 Worker 中完成，原文超过 5 MB 时提示不做以避免卡顿。入口页粘贴被转义的 JSON（如 `{\"a\":1}`）会自动识别并去转义后解析。
- 宽松 JSON 解析（标准 JSON 失败时的兜底）：粘贴 Python 对象或 JS 对象字面量也能直接「查看 JSON」或格式化 / 压缩，输出一律转为标准 JSON。支持单引号字符串（含 `\'`、`\xHH`、`\UXXXXXXXX` 转义）、Python `None` / `True` / `False`、未加引号的键、数字键、尾逗号、`//` 与 `/* */` 注释、Python 元组 `(1, 2)` → 数组；`__proto__` 作为普通自有属性处理。函数调用或表达式（如 `datetime.now()`、`Decimal('1')`）、`undefined`、`NaN`、`Infinity`、集合、`bytes`、三引号 / 带前缀字符串会明确报错并给出行列位置，不做猜测。标准 JSON 仍优先走原生 `JSON.parse` 快路径，性能不受影响（4.3 MB / 52 万行 Python 风格文档 Worker 宽松解析约 30 ms）。面板里「修改节点」仍要求标准 JSON；`去转义` / `Unicode转中文` 对已是合法对象 / JSON 的文本拒绝破坏性替换（`Unicode转中文` 也支持单引号字符串内的 `\uXXXX`）。
- 解析在 Web Worker 中完成（`new Worker('./src/worker.js')`，Worker 内 `importScripts('core.js')`），失败自动降级主线程解析；4MB / 34 万行样本实测约 0.1s 完成加载。
- 记住上次内容（仅网页版）：输入 / 粘贴 / 转换 / 加载的文本会自动保存在本机浏览器的 IndexedDB（不可用时退回 localStorage），刷新或重新打开页面时自动填回入口页（大文本仍为只读 64 KB 预览 + 内存全文，不自动进入查看器）；在查看器里修改节点或重新载入文档后，保存的也是修改后的最新全文。点「清空」或把输入框清空会同时删除记录；单条记录上限 32M 字符，超过时不保存并清除旧记录。扩展独立窗口不保存任何内容。
- 纯前端，无后端、无上传，数据只在本机浏览器中处理；支持多开标签页并排对比。
- 限制：加载远程 URL 受浏览器 CORS 限制（目标需允许跨域，或先下载文件再拖入）；HTTPS 页面不能加载 HTTP 链接。
- 更新代码后重新执行 `node scripts/build-web.mjs` 再覆盖上传即可；`web/` 是唯一网页专用源码，查看器逻辑改动会自动同步。

## 安装（开发者模式加载）

### Chrome / Edge

1. 打开 Chrome（Edge 访问 `edge://extensions/`），访问 `chrome://extensions/`
2. 右上角开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本文件夹
4. 访问任何返回 `Content-Type: application/json` 的 URL 即可看到效果
   （本地 `.json` 文件需要在扩展详情里开启「允许访问文件网址」）

### Firefox（Firefox 140+）

1. 运行 `node scripts/package.mjs --firefox`，生成 `dist/icy-json-handle-1.3.0-firefox.zip` 与解压目录 `dist/firefox/`
2. 打开 Firefox，访问 `about:debugging#/runtime/this-firefox`
3. 点击「临时载入附加组件…」，选择 `dist/firefox/manifest.json`
4. 访问任何返回 JSON 的 URL 即可看到效果；正式安装需使用在 AMO 签名后的 `.xpi`（见 `docs/release.md`）

> **Firefox 说明**
> - **主机权限需用户授权**：Firefox MV3 默认把 `host_permissions` 视为可选权限。首次安装后若未授予，独立窗口顶部会显示「允许访问网页」提示条，点击并在浏览器弹层中确认即可；未授权时不会自动接管 JSON 页面，独立窗口「加载 URL」也会提示先授权。在 `about:addons` 的扩展权限里撤销/重新授予后，提示条会实时同步。
> - **绕开内置 JSON 查看器**：Firefox 内置 JSON 查看器会阻止内容脚本注入。Firefox 版由后台在顶层 JSON 响应上把 `Content-Type` 改写为 `text/plain`（仅改写用于显示的响应头，不读取、不阻断、不转发任何请求或响应内容），内容脚本再向后台确认原本是 JSON 后才接管；普通 `text/plain` 页面不受影响。
> - **事件页后台**：Firefox 版使用 `background.scripts` 事件页（按顺序预加载 `src/i18n.js`、`src/core.js`、`background.js`），扩展 ID 为 `icy-json-handle@panmeibing.github.io`（由 `browser_specific_settings.gecko` 声明，`strict_min_version: 140.0`）。

## 架构与性能设计

JSON-handle 卡顿的根因：**全量 DOM 渲染 + 主线程同步解析 + 正则全文高亮**。
本项目的对策：

```
原始 JSON 文本
   │  content/content.js 探测 contentType（唯一常驻脚本，仅 2KB）
   │  确认是 JSON 后 → background 按需注入 core.js + viewer.js + viewer.css
   ▼
解析（三层通道自动降级，全链路 [Icy JSON] 日志）
   ├─ 1. Worker：独立线程解析（首选）
   │     · 独立窗口 / 网页版：页面与 src/worker.js 同源，直接 new Worker
   │     · JSON 页内接管：扩展源隐藏 iframe（content/worker-host.html）里创建 Worker
   │       再转发消息，页面 CSP 不会拦截扩展源 iframe，也不在扩展错误页留报错
   ├─ 2. background service worker：chrome.runtime 消息到扩展源解析（CSP 兜底）
   └─ 3. 主线程 core.js：content script 注入的核心（最后兜底）
         ▼
┌─────────────────────────────────────┐
│ 行模型（content/viewer.js 主线程）   │
│ kinds/indents/close/parent/counts   │
│ 折叠状态 = Set<开始行号>             │
└────────┬────────────────────────────┘
         ▼
┌─────────────────────────────────────┐
│ 虚拟滚动渲染器                       │
│ 只渲染视口 ±30 行，DOM 恒定几百节点  │
│ 折叠 = 跳跃遍历，O(可见行数)         │
└─────────────────────────────────────┘
```

> Firefox 版把后台改为事件页（`manifest.background.scripts`，清单按顺序预加载 `src/i18n.js`、`src/core.js`、`background.js`，因为事件页不支持 `importScripts`），并额外申请 `webRequest` 与 `webRequestBlocking` —— 只用于上述顶层 JSON 响应 `Content-Type` 的改写（Chrome / Edge 版不申请这两个权限）。
>
> 注意：content script 直接 `new Worker(chrome-extension://...)` 是以页面源创建 Worker，
> 跨源 Worker 脚本被浏览器禁止；而在页面源拼 Blob Worker 又会被站点 CSP 拦截——比如 500.com 的
> `script-src` 未放行 `blob:`，Chrome 会拒绝创建并在扩展错误页留下一条 CSP 报错。所以 JSON 页内
> 接管时把 Worker 放进**扩展源的隐藏 iframe**（`content/worker-host.html`）里创建，再用
> `postMessage` 转发消息：页面 CSP 不作用于扩展源 iframe，解析仍在独立线程完成，也不产生报错。

关键点：

- **行模型扁平化**：树被压平为数组，折叠一个 1 万元素的数组只需标记其开始行，
  可见行映射直接跳到它的闭合行，完全不遍历内部内容。
- **虚拟滚动**：百万行 JSON 的 DOM 节点数也恒定在几百个，滚动 60fps。
- **Worker 解析**：解析与扁平化不阻塞主线程，3.99MB 样本实测解析 18ms + 扁平化 179ms。
- **Worker 搜索**：键名/值扫描同样在 Worker 内分块执行（每 5 万行让出事件循环，新搜索或文档变更会中止旧扫描），主线程只接收命中行号；3.99MB / 34 万行样本搜索 2000 条命中约 80ms，主线程最大卡顿约 12ms。
- **预览截断**：超长字符串在模型层截断为 120 字符预览，完整值按需从 Worker 取。
- **取值 O(1)**：扁平化时顺带记录「行号 → 节点引用」（`refs`），取某节点完整值不必再从根遍历整棵树
  （22 万行样本实测：3.7ms/次 → 0ms/次）。`refs` 只留在解析侧，不随消息传给主线程，避免深拷贝整棵树。
- **状态不存 DOM**：折叠/搜索状态全在模型里，重渲染无状态、可随时重建。

## 功能（v1.3.0）

- **中英双语界面**：自动跟随浏览器语言，中文环境显示简体中文，英文及其他语言环境显示英文；入口页、查看器、帮助弹层、按钮提示、解析与转换错误信息均同步切换，`manifest.json` 通过 `_locales/` 提供中英文名称、简介与工具栏提示
- **独立窗口**：点击扩展工具栏图标，弹出一个独立的解析窗口（不依赖浏览器标签页）；可粘贴 JSON 文本、选择/拖入本地文件，或加载 JSON URL。再次点击图标可打开多个独立窗口，方便并排对比 JSON（每个窗口独立 Worker，关闭即释放内存）

- **点击节点** → 选中（靛蓝实心圆角胶囊 + 白字）+ 右侧悬浮面板显示 `Path` / `Key` / `Value`（值以 4 空格缩进的 JSON 展示）
- **悬停节点** → 底部状态栏显示该节点路径
- **点击方框图标 ⊟ / ⊞** 或 **双击整行** → 折叠/展开；面板按钮 `定位当前` / `折叠当前` / `展开当前` / `折叠全部` / `展开全部`
- **键盘导航与无障碍**：树容器提供 `tree` / `treeitem` 语义（`aria-level` / `aria-expanded` / `aria-selected` / `aria-activedescendant`），点击行后焦点进入树，可直接用键盘操作：`↑` / `↓` 逐行移动、`←` 折叠或跳到父节点、`→` 展开或进入首个子节点、`Home` / `End` 跳到首尾、`PageUp` / `PageDown` 翻页、`Enter` / `Space` 折叠展开当前容器、`?` 打开快捷键帮助；切换原始文本视图时临时移除树语义，切回后恢复
- **修改 / 撤销 / 前进**：在面板文本框编辑节点值后点「修改」，支持多步撤销与重做
  - 修改后会自动重映射折叠状态与搜索结果；Worker / 后台通道会随修改结果回传最新格式化全文并同步缓存在主线程，因此即使通道随后崩溃降级（改用后台或主线程重新解析），文档仍保留修改后的内容；值仍在加载 / 取不到 / 过大被截断时禁止写回（防止把空串或截断文本写进文档）
  - 节点值超过 64 KB 时（常见于根节点或大数组）面板只读预览前 64 KB，并在文本框末尾与文本框下方（按钮上方）给出提示，避免把上兆文本塞进 `<textarea>` 导致点击节点卡顿约 1 秒；完整内容仍可点「复制值」复制
- **复制**：`Path:` / `Key:` 行各有一个「复制」按钮（输入框宽度随内容自适应）；「复制值」按钮在「修改」旁边，复制节点值（JSON 字符串会解析为真实内容：去外层引号并反转义 `\n` / `\"` / `\uXXXX` 等，空字符串也能复制）；优先 Clipboard API，失败时退回 `execCommand('copy')` 并检查其返回值，只有真正写入成功才提示「已复制」，失败则提示原因
  - 路径区分数组下标与对象里的数字键：`arr[0]` vs `obj["0"]`
- **开关**：显示值、显示数组长度（默认开启）、图标、文件夹风格（勾选「图标」后出现）
  - 「图标」：每行显示类型标签 —— 对象 `{}`、数组 `[]`、字符串 `""`、数字 `#`、布尔 `✓`、null `∅`
  - 「文件夹风格」：对象/数组图标换成带标签页的文件夹造型，并随折叠状态变化（展开 = 浅色打开，折叠 = 深色合上）
- 面板可收起/展开（右上角 28×28 按钮，CSS 绘制图标，收起后整个小方块可点）；**默认收起**，点右上角小方块展开；URL 类型的字符串值会显示 `Link` 跳转
- 全文搜索（键名+值）：扫描在 Worker 内分块执行（连续输入或清空时自动取消旧扫描，主线程不做全量遍历；无 Worker 时退回主线程兜底），命中自动展开祖先，Enter / Shift+Enter 跳转，`/` 聚焦（面板收起时会自动展开面板再聚焦）
  - 说明：超长字符串在模型层只保留 120 字符预览，搜索也只匹配这段预览
- 解析失败显示错误定位框并切到原始文本；自动适配系统深色模式
- **宽松 JSON 解析**：标准 JSON 解析失败时自动尝试宽松解析（Python 对象中的单引号、`None` / `True` / `False`、未加引号的键、数字键、尾逗号、`//` 与 `/* */` 注释、元组 → 数组），可直接「查看 JSON」，或在入口页格式化 / 压缩后输出标准 JSON；函数调用、表达式、`undefined` / `NaN` / `Infinity`、集合、`bytes` 等不支持并给出行列定位。严格 JSON 始终先走原生 `JSON.parse`，百万行文档性能不变；编辑节点仍要求标准 JSON
- **文本工具**（入口页 + 查看器面板底部，网页版 / 独立窗口 / 扩展页内接管通用）：
  - 入口页快捷按钮（位于「清空」左侧）：`格式化`、`压缩`、`去转义`、`Unicode转中文`、`复制`；结果直接写回输入框（大文本仍以 64 KB 只读预览呈现），可继续修改或点「查看 JSON」查看树形结构
    - `复制`：把当前输入框全文写入剪贴板（只读预览态复制内存中的完整原文，而非 64 KB 预览），成功后按钮短暂显示「已复制」并提示大小；非安全上下文自动回退 `execCommand('copy')`
    - 输入框为空、格式非法或已是可解析的 JSON / 对象字面量（去转义）等情况只给红色提示，不改动原文
    - 256 KB 以内同步转换（几毫秒）；更大文本交给 Worker 转换，不阻塞界面；超过 5 MB 提示不做
  - 查看器面板底部同样提供这四个工具：
    - `格式化`：生成 2 空格缩进的标准 JSON 文本；`压缩`：生成单行 JSON 文本
    - `去转义`：还原被转义过的 JSON（`\"` → `"` 等）；已是标准 JSON 或可解析的对象字面量时只提示、不会做破坏性替换
    - `Unicode转中文`：把字符串里的 `\uXXXX` 转成真实字符（代理对正确合并；必须转义的引号、反斜杠、控制字符保持转义）
    - 结果弹层只预览前 64 KB，完整结果可「复制结果」或「下载 .json」；解析失败时（或去转义后）可点「解析此结果」替换当前文档并重新解析
  - 入口页粘贴转义 JSON 会自动去转义后直接打开（状态栏显示「已自动去转义后解析」）
  - 性能保护：转换在 Worker / 后台完成，不阻塞界面；原文超过 5 MB（UTF-8 字节）直接提示不做，主线程兜底通道上限 1 MB
- 状态信息：体积 · 总行数 · 嵌套深度 · 解析耗时（行数超过浏览器滚动高度上限时给出提示）

视觉细节（冷灰纸面 + 靛蓝主题，亮 / 暗双套令牌）：根节点行 `JSON :`；方框 ⊟/⊞ 折叠图标；细线树形引导线；
键名石板灰加粗、数组下标中性灰、字符串橙、数字紫、布尔蓝、null 灰，所有语法色对比度不低于 4.5:1；
数组长度改为浅蓝徽标默认显示；选中为 `#3b55d9` 实心胶囊，悬停为整行浅蓝底（不加粗、不抖动）；
支持系统深色模式，`prefers-reduced-motion` 下关闭动效。

与 JSON-handle 的差异：闭合括号行不渲染（树形引导线代替）；图标用 CSS 绘制而非位图；
未实现「自动展示图片」；性能层为虚拟滚动，大 JSON 不卡。

## 测试

`test/large-sample.json`（3.99MB，约 34 万行）可用于压测：
直接在浏览器地址栏打开该文件路径（需开启文件访问权限），或本地起个静态服务：

```bash
cd test && npx serve .
# 然后访问 http://localhost:3000/large-sample.json
```

## 路线图

- [ ] 超大文本（>50MB）分块解析 + 纯文本降级模式
- [ ] 行内编辑 + 格式化回写
- [ ] `text/plain` 类型 JSON 的启发式接管
- [ ] 常用 API 站点（GitHub API 等）适配测试
- [x] Chrome Web Store 上架材料（图标、隐私政策、商店文案、截图、打包脚本）
- [x] 网页版（纯静态部署，复用查看器内核，`node scripts/build-web.mjs`）
- [ ] 提交 Chrome Web Store 审核并发布
- [x] Firefox 适配（`node scripts/package.mjs --firefox` 生成 `dist/icy-json-handle-1.3.0-firefox.zip` 与 `dist/firefox/`）
- [ ] 提交 Firefox Add-ons（AMO）审核并发布

## 目录结构

```
manifest.json        MV3 配置（Chrome / Edge 源清单；仅静态注入 content.js；scripting 权限用于按需注入；action 图标打开独立窗口）
background.js        MV3 后台（Chrome / Edge 为 service worker，Firefox 为事件页）：打开独立窗口 + 按需注入查看器 + 解析通道 2 + 子树复制 / 文本转换缓存（按标签页隔离）；Firefox 版额外改写顶层 JSON 响应头以绕开内置 JSON 查看器
standalone.html      独立窗口入口页（粘贴 / 文件 / 拖拽 / URL；引入 viewer.css，渲染后由 viewer 接管页面，体验与页内接管一致）
standalone.css       独立窗口入口页基础样式（仅扩展页面生效；响应式布局复用 web/web.css，查看器样式复用 content/viewer.css）
content/content.js   JSON 页面探测 + 防闪烁 + 向后台申请注入 viewer
content/viewer.js    行模型 + 虚拟滚动渲染器 + 搜索/折叠/复制 + 解析通道调度（仅 JSON 页面加载）
content/worker-host.html  扩展源 Worker 桥接页（隐藏 iframe 内创建 Worker，绕开页面 CSP 对 Worker 的拦截）
content/worker-host.js    桥接页脚本：在扩展源加载 src/worker.js，并与页面里的 viewer 转发消息
content/viewer.css   全部样式（全部选择器以 #icy-root 前缀隔离，含暗色模式）
src/i18n.js          中英双语界面文案与语言自动选择（扩展 / 网页版 / Worker / 后台共用；扩展读 chrome.i18n，网页版读 navigator.language）
src/core.js          解析核心与文本转换（严格 / 宽松 JSON 解析、格式化 / 压缩 / 去转义 / Unicode转中文；Worker / background / 主线程三环境共用；LIMITS 为入口页与查看器共用阈值）
src/entry.js         入口页共享逻辑（扩展独立窗口与网页版共用；粘贴 / 文件 / 拖拽 / URL / 文本工具 / 复制 / 返回输入页）
src/worker.js        Worker 入口（解析、取值、修改、文本转换；独立窗口同源加载，JSON 页内经 worker-host 桥接）
_locales/            扩展清单本地化：zh_CN（默认）与 en 的 messages.json
icons/               16/32/48/128 图标（icon.svg 为矢量源文件）
test/                大样本测试数据
PRIVACY.md           隐私政策（中英双语）
BUILD.md             构建与版本升级说明（自己重建产物 / 发新版本时改哪些地方）
docs/                GitHub Pages：产品页与隐私政策（index.html / privacy.html）+ 上架准备说明（release.md）
store/               上架资料：listing.md、商店截图、小/大宣传图（440×280、1400×560）、商店图标、演示数据
scripts/             发布工具：package.mjs 打包（`--firefox` 生成 Firefox 包与 dist/firefox/）、build-web.mjs 生成网页版、capture-screenshots.mjs 生成截图（含 harness 与宣传图页面）
web/                 网页版入口源码：index.html + web.css（响应式布局与独立窗口共用；构建时复制扩展运行时与共享入口 src/entry.js 到 dist/web）
```
