/**
 * 块标签与行内引用原子的键盘导航纯判据（无 DOM）：方向键逐个挪、越界回正文、删后选谁。
 * 挂在编辑器/DOM 上的部分在 `tag-nav.ts`；这里单列是为了能在 node 里直接钉规则。
 */
import type { Content, Run } from '../../core/model/runs.ts'

export type NavigableRefKind = 'page' | 'tag' | 'obj'

export type TagNavState =
  | { kind: 'atom'; blockId: string; runId: string }
  | { kind: 'tag'; blockId: string; tagId: string }

export type TagNavTarget =
  | { blockId: string; kind: 'atom'; runId: string; to?: string; date?: string }
  | { blockId: string; kind: 'tag'; to: string }

export type TagNavMove = { kind: 'select'; index: number } | { kind: 'exit' }

/** 仅按下修饰键本身（Ctrl/Shift/Alt/Meta）不改变原子选中态；否则真实组合键的第一笔 keydown 就会把选中清掉 */
export function isModifierKeyName(key: string): boolean {
  return key === 'Shift' || key === 'Control' || key === 'Alt' || key === 'Meta' || key === 'OS' || key === 'AltGraph'
}

/** 仅允许普通块引用 / 行内标签 / 实例胶囊进入原子选中导航（排除图片/文件/外链/数学式） */
export function isNavigableRefKind(kind: string | undefined): kind is NavigableRefKind {
  return kind === 'page' || kind === 'tag' || kind === 'obj'
}

/** 当前 run 是否属于可导航的行内引用原子 */
export function isNavigableRefRun(run: Run | null | undefined): run is Run & { t: 'ref'; id: string } {
  return run?.t === 'ref' && typeof (run as { id?: unknown }).id === 'string' && (run as { id: string }).id !== ''
}

/** 计算指定 run id 在正文中的 plain 偏移；找不到返回 -1 */
export function cellIndexOfRun(content: Content, runId: string): number {
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      acc += r.v.length
      continue
    }
    if ((r as { id?: string }).id === runId) return acc
    acc += 1
  }
  return -1
}

/** 按 plain 格位取可导航的行内引用原子（越界/文本/非引用原子 ⇒ null） */
export function refAtomAtCell(content: Content, cell: number): (Run & { t: 'ref'; id: string }) | null {
  if (cell < 0) return null
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      if (cell < acc + r.v.length) return null
      acc += r.v.length
      continue
    }
    if (acc === cell) return isNavigableRefRun(r) ? r : null
    acc += 1
  }
  return null
}

/**
 * 从 `index` 沿 `dir` 挪一格：还在列表里 ⇒ select；走出两端 ⇒ exit（回到正文）。
 * 越界一律夹回合法索引：坏状态不让它继续传播到 DOM 上。
 */
export function tagNavStep(index: number, count: number, dir: -1 | 1): TagNavMove {
  if (count <= 0) return { kind: 'exit' }
  const cur = Math.max(0, Math.min(index, count - 1))
  const next = cur + dir
  if (next < 0 || next >= count) return { kind: 'exit' }
  return { kind: 'select', index: next }
}

/**
 * 摘掉第 `index` 枚之后选谁：原下标还在 ⇒ 选接替它的下一枚；摘的是最后一枚 ⇒
 * 选前一格；一枚不剩 ⇒ exit（回正文）。与列表渲染顺序（`_tags` 序）同一条。
 */
export function tagNavAfterRemove(index: number, remaining: number): TagNavMove {
  if (remaining <= 0) return { kind: 'exit' }
  if (index < 0) return { kind: 'select', index: 0 }
  return { kind: 'select', index: Math.min(index, remaining - 1) }
}

/** 选中下标是否仍在列表内（render / 外部改动后校准；越界 ⇒ null 交调用方收口） */
export function tagNavValidIndex(index: number, count: number): number | null {
  if (index < 0 || index >= count) return null
  return index
}
