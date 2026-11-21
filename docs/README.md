# FastLDA 帮助（离线）

本目录随安装包分发到 `resources/docs/`，**离线可读、不引 CDN、不引在线字体**。
应用内"帮助 → 打开帮助目录"（`fastlda:help.open`）直接用系统文件管理器打开本目录。

## 从这里开始

| 我想…… | 看这里 |
|---|---|
| 了解命令、门禁、版本矩阵、目录所有权 | [ENGINEERING.md](./ENGINEERING.md) |
| 知道哪些结论还没实测、为什么不能对外承诺 | ENGINEERING.md §8 |
| 看许可与第三方组件 | 安装目录下的 `NOTICE` 与 `THIRD_PARTY_LICENSES.txt` |
| 报告问题 / 排障 | 日志在 `%APPDATA%\FastLDA\logs\main.log`（已脱敏，不含密钥） |

## 三条使用须知

1. **离线优先**：没有网络、没有配置任何 AI 模型，也能完成常规设计、保存与导出。
   AI 相关入口在未配置时显示"去配置"，不会阻塞几何功能。
2. **自动保存不覆盖主文件**：编辑过程中的快照写在 `%APPDATA%\FastLDA\sessions\<documentId>\`，
   只有你主动"保存"才会写项目文件。崩溃后重新打开会提示恢复点。
3. **STEP / OpenVSP 是可选外部依赖**：本安装包**不包含** Python、SimpleCADAPI、OpenVSP 或 OCCT。
   相关入口在检测不到时会显示安装指引，不会自行下载任何东西。

## 资产与许可

标准部件库中的每个模型都在 `assets/manifest.json` 里登记了 `license` / `sourceUrl` / `author` / `sha256`。
`CC-BY-4.0` 资产附带署名文件。**用户自己导入的模型**版权归用户，只在本机项目内使用，不上传。
