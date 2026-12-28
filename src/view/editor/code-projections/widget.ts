/**
 * HTML 小工具的读态投影：iframe 承载文档（不再是 webview）。
 *
 * 来源是代码时，宿主把代码包成带设计 token 与 `window.qua` 的页面经自定义协议给 iframe；
 * 文件来源由主进程映射目录根；网址直接交给 iframe。首次运行前显式告知能力并记本机信任
 * （键＝块＋来源目标；代码改动不重复问，换目标要重问）。
 */
import type { WriteRequest } from '../../../core/ai/code-writer.ts'
import { isSelfOnlyChange, type ChangeScope } from '../../../core/model/change-scope.ts'
import { codeTextOf, type Block } from '../../../core/index.ts'
import { t } from '../../../core/infra/msg.ts'
import type { PanelTheme } from '../../../core/plugin/panel.ts'
import {
  htmlSourceOf,
  htmlTrustKey,
  parseWidgetMessage,
  WIDGET_CHANNEL,
  widgetHeight,
  type HtmlSource,
  type HtmlSourceState,
  type WidgetMethod,
} from '../../../core/widget/widget.ts'
import { createIcon } from '../../icons.ts'
import { createAskRow, type AskOutcome } from './ask-row.ts'
import type { CodeProjection } from './code-text.ts'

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
  write(req: WriteRequest, on: { progress: (text: string) => void; save: (code: string) => AskOutcome }): Promise<AskOutcome>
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
          note: t('ui.sql.askNote'),
          toggled: () => {},
          run: (need, progress) => {
            const from = code
            return port.write({ need, code, error }, {
              progress,
              save: (next) => {
                if (source.kind !== 'code' || code !== from) return { ok: false, text: t('ui.ask.changed') }
                onSave(next)
                return { ok: true }
              },
            })
          },
        })
      : null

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
    try {
      const u = new URL(withScheme)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return
    } catch {
      return
    }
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

  el.append(...(ask ? [ask.el] : []), emptyRow, sourcePanel, stage, foot)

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
    if (!frame || e.source !== frame.contentWindow) return
    const raw = e.data
    if (raw === null || typeof raw !== 'object' || (raw as Record<string, unknown>)[WIDGET_CHANNEL] !== 1) return
    const m = parseWidgetMessage(raw)
    if (!m) return
    if (m.type === 'size') {
      const nextH = widgetHeight(m.height)
      const cur = parseFloat(frame.style.height)
      frame.style.height = CSS.px(nextH).toString()
      if (!Number.isFinite(cur) || Math.abs(cur - nextH) >= 0.5) opts.onResize?.()
      return
    }
    if (m.type === 'error') {
      if (error !== '') return
      error = m.message.replace(/^Uncaught (?:\(in promise\) )?/, '').slice(0, 500)
      say(t('ui.widget.error', { detail: error }), true)
      return
    }
    if (m.type === 'call' && bridged && port) {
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
      stop()
      ask?.dispose()
      el.remove()
    },
  }
}
