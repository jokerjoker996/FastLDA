/**
 * 设计令牌（S-6）：字体层级 ≤ 5 档、颜色角色 ≤ 5 类。
 *
 * 只允许五类颜色语义：中性 / 主色 / 警告 / 错误 / AI 预览。
 * 选中态**不得只靠颜色**（S-6）：视口用描边 + 加粗，树与列表用左侧竖条 + 加粗。
 */

export const COLORS = {
  bg: '#f5f7fa',
  panel: '#ffffff',
  panelAlt: '#f1f4f7',
  border: '#d8dee6',
  borderStrong: '#b8c2cf',
  text: '#202932',
  textDim: '#526170',
  textFaint: '#758292',
  accent: '#2563eb',
  accentDim: '#dbe8ff',
  warning: '#9a5b00',
  error: '#c43d3d',
  ai: '#7554c7',
  selectionFill: 'rgba(37,99,235,0.12)',
} as const

export const FONT = {
  title: '600 16px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
  panelTitle: '600 13px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
  body: '12px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
  numeric: '12px "Cascadia Mono", Consolas, monospace',
  aux: '11px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
} as const

export const SPACE = {
  xs: 2,
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
} as const

export const SIZE = {
  toolbarHeight: 40,
  statusHeight: 28,
  minLeftWidth: 180,
  maxLeftWidth: 420,
  minRightWidth: 240,
  maxRightWidth: 520,
  minViewportWidth: 320,
} as const

/** 部件族的底色（同一色相处只用明度区分，避免颜色抢语义）。 */
export const PART_COLORS: Record<string, string> = {
  assembly: '#6b7686',
  body: '#7f8b9c',
  arm: '#8a93a1',
  wing: '#8f9bab',
  rotor: '#a9b4c4',
  duct: '#78838f',
  generic: '#7d8794',
  mount: '#6d7787',
}
