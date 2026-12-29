/**
 * SQL 查询块的装配：查之前先等落盘，库变了通知屏幕上的块重算。
 *
 * 查询读的是盘上的库，刚打的字还在防抖窗口里；不等就会查到上一版，而且看不出来。
 */
import { todayISO } from '../../core/identity/journal.ts'
import { writeFailureText, type AskModel, type WriterAccess } from '../../core/ai/code-writer.ts'
import { writeSqlBlock, type SqlVocab } from '../../core/ai/sql-writer.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import { t } from '../../core/infra/msg.ts'
import { choicesOf, propKindOf, propLabel } from '../../core/props/props.ts'
import { sqlLookup, type SqlOption } from '../../core/query/sql-controls.ts'
import { parseSqlReply, SQL_MAX_SOURCE, type SqlValues } from '../../core/query/sql.ts'
import type { Block } from '../../core/index.ts'
import { fuzzyNameTermsMatch } from '../../core/search/pinyin-match.ts'
import type { BlockStore } from '../../core/model/store.ts'
import { datePicker } from '../../ui/overlay/date-picker.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import { mergeChangeScopes, type ChangeScope } from '../../core/model/change-scope.ts'
import type { SqlPort } from '../../ui/query/sql-port.ts'
import type { SqlPick } from '../../ui/query/sql-filters.ts'
import { paintSqlDraftPreview } from '../../ui/query/sql-draft-preview.ts'
import type { SqlRows } from '../../ui/query/sql-result.ts'

/** 停手这么久才重算：连续打字期间一次都不跑 */
const SETTLE_MS = 600

export interface SqlBlocksDeps {
  /** 只有桌面有；没有就明说不可用 */
  bridge: { sql?(sql: string, self: string | null, today: string, values: SqlValues): Promise<unknown> } | null
  store: Pick<BlockStore, 'subscribe'>
  flush: () => Promise<boolean>
  open: (blockId: string) => void
  layers: Layers
  propDefs: () => readonly Block[]
  /** 每次写入选一次当前模型；该写入的重试与配图共用这个实例 */
  createAsk: () => AskModel
  vocab: () => SqlVocab
  writer?: WriterAccess
}

