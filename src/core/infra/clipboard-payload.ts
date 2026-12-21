/**
 * 剪贴板载荷的**形状**（不含编解码，不碰 DOM）。
 *
 * 一份通道两种意图：块引用（复制块）与标签引用（把一枚标签挂到别的块）。
 * 旧载荷没有 `kind`，按块引用读——剪贴板不是持久化数据，但同一库的两个窗口
 * 可能跑在相邻版本上，缺省读法让旧字节不突然变成垃圾。
 */
import type { Run } from '../model/runs.ts'

/** 块引用：⌘C/⌘X 的块，贴成引用或移动；`kind` 缺省即此形状 */
export interface ClipboardRefs {
  kind?: 'blocks'
  ids: string[]
  move?: boolean
  anchor?: string
}

/** 标签引用：一次只带一枚活标签 id，可选带「这枚标签声明的字段值」快照 */
export interface ClipboardTagPayload {
  kind: 'tag'
  ids: string[]
  values?: Record<string, unknown>
}

/**
 * 正文块的 Markdown 源（「复制块正文」）：`text/plain` 给外部的是纯文本大纲，
 * 应用内粘贴要的结构化往返改走这条注释载荷——不占用纯文本槽给 Markdown 当门面。
 */
export interface ClipboardMdPayload {
  kind: 'blocks-md'
  md: string
}

/**
 * 行内划选切片：每个源块一段 run 序列（跨块划选保留块边界）。
 * 它带着目标 `to`、`flavor`、`anchor` 等身份格，外部只看到 `text/plain` 投影。
 */
export interface ClipboardInlinePayload {
  kind: 'inline'
  lines: Run[][]
}

/** Markdown 源载荷的字符上限：注释要随 HTML 走，超限就不带（退回纯文本行块落点）。 */
export const MD_PAYLOAD_MAX_CHARS = 120_000

export type ClipboardPayload = ClipboardRefs | ClipboardTagPayload | ClipboardMdPayload | ClipboardInlinePayload

/** 标签引用只认显式 `kind:'tag'`；形状判据与落盘无关，读侧只用它分流 */
export function isTagPayload(p: ClipboardPayload | null | undefined): p is ClipboardTagPayload {
  return p?.kind === 'tag'
}

/** 块引用：`kind` 缺省（旧载荷）或显式 `'blocks'` */
export function isBlocksPayload(p: ClipboardPayload | null | undefined): p is ClipboardRefs {
  return !!p && (p.kind === undefined || p.kind === 'blocks')
}

/** Markdown 源载荷只认显式 `kind:'blocks-md'` */
export function isMdPayload(p: ClipboardPayload | null | undefined): p is ClipboardMdPayload {
  return p?.kind === 'blocks-md'
}

/** 行内切片载荷只认显式 `kind:'inline'` */
export function isInlinePayload(p: ClipboardPayload | null | undefined): p is ClipboardInlinePayload {
  return p?.kind === 'inline'
}
