# Icy JSON Handle

一个为**大型 JSON** 优化的浏览器扩展（Chrome / Edge，Manifest V3），同时提供**无需安装的网页版**。
灵感来自 JSON-handle，但针对它"数据量大就卡死"的核心痛点重新设计了渲染架构。

## 网页版（无需安装扩展）

直接复用扩展的查看器内核（`content/viewer.js`、`content/viewer.css`、`src/core.js`、`src/worker.js`、`standalone.css`），
只新增了网页入口页 `web/index.html` 与 `web/web.js`，可部署到任何静态服务器（Nginx / GitHub Pages / 对象存储）。

```bash
node scripts/build-web.mjs        # 生成 dist/web/（12 个文件，约 97KB）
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
- 输入框优化：粘贴 / 拖入超过 256 KB 的大段文本时，完整文本存入内存，输入框仅只读预览前 64 KB 并在末尾提示「剩余 X 的数据不显示」，按钮上显示完整大小；点击「查看 JSON」或 Ctrl/⌘ + Enter 按与文件相同的路径交给 Worker 解析完整内容，点「清空」可重新输入（扩展独立窗口同步生效）。
- 解析在 Web Worker 中完成（`new Worker('./src/worker.js')`，Worker 内 `importScripts('core.js')`），失败自动降级主线程解析；4MB / 34 万行样本实测约 0.1s 完成加载。
- 纯前端，无后端、无上传，数据只在本机浏览器内存中处理；支持多开标签页并排对比。
- 限制：加载远程 URL 受浏览器 CORS 限制（目标需允许跨域，或先下载文件再拖入）；HTTPS 页面不能加载 HTTP 链接。
- 更新代码后重新执行 `node scripts/build-web.mjs` 再覆盖上传即可；`web/` 是唯一网页专用源码，查看器逻辑改动会自动同步。

## 安装（开发者模式加载）

1. 打开 Chrome，访问 `chrome://extensions/`
2. 右上角开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本文件夹
4. 访问任何返回 `Content-Type: application/json` 的 URL 即可看到效果
   （本地 `.json` 文件需要在扩展详情里开启「允许访问文件网址」）

## 架构与性能设计

JSON-handle 卡顿的根因：**全量 DOM 渲染 + 主线程同步解析 + 正则全文高亮**。
本项目的对策：

