/**
 * **能力注册表**：一条命令作为「标签步骤」的两种用法。
 *
 * 两格是两条轴，不是一个开关的两种显示：
 *   · `execute` ＝ 能被自动化当步骤执行（`run.ts` 的同步原语必须认识它）；
 *   · `propose` ＝ 能被 AI 提案（模型可以把它写进审阅步骤表）。
 *
 * **候选面不齐 ⇒ 只能执行，不可提案。** 候选面分两半，缺一不可：
 *   · `inputs`  模型**必须先看到**什么（如每块现有标签）；
 *   · `outputs` 模型可指的 id/值**必须落在**哪个闭集（如标签表、图标目录）。
 * 只写输出域而没给输入面的能力（或反过来）在类型上就不该有 `propose`。
 *
 * 为什么这条判据能失败：删掉一条能力的一个来源，它就该从 AI 的提示词与收窄器里消失；
 * `tests/capabilities.test.ts` 双向钉住「可提案 ⊆ 可执行」「每条可提案两半都非空」。
 *
 * 场景（`expose.ai.scene`）与同步/异步分界**不在这张表里**：场景回答「用哪个模型」，
 * 执行回答「在哪个事务里跑」，提案回答「模型能写什么」。三者分开，注册表只收第三个
 * 与前一个可执行布尔。
 */
/**
 * 候选来源的闭集。每个来源在应用里只有一份读面；加一种来源先在这里立一条，
 * 再决定哪条能力用它（例如「落点」来源要等树类提案真的开工）。
 */
export type CapabilitySource =
  /** 本次目标块（id 由调用方给定） */
  | 'targets'
  /** 库里的标签表（id ＋ 名字） */
  | 'tags'
  /** 每个目标块当前的标签（id ＋ 名字） */
  | 'blockTags'
  /** 字段定义（id、类型、选项） */
  | 'propDefs'
  /** 图标目录 */
  | 'icons'

/** 一条能力的提案面（描述的是「模型能写什么」，收窄仍由各命令的解析分支执行） */
export interface CapabilityProposal {
  /** 输入面：模型必须先看到的来源 */
  inputs: readonly CapabilitySource[]
  /** 合法输出域：模型输出的 id/值必须落在这些来源里 */
  outputs: readonly CapabilitySource[]
  /** 提示词里的步骤示例（代码持有；新增能力时只改这里，两处提示词同源生成） */
  form: string
}

export interface Capability {
  cmd: string
  /** 可执行：`run.ts` 的同步原语认识它（这是标签步骤的执行面） */
  execute: true
  /**
   * 这一步要**调用时刻的光标上下文**（当前块 + 区间），只能在手动链里跑。
   * 事件链没有光标；批量链没有单一光标 ⇒ 两者都在 guards 里拒掉。
   */
  needsCaret?: true
  /** 可提案：候选面两半都齐时才出现 */
  propose?: CapabilityProposal
}

/**
 * 闭集：加一条标签步骤先在这里立一条。顺序就是自动化「再加一步」菜单的顺序。
 *
 * ⚠️ 这里只声明；执行仍落到 `run.ts` 的 switch，提案收窄仍落到 `apply-steps.ts` 的分支。
 * 让注册表自己描述「怎么执行」会滑向 mini-DSL，而 DSL 是分享模板＝执行代码的那条路。
 */
