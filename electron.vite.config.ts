/**
 * FastLDA 根级 electron-vite 配置（转发层）。
 *
 * 唯一权威配置在 `apps/desktop/electron.vite.config.ts`：electron-vite 的工程根必须是
 * 含 `package.json` 的 `apps/desktop`，因此构建一律在 `apps/desktop` 目录内执行
 * （见 apps/desktop/package.json 的 dev/build 脚本）。
 *
 * 本文件只做转发，避免在仓库根用编辑器/工具搜索时“找不到配置文件”，
 * 也避免出现第二份配置导致两套构建行为。**不要在这里写构建选项**。
 */
export { default } from './apps/desktop/electron.vite.config'
