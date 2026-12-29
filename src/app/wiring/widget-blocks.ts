/** HTML 小工具的装配：授权记在本机，查询走 SQL 块那条只读通道，外观跟着主题。 */
import { writeWidget } from '../../core/ai/html-writer.ts'
import { sha256Hex } from '../../core/infra/assets.ts'
import { writeFailureText, type AskModel, type WriterAccess } from '../../core/ai/code-writer.ts'
import { t } from '../../core/infra/msg.ts'
import { isSqlValues, sqlErrorMessage } from '../../core/query/sql.ts'
import { WIDGET_MAX_SOURCE, widgetPage } from '../../core/widget/widget.ts'
import type { SqlPort } from '../../ui/query/sql-port.ts'
import type { WidgetPort } from '../../view/editor/code-projections/widget.ts'
import { panelTheme } from './panel-theme.ts'
import type { SqlVocab } from '../../core/ai/sql-writer.ts'

/** 授权只记最近这么多份：每改一次代码就多一条 */
const KEEP = 300

export interface WidgetBlocksDeps {
  bridge: { widgetPut?(html: string): Promise<unknown> } | null
  sql: SqlPort
  allowed: () => string[]
  setAllowed: (digests: string[]) => void
  createAsk: () => AskModel
  writer?: WriterAccess
  vocab: () => SqlVocab
  today: () => string
}

export function createWidgetPort(deps: WidgetBlocksDeps): WidgetPort {
  const themed = new Set<() => void>()
  new MutationObserver(() => {
    for (const notify of themed) notify()
  }).observe(document.body, { attributes: true, attributeFilter: ['data-theme-resolved', 'data-theme-preset'] })

  return {
    ...(deps.writer ? { writer: deps.writer } : {}),
    available: deps.bridge?.widgetPut !== undefined,
    digest: (code) => sha256Hex(new TextEncoder().encode(code)),
    allowed: (digest) => deps.allowed().includes(digest),
    allow(digest, on) {
      const rest = deps.allowed().filter((d) => d !== digest)
      deps.setAllowed(on ? [...rest, digest].slice(-KEEP) : rest)
    },
    async page(code) {
      if (code.length > WIDGET_MAX_SOURCE) return null
      const src = await deps.bridge?.widgetPut?.(widgetPage(code, panelTheme())).catch(() => null)
      return typeof src === 'string' ? src : null
    },
    theme: panelTheme,
    onTheme(listener) {
      themed.add(listener)
      return () => themed.delete(listener)
    },
    onChange: (listener) => deps.sql.onChange(listener),
    async call(method, args, blockId) {
      if (method === 'open') {
        if (typeof args[0] === 'string') deps.sql.open(args[0])
        return null
      }
      const [sql, values] = args
      if (typeof sql !== 'string' || !isSqlValues(values)) throw new Error('qua.query(sql, { name: value })')
      const reply = await deps.sql.run(sql, blockId, values)
      if (reply.status === 'indexing') throw new Error(t('ui.sql.indexing'))
      if (reply.status === 'error') {
        const m = sqlErrorMessage(reply)
        throw new Error(t(m.id, m.params))
      }
      return reply.rows.map((row) => Object.fromEntries(reply.columns.map((c, i) => [c, row[i] ?? null])))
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
