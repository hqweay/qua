/**
 * 查询结果**长什么样**：只由结果的形状与列名推出，不另存一份「显示成什么」。
 *
 * - 只有一行、每列都是数 ⇒ 一列一张数字卡片；其余画成表。
 * - 列名末尾括号里写单位：`笔记总数(篇)`；单位是 `%` 的当进度画，卡片里并进左边那张卡。
 * - 只有「名称＋数量」两列时，按最大值画占比条，数字照样在。
 *
 * 结果来自笔记正文，一律走 `textContent`：里面的标签只是字。
 */
import { SQL_ID_COLUMN, type SqlCell, type SqlReply } from '../../core/query/sql.ts'
import { resultSchemaOf } from '../../core/query/sql-schema.ts'

export type SqlRows = Extract<SqlReply, { status: 'ok' }>

export interface SqlColumn {
  label: string
  unit: string
  at: number
  numeric: boolean
}

export interface SqlCard {
  label: string
  unit: string
  value: SqlCell
  /** 0–100；没有就不画刻度 */
  percent: number | null
  /** 刻度自己的名字；空＝这张卡的大数字就是它 */
  percentLabel: string
}

const PERCENT = '%'

/**
 * 没起别名的列，列名就是表达式原文：`count(id)` 的括号不是单位。
 * 所以括号前必须是汉字这类字母或空格，且名字里只有字、数、空格。
 */
const UNIT = /^([\p{L}\p{N}_ -]*(?:[^\x00-\x7F]| ))[(（]([^()（）]{1,4})[)）]$/u

export function sqlColumnName(name: string): { label: string; unit: string } {
  const m = UNIT.exec(name)
  return m ? { label: m[1]!.trim(), unit: m[2]!.trim() } : { label: name, unit: '' }
}

/** 结果表怎么画（纯判据）：块 id 列收起来当地址；只有它一列时照画，不给一张空表 */
export function sqlTableOf(reply: SqlRows): { columns: SqlColumn[]; idAt: number } {
  const schema = resultSchemaOf(reply)
  const idAt = reply.columns.indexOf(SQL_ID_COLUMN)
  const columns = schema
    .map((column, at) => ({
      ...sqlColumnName(column.name),
      at,
      numeric: column.kind === 'numeric',
    }))
    .filter((c) => c.at !== idAt || reply.columns.length === 1)
  return { columns, idAt }
}

/** 数字卡片；不是「一行全是数」就返回 null，照表画 */
export function sqlCardsOf(reply: SqlRows): SqlCard[] | null {
  const row = reply.rows[0]
  if (!row || reply.rows.length !== 1 || reply.total !== 1 || reply.columns.includes(SQL_ID_COLUMN)) return null
  if (row.some((v) => typeof v === 'string') || row.every((v) => v === null)) return null
  const cards: SqlCard[] = []
  reply.columns.forEach((name, at) => {
    const { label, unit } = sqlColumnName(name)
    const value = row[at] ?? null
    if (unit !== PERCENT) {
      cards.push({ label, unit, value, percent: null, percentLabel: '' })
      return
    }
    const percent = typeof value === 'number' ? value : null
    const left = cards.at(-1)
    if (left && left.percentLabel === '' && left.unit !== PERCENT) {
      left.percent = percent
      left.percentLabel = label
    } else cards.push({ label, unit, value, percent, percentLabel: '' })
  })
  return cards
}

/** 这一列每格画多长的条（0–1）；null＝不画 */
export function sqlBarsOf(reply: SqlRows, columns: readonly SqlColumn[], column: SqlColumn): ((v: SqlCell) => number) | null {
  if (!column.numeric) return null
  const share = (whole: number) => (v: SqlCell): number =>
    typeof v === 'number' ? Math.min(1, Math.max(0, v / whole)) : 0
  if (column.unit === PERCENT) return share(100)
  const ranking = columns.length === 2 && reply.columns.length === 2 && columns[1] === column && !columns[0]!.numeric
  if (!ranking || reply.rows.length < 2) return null
  const values = reply.rows.map((r) => r[column.at] as number | null).filter((v) => v !== null)
  const max = Math.max(...values)
  return Math.min(...values) >= 0 && max > 0 ? share(max) : null
}

