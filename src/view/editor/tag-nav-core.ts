/**
 * 块标签键盘导航的纯判据（无 DOM）：方向键逐个挪、越界回正文、删后选谁。
 * 挂在编辑器/DOM 上的部分在 `tag-nav.ts`；这里单列是为了能在 node 里直接钉规则。
 */
export type TagNavMove = { kind: 'select'; index: number } | { kind: 'exit' }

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
