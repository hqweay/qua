/**
 * HTML 块的装配：来源分派、iframe 页面/文件地址、本机信任、`window.qua` 桥。
 *
 * 写路径不走这里新增的入口：`qua.run` 直接进现有命令注册表（撤销/事务/校验同一份）。
 */
import { writeWidget } from '../../core/ai/html-writer.ts'
import { writeFailureText, type AskModel, type WriterAccess } from '../../core/ai/code-writer.ts'
import type { Block } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { isHttpUrlAddress } from '../../core/infra/url.ts'
import { checkExternalUrl } from '../../core/relations/link.ts'
import { isSqlValues, sqlErrorMessage } from '../../core/query/sql.ts'
import { WIDGET_MAX_SOURCE, widgetHead, widgetPage, type WidgetMethod } from '../../core/widget/widget.ts'
import type { SqlPort } from '../../ui/query/sql-port.ts'
import type { WidgetPage, WidgetPort } from '../../view/editor/code-projections/widget.ts'
import { panelTheme } from './panel-theme.ts'
import type { SqlVocab } from '../../core/ai/sql-writer.ts'

/** 授权只记最近这么多份：换块/换目标才多一条 */
const KEEP = 300

export interface WidgetBridge {
  htmlPut?(blockId: string, html: string): Promise<unknown>
  htmlFile?(blockId: string, path: string, head: string): Promise<unknown>
  htmlPickFile?(): Promise<unknown>
  htmlFetch?(url: string, init: unknown): Promise<unknown>
  htmlClipboardRead?(): Promise<unknown>
  htmlClipboardWrite?(text: string): Promise<unknown>
}

export interface WidgetBlocksDeps {
  bridge: WidgetBridge | null
  sql: SqlPort
  trusted: () => string[]
  setTrusted: (keys: string[]) => void
  createAsk: () => AskModel
  writer?: WriterAccess
  vocab: () => SqlVocab
  today: () => string
  findBlock: (id: string) => Block | undefined
  runCommand: (name: string, args: Record<string, unknown>) => { ok: boolean; error?: string; result?: unknown }
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  openUrl: (url: string) => void
}

