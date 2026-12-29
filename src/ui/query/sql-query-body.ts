/**
 * SQL 查询块的身体：参数筛选、只读执行、结果视图（表/图表）。
 *
 * 查询源（`_query` 的 SQL）与视图（`_views` 的 table/chart）分开读；这里不认识图表配置的
 * 业务，只把当前结果交给表格或图表渲染器。筛选控件里填的值是表面状态，点「存为默认」才写 `_query.params`。
 */
import { t } from '../../core/infra/msg.ts'
import { autoChartConfigFromSchema, compileChartOption, type ChartConfig } from '../../core/query/sql-chart.ts'
import { resultSchemaOf, type ResultSchema } from '../../core/query/sql-schema.ts'
import {
  sqlCountText,
  sqlErrorMessage,
  sqlModelError,
  type SqlQuerySpec,
  type SqlReply,
  type SqlValues,
} from '../../core/query/sql.ts'
import type { ViewConfig } from '../../core/views/view.ts'
import { createIcon } from '../../view/icons.ts'
import { createAskRow, type AskRow } from '../../view/editor/code-projections/ask-row.ts'
import { createSqlChart, type SqlChart } from './sql-chart.ts'
import { createSqlFilters, type SqlFilters } from './sql-filters.ts'
import { paintSqlResult, type SqlRows } from './sql-result.ts'
import { isSelfOnlyChange } from '../../core/model/change-scope.ts'
import { chartDraftLabel, type SqlPort } from './sql-port.ts'
export interface SqlQueryBodyOpts {
  blockId: () => string
  spec: () => SqlQuerySpec | null
  view: () => ViewConfig | null
  port?: SqlPort
  saveSpec: (spec: SqlQuerySpec, chart?: ChartConfig) => void
  saveChart?: (chart: ChartConfig) => void
  openSource: (trigger: HTMLElement) => void
  openChartOptions?: (trigger: HTMLElement, info: { schema: ResultSchema; auto: ChartConfig }) => void
  openBlock: (id: string) => void
  onState: (state: { count: string | null; pending: boolean }) => void
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

function sqlReplyKey(reply: SqlReply): string {
  if (reply.status === 'ok') return JSON.stringify(['ok', reply.columns, reply.rows, reply.total, reply.exact])
  if (reply.status === 'error') return JSON.stringify(['error', reply.code, reply.detail])
  return reply.status
}

type RunReason = 'initial' | 'explicit' | 'follow'

export class SqlQueryBody {
  readonly el: HTMLElement
  /** 结果身体右上角的动作条（由宿主挂进抬头，不占结果区） */
  readonly actions: HTMLElement
  private readonly opts: SqlQueryBodyOpts
  private readonly body: HTMLElement
  private readonly note: HTMLElement
  private readonly filters: SqlFilters
  private readonly ask: AskRow | null
  private readonly fix: HTMLButtonElement
  private readonly chartBtn: HTMLButtonElement | null
  private readonly chartRepair: HTMLButtonElement
  private chart: SqlChart | null = null
  private sourceKey = ''
  private stale = true
  private visible = false
  private disposed = false
  private seq = 0
  private runaway = false
  private last: SqlReply | null = null
  /** 屏幕上实际已应用的一份：只有视图或回包变了才重画 */
  private applied: { viewKey: string; replyKey: string } | null = null
  /** count 元素此刻挂着待定态（只由开始运行时的 reason 决定挂上） */
  private pendingShown = false
  private readonly watcher: IntersectionObserver
  private readonly unsubscribe?: () => void

