/**
 * **块标签的方向键导航**：正文光标在块尾按 → 逐枚选中 `.blk-tags` 里的归属 chip，
 * →/← 挪动、越界回正文；选中时 ⌫/Delete 摘掉归属（走 `removeTag` 的一笔事务，可撤销）。
 *
 * 为什么不把 chip 做成可聚焦按钮：`.tx` 是唯一可编辑正文槽、焦点必须留在编辑器容器上；
 * 把焦点搬进 chip 会打断 IME 与后续打字。这里保持 DOM 选区在正文末尾，用 `data-tag-selected`
 * 把选中态画在 chip 上，并由行标记 `data-tag-nav` 暂时藏掉正文 caret。
 *
 * 只读/不可写块不接；组合期不接（事件层先问 `composing`）。选中态是视图态，不写库、
 * 不进撤销栈；摘标签的写与撤销归 `BlockEditor.removeTag`。
 */
import { plainLen } from '../../core/model/runs.ts'
import { canWriteText } from '../../core/model/types.ts'
import type { BlockEditor } from './editor.ts'
import { isReadonlyBlock } from './block-dom.ts'
import { rowTagsEl } from './row-dom.ts'
import { tagNavAfterRemove, tagNavStep } from './tag-nav-core.ts'

interface NavState {
  blockId: string
  /** 选中的是哪一枚归属（按 tagId 记，重排/外部改动后仍跟同一枚） */
  tagId: string
}

export class TagNav {
  private state: NavState | null = null
  private paintedRow: HTMLElement | null = null
  private paintedChip: HTMLElement | null = null

  constructor(private readonly ed: BlockEditor) {}

  get active(): boolean {
    return this.state !== null
  }

  /** 当前选中的块/标签（诊断与测试用；无选中 ⇒ null） */
  current(): { blockId: string; tagId: string } | null {
    return this.state ? { ...this.state } : null
  }

  private chipsOf(blockId: string): HTMLElement[] {
    const row = this.ed.blockEl(blockId)
    const slot = rowTagsEl(row)
    if (!slot) return []
    return [...slot.querySelectorAll<HTMLElement>(':scope > .tag-chip[data-tag-id]')]
  }

  /** 清掉选中态（焦点/输入/点按/换页时由事件层与 render 管线调） */
  clear(): void {
    if (!this.state && !this.paintedRow && !this.paintedChip) return
    this.state = null
    this.paint()
  }

  /** 把当前状态画到 DOM 上（先摘旧标记，再按现存 chip 校准；找不到就收口） */
  paint(): void {
    if (this.paintedChip) {
      this.paintedChip.removeAttribute('data-tag-selected')
      this.paintedChip.removeAttribute('aria-selected')
    }
    if (this.paintedRow) delete this.paintedRow.dataset.tagNav
    this.paintedChip = null
    this.paintedRow = null
    if (!this.state) return
    const row = this.ed.blockEl(this.state.blockId)
    if (!row) {
      this.state = null
      return
    }
    const chips = this.chipsOf(this.state.blockId)
    const chip = chips.find((c) => c.dataset.tagId === this.state!.tagId) ?? null
    if (!chip) {
      this.state = null
      return
    }
    chip.dataset.tagSelected = '1'
    chip.setAttribute('aria-selected', 'true')
    row.dataset.tagNav = '1'
    this.paintedRow = row
    this.paintedChip = chip
  }

  /** 重画/换行 DOM 之后补画：旧节点已随重画离开文档，按 id 找回新 chip */
  repaint(): void {
    if (this.state || this.paintedRow || this.paintedChip) this.paint()
  }

