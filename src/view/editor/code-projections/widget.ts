/**
 * HTML 小工具的**读态投影**：没允许过就给一张说明，允许了才装进隔离容器里跑。
 *
 * 允许的是「这份代码、这台电脑」：代码改一个字就要重新点。容器卡死（页面死循环）时
 * 连容器一起拆掉，不等它。
 */
import type { AskModel, WriteControl, WriteRequest, WriterAccess } from '../../../core/ai/code-writer.ts'
import { isSelfOnlyChange, type ChangeScope } from '../../../core/model/change-scope.ts'
import { codeTextOf, type Block } from '../../../core/index.ts'
import { t } from '../../../core/infra/msg.ts'
import type { PanelTheme } from '../../../core/plugin/panel.ts'
import { parseWidgetMessage, WIDGET_CHANNEL, WIDGET_PARTITION, widgetHeight } from '../../../core/widget/widget.ts'
import { createIcon } from '../../icons.ts'
import { createAskRow, type AskOutcome } from './ask-row.ts'
import type { CodeProjection } from './code-text.ts'
import { widgetDraftPreview } from './widget-preview.ts'

export interface WidgetPort {
  /** 只有桌面能跑 */
  readonly available: boolean
  digest(code: string): Promise<string>
  allowed(digest: string): boolean
  allow(digest: string, on: boolean): void
  /** 把代码做成一页，返回容器要装的地址 */
  page(code: string): Promise<string | null>
  theme(): PanelTheme
  onTheme(listener: () => void): () => void
  onChange(listener: (change: ChangeScope) => void): () => void
  call(method: 'query' | 'open', args: readonly unknown[], blockId: string): Promise<unknown>
  readonly writer?: WriterAccess
  write(req: WriteRequest, on: { progress: (text: string) => void; save: (code: string) => AskOutcome; ask?: AskModel } & WriteControl): Promise<AskOutcome>
}

type Guest = HTMLElement & { send(channel: string, message: unknown): void }

const PING_MS = 2000
/** 连着这么多次没回话就当它卡死了 */
const MISSED = 3

