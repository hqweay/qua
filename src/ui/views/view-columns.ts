/**
 * **分栏**：直接子块并排，一块一列，每列是那一块的整棵子树，照常编辑。
 *
 * 每列一台 `EditableBlock`，按「这一列的第一块」认身份：加列、删列、换序只动变了的那几列，
 * 正在打字的那台不搬、不重装，光标才不会丢。内容变化由各列自己跟，这里只管谁在哪一列。
 */
import { flatten, ownerDataOfBlock, type Block, type BlockStore, type StructureGroup, type ViewConfig } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { COLUMN_MIN_PX, columnGroups, columnShares, columnsStack, dragShares } from '../../core/views/columns.ts'
import { raiseShield } from '../../view/drag-shield.ts'
import type { BlockEditor, Run } from '../../view/editor/editor.ts'
import { syncChildren } from '../../view/reconcile.ts'
import { EditableBlock } from '../block-ui/editable-block.ts'
import { viewNote } from './view-note.ts'

export interface ViewColumnsDeps {
  store: BlockStore
  write: Run
  /** 直接子块，按顺序 */
  columns: () => readonly StructureGroup[]
  view: () => ViewConfig | null
  /** 与正文同一份事件表 */
  wire: (ed: BlockEditor, change: (kind: string) => void) => void
  onChange: () => void
  onFocus: (ed: BlockEditor) => void
  /** 松手才写一次；`null` ＝ 各列等宽 */
  setWidths: (widths: Record<string, number> | null) => void
}

interface Column {
  el: HTMLElement
  block: EditableBlock
}

export class ViewColumns {
  readonly root = document.createElement('section')
  private readonly deps: ViewColumnsDeps
  private readonly columns = new Map<string, Column>()
  private readonly dividers: HTMLElement[] = []
  private heads: string[] = []
  private shares: number[] = []
  private readonly watcher: ResizeObserver
  private endDrag: (() => void) | null = null

  constructor(deps: ViewColumnsDeps) {
    this.deps = deps
    this.root.className = 'vcols-view'
    this.watcher = new ResizeObserver(() => this.fit())
    this.watcher.observe(this.root)
  }

  dispose(): void {
    this.endDrag?.()
    this.watcher.disconnect()
    for (const head of [...this.columns.keys()]) this.drop(head)
  }

  render(): void {
    const groups = columnGroups(this.deps.columns().map((g) => g.block))
    const heads = groups.map((g) => g[0]!.id)
    if (heads.length !== this.heads.length || heads.some((head, i) => this.heads[i] !== head)) this.endDrag?.()
    this.heads = heads
    for (const head of [...this.columns.keys()]) if (!this.heads.includes(head)) this.drop(head)
    if (groups.length === 0) {
      this.root.removeAttribute('data-stacked')
      this.root.replaceChildren(viewNote(t('ui.columns.empty'), t('ui.columns.emptyHint')))
      return
    }
    const row = groups.flatMap((roots, i) => {
      const column = this.column(roots[0]!.id)
      this.load(column.block, roots)
      return i === 0 ? [column.el] : [this.divider(i - 1), column.el]
    })
    syncChildren(this.root, row)
    // 正在拖的那一下归指针：别处的改动不能把列宽弹回去
    if (!this.endDrag) this.paint(columnShares(this.heads, this.deps.view()?.columns?.widths))
    this.fit()
  }

  private paint(shares: number[]): void {
    this.shares = shares
    this.heads.forEach((head, i) => {
      this.columns.get(head)!.el.style.flexGrow = String(shares[i])
    })
  }

  private fit(): void {
    const width = this.root.clientWidth
    if (!width) return
    const count = this.heads.length
    // 堆叠时分隔条不占位，仍要按并排时的 flex-basis 预算，否则临界宽度会来回翻转。
    const gap = count > 1 ? parseFloat(getComputedStyle(this.dividers[0]!).flexBasis) : 0
    const stacked = count > 1 && columnsStack(width - gap * (count - 1), count)
    if (stacked) this.endDrag?.()
    this.root.toggleAttribute('data-stacked', stacked)
  }

