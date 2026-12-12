/**
 * 剪贴板载荷的**形状**（不含编解码，不碰 DOM）。
 *
 * 一份通道两种意图：块引用（复制块）与标签引用（把一枚标签挂到别的块）。
 * 旧载荷没有 `kind`，按块引用读——剪贴板不是持久化数据，但同一库的两个窗口
 * 可能跑在相邻版本上，缺省读法让旧字节不突然变成垃圾。
 */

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

export type ClipboardPayload = ClipboardRefs | ClipboardTagPayload

/** 标签引用只认显式 `kind:'tag'`；形状判据与落盘无关，读侧只用它分流 */
export function isTagPayload(p: ClipboardPayload | null | undefined): p is ClipboardTagPayload {
  return p?.kind === 'tag'
}