export function mountWidgetProjection(
  block: Block,
  opts: { port?: WidgetPort; onEdit?: () => void; onSave?: (code: string) => void },
): CodeProjection {
  const port = opts.port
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

  let source = codeTextOf(block)
  let digest = ''
  let disposed = false
  let visible = false
  let stop: (() => void) | null = null
  /** 第几次装：源码换了、重装了，旧的那次回来就不理 */
  let turn = 0
  let error = ''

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
    onSave && port?.available
      ? createAskRow(block.id, {
          placeholder: t('ui.widget.askPlaceholder'),
          note: t('ui.widget.askNote'),
          writer: port.writer,
          examples: [
            { label: t('ui.ask.exampleTooltip'), need: t('ui.ask.exampleTooltipNeed') },
            { label: t('ui.ask.exampleList'), need: t('ui.ask.exampleListNeed') },
          ],
          toggled: () => paint(),
          run: (need, control, previous) => {
            const askSource = source
            const askBlock = block.id
            const current = (): boolean => source === askSource && block.id === askBlock
            return port.write({ need, code: previous ?? askSource, error: previous ? '' : error }, {
              ...control,
              save: (code) => {
                if (control.signal?.aborted || !current()) return { ok: false, text: t('ui.ask.changed') }
                return {
                  ok: true,
                  draft: {
                    code,
                    preview: widgetDraftPreview(code, port.theme),
                    current,
                    apply: () => {
                      if (!current()) return false
                      onSave(code)
                    },
                  },
                }
              },
            })
          },
        })
      : null
  if (ask) ask.el.dataset.askKind = 'widget'
  const byHand = button('blk-ask-hand', t('ui.ask.byHand'), () => opts.onEdit?.())
  const openAsk = button('ui-btn blk-sql-act', t('ui.ask.open'), () => ask?.open(), 'sparkles')
  openAsk.dataset.askOpen = ''
  const fix = button('blk-sql-fix', t('ui.ask.fix'), () => ask?.start(''))
  const halt = button('ui-btn blk-sql-act', t('ui.widget.stop'), () => {
    port?.allow(digest, false)
    restart()
  }, 'square')
  foot.append(note, fix)
  if (ask) foot.append(openAsk)
  foot.append(halt)
  if (opts.onEdit) foot.append(button('ui-btn blk-sql-act', t('ui.sql.edit'), opts.onEdit, 'code'))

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

  const run = async (code: string): Promise<void> => {
    const mine = ++turn
    const src = await port!.page(code)
    if (disposed || mine !== turn) return
    if (src === null) {
      card(t('ui.widget.failed'))
      return
    }
    const guest = document.createElement('webview') as unknown as Guest
    guest.className = 'blk-widget-guest'
    guest.setAttribute('partition', WIDGET_PARTITION)
    guest.setAttribute('src', src)
    let up = false
    let missed = 0
    const tell = (m: unknown): void => {
      if (up && guest.isConnected) guest.send(WIDGET_CHANNEL, m)
    }
    const theme = (): void => tell({ type: 'theme', ...port!.theme() })
    guest.addEventListener('dom-ready', () => {
      up = true
      missed = 0
      theme()
    })
    guest.addEventListener('console-message', (e) => {
      const m = e as Event & { level: number; message: string }
      if (m.level < 3 || error !== '') return
      error = m.message.replace(/^Uncaught (?:\(in promise\) )?/, '').slice(0, 500)
      say(t('ui.widget.error', { detail: error }), true)
    })
    guest.addEventListener('ipc-message', (e) => {
      const ev = e as Event & { channel: string; args: readonly unknown[] }
      const m = ev.channel === WIDGET_CHANNEL ? parseWidgetMessage(ev.args[0]) : null
      if (!m) return
      missed = 0
      if (m.type === 'size') guest.style.height = CSS.px(widgetHeight(m.height)).toString()
      else if (m.type === 'wheel') stage.dispatchEvent(new WheelEvent('wheel', { deltaY: m.dy, bubbles: true, cancelable: true }))
      else if (m.type === 'call') {
        port!.call(m.method, m.args, block.id).then(
          (value) => tell({ type: 'reply', id: m.id, value }),
          (err: unknown) => tell({ type: 'reply', id: m.id, error: err instanceof Error ? err.message : String(err) }),
        )
      }
    })
    const beat = window.setInterval(() => {
      if (!up || document.hidden) return
      if (missed++ < MISSED) {
        tell({ type: 'ping' })
        return
      }
      stop?.()
      error = t('ui.widget.stuck')
      card(error, button('ui-btn blk-widget-allow', t('ui.widget.again'), restart))
      say(error, true)
    }, PING_MS)
    const offs = [
      port!.onTheme(theme),
      port!.onChange((change) => {
        // 改小工具自己的标题不算笔记变化：代码/查询不重跑
        if (isSelfOnlyChange(change, block.id)) return
        tell({ type: 'change' })
      }),
    ]
    stop = () => {
      stop = null
      window.clearInterval(beat)
      for (const off of offs) off()
      guest.remove()
    }
    stage.replaceChildren(guest)
  }

  const paint = (): void => {
    if (disposed) return
    if (source.trim() === '' && ask) {
      stop?.()

      el.replaceChildren(ask.el, byHand, openAsk)
      return
    }
    el.replaceChildren(...(ask ? [ask.el] : []), stage, foot)
  }

  /** 看得见才装；装过就留着，滚出去不拆，小工具里填到一半的东西不丢 */
  const restart = (): void => {
    stop?.()
    turn++
    error = ''
    say('')
    halt.hidden = true
    paint()
    const code = source
    if (code.trim() === '' || !visible) return
    if (!port?.available) {
      card(t('ui.widget.unavailable'))
      return
    }
    const mine = turn
    void port.digest(code).then((d) => {
      if (disposed || mine !== turn) return
      digest = d
      if (port.allowed(d)) {
        halt.hidden = false
        void run(code)
        return
      }
      card(t('ui.widget.locked'), button('ui-btn blk-widget-allow', t('ui.widget.allow'), () => {
        port.allow(d, true)
        restart()
      }))
    })
  }

  const watcher = new IntersectionObserver((entries) => {
    const was = visible
    visible ||= entries.at(-1)?.isIntersecting ?? false
    if (visible && !was) restart()
  })
  watcher.observe(el)
  if (source.trim() === '') ask?.show()
  restart()

  return {
    el,
    ownsClicks: () => true,
    update(next) {
      const text = codeTextOf(next)
      if (text === source) return
      source = text
      restart()
    },
    dispose() {
      disposed = true
      watcher.disconnect()
      stop?.()
      ask?.dispose()
      el.remove()
    },
  }
}
