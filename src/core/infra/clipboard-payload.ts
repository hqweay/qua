/**
 * 剪贴板载荷的**形状**（不含编解码，不碰 DOM）。
 *
 * 跨窗口传输另带逻辑库身份，解包确认同库后才可使用这里的 ID。
 */
import type { Run } from '../model/runs.ts'

/** 会被再次解析的正文必须和来源判据一起传递。 */
export interface ClipboardText {
  text: string
  force?: 'markdown' | 'literal'
}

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

/** 超限只标来源，不在注释里重复保存整份 Markdown。 */
export const MD_PAYLOAD_MAX_CHARS = 120_000

export type ClipboardPayload = ClipboardRefs | ClipboardTagPayload | ClipboardMdPayload | ClipboardInlinePayload | { kind: 'text' }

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
