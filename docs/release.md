# 发布到 Chrome Web Store（上架准备）

> 本文面向项目维护者 / 发布者，普通用户请阅读根目录的 `README.md`。下文路径均相对仓库根目录。

上架所需的文案、隐私政策、截图和打包脚本已全部备好：

| 用途 | 文件 / 命令 |
|---|---|
| 隐私政策（中英双语源文件） | `PRIVACY.md` |
| 隐私政策在线页（商店填写的 URL） | `docs/privacy.html`；开启 GitHub Pages（`main` 分支 `/docs` 目录）后为 `https://panmeibing.github.io/icy-json-handle/privacy.html` |
| 商店文案 + 权限理由 + 隐私披露 + 测试说明 + 审核应对 | `store/listing.md`（可直接复制到开发者后台） |
| 商店截图（5 张，1280×800） | `store/screenshots/01-tree-panel.png` … `05-large-json.png` |
| 小宣传图（Chrome / Edge 必填，440×280） | `store/promo/small-440x280.png` |
| 大宣传图（Microsoft Edge 应用商店必填，1400×560） | `store/promo/large-1400x560.png` |
| 商店图标（128×128，满底不透明） | `store/icon-store-128.png` |
| 上传包 | `node scripts/package.mjs` → `dist/icy-json-handle-1.3.0.zip`（约 92 KB，仅运行时必需文件） |
| GitHub Release 说明 | `docs/release-notes-1.3.0.md`（对应标签 `v1.3.0`；旧版本见 `docs/release-notes-1.2.0.md` 等） |
| 重新生成素材 | `node scripts/capture-screenshots.mjs`（需要本机安装 Chrome / Edge；可用 `CHROME_PATH` 指定） |

提交前按 `store/listing.md` 的「提交前检查清单」逐项完成即可（推送代码 → 开启 GitHub Pages → 打包 → 真实安装回归 → 新建商店项目 → 填文案/隐私/测试说明 → 提交审核）。

## 打包 360 浏览器应用商店用的 CRX 文件

360 应用商店（360 极速浏览器 / 360 安全浏览器）要求上传 `.crx` 安装包，可用脚本把同一份 ZIP 签名为标准 CRX3（零依赖，只需 Node.js）：

```bash
node scripts/package.mjs   # 生成 dist/icy-json-handle-<version>.zip
node scripts/crx.mjs       # 生成 dist/icy-json-handle-<version>.crx
```

- 输出：`dist/icy-json-handle-<version>.crx`（内嵌同一个 ZIP 与 RSA-SHA256 签名）；可选参数 `--zip <path>`、`--key <path>`、`--out <path>`。
- 多语言目录：`_locales/<locale>/messages.json` 会递归纳入 ZIP；若存在 `_locales` 则 `manifest.json` 必须声明 `default_locale` 且对应默认语言包齐全，否则 `package.mjs` 会直接报错。当前提供 `zh_CN`（默认）与 `en` 两套语言包，界面文案与语言选择逻辑位于 `src/i18n.js`，打包时同样会校验其存在。
- 首次运行会生成签名密钥 `dist/icy-json-handle.pem`（已由 `.gitignore` 忽略）。**请立即备份该密钥且不要提交到 Git**：以后上传新版本必须使用同一密钥，扩展 ID 才会保持不变，否则 360 商店会视为新扩展（或无法覆盖更新）。
- 当前 1.3.0 安装包对应扩展 ID：`aglffphmidpkceenhfolipibakjbfhml`（沿用 `dist/icy-json-handle.pem`，请勿替换密钥）。
- 如果 360 审核提示浏览器内核不支持某些 API，请确认测试机上的 360 浏览器为较新的 Chromium 内核版本（本项目使用 Manifest V3 与 `chrome.scripting`）。

## 版本号变更清单

发布新版本时同步更新以下位置，避免商店版本、文案与包名不一致：

- `manifest.json` 的 `version`
- `store/listing.md` 的适用版本、ZIP 文件名与 What's new
- `PRIVACY.md`、`docs/privacy.html` 的适用版本
- 重新执行 `node scripts/package.mjs`（输出 `dist/icy-json-handle-<version>.zip`）
- 如涉及界面改动，执行 `node scripts/capture-screenshots.mjs` 刷新商店素材