export const CAPABILITIES: readonly Capability[] = [
  {
    cmd: 'core.props/set-value',
    execute: true,
    propose: {
      inputs: ['targets', 'propDefs'],
      outputs: ['propDefs'],
      form: '{"id": blockId, "cmd": "core.props/set-value", "propId": propId, "value": value}',
    },
  },
  // 循环：可执行，但「下一个值」要到执行时才定——审阅与执行不是同一件事，暂不可提案
  { cmd: 'core.props/cycle', execute: true },
  {
    cmd: 'core.props/clear-value',
    execute: true,
    propose: {
      // 清空不挑值：指得到的是字段定义，删掉的后果由审阅面按现值显示
      inputs: ['targets', 'propDefs'],
      outputs: ['propDefs'],
      form: '{"id": blockId, "cmd": "core.props/clear-value", "propId": propId}',
    },
  },
  {
    cmd: 'core.tags/add',
    execute: true,
    propose: {
      inputs: ['targets', 'tags'],
      outputs: ['tags'],
      form: '{"id": blockId, "cmd": "core.tags/add", "tagId": tagId}',
    },
  },
  {
    cmd: 'core.tags/remove',
    execute: true,
    propose: {
      // 只能摘「这块现在挂着的」标签：输出域是每块现有标签，不是全库标签表
      inputs: ['targets', 'blockTags'],
      outputs: ['blockTags'],
      form: '{"id": blockId, "cmd": "core.tags/remove", "tagId": tagId}',
    },
  },
  // 树类：可执行；「移/建到哪」的落点候选还没进通道，暂不可提案
  { cmd: 'core.tree/insert-child', execute: true },
  // 在目标**之下**插入一段 Markdown 模板：无光标（事件/批量可用），模板与「插入文本」同一台编译器
  { cmd: 'core.tree/insert-template', execute: true },
  { cmd: 'core.tree/move', execute: true },
  // 在光标处插一段文本：模板与输入包在 `automation/text-template.ts`。
  // 它需要打字那一刻的光标，事件/批量链没有，所以带 `needsCaret`。
  { cmd: 'core.editor/insert-text', execute: true, needsCaret: true },
  {
    cmd: 'core.block/set-icon',
    execute: true,
    propose: {
      inputs: ['targets', 'icons'],
      outputs: ['icons'],
      form: '{"id": blockId, "cmd": "core.block/set-icon", "icon": "lucide:<name>" or one emoji}',
    },
  },
]

/** 能被自动化当步骤执行的能力（顺序即菜单顺序） */
export const STEP_COMMANDS: readonly string[] = CAPABILITIES.filter((c) => c.execute).map((c) => c.cmd)

/** 需要调用时刻光标的步骤（手动链专属；shape 校验与 guards 共用这一份） */
export const CARET_STEP_COMMANDS: ReadonlySet<string> = new Set(
  CAPABILITIES.filter((c) => c.needsCaret).map((c) => c.cmd),
)

export type ProposableCapability = Capability & { propose: CapabilityProposal }

/** 能被 AI 提案的能力（候选面齐备的那些） */
export const PROPOSABLE: readonly ProposableCapability[] = CAPABILITIES.filter(
  (c): c is ProposableCapability => c.propose !== undefined,
)

/** 能被 AI 提案的命令名（收窄器的闭集与提示词同源） */
export const PROPOSABLE_COMMANDS: readonly string[] = PROPOSABLE.map((c) => c.cmd)

/** 提案提示词里的步骤示例（配方 envelope 与本地收窄共用一份） */
export const PROPOSAL_FORMS: readonly string[] = PROPOSABLE.map((c) => c.propose.form)

/** 这份配方允许的命令集合（缺省＝全部可提案能力） */
export function allowedCommands(allow?: readonly string[]): ReadonlySet<string> {
  return new Set(allow ?? PROPOSABLE_COMMANDS)
}

/** 允许范围对应的提示词形式（顺序＝注册表顺序） */
export function proposalFormsFor(allow?: readonly string[]): readonly string[] {
  const allowed = allowedCommands(allow)
  return PROPOSABLE.filter((c) => allowed.has(c.cmd)).map((c) => c.propose.form)
}

/**
 * 允许范围需要的候选来源（输入面 ∪ 合法输出域）。
 * 作用：范围窄的配方不把无关候选喂给模型（图标预设不需要全库标签表）。
 */
export function capabilitySources(allow?: readonly string[]): ReadonlySet<CapabilitySource> {
  const allowed = allowedCommands(allow)
  const sources = new Set<CapabilitySource>()
  for (const c of PROPOSABLE) {
    if (!allowed.has(c.cmd)) continue
    for (const s of c.propose.inputs) sources.add(s)
    for (const s of c.propose.outputs) sources.add(s)
  }
  return sources
}
