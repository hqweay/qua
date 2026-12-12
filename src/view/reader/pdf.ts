/**
 * **PDF 适配器**：pdf.js 只做解析与绘制，阅读面由我们自己排。
 *
 * 三个打包事实决定了这里的形状（都在真壳里验过）：
 *   ① worker 用 `?worker&inline`（Vite blob 引导）——`file://` 下 module worker／fetch 都被拦；
 *   ② pdf.js 的 **URL 模式不对自定义协议发 Range**（源码只认 http(s)），所以大书必须用
 *      `PDFDataRangeTransport` 自己喂 range；`requestDataRange(begin,end)` 的 `end` 是排他的，
 *      HTTP Range 要写 `end-1`；
 *   ③ `PDFDocumentProxy` 没有 `destroy()`，释放走 `loadingTask.destroy()`。
 *
 * 页面按**固定渲染尺度 ＋ CSS 缩放**画：字节只解一次，窗口变宽变窄只改 CSS 盒与
 * 文本层的 `--total-scale-factor`，不重渲染 canvas（重渲染会在滚动中途抽走画布）。
 */
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker&inline'
import { singleLineOf } from '../../core/model/runs.ts'
import { isRegionLocator, type CiteLocator, type CiteRect, type CiteSpan } from '../../core/relations/cite.ts'
import type { ReadingProgress } from '../../core/storage/prefs.ts'
import type { CiteHit, ReaderEngine, ReaderEngineOptions, RegionHit, TocNode } from './engine.ts'
import { ProgressReporter } from './progress.ts'
import { regionRectOf } from './region.ts'

interface PageSlot {
  el: HTMLDivElement
  canvas: HTMLCanvasElement
  text: HTMLDivElement
  cite: HTMLDivElement
  /** 原始页面尺寸（PDF 点，scale=1） */
  w: number
  h: number
  rendered: boolean
  rendering: boolean
}

/**
 * PDF 引擎的辅助资源地址（cmaps／standard_fonts／wasm）。
 *
 * `file://`（打包后的桌面版）走 `qua-app://pdfjs/`；dev 与 web 走页面同源的
 * `/pdfjs/`（dev 由 Vite 中间件从 node_modules 读，web 部署时随 dist 一起发布）。
 */
function assetsBase(): string {
  return location.protocol === 'file:' ? 'qua-app://pdfjs/' : new URL('pdfjs/', location.href).toString()
}

/** 目录项只指向一页：用整页矩形当 locator（画高亮时它是整页底色，`goTo` 只看页码） */
function pageLocator(page: number): CiteLocator {
  return { kind: 'pdf', spans: [{ page, rects: [{ x: 0, y: 0, w: 1, h: 1 }] }] }
}

/** 区域裁图的输出倍率上限：2–3x 足够清晰，长边封顶 4096 防止一张图占几十 MB。 */
const REGION_CAPTURE_MAX = 4096

/** 高亮层的矩形身份：创建与回跳闪用同一份字符串，才能只闪这一条 */
function rectKey(r: CiteRect): string {
  return `${r.x.toFixed(6)},${r.y.toFixed(6)},${r.w.toFixed(6)},${r.h.toFixed(6)}`
}

export function createPdfEngine(opts: ReaderEngineOptions): ReaderEngine {
  return new PdfReader(opts)
}

class PdfReader implements ReaderEngine {
  private readonly url: string
  private readonly initial: ReadingProgress | undefined
  private host: HTMLElement | null = null
  private pagesEl: HTMLDivElement | null = null
  private doc: PDFDocumentProxy | null = null
  private task: PDFDocumentLoadingTask | null = null
  private worker: Worker | null = null
  private slots: PageSlot[] = []
  private observer: IntersectionObserver | null = null
  /**
   * 观察列宽：打开/合上右槽、拖槽宽改变的是**中心列宽**，不是窗口尺寸。
   * 只改 CSS 盒与文本层因子（`applyScale`），不重渲染 canvas。
   */
  private resizeObs: ResizeObserver | null = null
  private progressFns = new Set<(p: ReadingProgress) => void>()
  private citeHoverFns = new Set<(blockId: string | null) => void>()
  private citeActivateFns = new Set<(blockId: string) => void>()
  /** 当前悬停命中的摘录（只作指针形信号）；滚动/起拖即清 */
  private citeHoverId: string | null = null
  private citeDown: { x: number; y: number; id: string | null; skip: boolean } | null = null
  private citeMoveRaf = 0
  private citeMoveAt: { x: number; y: number } | null = null
  /** 页号 → 这一页上要画的高亮（摘录）；重画只动这一份 */
  private cites = new Map<number, { blockId: string; rects: readonly CiteRect[]; region: boolean }[]>()
  private destroyed = false
  /** 进度报告器：安静期与 rAF 合并都收在它自己里面 */
  private progress: ProgressReporter | null = null
  private pageCount = 0
  /** 正在进行的区域框选：每页一层拖拽面；resolve 为 null 表示当前没在框 */
  private regionLayers: HTMLDivElement[] = []
  private regionResolve: ((hit: RegionHit | null) => void) | null = null
  private regionToken = 0