export function createSqlPort(deps: SqlBlocksDeps): SqlPort {
  const listeners = new Set<(change: ChangeScope) => void>()
  let timer: number | null = null
  let pending: ChangeScope | null = null
  deps.store.subscribe((_source, ids, structural) => {
    if (listeners.size === 0) return
    pending = mergeChangeScopes(pending, {
      ...(ids !== undefined ? { ids } : {}),
      ...(structural === true ? { structural: true } : {}),
    })
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      const change = pending ?? {}
      pending = null
      for (const notify of listeners) notify(change)
    }, SETTLE_MS)
  })
  const fieldOf: SqlPort['fieldOf'] = (name) => {
    const same = deps.propDefs().filter((d) => propLabel(d) === name)
    if (same.length !== 1) return null
    const kind = propKindOf(same[0]!)
    const options: SqlOption[] =
      kind === 'select'
        ? choicesOf(same[0]!).map((c) => ({ value: c.label, label: c.label }))
        : kind === 'checkbox'
          ? [{ value: 1, label: t('ui.sql.yes') }, { value: 0, label: t('ui.sql.no') }]
          : []
    return { kind, options }
  }

  const pickDate = (p: SqlPick): void =>
    deps.layers.openPopover(
      (host) => {
        host.classList.add('datepick-pop')
        host.append(
          datePicker({
            ...(/^\d{4}-\d\d-\d\d$/.test(p.current) ? { initial: p.current } : {}),
            onPick: (date) => {
              deps.layers.closePopover()
              p.onPick(date)
            },
          }),
        )
      },
      () => (p.anchor.isConnected ? p.anchor.getBoundingClientRect() : null),
      undefined,
      { el: p.anchor },
    )

  /** 候选要现查的先开菜单、查到再填；菜单可能已经换成别的，只填自己开的那张 */
  const pickOption = (p: SqlPick): void => {
    let options: readonly SqlOption[] = fieldOf(p.control.name)?.options ?? []
    let query = ''
    let open = true
    const rows = (): Row[] => {
      const mark = (value: string): object => (value === p.current ? { selected: true } : {})
      const hits = options.filter((o) => query === '' || fuzzyNameTermsMatch(o.label, query))
      return [...(query === '' ? [{ id: 'any', label: t('ui.sql.any'), ...mark('') }] : []), ...hits.map((o) => ({ id: `v/${String(o.value)}`, label: o.label, ...mark(String(o.value)) }))]
    }
    deps.layers.openMenu({
      rows: rows(),
      anchor: p.anchor.getBoundingClientRect(),
      trigger: p.anchor,
      width: MENU_WIDTHS.compact,
      searchable: true,
      focusSearch: true,
      emptyText: t('ui.sql.noChoices'),
      onQuery: (q) => {
        query = q
        deps.layers.setRows(rows())
      },
      onPick: (row) => p.onPick(String(row.id) === 'any' ? '' : String(row.id).slice(2)),
      onClose: () => {
        open = false
      },
    })
    if (p.control.input !== 'lookup') return
    const lookup = sqlLookup(p.control.name)
    void run(lookup.sql, '', lookup.values).then((reply) => {
      if (!open || reply.status !== 'ok') return
      options = reply.rows.flatMap(([v]) => (v === null || v === undefined ? [] : [{ value: v, label: String(v) }]))
      deps.layers.setRows(rows())
    })
  }

  const run: SqlPort['run'] = async (sql, blockId, values) => {
    const query = deps.bridge?.sql
    if (!query) return { status: 'error', code: 'unavailable', detail: '' }
    if (sql.length > SQL_MAX_SOURCE) return { status: 'error', code: 'too-big', detail: '' }
    try {
      await deps.flush()
      return parseSqlReply(await query(sql, blockId, todayISO(), values))
    } catch (e) {
      return { status: 'error', code: 'unavailable', detail: e instanceof Error ? e.message : String(e) }
    }
  }

  const write: SqlPort['write'] = async (req, on, opts) => {
    const ask = on.ask ?? deps.createAsk()
    const capture: { last?: { sql: string; reply: SqlRows } } = {}
    const r = await writeSqlBlock(req, {
      ask,
      run: async (sql, values) => {
        const reply = await run(sql, '', values)
        if (reply.status === 'ok') capture.last = { sql, reply }
        return reply
      },
      vocab: deps.vocab(),
      today: todayISO(),
      chartView: opts?.chart ?? false,
      control: on,
      onRound: (n, phase) =>
        on.progress(phase === 'chart' ? t('ui.ask.chart') : n === 1 ? t('ui.ask.writing') : t('ui.ask.retry', { n: n - 1 })),
    })
    if (on.signal?.aborted) return { ok: false, text: '' }
    if (r.status === 'ok') {
      const successful = capture.last
      const preview = successful?.sql === r.code ? (host: HTMLElement) => paintSqlDraftPreview(host, successful.reply, r.chart) : undefined
      return on.save({ sql: r.code, ...(r.chart ? { chart: r.chart } : {}), ...(preview ? { preview } : {}) })
    }
    return { ok: false, text: writeFailureText(r) }
  }

  return {
    ...(deps.writer ? { writer: deps.writer } : {}),
    run,
    write,
    fieldOf,
    pick: (p) => (p.control.input === 'date' ? pickDate(p) : pickOption(p)),
    open: deps.open,
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** 库里有哪些标签名与字段名：给 AI 的只有这些 */
export function sqlVocabOf(tags: readonly Block[], propDefs: readonly Block[]): SqlVocab {
  return {
    tags: [...new Set(tags.map((b) => displayNameOf(b).trim()).filter(Boolean))],
    fields: propDefs
      .map((d) => ({ name: propLabel(d), kind: propKindOf(d), options: propKindOf(d) === 'select' ? choicesOf(d).map((c) => c.label) : [] }))
      .filter((f) => f.name !== ''),
  }
}
