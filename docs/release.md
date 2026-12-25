# 发布到 Chrome Web Store（上架准备）

> 本文面向项目维护者 / 发布者，普通用户请阅读根目录的 `README.md`。下文路径均相对仓库根目录。

上架所需的文案、隐私政策、截图和打包脚本已全部备好：

| 用途 | 文件 / 命令 |
|---|---|
| 隐私政策（中英双语源文件） | `PRIVACY.md` |
| 隐私政策在线页（商店填写的 URL） | `docs/privacy.html`；开启 GitHub Pages（`main` 分支 `/docs` 目录）后为 `https://panmeibing.github.io/icy-json-handle/privacy.html` |
| 商店文案 + 权限理由 + 隐私披露 + 测试说明 + 审核应对 | `store/listing.md`（可直接复制到开发者后台） |
| 商店截图（5 张，1280×800） | `store/screenshots/01-tree-panel.png` … `05-large-json.png` |
| 小宣传图（必填，440×280） | `store/promo/small-440x280.png` |
| 商店图标（128×128，满底不透明） | `store/icon-store-128.png` |
| 上传包 | `node scripts/package.mjs` → `dist/icy-json-handle-1.1.0.zip`（约 63 KB，仅运行时必需文件） |
| GitHub Release 说明 | `docs/release-notes-1.1.0.md`（对应标签 `v1.1.0`） |
| 重新生成素材 | `node scripts/capture-screenshots.mjs`（需要本机安装 Chrome / Edge；可用 `CHROME_PATH` 指定） |

提交前按 `store/listing.md` 的「提交前检查清单」逐项完成即可（推送代码 → 开启 GitHub Pages → 打包 → 真实安装回归 → 新建商店项目 → 填文案/隐私/测试说明 → 提交审核）。

## 版本号变更清单

发布新版本时同步更新以下位置，避免商店版本、文案与包名不一致：

- `manifest.json` 的 `version`
- `store/listing.md` 的适用版本、ZIP 文件名与 What's new
- `PRIVACY.md`、`docs/privacy.html` 的适用版本
- 重新执行 `node scripts/package.mjs`（输出 `dist/icy-json-handle-<version>.zip`）
- 如涉及界面改动，执行 `node scripts/capture-screenshots.mjs` 刷新商店素材
