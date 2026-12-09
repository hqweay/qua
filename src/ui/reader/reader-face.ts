/**
 * **阅读面**一屏：工具条（回大纲／书名／页码／右槽）＋ 引擎宿主。
 *
 * 它不认识格式：拿到 `mime → kind` 与一个字节地址，引擎由 `createReaderEngine` 选。
 * 「面」不写库：摘录这件事交回装配层（一笔事务、一条撤销），这里只把
 * 选区 → `{text, locator}` 递出去。反馈就是高亮本身（创建后重画一次）。
 *
 * 三个 v1 边界：不嵌编辑器（那是第二套编辑器，摘录是命令不是写字）、不设第二条
 * 摘录列表（切回大纲＝组织列表，块底引用栏＝出处列表）、不在正文里画高亮
 * （书块只有一行字，高亮画在阅读面的投影上）。
 */
import { type BookKind } from '../../core/infra/assets.ts'
import { t } from '../../core/infra/msg.ts'
import type { CiteLocator } from '../../core/relations/cite.ts'
import type { ReadingProgress } from '../../core/storage/prefs.ts'
import { createIcon } from '../../view/icons.ts'
import { createReaderEngine } from '../../view/reader/index.ts'
import type { CiteHit, ReaderEngine } from '../../view/reader/engine.ts'
import type { Layers, Row } from '../overlay/layers.ts'

export interface ReaderFaceDeps {
  /** 这一块的书名（阅读面抬头；tab 条已经有它，这里只是同一屏内的上下文） */
  bookTitle: (blockId: string) => string
  /** 这本书的字节地址与格式；不是书／资产不在 ⇒ `null` */
  bookAsset: (blockId: string) => { url: string; kind: BookKind } | null
  /** 读到哪（设备态）；没读过 ⇒ `undefined` */
  progressOf: (blockId: string) => ReadingProgress | undefined
  /** 用户自己滚动后的位置（装配层负责节流与落盘） */
  onProgress: (blockId: string, p: ReadingProgress) => void
  /** 这本书的全部摘录（`cites` 边派生，不落盘） */
  citesOf: (blockId: string) => readonly CiteHit[]
  /** 选区 → 一条摘录（一笔事务、一条撤销）；成功 ⇒ `true` */
  onExcerpt: (blockId: string, text: string, locator: CiteLocator) => boolean
  /**
   * 划选气泡：**与正文同一份实现**（`owner='reader'`）。阅读面不开第二套浮条 —
   * 一个选区只有一条浮条，视觉与落位只有一处答案。
   */
  layers: Layers
  /** 在右槽打开这本书（工具条图标键与 ⇧⌘B 同一条路；开槽逻辑归装配层） */
  onOpenInDock: () => void
  /** 回大纲面 */
  onExit: () => void
}

export class ReaderFace {
  readonly root: HTMLElement
  private readonly deps: ReaderFaceDeps
  private readonly blockId: string
  /** 进面时要跳的位置（来自摘录出处 chip）；一次性，消费即清 */
  private initialLocator: CiteLocator | undefined
  private readonly scrollEl: HTMLElement
  private readonly titleEl: HTMLElement
  private readonly pageEl: HTMLElement
  private readonly statusEl: HTMLElement
  private engine: ReaderEngine | null = null
  private progressTimer = 0
  private pendingProgress: ReadingProgress | null = null
  private disposed = false

