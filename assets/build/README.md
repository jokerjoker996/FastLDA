# 安装器资源（electron-builder `buildResources`）

`electron-builder.yml` 把 `directories.buildResources` 指向本目录，因此这里的文件**不会**被当作
运行时资产复制到 `resources/assets`（`extraResources` 的 filter 已显式排除 `build/**`）。

## 需要放进来的文件

| 文件 | 用途 | 缺失时的行为 |
|---|---|---|
| `icon.ico` | Windows 安装器与 exe 图标（建议 256×256 多尺寸 ICO） | electron-builder 回退到 Electron 默认图标，**构建仍成功**，但安装包外观不符合产品要求 |
| `installerHeader.bmp` / `installerSidebar.bmp` | NSIS 自定义横幅（可选） | 用默认 NSIS 图 |

## 图标从哪里来

必须使用**项目自有或有明确许可**的图标，并在 `assets/manifest.json` 或 `NOTICE` 中登记来源。
不要从网上下载一个"看起来像无人机"的 PNG 直接转 ICO —— 那正是 02 §2.6c 四档许可门禁要拦的情况
（`NOASSERTION` / `LicenseRef-Unverified` 一律禁止入包）。

## 为什么不做占位文件

占位 ICO 一旦被提交，很容易在打包时被当成"真的图标"一路带到发布产物里。
缺文件时 electron-builder 有明确回退行为，比一个假图标更安全。
