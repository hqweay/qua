/**
 * **复习**：一次一张。画什么全由会话状态决定，这里不存第二份「看没看答案」。
 *
 * 悬浮窗与页签共用同一台：换地方只是把根节点搬过去，进度不丢。
 */
import { t } from '../../core/infra/msg.ts'
import type { Block } from '../../core/model/model.ts'
import { walkForest } from '../../core/model/walk.ts'
import { answersBelow, type Card } from '../../core/cards/card.ts'
import type { CardSwitch, RecallGrade } from '../../core/cards/record.ts'
import { masksOf, type QuizRest } from '../../core/cards/masks.ts'
import { questionRunsOf, type CardRow } from '../../core/cards/rows.ts'
import { remaining, type Session } from '../../core/cards/session.ts'
import { CARD_ARROW, clozeOf, isBlankContent, type Run } from '../../core/model/runs.ts'
import { createIcon } from '../../view/icons.ts'
import { maskEl } from '../../view/mask-layer.ts'

/** 眼前这张卡：正文已经装好才有 */
export interface ShownCard {
  card: Card
  row: CardRow
  /** 上级文档一路下来的名字 */
  path: readonly string[]
  /** 直接挂在哪一行下面；就在文档最外层则没有 */
  above: string | null
  /** 写在这一块上的备注 */
  notes: readonly Block[]
  /** 顺序复习里还没到期的卡：只看不评，免得把排期打乱 */
  browse: boolean
}

export type CardEditHandle = (() => void) & { flush: () => void; focus: () => void }

export interface ReviewDeps {
  session: () => Session | null
  card: () => ShownCard | null
  /** 四个评分各隔多久 */
  gaps: () => readonly [string, string, string, string]
  reveal: () => void
  more: (total: number) => void
  grade: (g: RecallGrade) => void
  skip: () => void
  undo: () => void
  toggle: (flag: CardSwitch) => void
  /** 眼前这张标成待改（带一句哪里不对）；`null` ＝ 不用改了 */
  setFix: (why: string | null) => void
  /** 这个范围里还没改的卡 */
  fixes: () => readonly CardRow[]
  clearFix: (row: CardRow) => void
  drawNoteRefs: (id: string, into: HTMLElement, opened: boolean, remember: (open: boolean) => void) => () => void
  addNote: () => string | null
  /** 备注跟着答案出来，还是按了才看 */
  notesWithAnswer: () => boolean
  /** 考这一处时另外几处怎么办（这一块自己定的，或设置里的） */
  rest: (card: Card) => QuizRest
  imageOf: (b: Block) => string | null
  editMasks: (blockId: string) => void
  openSource: () => void
  /** 这个范围里一共有几张卡（空态要分清「没有卡」和「都复习完了」） */
  total: () => number
  afterEdit: () => void
  nextDue: () => string | null
  dueReady: () => boolean
  startDue: () => void
  startOrder: () => void
  close: () => void
  drawRuns: (block: Block, runs: readonly Run[], into: HTMLElement) => void
  /** 画一整块（含下级）；返回回收函数 */
  drawBlock: (block: Block, into: HTMLElement) => () => void
  /** 就地编辑这一块；返回收尾函数 */
  editBlock: (blockId: string, into: HTMLElement, focus?: boolean) => CardEditHandle
  /** 引用的原文：先装载再给块；没有就 null */
  loadRef: (id: string) => Promise<Block | null>
  labelOf: (b: Block) => string
  openBlock: (id: string) => void
}

const GRADES: readonly { g: RecallGrade; label: 'ui.card.g1' | 'ui.card.g2' | 'ui.card.g3' | 'ui.card.g4'; key: string }[] = [
  { g: 1, label: 'ui.card.g1', key: '1' },
  { g: 2, label: 'ui.card.g2', key: '2' },
  { g: 3, label: 'ui.card.g3', key: '3' },
  { g: 4, label: 'ui.card.g4', key: '4' },
]

function el(tag: string, cls: string, text?: string): HTMLElement {
  const n = document.createElement(tag)
  n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}

function button(cls: string, label: string, key: string | null, run: () => void): HTMLButtonElement {
  const b = el('button', cls) as HTMLButtonElement
  b.type = 'button'
  b.append(el('span', 'card-btn-label', label))
  if (key) b.append(el('kbd', 'card-key', key))
  b.addEventListener('click', run)
  return b
}

