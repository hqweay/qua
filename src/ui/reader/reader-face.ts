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
import { singleLineOf } from '../../core/model/runs.ts'
import { type BookKind } from '../../core/infra/assets.ts'
import { keyLabel } from '../../core/infra/bindings.ts'
import { t } from '../../core/infra/msg.ts'
import type { CiteLocator } from '../../core/relations/cite.ts'
import { READER_FONT_SCALES, type ReadingProgress } from '../../core/storage/prefs.ts'
import { createIcon } from '../../view/icons.ts'
import { createReaderEngine } from '../../view/reader/index.ts'
import type { CiteHit, ReaderEngine, RegionHit, TocNode } from '../../view/reader/engine.ts'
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
  /** 这台机器的阅读字号倍率（设备态）；引擎不支持就忽略 */
  fontScaleOf: () => number
  /** 用户改了字号（装配层落设备态并节流保存） */
  onFontScale: (scale: number) => void
  /** 这本书的全部摘录（`cites` 边派生，不落盘） */
  citesOf: (blockId: string) => readonly CiteHit[]
  /** 选区 → 一条摘录（一笔事务、一条撤销）；成功 ⇒ `true` */
  onExcerpt: (blockId: string, text: string, locator: CiteLocator) => boolean
  /** 选区 → 一条摘录＋批注子块并落焦点进子块（同上同一笔）；成功 ⇒ `true` */
  onAnnotate: (blockId: string, text: string, locator: CiteLocator) => boolean
  /** 区域 → 一张资产摘录（先入库，再一笔事务建块）；成功 ⇒ `true` */
  onRegionExcerpt: (blockId: string, blob: Blob, locator: CiteLocator) => Promise<boolean>
  /** 区域 → 一张资产摘录＋批注子块并落焦点进子块；成功 ⇒ `true` */
  onRegionAnnotate: (blockId: string, blob: Blob, locator: CiteLocator) => Promise<boolean>
  /** 区域 → 一张资产摘录，接着在它上面画遮挡；成功 ⇒ `true` */
  onRegionMask: (blockId: string, blob: Blob, locator: CiteLocator) => Promise<boolean>
  /** 区域 → 一次性 OCR 文字（空串＝没识别出字）；宿主没有 OCR 时不画文字两行 */
  onRegionOcrText?: (blob: Blob) => Promise<string>
  /** 点中一条摘录高亮：装配层负责「右槽开它住的容器并落行」（阅读面不离场） */
  onCiteActivate: (excerptBlockId: string) => void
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

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** 框选的起拖键：⌥，或这个平台的主修饰键（Windows/Linux 的 Ctrl、Mac 的 ⌘），且只按着它一个 */
function isRegionChord(e: { altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): boolean {
  if (e.shiftKey) return false
  const [mod, other] = IS_MAC ? [e.metaKey, e.ctrlKey] : [e.ctrlKey, e.metaKey]
  return !other && mod !== e.altKey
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
  private readonly tocBtn: HTMLButtonElement
  private readonly fontMinus: HTMLButtonElement
  private readonly fontPlus: HTMLButtonElement
  private readonly regionBtn: HTMLButtonElement
  /** 框选模式：从按下工具键到松手裁完（或取消） */
  private regionActive = false
  private pendingRegion: RegionHit | null = null
  /** 目录只取一次：`outline()` 对 PDF 要把每条 destination 解成页号，重复取不便宜 */
  private toc: TocNode[] | null = null
  private tocLoading: Promise<TocNode[]> | null = null
  private engine: ReaderEngine | null = null
  private progressTimer = 0
  private pendingProgress: ReadingProgress | null = null
  private disposed = false
  private bookKind: BookKind = 'pdf'
  private unsubSelection: (() => void) | null = null
  private unsubCiteHover: (() => void) | null = null
  private unsubCiteActivate: (() => void) | null = null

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
    const tocBtn = document.createElement('button')
    tocBtn.type = 'button'
    tocBtn.className = 'reader-tool'
    tocBtn.hidden = true
    tocBtn.dataset.tip = t('ui.reader.toc')
    tocBtn.setAttribute('aria-label', t('ui.reader.toc'))
    tocBtn.appendChild(createIcon('list-tree', 'sm'))
    tocBtn.addEventListener('click', () => this.openToc())
    this.tocBtn = tocBtn
    const fontMinus = document.createElement('button')
    fontMinus.type = 'button'
    fontMinus.className = 'reader-tool'
    fontMinus.hidden = true
    fontMinus.dataset.tip = t('ui.reader.fontSmaller')
    fontMinus.setAttribute('aria-label', t('ui.reader.fontSmaller'))
    fontMinus.appendChild(createIcon('minus', 'sm'))
    fontMinus.addEventListener('click', () => this.stepFont(-1))
    this.fontMinus = fontMinus
    const fontPlus = document.createElement('button')
    fontPlus.type = 'button'
    fontPlus.className = 'reader-tool'
    fontPlus.hidden = true
    fontPlus.dataset.tip = t('ui.reader.fontLarger')
    fontPlus.setAttribute('aria-label', t('ui.reader.fontLarger'))
    fontPlus.appendChild(createIcon('plus', 'sm'))
    fontPlus.addEventListener('click', () => this.stepFont(1))
    this.fontPlus = fontPlus
    const regionBtn = document.createElement('button')
    regionBtn.type = 'button'
    regionBtn.className = 'reader-tool'
    regionBtn.hidden = true
    regionBtn.dataset.tip = t('ui.reader.regionTip', { key: keyLabel('mod') })
    regionBtn.setAttribute('aria-label', t('ui.reader.region'))
    regionBtn.appendChild(createIcon('scan', 'sm'))
    regionBtn.addEventListener('click', () => this.toggleRegion())
    this.regionBtn = regionBtn
    const dockBtn = document.createElement('button')
    dockBtn.type = 'button'
    dockBtn.className = 'reader-tool'
    dockBtn.dataset.tip = t('ui.reader.dockTip')
    dockBtn.setAttribute('aria-label', t('ui.reader.dockTip'))
    dockBtn.appendChild(createIcon('panel-right-open', 'sm'))
    dockBtn.addEventListener('click', () => deps.onOpenInDock())
    bar.append(back, this.titleEl, this.pageEl, tocBtn, fontMinus, fontPlus, regionBtn, dockBtn)

    const scrollEl = document.createElement('div')
    scrollEl.className = 'reader-scroll'
    this.scrollEl = scrollEl

    const status = document.createElement('div')
    status.className = 'reader-status'
    status.textContent = t('ui.reader.loading')
    this.statusEl = status

    root.append(bar, status, scrollEl)
    this.root = root

    scrollEl.addEventListener('scroll', this.onScrollClose, { passive: true })
    // 框选键+拖动：capture 阶段截在文本层之前——同一记拖动里，修饰键就是「这一次要区域不是文字」的声明
    scrollEl.addEventListener('pointerdown', this.onRegionPointerDown, true)
    // 按住框选键的当下就换指针形：先预告、再起拖，用户不必按下后才发现拖错了种类
    window.addEventListener('keydown', this.onRegionKey)
    window.addEventListener('keyup', this.onRegionKey)
    window.addEventListener('blur', this.onRegionBlur)
  }

  async mount(host: HTMLElement): Promise<void> {
    host.appendChild(this.root)
    const book = this.deps.bookAsset(this.blockId)
    if (!book) {
      this.fail(t('ui.reader.noFile'))
      return
    }
    this.bookKind = book.kind

    const initial = this.initialLocator ? undefined : this.deps.progressOf(this.blockId)
    try {
      const engine = await createReaderEngine(book.kind, {
        url: book.url,
        fontScale: this.deps.fontScaleOf(),
        ...(initial ? { initial } : {}),
      })
      if (this.disposed) {
        engine.destroy()
        return
      }
      this.engine = engine
      await engine.mount(this.scrollEl)
      this.unsubSelection = engine.onSelection(this.onSelectionChange)
      // 高亮命中：悬停只换指针形（正文流里指针停留是常态，据此弹浮层会误挡正文）；
      // 点击才定位——落点（右槽开容器）归装配层，面只递出摘录块 id
      this.unsubCiteHover =
        engine.onCiteHover?.((id) => {
          if (!this.disposed) this.root.classList.toggle('reader-cite-hover', id !== null)
        }) ?? null
      this.unsubCiteActivate =
        engine.onCiteActivate?.((id) => {
          if (!this.disposed) this.deps.onCiteActivate(id)
        }) ?? null
      if (this.disposed) return
      engine.paint(this.deps.citesOf(this.blockId))
      engine.onProgress((p) => this.queueProgress(p))
      this.statusEl.hidden = true
      // 目录键在引擎就位后才出现：打不开的书不给一个点了没反应的入口
      this.tocBtn.hidden = false
      this.syncFontTools()
      this.syncRegionTools()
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
   * 跳到一处引用，默认闪一下。**不写阅读进度**：回跳是「查一下」，不是「读到这」——
   * 引擎在程序化滚动期间不派发进度事件（否则回跳一次就把读到一半的位置冲掉）。
   * 目录点击传 `flash = false`：它只是导航，页面上没有对应的高亮可闪。
   */
  goTo(locator: CiteLocator, flash = true): void {
    this.engine?.goTo(locator, flash)
    // 程序化跳转不派发进度 ⇒ 页码标签不会自己跟上；这里用纯读数当场写一次
    const at = this.engine?.positionOf(locator)
    if (at) this.setPageLabel(at.page, at.pages ?? this.engine?.pages ?? 0, at.frac)
  }

  /** 库变了（新建摘录／删除摘录）⇒ 只重画高亮，不重挂文档、不丢阅读位置 */
  refreshCites(): void {
    this.engine?.paint(this.deps.citesOf(this.blockId))
  }

  /**
   * 目录＝一颗键 ＋ 一块可滚列表。
   *
   * 用共享 popover：外点关、Esc 关、焦点归还、层级都由浮层栈负责；书目录是
   * 面内局部状态，不占正文宽度——常驻左栏会挤压 PDF 页宽与 EPUB 的 measure。
   */
  private openToc(): void {
    if (!this.engine || this.tocBtn.hidden) return
    // 目录与框选是同一时刻的两种意图：开目录就先收掉拖拽面
    if (this.regionActive) this.cancelRegion()
    this.deps.layers.closeSelectionBar('reader')
    this.deps.layers.openPopover(
      (host) => this.renderToc(host),
      () => this.tocBtn.getBoundingClientRect(),
      undefined,
      { el: this.tocBtn },
      'below',
    )
  }

  private renderToc(host: HTMLElement): void {
    host.classList.add('reader-toc')
    const list = document.createElement('div')
    list.className = 'reader-toc-list'
    host.appendChild(list)
    if (this.toc) {
      this.paintToc(list, this.toc)
      return
    }
    const note = document.createElement('div')
    note.className = 'reader-toc-note'
    note.textContent = t('ui.reader.tocLoading')
    list.appendChild(note)
    void this.loadToc().then((nodes) => {
      // 浮层可能在读取期间被关掉：不要往一个已经摘下来的宿主里写
      if (!host.isConnected) return
      list.replaceChildren()
      this.paintToc(list, nodes)
    })
  }

  /** 字号键只在引擎真的能改字号时出现（固定版式不实现 `setFontScale`） */
  private syncFontTools(): void {
    const can = typeof this.engine?.setFontScale === 'function'
    this.fontMinus.hidden = !can
    this.fontPlus.hidden = !can
    if (!can) return
    const cur = this.deps.fontScaleOf()
    let idx = READER_FONT_SCALES.findIndex((s) => Math.abs(s - cur) < 1e-6)
    if (idx < 0) idx = 1
    this.fontMinus.disabled = idx <= 0
    this.fontPlus.disabled = idx >= READER_FONT_SCALES.length - 1
  }

  private stepFont(delta: number): void {
    const cur = this.deps.fontScaleOf()
    let idx = READER_FONT_SCALES.findIndex((s) => Math.abs(s - cur) < 1e-6)
    if (idx < 0) idx = 1
    const next = READER_FONT_SCALES[idx + delta]
    if (next === undefined) return
    this.engine?.setFontScale?.(next)
    this.deps.onFontScale(next)
    this.syncFontTools()
  }

  /** 框选进行中（Esc 第六层的上下文键读它） */
  regionPicking(): boolean {
    return this.regionActive
  }

  /** 取消框选（Esc／再点一次／离开面）；真的取消了才 `true` */
  cancelRegion(): boolean {
    if (!this.regionActive) return false
    this.engine?.cancelRegionPick?.()
    this.regionActive = false
    this.pendingRegion = null
    this.syncRegionTools()
    this.deps.layers.closeSelectionBar('reader')
    return true
  }

  /** 框选键只在引擎真的能框选时出现（流式排版不实现 `pickRegion`） */
  private syncRegionTools(): void {
    const can = typeof this.engine?.pickRegion === 'function'
    this.regionBtn.hidden = !can
    if (!can) return
    if (this.regionActive) this.regionBtn.dataset.active = '1'
    else delete this.regionBtn.dataset.active
    this.regionBtn.setAttribute('aria-pressed', this.regionActive ? 'true' : 'false')
  }

  /**
   * 按住 Ctrl（Mac 是 ⌘）或 ⌥ 起拖就是区域框选：意图在拖动起点声明，不必先去工具栏武装模式。
   * 只认单独一个键——⇧+拖是文本选区的扩展操作；Mac 的 ⌃+点击是右键，不偷。
   * 引擎没有 `pickRegionAt`（流式排版）⇒ 原样放行，普通拖动仍可选文字。
   */
  private onRegionPointerDown = (e: PointerEvent): void => {
    if (this.disposed || this.regionActive || e.button !== 0) return
    if (!isRegionChord(e)) return
    const pick = this.engine?.pickRegionAt?.(e.clientX, e.clientY, e.pointerId)
    if (!pick) return
    e.preventDefault()
    e.stopPropagation()
    this.deps.layers.closeSelectionBar('reader')
    this.regionActive = true
    this.syncRegionTools()
    this.trackRegion(pick)
  }

  /**
   * 框选键按住期间给本面挂一枚类，让页面上的指针立刻换 crosshair（见 reader.css）：
   * 起拖前先知道这次拖动是框选，而不是按下后把文字选区拖出来才发现。引擎不支持
   * 框选（流式排版）时不挂——指针形不撒谎。
   */
  private onRegionKey = (e: KeyboardEvent): void => {
    if (this.disposed) return
    const down =
      isRegionChord(e) && typeof this.engine?.pickRegionAt === 'function'
    this.root.classList.toggle('reader-region-key', down)
  }

  private onRegionBlur = (): void => {
    this.root.classList.remove('reader-region-key')
  }

  /** 一次框选的结算：按钮武装（`pickRegion`）与按键起拖（`pickRegionAt`）共用同一份 */
  private trackRegion(pick: Promise<RegionHit | null>): void {
    void pick.then((hit) => {
      if (this.disposed) return
      this.regionActive = false
      this.syncRegionTools()
      if (!hit) return
      this.pendingRegion = hit
      // 按「动作」分两组：留进书（摘录／批注，图／文两式）｜带走（复制两式）——组间一道呼吸缝
      const rows: Row[] = [
        {
          id: 'reader/region-excerpt',
          label: t('ui.reader.excerptImage'),
          icon: 'lucide:image',
          group: 'reader/excerpt',
        },
        {
          id: 'reader/region-annotate-image',
          label: t('ui.reader.annotateImage'),
          // 同模态字形加增量：与摘录图片（image）成对，一眼读出「图 + 写批注」
          icon: 'lucide:image-plus',
          group: 'reader/excerpt',
        },
        {
          id: 'reader/region-mask',
          label: t('cmd.card.masks'),
          icon: 'lucide:rectangle-ellipsis',
          group: 'reader/excerpt',
        },
        {
          id: 'reader/region-copy',
          label: t('ui.reader.copyImage'),
          icon: 'lucide:copy',
          group: 'reader/copy',
        },
      ]
      // 没有 OCR 的宿主不画这两行：不摆一个点了没反应的按钮
      if (this.deps.onRegionOcrText) {
        rows.splice(2, 0, {
          id: 'reader/region-excerpt-text',
          label: t('ui.reader.excerptText'),
          icon: 'lucide:quote',
          group: 'reader/excerpt',
        })
        rows.splice(3, 0, {
          id: 'reader/region-annotate-text',
          label: t('ui.reader.annotateText'),
          icon: 'lucide:message-square-quote',
          group: 'reader/excerpt',
        })
        rows.push({
          id: 'reader/region-copy-text',
          label: t('ui.reader.copyText'),
          icon: 'lucide:text-search',
          group: 'reader/copy',
        })
      }
      this.deps.layers.openSelectionBar('reader', {
        rows,
        anchor: hit.rect,
        activeMarks: new Set(),
        expandedAxis: null,
        onPick: (row) => this.pickRegionRow(row.id),
      })
    })
  }

  private toggleRegion(): void {
    const engine = this.engine
    if (!engine?.pickRegion) return
    if (this.regionActive) {
      this.cancelRegion()
      return
    }
    this.deps.layers.closeSelectionBar('reader')
    this.regionActive = true
    this.syncRegionTools()
    this.trackRegion(engine.pickRegion())
  }

  /** 框选气泡一行：文字走一次性 OCR 后按去处分派；图两行只裁字节 */
  private pickRegionRow(id: string): void {
    const annotateText = id === 'reader/region-annotate-text'
    const ocrText = annotateText || id === 'reader/region-excerpt-text' || id === 'reader/region-copy-text'
    if (!ocrText && id !== 'reader/region-copy') {
      this.takeRegion(id === 'reader/region-mask' ? this.deps.onRegionMask : id === 'reader/region-annotate-image' ? this.deps.onRegionAnnotate : this.deps.onRegionExcerpt)
      return
    }
    const hit = this.pendingRegion
    this.pendingRegion = null
    this.deps.layers.closeSelectionBar('reader')
    if (!hit) return
    if (!ocrText) {
      try {
        void navigator.clipboard
          .write([new ClipboardItem({ 'image/png': hit.blob })])
          .catch(() => {})
      } catch {
        // 没有 ClipboardItem 的宿主：复制这条路本就不存在，不假装
      }
      return
    }
    const recognize = this.deps.onRegionOcrText
    if (!recognize) return
    void recognize(hit.blob).then((text) => {
      if (this.disposed || text.trim() === '') return
      if (id === 'reader/region-copy-text') {
        // 与 `app.copy` 同一条剪贴板语义：可选链短路，失败如实报
        void navigator.clipboard?.writeText(text).then(
          () => this.deps.layers.toast(t('ui.ocr.copied')),
          () => this.deps.layers.toast(t('err.clipboardFailed'), 'warn'),
        )
        return
      }
      // OCR 文字摘录＝普通文本摘录：与跨行划选同一条投影（一块一行）；locator 自带 source:'region'，框自然保留
      if (annotateText) {
        if (this.deps.onAnnotate(this.blockId, singleLineOf(text), hit.locator)) this.refreshCites()
        return
      }
      if (this.deps.onExcerpt(this.blockId, singleLineOf(text), hit.locator)) this.refreshCites()
    })
  }

  /** 框选已经裁好字节；这里只把它交给装配层（入库 + 一笔事务在那一侧） */
  private takeRegion(create: ReaderFaceDeps['onRegionExcerpt']): void {
    const hit = this.pendingRegion
    this.pendingRegion = null
    this.deps.layers.closeSelectionBar('reader')
    if (!hit) return
    void create(this.blockId, hit.blob, hit.locator).then((ok) => {
      if (ok && !this.disposed) this.refreshCites()
    })
  }

  private loadToc(): Promise<TocNode[]> {
    if (this.toc) return Promise.resolve(this.toc)
    if (!this.tocLoading) {
      this.tocLoading = (this.engine?.outline() ?? Promise.resolve([]))
        .then((nodes) => {
          this.toc = nodes
          return nodes
        })
        .catch(() => {
          this.toc = []
          return this.toc
        })
    }
    return this.tocLoading
  }

  private paintToc(list: HTMLElement, nodes: readonly TocNode[]): void {
    if (nodes.length === 0) {
      const note = document.createElement('div')
      note.className = 'reader-toc-note'
      note.textContent = t('ui.reader.tocEmpty')
      list.appendChild(note)
      return
    }
    for (const node of nodes) {
      const locator = node.locator
      // 没有 locator 的是分组头：只说明下面几条属于谁，不假装能跳
      if (!locator) {
        const group = document.createElement('div')
        group.className = 'reader-toc-group'
        group.style.setProperty('--depth', String(Math.min(6, node.depth)))
        group.textContent = node.title
        list.appendChild(group)
        continue
      }
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'reader-toc-row'
      row.style.setProperty('--depth', String(Math.min(6, node.depth)))
      const title = document.createElement('span')
      title.className = 'reader-toc-title ui-ellipsis'
      title.textContent = node.title
      row.appendChild(title)
      if (node.page !== undefined && this.bookKind === 'pdf') {
        const hint = document.createElement('span')
        hint.className = 'reader-toc-page'
        hint.textContent = t('ui.reader.pageShort', { page: String(node.page) })
        row.appendChild(hint)
      }
      row.addEventListener('click', () => {
        this.goTo(locator, false)
        this.deps.layers.closePopover()
      })
      list.appendChild(row)
    }
  }

  dispose(): void {
    this.disposed = true
    window.removeEventListener('keydown', this.onRegionKey)
    window.removeEventListener('keyup', this.onRegionKey)
    window.removeEventListener('blur', this.onRegionBlur)
    this.root.classList.remove('reader-region-key')
    this.cancelRegion()
    this.pendingRegion = null
    this.deps.layers.closeSelectionBar('reader')
    this.deps.layers.closePopover()
    this.unsubSelection?.()
    this.unsubSelection = null
    this.unsubCiteHover?.()
    this.unsubCiteHover = null
    this.unsubCiteActivate?.()
    this.unsubCiteActivate = null
    this.root.classList.remove('reader-cite-hover')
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
    if (this.bookKind === 'markdown') {
      const ratio = Math.min(1, Math.max(0, ((Math.max(1, page) - 1) + (frac ?? 0)) / pages))
      this.pageEl.textContent = t('ui.reader.mdPct', { pct: String(Math.round(ratio * 100)) })
      return
    }
    if (frac === undefined) {
      this.pageEl.textContent = t(
        this.bookKind === 'epub' ? 'ui.reader.sectionOf' : 'ui.reader.pageOf',
        { page: String(page), pages: String(pages) },
      )
      return
    }
    const pct = Math.round(Math.min(1, Math.max(0, (page - 1 + frac) / pages)) * 100)
    this.pageEl.textContent = t(
      this.bookKind === 'epub' ? 'ui.reader.sectionPct' : 'ui.reader.pagePct',
      { page: String(page), pages: String(pages), pct: String(pct) },
    )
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

  /** 阅读面没有 mark 轴：一个选区只有「摘录／批注」留进书与「复制」带走 */
  private selectionRows(): Row[] {
    return [
      { id: 'reader/excerpt', label: t('ui.reader.excerpt'), icon: 'lucide:quote', group: 'reader' },
      { id: 'reader/annotate', label: t('ui.reader.annotate'), icon: 'lucide:message-square-quote', group: 'reader' },
      { id: 'reader/copy', label: t('ui.reader.copy'), icon: 'lucide:copy', group: 'reader' },
    ]
  }

  /** 选区通知由引擎给：PDF 来自父文档，EPUB 来自 iframe 文档（不冒泡） */
  private onSelectionChange = (): void => {
    if (this.disposed) return
    const hit = this.engine?.selection()
    const rect = hit?.rect
    if (!hit || !rect || (rect.width === 0 && rect.height === 0)) {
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
    this.pendingRegion = null
    this.deps.layers.closeSelectionBar('reader')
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
    if (id === 'reader/annotate') {
      // 快照已在手：先清选区、再落焦点进右槽子块——PDF 选区与右槽编辑器同在父文档，
      // 后清会把刚落进子块的光标一并抹掉（EPUB 在 iframe 里无此问题，也走同一序）。
      this.engine?.clearSelection()
      this.deps.layers.closeSelectionBar('reader')
      if (this.deps.onAnnotate(this.blockId, hit.text, hit.locator)) this.refreshCites()
      return
    }
    if (id !== 'reader/excerpt') return
    if (this.deps.onExcerpt(this.blockId, hit.text, hit.locator)) {
      this.engine?.clearSelection()
      this.deps.layers.closeSelectionBar('reader')
      this.refreshCites()
    }
  }
}
