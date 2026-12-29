/**
 * HTML 块的读态投影：iframe 承载文档（不再是 webview）。
 *
 * 来源是代码时，宿主把代码包成带设计 token 与 `window.qua` 的页面经自定义协议给 iframe；
 * 文件来源由主进程映射目录根；网址直接交给 iframe。首次运行前显式告知能力并记本机信任
 * （键＝块＋来源目标；代码改动不重复问，换目标要重问）。
 */
import type { AskModel, WriteControl, WriteRequest, WriterAccess } from '../../../core/ai/code-writer.ts'
import { isSelfOnlyChange, type ChangeScope } from '../../../core/model/change-scope.ts'
import { codeTextOf, type Block } from '../../../core/index.ts'
import { t } from '../../../core/infra/msg.ts'
import { parseHttpUrl } from '../../../core/infra/url.ts'
import type { PanelTheme } from '../../../core/plugin/panel.ts'
import {
  clampWidgetHeight,
  htmlHeightAfterDrag,
  htmlHeightAfterKey,
  htmlHeightOf,
  htmlSourceOf,
  htmlTrustKey,
  parseWidgetMessage,
  WIDGET_CHANNEL,
  WIDGET_MAX_H,
  WIDGET_MIN_H,
  widgetHeight,
  type HtmlSource,
  type HtmlSourceState,
  type WidgetMethod,
} from '../../../core/widget/widget.ts'
import { createIcon } from '../../icons.ts'
import { createAskRow, type AskOutcome } from './ask-row.ts'
import type { CodeProjection } from './code-text.ts'
import { widgetDraftPreview } from './widget-preview.ts'

export type WidgetPage =
  | { type: 'url'; url: string }
  | { type: 'html'; html: string }

export interface WidgetPort {
  theme(): PanelTheme
  onTheme(listener: () => void): () => void
  onChange(listener: (change: ChangeScope) => void): () => void
  /** 把代码包成一页（有桌面桥则落成稳定地址，否则 srcdoc） */
  pageCode(blockId: string, code: string): Promise<WidgetPage | null>
  /** 把本地 HTML 文件映射成地址（相对资源以文件所在目录为根） */
  pageFile(blockId: string, path: string): Promise<WidgetPage | { error: string }>
  /** 选一个本地 HTML 文件（桌面版有） */
  pickFile?(): Promise<string | null>
  trusted(key: string): boolean
  trust(key: string, on: boolean): void
  call(method: WidgetMethod, args: readonly unknown[], blockId: string): Promise<unknown>
  readonly writer?: WriterAccess
  write(req: WriteRequest, on: { progress: (text: string) => void; save: (code: string) => AskOutcome; ask?: AskModel } & WriteControl): Promise<AskOutcome>
}

type SourceTab = 'code' | 'file' | 'url'

function sourceSignature(source: HtmlSourceState, code: string): string {
  if (source.kind === 'file') return `file:${source.path}`
  if (source.kind === 'url') return `url:${source.url}`
  return `code:${code}`
}