```
原始 JSON 文本
   │  content/content.js 探测 contentType（唯一常驻脚本，仅 2KB）
   │  确认是 JSON 后 → background 按需注入 core.js + viewer.js + viewer.css
   ▼
解析（三层通道自动降级，全链路 [Icy JSON] 日志）
   ├─ 1. Blob Worker：fetch 扩展脚本文本 → 拼同源 Blob → Worker 解析（首选）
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

> 注意：content script 直接 `new Worker(chrome-extension://...)` 是以页面源创建 Worker，
> 跨源 Worker 脚本被浏览器禁止（JSON-handle 之所以没这个问题，是因为它根本不用 Worker，
> 全主线程解析——这正是它大 JSON 卡死的原因）。所以本项目的 Worker 走 Blob 拼接。

关键点：

- **行模型扁平化**：树被压平为数组，折叠一个 1 万元素的数组只需标记其开始行，
  可见行映射直接跳到它的闭合行，完全不遍历内部内容。
- **虚拟滚动**：百万行 JSON 的 DOM 节点数也恒定在几百个，滚动 60fps。
- **Worker 解析**：解析与扁平化不阻塞主线程，3.99MB 样本实测解析 18ms + 扁平化 179ms。
- **预览截断**：超长字符串在模型层截断为 120 字符预览，完整值按需从 Worker 取。
- **取值 O(1)**：扁平化时顺带记录「行号 → 节点引用」（`refs`），取某节点完整值不必再从根遍历整棵树
  （22 万行样本实测：3.7ms/次 → 0ms/次）。`refs` 只留在解析侧，不随消息传给主线程，避免深拷贝整棵树。
- **状态不存 DOM**：折叠/搜索状态全在模型里，重渲染无状态、可随时重建。

## 功能（v0.5.0，视觉对齐 JSON-handle 新版）

- **独立窗口**：点击扩展工具栏图标，弹出一个独立的解析窗口（不依赖浏览器标签页）；可粘贴 JSON 文本、选择/拖入本地文件，或加载 JSON URL。再次点击图标可打开多个独立窗口，方便并排对比 JSON（每个窗口独立 Worker，关闭即释放内存）

- **点击节点** → 选中（浅蓝紫圆角 + 白字）+ 右侧悬浮面板显示 `Path` / `Key` / `Value`（值以 4 空格缩进的 JSON 展示）
- **悬停节点** → 底部状态栏显示该节点路径
- **点击方框图标 ⊟ / ⊞** 或 **双击整行** → 折叠/展开；面板按钮 `定位当前` / `折叠当前` / `展开当前` / `折叠全部` / `展开全部`
- **修改 / 撤销 / 前进**：在面板文本框编辑节点值后点「修改」，支持多步撤销与重做
  - 修改后会自动重映射折叠状态与搜索结果；值仍在加载 / 取不到 / 超过 2MB 被截断时禁止写回（防止把空串或截断文本写进文档）
- **复制**：`Path:` / `Key:` 行各有一个「复制」按钮（输入框宽度随内容自适应）；「复制值」按钮在「修改」旁边，复制节点值（字符串自动去引号，空字符串也能复制）；复制成功后按钮短暂变绿显示「已复制」
  - 路径区分数组下标与对象里的数字键：`arr[0]` vs `obj["0"]`
- **开关**：显示值、显示数组长度（默认开启）、图标、文件夹风格（勾选「图标」后出现）
  - 「图标」：每行显示类型标签 —— 对象 `{}`、数组 `[]`、字符串 `""`、数字 `#`、布尔 `✓`、null `∅`
  - 「文件夹风格」：对象/数组图标换成带标签页的文件夹造型，并随折叠状态变化（展开 = 浅色打开，折叠 = 深色合上）
- 面板可收起/展开（右上角 28×28 按钮，CSS 绘制图标，收起后整个小方块可点）；**默认收起**，点右上角小方块展开；URL 类型的字符串值会显示 `Link` 跳转
- 全文搜索（键名+值），命中自动展开祖先，Enter / Shift+Enter 跳转，`/` 聚焦（面板收起时会自动展开面板再聚焦）
  - 说明：超长字符串在模型层只保留 120 字符预览，搜索也只匹配这段预览
- 解析失败显示错误定位框并切到原始文本；自动适配系统深色模式
- 状态信息：体积 · 总行数 · 嵌套深度 · 解析耗时（行数超过浏览器滚动高度上限时给出提示）

视觉细节（对齐新版 JSON-handle）：根节点行 `JSON :`；方框 ⊟/⊞ 折叠图标；带短横连接线的树形引导线（├ / └）；
键名绿色加粗、数组下标粉色、字符串橙（不带引号）、数字紫、布尔蓝、null 橄榄；数组长度灰色徽标默认显示。

与 JSON-handle 的差异：闭合括号行不渲染（树形引导线代替）；图标用 CSS 绘制而非位图；
未实现「自动展示图片」；性能层为虚拟滚动，大 JSON 不卡。

## 测试

`test/large-sample.json`（3.99MB，约 34 万行）可用于压测：
直接在浏览器地址栏打开该文件路径（需开启文件访问权限），或本地起个静态服务：

```bash
cd test && npx serve .
# 然后访问 http://localhost:3000/large-sample.json
```

## 发布到 Chrome Web Store（上架准备）

上架所需的文案、隐私政策、截图和打包脚本已全部备好：

| 用途 | 文件 / 命令 |
|---|---|
| 隐私政策（中英双语源文件） | `PRIVACY.md` |
| 隐私政策在线页（商店填写的 URL） | `docs/privacy.html`；开启 GitHub Pages（`main` 分支 `/docs` 目录）后为 `https://panmeibing.github.io/icy-json-handle/privacy.html` |
| 商店文案 + 权限理由 + 隐私披露 + 测试说明 + 审核应对 | `store/listing.md`（可直接复制到开发者后台） |
| 商店截图（5 张，1280×800） | `store/screenshots/01-tree-panel.png` … `05-large-json.png` |
| 小宣传图（必填，440×280） | `store/promo/small-440x280.png` |
| 商店图标（128×128，满底不透明） | `store/icon-store-128.png` |
| 上传包 | `node scripts/package.mjs` → `dist/icy-json-handle-0.5.0.zip`（约 41KB，仅运行时必需文件） |
| 重新生成素材 | `node scripts/capture-screenshots.mjs`（需要本机安装 Chrome / Edge；可用 `CHROME_PATH` 指定） |

提交前按 `store/listing.md` 的「提交前检查清单」逐项完成即可（推送代码 → 开启 GitHub Pages → 打包 → 真实安装回归 → 新建商店项目 → 填文案/隐私/测试说明 → 提交审核）。

## 路线图

- [ ] 超大文本（>50MB）分块解析 + 纯文本降级模式
- [ ] 行内编辑 + 格式化回写
- [ ] `text/plain` 类型 JSON 的启发式接管
- [ ] 常用 API 站点（GitHub API 等）适配测试
- [x] Chrome Web Store 上架材料（图标、隐私政策、商店文案、截图、打包脚本）
- [x] 网页版（纯静态部署，复用查看器内核，`node scripts/build-web.mjs`）
- [ ] 提交 Chrome Web Store 审核并发布

## 目录结构

```
manifest.json        MV3 配置（仅静态注入 content.js；scripting 权限用于按需注入；action 图标打开独立窗口）
background.js        MV3 service worker：打开独立窗口 + 按需注入查看器 + 解析通道 2 + 子树复制缓存（按标签页隔离）
standalone.html      独立窗口入口页（粘贴 / 文件 / 拖拽 / URL；引入 viewer.css，渲染后由 viewer 接管页面，体验与页内接管一致）
standalone.js/.css   独立窗口入口页的脚本与样式（仅扩展页面生效；响应式布局复用 web/web.css，查看器样式复用 content/viewer.css）
content/content.js   JSON 页面探测 + 防闪烁 + 向后台申请注入 viewer
content/viewer.js    行模型 + 虚拟滚动渲染器 + 搜索/折叠/复制 + 解析通道调度（仅 JSON 页面加载）
content/viewer.css   全部样式（全部选择器以 #icy-root 前缀隔离，含暗色模式）
src/core.js          解析核心（Worker / background / 主线程三环境共用）
src/worker.js        Worker 入口（Blob 拼接加载）
icons/               16/32/48/128 图标（icon.svg 为矢量源文件）
test/                大样本测试数据
PRIVACY.md           隐私政策（中英双语）
docs/                GitHub Pages：产品页与隐私政策（docs/privacy.html）
store/               上架资料：listing.md、商店截图、小宣传图、商店图标、演示数据
scripts/             发布工具：package.mjs 打包、build-web.mjs 生成网页版、capture-screenshots.mjs 生成截图（含 harness 与宣传图页面）
web/                 网页版入口源码：index.html + web.js + web.css（web.css 响应式布局与独立窗口共用；构建时复制扩展运行时到 dist/web）
```