export class ReviewView {
  readonly root = el('div', 'card-review')
  private readonly deps: ReviewDeps
  private readonly scroller = el('div', 'card-scroll')
  private readonly foot = el('div', 'card-foot')
  private bag: (() => void)[] = []
  private editing: (() => void) | null = null
  /** 展开着的引用原文 */
  private opened = new Map<string, HTMLElement>()
  private noteRefsClosed = new Set<string>()
  private live = new Map<string, CardEditHandle>()
  private notesOverride = false
  /** 这张卡上临时打开的两样；翻到下一张自动作废 */
  private extra: { card: string; notes: boolean; why: boolean; rest: QuizRest | null } = { card: '', notes: false, why: false, rest: null }

  constructor(deps: ReviewDeps) {
    this.deps = deps
    this.root.tabIndex = -1
    this.root.append(this.scroller, this.foot)
    this.scroller.addEventListener('click', (e) => {
      this.onRefClick(e)
      const at = e.target instanceof Element ? e.target : null
      const face = this.deps.session()?.face
      if (face?.t === 'answer' && face.shown === null && at?.closest('.card-front, .card-block') && !at.closest('.card-live-edit, .card-notes, .card-ref, button, a, [data-ref-to]')) this.startEdit()
    })
    this.scroller.addEventListener('dblclick', (e) => {
      const at = e.target instanceof Element ? e.target : null
      if (at?.closest('.card-front') && !at.closest('.card-live-edit,button,a,[data-ref-to]')) this.startEdit()
    })
  }

  /** 手上有正在打的字：不重画，Esc 先归它 */
  get isEditing(): boolean {
    return this.editing !== null || this.whyInput() !== null || this.liveFocused
  }

  private get liveFocused(): boolean {
    const at = document.activeElement
    return at instanceof HTMLElement && this.root.contains(at) && at.closest('.card-live-edit') !== null
  }

  private flushLive(): void {
    for (const edit of this.live.values()) edit.flush()
  }

  private whyInput(): HTMLInputElement | null {
    return this.foot.querySelector<HTMLInputElement>('.card-why input')
  }

  dispose(): void {
    this.clear()
  }

  private clear(): void {
    this.editing?.()
    this.editing = null
    for (const off of this.bag) off()
    this.bag = []
    this.live.clear()
    this.opened.clear()
  }

  /** 按会话此刻的状态重画 */
  render(): void {
    const s = this.deps.session()
    const shown = this.deps.card()
    this.clear()
    this.scroller.replaceChildren()
    this.foot.replaceChildren()
    this.root.dataset.face = s?.face.t ?? 'loading'
    if (!s) return
    if (s.face.t === 'done') {
      this.renderDone(s)
      return
    }
    if (!shown) {
      this.scroller.append(el('p', 'card-hint', t('ui.card.loading')))
      return
    }
    if (this.extra.card !== shown.card.id) {
      this.extra = { card: shown.card.id, notes: false, why: false, rest: null }
      this.noteRefsClosed.clear()
      this.notesOverride = false
    }
    const box = el('div', 'card-body')
    const head = el('div', 'card-path', shown.path.join(' › '))
    head.append(el('span', 'card-left', t('ui.card.left', { n: remaining(s) })))
    if (shown.row.marked) {
      const flag = el('span', 'card-flagged')
      flag.append(createIcon('flag', 'sm'))
      head.append(flag)
    }
    if (shown.row.fix !== undefined) head.append(el('span', 'card-flagged', shown.row.fix === '' ? t('ui.card.fix') : t('ui.card.fixWhy', { why: shown.row.fix })))
    box.append(head)
    if (shown.above !== null) box.append(el('div', 'card-above', shown.above))
    const answer = s.face.t === 'answer'
    this.scroller.append(box)
    const live = s.face.t === 'answer' && s.face.shown === null && this.canLiveEdit(shown.card)
    if (live) this.renderLiveAnswer(box, shown.card)
    else this.renderQuestion(box, shown, answer)
    const units = answer && !live ? this.renderAnswer(box, shown, s.face.t === 'answer' ? s.face.shown : null) : 0
    if (this.notesOpen(shown, answer)) this.renderNotes(box, shown)
    this.scroller.scrollTop = 0
    if (this.extra.why) this.renderWhy(shown)
    if (!answer) {
      this.foot.append(button('card-main', t('ui.card.reveal'), t('ui.card.space'), () => this.deps.reveal()))
    } else if (s.face.t === 'answer' && s.face.shown !== null) {
      const label = t('ui.card.more', { n: s.face.shown + 1, total: units })
      this.foot.append(button('card-main', label, t('ui.card.space'), () => this.deps.more(units)))
    } else if (shown.browse) {
      const row = el('div', 'card-grades')
      row.append(
        button('card-grade', t('ui.card.g1'), '1', () => this.rate(1)),
        button('card-grade card-pick', t('ui.card.next'), t('ui.card.space'), () => { this.flushLive(); this.deps.skip() }),
      )
      this.foot.append(row)
    } else {
      const gaps = this.deps.gaps()
      const row = el('div', 'card-grades')
      GRADES.forEach(({ g, label, key }, i) => {
        const b = button(g === 3 ? 'card-grade card-pick' : 'card-grade', t(label), g === 3 ? t('ui.card.space') : key, () => this.rate(g))
        b.append(el('span', 'card-gap', gaps[i]))
        row.append(b)
      })
      this.foot.append(row)
    }
    this.renderTools(s, shown, answer)
    this.whyInput()?.focus({ preventScroll: true })
  }