  constructor(deps: ReaderFaceDeps, blockId: string, initialLocator?: CiteLocator) {
    this.deps = deps
    this.blockId = blockId
    this.initialLocator = initialLocator

    const root = document.createElement('div')
    root.className = 'reader-face'

    const bar = document.createElement('div')
    bar.className = 'reader-bar'
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'reader-back'
    back.title = t('ui.reader.backToOutline')
    back.setAttribute('aria-label', t('ui.reader.backToOutline'))
    back.appendChild(createIcon('arrow-left', 'sm'))
    const backText = document.createElement('span')
    backText.textContent = t('ui.reader.outline')
    back.appendChild(backText)
    back.addEventListener('click', () => deps.onExit())
    this.titleEl = document.createElement('span')
    this.titleEl.className = 'reader-title ui-ellipsis ui-ellipsis-grow'
    this.titleEl.textContent = deps.bookTitle(blockId)
    this.pageEl = document.createElement('span')
    this.pageEl.className = 'reader-pageno'
    const dockBtn = document.createElement('button')
    dockBtn.type = 'button'
    dockBtn.className = 'reader-tool'
    dockBtn.dataset.tip = t('ui.reader.dockTip')
    dockBtn.setAttribute('aria-label', t('ui.reader.dockTip'))
    dockBtn.appendChild(createIcon('panel-right-open', 'sm'))
    dockBtn.addEventListener('click', () => deps.onOpenInDock())
    bar.append(back, this.titleEl, this.pageEl, dockBtn)

    const scrollEl = document.createElement('div')
    scrollEl.className = 'reader-scroll'
    this.scrollEl = scrollEl

    const status = document.createElement('div')
    status.className = 'reader-status'
    status.textContent = t('ui.reader.loading')
    this.statusEl = status

    root.append(bar, status, scrollEl)
    this.root = root
    document.addEventListener('selectionchange', this.onSelectionChange)
    scrollEl.addEventListener('scroll', this.onScrollClose, { passive: true })
  }

  async mount(host: HTMLElement): Promise<void> {
    host.appendChild(this.root)
    const book = this.deps.bookAsset(this.blockId)
    if (!book) {
      this.fail(t('ui.reader.noFile'))
      return
    }
    if (book.kind === 'epub') {
      this.fail(t('ui.reader.epubUnsupported'))
      return
    }
    const initial = this.initialLocator ? undefined : this.deps.progressOf(this.blockId)
    try {
      const engine = await createReaderEngine(book.kind, { url: book.url, ...(initial ? { initial } : {}) })
      if (this.disposed) {
        engine.destroy()
        return
      }
      this.engine = engine
      await engine.mount(this.scrollEl)
      if (this.disposed) return
      engine.paint(this.deps.citesOf(this.blockId))
      engine.onProgress((p) => this.queueProgress(p))
      this.statusEl.hidden = true
      this.setPageLabel(initial?.page ?? 1, engine.pages, initial ? initial.frac : undefined)
      const jump = this.initialLocator
      this.initialLocator = undefined
      if (jump) this.goTo(jump)
    } catch (e) {
      console.warn('[reader] open failed:', e)
      this.fail(t('ui.reader.failed'))
    }
  }

  /**
   * 跳到一处引用并闪一下。**不写阅读进度**：回跳是「查一下」，不是「读到这」——
   * 引擎在程序化滚动期间不派发进度事件（否则回跳一次就把读到一半的位置冲掉）。
   */
  goTo(locator: CiteLocator): void {
    this.engine?.goTo(locator, true)
    if (locator.kind === 'pdf') {
      const span = locator.spans[0]
      if (span) this.setPageLabel(span.page, this.engine?.pages ?? 0, span.rects[0]?.y ?? 0)
    }
  }

  /** 库变了（新建摘录／删除摘录）⇒ 只重画高亮，不重挂文档、不丢阅读位置 */
  refreshCites(): void {
    this.engine?.paint(this.deps.citesOf(this.blockId))
  }

  dispose(): void {
    this.disposed = true
    this.deps.layers.closeSelectionBar('reader')
    document.removeEventListener('selectionchange', this.onSelectionChange)
    this.scrollEl.removeEventListener('scroll', this.onScrollClose)
    window.clearTimeout(this.progressTimer)
    this.progressTimer = 0
    // 最后一段进度也要落（防抖窗口里关掉这本书不该丢）
    if (this.pendingProgress) this.deps.onProgress(this.blockId, this.pendingProgress)
    this.pendingProgress = null
    this.engine?.destroy()
    this.engine = null
    this.root.remove()
  }

