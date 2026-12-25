/**
 * SQL 查询块的**读态投影**：`_lang='qua-sql'` 的源 → 结果表。
 *
 * 源是事实、结果是投影：每次现算，不落库。查询怎么跑、点一行去哪都由装配层注入
 * （`SqlPort`），这里只管画和「什么时候该重跑」：看得见才跑，库变了先记着，滚回来再补。
 */
import { t } from '../../../core/infra/msg.ts'
import { codeTextOf, type Block } from '../../../core/index.ts'
import { SQL_ID_COLUMN, sqlErrorMessage, type SqlCell, type SqlReply } from '../../../core/query/sql.ts'
import { createIcon } from '../../icons.ts'
import { paintEmptyBody, type CodeProjection } from './code-text.ts'

export interface SqlPort {
  run(sql: string, blockId: string): Promise<SqlReply>
  /** 点一行：打开那一块 */
  open(blockId: string): void
  /** 库内容变了（已去抖）；返回退订 */
  onChange(listener: () => void): () => void
}

/** 结果表怎么画（纯判据）：块 id 列收起来当地址；只有它一列时照画，不给一张空表 */
export function sqlTableOf(reply: Extract<SqlReply, { status: 'ok' }>): {
  columns: { name: string; at: number; numeric: boolean }[]
  idAt: number
} {
  const idAt = reply.columns.indexOf(SQL_ID_COLUMN)
  const columns = reply.columns
    .map((name, at) => ({
      name,
      at,
      numeric: reply.rows.some((r) => r[at] !== null) && reply.rows.every((r) => r[at] === null || typeof r[at] === 'number'),
    }))
    .filter((c) => c.at !== idAt || reply.columns.length === 1)
  return { columns, idAt }
}

/** 计数那一句：没画全就把总数一起说，不让人把一部分当成全部 */
export function sqlCountText(reply: Extract<SqlReply, { status: 'ok' }>): string {
  const shown = reply.rows.length
  if (!reply.exact) return t('ui.sql.countOver', { shown, total: reply.total })
  if (shown < reply.total) return t('ui.sql.countPart', { shown, total: reply.total })
  return t('ui.sql.count', { total: reply.total })
}

const cellText = (v: SqlCell): string => (v === null ? '–' : String(v))

export function mountSqlProjection(
  block: Block,
  opts: { port?: SqlPort; onEdit?: () => void },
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
  let disposed = false
  let visible = false
  /** 画面落后于库或源：看得见时才补跑 */
  let stale = true
  /** 并发返回按序号丢弃：改源后的旧结果不落画面 */
  let seq = 0
  let painted = ''
  /** 上次是超时被掐的：库再怎么变也不自动重跑，否则每打几个字就白占满一次时限 */
  let runaway = false

  const button = (icon: string, label: string, act: () => void): void => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn blk-sql-act'
    b.setAttribute('aria-label', label)
    b.dataset.tip = label
    b.append(createIcon(icon))
    b.addEventListener('click', act)
    foot.append(b)
  }
  button('refresh-cw', t('ui.sql.refresh'), () => {
    stale = true
    sync()
  })
  if (opts.onEdit) button('code', t('ui.sql.edit'), opts.onEdit)

  const paint = (reply: SqlReply): void => {
    // 结果没变就不动 DOM：滚动位置与选中的字都留着
    const key = JSON.stringify(reply)
    if (key === painted) return
    painted = key
    el.dataset.state = reply.status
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
    if (reply.rows.length === 0) {
      body.replaceChildren()
      return
    }
    const { columns, idAt } = sqlTableOf(reply)
    const table = document.createElement('table')
    const head = table.createTHead().insertRow()
    for (const c of columns) {
      const th = document.createElement('th')
      th.scope = 'col'
      th.textContent = c.name
      if (c.numeric) th.dataset.num = '1'
      head.append(th)
    }
    const rows = table.createTBody()
    for (const r of reply.rows) {
      const tr = rows.insertRow()
      const id = idAt < 0 ? null : r[idAt]
      if (typeof id === 'string') {
        tr.dataset.open = id
        tr.tabIndex = 0
      }
      for (const c of columns) {
        const td = tr.insertCell()
        td.textContent = cellText(r[c.at] ?? null)
        if (c.numeric) td.dataset.num = '1'
      }
    }
    body.replaceChildren(table)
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
    if (!body.isConnected) el.replaceChildren(body, foot)
    if (!opts.port) {
      paint({ status: 'error', code: 'unavailable', detail: '' })
      return
    }
    const at = ++seq
    if (painted === '') note.textContent = t('ui.sql.running')
    void opts.port.run(source, block.id).then((reply) => {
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
  el.append(body, foot)

  return {
    el,
    ownsClicks: () => source.trim() !== '',
    update(next) {
      const text = codeTextOf(next)
      if (text === source) return
      source = text
      stale = true
      sync()
    },
    dispose() {
      disposed = true
      watcher.disconnect()
      unsubscribe?.()
      el.remove()
    },
  }
}