  /**
   * 新挂上的归属 chip 的入场标记：只在真正发生「加标签」的时刻挂一次，
   * 不放在 CSS 默认里（否则每次整行重画所有 chip 都会重播）。
   */
  markAdded(blockId: string, tagId: string): void {
    const row = this.ed.blockEl(blockId)
    const slot = rowTagsEl(row)
    if (!slot) return
    const chip = [...slot.querySelectorAll<HTMLElement>(':scope > .tag-chip[data-tag-id]')].find(
      (c) => c.dataset.tagId === tagId,
    )
    if (!chip) return
    chip.dataset.tagEnter = '1'
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      chip.removeEventListener('animationend', onEnd)
      delete chip.dataset.tagEnter
    }
    const onEnd = (e: AnimationEvent): void => {
      if (e.target !== chip) return
      finish()
    }
    chip.addEventListener('animationend', onEnd)
    // reduced-motion 下动画不跑，animationend 永不来：定时收口
    window.setTimeout(finish, 400)
  }

  /** 外部编辑面（自动镜像页根行 `.mirror-title` / `.mirror-tail`）进入首/末枚标签选中 */
  enterEdge(blockId: string, edge: 'first' | 'last'): boolean {
    const chips = this.chipsOf(blockId)
    const chip = edge === 'first' ? chips[0] : chips[chips.length - 1]
    const tagId = chip?.dataset.tagId
    if (!tagId) return false
    this.state = { blockId, tagId }
    this.paint()
    return true
  }

  /**
   * 外部编辑面持焦点期间代转标签导航键：复用同一份 `tagNavStep` 与 `removeTag` 事务，
   * 越界时回调外部焦点落点（标题末尾 / 尾部落点），不抢隐藏的 `.tx`。
   */
  handleExternalKey(
    e: KeyboardEvent,
    hooks: { onExitLeft: () => void; onExitRight: () => void; onAfterRemove?: (hasMore: boolean) => void },
  ): boolean {
    if (e.isComposing || this.ed.probe.isComposing) return false
    if (!this.state) return false
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const chips = this.chipsOf(this.state.blockId)
        if (chips.length === 0) {
          this.clear()
          if (e.key === 'ArrowRight') hooks.onExitRight()
          else hooks.onExitLeft()
          return true
        }
        const cur = chips.findIndex((c) => c.dataset.tagId === this.state!.tagId)
        const move = tagNavStep(cur, chips.length, e.key === 'ArrowRight' ? 1 : -1)
        if (move.kind === 'exit') {
          this.clear()
          if (e.key === 'ArrowRight') hooks.onExitRight()
          else hooks.onExitLeft()
          return true
        }
        const next = chips[move.index]
        if (!next?.dataset.tagId) {
          this.clear()
          if (e.key === 'ArrowRight') hooks.onExitRight()
          else hooks.onExitLeft()
          return true
        }
        this.state = { blockId: this.state.blockId, tagId: next.dataset.tagId }
        this.paint()
        return true
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        const { blockId, tagId } = this.state
        const block = this.ed.store.find(blockId)
        if (!block || isReadonlyBlock(block) || !canWriteText(block)) {
          this.clear()
          hooks.onExitLeft()
          return true
        }
        const chips = this.chipsOf(blockId)
        const idx = chips.findIndex((c) => c.dataset.tagId === tagId)
        if (idx < 0) {
          this.clear()
          hooks.onExitLeft()
          return true
        }
        const remaining = chips.length - 1
        const after = tagNavAfterRemove(idx, remaining)
        if (after.kind === 'exit') this.state = null
        else {
          const nextChip = chips[idx < remaining ? idx + 1 : idx - 1]
          this.state = nextChip?.dataset.tagId ? { blockId, tagId: nextChip.dataset.tagId } : null
        }
        const removed = this.ed.removeTag(blockId, tagId)
        if (!removed) {
          this.clear()
          hooks.onExitLeft()
          return true
        }
        if (after.kind === 'exit' || !this.state) {
          this.clear()
          hooks.onAfterRemove?.(false)
          return true
        }
        this.paint()
        hooks.onAfterRemove?.(true)
        return true
      }
      if (e.key === 'Escape') {
        this.clear()
        hooks.onExitLeft()
        return true
      }
    }
    this.clear()
    return false
  }

  /**
   * `keydown` 的总入口：返回 true 表示已处理（调用方要 preventDefault）。
   * 选中态下未接管的键先清掉选中态再放行（Enter/打字/撤销照常落到正文）。
   */
  handleKey(e: KeyboardEvent): boolean {
    if (e.isComposing || this.ed.probe.isComposing) return false
    if (!this.state) return this.tryEnter(e)
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const chips = this.chipsOf(this.state.blockId)
        if (chips.length === 0) {
          this.exitToText()
          return true
        }
        const cur = chips.findIndex((c) => c.dataset.tagId === this.state!.tagId)
        const move = tagNavStep(cur, chips.length, e.key === 'ArrowRight' ? 1 : -1)
        if (move.kind === 'exit') {
          this.exitToText()
          return true
        }
        const next = chips[move.index]
        if (!next?.dataset.tagId) {
          this.exitToText()
          return true
        }
        this.state = { blockId: this.state.blockId, tagId: next.dataset.tagId }
        this.paint()
        return true
      }
      if (e.key === 'Backspace' || e.key === 'Delete') return this.removeSelected()
      if (e.key === 'Escape') {
        this.exitToText()
        return true
      }
    }
    this.clear()
    return false
  }

  /** 正文末尾的折叠光标按 → 进入标签列（第一枚） */
  private tryEnter(e: KeyboardEvent): boolean {
    if (e.key !== 'ArrowRight' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false
    if (!this.ed.ownsCaretSurface()) return false
    const dom = document.getSelection()
    if (!dom || dom.rangeCount === 0 || !dom.isCollapsed) return false
    const anchor = dom.anchorNode
    const el = anchor instanceof Element ? anchor : anchor?.parentElement
    const tx = el?.closest<HTMLElement>('.tx')
    if (!tx || tx.closest('[data-readonly]')) return false
    const row = tx.closest<HTMLElement>('.blk[data-block-id]')
    const blockId = row?.dataset.blockId
    if (!row || !blockId || this.ed.blockEl(blockId) !== row) return false
    const block = this.ed.store.find(blockId)
    if (!block || isReadonlyBlock(block) || !canWriteText(block)) return false
    const sel = this.ed.readSel()
    if (!sel || sel.aBlock !== blockId || sel.hBlock !== blockId || sel.aOff !== sel.hOff) return false
    if (sel.aOff < plainLen(block.content)) return false
    const chip = this.chipsOf(blockId)[0]
    const tagId = chip?.dataset.tagId
    if (!tagId) return false
    this.state = { blockId, tagId }
    this.paint()
    return true
  }

  /** 退出选中态：把正文光标放回块尾（回正文） */
  private exitToText(): void {
    const id = this.state?.blockId ?? this.paintedRow?.dataset.blockId ?? null
    this.clear()
    if (!id) return
    const b = this.ed.store.find(id)
    if (!b || isReadonlyBlock(b) || !canWriteText(b)) return
    this.ed.placeCaret(id, plainLen(b.content))
    if (!this.ed.ownsCaretSurface()) this.ed.focusSelf({ preventScroll: true })
  }

  private removeSelected(): boolean {
    if (!this.state) return false
    const { blockId, tagId } = this.state
    const block = this.ed.store.find(blockId)
    if (!block || isReadonlyBlock(block) || !canWriteText(block)) {
      this.exitToText()
      return true
    }
    const chips = this.chipsOf(blockId)
    const idx = chips.findIndex((c) => c.dataset.tagId === tagId)
    if (idx < 0) {
      this.exitToText()
      return true
    }
    const remaining = chips.length - 1
    const after = tagNavAfterRemove(idx, remaining)
    // 先在状态里定好下一枚再写：removeTag 内部 renderAll → repaint 会按新列表重画
    if (after.kind === 'exit') this.state = null
    else {
      const nextChip = chips[idx < remaining ? idx + 1 : idx - 1]
      this.state = nextChip?.dataset.tagId ? { blockId, tagId: nextChip.dataset.tagId } : null
    }
    const removed = this.ed.removeTag(blockId, tagId)
    if (!removed) {
      this.exitToText()
      return true
    }
    if (after.kind === 'exit' || !this.state) {
      this.clear()
      const b = this.ed.store.find(blockId)
      if (b && !isReadonlyBlock(b) && canWriteText(b)) {
        this.ed.placeCaret(blockId, plainLen(b.content))
        if (!this.ed.ownsCaretSurface()) this.ed.focusSelf({ preventScroll: true })
      }
      return true
    }
    this.paint()
    if (!this.ed.ownsCaretSurface()) this.ed.focusSelf({ preventScroll: true })
    return true
  }
}
