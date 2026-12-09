# FastLDA Copilot

面向多旋翼、固定翼与复合布局飞行器的参数化概念设计工作台。提供真实几何生成、部件关系与参数链接、预览事务、撤销重做、三维显示、设计数据导出，以及可按权限执行的 AI 建模助手。

## 主要能力

- **参数化几何**：机身、机臂、翼面、旋翼及截面参数，支持布局关系、镜像、阵列、共轴和倾转。
- **受控设计事务**：候选预览、真实几何校验、统一 revision、撤销／重做，不用自然语言回答代替几何结果。
- **两两光顺融合**：对支持的解析部件执行 B-Rep 并集与接合边圆角，保留源配方并支持稳定 ID 重建。
- **长程任务**：按实际目标组织生成、测量、自查和有限次自动修复；失败保留诊断，不把重复无进展当成成功。
- **公开资料检索**：按需查询网页、帖子和图片，支持正文与多模态图片附件。查询不包含当前设计、密钥或本地路径；登录、robots 和付费墙不予绕过。
- **历史用量**：当前会话卡片与跨会话历史汇总，显示 Token、模型调用和已知费用；缺失记录明确标注，不能代替服务商账单。

## 开发与验证

要求 Node.js 24 或更高版本、pnpm 9 或更高版本。

```bash
pnpm install
pnpm dev
```

运行完整离线测试、类型检查与工程门禁：

```bash
node scripts/verify.mjs
```

构建桌面主进程、预加载和渲染端：

```bash
cd apps/desktop
npx --no-install electron-vite build
```

## Windows 安装包

在仓库根目录执行：

```bash
cd apps/desktop && npx --no-install electron-vite build && cd ../..
node scripts/check-licenses.mjs --write
npx --no-install electron-builder --config electron-builder.yml --win
node scripts/build-manifest.mjs
```

打包使用 `node_modules/electron/dist` 中由 pnpm 安装的官方 Electron，不依赖本机私有目录。正式安装包输出到 `dist-copilot-release/`，包含 NSIS 安装程序和便携 ZIP。未购买代码签名证书，Windows SmartScreen 可能显示“未知发布者”，分发时请同时提供 SHA-256 校验值。

## AI 配置与隐私

在应用的“能力中心”配置 OpenAI 兼容服务。密钥只保存在本机安全存储中，不进入设计文档、源代码仓库或发布包。公开检索默认按需提供，普通当前设计问答不会自动外发设计内容；公开网页图片与本地设计截图分开处理。

模型输出必须继续通过本地结构、几何和事务校验。复杂产品的外观相似度、结构强度、气动性能和适航性不能由模型自述证明。部分模板、镜像／非单位缩放、任意 STEP／网格和 G1/G2 连续曲面仍有明确能力边界。

## 目录

- `apps/desktop`：Electron 主进程、预加载、渲染端和原生几何桥。
- `packages/core`：设计文档、命令、事务、预览与历史。
- `packages/geometry`：参数化模板与几何测量。
- `packages/io`：设计树、交换格式与候选校验。
- `packages/ai`：模型请求、工具编排、上下文与检索协议。
- `packages/ui`：工作台、参数面板、长程任务与历史用量。
- `docs`：工程和升级调研。
- `tests`、`tools`、`scripts`：离线测试、验收与构建工具。

## 开源许可

本项目以 **GPL-3.0-or-later** 开源。请同时阅读 [LICENSE](LICENSE)、[NOTICE](NOTICE) 和 [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt)。分发修改版或安装包时，请保留对应源代码、许可与第三方声明。
