/**
 * **这一行的卡**：有哪几张、哪几处合成一张、换个问法再出一道。
 *
 * 开在那一行旁边，用完就收；不占侧栏。改动都是普通编辑，写完由装配层叫重画。
 */
import type { Ask } from '../../core/cards/asks.ts'
import type { Card, CardKind } from '../../core/cards/card.ts'
import type { QuizRest } from '../../core/cards/masks.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'

/** 小窗此刻要画的全部东西 */
export interface PanelView {
  cards: readonly { card: Card; text: string; parts: number }[]
  asks: readonly Ask[]
  /** 答案是一串分点：整串一张，还是一条一张；不是一串就没有 */
  each: boolean | null
  rest: QuizRest
  image: boolean
  masked: boolean
}

export interface PanelDeps {
  view: () => PanelView | null
  merge: (ids: readonly string[]) => void
  split: (id: string) => void
  unmakeArrow: () => void
  ask: (id: string | null, q: string) => void
  setEach: (on: boolean) => void
  setRest: (rest: QuizRest) => void
  masks: () => void
  note: () => void
}

const KIND: Readonly<Record<CardKind, MsgId>> = {
  forward: 'ui.card.kForward',
  back: 'ui.card.kBack',
  cloze: 'cmd.card.cloze',
  mask: 'ui.card.kMask',
  item: 'ui.card.kItem',
  ask: 'ui.card.kAsk',
}

export class CardPanel {
  private readonly picked = new Set<string>()
  private more = false

  constructor(
    private readonly host: HTMLElement,
    private readonly deps: PanelDeps,
  ) {
    host.classList.add('card-panel')
    this.render()
  }

  focusAsk(): void {
    this.host.querySelector<HTMLInputElement>('.card-panel-new input')?.focus({ preventScroll: true })
  }

  render(): void {
    const v = this.deps.view()
    this.host.replaceChildren()
    if (!v) return
    const clozes = v.cards.filter((c) => c.card.kind === 'cloze')
    for (const id of [...this.picked]) if (!clozes.some((c) => c.card.id === id)) this.picked.delete(id)
    if (v.cards.length === 0) this.host.append(this.el('p', 'card-dim', t('ui.card.noneHere')))
    for (const c of v.cards) if (c.card.kind !== 'ask') this.host.append(this.line(c, clozes.length > 1 ? clozes.indexOf(c) + 1 : 0))
    if (clozes.length > 1) {
      const n = this.picked.size
      const b = this.button('card-tool card-link', n > 1 ? t('ui.card.mergeN', { n }) : t('ui.card.mergeHint'), () => {
        const ids = [...this.picked]
        this.picked.clear()
        this.deps.merge(ids)
      })
      b.disabled = n < 2
      this.host.append(b)
    }
    if (v.each !== null) {
      this.host.append(this.choice(t('ui.card.list'), [[false, 'ui.card.listWhole'], [true, 'ui.card.listEach']], v.each, this.deps.setEach))
    }
    for (const a of v.asks) this.host.append(this.askLine(a))
    this.host.append(this.askLine(null))
    const acts = this.el('div', 'card-panel-acts')
    if (v.cards.some(({ card }) => card.kind === 'forward' || card.kind === 'back' || card.kind === 'item')) {
      acts.append(this.button('card-tool', t('ui.card.unmakeArrow'), this.deps.unmakeArrow))
    }
    if (v.image) acts.append(this.button('card-tool', t(v.masked ? 'ui.mask.edit' : 'cmd.card.masks'), this.deps.masks))
    acts.append(this.button('card-tool', t('menu.label.writeNote'), this.deps.note))
    const many = v.cards.filter((c) => c.card.kind === 'cloze' || c.card.kind === 'item' || c.card.kind === 'mask').length > 1
    if (many) {
      const b = this.button('card-tool', t('ui.card.panelMore'), () => {
        this.more = !this.more
        this.render()
      })
      b.setAttribute('aria-expanded', String(this.more))
      acts.append(b)
    }
    this.host.append(acts)
    if (many && this.more) {
      this.host.append(this.choice(t('ui.card.rest2'), [['hide', 'ui.settings.restHide'], ['show', 'ui.settings.restShow']], v.rest, this.deps.setRest))
    }
  }

  /** @param no 正文里标的编号；这一行只有一处挖空就没有编号，也没得合 */
  private line(c: PanelView['cards'][number], no: number): HTMLElement {
    const { card } = c
    const pickable = no > 0
    const row = this.el(card.kind === 'cloze' && pickable ? 'label' : 'div', 'card-panel-row')
    row.dataset.card = card.id
    if (card.kind === 'cloze' && pickable) {
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.className = 'card-check'
      box.checked = this.picked.has(card.id)
      box.addEventListener('change', () => {
        if (box.checked) this.picked.add(card.id)
        else this.picked.delete(card.id)
        this.render()
        this.host.querySelector<HTMLInputElement>(`[data-card="${CSS.escape(card.id)}"] .card-check`)?.focus({ preventScroll: true })
      })
      row.append(box)
    }
    row.append(this.el('span', 'card-dim', card.kind === 'cloze' && pickable ? `${t(KIND.cloze)} ${no}` : t(KIND[card.kind])), this.el('span', 'card-panel-text', c.text))
    if (c.parts > 1) row.append(this.button('card-tool', t('ui.card.split'), () => this.deps.split(card.id)))
    return row
  }

  /** 一道题就是一格输入：改字就是改题，删空就是不要了 */
  private askLine(a: Ask | null): HTMLElement {
    const form = this.el('form', a ? 'card-panel-row' : 'card-panel-row card-panel-new') as HTMLFormElement
    const input = document.createElement('input')
    input.className = 'ui-field'
    input.value = a?.q ?? ''
    input.placeholder = t('ui.card.askHint')
    input.setAttribute('aria-label', t('ui.card.kAsk'))
    if (a) input.addEventListener('change', () => this.deps.ask(a.id, input.value))
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      if (a) {
        input.blur()
        return
      }
      if (input.value.trim() === '') return
      this.deps.ask(null, input.value)
      this.focusAsk()
    })
    form.append(input)
    if (a) form.append(this.button('card-tool', t('ui.mask.delete'), () => this.deps.ask(a.id, '')))
    else {
      const add = document.createElement('button')
      add.className = 'card-tool card-link'
      add.textContent = t('ui.card.askAdd')
      form.append(add)
    }
    return form
  }

  private choice<T>(label: string, opts: readonly (readonly [T, MsgId])[], now: T, pick: (v: T) => void): HTMLElement {
    const row = this.el('div', 'card-panel-choice', label)
    const seg = this.el('div', 'card-seg')
    for (const [v, name] of opts) {
      const b = this.button('', t(name), () => pick(v))
      b.setAttribute('aria-pressed', String(v === now))
      seg.append(b)
    }
    row.append(seg)
    return row
  }

  private el(tag: string, cls: string, text?: string): HTMLElement {
    const n = document.createElement(tag)
    n.className = cls
    if (text !== undefined) n.textContent = text
    return n
  }

  private button(cls: string, label: string, run: () => void): HTMLButtonElement {
    const b = this.el('button', cls, label) as HTMLButtonElement
    b.type = 'button'
    b.addEventListener('click', run)
    return b
  }
}
