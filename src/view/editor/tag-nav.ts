/**
 * **块标签与行内引用原子的方向键导航**：
 * - 正文折叠光标在普通块引用（`page`）、行内标签（`tag`）、实例胶囊（`obj`）左右侧按 →/← 逐枚选中；
 * - 正文光标在块尾按 →（或从块末引用继续按 →）进入 `.blk-tags` 逐枚选中归属 chip；
 * - 从首枚块标签按 ← 若块末是可导航行内引用原子则无缝回到该原子，否则回正文末尾；
 * - 选中态下 Enter/Space（当前打开）、Ctrl+Enter/Ctrl+Space（新标签）放行给绑定表 `core.ref/open-selected`；
 * - 选中态下 ⌫/Delete 摘除标签（`removeTag` 事务）或删除引用原子（`deleteAtomById` 事务），均可撤销。
 *
 * 为什么不把 chip/atom 做成可聚焦按钮：`.tx` 是唯一可编辑正文槽、焦点必须留在编辑器容器上；
 * 把焦点搬进去会打断 IME 与后续打字。这里保持 DOM 选区在正文里，用 `data-tag-selected` /
 * `data-atom-selected` 画选中态，并由行标记 `data-tag-nav` 暂时藏掉正文 caret。
 *
 * 只读/不可写块不从正文进入；组合期不接（事件层先问 `composing`）。选中态是视图态，不写库、不进撤销栈。
 */
import { isRefNavOpenKey, resolveKey } from '../../core/infra/bindings.ts'
import { plainLen, runById } from '../../core/model/runs.ts'
import { canWriteText } from '../../core/model/types.ts'
import type { BlockEditor } from './editor.ts'
import { isReadonlyBlock } from './block-dom.ts'
import { unmakeCard } from './card-ops.ts'
import { rowTagsEl, rowTxEl } from './row-dom.ts'
import {
  cellIndexOfRun,
  isModifierKeyName,
  isNavigableRefKind,
  navigableAtomAtCell,
  tagNavAfterRemove,
  tagNavStep,
  type TagNavState,
  type TagNavTarget,
} from './tag-nav-core.ts'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** 修饰键单独按下（Ctrl/Shift/Alt/Meta）不清原子选中：真实组合键会先发这一笔，清掉后后续打开键就落空了 */
function isModifierOnlyKey(e: KeyboardEvent): boolean {
  return isModifierKeyName(e.key)
}

export class TagNav {
  private state: TagNavState | null = null
  /** 刚失焦时暂存的选中态：鼠标点页签会先 blur 再 click，靠它带过那一下 */
  private remembered: TagNavState | null = null
  /** 这次失焦是否来自指针手势（主动点走），用于阻止之后窗口激活复活旧选中 */
  private rememberedHadPointer = false
  /** 真实窗口失焦时暂存的选中态（只等窗口重新激活恢复，应用内点走不算） */
  private windowStash: TagNavState | null = null
  private rememberCleanup: (() => void) | null = null
  private paintedRow: HTMLElement | null = null
  private paintedEl: HTMLElement | null = null
  private paintedAttr: 'data-tag-selected' | 'data-atom-selected' | null = null

  constructor(private readonly ed: BlockEditor) {}

  get active(): boolean {
    return this.state !== null
  }

  /** 当前选中的块/标签或行内引用原子（诊断、外部编辑面与测试用；无选中 ⇒ null） */
  current(): TagNavState | null {
    return this.state ? { ...this.state } : null
  }

  /** 捕获当前或刚失焦暂存的选中态（随 ViewState/镜像焦点保存；不改状态） */
  captureSnapshot(): TagNavState | null {
    if (this.state) return { ...this.state }
    return this.remembered ? { ...this.remembered } : null
  }

  /** 焦点是否还在能承接标签导航的编辑面上（正文容器或镜像标题这类可编辑子面） */
  surfaceFocused(): boolean {
    const active = document.activeElement as HTMLElement | null
    if (!active) return false
    if (active === this.ed.container) return true
    return active.isContentEditable === true && this.ed.container.contains(active)
  }