  private notesOpen(shown: ShownCard, answer: boolean): boolean {
    return this.notesOverride ? this.extra.notes : (shown.notes.length > 0 && answer && this.deps.notesWithAnswer())
  }

  private renderNotes(box: HTMLElement, shown: ShownCard): void {
    const host = el('div', 'card-notes')
    host.append(el('div', 'card-notes-label', t('ui.card.notes')))
    box.append(host)
    if (shown.notes.length === 0) {
      host.append(el('p', 'card-notes-label', t('ui.card.noNotes')))
      host.append(button('card-tool', t('menu.label.writeNote'), null, () => {
        this.flushLive()
        const id = this.deps.addNote()
        if (!id) return
        this.redraw()
        this.live.get(id)?.focus()
      }))
    }
    for (const n of shown.notes) {
      this.liveBlock(n.id, host)
      this.bag.push(this.deps.drawNoteRefs(n.id, host, !this.noteRefsClosed.has(n.id), (open) => {
        if (open) this.noteRefsClosed.delete(n.id)
        else this.noteRefsClosed.add(n.id)
      }))
    }
  }

  /** 哪里不对：一行就够，回车接着复习 */
  private renderWhy(shown: ShownCard): void {
    const row = el('label', 'card-why', t('ui.card.fix'))
    const input = el('input', 'ui-field') as HTMLInputElement
    input.value = shown.row.fix ?? ''
    input.placeholder = t('ui.card.whyHint')
    input.setAttribute('aria-label', t('ui.card.whyHint'))
    input.addEventListener('blur', () => this.extra.why && this.endEdit())
    row.append(input)
    this.foot.append(row)
  }

  private toggleFix(): void {
    const on = this.deps.card()?.row.fix === undefined
    this.extra.why = on
    this.deps.setFix(on ? '' : null)
  }

  private toggleNotes(): void {
    const shown = this.deps.card()
    if (!shown) return
    this.extra.notes = !this.notesOpen(shown, this.deps.session()?.face.t === 'answer')
    this.notesOverride = true
    this.redraw()
  }

  /** 重画会把刚点的那颗按钮换掉：焦点收回来，不然空格和数字键就没人接了 */
  private redraw(): void {
    this.render()
    this.root.focus({ preventScroll: true })
  }

  /** 逐条尚未揭完、另外的挖空仍应盖住、遮图时先保持原来的考法。 */
  private canLiveEdit(card: Card): boolean {
    return card.kind !== 'mask' && (!this.hasRest(card) || this.restOf(card) !== 'hide')
  }

  private liveBlock(id: string, into: HTMLElement): void {
    const host = el('div', 'card-live-edit')
    into.append(host)
    let edit: CardEditHandle | null = null
    const mount = (): void => {
      if (!host.isConnected || edit) return
      edit = this.deps.editBlock(id, host, false)
      this.live.set(id, edit)
    }
    if (host.isConnected) mount()
    else requestAnimationFrame(mount)
    this.bag.push(() => { edit?.(); this.live.delete(id); host.remove() })
  }

