/**
 * **阅读面**一屏：工具条（回大纲／书名／页码）＋ 引擎宿主 ＋ 划选浮条。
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
  private readonly excerptBtn: HTMLButtonElement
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
    bar.append(back, this.titleEl, this.pageEl)

    const scrollEl = document.createElement('div')
    scrollEl.className = 'reader-scroll'
    this.scrollEl = scrollEl

    const status = document.createElement('div')
    status.className = 'reader-status'
    status.textContent = t('ui.reader.loading')
    this.statusEl = status

    const excerpt = document.createElement('button')
    excerpt.type = 'button'
    excerpt.className = 'reader-excerpt'
    excerpt.hidden = true
    excerpt.textContent = t('ui.reader.excerpt')
    excerpt.addEventListener('mousedown', (e) => {
      // 按下会塌掉选区：先收下这一次，再取快照
      e.preventDefault()
      e.stopPropagation()
      this.takeSelection()
    })
    this.excerptBtn = excerpt

    root.append(bar, status, scrollEl, excerpt)
    this.root = root
    document.addEventListener('selectionchange', this.onSelectionChange)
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
      this.setPageLabel(initial?.page ?? 1, engine.pages)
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
      const page = locator.spans[0]?.page
      if (page !== undefined) this.setPageLabel(page, this.engine?.pages ?? 0)
    }
  }

  /** 库变了（新建摘录／删除摘录）⇒ 只重画高亮，不重挂文档、不丢阅读位置 */
  refreshCites(): void {
    this.engine?.paint(this.deps.citesOf(this.blockId))
  }

  dispose(): void {
    this.disposed = true
    document.removeEventListener('selectionchange', this.onSelectionChange)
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

  private setPageLabel(page: number, pages: number): void {
    this.pageEl.textContent = pages > 0 ? t('ui.reader.pageOf', { page: String(page), pages: String(pages) }) : ''
  }

  private queueProgress(p: ReadingProgress): void {
    this.pendingProgress = p
    this.setPageLabel(p.page, p.pages ?? this.engine?.pages ?? 0)
    if (this.progressTimer !== 0) return
    this.progressTimer = window.setTimeout(() => {
      this.progressTimer = 0
      const pending = this.pendingProgress
      this.pendingProgress = null
      if (pending) this.deps.onProgress(this.blockId, pending)
    }, 400)
  }

  /** `selectionchange` 是文档级事件：只认落在**这一面**里的选区 */
  private onSelectionChange = (): void => {
    if (this.disposed) return
    const hit = this.engine?.selection()
    if (!hit) {
      this.hideExcerptBtn()
      return
    }
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) {
      this.hideExcerptBtn()
      return
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect()
    const face = this.root.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      this.hideExcerptBtn()
      return
    }
    const x = Math.min(Math.max(rect.left + rect.width / 2 - face.left, 48), Math.max(48, face.width - 48))
    const y = Math.min(Math.max(rect.bottom - face.top + 6, 6), Math.max(6, face.height - 40))
    this.excerptBtn.style.left = `${x}px`
    this.excerptBtn.style.top = `${y}px`
    this.excerptBtn.hidden = false
  }

  private hideExcerptBtn(): void {
    this.excerptBtn.hidden = true
  }

  private takeSelection(): void {
    const hit = this.engine?.selection()
    if (!hit) {
      this.hideExcerptBtn()
      return
    }
    if (this.deps.onExcerpt(this.blockId, hit.text, hit.locator)) {
      window.getSelection()?.removeAllRanges()
      this.hideExcerptBtn()
      this.refreshCites()
    }
  }
}
