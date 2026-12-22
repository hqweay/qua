/**
 * **镜像引用后的宿主尾部输入**：纯判据（无 DOM）——文本追加到宿主内容、不碰源正文；
 * 粘贴折成单行；键盘 → 在源根行正文末尾进入尾部，与 Dev 的块标签方向键导航兼容
 * （标签导航接管时 `tagNavAfter` 为真，不能抢）。
 */
import { normalizeRuns, type Content, type Run } from '../model/runs.ts'
import { detectTrigger } from '../infra/trigger.ts'

/** 把一段 run 追加成宿主块的新内容（不改入参；空追加不改内容） */
export function appendMirrorTailRuns(content: Content, runs: readonly Run[]): Run[] {
  if (runs.length === 0) return [...content]
  return normalizeRuns([...content, ...runs])
}

/** 把一段文本插到宿主内容开头（返回新 run 列表，不改入参；空串不改内容） */
export function prependMirrorHeadContent(content: Content, text: string): Run[] {
  if (text === '') return [...content]
  return normalizeRuns([{ t: 'text', v: text }, ...content])
}

/** 把一段文本追加成宿主块的新内容（返回新 run 列表，不改入参；空串不改内容） */
export function appendMirrorTailContent(content: Content, text: string): Run[] {
  if (text === '') return [...content]
  return appendMirrorTailRuns(content, [{ t: 'text', v: text }])
}

/** 粘贴到单行块的规整：换行折成空格，其余原样保留 */
export function mirrorTailPasteText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/\n/g, ' ')
}

/** 镜像尾部触发的 `#` / `##` 查询：与正文同一份 `detectTrigger` 语法，只认从文本开头起的触发 */
export interface MirrorTailTagHit {
  query: string
  instanceOnly: boolean
}

export function mirrorTailTagQuery(data: string): MirrorTailTagHit | null {
  const hit = detectTrigger(data)
  if (!hit || hit.ch !== '#' || hit.from !== 0) return null
  return { query: hit.query, instanceOnly: hit.instanceOnly === true }
}

/** 鼠标落在根行空白/非交互区（含无标签时的正文右侧）⇒ 进尾部；源正文/标签/控件不抢 */
export function mirrorTailMouseShouldLand(input: { rootRow: boolean; onInteractive: boolean }): boolean {
  return input.rootRow && !input.onInteractive
}

/**
 * 源根行正文末尾按 → 是否能进入宿主尾部。
 *
 * - 只认根行（源正文内部的子块/正文中段不抢）；
 * - 组合期/修饰键/其他键不抢；
 * - 标签导航接管进入或正在选中（`tagNavAfter` 真）不抢；它退出后回到正文末尾时
 *   下一次 → 交给尾部。
 */
export function mirrorTailArrowShouldEnter(input: {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  composing?: boolean
  rootRow: boolean
  txAtEnd: boolean
  tagNavAfter: boolean
}): boolean {
  if (input.key !== 'ArrowRight') return false
  if (input.shiftKey || input.ctrlKey || input.altKey || input.metaKey || input.composing) return false
  if (!input.rootRow || !input.txAtEnd) return false
  return !input.tagNavAfter
}
