/**
 * **把导出面栅格化成 PNG**（唯一的栅格化点）。
 *
 * 为什么是 SVG `foreignObject`：布局与绘制仍由同一个 Blink 完成 —— 不另写一份「画块」
 * 的代码。两条实测约束决定了细节：
 *   · **SVG 图必须用 `data:` 地址**：`blob:` 在 `file://` 页面里是另一个源，
 *     drawImage 之后 canvas 被污染（`toBlob` 抛 SecurityError）。桌面版正是 `file://`。
 *   · **图片必须先内联成 data:**：SVG-as-image 不加载外部子资源（自定义协议也不会被取），
 *     一张 http 图留在里面就是一块空白且不报错 —— 内联失败要**画出来**，不静默吞。
 *
 * CSS 从当前文档的 CSSOM 收集（Electron `file://` 下也可读，含 `@import` 子表），
 * 只改一处：`:root` → 导出根 —— 否则 token 变量没有宿主，整张图会退回无色。
 *
 * 这里只有「测量 + 序列化 + raster」；画什么在 `surface.ts`，入口在装配层。
 */

import { t } from '../../core/infra/msg.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'
/** Chromium 单边画布上限（超过就拒绝，不悄悄裁掉下半张） */
const MAX_CANVAS_SIDE = 32767
/** 等图解码的上限：到点就按「这一张没赶上」画，不赌一张慢图拖住整次导出 */
const IMAGE_WAIT_MS = 3000

export class ExportImageTooLarge extends Error {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    super(`export image too large: ${width}x${height}`)
    this.name = 'ExportImageTooLarge'
  }
}

export interface ExportRasterResult {
  blob: Blob
  width: number
  height: number
  /** 没能内联的图片数（远程 / 取字节失败）：调用方必须说出来 */
  missing: number
}

export interface ExportRasterOptions {
  /** 输出倍率（图片按成品像素出图，不跟设备 DPR 走） */
  scale?: number
}