export function createWidgetPort(deps: WidgetBlocksDeps): WidgetPort {
  const themed = new Set<() => void>()
  new MutationObserver(() => {
    for (const notify of themed) notify()
  }).observe(document.body, { attributes: true, attributeFilter: ['data-theme-resolved', 'data-theme-preset'] })

  const fetchReply = async (url: unknown, init: unknown): Promise<unknown> => {
    const target = typeof url === 'string' ? url.trim() : ''
    if (!isHttpUrlAddress(target)) throw new Error(t('ui.widget.errFetchUrl'))
    if (!deps.bridge?.htmlFetch) throw new Error(t('ui.widget.unavailable'))
    const reply = await deps.bridge.htmlFetch(target, init)
    if (reply !== null && typeof reply === 'object' && 'error' in reply && typeof (reply as { error?: unknown }).error === 'string') {
      throw new Error((reply as { error: string }).error)
    }
    return reply
  }

  return {
    ...(deps.writer ? { writer: deps.writer } : {}),
    theme: panelTheme,
    onTheme(listener) {
      themed.add(listener)
      return () => themed.delete(listener)
    },
    onChange: (listener) => deps.sql.onChange(listener),
    async pageCode(blockId, code): Promise<WidgetPage | null> {
      if (code.length > WIDGET_MAX_SOURCE) return null
      const html = widgetPage(code, panelTheme())
      if (deps.bridge?.htmlPut) {
        const url = await deps.bridge.htmlPut(blockId, html).catch(() => null)
        return typeof url === 'string' ? { type: 'url', url } : null
      }
      return { type: 'html', html }
    },
    async pageFile(blockId, path): Promise<WidgetPage | { error: string }> {
      if (!deps.bridge?.htmlFile) return { error: 'unavailable' }
      const res = await deps.bridge.htmlFile(blockId, path, widgetHead(panelTheme())).catch(() => null)
      if (res !== null && typeof res === 'object' && 'url' in res && typeof res.url === 'string') {
        return { type: 'url', url: res.url }
      }
      return { error: 'missing' }
    },
    ...(deps.bridge?.htmlPickFile
      ? {
          async pickFile(): Promise<string | null> {
            const picked = await deps.bridge!.htmlPickFile!().catch(() => '')
            return typeof picked === 'string' && picked !== '' ? picked : null
          },
        }
      : {}),
    trusted: (key) => deps.trusted().includes(key),
    trust(key, on) {
      const rest = deps.trusted().filter((k) => k !== key)
      deps.setTrusted(on ? [...rest, key].slice(-KEEP) : rest)
    },
    async call(method: WidgetMethod, args: readonly unknown[], blockId): Promise<unknown> {
      switch (method) {
        case 'open': {
          if (typeof args[0] === 'string') deps.sql.open(args[0])
          return null
        }
        case 'query': {
          const [sql, values] = args
          if (typeof sql !== 'string' || !isSqlValues(values)) throw new Error('qua.query(sql, { name: value })')
          const reply = await deps.sql.run(sql, blockId, values)
          if (reply.status === 'indexing') throw new Error(t('ui.sql.indexing'))
          if (reply.status === 'error') {
            const m = sqlErrorMessage(reply)
            throw new Error(t(m.id, m.params))
          }
          return reply.rows.map((row) => Object.fromEntries(reply.columns.map((c, i) => [c, row[i] ?? null])))
        }
        case 'read': {
          const id = typeof args[0] === 'string' ? args[0] : ''
          return id === '' ? null : (deps.findBlock(id) ?? null)
        }
        case 'run': {
          const name = typeof args[0] === 'string' ? args[0] : ''
          const payload = args[1]
          if (name === '' || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error(t('ui.widget.errRunArgs'))
          }
          const r = deps.runCommand(name, payload as Record<string, unknown>)
          if (!r.ok) throw new Error(r.error ?? `command failed: ${name}`)
          return r.result ?? null
        }
        case 'openUrl': {
          const url = typeof args[0] === 'string' ? args[0].trim() : ''
          const chk = checkExternalUrl(url)
          if (!chk.ok) throw new Error(t('ui.widget.errOpenUrl'))
          deps.openUrl(chk.url)
          return null
        }
        case 'toast': {
          const text = typeof args[0] === 'string' ? args[0] : String(args[0] ?? '')
          const kind = args[1] === 'ok' || args[1] === 'warn' ? args[1] : 'info'
          deps.toast(text, kind)
          return null
        }
        case 'fetch':
          return fetchReply(args[0], args[1])
        case 'clipboard.readText': {
          if (!deps.bridge?.htmlClipboardRead) throw new Error(t('ui.widget.unavailable'))
          const text = await deps.bridge.htmlClipboardRead().catch(() => '')
          return typeof text === 'string' ? text : ''
        }
        case 'clipboard.writeText': {
          const text = typeof args[0] === 'string' ? args[0] : ''
          if (deps.bridge?.htmlClipboardWrite) await deps.bridge.htmlClipboardWrite(text).catch(() => null)
          return null
        }
      }
    },
    async write(req, on) {
      const ask = on.ask ?? deps.createAsk()
      const r = await writeWidget(req, {
        ask,
        run: (sql, values) => deps.sql.run(sql, '', values),
        vocab: deps.vocab(),
        today: deps.today(),
        control: on,
        onRound: (n) => on.progress(n === 1 ? t('ui.ask.writing') : t('ui.ask.retry', { n: n - 1 })),
      })
      if (on.signal?.aborted) return { ok: false, text: '' }
      if (r.status === 'ok') return on.save(r.code)
      return { ok: false, text: writeFailureText(r) }
    },
  }
}
