/**
 * SQL 查询块的**读态投影**：`_lang='qua-sql'` 的源 → 结果表。
 *
 * 源是事实、结果是投影：每次现算，不落库。查询怎么跑、点一行去哪都由装配层注入
 * （`SqlPort`），这里只管「什么时候该重跑」：看得见才跑，库变了先记着，滚回来再补。
 * 结果长什么样在 `sql-result.ts`，图表在 `sql-chart.ts`，筛选控件在 `sql-filters.ts`。
 */
import { t } from '../../../core/infra/msg.ts'
import { codeTextOf, type Block } from '../../../core/index.ts'
import { readChartOption } from '../../../core/query/sql-chart.ts'
import type { SqlField } from '../../../core/query/sql-controls.ts'
import { splitSqlSource, withSqlDefaults } from '../../../core/query/sql-source.ts'
import { sqlErrorMessage, type SqlReply, type SqlValues } from '../../../core/query/sql.ts'
import { createIcon } from '../../icons.ts'
import { paintEmptyBody, type CodeProjection } from './code-text.ts'
import { createSqlChart, type SqlChart } from './sql-chart.ts'
import { createSqlFilters, type SqlPick } from './sql-filters.ts'
import { paintSqlResult, type SqlRows } from './sql-result.ts'

export interface SqlPort {
  run(sql: string, blockId: string, values: SqlValues): Promise<SqlReply>
  /** 叫这个名字的字段；没有、或不止一个 ⇒ null */
  fieldOf(name: string): SqlField | null
  /** 开候选菜单或日期浮层 */
  pick(p: SqlPick): void
  /** 点一行：打开那一块 */
  open(blockId: string): void
  /** 库内容变了（已去抖）；返回退订 */
  onChange(listener: () => void): () => void
}

/** 计数那一句：没画全就把总数一起说，不让人把一部分当成全部 */
export function sqlCountText(reply: SqlRows): string {
  const shown = reply.rows.length
  if (!reply.exact) return t('ui.sql.countOver', { shown, total: reply.total })
  if (shown < reply.total) return t('ui.sql.countPart', { shown, total: reply.total })
  return t('ui.sql.count', { total: reply.total })
}