  /** 真实原块、真实下级；标题后的平级答案也能直接编辑，但不重复挂同一块。 */
  private renderLiveAnswer(box: HTMLElement, card: Card): void {
    if (card.ask !== undefined) box.append(el('div', 'card-front', card.ask))
    const covered = new Set<string>()
    const cover = (b: Block): void => walkForest([b], (x) => { covered.add(x.id) })
    this.liveBlock(card.block.id, box)
    cover(card.block)
    for (const b of card.answer.blocks) {
      if (covered.has(b.id)) continue
      this.liveBlock(b.id, box)
      cover(b)
    }
  }

  private rate(g: RecallGrade): void {
    this.flushLive()
    this.deps.grade(g)
  }

  private renderQuestion(box: HTMLElement, shown: ShownCard, answer: boolean): void {
    const { card } = shown
    const line = el('div', 'card-front')
    if (card.ask !== undefined) {
      line.textContent = card.ask
      box.append(line)
      if (!answer) box.append(this.slot(t('ui.card.askSlot')))
      return
    }
    if (card.items) {
      this.deps.drawRuns(card.block, questionRunsOf(card, card.block), line)
      line.append(el('span', 'card-arrow', '↓'))
      box.append(line)
      this.renderItems(box, card, answer)
      return
    }
    const blocksFirst = card.kind === 'back' && card.answer.inline.length === 0
    if (card.kind === 'mask') {
      this.renderPicture(box, card, answer)
      this.deps.drawRuns(card.block, card.block.content, line)
      if (isBlankContent(card.block.content)) return
    } else if (card.kind === 'cloze') {
      this.deps.drawRuns(card.block, card.block.content, line)
      this.coverClozes(line, card, answer)
    } else if (!blocksFirst) {
      this.deps.drawRuns(card.block, questionRunsOf(card, card.block), line)
      line.append(el('span', 'card-arrow', card.kind === 'back' ? CARD_ARROW.back : answersBelow(card.block) ? '↓' : CARD_ARROW.forward))
      const inline = this.inlineAnswer(card)
      if (answer && inline.length > 0) {
        const a = el('span', 'card-answer')
        this.deps.drawRuns(card.block, inline, a)
        line.append(a)
      }
      if (!answer && inline.length > 0) line.append(this.slot())
    }
    box.append(line)
    if (!answer && card.kind === 'forward' && card.answer.blocks.length > 0) {
      box.append(this.slot(t('ui.card.hidden', { n: card.answer.blocks.length })))
    }
    if (blocksFirst) {
      for (const b of card.answer.blocks) this.block(b, box)
      if (!answer) box.append(this.slot())
    }
    if (!answer) {
      // 题目里的引用锁住：悬停预览、点开都会把答案露出来
      for (const r of box.querySelectorAll<HTMLElement>('[data-ref-to]')) {
        delete r.dataset.refTo
        delete r.dataset.tip
        r.classList.add('card-locked')
      }
    }
  }

  /** 答案待着的空框：看得出缺一块、缺在哪，点它也能翻开 */
  private slot(text = ''): HTMLElement {
    const b = el('button', text === '' ? 'card-slot' : 'card-slot card-slot-wide', text) as HTMLButtonElement
    b.type = 'button'
    b.setAttribute('aria-label', t('ui.card.reveal'))
    b.addEventListener('click', () => this.deps.reveal())
    return b
  }

  private restOf(card: Card): QuizRest {
    return this.extra.rest ?? this.deps.rest(card)
  }

  /** 挖空题：考的那处换成空框，另外几处按「怎么办」盖住或照常露着 */
  private coverClozes(line: HTMLElement, card: Card, answer: boolean): void {
    const hide = this.restOf(card) === 'hide'
    let lastId = ''
    let lastCover: HTMLElement | null = null
    for (const c of line.querySelectorAll<HTMLElement>('.cloze')) {
      const id = c.dataset.cloze ?? ''
      const own = id === card.id
      if (own && answer) c.classList.add('card-own')
      if (own ? answer : !hide) continue
      // 一处里格式不同会分成几段，盖上只该是一个框
      if (lastId === id && lastCover?.nextSibling === c) c.remove()
      else {
        const cover = own ? this.slot() : el('span', 'card-covered')
        c.replaceWith(cover)
        lastId = id
        lastCover = cover
      }
    }
  }

