/**
 * **表形文本与网格落点**：纯文本味（制表符 / Markdown 表）→ 规范矩阵 → 大纲表格描述块。
 *
 * 为什么住在 core 且只有这一份：平表格内粘贴与大纲整段粘贴认的是同一种「表形文本」，
 * 各写一份谓词会在转义 `\|`、分隔行、短行补齐上一处对一处错。判据只写一次，
 * 两处消费（`ui/views/view-table` 与 `view/editor/clipboard-route`），行为由单测钉住。
 *
 * 网格统一成 `ParsedBlock` 行列：第一行是表头（列块正文），其余行是各列的孩子。
 * 列宽以表头为准——短行补空块（大纲表格按位置对齐，不补会静默错行），
 * 超宽列丢弃并计数（调用方报一行提示，不许默默截断）。
 */
import type { ParsedBlock } from './parsed.ts'

/** 只认表形文本：TSV（有制表符）或带分隔行的 markdown 表；普通句子不抢粘贴 */
export function gridTextOf(text: string): string[][] | null {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '')
  if (lines.length === 0) return null
  let rows: string[][]
  if (lines.every((l) => l.trim().startsWith('|'))) {
    const cells = (l: string): string[] => {
      const row = l.trim()
      const out: string[] = []
      let cell = ''
      let i = row.startsWith('|') ? 1 : 0
      while (i < row.length) {
        if (row[i] === '\\') {
          if (row[i + 1] === '\\') {
            cell += '\\\\'
            i += 2
          } else if (row[i + 1] === '|') {
            cell += '|'
            i += 2
          } else {
            cell += '\\'
            i++
          }
          continue
        }
        if (row[i] === '|') {
          out.push(cell.trim())
          cell = ''
        } else cell += row[i]!
        i++
      }
      if (cell.length > 0 || out.length === 0) out.push(cell.trim())
      return out
    }
    const head = cells(lines[0]!)
    const second = lines.length > 1 ? cells(lines[1]!) : []
    if (second.length !== head.length || !second.every((s) => /^:?-{2,}:?$/.test(s))) return null
    rows = [head, ...lines.slice(2).map(cells)]
  } else {
    if (!lines[0]!.includes('\t')) return null
    rows = lines.map((l) => l.split('\t'))
  }
  const width = Math.max(...rows.map((r) => r.length))
  if (width < 2) return null
  return rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''))
}

/** 每一行（去空白后）都以 `|` 开头——Markdown 表的形状（与 TSV 味分流用） */
export function isMarkGridText(text: string): boolean {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '')
  return lines.length > 0 && lines.every((l) => l.trim().startsWith('|'))
}

const emptyCell = (): ParsedBlock => ({ inline: [], children: [] })

/**
 * 规范网格 → 表格容器描述块（大纲表格形状）。
 * `rows[0]` 是表头；表头格若带了子行（HTML 格内换行），并进表头行内而不是当数据行错位。
 * 返回被丢弃的超宽格数，调用方翻译成一句提示。
 */
export function tableBlockOf(rows: readonly (readonly ParsedBlock[])[]): { block: ParsedBlock; truncated: number } {
  const header = rows[0] ?? []
  const width = header.length
  let truncated = 0
  const columns: ParsedBlock[] = header.map((head, j) => {
    const inline = [...head.inline]
    for (const kid of head.children) {
      if (kid.inline.length === 0) continue
      if (inline.length > 0) inline.push({ t: 'text', v: ' ' })
      inline.push(...kid.inline)
    }
    const cells: ParsedBlock[] = rows.slice(1).map((row) => row[j] ?? emptyCell())
    return { inline, children: cells }
  })
  for (const row of rows) if (row.length > width) truncated += row.length - width
  return { block: { inline: [], view: 'list-table', children: columns }, truncated }
}