export function mountSqlProjection(
  block: Block,
  opts: { port?: SqlPort; onEdit?: () => void; onSave?: (code: string) => void },
): CodeProjection {
  const el = document.createElement('div')
  el.className = 'blk-sql-read'
  el.tabIndex = 0
  el.dataset.ph = t('ui.code.clickToEdit')
  const body = document.createElement('div')
  body.className = 'blk-sql-body'
  const foot = document.createElement('div')
  foot.className = 'blk-sql-foot'
  const note = document.createElement('span')
  note.className = 'blk-sql-note ui-ellipsis ui-ellipsis-grow'
  note.setAttribute('role', 'status')
  foot.append(note)

  let source = codeTextOf(block)
  let parts = splitSqlSource(source)
  let chart: SqlChart | null = null
  /** 有图表时临时改看表格；只在这一屏有效 */
  let asTable = false
  let last: SqlReply | null = null
  let disposed = false
  let visible = false
  /** 画面落后于库或源：看得见时才补跑 */
  let stale = true
  /** 并发返回按序号丢弃：改源后的旧结果不落画面 */
  let seq = 0
  let painted = ''
  /** 上次是超时被掐的：库再怎么变也不自动重跑，否则每打几个字就白占满一次时限 */
  let runaway = false

  const filters = createSqlFilters({
    fieldOf: (name) => opts.port?.fieldOf(name) ?? null,
    pick: (p) => opts.port?.pick(p),
    changed: () => {
      stale = true
      sync()
    },
    ...(opts.onSave ? { onSave: (values) => opts.onSave?.(withSqlDefaults(source, values)) } : {}),
  })
  filters.update(parts)

  const button = (icon: string, label: string, act: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn blk-sql-act'
    b.setAttribute('aria-label', label)
    b.dataset.tip = label
    b.append(createIcon(icon))
    b.addEventListener('click', act)
    foot.append(b)
    return b
  }
  const swap = button('table', t('ui.sql.asTable'), () => {
    asTable = !asTable
    if (last) paint(last)
  })
  button('refresh-cw', t('ui.sql.refresh'), () => {
    stale = true
    sync()
  })
  if (opts.onEdit) button('code', t('ui.sql.edit'), opts.onEdit)

  const paint = (reply: SqlReply): void => {
    // 结果没变就不动 DOM：滚动位置与选中的字都留着
    last = reply
    const key = JSON.stringify([reply, parts.chart, asTable])
    if (key === painted) return
    painted = key
    el.dataset.state = reply.status
    delete el.dataset.face
    swap.hidden = true
    const read = parts.chart !== null && reply.status === 'ok' && reply.rows.length > 0 ? readChartOption(parts.chart) : null
    if (!read?.ok || asTable) {
      chart?.dispose()
      chart = null
    }
    if (reply.status === 'indexing') {
      body.replaceChildren()
      note.textContent = t('ui.sql.indexing')
      return
    }
    if (reply.status === 'error') {
      const m = sqlErrorMessage(reply)
      body.replaceChildren()
      note.textContent = t(m.id, m.params)
      return
    }
    note.textContent = sqlCountText(reply)
    if (read?.ok) {
      swap.hidden = false
      const label = t(asTable ? 'ui.sql.asChart' : 'ui.sql.asTable')
      swap.setAttribute('aria-label', label)
      swap.dataset.tip = label
      swap.replaceChildren(createIcon(asTable ? 'chart-column' : 'table'))
      if (!asTable) {
        chart ??= createSqlChart({
          open: (id) => opts.port?.open(id),
          failed: () => {
            note.textContent = t('ui.sql.chartFailed')
          },
        })
        if (chart.el.parentElement !== body) body.replaceChildren(chart.el)
        el.dataset.face = 'chart'
        chart.paint(reply, read.option)
        return
      }
    }
    // 图画不出来就先给表格：数是对的，只是配置要改
    el.dataset.face = paintSqlResult(body, reply)
    if (read && !read.ok) {
      el.dataset.state = 'error'
      note.textContent = t(read.id, read.params)
    }
  }

  const sync = (): void => {
    if (disposed || !stale || !visible) return
    stale = false
    paintEmptyBody(el, source.trim() === '')
    if (source.trim() === '') {
      seq++
      painted = ''
      el.replaceChildren()
      return
    }
    if (!body.isConnected) el.replaceChildren(filters.el, body, foot)
    if (!opts.port) {
      paint({ status: 'error', code: 'unavailable', detail: '' })
      return
    }
    const at = ++seq
    if (painted === '') note.textContent = t('ui.sql.running')
    void opts.port.run(parts.sql, block.id, filters.values()).then((reply) => {
      if (disposed || at !== seq) return
      runaway = reply.status === 'error' && reply.code === 'timeout'
      paint(reply)
    })
  }

  const openRow = (target: EventTarget | null): boolean => {
    const id = target instanceof Element ? target.closest<HTMLElement>('tr[data-open]')?.dataset.open : undefined
    if (id === undefined || !opts.port) return false
    opts.port.open(id)
    return true
  }
  // 拖选文字不算点击：松手时有选区就不跳走
  body.addEventListener('click', (e) => {
    if (document.getSelection()?.isCollapsed === false) return
    if (openRow(e.target)) e.stopPropagation()
  })
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !openRow(e.target)) return
    e.preventDefault()
    e.stopPropagation()
  })

  const unsubscribe = opts.port?.onChange(() => {
    if (runaway) return
    stale = true
    sync()
  })
  const watcher = new IntersectionObserver((entries) => {
    visible = entries.at(-1)?.isIntersecting ?? false
    sync()
  })
  watcher.observe(el)
  el.append(filters.el, body, foot)

  return {
    el,
    ownsClicks: () => source.trim() !== '',
    update(next) {
      const text = codeTextOf(next)
      if (text === source) return
      source = text
      parts = splitSqlSource(source)
      filters.update(parts)
      stale = true
      sync()
    },
    dispose() {
      disposed = true
      watcher.disconnect()
      unsubscribe?.()
      filters.dispose()
      chart?.dispose()
      el.remove()
    },
  }
}
