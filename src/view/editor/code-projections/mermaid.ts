/**
 * 图表身体的**读态投影**：`_lang='mermaid'` 的源 → 渲染器吐出的 SVG。
 *
 * 源是事实、SVG 是投影：按需渲染、可丢弃、不落库；换渲染器只换这一个模块。
 * 错误时**源码仍在**（渲染失败不清空 `_code`），错误块可点进写态继续改。
 * 渲染器自己的错误文案是英文，一律映射成界面语言；原始 message 只进控制台。
 */
import { PeleError, renderAsync } from 'pele/lazy'
import { t } from '../../../core/infra/msg.ts'
import { codeTextOf, type Block } from '../../../core/index.ts'
import { paintEmptyBody, type CodeProjection } from './code-text.ts'

/** 渲染器的错误种类 → 界面文案；行列号来自解析器（缺省给 0，界面自己取舍显不显） */
function errorText(e: unknown): string {
  if (e instanceof PeleError) {
    switch (e.code) {
      case 'unsupported-diagram':
        return t('ui.code.diagram.errUnsupported')
      case 'syntax':
        return t('ui.code.diagram.errSyntax', { line: e.line, column: e.column })
      case 'semantic':
        return t('ui.code.diagram.errSemantic', { line: e.line, column: e.column })
      case 'limit':
        return t('ui.code.diagram.errLimit')
    }
  }
  return t('ui.code.diagram.errGeneric')
}

export interface MermaidProjectionOptions {
  /** 图里的内部链接（`a[data-href]`，值是**名字**不是地址）：打开目标由装配层接 */
  onInternalLink?: (name: string) => void
  /** 外部链接交给系统浏览器：与正文外链同一扇门 */
  onExternalLink?: (url: string) => void
}

/** SVG 里允许交给系统的地址协议；渲染器已过滤一遍，这里只是第二道闸 */
const EXTERNAL_HREF = /^(https?:|mailto:|tel:)/i

/**
 * 渲染计数器：id 前缀的唯一来源。SVG 内部的 marker/clipPath 按 id 互引，
 * 同一块可能同时在两个表面（正文＋镜像）里各有一份投影——按块 id 做前缀仍会撞，
 * 每次渲染取全局下一个值才真的唯一（id 不需要跨渲染稳定，一次渲染整棵替换）。
 */
let renderCounter = 0

export function mountMermaidProjection(
  block: Block,
  opts: MermaidProjectionOptions = {},
): CodeProjection {
  const el = document.createElement('div')
  el.className = 'blk-diagram-read'
  el.tabIndex = 0
  el.dataset.ph = t('ui.code.clickToEdit')

  let disposed = false
  /** 渲染序号：并发返回按序号丢弃（改源后的旧结果不落 DOM） */
  let seq = 0
  let lastSource: string | null = null
  let resizeObserver: ResizeObserver | null = null

  const paintEmpty = () => {
    paintEmptyBody(el, true)
    el.textContent = ''
  }

  const paintError = (message: string) => {
    paintEmptyBody(el, false)
    el.textContent = ''
    const box = document.createElement('div')
    box.className = 'blk-diagram-error'
    box.textContent = message
    el.appendChild(box)
  }

  const paintSvg = (svg: string) => {
    paintEmptyBody(el, false)
    el.textContent = ''
    const holder = document.createElement('div')
    holder.className = 'blk-diagram-svg'
    holder.innerHTML = svg
    el.appendChild(holder)
  }

  const render = (source: string) => {
    const at = ++seq
    // 记下「正在渲的源」：同源不重渲；失败也记——重试由源变化驱动，不由订阅抖动驱动
    lastSource = source
    const width = el.isConnected && el.clientWidth > 0 ? el.clientWidth : undefined
    const font = el.isConnected ? getComputedStyle(el).fontFamily : undefined
    renderAsync(source, {
      // 前缀必须每次渲染唯一：SVG 内部的 marker/clipPath 按 id 互引，同页撞 id 会画错线
      idPrefix: `qd-${++renderCounter}`,
      images: false,
      ...(width !== undefined ? { maxWidth: width } : {}),
      ...(font !== undefined && font !== '' ? { fontFamily: font } : {}),
    })
      .then((result) => {
        if (disposed || at !== seq) return
        paintSvg(result.svg)
      })
      .catch((e: unknown) => {
        if (disposed || at !== seq) return
        if (!(e instanceof PeleError)) console.error('[mermaid] render failed:', e)
        paintError(errorText(e))
      })
  }

  const paint = (b: Block) => {
    if (disposed) return
    const source = codeTextOf(b)
    if (source === '') {
      lastSource = null
      paintEmpty()
      return
    }
    if (source === lastSource) return
    render(source)
  }

  /** 链接优先于编辑：点在 `<a>` 上，点击归链接，且绝不把窗口导航走 */
  const onClick = (e: MouseEvent) => {
    const a = (e.target as Element | null)?.closest('a')
    if (!a) return
    e.preventDefault()
    e.stopPropagation()
    const internal = a.getAttribute('data-href')
    if (internal) {
      opts.onInternalLink?.(internal)
      return
    }
    const href = a.getAttribute('href') ?? ''
    if (EXTERNAL_HREF.test(href)) opts.onExternalLink?.(href)
  }
  el.addEventListener('click', onClick)

  paint(block)

  // 宽度变了只重排：渲染本身毫秒级，不值得为省一次解析引入缓存态
  if (typeof ResizeObserver !== 'undefined') {
    let raf = 0
    let lastWidth = 0
    resizeObserver = new ResizeObserver(() => {
      if (disposed || !el.isConnected || lastSource === null) return
      if (el.clientWidth === lastWidth) return
      lastWidth = el.clientWidth
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (!disposed && lastSource !== null) render(lastSource)
      })
    })
    resizeObserver.observe(el)
  }

  return {
    el,
    update: paint,
    dispose() {
      disposed = true
      seq++
      resizeObserver?.disconnect()
      el.removeEventListener('click', onClick)
      el.remove()
    },
  }
}
