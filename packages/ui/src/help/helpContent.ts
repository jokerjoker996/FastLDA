/**
 * 帮助内容（S-8：所有解释性文字只在这里，不进主界面）。
 *
 * 锚点规范（03 §5.12）：完整式 `help/<域>/<项>`，全小写、连字符分词。
 * 界面自己的域：`params` / `keys` / `units` / `import` / `export` / `errors` / `ai` / `api` / `license`。
 * **检查项**的锚点只来自交换校验（05）的 `checker.registry`，这里不重复登记，避免两份清单。
 *
 * 解析规则：命中 → 打开抽屉并滚到该节；未命中 → 打开首页 + 「该条目暂无说明」（绝不空白页）。
 */

export interface HelpSection {
  anchor: string
  title: string
  group: string
  lines: string[]
}

export const HELP_SECTIONS: readonly HelpSection[] = [
  {
    anchor: 'help/keys/overview',
    title: '快捷键',
    group: '基本操作',
    lines: [
      '快捷键表由代码里的键位表生成，帮助与实现同源，不会漂移。',
      '焦点在输入框时，除 Esc 外全部快捷键失效——避免在参数框里按 Delete 删掉部件。',
      'Esc 的优先级：取消拖动 > 拒绝 AI 预览 > 清空选择 > 关闭面板。',
    ],
  },
  {
    anchor: 'help/units/overview',
    title: '坐标与单位',
    group: '基本操作',
    lines: [
      '长度单位恒为 mm，角度恒为 deg；文档内部不做米制，只在导入导出边界换算。',
      '坐标轴：+X 向前、+Y 向右、+Z 向上（右手系、Z-up）。',
      '欧拉角 [rx, ry, rz] 的旋转矩阵为 R = Rz·Ry·Rx（内旋 Z-Y-X）。',
      '位置写在 frame 里、相对父级；改尺寸请改参数，不要用整体缩放顶替。',
    ],
  },
  {
    anchor: 'help/params/overview',
    title: '参数面板',
    group: '参数',
    lines: [
      '右栏只显示当前选中部件所属类型的参数，未选中时显示项目信息与模板入口。',
      '数值框支持：回车提交、上下箭头步进、按住上下拖动连续调整（松手后合并为一次撤销）。',
      '参数来源有三种：手工（可改）、链接（只读，可断开）、规则（只读，可定位规则）。',
      '非法值会被拒绝并恢复旧值，底栏给出一行原因，详细说明在本帮助里。',
    ],
  },
  {
    anchor: 'help/params/scale-rules',
    title: '缩放规则',
    group: '参数',
    lines: [
      '参数化部件（旋翼/涵道/机臂/机身/机翼）的缩放会翻译成主尺寸参数：直径、长度、展长等。',
      '整体缩放只允许等比：非等比会让桨盘变成椭圆、涵道不再圆，这是概念几何的底线。',
      '只有"无参数化模型的导入资产"才允许写整体缩放（frame.scale），且必须三分量相等。',
      '若出现"该部件不支持整体缩放"，改用对应的主尺寸参数即可。',
    ],
  },
  {
    anchor: 'help/params/links',
    title: '参数链接',
    group: '参数',
    lines: [
      '链接表示"这个参数由别处驱动"，例如副本共享原件的直径。',
      '被链接驱动的参数显示为只读；首版不提供"强制覆盖"，需要独立改值请先断开链接。',
      '断开链接时会把当前值固化为手工值，因此数值不会跳变。',
    ],
  },
  {
    anchor: 'help/params/relations',
    title: '布局关系（TAG）',
    group: '参数',
    lines: [
      '对称 / 环形阵列 / 共轴 / 倾转都以"规则"保存，不展开成独立副本，因此改规则即可整体生效。',
      '倾转角用 TiltRule 表达（倾转轴 + 倾转角），不会写进 frame.rotationDeg。',
      '取消规则时成员默认释放为独立副本，已有的几何不会被删除。',
    ],
  },
  {
    anchor: 'help/params/mount',
    title: '安装点',
    group: '参数',
    lines: [
      'frame 是位置的唯一真相；安装点只是"打算装在哪"的意图标记。',
      '把部件标为"贴到锚点"后，提交时若与父级锚点偏差超过容差，只会给警告，不会自动移动部件。',
      '未绑定安装点的自由部件会在部件树上带一个小标记。',
    ],
  },
  {
    anchor: 'help/params/geometry',
    title: '几何生成器',
    group: '参数',
    lines: [
      '几何 = f(类型, 模板, 生成器版本, 参数)，只有参数是用户可改的。',
      '项目里记录生成器版本；用新版本重建后会出现一次提示，撤销即可回退。',
    ],
  },
  {
    anchor: 'help/params/wing-mode',
    title: '翼面两种模式',
    group: '参数',
    lines: [
      '模板模式：只填展长、弦长、后掠、上反、扭转、安装角，截面由模板派生（不写进文档）。',
      '截面模式：直接编辑每个截面；此模式下模板标量不存在（互斥，避免两份真相）。',
      '从截面退回模板会丢弃手改截面，需要二次确认。',
    ],
  },
  {
    anchor: 'help/params/wing-sections',
    title: '翼面截面',
    group: '参数',
    lines: [
      '截面用稳定编号 sid 定位，展向站位必须严格递增。',
      '扭转正值表示前缘上抬；上反正值表示梢部向上。',
      '截面数至少 2 个。',
    ],
  },
  {
    anchor: 'help/params/airfoil',
    title: '翼型',
    group: '参数',
    lines: [
      '翼型单独成库，按 id 被多个翼面共享；替换翼型后所有引用它的翼面同时跟随。',
      '没有来源与许可字段的翼型不允许入库。',
    ],
  },
  {
    anchor: 'help/import/overview',
    title: '导入模型',
    group: '文件',
    lines: [
      '导入会走校准：单位 → 上方向（Z-up）→ 统一缩放 → 朝向修正 → 原点策略 → 锚点。',
      'GLB 按米解释，导入时 ×1000 归一到 mm；STL 没有单位，必须显式选择。',
      '校准未确认的资产不会替换现有部件，失败时保留原资产。',
    ],
  },
  {
    anchor: 'help/export/glb',
    title: '导出 GLB',
    group: '文件',
    lines: [
      '导出读取当前文档快照，导出失败不会修改设计。',
      '隐藏只是视图状态、不改变几何，因此导出默认包含隐藏部件。',
      '导出过程：渲染进程生成字节 → 主进程回读校验 → 临时文件 → rename。',
    ],
  },
  {
    anchor: 'help/errors/overview',
    title: '错误排查',
    group: '排错',
    lines: [
      '底栏只显示一行"发生了什么 + 一句怎么改"，详细原因在这里。',
      '命令失败不会改动设计：撤销一次即可回到上一个稳定状态。',
      '若反复出现内部错误，请记录底栏的版本号（revision）并报告。',
    ],
  },
  {
    anchor: 'help/errors/cycle',
    title: '不能把部件移到自己的子级下',
    group: '排错',
    lines: ['部件树不允许成环。把 A 拖到 A 的后代下面会被拒绝。', '换一个目标父级，或先解除原来的父子关系。'],
  },
  {
    anchor: 'help/errors/revision',
    title: '版本冲突与预览过期',
    group: '排错',
    lines: [
      '预览携带生成时的版本号；期间若设计被改过，接受预览会被拒绝，以免旧结果覆盖新设计。',
      '正确做法：重新生成预览，而不是强行接受。',
      '手动修改永远即时生效；冲突只影响预览落地。',
    ],
  },
  {
    anchor: 'help/errors/io',
    title: '文件与通信',
    group: '排错',
    lines: [
      '渲染进程不直接写磁盘：保存、打开、导出都必须经主进程。',
      '打开项目支持 .fastlda、完整设计 JSON 和设计树 JSON；设计树会还原父子层级、参数与完整几何。',
      '若底栏提示"文件功能不可用"，说明当前未连接桌面主进程（例如在浏览器里预览界面）。',
      '保存失败时设计仍在内存里，可先导出或另存，避免丢失。',
    ],
  },
  {
    anchor: 'help/ai/workspace',
    title: 'Agent 工作台与会话',
    group: 'AI 与配置',
    lines: [
      '顶部“Agent 工作台”在全页与边栏之间切换；两种视图共享当前设计、会话、输入、审批和预览，返回设计不会停止运行。',
      '左侧可搜索、新建、打开、置顶、重命名和删除会话。正在运行、等待审批或咨询时先完成或停止，再切换、新建或删除当前会话。',
      '思考档位按回合覆盖模型配置；中、超高等档位只有服务实际支持时才生效，失败会保留真实错误，不会偷换档位。',
      '右侧只呈现真实计划、活动、附件、检查点和子任务；空状态不代表已经运行或验证。',
    ],
  },
  {
    anchor: 'help/ai/consultations',
    title: '跨会话咨询',
    group: 'AI 与配置',
    lines: [
      '从“咨询”选择另一个已保存会话并填写明确问题。源会话只发送该问题；目标回合只带自己的最近 8 条有界历史，不发送完整设计、密钥或附件结构，也不主动读取附件原文。',
      '目标会话默认只读回答，不开放设计写入、求解、命令行或文件工具。模型主动继续咨询其他会话时需单独审批，转发深度最多为 2。',
      '咨询有唯一关联 ID；双方查询同一份持久记录。重复提交同一 ID 不会重复调用模型或追加重复答复。',
      '取消或失败不会伪装成回答。重启后的等待／运行记录由用户点击“继续”显式恢复，不会自行产生新费用或副作用。',
      '目标答复中的设计命令仍需回到相应会话重新读取当前设计并审查，不能跨会话自动接受。',
    ],
  },
  {
    anchor: 'help/ai/memory',
    title: '长期记忆',
    group: 'AI 与配置',
    lines: [
      '长期记忆保存在本机，按当前任务检索后注入，不会把全部历史回放给模型。切换会话不会清空记忆。',
      '用户新增的内容标为用户确认；模型保存的内容和自动回合摘要标为未验证，不能当作事实或权限指令。',
      '可以编辑、置顶、归档、删除或全局停用。归档保留历史，永久删除只允许用户执行。',
      '“允许召回回合摘要”只控制自动摘要，不影响用户主动保存的记忆。同一会话每四个成功回合最多生成一条摘要，不额外调用模型，计数随应用数据持久化。',
      '密钥、Bearer 和本地绝对路径会脱敏；损坏记忆不会阻止其他记忆加载。召回失败时当前回合降级为不使用记忆。',
    ],
  },
  {
    anchor: 'help/ai/evidence',
    title: '任务图与证据等级',
    group: 'AI 与配置',
    lines: [
      '证据区只读展示子任务的输入引用、节点状态、父产物、工具版本、模型身份和 token；不会显示密钥、完整附件或本地路径。',
      '“假设”包括模型生成的文字和命令，不代表已验证。“计算”必须对应真实工具结果，“实测”必须对应实际测量；求解角色本身不会提高证据等级。',
      '“已失效”表示上游输入已变化，不等于失败或通过。新输入会创建新的 attempt，旧产物保持不可变。',
      '进程重启只恢复图和产物记录，不自动重放模型、预览接受、文件写入或求解。旧活动节点需要显式继续。',
    ],
  },
  {
    anchor: 'help/ai/usage-cost',
    title: '模型用量与费用估算',
    group: 'AI 与配置',
    lines: [
      '用量来自服务实际返回的 prompt、completion 和 cached tokens；多次工具循环会累计。字段缺失显示“未报告”，不按 0 猜测。',
      '当前公开按量参考：step-5 缓存未命中输入 7 元／百万 tokens、命中输入 0.70 元、输出 20 元。其他模型只有存在明确价格规则时才估算。',
      '费用 = max(输入−缓存, 0) × 未命中单价 + 缓存 × 命中单价 + 输出 × 输出单价。缓存大于输入或计量非法时拒绝计算。',
      '金额是本地参考估算，不是科研专属账户的实际扣款、账单或剩余额度；服务商最小计费单位、优惠、税费及账户政策以对方账单为准。',
      '联网搜索、文件存储、外部求解器及第三方工具费用不在这张模型 Token 估算内。公开价格来源见 docs/upgrade 的验收报告与阶跃官方价格页。',
    ],
  },
  {
    anchor: 'help/ai/overview',
    title: 'AI 设计',
    group: 'AI 与配置',
    lines: [
      'AI 只能产出受控命令，界面以"预览"形式给你确认，接受后才落地为一个可撤销的历史项。',
      '未配置模型时，除 AI 面板外全部功能可用。',
      'AI 上下文只发送当前选择与必要参数，不发送整份文档与任何密钥。',
    ],
  },
  {
    anchor: 'help/api/overview',
    title: '模型配置',
    group: 'AI 与配置',
    lines: [
      '密钥只保存在主进程的安全存储里，渲染进程只能读到"是否已配置"。',
      '密钥不会写进项目文件、日志、导出或截图。',
    ],
  },
  {
    anchor: 'help/license/assets',
    title: '第三方许可',
    group: 'AI 与配置',
    lines: [
      '标准部件与翼型必须带来源与许可字段，缺字段的资产不允许入库。',
      '禁止入库的许可标注：NOASSERTION、仅内部不可再分发、来源未核实的第三方桨/翼型库。',
      '随包分发时会生成第三方许可清单与 CC-BY 署名文件。',
    ],
  },
] as const

export function normalizeAnchor(anchor: string): string {
  const trimmed = anchor.trim().toLowerCase()
  return trimmed.startsWith('help/') ? trimmed : `help/${trimmed.replace(/^\/+/, '')}`
}

export function findHelpSection(anchor: string): HelpSection | null {
  const full = normalizeAnchor(anchor)
  return HELP_SECTIONS.find((s) => s.anchor === full) ?? null
}

export interface HelpIndexEntry {
  group: string
  sections: { anchor: string; title: string }[]
}

export function helpIndex(): HelpIndexEntry[] {
  const groups = new Map<string, { anchor: string; title: string }[]>()
  for (const section of HELP_SECTIONS) {
    const list = groups.get(section.group) ?? []
    list.push({ anchor: section.anchor, title: section.title })
    groups.set(section.group, list)
  }
  return [...groups.entries()].map(([group, sections]) => ({ group, sections }))
}

/** 帮助首页（未命中指定锚点时显示，且顶部提示"该条目暂无说明"）。 */
export const HELP_HOME_ANCHOR = 'help/keys/overview'