  /** 只恢复还成立的目标：块可写、标签 chip 或引用原子仍在当前 DOM 里 */
  canRestore(state: TagNavState): boolean {
    const block = this.ed.store.find(state.blockId)
    if (!block || isReadonlyBlock(block) || !canWriteText(block)) return false
    if (!this.ed.blockEl(state.blockId) && this.ed.virtualize) this.ed.applyWindow(state.blockId)
    if (!this.ed.blockEl(state.blockId)) return false
    if (state.kind === 'tag') {
      return this.chipsOf(state.blockId).some((c) => c.dataset.tagId === state.tagId)
    }
    return this.atomElOf(state.blockId, state.runId) !== null
  }

  /** 恢复选中态（视觉 + 键盘上下文）；目标已删/改动 ⇒ 返回 false 且不留假选中 */
  restore(state: TagNavState | null | undefined): boolean {
    this.forgetRemembered()
    if (!state || !this.canRestore(state)) {
      this.clearLive()
      return false
    }
    this.state = { ...state }
    this.paint()
    return this.state !== null
  }

  /** 清掉失焦暂存快照（显式取消/焦点回正文/离开页签后不再拿旧选中恢复） */
  forgetRemembered(): void {
    this.remembered = null
    this.rememberedHadPointer = false
    this.windowStash = null
    this.rememberCleanup?.()
    this.rememberCleanup = null
  }

  private armRememberCleanup(): void {
    if (this.rememberCleanup) return
    const forget = (): void => this.forgetRemembered()
    /**
     * 点页签/侧栏导航会先 blur 再 click：导航在目标 click 里捕获这一屏的位置。
     * 必须在冒泡阶段等目标 click 处理完再判（微任务/捕获阶段会抢在导航捕获前清掉暂存）。
     * 主动点走没有导航捕获，click 冒泡结束即取消，不能留到窗口切回时复活。
     */
    const afterClick = (): void => {
      if (this.state === null) this.forgetRemembered()
      this.rememberCleanup?.()
      this.rememberCleanup = null
    }
    document.addEventListener('pointerdown', forget, true)
    document.addEventListener('keydown', forget, true)
    document.addEventListener('click', afterClick)
    this.rememberCleanup = () => {
      document.removeEventListener('pointerdown', forget, true)
      document.removeEventListener('keydown', forget, true)
      document.removeEventListener('click', afterClick)
    }
  }

  /** 失焦时先收掉当前视觉再暂存；显式取消走 `clear()` 不暂存 */
  rememberAndClear(): void {
    if (this.state) {
      this.remembered = { ...this.state }
      this.rememberedHadPointer = this.ed.pointerDownNow()
      this.armRememberCleanup()
    }
    this.clearLive()
  }

  /** 真实窗口失焦：暂存选中态；主动指针点走造成的失焦不进窗口暂存 */
  stashForWindow(): void {
    const snapshot = this.state ?? (this.rememberedHadPointer ? null : this.remembered)
    if (snapshot) this.windowStash = { ...snapshot }
  }

  /** 窗口重新激活：校验目标与焦点归属后恢复视觉与键盘上下文；别的输入框持有焦点时不抢 */
  restoreForWindow(): boolean {
    const stash = this.windowStash
    this.windowStash = null
    const candidate = stash ?? (this.rememberedHadPointer ? null : this.remembered)
    this.forgetRemembered()
    if (!candidate) return false
    if (!this.ed.container.isConnected || this.ed.mirrorSel !== null) {
      this.clearLive()
      return false
    }
    if (!this.canRestore(candidate)) {
      this.clearLive()
      return false
    }
    const active = document.activeElement as HTMLElement | null
    const ownEditable = active !== null && active.isContentEditable === true && this.ed.container.contains(active)
    const allowed =
      active === null ||
      active === document.body ||
      active === document.documentElement ||
      active === this.ed.container ||
      ownEditable
    if (!allowed) {
      this.clearLive()
      return false
    }
    // 焦点已回到本编辑面（容器或镜像标题等）就不抢；回到 body/html 时补一次聚焦再画选中
    if (!ownEditable && active !== this.ed.container) this.ed.focusSelf({ preventScroll: true })
    this.state = { ...candidate }
    this.paint()
    return this.state !== null
  }

