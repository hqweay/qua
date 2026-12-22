/**
 * handler 的共享小工具。
 *
 * ⚠️ 不在这里 re-export `HANDLERS`：`scripts/arch-check.mjs` 的 [18]（handler 不得碰 DOM）
 *   通过扫描 `handlers.ts` 里**对象字面量**的属性来定位每个 handler。转口若也写成对象字面量，
 *   88 个 handler 会被数两遍。合并只留 `handlers.ts` 一处。
 */
import type { App } from '../../core/infra/ports.ts'
import { selectionTargetsOf, type MountHost, type ViewOwnerRef } from '../../core/index.ts'

export const S = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)

/** 批量命令的目标集：去重、去空；不认识的值不许进模型写 */
export const targetIdsOf = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))] : []

/** 当前块（镜像元素框选/光标都认；没有选择才退回界首；空库返回 null） */
export function curBlock(app: App): string | null {
  return app.ed.focusBlockId() ?? app.ed.rows()[0]?.block.id ?? null
}

/**
 * **这一条命令作用于哪一块**：显式参数优先，没有才退光标。
 *
 * 判据只有这一条，所有「位置类」命令（新建／移动／缩进／折叠／删除／复制）都吃它。
 * 为什么不各写一遍：显式目标不是可选的修饰，而是**同一件事的另一种来源**——
 * 菜单会把被右键的那一块灌进每一行的 `blockId`（`stampTarget`），自动化步骤也带 id；
 * 一半命令认它、一半只认光标时，差别只在「那一块能不能落光标」上暴露：
 * 露面块的正文槽是 `display:none`（名字由身体首行承担），光标进不去 ⇒
 * 右键它的菜单里「新建块／上移」全部静默早退，而「删除」因为单独写了一条分支却是好的。
 * 那种一半好一半坏的菜单，用户只会读成「这个菜单坏了」。
 * ⚠️ 多入口动作（键位／面板／菜单）：给一个入口加目标来源时，其余入口不会自动继承——
 *    判据与各入口的接法见 `handlers/automation.ts` 的 `core.automation/run`，别只接一条。
 *
 * ⚠️ **退光标那一档保留**：键位入口没有显式目标，光标就是它唯一的意图来源。
 */
export function targetBlock(a: Record<string, unknown>, app: App): string | null {
  return S(a.blockId) || curBlock(app)
}

/**
 * 位置命令该作用在**整组选区**上吗：没有显式目标（键位），或显式目标就在选区里
 * （多选菜单会把被右键的那一块灌进来——它命中的是选区）。
 * 显式目标在选区外 ⇒ 单块菜单（打开菜单时选区已被清掉，这条兜底不会误吞）。
 */
export const selectionOwns = (a: Record<string, unknown>, app: App): boolean =>
  selectionTargetsOf(app.ed.bsel, S(a.blockId)) !== null

export type CallTargets = { ids: string[]; from: 'explicit' | 'selection' | 'text' | 'single' }

/**
 * **这一次调用作用于哪几块，以及这几块是怎么来的**。
 *
 * 同一条命令既服务「对一块做」也服务「对一组做」时，落点由这一份判据回答，
 * 别在每条 handler 里各写一遍——两处分叉的那一天，同一行在两种选区下会给出
 * 不同的目标，而不报错。
 *
 * `from` 不是装饰：**块选区与显式目标集不是同一种东西**。选区是「这一屏看得见的行」，
 * 可能包含装载根——删它要删它的孩子（根自己不删，见 `BlockSelection.deletionTargets`）；
 * 而显式目标集是「就这几块」，没有这层语义。判据共用，语义差异留在这一格上，
 * 让调用方按它分派，而不是各自去猜「这算不算选区」。
 *
 * `caret`：没有显式目标也没有选区时退不退光标那一档。结构命令要（键位唯一的意图来源），
 * 导出类不要（命令面板不带目标 ＝ 当前页，退光标会把人正在写的那一块导出去）。
 * `textCoverage`：跨块文字选区能不能当目标源。默认能——结构命令对着划到的块做；
 * 导出类关掉——那是从命令面板发起的整页动作，不该被正在划的字改作用域。
 */
export const targetsOfThisCall = (
  a: Record<string, unknown>,
  app: App,
  opts?: { caret?: boolean; textCoverage?: boolean; allRows?: boolean },
): CallTargets | null => {
  const explicit = targetIdsOf(a.targetIds)
  if (explicit.length > 0) return { ids: explicit, from: 'explicit' }
  const grouped = selectionTargetsOf(app.ed.bsel, S(a.blockId), opts)
  if (grouped) return grouped
  if (opts?.caret === false) {
    const one = S(a.blockId)
    return one === '' ? null : { ids: [one], from: 'single' }
  }
  const id = targetBlock(a, app)
  return id ? { ids: [id], from: 'single' } : null
}

/** 这一次调用作用在哪几块（没有目标 ⇒ null）；命令 handler 只认这一条 */
export const idsOfThisCall = (
  a: Record<string, unknown>,
  app: App,
  opts?: { caret?: boolean; textCoverage?: boolean; allRows?: boolean },
): string[] | null => targetsOfThisCall(a, app, opts)?.ids ?? null

/**
 * 命令参数里的**拥有者**（`owner`）。
 *
 * 两种形状，判据只有它自己声明的 `kind`：
 *   · `{kind:'block', blockId}` —— 块（内容对象）；
 *   · `{kind:'tab', host, tabId}` —— local tab（面板局部，不是块）。
 *
 * ⚠️ 形状不对 ⇒ `null`（不猜）：猜出来的拥有者会把一次「改这一栏」写成
 *    「改另一个块」，而那是不报错的。
 */
export function ownerArg(v: unknown): ViewOwnerRef | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as { kind?: unknown }
  if (o.kind === 'block') {
    const blockId = S((v as { blockId?: unknown }).blockId)
    return blockId === '' ? null : { kind: 'block', blockId }
  }
  if (o.kind === 'tab') {
    const host = hostArg((v as { host?: unknown }).host)
    const tabId = S((v as { tabId?: unknown }).tabId)
    if (!host || tabId === '') return null
    return { kind: 'tab', host, tabId }
  }
  return null
}

/** 命令参数里的**挂载宿主**（`host`） */
export function hostArg(v: unknown): MountHost | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const h = v as { kind?: unknown }
  if (h.kind === 'journal') return { kind: 'journal' }
  if (h.kind === 'block') {
    const blockId = S((v as { blockId?: unknown }).blockId)
    return blockId === '' ? null : { kind: 'block', blockId }
  }
  return null
}

/** 缺省拥有者：光标所在那一块（菜单类命令常常不带参数） */
export function ownerOrCur(a: Record<string, unknown>, app: App): ViewOwnerRef | null {
  const owner = ownerArg(a.owner)
  if (owner) return owner
  const id = S(a.blockId) || curBlock(app) || ''
  return id === '' ? null : { kind: 'block', blockId: id }
}