  constructor(opts: SqlQueryBodyOpts) {
    this.opts = opts
    const el = document.createElement('div')
    el.className = 'blk-sql-read'
    el.tabIndex = 0
    el.dataset.ph = t('ui.code.clickToEdit')
    const body = document.createElement('div')
    body.className = 'blk-sql-body'
    const note = document.createElement('div')
    note.className = 'blk-sql-note ui-ellipsis'
    note.setAttribute('role', 'status')
    const actions = document.createElement('div')
    actions.className = 'blk-sql-actions'
    this.el = el
    this.actions = actions
    this.body = body
    this.note = note

    const port = opts.port
    this.filters = createSqlFilters({
      fieldOf: (name) => port?.fieldOf(name) ?? null,
      pick: (p) => port?.pick(p),
      changed: () => {
        this.stale = true
        this.sync('explicit')
      },
      onSave: (values) => {
        const cur = opts.spec()
        if (!cur) return
        const params = Object.fromEntries([...values].filter(([, v]) => v !== ''))
        const next: SqlQuerySpec = { kind: 'sql', sql: cur.sql, ...(Object.keys(params).length > 0 ? { params } : {}) }
        opts.saveSpec(next)
      },
    })
    this.ask = port
      ? createAskRow(opts.blockId(), {
          placeholder: t(opts.view()?.kind === 'chart' ? 'ui.ai.noteWriter.chartPlaceholder' : 'ui.sql.askPlaceholder'),
          note: t('ui.sql.askNote'),
          writer: port.writer,
          examples: [
            { label: t('ui.ask.exampleCount'), need: t('ui.ask.exampleCountNeed') },
            { label: t('ui.ask.exampleTrend'), need: t('ui.ask.exampleTrendNeed') },
          ],
          toggled: () => this.sync('follow'),
          run: (need, control, previous) => {
            const source = opts.spec()
            if (!source) return Promise.resolve({ ok: false, text: t('ui.sql.askEmpty') })
            const { view, viewKey } = this.viewSnapshot()
            const sourceSql = source.sql
            const blockId = opts.blockId()
            const current = (): boolean => opts.blockId() === blockId && opts.spec()?.sql === sourceSql
              && this.viewSnapshot().viewKey === viewKey
            return port.write(
              { need, code: previous ?? sourceSql, error: previous ? '' : sqlModelError(this.last) },
              {
                ...control,
                save: ({ sql, chart, preview }) => {
                  if (control.signal?.aborted || !current()) return { ok: false, text: t('ui.ask.changed') }
                  return {
                    ok: true,
                    draft: {
                      code: sql,
                      ...(preview ? { preview } : {}),
                      ...(chart ? { summary: chartDraftLabel(chart) } : {}),
                      current,
                      apply: () => {
                        if (!current()) return false
                        const now = opts.spec()
                        if (!now) return false
                        opts.saveSpec({ ...now, sql }, chart)
                      },
                    },
                  }
                },
              },
              { chart: view?.kind !== 'chart' ? false : sourceSql.trim() ? true : 'create' },
            )
          },
        })
      : null
    if (this.ask) this.ask.el.dataset.askKind = opts.view()?.kind === 'chart' ? 'chart' : 'sql'

    const act = (icon: string, label: string, run: (b: HTMLButtonElement) => void): HTMLButtonElement => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn blk-sql-act'
      b.setAttribute('aria-label', label)
      b.dataset.tip = label
      b.append(createIcon(icon))
      b.addEventListener('click', () => run(b))
      actions.append(b)
      return b
    }
    this.fix = document.createElement('button')
    this.fix.type = 'button'
    this.fix.className = 'blk-sql-fix'
    this.fix.textContent = t('ui.ask.fix')
    this.fix.hidden = true
    this.fix.addEventListener('click', () => this.ask?.start(''))
    actions.append(this.fix)
    if (this.ask) act('sparkles', t('ui.ask.open'), () => this.ask?.open())
    this.chartBtn = opts.openChartOptions
      ? act('sliders-horizontal', t('ui.sql.chartOptions'), (b) => opts.openChartOptions?.(b, this.chartInfo()))
      : null
    this.chartRepair = act('rotate-ccw', t('ui.sql.chartRepair'), () => {
      if (this.opts.view()?.kind !== 'chart') return
      this.opts.saveChart?.(this.chartInfo().auto)
    })
    this.chartRepair.hidden = true
    act('code', t('ui.sql.edit'), (b) => opts.openSource(b))