  /** 当前选中项的打开目标（供 `core.ref/open-selected` 与外部代理复用；无选中 ⇒ null） */
  selectedTarget(): TagNavTarget | null {
    if (!this.state) return null
    if (this.state.kind === 'tag') {
      return { blockId: this.state.blockId, kind: 'tag', to: this.state.tagId }
    }
    const block = this.ed.store.find(this.state.blockId)
    const run = block ? runById(block.content, this.state.runId) : undefined
    if (!run || run.t !== 'ref') return null
    return {
      blockId: this.state.blockId,
      kind: 'atom',
      runId: run.id,
      ...(run.to ? { to: run.to } : {}),
      ...(run.date ? { date: run.date } : {}),
    }
  }

  /** 按键在当前选中态下是否属于绑定表里的打开动作（单源：委托 `bindings.ts`） */
  isOpenKey(e: KeyboardEvent): boolean {
    if (this.ed.probe.isComposing) return false
    return isRefNavOpenKey(e, IS_MAC)
  }

  private chipsOf(blockId: string): HTMLElement[] {
    const row = this.ed.blockEl(blockId)
    const slot = rowTagsEl(row)
    if (!slot) return []
    return [...slot.querySelectorAll<HTMLElement>(':scope > .tag-chip[data-tag-id]')]
  }

  private atomElOf(blockId: string, runId: string): HTMLElement | null {
    const row = this.ed.blockEl(blockId)
    const tx = rowTxEl(row)
    if (!tx) return null
    const el = [...tx.querySelectorAll<HTMLElement>('.atom[data-atom-id]')].find(
      (node) => node.dataset.atomId === runId,
    )
    if (!el || (el.dataset.atomKind !== 'card' && !isNavigableRefKind(el.dataset.atomKind))) return null
    return el
  }

  /** 清掉选中态（焦点/输入/点按/换页时由事件层与 render 管线调） */
  clear(): void {
    this.forgetRemembered()
    this.clearLive()
  }

  private clearLive(): void {
    if (!this.state && !this.paintedRow && !this.paintedEl) return
    this.state = null
    this.paint()
  }

  /** 销毁编辑器时摘掉暂存快照的全局监听 */
  dispose(): void {
    this.clear()
  }

  /** 把当前状态画到 DOM 上（先摘旧标记，再按现存 chip/atom 校准；找不到就收口） */
  paint(): void {
    if (this.paintedEl && this.paintedAttr) {
      this.paintedEl.removeAttribute(this.paintedAttr)
      this.paintedEl.removeAttribute('aria-selected')
    }
    if (this.paintedRow) delete this.paintedRow.dataset.tagNav
    this.paintedEl = null
    this.paintedAttr = null
    this.paintedRow = null
    if (!this.state) return
    const row = this.ed.blockEl(this.state.blockId)
    if (!row) {
      this.state = null
      return
    }
    if (this.state.kind === 'tag') {
      const { blockId, tagId } = this.state
      const chip = this.chipsOf(blockId).find((c) => c.dataset.tagId === tagId) ?? null
      if (!chip) {
        this.state = null
        return
      }
      chip.dataset.tagSelected = '1'
      chip.setAttribute('aria-selected', 'true')
      row.dataset.tagNav = '1'
      this.paintedRow = row
      this.paintedEl = chip
      this.paintedAttr = 'data-tag-selected'
      return
    }
    const atom = this.atomElOf(this.state.blockId, this.state.runId)
    if (!atom) {
      this.state = null
      return
    }
    atom.dataset.atomSelected = '1'
    atom.setAttribute('aria-selected', 'true')
    row.dataset.tagNav = '1'
    this.paintedRow = row
    this.paintedEl = atom
    this.paintedAttr = 'data-atom-selected'
  }