  constructor(opts: ReaderEngineOptions) {
    this.url = opts.url
    this.initial = opts.initial
  }

  get pages(): number {
    return this.pageCount
  }

  async mount(host: HTMLElement): Promise<void> {
    this.host = host
    const total = await this.fileSize()
    const params: Record<string, unknown> = {
      cMapUrl: `${assetsBase()}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${assetsBase()}standard_fonts/`,
      wasmUrl: `${assetsBase()}wasm/`,
      isEvalSupported: false,
      enableXfa: false,
    }
    this.worker = new PdfWorker()
    pdfjs.GlobalWorkerOptions.workerPort = this.worker
    if (total > 0) {
      const transport = new pdfjs.PDFDataRangeTransport(total, null)
      transport.requestDataRange = (begin: number, end: number) => {
        // pdf.js 的 `end` 是**排他**的；HTTP Range 是闭区间。
        const last = Math.max(begin, end - 1)
        void fetch(this.url, { headers: { Range: `bytes=${begin}-${last}` } })
          .then(async (r) => {
            if (r.status !== 206 && r.status !== 200) throw new Error(`range status ${r.status}`)
            transport.onDataRange(begin, new Uint8Array(await r.arrayBuffer()))
          })
          .catch(() => transport.onDataRange(begin, null))
      }
      this.task = pdfjs.getDocument({ ...params, range: transport })
    } else {
      this.task = pdfjs.getDocument({ ...params, url: this.url })
    }
    const doc = await this.task.promise
    if (this.destroyed) return
    this.doc = doc
    this.pageCount = doc.numPages

    const pagesEl = document.createElement('div')
    pagesEl.className = 'reader-pages'
    host.appendChild(pagesEl)
    this.pagesEl = pagesEl
    // 高亮命中：高亮层在文字层之下且不接事件，命中只能自算——点在页内归一化坐标里反查矩形
    pagesEl.addEventListener('pointermove', this.onCitePointerMove)
    pagesEl.addEventListener('pointerdown', this.onCitePointerDown)
    pagesEl.addEventListener('pointerup', this.onCitePointerUp)
    pagesEl.addEventListener('pointerleave', this.onCitePointerLeave)
    host.addEventListener('scroll', this.onCiteScroll, { passive: true })

    const sizes: { w: number; h: number }[] = new Array(this.pageCount)
    for (let i = 1; i <= this.pageCount; i += 24) {
      const end = Math.min(this.pageCount, i + 23)
      await Promise.all(
        Array.from({ length: end - i + 1 }, async (_, k) => {
          const n = i + k
          const p = await doc.getPage(n)
          const vp = p.getViewport({ scale: 1 })
          sizes[n - 1] = { w: vp.width, h: vp.height }
        }),
      )
    }
    if (this.destroyed) return

    for (let n = 1; n <= this.pageCount; n++) {
      const size = sizes[n - 1] ?? { w: 612, h: 792 }
      const el = document.createElement('div')
      el.className = 'reader-page'
      el.dataset.page = String(n)
      el.style.aspectRatio = `${size.w} / ${size.h}`
      const canvas = document.createElement('canvas')
      canvas.className = 'reader-page-canvas'
      const text = document.createElement('div')
      text.className = 'textLayer reader-text-layer'
      const cite = document.createElement('div')
      cite.className = 'reader-cite-layer'
      el.append(canvas, cite, text)
      pagesEl.appendChild(el)
      this.slots.push({ el, canvas, text, cite, w: size.w, h: size.h, rendered: false, rendering: false })
    }
    this.applyScale()
    this.resizeObs = new ResizeObserver(() => this.applyScale())
    this.resizeObs.observe(pagesEl)
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const n = Number((e.target as HTMLElement).dataset.page)
          if (!Number.isInteger(n) || n < 1) continue
          if (e.isIntersecting) void this.renderPage(n)
          else this.releasePage(n)
        }
      },
      { root: host, rootMargin: '120% 0%' },
    )
    for (const s of this.slots) this.observer.observe(s.el)
    this.progress = new ProgressReporter({
      host,
      count: () => this.slots.length,
      markAt: (i) => this.slots[i]?.el,
      pages: () => this.pageCount,
      emit: (p) => { for (const fn of this.progressFns) fn(p) },
    })
    window.addEventListener('resize', this.applyScale)
    // 先画首屏；恢复位置/首屏都要有页高，页高的来源是 aspect-ratio（同步可量）
    if (this.initial) this.restore(this.initial)
    else void this.renderPage(1)
  }

  /**
   * 这本书一共多少字节。Range 探针只取 1 字节；拿不到总长就退回 URL 模式整份取
   * （web 的 blob URL 没有 content-range，但仍能整份读）。
   */
  private async fileSize(): Promise<number> {
    try {
      const r = await fetch(this.url, { headers: { Range: 'bytes=0-0' } })
      const cr = r.headers.get('content-range')
      const fromRange = cr ? Number(/\/(\d+)$/.exec(cr)?.[1] ?? '0') : 0
      if (fromRange > 0) return fromRange
      const cl = Number(r.headers.get('content-length') ?? '0')
      return Number.isFinite(cl) && cl > 0 ? cl : 0
    } catch {
      return 0
    }
  }

  restore(progress: ReadingProgress): void {
    this.scrollTo(progress.page, progress.frac, true)
  }

  goTo(locator: CiteLocator, flash = false): void {
    if (locator.kind !== 'pdf') return
    const page = locator.spans[0]?.page
    if (page === undefined) return
    void this.renderPage(page).then(() => {
      if (this.destroyed) return
      const rect = locator.spans[0]?.rects[0]
      // 定位到**那一段**而不是页顶：落点放在视口约 1/3 处，前后文都看得见
      if (rect) this.scrollToRect(page, rect)
      else this.scrollTo(page, 0, true)
      if (flash) this.flash(locator)
    })
  }

  /**
   * 纯读数：locator 落在第几页、页内多深。不滚动，也不碰进度（`goTo` 之后
   * 页码标签要当场对，但那次跳转不该被记成「读到这」）。
   */
  positionOf(locator: CiteLocator): ReadingProgress | null {
    if (locator.kind !== 'pdf') return null
    const span = locator.spans[0]
    if (!span) return null
    return { page: span.page, frac: span.rects[0]?.y ?? 0, pages: this.pageCount }
  }

  /** 一次框选会话的结算口：`pickRegion`（等按下）与 `pickRegionAt`（已按下）共用同一份 */
  private regionPromise(): Promise<RegionHit | null> {
    return new Promise<RegionHit | null>((resolve) => {
      this.regionResolve = resolve
    })
  }

  private regionLayerOn(slot: PageSlot): HTMLDivElement {
    const layer = document.createElement('div')
    layer.className = 'reader-region-layer'
    slot.el.appendChild(layer)
    return layer
  }

  /**
   * 进入一次区域框选：每页盖一层透明拖拽面（在文字层之上），松手就裁图并退出模式。
   * 一次一框——连续框选容易把误拖也变成摘录。
   */
  pickRegion(): Promise<RegionHit | null> {
    if (!this.doc || !this.pagesEl || this.slots.length === 0 || this.regionResolve) {
      return Promise.resolve(null)
    }
    window.getSelection()?.removeAllRanges()
    this.pagesEl.classList.add('reader-region-mode')
    const token = ++this.regionToken
    const layers: HTMLDivElement[] = []
    this.slots.forEach((slot, index) => {
      const layer = this.regionLayerOn(slot)
      layer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return
        e.preventDefault()
        this.startRegionDrag(e.clientX, e.clientY, e.pointerId, layer, index + 1, token)
      })
      layers.push(layer)
    })
    this.regionLayers = layers
    return this.regionPromise()
  }

  /**
   * 修饰键拖动的起点版：按下已经发生在某一页上，拖拽面只盖那一页、直接起拖，
   * 不必先武装一个「等下一次按下」的模式再拖。指针捕获到这一页的拖拽面上，
   * 后续移动/抬起都归它（与等按下版同一条结算路）。
   */
  pickRegionAt(x: number, y: number, pointerId: number): Promise<RegionHit | null> | null {
    if (!this.doc || !this.pagesEl || this.slots.length === 0 || this.regionResolve || this.destroyed) {
      return null
    }
    const index = this.slots.findIndex((s) => {
      const r = s.el.getBoundingClientRect()
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    })
    if (index < 0) return null
    window.getSelection()?.removeAllRanges()
    this.pagesEl.classList.add('reader-region-mode')
    const token = ++this.regionToken
    const layer = this.regionLayerOn(this.slots[index])
    this.regionLayers = [layer]
    const promise = this.regionPromise()
    this.startRegionDrag(x, y, pointerId, layer, index + 1, token)
    return promise
  }

  cancelRegionPick(): void {
    if (!this.regionResolve) return
    this.regionToken += 1
    this.clearRegionMode()
    const resolve = this.regionResolve
    this.regionResolve = null
    resolve(null)
  }

  private startRegionDrag(
    startX: number,
    startY: number,
    pointerId: number,
    layer: HTMLDivElement,
    page: number,
    token: number,
  ): void {
    if (token !== this.regionToken) return
    const box = layer.getBoundingClientRect()
    const marquee = document.createElement('div')
    marquee.className = 'reader-region-marquee'
    layer.appendChild(marquee)
    layer.setPointerCapture(pointerId)

    const draw = (atX: number, atY: number): void => {
      const x = Math.max(box.left, Math.min(box.left + box.width, atX))
      const y = Math.max(box.top, Math.min(box.top + box.height, atY))
      const left = Math.min(startX, x) - box.left
      const top = Math.min(startY, y) - box.top
      // 百分比不用 px：探针/落位本来就在页内归一化，也避开组件里的长度字面量
      marquee.style.left = `${(left / box.width) * 100}%`
      marquee.style.top = `${(top / box.height) * 100}%`
      marquee.style.width = `${(Math.abs(x - startX) / box.width) * 100}%`
      marquee.style.height = `${(Math.abs(y - startY) / box.height) * 100}%`
    }

    const onMove = (ev: PointerEvent): void => draw(ev.clientX, ev.clientY)

    const stop = (ev: PointerEvent): void => {
      layer.removeEventListener('pointermove', onMove)
      layer.removeEventListener('pointerup', stop)
      layer.removeEventListener('pointercancel', abort)
      const x = Math.max(box.left, Math.min(box.left + box.width, ev.clientX))
      const y = Math.max(box.top, Math.min(box.top + box.height, ev.clientY))
      this.finishRegionDrag(startX, startY, x, y, box, page, token)
    }

    const abort = (): void => {
      layer.removeEventListener('pointermove', onMove)
      layer.removeEventListener('pointerup', stop)
      layer.removeEventListener('pointercancel', abort)
      this.cancelRegionPick()
    }

    draw(startX, startY)
    layer.addEventListener('pointermove', onMove)
    layer.addEventListener('pointerup', stop)
    layer.addEventListener('pointercancel', abort)
  }

  private finishRegionDrag(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    box: DOMRect,
    page: number,
    token: number,
  ): void {
    const rect = regionRectOf(startX, startY, endX, endY, box)
    this.clearRegionMode()
    if (token !== this.regionToken || this.destroyed || !rect) {
      this.settleRegion(null)
      return
    }
    const locator: CiteLocator = { kind: 'pdf', spans: [{ page, rects: [rect] }], source: 'region' }
    // 浮条锚在拖出来的那一块上：父窗坐标，与文本选区的 rect 同一种
    const hitRect = new DOMRect(
      box.left + rect.x * box.width,
      box.top + rect.y * box.height,
      rect.w * box.width,
      rect.h * box.height,
    )
    void this.captureRegion(page, rect).then((blob) => {
      if (token !== this.regionToken || this.destroyed) {
        this.settleRegion(null)
        return
      }
      this.settleRegion(blob ? { locator, blob, rect: hitRect } : null)
    })
  }

  private settleRegion(hit: RegionHit | null): void {
    this.clearRegionMode()
    const resolve = this.regionResolve
    this.regionResolve = null
    resolve?.(hit)
  }

  private clearRegionMode(): void {
    for (const layer of this.regionLayers) layer.remove()
    this.regionLayers = []
    this.pagesEl?.classList.remove('reader-region-mode')
  }

  /**
   * 离屏重渲染再裁：区域图要能离开阅读面显示，所以裁成字节入库，不能实时引用页区域。
   * 倍率固定（不跟当前窗口缩放），同一区域在不同窗口宽度下摘出的图同清晰度。
   */
  private async captureRegion(page: number, rect: CiteRect): Promise<Blob | null> {
    const doc = this.doc
    if (!doc || this.destroyed) return null
    try {
      const p = await doc.getPage(page)
      const base = p.getViewport({ scale: 1 })
      const long = Math.max(base.width, base.height)
      if (!(long > 0)) return null
      const scale = Math.min(3, REGION_CAPTURE_MAX / long)
      const vp = p.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(vp.width))
      canvas.height = Math.max(1, Math.floor(vp.height))
      await p.render({ canvas, viewport: vp }).promise
      if (this.destroyed) return null
      const sx = Math.max(0, Math.min(canvas.width - 1, Math.round(rect.x * canvas.width)))
      const sy = Math.max(0, Math.min(canvas.height - 1, Math.round(rect.y * canvas.height)))
      const sw = Math.max(1, Math.min(canvas.width - sx, Math.round(rect.w * canvas.width)))
      const sh = Math.max(1, Math.min(canvas.height - sy, Math.round(rect.h * canvas.height)))
      const out = document.createElement('canvas')
      out.width = sw
      out.height = sh
      const ctx = out.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
      return await new Promise<Blob | null>((resolve) => out.toBlob((b) => resolve(b), 'image/png'))
    } catch (e) {
      if (!this.destroyed) console.warn('[reader] region capture failed:', e)
      return null
    }
  }

  selection(): { locator: CiteLocator; text: string; rect: DOMRect } | null {
    const host = this.host
    if (!host) return null
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!host.contains(range.commonAncestorContainer)) return null
    const text = singleLineOf(range.toString())
    if (text === '') return null
    const byPage = new Map<number, CiteRect[]>()
    for (const r of range.getClientRects()) {
      if (r.width <= 0 || r.height <= 0) continue
      const idx = this.slots.findIndex((s) => {
        const pr = s.el.getBoundingClientRect()
        return r.top >= pr.top - 2 && r.bottom <= pr.bottom + 2
      })
      if (idx < 0) continue
      const pr = this.slots[idx].el.getBoundingClientRect()
      if (pr.width <= 0 || pr.height <= 0) continue
      const x = Math.max(0, Math.min(1, (r.left - pr.left) / pr.width))
      const y = Math.max(0, Math.min(1, (r.top - pr.top) / pr.height))
      const w = Math.min(1 - x, r.width / pr.width)
      const h = Math.min(1 - y, r.height / pr.height)
      if (w <= 0 || h <= 0) continue
      const page = idx + 1
      const list = byPage.get(page) ?? []
      list.push({ x, y, w, h })
      byPage.set(page, list)
    }
    if (byPage.size === 0) return null
    const spans: CiteSpan[] = [...byPage.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([page, rects]) => ({ page, rects }))
    return { locator: { kind: 'pdf', spans }, text, rect: range.getBoundingClientRect() }
  }

  onSelection(fn: () => void): () => void {
    document.addEventListener('selectionchange', fn)
    return () => document.removeEventListener('selectionchange', fn)
  }

  onCiteHover(fn: (blockId: string | null) => void): () => void {
    this.citeHoverFns.add(fn)
    return () => this.citeHoverFns.delete(fn)
  }

  onCiteActivate(fn: (blockId: string) => void): () => void {
    this.citeActivateFns.add(fn)
    return () => this.citeActivateFns.delete(fn)
  }

  private setCiteHover(id: string | null): void {
    if (this.citeHoverId === id) return
    this.citeHoverId = id
    for (const fn of [...this.citeHoverFns]) fn(id)
  }

  /**
   * 指针点命中的摘录：页内归一化后逐矩形包含判定；重叠（文字摘录叠在区域框里）
   * 取面积最小者——最内层胜出，与嵌套标注的直觉一致。无命中 ⇒ `null`。
   */
  private citeAt(clientX: number, clientY: number): string | null {
    if (this.destroyed) return null
    for (let i = 0; i < this.slots.length; i++) {
      const r = this.slots[i].el.getBoundingClientRect()
      if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) continue
      if (r.width <= 0 || r.height <= 0) return null
      const x = (clientX - r.left) / r.width
      const y = (clientY - r.top) / r.height
      let best: string | null = null
      let bestArea = Infinity
      for (const hit of this.cites.get(i + 1) ?? []) {
        for (const rect of hit.rects) {
          if (x < rect.x || x > rect.x + rect.w || y < rect.y || y > rect.y + rect.h) continue
          const area = rect.w * rect.h
          if (area < bestArea) {
            bestArea = area
            best = hit.blockId
          }
        }
      }
      return best
    }
    return null
  }

  private onCitePointerMove = (e: PointerEvent): void => {
    if (e.buttons !== 0) {
      this.setCiteHover(null)
      return
    }
    this.citeMoveAt = { x: e.clientX, y: e.clientY }
    if (this.citeMoveRaf !== 0) return
    this.citeMoveRaf = requestAnimationFrame(() => {
      this.citeMoveRaf = 0
      const at = this.citeMoveAt
      this.citeMoveAt = null
      if (at && !this.destroyed) this.setCiteHover(this.citeAt(at.x, at.y))
    })
  }

  private onCitePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return
    this.citeDown = { x: e.clientX, y: e.clientY, id: this.citeAt(e.clientX, e.clientY), skip: this.regionResolve !== null }
  }

  private onCitePointerUp = (e: PointerEvent): void => {
    const down = this.citeDown
    this.citeDown = null
    if (!down || down.skip || !down.id || e.button !== 0 || this.destroyed) return
    // 修饰键点击各有归属（⌥ 起框选／⇧ 扩展选区），不偷
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    // 位移成了拖动（多半在选字）⇒ 让路；选区已成形同样不触发
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    if (this.citeAt(e.clientX, e.clientY) !== down.id) return
    for (const fn of [...this.citeActivateFns]) fn(down.id)
  }

  private onCitePointerLeave = (): void => {
    this.setCiteHover(null)
  }

  /** 滚动即失效：内容在指针下移位，旧命中已不指它下面那条 */
  private onCiteScroll = (): void => {
    this.setCiteHover(null)
  }

  clearSelection(): void {
    window.getSelection()?.removeAllRanges()
  }

  paint(cites: readonly CiteHit[]): void {
    this.setCiteHover(null)
    this.cites.clear()
    for (const hit of cites) {
      if (hit.locator.kind !== 'pdf') continue
      // 区域框选只描边：矩形通常很大，填底会盖住整段正文。判据住在出处里
      const region = isRegionLocator(hit.locator)
      for (const span of hit.locator.spans) {
        const list = this.cites.get(span.page) ?? []
        list.push({ blockId: hit.blockId, rects: span.rects, region })
        this.cites.set(span.page, list)
      }
    }
    for (let n = 1; n <= this.slots.length; n++) this.applyCites(n)
  }

  /** 某一页上的高亮层：拿掉旧的、按 `cites` 重画（画在 canvas 之上、文字层之下） */
  private applyCites(n: number): void {
    const slot = this.slots[n - 1]
    if (!slot || !slot.rendered) return
    slot.cite.replaceChildren()
    for (const hit of this.cites.get(n) ?? []) {
      for (const r of hit.rects) {
        const box = document.createElement('span')
        box.className = 'reader-cite'
        box.classList.toggle('reader-cite-region', hit.region === true)
        box.dataset.citeBlock = hit.blockId
        box.dataset.citeRect = rectKey(r)
        box.style.left = `${r.x * 100}%`
        box.style.top = `${r.y * 100}%`
        box.style.width = `${r.w * 100}%`
        box.style.height = `${r.h * 100}%`
        slot.cite.appendChild(box)
      }
    }
  }

  /**
   * 程序化跳转后闪一次高亮：让「回到原文」的落点自己说得出来。
   *
   * 页刚挂上来时 canvas／文本层／高亮层还在异步渲染（IntersectionObserver 先开了一笔），
   * `goTo` 的 `renderPage` 可能立刻返回 ⇒ 这一刻一个 `.reader-cite` 都还没有。
   * 所以这里按帧等它长出来（上限约 3s），而不是「没找到就什么都不发生」。
   */
  private flash(locator: CiteLocator, tries = 0): void {
    if (locator.kind !== 'pdf' || this.destroyed) return
    // 只闪这一条 locator 的矩形：同页还有别的摘录时，整页一起闪读不出「回到哪」
    const wanted = new Set<string>()
    for (const span of locator.spans) for (const r of span.rects) wanted.add(rectKey(r))
    const boxes: HTMLElement[] = []
    for (const span of locator.spans) {
      const slot = this.slots[span.page - 1]
      if (!slot) continue
      for (const box of slot.cite.querySelectorAll<HTMLElement>('.reader-cite')) {
        if (box.dataset.citeRect && wanted.has(box.dataset.citeRect)) boxes.push(box)
      }
    }
    if (boxes.length === 0 && tries < 180) {
      requestAnimationFrame(() => this.flash(locator, tries + 1))
      return
    }
    for (const box of boxes) box.classList.add('reader-cite-flash')
    window.setTimeout(() => {
      for (const box of boxes) box.classList.remove('reader-cite-flash')
    }, 1400)
  }

  /** 跳到某页上的一个归一化矩形（高亮的落点），并进入程序化安静期 */
  private scrollToRect(page: number, rect: { y: number; h: number }): void {
    const host = this.host
    const slot = this.slots[page - 1]
    if (!host || !slot) return
    this.progress?.suspend()
    const hr = host.getBoundingClientRect()
    const pr = slot.el.getBoundingClientRect()
    const y = pr.top - hr.top + rect.y * pr.height
    host.scrollTop += y - host.clientHeight * 0.3
  }

  private scrollTo(page: number, frac: number, programmatic: boolean): void {
    const host = this.host
    const slot = this.slots[Math.max(0, Math.min(this.slots.length - 1, page - 1))]
    if (!host || !slot) return
    if (programmatic) this.progress?.suspend()
    const hr = host.getBoundingClientRect()
    const pr = slot.el.getBoundingClientRect()
    host.scrollTop += pr.top - hr.top + Math.min(1, Math.max(0, frac)) * pr.height
  }

  async outline(): Promise<TocNode[]> {
    const doc = this.doc
    if (!doc) return []
    let raw: unknown
    try {
      raw = await doc.getOutline()
    } catch {
      return []
    }
    if (!Array.isArray(raw)) return []
    const out: TocNode[] = []
    const walk = async (items: unknown[], depth: number): Promise<void> => {
      for (const item of items) {
        if (typeof item !== 'object' || item === null) continue
        const title = 'title' in item && typeof item.title === 'string' ? item.title : ''
        const dest = 'dest' in item ? item.dest : undefined
        const page = await this.destPage(dest)
        if (title !== '') {
          out.push({ title, depth, ...(page > 0 ? { locator: pageLocator(page), page } : {}) })
        }
        if ('items' in item && Array.isArray(item.items)) await walk(item.items, depth + 1)
      }
    }
    await walk(raw, 0)
    return out
  }

  private async destPage(dest: unknown): Promise<number> {
    const doc = this.doc
    if (!doc || dest === undefined || dest === null) return 0
    try {
      const resolved: unknown = typeof dest === 'string' ? await doc.getDestination(dest) : dest
      if (!Array.isArray(resolved) || resolved.length === 0) return 0
      const ref = resolved[0]
      if (typeof ref !== 'object' || ref === null) return 0
      // pdf.js 的类型是 RefProxy；能走到这里说明目标数组第一项就是它（同一份文档里没有别的对象形状）
      const idx: number = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0])
      return idx + 1
    } catch {
      return 0
    }
  }

  onProgress(fn: (p: ReadingProgress) => void): () => void {
    this.progressFns.add(fn)
    return () => this.progressFns.delete(fn)
  }

  /**
   * 窗口/面板宽变 ⇒ 只改 CSS 盒与文本层的缩放因子，**不重渲染 canvas**
   * （重渲染会在滚动中途抽走画布，表现为闪一下）。
   */
  private applyScale = (): void => {
    const width = this.pagesEl?.clientWidth ?? 0
    for (const s of this.slots) {
      const scale = (width > 0 ? width : s.w) / s.w
      s.el.style.setProperty('--total-scale-factor', String(scale))
      s.el.style.setProperty('--scale-factor', String(scale))
    }
  }

  /** 画一页（画布按 dpr 出像素、CSS 缩放到列宽；文本层按百分比定位，缩放只改字号） */
  private async renderPage(n: number): Promise<void> {
    const slot = this.slots[n - 1]
    const doc = this.doc
    if (!slot || !doc || slot.rendered || slot.rendering || this.destroyed) return
    slot.rendering = true
    try {
      const page = await doc.getPage(n)
      const width = this.pagesEl?.clientWidth ?? 0
      const scale = Math.min(3, Math.max(0.5, (width > 0 ? width : slot.w) / slot.w))
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const vp = page.getViewport({ scale: scale * dpr })
      slot.canvas.width = Math.max(1, Math.floor(vp.width))
      slot.canvas.height = Math.max(1, Math.floor(vp.height))
      await page.render({ canvas: slot.canvas, viewport: vp }).promise
      if (this.destroyed) return
      const content = await page.getTextContent()
      const layer = new pdfjs.TextLayer({
        textContentSource: content,
        container: slot.text,
        viewport: page.getViewport({ scale: 1 }),
      })
      await layer.render()
      slot.rendered = true
      this.applyScale()
      this.applyCites(n)
    } catch (e) {
      if (!this.destroyed) console.warn('[reader] page render failed:', n, e)
    } finally {
      slot.rendering = false
    }
  }

  /** 离屏页释放位图（滚动回来再画）：200 MB 的书不能把所有页都留在内存里 */
  private releasePage(n: number): void {
    const slot = this.slots[n - 1]
    if (!slot || !slot.rendered || slot.rendering) return
    slot.rendered = false
    slot.canvas.width = 1
    slot.canvas.height = 1
    slot.text.replaceChildren()
    slot.cite.replaceChildren()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.cancelRegionPick()
    this.observer?.disconnect()
    this.observer = null
    this.resizeObs?.disconnect()
    this.resizeObs = null
    this.progress?.destroy()
    this.progress = null
    this.progressFns.clear()
    this.citeHoverFns.clear()
    this.citeActivateFns.clear()
    this.citeHoverId = null
    this.citeDown = null
    this.citeMoveAt = null
    if (this.citeMoveRaf !== 0) cancelAnimationFrame(this.citeMoveRaf)
    this.citeMoveRaf = 0
    if (this.pagesEl) {
      this.pagesEl.removeEventListener('pointermove', this.onCitePointerMove)
      this.pagesEl.removeEventListener('pointerdown', this.onCitePointerDown)
      this.pagesEl.removeEventListener('pointerup', this.onCitePointerUp)
      this.pagesEl.removeEventListener('pointerleave', this.onCitePointerLeave)
    }
    this.host?.removeEventListener('scroll', this.onCiteScroll)
    this.cites.clear()
    const host = this.host
    if (host) {
      // `applyScale` 是 resize 监听；同一份引用才摘得掉
      window.removeEventListener('resize', this.applyScale)
    }
    for (const s of this.slots) {
      s.canvas.width = 1
      s.canvas.height = 1
      s.el.remove()
    }
    this.slots = []
    this.pagesEl?.remove()
    this.pagesEl = null
    this.host = null
    const task = this.task
    const worker = this.worker
    this.task = null
    this.worker = null
    this.doc = null
    // 先让 pdf.js 收文档，再收 worker（顺序反了会报「worker was destroyed」）
    void task
      ?.destroy()
      .catch(() => {})
      .finally(() => worker?.terminate())
  }
}
