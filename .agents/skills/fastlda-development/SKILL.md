---
name: fastlda-development
description: 在 FastLDA 工作区进行可验证的自开发：阅读工程约定、最小范围修改、运行类型检查与测试、报告真实证据。
---

# FastLDA 自开发工作流

## 何时使用

用户选择“自开发”模式，并要求修改、修复、扩展或验证 FastLDA 本身时使用。不要用于普通几何问答。

## 执行顺序

1. 使用 `files.list` 和 `files.read` 阅读 `package.json`、`docs/ENGINEERING.md` 与相关模块；不要先猜接口。
2. 使用 `files.search` 找真实调用方和测试；保留统一命令系统、revision 冲突和 preload 白名单。
3. 用 `files.edit` 优先做精确、最小范围修改；新文件才使用 `files.write`。
4. 修改后请求执行 `node scripts/typecheck.mjs`，再运行与改动相关的 Vitest 用例。完整交付前运行 `npm test` 和 `npx --yes pnpm@9.15.0 build`。
5. 每个结论都区分“已实测”“仅静态判断”“未验证”。测试失败时保留错误码和失败用例，不改期望来制造通过。
6. 不执行 `git reset --hard`、`git clean`，不覆盖正式版目录，不删除 tmp，不记录 API 密钥。

## 权限边界

- 文件工具只在当前工作区操作；不要通过 `..`、符号链接或 shell 绕过。
- shell、依赖安装、Git 写操作和插件命令需要审批；用户拒绝后不要换种写法重复请求同一动作。
- 当前 shell 只有 cwd 限制，不是 OS 级沙箱。不要把自动模式描述成绝对安全。

## 完成标准

- 修改可由命令历史和测试复现。
- 没有假成功、静默空结果或未经证实的性能/安全承诺。
- 最终回答列出改动、实际执行过的验证、仍存在的边界。