  /** 重画/换行 DOM 之后补画：旧节点已随重画离开文档，按 id 找回新节点 */
  repaint(): void {
    if (this.state || this.paintedRow || this.paintedEl) this.paint()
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

  /** 导航类全局快捷键（切页签/历史返回）放行并保留选中态，让捕获拿到它 */
  private keepsSelectionFor(e: KeyboardEvent): boolean {
    if (!(e.ctrlKey || e.metaKey || e.altKey)) return false
    // 历史键的 when 读 canGoBack/canGoForward（由装配层提供）；这里只判「是不是导航键」，按可用乐观求值
    const hit = resolveKey(e, { ...this.ed.ctxKeys(), canGoBack: true, canGoForward: true }, IS_MAC).hit
    const command = hit?.command ?? ''
    return command.startsWith('core.tab/') || command.startsWith('core.history/')
  }

  /** 外部编辑面（自动镜像页根行 `.mirror-title` / `.mirror-tail`）进入首/末枚标签选中 */
  enterEdge(blockId: string, edge: 'first' | 'last'): boolean {
    const chips = this.chipsOf(blockId)
    const chip = edge === 'first' ? chips[0] : chips[chips.length - 1]
    const tagId = chip?.dataset.tagId
    if (!tagId) return false
    this.state = { kind: 'tag', blockId, tagId }
    this.paint()
    return true
  }

  /** 显式进入某枚可导航行内引用原子（供外部代理/测试复用） */
  enterAtom(blockId: string, runId: string): boolean {
    if (!this.atomElOf(blockId, runId)) return false
    this.state = { kind: 'atom', blockId, runId }
    this.paint()
    return true
  }

  /**
   * 外部编辑面持焦点期间代转标签导航键：复用同一份 `tagNavStep` 与 `removeTag` 事务，
   * 打开键保留选中态交由绑定表统一分派，越界时回调外部焦点落点（标题末尾 / 尾部落点），不抢隐藏的 `.tx`。
   */
  handleExternalKey(
    e: KeyboardEvent,
    hooks: { onExitLeft: () => void; onExitRight: () => void; onAfterRemove?: (hasMore: boolean) => void },
  ): boolean {
    if (e.isComposing || this.ed.probe.isComposing) return false
    if (!this.state || this.state.kind !== 'tag') return false
    if (isModifierOnlyKey(e)) return false
    if (this.isOpenKey(e)) return false
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const chips = this.chipsOf(this.state.blockId)
        if (chips.length === 0) {
          this.clear()
          if (e.key === 'ArrowRight') hooks.onExitRight()
          else hooks.onExitLeft()
          return true
        }
        const { tagId } = this.state
        const cur = chips.findIndex((c) => c.dataset.tagId === tagId)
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
        this.state = { kind: 'tag', blockId: this.state.blockId, tagId: next.dataset.tagId }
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
          this.state = nextChip?.dataset.tagId ? { kind: 'tag', blockId, tagId: nextChip.dataset.tagId } : null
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
    if (this.keepsSelectionFor(e)) return false
    this.clear()
    return false
  }

  /**
   * `keydown` 的总入口：返回 true 表示已处理（调用方要 preventDefault）。
   * 选中态下的打开键保留状态放行给 `dispatch.ts` 走三表；其余未接管键先清掉选中态再放行。
   */
  handleKey(e: KeyboardEvent): boolean {
    if (e.isComposing || this.ed.probe.isComposing) return false
    if (!this.state) return this.tryEnter(e)
    if (!this.surfaceFocused()) return false
    if (this.state.kind === 'atom' && this.paintedEl?.dataset.atomKind === 'card' &&
        (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && this.ed.events.atomMenu) {
      const { blockId, runId } = this.state
      this.ed.events.atomMenu({ blockId, runId, kind: 'card' }, this.paintedEl, this.paintedEl.getBoundingClientRect())
      return true
    }
    if (isModifierOnlyKey(e)) return false
    if (this.isOpenKey(e)) return false
    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        return this.step(e.key === 'ArrowRight' ? 1 : -1)
      }
      if (e.key === 'Backspace' || e.key === 'Delete') return this.removeSelected()
      if (e.key === 'Escape') {
        this.exitFromCurrent()
        return true
      }
    }
    if (this.keepsSelectionFor(e)) return false
    this.clear()
    return false
  }

