/** **管理**：看全部卡片，按文件夹／标签／日期分组，整组勾选后一起处理。 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { rowsOfGroup, type CardGroup, type CardGroupBy } from '../../core/cards/groups.ts'
import { isDueToday } from '../../core/cards/schedule.ts'
import type { CardRow } from '../../core/cards/rows.ts'
import { journalDateLabel } from '../../core/identity/journal.ts'
import { CARD_ARROW } from '../../core/model/runs.ts'
import { createIcon, renderIcon } from '../../view/icons.ts'
import { dueText } from './card-text.ts'

export type CardFilter = 'all' | 'due' | 'fresh' | 'hard' | 'marked' | 'fix' | 'paused'
const FILTERS: readonly { id: CardFilter; label: MsgId }[] = [
  { id: 'all', label: 'ui.card.fAll' },
  { id: 'due', label: 'ui.card.fDue' },
  { id: 'fresh', label: 'ui.card.fFresh' },
  { id: 'hard', label: 'ui.card.fHard' },
  { id: 'marked', label: 'ui.card.fMarked' },
  { id: 'fix', label: 'ui.card.fFix' },
  { id: 'paused', label: 'ui.card.fPaused' },
]
/** 忘了这么多次还没记住：多半是卡写得不好，该改卡而不是硬背 */
const HARD_LAPSES = 4
/** 一组先画这么多行：上万张卡一次画完会卡住打开那一下 */
const PAGE = 200

export const GROUP_ICON: Readonly<Record<CardGroup['icon'], string>> = {
  folder: 'lucide:folder',
  doc: 'lucide:file-text',
  day: 'lucide:calendar',
  tag: 'lucide:hash',
  date: 'lucide:calendar',
}

export type CardBatch = 'review' | 'mark' | 'unmark' | 'pause' | 'resume' | 'restart'

export interface ManageDeps {
  /** 当前范围里的卡 */
  rows: () => readonly CardRow[]
  groups: (rows: readonly CardRow[], by: CardGroupBy) => CardGroup[]
  groupBy: () => CardGroupBy
  batch: (act: CardBatch, rows: readonly CardRow[]) => void
  open: (row: CardRow) => void
  now: () => number
}

function passes(r: CardRow, f: CardFilter, now: number): boolean {
  if (f === 'all') return true
  if (f === 'marked') return r.marked === true
  if (f === 'fix') return r.fix !== undefined
  if (f === 'paused') return r.paused === true
  if (f === 'hard') return (r.memory?.lapses ?? 0) >= HARD_LAPSES
  if (r.paused) return false
  return f === 'fresh' ? !r.memory : r.memory !== undefined && isDueToday(r.memory, now)
}

export class ManageView {
  readonly root = document.createElement('div')
  private readonly deps: ManageDeps
  private filter: CardFilter = 'all'
  private readonly folded = new Set<string>()
  private readonly picked = new Set<string>()
  private readonly full = new Set<string>()
  private readonly chips = document.createElement('div')
  private readonly list = document.createElement('div')
  private readonly bar = document.createElement('div')

  constructor(deps: ManageDeps) {
    this.deps = deps
    this.root.className = 'card-manage'
    this.root.tabIndex = -1
    this.chips.className = 'card-chips'
    this.list.className = 'card-list'
    this.bar.className = 'card-bar'
    this.root.append(this.chips, this.list, this.bar)
  }