  /** 一串分点逐条考：位置都画出来，看得见考的是第几条 */
  private renderItems(box: HTMLElement, card: Card, answer: boolean): void {
    const hide = this.restOf(card) === 'hide'
    const list = el('div', 'card-blocks card-items')
    for (const b of card.items ?? []) {
      const own = b.id === card.answer.blocks[0]?.id
      if (own ? answer : !hide) {
        this.block(b, list)
        if (own) list.lastElementChild?.classList.add('card-own-item')
      } else {
        const row = el('div', 'card-item-cover')
        row.append(own ? this.slot() : el('span', 'card-covered'))
        list.append(row)
      }
    }
    box.append(list)
  }

  /** 遮挡题：答案露出来以后另外几处还盖着，它们是别的卡 */
  private renderPicture(box: HTMLElement, card: Card, answer: boolean): void {
    const url = this.deps.imageOf(card.block)
    if (url === null) {
      box.append(el('p', 'card-hint', t('ui.mask.gone')))
      return
    }
    const pic = el('div', 'mask-pic card-picture')
    const img = el('img', '') as HTMLImageElement
    img.src = url
    img.alt = ''
    img.draggable = false
    pic.append(img)
    const hide = this.restOf(card) === 'hide'
    for (const m of masksOf(card.block)) {
      if (m.id === card.id) pic.append(maskEl(m, answer ? 'mask-open' : 'mask-ask', answer ? '' : '?'))
      else if (hide) pic.append(maskEl(m, 'mask-cover'))
    }
    if (!answer) pic.addEventListener('click', () => this.deps.reveal())
    box.append(pic)
  }

  /** 写在同一行的答案 */
  private inlineAnswer(card: Card): readonly Run[] {
    if (card.kind === 'forward') return card.answer.inline
    const at = card.block.content.findIndex((r) => r.t === 'card')
    return card.block.content.slice(0, at)
  }

  /** @returns 答案一共几条（逐条显示用） */
  private renderAnswer(box: HTMLElement, shown: ShownCard, upto: number | null): number {
    const { card } = shown
    if (card.ask !== undefined) {
      const host = el('div', 'card-ref')
      this.block(card.block, host)
      box.append(host)
      return 1
    }
    if (card.kind === 'cloze' || card.kind === 'mask' || card.kind === 'item') return 1
    if (card.kind === 'back') {
      if (card.answer.inline.length === 0) {
        const line = el('div', 'card-front card-answer')
        this.deps.drawRuns(card.block, this.inlineAnswer(card), line)
        box.append(line)
      }
      return 1
    }
    const parts = card.answer.blocks
    const total = parts.length + (card.answer.inline.length > 0 ? 1 : 0)
    const seen = upto === null ? parts.length : upto - (total - parts.length)
    const list = el('div', 'card-blocks')
    for (const b of parts.slice(0, Math.max(0, seen))) this.block(b, list)
    if (list.childElementCount > 0) box.append(list)
    if (seen < parts.length) box.append(el('div', 'card-rest', t('ui.card.rest', { n: parts.length - Math.max(0, seen) })))
    const lone = this.loneRef(card.answer.inline)
    if (lone) void this.expandRef(lone, box)
    return total
  }

  private block(b: Block, into: HTMLElement): void {
    const host = el('div', 'card-block')
    into.append(host)
    this.bag.push(this.deps.drawBlock(b, host))
  }

  /** 答案就是一枚引用时，直接把原文摊开：只看见一个名字等于没有答案 */
  private loneRef(runs: readonly Run[]): string | null {
    const solid = runs.filter((r) => r.t !== 'text' || !isBlankContent([r]))
    const r = solid[0]
    return solid.length === 1 && r?.t === 'ref' && r.to ? r.to : null
  }

  private onRefClick(e: MouseEvent): void {
    if (this.editing || (e.target as HTMLElement).closest('.card-live-edit, .card-note-links')) return
    const ref = (e.target as HTMLElement).closest<HTMLElement>('[data-ref-to]')
    const box = this.scroller.querySelector<HTMLElement>('.card-body')
    if (!ref?.dataset.refTo || !box) return
    e.preventDefault()
    e.stopPropagation()
    void this.expandRef(ref.dataset.refTo, box)
  }

