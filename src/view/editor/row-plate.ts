/**
 * 行底板：选中、跨行文字选区、勾选、跳转闪光这些「整行底色」画在哪。样子只有一份（`blocks.css` 的行底板），
 * 这里只答两件样式表推不出来的事：引述是一组行，要一起盖；连着的几行左缘对齐成一块，中间不留圆角。
 */
import type { BlockEditor } from './editor.ts'

/** 这一块画在屏幕上的全部行：引述的正文住在子行里，只算抬头等于只亮了个标题 */
export function plateRows(ed: BlockEditor, id: string): HTMLElement[] {
  const head = ed.blockEl(id)
  if (!head) return []
  if (head.dataset.quoteHead === undefined) return [head]
  const rows = ed.rows()
  const at = ed.rowPosition(id)
  const out = [head]
  if (at === undefined) return out
  for (let i = at + 1; i < rows.length && rows[i]!.depth > rows[at]!.depth; i++) {
    const el = ed.blockEl(rows[i]!.block.id)
    if (el) out.push(el)
  }
  return out
}

const levelOf = (el: HTMLElement): number => Number(el.style.getPropertyValue('--quote-depth') || el.dataset.depth || 0)

const PLATED = '[data-blocksel], [data-textsel-block], [data-plate-body], [data-drop-land]'

/** 连着的底板并成一块：左缘取这一段里最浅的那一层 */
export function joinPlates(rows: Iterable<HTMLElement>): void {
  let run: HTMLElement[] = []
  const flush = (): void => {
    const level = Math.min(...run.map(levelOf))
    run.forEach((el, i) => {
      el.style.setProperty('--plate-level', String(level))
      const join = [i > 0 ? 'up' : '', i < run.length - 1 ? 'down' : ''].filter(Boolean).join(' ')
      if (join) el.dataset.plateJoin = join
      else delete el.dataset.plateJoin
    })
    run = []
  }
  for (const el of rows) {
    if (el.matches(PLATED)) {
      run.push(el)
      continue
    }
    flush()
    if (el.dataset.plateJoin === undefined && el.style.getPropertyValue('--plate-level') === '') continue
    delete el.dataset.plateJoin
    el.style.removeProperty('--plate-level')
  }
  flush()
}