  render(): void {
    const now = this.deps.now()
    const all = this.deps.rows()
    const alive = new Set(all.map((r) => r.id))
    for (const id of [...this.picked]) if (!alive.has(id)) this.picked.delete(id)
    this.chips.replaceChildren(
      ...FILTERS.map(({ id, label }) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'card-chip'
        b.setAttribute('aria-pressed', String(this.filter === id))
        b.textContent = t(label, { n: all.filter((r) => passes(r, id, now)).length })
        b.addEventListener('click', () => {
          this.filter = id
          this.render()
        })
        return b
      }),
    )
    const rows = all.filter((r) => passes(r, this.filter, now))
    const groups = this.deps.groups(rows, this.deps.groupBy())
    const top = this.list.scrollTop
    this.list.replaceChildren()
    if (rows.length === 0) {
      const p = document.createElement('p')
      p.className = 'card-hint'
      p.textContent = t(all.length === 0 ? 'ui.card.noneHint' : 'ui.card.noMatch')
      this.list.append(p)
    }
    const flat = this.deps.groupBy() === 'none'
    for (const g of groups) this.group(g, flat ? -1 : 0, '', now)
    this.list.scrollTop = top
    this.renderBar(all.filter((r) => this.picked.has(r.id)))
  }

  private group(g: CardGroup, depth: number, path: string, now: number): void {
    const key = `${path}/${g.key}`
    const mine = rowsOfGroup(g)
    if (depth >= 0) {
      const head = document.createElement('div')
      head.className = 'card-group'
      head.style.setProperty('--card-depth', String(depth))
      const fold = document.createElement('button')
      fold.type = 'button'
      fold.className = 'card-fold'
      const shut = this.folded.has(key)
      fold.setAttribute('aria-expanded', String(!shut))
      fold.append(createIcon(shut ? 'chevron-right' : 'chevron-down', 'sm'))
      const icon = document.createElement('span')
      icon.className = 'card-ico'
      renderIcon(icon, GROUP_ICON[g.icon], 'file-text', 'sm')
      const name = document.createElement('span')
      name.className = 'card-group-name ui-ellipsis'
      name.textContent = g.label
      const n = document.createElement('span')
      n.className = 'card-dim'
      n.textContent = t('ui.card.count', { n: mine.length })
      fold.append(icon, name, n)
      fold.addEventListener('click', () => {
        if (shut) this.folded.delete(key)
        else this.folded.add(key)
        this.render()
      })
      const due = mine.filter((r) => passes(r, 'due', now)).length
      const dueEl = document.createElement('span')
      dueEl.className = 'card-due'
      dueEl.textContent = due > 0 ? t('ui.card.dueCount', { n: due }) : ''
      head.append(this.check(mine), fold, dueEl)
      this.list.append(head)
      if (shut) return
    }
    for (const k of g.kids) this.group(k, depth + 1, key, now)
    const shown = this.full.has(key) ? g.rows : g.rows.slice(0, PAGE)
    for (const r of shown) this.row(r, depth + 1, now)
    if (shown.length < g.rows.length) {
      const more = document.createElement('button')
      more.type = 'button'
      more.className = 'card-more'
      more.textContent = t('ui.card.showRest', { n: g.rows.length - shown.length })
      more.addEventListener('click', () => {
        this.full.add(key)
        this.render()
      })
      this.list.append(more)
    }
  }

  private check(rows: readonly CardRow[]): HTMLInputElement {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'card-check'
    const n = rows.filter((r) => this.picked.has(r.id)).length
    box.checked = n > 0 && n === rows.length
    box.indeterminate = n > 0 && n < rows.length
    box.setAttribute('aria-label', t('ui.card.pick'))
    box.addEventListener('change', () => {
      for (const r of rows) {
        if (box.checked) this.picked.add(r.id)
        else this.picked.delete(r.id)
      }
      this.render()
    })
    return box
  }

  private row(r: CardRow, depth: number, now: number): void {
    const line = document.createElement('div')
    line.className = 'card-row'
    line.dataset.card = r.id
    line.style.setProperty('--card-depth', String(Math.max(0, depth)))
    if (r.paused) line.dataset.paused = '1'
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'card-open'
    if (r.day !== undefined) {
      const day = document.createElement('span')
      day.className = 'card-dim'
      day.textContent = journalDateLabel(r.day)
      open.append(day)
    }
    const front = document.createElement('span')
    front.className = 'card-name ui-ellipsis ui-ellipsis-grow'
    front.textContent = r.front
    const back = document.createElement('span')
    back.className = 'card-back'
    back.textContent = r.back === '' ? '' : `${CARD_ARROW.forward} ${r.back}`
    front.append(back)
    open.append(front)
    open.addEventListener('click', () => this.deps.open(r))
    if (r.fix !== undefined) {
      const why = document.createElement('span')
      why.className = 'card-flagged'
      why.textContent = r.fix === '' ? t('ui.card.fix') : t('ui.card.fixWhy', { why: r.fix })
      open.append(why)
    }
    const due = document.createElement('span')
    due.className = 'card-due-cell'
    due.textContent = dueText(r, now)
    const flag = document.createElement('button')
    flag.type = 'button'
    flag.className = 'card-flag'
    flag.setAttribute('aria-pressed', String(r.marked === true))
    flag.setAttribute('aria-label', t(r.marked ? 'ui.card.unmark' : 'ui.card.mark'))
    flag.append(createIcon('flag', 'sm'))
    flag.addEventListener('click', () => this.deps.batch(r.marked ? 'unmark' : 'mark', [r]))
    line.append(this.check([r]), open, due, flag)
    this.list.append(line)
  }

  private renderBar(rows: readonly CardRow[]): void {
    this.bar.hidden = rows.length === 0
    this.bar.replaceChildren()
    if (rows.length === 0) return
    const n = document.createElement('span')
    n.className = 'card-bar-n'
    n.textContent = t('ui.card.picked', { n: rows.length })
    this.bar.append(n)
    const act = (label: MsgId, a: CardBatch): void => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'card-tool'
      b.textContent = t(label)
      b.addEventListener('click', () => this.deps.batch(a, rows))
      this.bar.append(b)
    }
    act('ui.card.reviewThese', 'review')
    const marked = rows.every((r) => r.marked)
    act(marked ? 'ui.card.unmark' : 'ui.card.mark', marked ? 'unmark' : 'mark')
    const paused = rows.every((r) => r.paused)
    act(paused ? 'ui.card.resume' : 'ui.card.pause', paused ? 'resume' : 'pause')
    act('ui.card.restart', 'restart')
  }

  clearPicked(): void {
    this.picked.clear()
  }
}