  private async expandRef(id: string, box: HTMLElement): Promise<void> {
    const old = this.opened.get(id)
    if (old) {
      old.remove()
      this.opened.delete(id)
      return
    }
    const host = el('div', 'card-ref')
    this.opened.set(id, host)
    box.append(host)
    const b = await this.deps.loadRef(id)
    // 等装载的工夫已经翻到下一张了
    if (this.opened.get(id) !== host) return
    if (!b) {
      host.append(el('p', 'card-hint', t('ui.card.refGone')))
      return
    }
    const head = el('div', 'card-ref-head', t('ui.card.refFrom', { name: this.deps.labelOf(b) }))
    const open = el('button', 'card-link', t('ui.card.openSource')) as HTMLButtonElement
    open.type = 'button'
    open.addEventListener('click', () => this.deps.openBlock(id))
    head.append(open)
    host.append(head)
    this.block(b, host)
  }

  private renderTools(s: Session, shown: ShownCard, answer: boolean): void {
    const bar = el('div', 'card-tools')
    const undo = button('card-tool', t('ui.card.undo'), 'Z', () => this.deps.undo())
    undo.disabled = !s.back
    const mark = button('card-tool', t(shown.row.marked ? 'ui.card.unmark' : 'ui.card.mark'), 'F', () => this.deps.toggle('marked'))
    const edit = button('card-tool', t('ui.card.edit'), 'E', () => this.startEdit())
    const fix = button('card-tool', t(shown.row.fix === undefined ? 'ui.card.fix' : 'ui.card.unfix'), 'D', () => this.toggleFix())
    bar.append(undo, mark, edit, fix)
    const notes = button('card-tool', t('ui.card.notes'), 'H', () => this.toggleNotes())
    notes.dataset.act = 'notes'
    notes.setAttribute('aria-expanded', String(this.notesOpen(shown, answer)))
    bar.append(notes)
    bar.append(button('card-tool', t('ui.card.pause'), null, () => this.deps.toggle('paused')))
    if (shown.card.kind === 'forward' && shown.card.answer.blocks.length > 1) {
      bar.append(button('card-tool', t(shown.row.stepped ? 'ui.card.unstep' : 'ui.card.step'), null, () => this.deps.toggle('stepped')))
    }
    if (!answer && this.hasRest(shown.card)) {
      const hidden = this.restOf(shown.card) === 'hide'
      bar.append(button('card-tool', t(hidden ? 'ui.card.showRest2' : 'ui.card.hideRest'), null, () => {
        this.extra.rest = hidden ? 'show' : 'hide'
        this.redraw()
      }))
    }
    bar.append(button('card-tool', t('ui.card.openSource'), null, () => this.deps.openSource()))
    this.foot.append(bar)
  }

  private hasRest(card: Card): boolean {
    if (card.kind === 'mask') return masksOf(card.block).length > 1
    if (card.items) return true
    return card.kind === 'cloze' && card.block.content.some((r) => clozeOf(r) !== undefined && clozeOf(r) !== card.id)
  }

  private renderDone(s: Session): void {
    const box = el('div', 'card-done')
    const none = this.deps.total() === 0
    const icon = el('div', 'card-done-icon')
    icon.append(createIcon(none ? 'square-stack' : 'check', 'md'))
    box.append(icon, el('h3', 'card-done-title', t(none ? 'ui.card.none' : s.passed > 0 ? 'ui.card.done' : 'ui.card.clear')))
    box.append(el('p', 'card-hint', none ? t('ui.card.noneHint') : s.passed > 0 ? t('ui.card.doneHint', { n: s.passed }) : t('ui.card.clearHint')))
    const next = this.deps.nextDue()
    if (next) box.append(el('p', 'card-hint card-next-due', t('ui.card.nextDue', { when: next })))
    const row = el('div', 'card-done-acts')
    if (s.mode === 'due' && this.deps.dueReady()) row.append(button('card-main', t('ui.card.start'), null, () => this.deps.startDue()))
    if (s.back) row.append(button('card-tool', t('ui.card.undo'), 'Z', () => this.deps.undo()))
    if (!none) row.append(button('card-tool', t('ui.card.orderAll'), null, () => this.deps.startOrder()))
    row.append(button('card-tool', t('ui.card.close'), null, () => this.deps.close()))
    box.append(row)
    this.scroller.append(box)
    const fixes = this.deps.fixes()
    if (fixes.length > 0) this.renderFixes(fixes)
  }