  private fail(text: string): void {
    this.statusEl.hidden = false
    this.statusEl.textContent = text
    this.statusEl.classList.add('reader-status-failed')
  }

  /**
   * 页码 ＋ 百分比。百分比只在**知道位置**时画：没读过（`frac === undefined`）是
   * 另一件事，不假装 0%。分母用这一次打开时读到的总页数（与书卡同一份读数）。
   */
  private setPageLabel(page: number, pages: number, frac?: number): void {
    if (pages <= 0) {
      this.pageEl.textContent = ''
      return
    }
    if (frac === undefined) {
      this.pageEl.textContent = t('ui.reader.pageOf', { page: String(page), pages: String(pages) })
      return
    }
    const pct = Math.round(Math.min(1, Math.max(0, (page - 1 + frac) / pages)) * 100)
    this.pageEl.textContent = t('ui.reader.pagePct', { page: String(page), pages: String(pages), pct: String(pct) })
  }

  private queueProgress(p: ReadingProgress): void {
    this.pendingProgress = p
    this.setPageLabel(p.page, p.pages ?? this.engine?.pages ?? 0, p.frac)
    if (this.progressTimer !== 0) return
    this.progressTimer = window.setTimeout(() => {
      this.progressTimer = 0
      const pending = this.pendingProgress
      this.pendingProgress = null
      if (pending) this.deps.onProgress(this.blockId, pending)
    }, 400)
  }

  /** 阅读面没有 mark 轴：一个选区只有「摘录」与「复制」两行 */
  private selectionRows(): Row[] {
    return [
      { id: 'reader/excerpt', label: t('ui.reader.excerpt'), icon: 'lucide:quote', group: 'reader' },
      { id: 'reader/copy', label: t('ui.reader.copy'), icon: 'lucide:copy', group: 'reader' },
    ]
  }

  /** `selectionchange` 是文档级事件：只认落在**这一面**里的选区 */
  private onSelectionChange = (): void => {
    if (this.disposed) return
    const hit = this.engine?.selection()
    const rect = hit ? this.selectionRect() : null
    if (!rect) {
      this.deps.layers.closeSelectionBar('reader')
      return
    }
    this.deps.layers.openSelectionBar('reader', {
      rows: this.selectionRows(),
      anchor: rect,
      activeMarks: new Set(),
      expandedAxis: null,
      onPick: (row) => this.pick(row.id),
    })
  }

  /** 滚动即关：气泡锚在矩形快照上，滚动之后它就不再指向那一段 */
  private onScrollClose = (): void => {
    this.deps.layers.closeSelectionBar('reader')
  }

  private selectionRect(): DOMRect | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return null
    const rect = sel.getRangeAt(0).getBoundingClientRect()
    return rect.width === 0 && rect.height === 0 ? null : rect
  }

  /**
   * 一行动作。选区在气泡按下时仍活着（`mousedown preventDefault`），所以这里
   * 现取一次快照 —— 复制只写剪贴板、摘录走装配层的一笔事务。
   */
  private pick(id: string): void {
    const hit = this.engine?.selection()
    if (!hit) {
      this.deps.layers.closeSelectionBar('reader')
      return
    }
    if (id === 'reader/copy') {
      // 跨行文本已由引擎折成一格空白：与粘贴多行的语义一致
      void navigator.clipboard.writeText(hit.text).catch(() => {})
      this.deps.layers.closeSelectionBar('reader')
      return
    }
    if (id !== 'reader/excerpt') return
    if (this.deps.onExcerpt(this.blockId, hit.text, hit.locator)) {
      window.getSelection()?.removeAllRanges()
      this.deps.layers.closeSelectionBar('reader')
      this.refreshCites()
    }
  }
}