export async function rasterizeExportSurface(
  el: HTMLElement,
  opts: ExportRasterOptions = {},
): Promise<ExportRasterResult> {
  const scale = opts.scale ?? 2
  const stage = document.createElement('div')
  stage.className = 'qua-export-stage'
  stage.style.position = 'fixed'
  stage.style.left = '0'
  stage.style.top = '0'
  /**
   * `visibility:hidden` 只能阻止**绘制**，布局与图片加载照常发生 —— 测量需要后者，
   * 用户不该看见台面。导出根自己的 computed `visibility` 不会被序列化进图里。
   */
  stage.style.visibility = 'hidden'
  stage.style.pointerEvents = 'none'
  stage.style.zIndex = '-1'
  stage.appendChild(el)
  document.body.appendChild(stage)

  try {
    await document.fonts?.ready
    await waitImages(el)

    /**
     * **宽内容不裁**：平表/卡片列在容器里横向滚，图里没有滚动入口。
     * 纸面按内容加宽一次（只加宽，不换行），再按新宽度量高。
     */
    const overflow = el.scrollWidth - el.clientWidth
    if (overflow > 0) {
      const width = Math.ceil(el.getBoundingClientRect().width + overflow)
      el.style.width = `${width}px`
      await nextFrame()
    }

    const rect = el.getBoundingClientRect()
    const cssWidth = Math.max(1, Math.ceil(rect.width))
    const cssHeight = Math.max(1, Math.ceil(rect.height))
    const pxWidth = Math.round(cssWidth * scale)
    const pxHeight = Math.round(cssHeight * scale)
    if (pxWidth > MAX_CANVAS_SIDE || pxHeight > MAX_CANVAS_SIDE) {
      throw new ExportImageTooLarge(pxWidth, pxHeight)
    }

    const clone = el.cloneNode(true) as HTMLElement
    // 别名头的两颗按钮是编辑器件（配置/属性），不是内容：图里不画。
    clone.querySelectorAll('.blk-alias-btn').forEach((node) => node.remove())
    const missing = await inlineImages(clone)

    const style = document.createElement('style')
    style.textContent = exportCss('.qua-export')
    clone.prepend(style)

    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('xmlns', SVG_NS)
    svg.setAttribute('width', String(pxWidth))
    svg.setAttribute('height', String(pxHeight))
    svg.setAttribute('viewBox', `0 0 ${cssWidth} ${cssHeight}`)
    const foreign = document.createElementNS(SVG_NS, 'foreignObject')
    foreign.setAttribute('x', '0')
    foreign.setAttribute('y', '0')
    foreign.setAttribute('width', String(cssWidth))
    foreign.setAttribute('height', String(cssHeight))
    foreign.appendChild(clone)
    svg.appendChild(foreign)
    const svgText = new XMLSerializer().serializeToString(svg)

    const image = new Image()
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`
    await image.decode()

    const canvas = document.createElement('canvas')
    canvas.width = pxWidth
    canvas.height = pxHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d context unavailable')
    ctx.drawImage(image, 0, 0)
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas.toBlob returned null'))), 'image/png')
    })
    return { blob, width: pxWidth, height: pxHeight, missing }
  } finally {
    stage.remove()
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

async function waitImages(root: HTMLElement): Promise<void> {
  const images = [...root.querySelectorAll('img')]
  await Promise.all(
    images.map(async (img) => {
      try {
        await Promise.race([img.decode(), new Promise((resolve) => setTimeout(resolve, IMAGE_WAIT_MS))])
      } catch {
        // 坏图/还没就绪：由内联那一步决定画成什么，这里不拦进度
      }
    }),
  )
}

/**
 * 把 `<img>` 的地址换成 data:。**失败替换成一句看得见的话**，不留下一个空白框：
 * 远程图不在 CSP `connect-src` 里（拿不到字节），自定义协议要经同一条 fetch 路。
 */
async function inlineImages(root: HTMLElement): Promise<number> {
  const images = [...root.querySelectorAll('img')]
  let missing = 0
  await Promise.all(
    images.map(async (img) => {
      const src = img.getAttribute('src') ?? ''
      if (src.startsWith('data:')) return
      try {
        if (src === '') throw new Error('empty src')
        const res = await fetch(src)
        if (!res.ok) throw new Error(`fetch ${res.status}`)
        img.src = await blobToDataUrl(await res.blob())
      } catch {
        missing++
        const note = document.createElement('span')
        note.className = 'qua-export-missing'
        note.textContent = t('ui.export.imageMissing')
        img.replaceWith(note)
      }
    }),
  )
  return missing
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read blob failed'))
    reader.readAsDataURL(blob)
  })
}

/**
 * 当前文档的 CSS 原文，`<scope>` 替换 `:root`。
 *
 * 为什么走 CSSOM 而不是 `<link>` 的文本：生产包是外链样式表（`file://` 下 fetch 不可用），
 * CSSOM 是唯一能拿到「此刻真的生效的那份」的入口；`@import` 子表经 `styleSheet` 递归。
 */
function exportCss(scope: string): string {
  const chunks: string[] = []
  const seen = new Set<CSSStyleSheet>()
  const ruleText = (rule: CSSRule): string => {
    switch (rule.type) {
      case CSSRule.IMPORT_RULE: {
        const imp = rule as CSSImportRule
        if (imp.styleSheet) walkSheet(imp.styleSheet, imp.media.mediaText)
        return ''
      }
      case CSSRule.STYLE_RULE: {
        const styleRule = rule as CSSStyleRule
        return `${rewriteRoot(styleRule.selectorText, scope)}{${styleRule.style.cssText}}`
      }
      case CSSRule.MEDIA_RULE: {
        const media = rule as CSSMediaRule
        return `@media ${media.conditionText}{${[...media.cssRules].map(ruleText).join('\n')}}`
      }
      case CSSRule.SUPPORTS_RULE: {
        const supports = rule as CSSSupportsRule
        return `@supports ${supports.conditionText}{${[...supports.cssRules].map(ruleText).join('\n')}}`
      }
      default:
        return rule.cssText
    }
  }
  const walkSheet = (sheet: CSSStyleSheet, media = ''): void => {
    if (seen.has(sheet)) return
    seen.add(sheet)
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      // 跨源样式表（本应用没有，主题注入可能有）：拿不到就不假装拿到了
      return
    }
    const body = [...rules].map(ruleText).join('\n')
    const active = media.trim()
    chunks.push(active !== '' && active !== 'all' ? `@media ${active}{${body}}` : body)
  }
  for (const sheet of document.styleSheets) walkSheet(sheet)
  return chunks.join('\n')
}

function rewriteRoot(selector: string, scope: string): string {
  return selector.replace(/:root\b/g, scope)
}