  private drop(head: string): void {
    const column = this.columns.get(head)
    if (!column) return
    this.columns.delete(head)
    column.block.flush()
    column.block.dispose()
    column.el.remove()
  }

  private column(head: string): Column {
    const had = this.columns.get(head)
    if (had) return had
    const host = document.createElement('div')
    host.className = 'vcols-editor'
    host.spellcheck = false
    const block = new EditableBlock({
      host,
      store: this.deps.store,
      write: this.deps.write,
      // 列的根是派生的行：不能并进上一行、搬出这一列；删掉它就是删这一列
      structuralScope: 'roots',
      rootRemoveFill: false,
      load: (ed, ids) => {
        if (!ed) return
        if (ids && !flatten(ed.doc).some((b) => ids.includes(b.id))) return
        ed.reloadFromStore()
      },
      wire: (editor, change) => this.deps.wire(editor, change),
      onChange: () => this.deps.onChange(),
      onFocus: (editor) => this.deps.onFocus(editor),
    })
    block.ensureEditor()
    const el = document.createElement('div')
    el.className = 'vcols-col'
    el.style.minWidth = `min(100%, ${CSS.px(COLUMN_MIN_PX).toString()})`
    el.dataset.column = head
    el.append(block.root)
    const column = { el, block }
    this.columns.set(head, column)
    return column
  }

  /** 只在这一列换了块时装：同一批根的内容变化由 `EditableBlock` 自己跟，重装会丢光标 */
  private load(block: EditableBlock, roots: readonly Block[]): void {
    const ed = block.ed
    if (!ed) return
    const had = ed.doc.roots
    if (had.length === roots.length && had.every((b, i) => b.id === roots[i]!.id)) return
    const displayProps = roots.length === 1 ? ownerDataOfBlock(roots[0]!).defaultDisplayProps : undefined
    ed.loadPage({ roots: [...roots], folded: ed.doc.folded, ...(displayProps !== undefined ? { displayProps } : {}) })
  }

  private divider(at: number): HTMLElement {
    const had = this.dividers[at]
    if (had) return had
    const el = document.createElement('div')
    el.className = 'vcols-divider'
    el.setAttribute('role', 'separator')
    el.setAttribute('aria-orientation', 'vertical')
    el.setAttribute('aria-label', t('ui.columns.resize'))
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      this.startDrag(el, at, e)
    })
    el.addEventListener('dblclick', () => this.save(null))
    this.dividers[at] = el
    return el
  }

  /** 先让各列收尾：正在打字的那一行若等失焦才结账，那笔会排到列宽后面，撤销第一下就像没反应 */
  private save(widths: Record<string, number> | null): void {
    for (const column of this.columns.values()) column.block.flush()
    this.deps.setWidths(widths)
  }

  /** 拖动中只改画面，松手才写一次：一次拖动一步撤销 */
  private startDrag(el: HTMLElement, at: number, down: PointerEvent): void {
    this.endDrag?.()
    const widths = this.heads.map((head) => this.columns.get(head)!.el.getBoundingClientRect().width)
    const text = widths.reduce((sum, w) => sum + w, 0)
    if (text <= 0) return
    const perPx = this.heads.length / text
    // 窗口缩小后部分列可能已经贴住最小宽度，拖动从屏上实际分配的份数起步。
    const from = widths.map((w) => w * perPx)
    const saved = this.shares
    const shield = raiseShield('col-resize')
    el.setPointerCapture(down.pointerId)
    el.dataset.active = '1'
    const move = (e: PointerEvent): void => this.paint(dragShares(from, at, (e.clientX - down.clientX) * perPx, COLUMN_MIN_PX * perPx))
    const stop = (): void => {
      this.endDrag = null
      shield.remove()
      delete el.dataset.active
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', commit)
      el.removeEventListener('lostpointercapture', cancel)
    }
    const commit = (): void => {
      stop()
      if (this.shares !== saved) this.save(Object.fromEntries(this.heads.map((head, i) => [head, this.shares[i]!])))
    }
    const cancel = (): void => {
      stop()
      this.paint(saved)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', commit)
    el.addEventListener('lostpointercapture', cancel)
    this.endDrag = cancel
  }
}
