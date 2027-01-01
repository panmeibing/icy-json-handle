# 构建与版本升级说明

> 面向项目维护者：改完代码后如何自己重建产物、发新版本时要改哪些地方。
> 所有命令都在**仓库根目录**执行，只需要 Node.js（无需 `npm install`），Windows / macOS / Linux 通用。

## 一、改完代码后重建产物

按改动类型执行对应命令即可（可全部执行，互不影响）：

| 要生成的产物 | 命令 | 输出位置 | 何时需要 |
|---|---|---|---|
| 网页版 | `node scripts/build-web.mjs` | `dist/web/` | 改了 `src/`、`content/`、`web/`、`standalone.css`、图标等任意运行时代码 |
| Chrome / Edge 扩展包 | `node scripts/package.mjs` | `dist/icy-json-handle-<版本>.zip` | 改了任意扩展运行时文件、文案或 `manifest.json` |
| 360 浏览器商店 CRX | `node scripts/crx.mjs` | `dist/icy-json-handle-<版本>.crx` | 需上传 360 商店时（**先执行上一条**生成 ZIP） |
| Firefox 扩展包 | `node scripts/package.mjs --firefox` | `dist/icy-json-handle-<版本>-firefox.zip` + `dist/firefox/` | 改了任意扩展运行时文件、文案或 `manifest.json` |

**一次全部重建（推荐）：**

```bash
node scripts/build-web.mjs && node scripts/package.mjs && node scripts/crx.mjs && node scripts/package.mjs --firefox
```

- 版本号取自 `manifest.json` 的 `version`，无需改命令。
- 每个脚本结束都会打印文件清单/体积；`package.mjs`、`crx.mjs` 自带校验（清单引用完整、无禁止文件、ZIP 回读一致、CRX 签名回读），出现 `✓` 且退出码为 0 即成功。
- `dist/icy-json-handle.pem` 是 CRX 签名密钥，**务必保留、不要删除或替换**（删了会导致扩展 ID 变化，无法覆盖更新旧版本）。`dist/firefox/` 是 Firefox 包的未压缩目录，可直接用于 `about:debugging` 临时加载。

**本地快速验证：**

- Chrome / Edge：`chrome://extensions`（或 `edge://extensions`）→ 开启「开发者模式」→「加载已解压的扩展程序」→ 直接选**仓库根目录**（或解压 ZIP）。
- Firefox：`about:debugging#/runtime/this-firefox` →「临时载入附加组件…」→ 选 `dist/firefox/manifest.json`。
- 压测样本：`test/large-sample.json`（约 4MB / 34 万行），可用 `python -m http.server 8080 --directory test` 起本地服务后访问。

## 二、升级版本号（例如 1.3.0 → 1.4.0）

按顺序做以下几步：

1. **改版本号**：`manifest.json` → `"version": "1.4.0"`（产物文件名会自动跟着变）。
2. **更新文档中的版本信息**（在仓库里全局搜索旧版本号 `1.3.0`，逐项确认）：
   - `README.md`：功能标题 `## 功能（v1.4.0）`，体积/功能有变化时同步相关描述。
   - `docs/release-notes-1.4.0.md`：新建版本说明（参考 `docs/release-notes-1.3.0.md`），并确认 `docs/release.md` 里引用的 Release 说明文件名。
   - `PRIVACY.md`、`docs/privacy.html`：适用版本（以及政策内容变化时的生效日期）。
   - `store/listing.md`：适用版本、ZIP 文件名、中英文 What's new。
   - `docs/release.md`：上传包路径/体积中的版本号。
3. **重新生成产物**：执行第一节的「一次全部重建」命令，得到 `<新版本>` 的 ZIP / CRX / Firefox ZIP 与 `dist/web/`。
4. **按需刷新商店素材**：界面有改动时执行 `node scripts/capture-screenshots.mjs`（需要本机 Chrome / Edge，可用 `CHROME_PATH` 指定路径）。
5. **收尾检查**：
   - `git status` 确认改动范围，旧版本产物是否保留按习惯决定（`dist/` 一般不入库）。
   - 全局搜索旧版本号，确认没有遗漏。
   - 按第一节「本地快速验证」在 Chrome 与 Firefox 各加载一次确认可用。

## 三、注意事项

- **网页版限制**：`src/entry.js` 中不能出现 `chrome.` 字面量（`build-web.mjs` 会直接报错）；需要写扩展 API 时先判断 `!WEB && typeof chrome !== 'undefined'` 并通过变量引用（参考文件里的 `extApi` / `permsApi` 写法）。
- **Firefox 与 Chrome 的清单差异由脚本自动处理**：源码 `manifest.json` 只维护 Chrome / Edge 配置，`--firefox` 会临时改写为事件页后台（`background.scripts`）、追加 `webRequest` / `webRequestBlocking` 权限、写入 `browser_specific_settings.gecko`（ID 固定为 `icy-json-handle@panmeibing.github.io`）。不要在 `manifest.json` 里手写这些 Firefox 字段。
- **新增/删除运行时文件**：`package.mjs` 按清单与脚本引用收集文件，若新增了入口/脚本，请确认能被清单引用识别（如 `src/i18n.js`、`content/viewer.js`），否则打包校验会报错或漏文件。
- **正式发布**：Chrome Web Store / Microsoft Edge 上传 `dist/icy-json-handle-<版本>.zip`；360 商店上传 `.crx`；Firefox 正式安装需在 AMO 提交审核并安装签名后的 `.xpi`（详见 `docs/release.md`）。