const NONE = '–'
const STAMP = /^(\d{4}-\d\d-\d\d \d\d:\d\d):\d\d$/

/** 除不尽的小数收短；小于 1 的按有效位收，不把 0.004 说成 0 */
const shorten = (v: number): number =>
  Number.isInteger(v) ? v : Number(Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(3))

/** 表格里的一格：时间到分钟，小数收短 */
export function sqlCellText(v: SqlCell): string {
  if (v === null) return NONE
  return typeof v === 'number' ? String(shorten(v)) : v.replace(STAMP, '$1')
}

const el = (tag: string, cls: string, text = ''): HTMLElement => {
  const x = document.createElement(tag)
  x.className = cls
  x.textContent = text
  return x
}

/** 数字旁边已经写着数，条只是给眼睛看的：读屏跳过 */
function meter(cls: string, fraction: number): HTMLElement {
  const track = el('span', cls)
  track.setAttribute('aria-hidden', 'true')
  const fill = el('span', 'blk-sql-fill')
  fill.style.setProperty('--fill', CSS.percent(Math.min(1, Math.max(0, fraction)) * 100).toString())
  track.append(fill)
  return track
}

function cardEl(card: SqlCard): HTMLElement {
  const box = el('div', 'blk-sql-card')
  const value = el('div', 'blk-sql-value', typeof card.value === 'number' ? shorten(card.value).toLocaleString() : NONE)
  if (card.unit !== '') value.append(el('span', 'blk-sql-unit', card.unit))
  box.append(el('div', 'blk-sql-label', card.label), value)
  if (card.percentLabel !== '') {
    const text = card.percent === null ? NONE : `${shorten(card.percent)}${PERCENT}`
    box.append(el('div', 'blk-sql-sub', `${card.percentLabel} ${text}`))
  }
  if (card.percent !== null) box.append(meter('blk-sql-ticks', card.percent / 100))
  return box
}

function tableEl(reply: SqlRows, linkRows: boolean): HTMLElement {
  const { columns, idAt } = sqlTableOf(reply)
  const table = document.createElement('table')
  const head = table.createTHead().insertRow()
  const drawn = columns.map((c) => ({ ...c, bar: sqlBarsOf(reply, columns, c) }))
  for (const c of drawn) {
    const th = document.createElement('th')
    th.scope = 'col'
    th.textContent = c.unit === '' ? c.label : `${c.label} (${c.unit})`
    if (c.numeric) th.dataset.num = '1'
    head.append(th)
  }
  const rows = table.createTBody()
  for (const r of reply.rows) {
    const tr = rows.insertRow()
    const id = idAt < 0 ? null : r[idAt]
    if (linkRows && typeof id === 'string') {
      tr.dataset.open = id
      tr.tabIndex = 0
    }
    for (const c of drawn) {
      const v = r[c.at] ?? null
      const td = tr.insertCell()
      const text = sqlCellText(v)
      if (v !== null && text !== String(v)) td.dataset.tip = String(v)
      if (typeof v === 'string' && STAMP.test(v)) td.dataset.time = '1'
      if (c.numeric) td.dataset.num = '1'
      if (c.bar === null) td.textContent = text
      else {
        const cell = el('span', 'blk-sql-share')
        cell.append(meter('blk-sql-bar', c.bar(v)), el('span', 'blk-sql-n', text))
        td.append(cell)
      }
    }
  }
  return table
}

/** 画出结果；返回画成了哪一种，样式按它分 */
export function paintSqlResult(body: HTMLElement, reply: SqlRows, linkRows = true): 'cards' | 'table' | 'none' {
  if (reply.rows.length === 0) {
    body.replaceChildren()
    return 'none'
  }
  const cards = sqlCardsOf(reply)
  if (cards) {
    const grid = el('div', 'blk-sql-cards')
    grid.append(...cards.map(cardEl))
    body.replaceChildren(grid)
    return 'cards'
  }
  body.replaceChildren(tableEl(reply, linkRows))
  return 'table'
}