  private step(dir: -1 | 1): boolean {
    if (!this.state) return false
    const { blockId } = this.state
    const block = this.ed.store.find(blockId)
    if (this.state.kind === 'atom') {
      if (!block || isReadonlyBlock(block) || !canWriteText(block)) {
        this.exitToText()
        return true
      }
      const cell = cellIndexOfRun(block.content, this.state.runId)
      if (cell < 0) {
        this.exitToText()
        return true
      }
      const nextCell = cell + dir
      const nextAtom = navigableAtomAtCell(block.content, nextCell)
      if (nextAtom && this.atomElOf(blockId, nextAtom.id)) {
        this.state = { kind: 'atom', blockId, runId: nextAtom.id }
        this.paint()
        return true
      }
      if (dir === 1 && nextCell >= plainLen(block.content)) {
        const firstTag = this.chipsOf(blockId)[0]?.dataset.tagId
        if (firstTag) {
          this.state = { kind: 'tag', blockId, tagId: firstTag }
          this.paint()
          return true
        }
      }
      this.exitToOffset(blockId, dir === 1 ? cell + 1 : cell)
      return true
    }
    const chips = this.chipsOf(blockId)
    if (chips.length === 0) {
      this.exitToText()
      return true
    }
    const { tagId } = this.state
    const cur = chips.findIndex((c) => c.dataset.tagId === tagId)
    const move = tagNavStep(cur, chips.length, dir)
    if (move.kind === 'exit') {
      if (dir === -1 && block && !isReadonlyBlock(block) && canWriteText(block)) {
        const lastCell = plainLen(block.content) - 1
        const lastAtom = lastCell >= 0 ? navigableAtomAtCell(block.content, lastCell) : null
        if (lastAtom && this.atomElOf(blockId, lastAtom.id)) {
          this.state = { kind: 'atom', blockId, runId: lastAtom.id }
          this.paint()
          return true
        }
      }
      this.exitToText()
      return true
    }
    const next = chips[move.index]
    if (!next?.dataset.tagId) {
      this.exitToText()
      return true
    }
    this.state = { kind: 'tag', blockId, tagId: next.dataset.tagId }
    this.paint()
    return true
  }

  /** 正文折叠光标贴近可导航引用原子（←/→ 两侧）或块尾（→ 进标签列）时进入原子选中态 */
  private tryEnter(e: KeyboardEvent): boolean {
    if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) {
      return false
    }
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
    const len = plainLen(block.content)
    if (e.key === 'ArrowRight') {
      if (sel.aOff < len) {
        const hit = navigableAtomAtCell(block.content, sel.aOff)
        if (hit && this.atomElOf(blockId, hit.id)) {
          this.state = { kind: 'atom', blockId, runId: hit.id }
          this.paint()
          return true
        }
        return false
      }
      const tagId = this.chipsOf(blockId)[0]?.dataset.tagId
      if (!tagId) return false
      this.state = { kind: 'tag', blockId, tagId }
      this.paint()
      return true
    }
    if (sel.aOff <= 0) return false
    const hit = navigableAtomAtCell(block.content, sel.aOff - 1)
    if (!hit || !this.atomElOf(blockId, hit.id)) return false
    this.state = { kind: 'atom', blockId, runId: hit.id }
    this.paint()
    return true
  }

  private exitFromCurrent(): void {
    if (this.state?.kind === 'atom') {
      const { blockId, runId } = this.state
      const block = this.ed.store.find(blockId)
      const cell = block ? cellIndexOfRun(block.content, runId) : -1
      if (block && cell >= 0) {
        this.exitToOffset(blockId, cell + 1)
        return
      }
    }
    this.exitToText()
  }

  /** 退出选中态并把光标放到指定正文偏移 */
  private exitToOffset(blockId: string, off: number): void {
    this.clear()
    const b = this.ed.store.find(blockId)
    if (!b || isReadonlyBlock(b) || !canWriteText(b)) return
    const clamped = Math.max(0, Math.min(off, plainLen(b.content)))
    this.ed.placeCaret(blockId, clamped)
    if (!this.ed.ownsCaretSurface()) this.ed.focusSelf({ preventScroll: true })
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
    if (this.state.kind === 'atom') {
      const { blockId, runId } = this.state
      const block = this.ed.store.find(blockId)
      if (!block || isReadonlyBlock(block) || !canWriteText(block)) {
        this.exitFromCurrent()
        return true
      }
      this.clear()
      const cell = cellIndexOfRun(block.content, runId)
      const removed = runById(block.content, runId)?.t === 'card'
        ? unmakeCard(this.ed, blockId, cell) : this.ed.deleteAtomById(blockId, runId)
      if (!removed) {
        this.exitToText()
        return true
      }
      if (!this.ed.ownsCaretSurface()) this.ed.focusSelf({ preventScroll: true })
      return true
    }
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
      this.state = nextChip?.dataset.tagId ? { kind: 'tag', blockId, tagId: nextChip.dataset.tagId } : null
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