export function mountWidgetProjection(
  block: Block,
  opts: {
    port?: WidgetPort
    onEdit?: () => void
    onSave?: (code: string) => void
    onSetSource?: (source: HtmlSource | null) => void
    /** 拖拽/键盘落定高度；null＝恢复自动 */
    onSetHeight?: (height: number | null) => void
    onResize?: () => void
  },
): CodeProjection {
  const port = opts.port
  const blockId = block.id
  const el = document.createElement('div')
  el.className = 'blk-widget'
  el.tabIndex = 0
  const stage = document.createElement('div')
  stage.className = 'blk-widget-stage'
  const foot = document.createElement('div')
  foot.className = 'blk-sql-foot'
  const note = document.createElement('span')
  note.className = 'blk-sql-note ui-ellipsis ui-ellipsis-grow'
  note.setAttribute('role', 'status')

  let source: HtmlSourceState = htmlSourceOf(block)
  let code = codeTextOf(block)
  /** 固定高度（`_htmlH`）；undefined＝自动 */
  let fixedHeight: number | undefined = htmlHeightOf(block)
  /** 文档自报的内容高度（没有自报：外站不能量） */
  let contentHeight: number | null = null
  /** 拖拽中的预览高度 */
  let dragH: number | null = null
  let frame: HTMLIFrameElement | null = null
  let bridged = false
  let offs: Array<() => void> = []
  let disposed = false
  let visible = false
  /** 第几次装：来源换了、重装了，旧的那次回来就不理 */
  let turn = 0
  let error = ''
  let sourceOpen = false
  let sourceTab: SourceTab = source.kind
  let sourceDraftUrl = source.kind === 'url' ? source.url : ''

  const button = (cls: string, text: string, act: () => void, icon?: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = cls
    if (icon === undefined) b.textContent = text
    else {
      b.setAttribute('aria-label', text)
      b.dataset.tip = text
      b.append(createIcon(icon))
    }
    b.addEventListener('click', act)
    return b
  }

  const onSave = opts.onSave
  const ask =
    onSave && port
      ? createAskRow(blockId, {
          placeholder: t('ui.widget.askPlaceholder'),
          note: t('ui.widget.askNote'),
          writer: port.writer,
          examples: [
            { label: t('ui.ask.exampleTooltip'), need: t('ui.ask.exampleTooltipNeed') },
            { label: t('ui.ask.exampleList'), need: t('ui.ask.exampleListNeed') },
          ],
          toggled: () => {},
          run: (need, control, previous) => {
            const askSource = code
            const current = (): boolean => source.kind === 'code' && code === askSource
            return port.write({ need, code: previous ?? askSource, error: previous ? '' : error }, {
              ...control,
              save: (next) => {
                if (control.signal?.aborted || !current()) return { ok: false, text: t('ui.ask.changed') }
                return {
                  ok: true,
                  draft: {
                    code: next,
                    preview: widgetDraftPreview(next, port.theme),
                    current,
                    apply: () => {
                      if (!current()) return false
                      onSave(next)
                    },
                  },
                }
              },
            })
          },
        })
      : null
  if (ask) ask.el.dataset.askKind = 'widget'

  /* ---- 来源面板 ---- */

  const sourcePanel = document.createElement('div')
  sourcePanel.className = 'blk-widget-source'
  sourcePanel.hidden = true
  const tabs = document.createElement('div')
  tabs.className = 'blk-widget-source-tabs'
  const tabButtons: Record<SourceTab, HTMLButtonElement> = {
    code: button('blk-widget-source-tab', t('ui.widget.sourceCode'), () => {
      sourceTab = 'code'
      syncSourcePanel()
    }),
    file: button('blk-widget-source-tab', t('ui.widget.sourceFile'), () => {
      sourceTab = 'file'
      syncSourcePanel()
    }),
    url: button('blk-widget-source-tab', t('ui.widget.sourceUrl'), () => {
      sourceTab = 'url'
      syncSourcePanel()
    }),
  }
  for (const k of ['code', 'file', 'url'] as const) {
    tabButtons[k].dataset.kind = k
    tabs.append(tabButtons[k])
  }
  const sourceHead = document.createElement('div')
  sourceHead.className = 'blk-widget-source-head'
  sourceHead.append(tabs)

  const codeRow = document.createElement('div')
  codeRow.className = 'blk-widget-source-row'
  const codeNote = document.createElement('span')
  codeNote.className = 'blk-widget-source-note ui-ellipsis-grow'
  const useCode = button('ui-btn blk-sql-act', t('ui.widget.useCode'), () => {
    if (source.kind === 'code') {
      opts.onEdit?.()
      return
    }
    sourceOpen = false
    opts.onSetSource?.(null)
    syncSourcePanel()
  })
  codeRow.append(codeNote, useCode)

  const fileRow = document.createElement('div')
  fileRow.className = 'blk-widget-source-row'
  const fileNote = document.createElement('span')
  fileNote.className = 'blk-widget-source-note ui-ellipsis-grow'
  const chooseFile = button('ui-btn blk-sql-act', t('ui.widget.pickFile'), () => {
    void (async () => {
      if (!port?.pickFile) return
      const picked = await port.pickFile()
      if (!picked) return
      sourceOpen = false
      opts.onSetSource?.({ kind: 'file', path: picked })
      syncSourcePanel()
    })()
  })
  fileRow.append(fileNote, chooseFile)

  const urlRow = document.createElement('div')
  urlRow.className = 'blk-widget-source-row'
  const urlInput = document.createElement('input')
  urlInput.type = 'text'
  urlInput.className = 'ui-field blk-widget-source-input'
  urlInput.placeholder = t('ui.widget.urlPlaceholder')
  urlInput.setAttribute('aria-label', t('ui.widget.urlPlaceholder'))
  for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionend', 'paste', 'copy', 'cut'] as const)
    urlInput.addEventListener(type, (e) => e.stopPropagation())
  const applyUrl = (): void => {
    const raw = urlInput.value.trim()
    if (raw === '') return
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
    if (parseHttpUrl(withScheme) === null) return
    sourceOpen = false
    opts.onSetSource?.({ kind: 'url', url: withScheme })
    syncSourcePanel()
  }
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      applyUrl()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      sourceOpen = false
      syncSourcePanel()
    }
  })
  const useUrl = button('ui-btn blk-sql-act', t('ui.widget.useUrl'), applyUrl)
  urlRow.append(urlInput, useUrl)

  const sourceBody = document.createElement('div')
  sourceBody.className = 'blk-widget-source-body'
  sourceBody.append(codeRow, fileRow, urlRow)
  sourcePanel.append(sourceHead, sourceBody)

  const syncSourcePanel = (): void => {
    const kind: SourceTab = sourceTab
    for (const k of ['code', 'file', 'url'] as const) {
      tabButtons[k].dataset.active = k === kind ? '1' : ''
      tabButtons[k].setAttribute('aria-pressed', k === kind ? 'true' : 'false')
    }
    codeRow.hidden = kind !== 'code'
    fileRow.hidden = kind !== 'file'
    urlRow.hidden = kind !== 'url'
    codeNote.textContent = source.kind === 'code' ? t('ui.widget.currentCode') : t('ui.widget.switchToCode')
    useCode.textContent = source.kind === 'code' ? t('ui.widget.editCode') : t('ui.widget.useCode')
    fileNote.textContent = source.kind === 'file' ? source.path : t('ui.widget.noFile')
    chooseFile.hidden = port?.pickFile === undefined
    fileNote.dataset.tip = fileNote.textContent
    if (kind === 'url' && document.activeElement !== urlInput) urlInput.value = sourceDraftUrl
    if (kind === 'url' && source.kind === 'url' && urlInput.value === '') urlInput.value = source.url
    sourcePanel.hidden = !sourceOpen
  }
  syncSourcePanel()

  const openSource = (tab?: SourceTab): void => {
    sourceTab = tab ?? source.kind
    sourceOpen = true
    sourceDraftUrl = source.kind === 'url' ? source.url : ''
    urlInput.value = sourceDraftUrl
    syncSourcePanel()
    if (sourceTab === 'url') queueMicrotask(() => urlInput.focus())
  }

  /* ---- 空状态 ---- */

  const emptyRow = document.createElement('div')
  emptyRow.className = 'blk-widget-empty'
  const byHand = button('blk-ask-hand', t('ui.ask.byHand'), () => opts.onEdit?.())
  byHand.hidden = opts.onEdit === undefined
  const emptyPick = button('blk-ask-hand', t('ui.widget.pickFile'), () => {
    sourceTab = 'file'
    sourceOpen = true
    syncSourcePanel()
    chooseFile.click()
  })
  emptyPick.hidden = opts.onSetSource === undefined || port?.pickFile === undefined
  const emptyUrl = button('blk-ask-hand', t('ui.widget.useUrl'), () => openSource('url'))
  emptyUrl.hidden = opts.onSetSource === undefined
  emptyRow.append(byHand, emptyPick, emptyUrl)

  /* ---- 页脚 ---- */

  const fix = button('blk-sql-fix', t('ui.ask.fix'), () => ask?.start(''))
  const askOpen = ask ? button('ui-btn blk-sql-act', t('ui.ask.open'), () => ask.open(), 'sparkles') : null
  const sourceBtn = button('ui-btn blk-sql-act', t('ui.widget.source', { kind: t('ui.widget.sourceCode') }), () => {
    if (opts.onSetSource === undefined) return
    if (sourceOpen) {
      sourceOpen = false
      syncSourcePanel()
    } else openSource()
  })
  sourceBtn.hidden = opts.onSetSource === undefined
  const editBtn = opts.onEdit ? button('ui-btn blk-sql-act', t('ui.widget.editCode'), () => opts.onEdit?.(), 'code') : null
  const reloadBtn = button('ui-btn blk-sql-act', t('ui.widget.reload'), () => restart())
  const openUrlBtn = button('ui-btn blk-sql-act', t('ui.widget.openExternal'), () => {
    if (source.kind === 'url') void port?.call('openUrl', [source.url], blockId).catch(() => {})
  })
  const halt = button('ui-btn blk-sql-act', t('ui.widget.stop'), () => {
    port?.trust(htmlTrustKey(blockId, source), false)
    restart()
  }, 'square')
  halt.hidden = true
  foot.append(note, fix)
  if (askOpen) foot.append(askOpen)
  foot.append(sourceBtn)
  if (editBtn) foot.append(editBtn)
  foot.append(reloadBtn, openUrlBtn, halt)

  /* ---- 高度手柄：横贯底边的细带（悬停/聚焦/拖拽才显形） ---- */

  const resizeHandle = document.createElement('div')
  resizeHandle.className = 'blk-widget-resize'
  resizeHandle.tabIndex = 0
  resizeHandle.setAttribute('role', 'separator')
  resizeHandle.setAttribute('aria-orientation', 'horizontal')
  resizeHandle.setAttribute('aria-label', t('ui.widget.resizeHint'))
  resizeHandle.dataset.tip = t('ui.widget.resizeHint')
  const resizeBar = document.createElement('span')
  resizeBar.className = 'blk-widget-resize-bar'
  resizeBar.setAttribute('aria-hidden', 'true')
  resizeHandle.append(resizeBar)
  resizeHandle.hidden = true

  el.append(...(ask ? [ask.el] : []), emptyRow, sourcePanel, stage, resizeHandle, foot)

  const say = (text: string, bad = false): void => {
    note.textContent = text
    el.dataset.state = bad ? 'error' : 'ok'
    fix.hidden = !bad || !ask
  }

  const card = (text: string, act?: HTMLElement): void => {
    const p = document.createElement('p')
    p.className = 'blk-widget-card'
    p.textContent = text
    stage.replaceChildren(p, ...(act ? [act] : []))
  }

  /* ---- 高度：自动（内容自报/默认）或固定（_htmlH） ---- */

  const shownHeight = (): number => {
    if (fixedHeight !== undefined) return fixedHeight
    if (frame) {
      const h = Math.round(frame.getBoundingClientRect().height)
      if (h > 0) return h
    }
    return contentHeight !== null ? widgetHeight(contentHeight) : WIDGET_MIN_H
  }

  const syncResizeAria = (): void => {
    resizeHandle.setAttribute('aria-valuemin', String(WIDGET_MIN_H))
    resizeHandle.setAttribute('aria-valuemax', String(WIDGET_MAX_H))
    resizeHandle.setAttribute('aria-valuenow', String(shownHeight()))
    resizeHandle.dataset.fixed = fixedHeight !== undefined ? '1' : ''
  }

  /** 把此刻的模式写进 iframe：固定高度用内联高，自适应让 CSS 默认/内容高接管 */
  const applyHeight = (): void => {
    if (!frame) return
    el.dataset.size = fixedHeight !== undefined ? 'fixed' : 'auto'
    if (fixedHeight !== undefined) frame.style.height = CSS.px(fixedHeight).toString()
    else if (contentHeight !== null) frame.style.height = CSS.px(widgetHeight(contentHeight)).toString()
    else frame.style.removeProperty('height')
    syncResizeAria()
  }

  let drag: { id: number; startY: number; startH: number; moved: boolean } | null = null
  let lastTapAt = 0
  const previewHeight = (height: number): void => {
    if (!frame) return
    dragH = clampWidgetHeight(height)
    el.dataset.size = 'fixed'
    frame.style.height = CSS.px(dragH).toString()
    resizeHandle.setAttribute('aria-valuenow', String(dragH))
  }
  const onDragMove = (ev: PointerEvent): void => {
    if (!drag || ev.pointerId !== drag.id) return
    const dy = ev.clientY - drag.startY
    if (!drag.moved && Math.abs(dy) < 3) return
    drag.moved = true
    previewHeight(htmlHeightAfterDrag(drag.startH, dy))
  }
  const finishDrag = (ev: PointerEvent, cancelled: boolean): void => {
    if (!drag || ev.pointerId !== drag.id) return
    const d = drag
    drag = null
    delete el.dataset.dragging
    window.removeEventListener('pointermove', onDragMove, true)
    window.removeEventListener('pointerup', onDragUp, true)
    window.removeEventListener('pointercancel', onDragCancel, true)
    try {
      resizeHandle.releasePointerCapture?.(ev.pointerId)
    } catch {
      /* 指针捕获可能已随 DOM 换掉释放 */
    }
    const next = dragH
    dragH = null
    if (cancelled || !d.moved || next === null || Math.abs(next - d.startH) < 1) {
      // 双击（两次未移动的按下/抬起）＝恢复自动：不依赖兼容鼠标事件是否被 pointerdown 吞掉
      if (!cancelled && !d.moved) {
        const now = performance.now()
        if (now - lastTapAt < 400) {
          lastTapAt = 0
          if (fixedHeight !== undefined && opts.onSetHeight) {
            opts.onSetHeight(null)
            return
          }
        } else lastTapAt = now
      }
      applyHeight()
      return
    }
    opts.onSetHeight?.(next)
    if (fixedHeight !== next) {
      fixedHeight = next
      applyHeight()
    }
  }
  const onDragUp = (ev: PointerEvent): void => finishDrag(ev, false)
  const onDragCancel = (ev: PointerEvent): void => finishDrag(ev, true)
  resizeHandle.addEventListener('pointerdown', (e) => {
    if (!frame || !opts.onSetHeight) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    resizeHandle.focus({ preventScroll: true })
    drag = { id: e.pointerId, startY: e.clientY, startH: shownHeight(), moved: false }
    dragH = null
    try {
      resizeHandle.setPointerCapture?.(e.pointerId)
    } catch {
      /* 指针捕获不可用时仍由窗口监听收口 */
    }
    window.addEventListener('pointermove', onDragMove, true)
    window.addEventListener('pointerup', onDragUp, true)
    window.addEventListener('pointercancel', onDragCancel, true)
    el.dataset.dragging = '1'
  })
  resizeHandle.addEventListener('dblclick', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (fixedHeight === undefined) return
    opts.onSetHeight?.(null)
  })
  resizeHandle.addEventListener('keydown', (e) => {
    if (!frame || !opts.onSetHeight) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      const next = htmlHeightAfterKey(fixedHeight ?? shownHeight(), e.key, e.shiftKey)
      if (next !== null) opts.onSetHeight?.(next)
      return
    }
    if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
      if (fixedHeight === undefined) return
      e.preventDefault()
      e.stopPropagation()
      opts.onSetHeight?.(null)
    }
  })
  resizeHandle.addEventListener('click', (e) => e.stopPropagation())

  /* ---- iframe 与桥 ---- */

  const postToFrame = (message: Record<string, unknown>): void => {
    if (!frame || !bridged) return
    frame.contentWindow?.postMessage({ ...message, [WIDGET_CHANNEL]: 1 }, '*')
  }

  const sendTheme = (): void => {
    if (!port || !bridged) return
    const theme = port.theme()
    postToFrame({ type: 'theme', theme: { scheme: theme.scheme, tokens: theme.tokens } })
  }

  const onMessage = (e: MessageEvent): void => {
    if (!frame || !bridged || e.source !== frame.contentWindow) return
    const raw = e.data
    if (raw === null || typeof raw !== 'object' || (raw as Record<string, unknown>)[WIDGET_CHANNEL] !== 1) return
    const m = parseWidgetMessage(raw)
    if (!m) return
    if (m.type === 'size') {
      contentHeight = m.height
      if (fixedHeight !== undefined) return
      const nextH = widgetHeight(m.height)
      const cur = parseFloat(frame.style.height)
      frame.style.height = CSS.px(nextH).toString()
      syncResizeAria()
      if (!Number.isFinite(cur) || Math.abs(cur - nextH) >= 0.5) opts.onResize?.()
      return
    }
    if (m.type === 'error') {
      if (error !== '') return
      error = m.message.replace(/^Uncaught (?:\(in promise\) )?/, '').slice(0, 500)
      say(t('ui.widget.error', { detail: error }), true)
      return
    }
    if (m.type === 'call' && port) {
      port.call(m.method, m.args, blockId).then(
        (value) => postToFrame({ type: 'reply', id: m.id, value }),
        (err: unknown) => postToFrame({ type: 'reply', id: m.id, error: err instanceof Error ? err.message : String(err) }),
      )
    }
  }
  window.addEventListener('message', onMessage)

  const stop = (): void => {
    for (const off of offs) off()
    offs = []
    if (frame) {
      frame.remove()
      frame = null
    }
    bridged = false
    contentHeight = null
    dragH = null
    delete el.dataset.dragging
    halt.hidden = true
  }

  const syncFoot = (): void => {
    const kindLabel = t(source.kind === 'file' ? 'ui.widget.sourceFile' : source.kind === 'url' ? 'ui.widget.sourceUrl' : 'ui.widget.sourceCode')
    sourceBtn.textContent = t('ui.widget.source', { kind: kindLabel })
    sourceBtn.dataset.kind = source.kind
    if (editBtn) editBtn.hidden = source.kind !== 'code'
    if (askOpen) askOpen.hidden = source.kind !== 'code'
    openUrlBtn.hidden = source.kind !== 'url'
    reloadBtn.hidden = !(port && frame)
    resizeHandle.hidden = !(frame && opts.onSetHeight)
    syncResizeAria()
    syncSourcePanel()
  }

  const paint = (): void => {
    if (disposed) return
    const empty = source.kind === 'code' && code.trim() === ''
    const showEmpty = empty && (ask !== null || opts.onSetSource !== undefined)
    el.dataset.source = source.kind
    el.dataset.empty = empty ? '1' : ''
    emptyRow.hidden = !showEmpty
    stage.hidden = showEmpty
    foot.hidden = showEmpty
    if (showEmpty && ask) ask.show()
    if (!showEmpty && !empty && ask && source.kind !== 'code') ask.close()
    if (empty && !showEmpty) card(t('ui.widget.empty'))
    syncFoot()
  }

  const run = async (): Promise<void> => {
    if (!port) return
    const mine = ++turn
    let page: WidgetPage | { error: string } | null = null
    if (source.kind === 'code') page = await port.pageCode(blockId, code)
    else if (source.kind === 'file') page = await port.pageFile(blockId, source.path)
    else page = { type: 'url', url: source.url }
    if (disposed || mine !== turn) return
    if (page === null) {
      card(t('ui.widget.failed'))
      return
    }
    if ('error' in page) {
      card(t('ui.widget.fileError', { path: source.kind === 'file' ? source.path : '' }))
      say(t('ui.widget.failed'), true)
      return
    }
    const f = document.createElement('iframe')
    f.className = 'blk-widget-guest'
    f.setAttribute('title', t('ui.widget.name'))
    f.setAttribute('referrerpolicy', 'no-referrer')
    if (page.type === 'html') f.srcdoc = page.html
    else f.src = page.url
    frame = f
    bridged = source.kind !== 'url'
    f.addEventListener('load', () => {
      if (frame === f) sendTheme()
    })
    f.addEventListener('error', () => {
      if (frame === f) card(t('ui.widget.failed'))
    })
    applyHeight()
    offs = [
      port.onTheme(() => sendTheme()),
      port.onChange((change) => {
        if (isSelfOnlyChange(change, blockId)) return
        if (frame === f) postToFrame({ type: 'change' })
      }),
    ]
    stage.replaceChildren(f)
    halt.hidden = false
    syncFoot()
  }

  const restart = (): void => {
    stop()
    turn++
    error = ''
    say('')
    paint()
    if (!visible || disposed) return
    if (source.kind === 'code' && code.trim() === '') return
    if (!port) {
      card(t('ui.widget.unavailable'))
      return
    }
    const key = htmlTrustKey(blockId, source)
    if (!port.trusted(key)) {
      card(t('ui.widget.trust'), button('ui-btn blk-widget-allow', t('ui.widget.allow'), () => {
        port.trust(key, true)
        restart()
      }))
      return
    }
    void run()
  }

  const watcher = new IntersectionObserver((entries) => {
    const was = visible
    visible ||= entries.at(-1)?.isIntersecting ?? false
    if (visible && !was) restart()
  })
  watcher.observe(el)
  restart()

  return {
    el,
    ownsClicks: () => true,
    update(next) {
      const nextFixed = htmlHeightOf(next)
      if (nextFixed !== fixedHeight) {
        fixedHeight = nextFixed
        applyHeight()
        if (frame) opts.onResize?.()
      }
      const nextSource = htmlSourceOf(next)
      const nextCode = codeTextOf(next)
      const changed = sourceSignature(nextSource, nextCode) !== sourceSignature(source, code)
      const wasEmpty = source.kind === 'code' && code.trim() === ''
      if (!changed) return
      source = nextSource
      code = nextCode
      sourceTab = source.kind
      sourceDraftUrl = source.kind === 'url' ? source.url : ''
      if (source.kind !== 'code') ask?.close()
      else if (wasEmpty) ask?.close()
      sourceOpen = false
      restart()
    },
    dispose() {
      disposed = true
      watcher.disconnect()
      window.removeEventListener('message', onMessage)
      window.removeEventListener('pointermove', onDragMove, true)
      window.removeEventListener('pointerup', onDragUp, true)
      window.removeEventListener('pointercancel', onDragCancel, true)
      drag = null
      stop()
      ask?.dispose()
      el.remove()
    },
  }
}