  /** 这一轮攒下来要改的，在这里一次改完 */
  private renderFixes(rows: readonly CardRow[]): void {
    const list = el('div', 'card-fixes')
    list.append(el('h3', 'card-fixes-title', t('ui.card.fixes', { n: rows.length })))
    for (const r of rows) {
      const item = el('div', 'card-fixing')
      const line = el('div', 'card-fix-line')
      line.append(el('span', 'card-name', r.front), el('span', 'card-flagged', r.fix ?? ''))
      line.append(button('card-tool', t('ui.card.edit'), null, () => void this.editFix(r, item)))
      line.append(button('card-tool card-link', t('ui.card.fixed'), null, () => {
        this.editing?.()
        this.editing = null
        this.deps.clearFix(r)
      }))
      item.append(line)
      list.append(item)
    }
    this.scroller.append(list)
  }

  private async editFix(r: CardRow, item: HTMLElement): Promise<void> {
    if (!(await this.deps.loadRef(r.block)) || !item.isConnected) return
    if (r.kind === 'mask') return this.deps.editMasks(r.block)
    this.editing?.()
    this.scroller.querySelector('.card-edit')?.remove()
    const host = el('div', 'card-edit')
    item.append(host)
    this.editing = this.deps.editBlock(r.block, host)
  }

  /** 就地改原笔记：改的就是那一块，不是一份副本 */
  private startEdit(): void {
    const shown = this.deps.card()
    const box = this.scroller.querySelector<HTMLElement>('.card-body')
    if (!shown || !box || this.editing) return
    const live = this.live.get(shown.card.block.id)
    if (live) { live.focus(); return }
    if (shown.card.kind === 'mask') return this.deps.editMasks(shown.card.block.id)
    const host = el('div', 'card-edit')
    box.replaceChildren(host)
    const off = this.deps.editBlock(shown.card.block.id, host)
    this.editing = off
    this.foot.replaceChildren(button('card-main', t('ui.card.editDone'), 'Esc', () => this.endEdit()))
  }

  endEdit(): void {
    const input = this.whyInput()
    if (input) {
      this.extra.why = false
      this.deps.setFix(input.value.trim())
      this.root.focus({ preventScroll: true })
      return
    }
    if (!this.editing) return
    this.redraw()
    this.deps.afterEdit()
  }

  /** @returns 吃掉了这一下按键 */
  key(e: KeyboardEvent): boolean {
    if (this.whyInput()) {
      if (e.isComposing || (e.key !== 'Escape' && e.key !== 'Enter')) return false
      this.endEdit()
      return true
    }
    if (this.liveFocused) {
      if (e.key !== 'Escape' || e.isComposing) return false
      this.flushLive()
      this.root.focus({ preventScroll: true })
      return true
    }
    if (this.editing) {
      if (e.key !== 'Escape' || e.isComposing) return false
      this.endEdit()
      return true
    }
    const s = this.deps.session()
    if (!s || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false
    const k = e.key.toLowerCase()
    if (e.repeat && [' ', 'enter', '1', '2', '3', '4', 'z', 'e', 'd', 'f', 'h'].includes(k)) return true
    if (k === 'z' && s.back) return this.did(() => this.deps.undo())
    if (s.face.t === 'done' || !this.deps.card()) return false
    if (k === 'f') return this.did(() => this.deps.toggle('marked'))
    if (k === 'd') return this.did(() => this.toggleFix())
    if (k === 'h') return this.did(() => this.toggleNotes())
    if (k === 'e') return this.did(() => this.startEdit())
    if (s.face.t === 'question') return k === ' ' || k === 'enter' ? this.did(() => this.deps.reveal()) : false
    const main = this.foot.querySelector<HTMLButtonElement>('.card-main, .card-pick')
    if (k === ' ' || k === 'enter') return this.did(() => this.page() || main?.click())
    if (s.face.shown !== null) return false
    const g = GRADES.find((x) => x.key === k)?.g
    if (g === undefined) return false
    if (this.deps.card()!.browse && g !== 1) return this.did(() => { this.flushLive(); this.deps.skip() })
    return this.did(() => this.rate(g))
  }

  private did(run: () => unknown): true {
    run()
    return true
  }

  /** 答案还没看完：空格先往下翻一屏，到底了才算「记得」 */
  private page(): boolean {
    const s = this.scroller
    if (s.scrollTop + s.clientHeight >= s.scrollHeight - 4) return false
    s.scrollBy({ top: s.clientHeight * 0.85 })
    return true
  }
}