    el.append(...(this.ask ? [this.ask.el] : []), this.filters.el, this.body, note)

    const openRow = (target: EventTarget | null): boolean => {
      const id = target instanceof Element ? target.closest<HTMLElement>('tr[data-open]')?.dataset.open : undefined
      if (id === undefined || id === '') return false
      opts.openBlock(id)
      return true
    }
    body.addEventListener('click', (e) => {
      if (document.getSelection()?.isCollapsed === false) return
      if (openRow(e.target)) e.stopPropagation()
    })
    body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !openRow(e.target)) return
      e.preventDefault()
      e.stopPropagation()
    })

    this.watcher = new IntersectionObserver((entries) => {
      this.visible = entries.at(-1)?.isIntersecting ?? false
      this.sync(this.applied ? 'follow' : 'initial')
    })
    this.watcher.observe(el)
    this.unsubscribe = port?.onChange((change) => {
      if (this.runaway) return
      // 只动了自己（改标题等）：先对齐自己的源/视图；源没变就不重查
      if (isSelfOnlyChange(change, this.opts.blockId())) {
        this.update()
        return
      }
      this.stale = true
      this.sync('follow')
    })
    if (opts.spec()?.sql.trim() === '') this.ask?.show()
  }

  /** 宿主重画后对齐源与视图；源/参数变了才重建筛选与重跑，只换视图只重画结果 */
  update(): void {
    if (this.disposed) return
    const cur = this.opts.spec()
    if (!cur) {
      this.last = null
      this.applied = null
      this.sourceKey = ''
      this.pendingShown = false
      this.body.replaceChildren()
      this.note.textContent = ''
      this.opts.onState({ count: null, pending: false })
      return
    }
    const key = JSON.stringify([cur.sql, cur.params ?? {}])
    const changed = key !== this.sourceKey
    if (changed) {
      this.sourceKey = key
      this.filters.update(cur.sql, new Map(Object.entries(cur.params ?? {})))
      this.stale = true
    }
    this.sync(changed ? (this.applied ? 'explicit' : 'initial') : 'follow')
  }

  refresh(): void {
    this.runaway = false
    this.stale = true
    this.sync('explicit')
  }

  private chartInfo(): { schema: ResultSchema; auto: ChartConfig } {
    const reply = this.last?.status === 'ok' ? this.last : null
    const schema = resultSchemaOf(reply)
    return { schema, auto: autoChartConfigFromSchema(schema) }
  }

  private sync(reason: RunReason): void {
    if (this.disposed) return
    const cur = this.opts.spec()
    if (!cur) return
    const { view, viewKey } = this.viewSnapshot()
    if (this.chartBtn) this.chartBtn.hidden = (view?.kind ?? 'table') !== 'chart'
    if (this.last && this.applied && this.applied.viewKey !== viewKey) {
      this.paint(this.last, view)
      this.applied = { viewKey, replyKey: this.applied.replyKey }
    }
    if (cur.sql.trim() === '') {
      this.seq++
      this.last = null
      this.applied = null
      this.pendingShown = false
      this.body.replaceChildren()
      this.note.textContent = ''
      this.el.dataset.state = 'empty'
      this.deleteChart()
      this.opts.onState({ count: null, pending: false })
      return
    }
    if (!this.stale || !this.visible) {
      if (this.applied === null && !this.pendingShown) {
        this.opts.onState({ count: null, pending: true })
        this.pendingShown = true
      }
      return
    }
    this.stale = false
    this.beginRun(reason)
    const port = this.opts.port
    if (!port) {
      this.settle({ status: 'error', code: 'unavailable', detail: '' })
      return
    }
    const at = ++this.seq
    void port.run(cur.sql, this.opts.blockId(), this.filters.values()).then((reply) => {
      if (this.disposed || at !== this.seq) return
      this.runaway = reply.status === 'error' && reply.code === 'timeout'
      this.settle(reply)
    })
  }

  /** 视图配置快照：与回包签名一起决定「屏幕上已应用的」是否过期 */
  private viewSnapshot(): { view: ViewConfig | null; viewKey: string } {
    const view = this.opts.view()
    return {
      view,
      viewKey: JSON.stringify([view?.id ?? '', view?.kind ?? 'table', view?.chart ?? null]),
    }
  }

  /** 只有首次/显式运行才占 pending 反馈通道；后台跟随保持旧结果与条数 */
  private beginRun(reason: RunReason): void {
    if (reason === 'follow') return
    // 有旧结果时不覆盖 note：显式重跑若回包没变，paint 不会走，note 不能停在「正在查询」
    if (this.applied === null) this.note.textContent = t('ui.sql.running')
    if (!this.pendingShown) {
      this.opts.onState({ count: null, pending: true })
      this.pendingShown = true
    }
  }

  /** 运行结束统一归一：按已应用快照决定是否重画，并在必要时收掉待定态 */
  private settle(reply: SqlReply): void {
    this.last = reply
    const { view, viewKey } = this.viewSnapshot()
    const replyKey = sqlReplyKey(reply)
    const shouldPaint =
      this.applied === null || this.applied.viewKey !== viewKey || this.applied.replyKey !== replyKey
    if (shouldPaint) {
      this.paint(reply, view)
      this.applied = { viewKey, replyKey }
    }
    if (shouldPaint || this.pendingShown) {
      this.opts.onState({ count: reply.status === 'ok' ? sqlCountText(reply) : null, pending: false })
      this.pendingShown = false
    }
  }

  private deleteChart(): void {
    this.chart?.dispose()
    this.chart = null
  }

  private paint(reply: SqlReply, view: ViewConfig | null): void {
    this.el.dataset.state = reply.status
    delete this.el.dataset.face
    this.fix.hidden = true
    this.chartRepair.hidden = true
    this.note.title = ''
    if (reply.status === 'indexing') {
      this.deleteChart()
      this.body.replaceChildren()
      this.note.textContent = t('ui.sql.indexing')
      return
    }
    if (reply.status === 'error') {
      this.deleteChart()
      this.body.replaceChildren()
      const m = sqlErrorMessage(reply)
      this.note.textContent = t(m.id, m.params)
      this.note.title = this.note.textContent
      this.fix.hidden = !this.ask || reply.code === 'unavailable'
      return
    }
    this.note.textContent = ''
    if ((view?.kind ?? 'table') === 'chart') {
      const compiled = compileChartOption(view?.chart, reply)
      this.chart ??= createSqlChart({
        open: (id) => this.opts.openBlock(id),
        failed: () => {
          this.note.textContent = t('ui.sql.chartFailed')
        },
      })
      if (this.chart.el.parentElement !== this.body) this.body.replaceChildren(this.chart.el)
      this.el.dataset.face = 'chart'
      this.chart.paint(compiled.reply, compiled.option)
      if (compiled.problems.length > 0) {
        const text = compiled.problems.map((problem) => t(problem.id, problem.params)).join('; ')
        this.note.textContent = text
        this.note.title = text
        this.chartRepair.hidden = !this.opts.saveChart
      }
      return
    }
    this.deleteChart()
    this.el.dataset.face = paintSqlResult(this.body, reply as SqlRows)
  }


  dispose(): void {
    this.disposed = true
    this.seq++
    this.watcher.disconnect()
    this.unsubscribe?.()
    this.filters.dispose()
    this.ask?.dispose()
    this.deleteChart()
    this.actions.remove()
    this.el.remove()
  }
}

export type { SqlValues }
