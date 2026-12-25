/**
 * 资料库目录的面：搜索框 ＋ 一棵可拖、可就地命名的树。
 *
 * 行是**窗口化**的（只画看得见的那一段）：上万个入口时展开、滚动仍只碰几十行。
 * 树本身由装配层现算，这里只管「怎么画、手怎么动」；写入一律回调出去。
 *
 * 持久实例：重画只 `sync()`，搜索框与命名框不换节点（焦点与输入法组合字不丢）。
 *
 * 行的纵向位置是一根弹簧：展开、收起、拖拽让位、落手都只是「目标行号变了」，共用这一份动画；
 * 滚动与普通重画直接到位。大纲的「目录」与「资料库」是同一个组件的两张皮（`DocTreeSkin`）。
 */
import { docTreePath, type DocTree, type DocTreeNode } from '../../core/index.ts'
import type { Block, OpenAction } from '../../core/index.ts'
import { openActionOf } from '../../core/index.ts'
import { FrameClock, stepOffset, type SpringState } from '../../core/infra/spring.ts'
import { Follower } from '../../view/follow.ts'
import { landingDepth } from '../../core/model/landing.ts'
import { t } from '../../core/infra/msg.ts'
import { matchedNameOf } from '../../core/search/match-source.ts'
import { clearDragBlock, currentDraggedBlockIds, currentDraggedId, draggedBlockId, hasBlockPayload, hasInternalPayload, setDragDocRef } from '../../view/dnd.ts'
import { hideNativeDragImage } from '../../view/editor/drag-ghost.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import { syncChildren } from '../../view/reconcile.ts'
import { emptyState } from '../chrome/empty-state.ts'
import type { DockCard } from '../dock/dock.ts'
import { QueryGate } from '../overlay/query-gate.ts'

/** 目录行的拖拽载荷：只有目录自己认得。不带块载荷——拖一行去正文不该变成搬走那一页 */
const ENTRY_MIME = 'application/x-qua-doc-entry'
let draggingEntry: string | null = null

export type DropPlace = 'before' | 'after' | 'into'
/** `copy` ＝ 按着 ⌥：原处也留着（认不认由皮肤那边的 `drop` 决定） */
export type DropSource = { kind: 'entry'; id: string; copy: boolean } | { kind: 'blocks'; ids: readonly string[] }
  | { kind: 'files'; files: readonly File[] } | { kind: 'link'; url: string }

export interface DocTreeFaceDeps {
  tree: () => DocTree
  /** 正在看的那一行（同一页有几个入口时，是打开它时点的那一个） */
  currentId: () => string | null
  label: (b: Block | undefined) => string
  icon: (n: DocTreeNode) => string
  isOpen: (n: DocTreeNode) => boolean
  setOpen: (n: DocTreeNode, open: boolean) => void
  open: (n: DocTreeNode, place: OpenAction) => void
  /** `parent` 为 null ＝ 第一层；`kind` 是皮肤自己起的草稿种类 */
  create: (parent: DocTreeNode | null, name: string, kind: string) => void
  rename: (n: DocTreeNode, name: string) => void
  menu: (n: DocTreeNode, anchor: DOMRect, trigger: HTMLElement) => void
  moreMenu: (anchor: DOMRect, trigger: HTMLElement) => void
  /** 正文里打开着的那一页在树上的位置：展开到它；不在树上由装配层说一句 */
  locate: () => void
  /** 空态次入口「先去看看日记流」：去今日日记（不开新机制，走 journal today 命令） */
  goJournal?: () => void
  canDrop: (from: DropSource, to: DocTreeNode, place: DropPlace) => boolean
  drop: (from: DropSource, to: DocTreeNode, place: DropPlace) => void
  /** 「放在几处」的提示：说清楚都在哪儿 */
  placesTip?: (n: DocTreeNode) => string
  /**
   * 一行拖到正文里可以当引用目标：返回它指向的文档块 id。
   * 没接 ⇒ 不提供引用载荷（大纲目录不参与正文引用拖拽）。
   */
  docRefOf?: (n: DocTreeNode) => string | null
  /**
   * 目录行的剪贴板键位（只有资料库注入；没接 ⇒ 键仍归浏览器）。
   * `paste` 的落点是当前聚焦行；没有行 ⇒ 第一层。
   */
  clip?: {
    copy: (n: DocTreeNode) => void
    cut: (n: DocTreeNode) => void
    paste: (target: DocTreeNode | null) => void
    cancelCut: () => boolean
    isCut: (n: DocTreeNode) => boolean
  }
}

/** 同一棵树的不同面孔：抬头、空态、哪些行能加下级；行为全在组件里 */
export interface DocTreeSkin {
  /** 卡的身份与样式钩子 */
  id: 'doctree' | 'longlib'
  cardTitle: string
  title: string
  titleIcon?: string
  onTitle?: () => void
  head: readonly { icon: string; fallback: IconName; label: string; run: (face: DocTreeFace, el: HTMLElement) => void }[]
  searchable: boolean
  rowActs: (n: DocTreeNode) => readonly ('add' | 'menu')[]
  /** 行上的 ＋ 建的是哪一种、怎么说 */
  childKind: string
  addLabel: string
  draftIcon: (kind: string, parent: DocTreeNode | null) => string
  empty: (face: DocTreeFace) => Parameters<typeof emptyState>[0]
  /** 树上面的一句话加一个按钮；没有要说的 ⇒ null */
  notice?: () => { text: string; label: string; run: () => void } | null
}

type Line = { kind: 'node'; node: DocTreeNode; depth: number } | { kind: 'draft'; parent: DocTreeNode | null; depth: number }
type Editing = { kind: 'draft'; parent: string | null; what: string } | { kind: 'rename'; id: string }
interface RowState {
  el: HTMLElement
  sig: string
  /** 此刻画在哪；`x` 只有被拎起过的行才不是 0 */
  x: SpringState
  y: SpringState
  /** 该停在哪 */
  ty: number
}
/** 正在拖的那一行连同它展开着的下级；`slot` ＝ 空位开在剩下的行里第几个之前 */
interface Lift {
  keys: ReadonlySet<string>
  home: number
  slot: number
  depth: number
  /** 起拖时的层级与指针（y 是列表坐标），行据此跟着指针走 */
  from: { depth: number; x: number; y: number }
  dx: number
}
type Mark = { id: string; place: DropPlace; slot?: number; depth?: number }

/** 视口上下各多画几行：滚动时不露白 */
const OVERSCAN = 8
/** 停在收起的文件夹上多久自动展开（ms） */
const DWELL = 450

export class DocTreeFace {
  readonly root = document.createElement('div')
  private readonly deps: DocTreeFaceDeps
  private readonly searchEl = document.createElement('input')
  private readonly scrollEl = document.createElement('div')
  private readonly listEl = document.createElement('div')
  private readonly emptyEl = document.createElement('div')
  private readonly noticeEl = document.createElement('div')
  private readonly inputEl = document.createElement('input')
  private readonly gate = new QueryGate()
  private query = ''
  private lines: Line[] = []
  private editing: Editing | null = null
  /** 键盘停在哪一行；鼠标点过的也算 */
  private cursor: string | null = null
  private dropMark: Mark | null = null
  private dwell: { id: string; timer: number } | null = null
  private readonly rows = new Map<string, RowState>()
  private readonly skin: DocTreeSkin
  private lift: Lift | null = null
  private readonly slotEl = document.createElement('div')
  /** 落点所在的那一组（文件夹连同里面的行）整片变色 */
  private readonly zoneEl = document.createElement('div')
  private raf = 0
  private readonly clock = new FrameClock()
  /** 拎起的行：x 是挪了多远，y 是视口坐标（列表会在底下滚） */
  private readonly hand = new Follower((x, y) => this.hold(x, y))
  /** 下一次画是手势引起的：行滑过去；`from` ＝ 新露出来的行从哪一行后面出来 */
  private glide: { from: string | null } | null = null

  constructor(deps: DocTreeFaceDeps, skin?: DocTreeSkin) {
    this.deps = deps
    this.skin = skin ?? outlineSkin(deps)
    this.root.className = 'doctree'
    this.root.dataset.skin = this.skin.id

    const head = document.createElement('div')
    head.className = 'doctree-head'
    const title = document.createElement(this.skin.onTitle ? 'button' : 'span')
    title.className = 'doctree-title ui-ellipsis'
    title.textContent = this.skin.title
    if (this.skin.titleIcon) {
      const icon = document.createElement('span')
      icon.className = 'doctree-icon'
      renderIcon(icon, this.skin.titleIcon, 'file-text')
      title.prepend(icon)
    }
    if (this.skin.onTitle) title.addEventListener('click', this.skin.onTitle)
    head.append(title, ...this.skin.head.map((b) => this.headButton(b.icon, b.fallback, b.label, (el) => b.run(this, el))))

    this.searchEl.type = 'search'
    this.searchEl.className = 'belongs-filter doctree-search'
    this.searchEl.placeholder = t('ui.doctree.search')
    const search = (now: boolean): void => {
      if (!now) return
      this.query = this.searchEl.value
      this.scrollEl.scrollTop = 0
      this.paint()
    }
    this.searchEl.addEventListener('compositionstart', () => this.gate.compositionStart())
    this.searchEl.addEventListener('compositionend', () => search(this.gate.compositionEnd(this.searchEl.value)))
    this.searchEl.addEventListener('input', () => search(this.gate.input(this.searchEl.value)))
    this.searchEl.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Escape' && this.query !== '') {
        e.stopPropagation()
        this.clearSearch()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        this.move(0)
        this.scrollEl.focus()
      }
    })

    this.scrollEl.className = 'doctree-scroll'
    this.scrollEl.tabIndex = 0
    this.scrollEl.setAttribute('role', 'tree')
    this.scrollEl.setAttribute('aria-label', this.skin.title)
    this.listEl.className = 'doctree-list'
    this.scrollEl.appendChild(this.listEl)
    this.scrollEl.addEventListener('scroll', () => this.paintWindow(), { passive: true })
    this.scrollEl.addEventListener('keydown', (e) => this.onKey(e))
    this.bindPointer()
    this.bindDrag()
    // 槽变宽变高时窗口里能放的行数也变
    new ResizeObserver(() => this.paintWindow()).observe(this.scrollEl)

    this.slotEl.className = 'doctree-slot'
    this.zoneEl.className = 'doctree-zone'
    this.emptyEl.className = 'doctree-empty'
    this.noticeEl.className = 'doctree-notice'
    this.noticeEl.hidden = true
    this.inputEl.className = 'doctree-input'
    this.inputEl.setAttribute('aria-label', t('ui.doctree.name'))
    this.bindInput()
    this.root.append(head, ...(this.skin.searchable ? [this.searchEl] : []), this.noticeEl, this.scrollEl, this.emptyEl)
  }

  sync(): DockCard {
    this.paint()
    return { id: this.skin.id, title: this.skin.cardTitle, body: this.root }
  }

  /** 新建：先出一行命名框，回车才真的建（取消不留空页） */
  startDraft(parent: DocTreeNode | null, what = this.skin.childKind): void {
    this.query = ''
    this.searchEl.value = ''
    if (parent) this.deps.setOpen(parent, true)
    this.editing = { kind: 'draft', parent: parent?.id ?? null, what }
    this.beginInput('')
  }

  startRename(n: DocTreeNode): void {
    this.editing = { kind: 'rename', id: n.id }
    this.beginInput(this.deps.label(n.block))
  }

  /** 展开由装配层先做好，这里滚到那一行 */
  reveal(id: string): void {
    this.clearSearch()
    this.cursor = id
    this.scrollTo(this.lines.findIndex((l) => l.kind === 'node' && l.node.id === id), 'center')
  }

  /* ------------------------------------------------------------ 画 */

  private headButton(icon: string, fallback: IconName, label: string, run: (el: HTMLElement) => void): HTMLElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'dock-btn'
    btn.dataset.tip = label
    btn.setAttribute('aria-label', label)
    renderIcon(btn, icon, fallback)
    btn.addEventListener('click', () => run(btn))
    return btn
  }

  private paint(): void {
    const tree = this.deps.tree()
    const q = this.query.trim()
    this.lines = []
    if (q !== '') {
      const walk = (nodes: readonly DocTreeNode[]): void => {
        for (const n of nodes) {
          if (n.block && matchedNameOf(n.block, q) !== null) this.lines.push({ kind: 'node', node: n, depth: 0 })
          walk(n.kids)
        }
      }
      walk(tree.roots)
    } else {
      const draft = this.editing?.kind === 'draft' ? this.editing : null
      const walk = (nodes: readonly DocTreeNode[]): void => {
        for (const n of nodes) {
          this.lines.push({ kind: 'node', node: n, depth: n.depth })
          if (this.deps.isOpen(n)) walk(n.kids)
          if (draft?.parent === n.id) this.lines.push({ kind: 'draft', parent: n, depth: n.depth + 1 })
        }
      }
      walk(tree.roots)
      if (draft && draft.parent === null) this.lines.push({ kind: 'draft', parent: null, depth: 0 })
    }
    this.paintNotice()
    this.paintEmpty(q)
    this.paintWindow()
  }

  private paintNotice(): void {
    const n = this.skin.notice?.() ?? null
    this.noticeEl.hidden = n === null
    if (!n || this.noticeEl.dataset.text === n.text) return
    this.noticeEl.dataset.text = n.text
    const text = document.createElement('span')
    text.textContent = n.text
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = n.label
    btn.addEventListener('click', () => this.skin.notice?.()?.run())
    this.noticeEl.replaceChildren(text, btn)
  }

  private paintEmpty(q: string): void {
    const none = this.lines.length === 0
    this.emptyEl.hidden = !none
    this.scrollEl.hidden = none
    this.searchEl.hidden = none && q === ''
    if (!none) return
    if (q !== '') {
      this.emptyEl.replaceChildren(
        emptyState({
          title: t('ui.doctree.noMatchTitle'),
          hint: t('ui.doctree.noMatchHint'),
          primary: { label: t('ui.doctree.clearSearch'), onClick: () => this.clearSearch() },
        }),
      )
      return
    }
    this.emptyEl.replaceChildren(emptyState(this.skin.empty(this)))
  }

  private rowHeight(): number {
    const n = Number.parseFloat(getComputedStyle(this.root).getPropertyValue('--ui-row-h'))
    return Number.isFinite(n) && n > 0 ? n : 28
  }

  private paintWindow(): void {
    const h = this.rowHeight()
    this.listEl.style.height = CSS.px(this.lines.length * h).toString()
    const from = Math.max(0, Math.floor(this.scrollEl.scrollTop / h) - OVERSCAN)
    const to = Math.min(this.lines.length, Math.ceil((this.scrollEl.scrollTop + this.scrollEl.clientHeight) / h) + OVERSCAN)
    const current = this.deps.currentId()
    const desired: HTMLElement[] = []
    const live = new Set<string>()
    for (let i = from; i < to; i++) {
      const line = this.lines[i]!
      const key = line.kind === 'draft' ? ' draft' : line.node.id
      live.add(key)
      const fresh = !this.rows.has(key)
      const el = this.rowFor(key, line, current)
      const row = this.rows.get(key)!
      row.ty = this.restY(key, i, h)
      if (!this.glide) {
        // 滚动、改名、勾选这类重画不带动画；正在滑的行只换目标，不打断
        if ((fresh || this.raf === 0) && this.lift?.keys.has(key) !== true) row.y = { x: row.ty, v: 0 }
      } else if (fresh) {
        const from = this.glide.from === null ? undefined : this.rows.get(this.glide.from)
        row.y = { x: from && from.ty < row.ty ? from.y.x : row.ty, v: 0 }
        el.classList.add('doctree-row-in')
      }
      const lifted = this.lift?.keys.has(key) === true
      flag(el, 'lifted', lifted)
      if (lifted && i === this.lift!.home && this.lift!.keys.size > 1) el.dataset.extra = String(this.lift!.keys.size - 1)
      else delete el.dataset.extra
      flag(el, 'tucked', lifted && i !== this.lift!.home)
      if (!lifted) flag(el, 'copy', false)
      if (lifted) this.follow(row, i * h)
      this.place(row)
      desired.push(el)
    }
    if (this.lift) {
      this.slotEl.style.height = CSS.px(this.lift.keys.size * h).toString()
      this.slotEl.style.transform = `translateY(${CSS.px(this.lift.slot * h).toString()})`
      this.slotEl.style.setProperty('--depth', String(this.lift.depth))
      desired.unshift(...(this.placeZone(h) ? [this.zoneEl] : []), this.slotEl)
    }
    syncChildren(this.listEl, desired)
    for (const key of this.rows.keys()) if (!live.has(key)) this.rows.delete(key)
    this.glide = null
    this.run()
  }

  /** 这一行最终停在哪：拖拽时去掉被拎起的行，再让出空位 */
  private restY(key: string, index: number, h: number): number {
    const lift = this.lift
    if (!lift || lift.keys.has(key)) return index * h
    const rank = index < lift.home ? index : index - lift.keys.size
    return (rank + (rank >= lift.slot ? lift.keys.size : 0)) * h
  }

  private place(row: RowState): void {
    const y = CSS.px(row.y.x).toString()
    row.el.style.transform = row.x.x === 0 ? `translateY(${y})` : `translate(${CSS.px(row.x.x).toString()}, ${y})`
  }

  private held = { x: 0, y: 0 }

  /** 被拎起的行跟着手 */
  private follow(row: RowState, home: number): void {
    row.x = { x: this.held.x, v: 0 }
    row.y = { x: home + this.held.y, v: 0 }
    row.ty = row.y.x
  }

  private hold(x: number, y: number): void {
    if (!this.lift) return
    this.held = { x, y: y - this.listEl.getBoundingClientRect().top - this.lift.from.y }
    const h = this.rowHeight()
    let i = this.lift.home
    for (const key of this.lift.keys) {
      const row = this.rows.get(key)
      if (row) {
        this.follow(row, i * h)
        this.place(row)
      }
      i++
    }
  }

  private placeZone(h: number): boolean {
    const lift = this.lift!
    const mark = this.dropMark
    const n = mark ? this.deps.tree().byId.get(mark.id) : undefined
    const host = mark?.place === 'into' ? n : n?.parent
    if (!host) return false
    const rest = this.lines.filter((l) => l.kind === 'node' && !lift.keys.has(l.node.id))
    const top = rest.findIndex((l) => l.kind === 'node' && l.node === host)
    if (top < 0) return false
    let end = top + 1
    while (end < rest.length && rest[end]!.depth > host.depth) end++
    const holds = mark?.slot !== undefined && lift.slot > top && lift.slot <= end
    const from = (top + (lift.slot <= top ? lift.keys.size : 0)) * h
    this.zoneEl.style.transform = `translateY(${CSS.px(from).toString()})`
    this.zoneEl.style.height = CSS.px((end - top + (holds ? lift.keys.size : 0)) * h).toString()
    this.zoneEl.style.setProperty('--depth', String(host.depth))
    return true
  }

  private run(): void {
    if (this.raf !== 0 || ![...this.rows.values()].some((r) => r.y.x !== r.ty || (r.x.x !== 0 && r.el.dataset.lifted === undefined))) return
    this.clock.start()
    this.raf = requestAnimationFrame(this.frame)
  }

  private readonly frame = (now: number): void => {
    const dt = this.clock.tick(now)
    let moving = false
    for (const row of this.rows.values()) {
      if (row.el.dataset.lifted !== undefined || (row.y.x === row.ty && row.y.v === 0 && row.x.x === 0)) continue
      row.y = stepOffset(row.y, row.ty, dt)
      row.x = stepOffset(row.x, 0, dt)
      this.place(row)
      if (row.y.x !== row.ty || row.y.v !== 0 || row.x.x !== 0) moving = true
    }
    this.raf = moving ? requestAnimationFrame(this.frame) : 0
  }

  /** 接下来这一次重画由手势引起：行滑过去。系统减弱动态时照旧直接到位 */
  private slide(from: string | null = null): void {
    this.glide = calm() ? null : { from }
  }

  private rowFor(key: string, line: Line, current: string | null): HTMLElement {
    let row = this.rows.get(key)
    if (!row) {
      row = { el: document.createElement('div'), sig: '', x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, ty: 0 }
      row.el.addEventListener('animationend', (e) => (e.currentTarget as HTMLElement).classList.remove('doctree-row-in'))
      row.el.className = 'doctree-row'
      row.el.setAttribute('role', 'treeitem')
      this.rows.set(key, row)
    }
    const { el } = row
    el.style.setProperty('--depth', String(line.depth))
    if (line.kind === 'draft') {
      const what = this.editing?.kind === 'draft' ? this.editing.what : ''
      if (row.sig !== `draft|${what}`) {
        row.sig = `draft|${what}`
        const icon = document.createElement('span')
        icon.className = 'doctree-icon'
        renderIcon(icon, this.skin.draftIcon(what, line.parent), 'file-text')
        el.replaceChildren(document.createElement('span'), icon, this.inputEl)
        el.firstElementChild!.className = 'doctree-twist'
      }
      return el
    }
    const n = line.node
    const label = this.deps.label(n.block)
    const icon = this.deps.icon(n)
    const open = this.deps.isOpen(n)
    const renaming = this.editing?.kind === 'rename' && this.editing.id === n.id
    const path = this.query.trim() === '' ? '' : docTreePath(n).map((p) => this.deps.label(p.block)).join(' / ')
    const places = this.deps.tree().byRef.get(n.ref)?.length ?? 1
    const cut = this.deps.clip?.isCut?.(n) === true
    el.dataset.entry = n.id
    el.draggable = !renaming
    el.setAttribute('aria-level', String(n.depth + 1))
    if (n.kids.length > 0) el.setAttribute('aria-expanded', String(open))
    else el.removeAttribute('aria-expanded')
    flag(el, 'active', n.id === current)
    // 同一篇放在别处的那几行：看着这一处，也认得出那几处
    flag(el, 'same', n.id !== current && current !== null && this.deps.tree().byId.get(current)?.ref === n.ref)
    flag(el, 'cut', cut)
    flag(el, 'cursor', n.id === this.cursor)
    flag(el, 'root', n.depth === 0)
    if (this.dropMark?.id === n.id) el.dataset.drop = this.dropMark.place
    else delete el.dataset.drop
    // 内容没变就不换子节点：悬停中的按钮与正在播的过渡不被打断
    const sig = [label, icon, open, n.kids.length > 0, renaming, path, places, cut, n.origin, n.rule?.tag, n.rule?.gone, n.rule?.count].join('|')
    if (sig === row.sig) return el
    row.sig = sig
    el.dataset.tip = [...docTreePath(n), n].map((p) => this.deps.label(p.block)).join(' / ')
    el.replaceChildren(...this.rowParts(n, { label, icon, open, renaming, path, places, cut }))
    return el
  }

  private rowParts(
    n: DocTreeNode,
    v: { label: string; icon: string; open: boolean; renaming: boolean; path: string; places: number; cut: boolean },
  ): HTMLElement[] {
    const twist = document.createElement('span')
    twist.className = 'doctree-twist'
    if (n.kids.length > 0 && v.path === '' && this.query.trim() === '') {
      twist.dataset.act = 'twist'
      renderIcon(twist, v.open ? 'lucide:chevron-down' : 'lucide:chevron-right', 'chevron-right', 'sm')
    }
    const icon = document.createElement('span')
    icon.className = 'doctree-icon'
    renderIcon(icon, v.icon, 'file-text')
    if (v.renaming) return [twist, icon, this.inputEl]
    const name = document.createElement('span')
    name.className = 'doctree-name ui-ellipsis'
    name.textContent = v.label
    const out = [twist, icon, name]
    if (v.path !== '') {
      const where = document.createElement('span')
      where.className = 'doctree-path ui-ellipsis'
      where.textContent = v.path
      out.push(where)
      return out
    }
    const mark = this.markOf(n, v.places, v.cut)
    if (mark) out.push(mark)
    const acts = document.createElement('span')
    acts.className = 'doctree-acts'
    acts.append(
      ...this.skin.rowActs(n).map((a) => (a === 'add' ? actButton(a, 'plus', this.skin.addLabel) : actButton(a, 'ellipsis', t('ui.doctree.more')))),
    )
    out.push(acts)
    return out
  }

  /** 行尾只说一件事：出了问题先说问题，其次已剪下这一处，再次自动收录的个数，最后「还放在别处」 */
  private markOf(n: DocTreeNode, places: number, cut: boolean): HTMLElement | null {
    const el = document.createElement('span')
    el.className = 'doctree-mark'
    const warn = (text: string, tip: string): HTMLElement => {
      el.dataset.warn = '1'
      el.textContent = text
      el.dataset.tip = tip
      return el
    }
    if (n.origin === 'missing') return warn(t('ui.doctree.missing'), t('ui.doctree.missingTip'))
    if (n.origin === 'kept') return n.parent?.rule?.gone === true ? null : warn(t('ui.doctree.kept'), t('ui.doctree.keptTip'))
    if (n.rule?.gone) return warn(t('ui.doctree.ruleGone'), t('ui.doctree.ruleGoneTip'))
    if (n.rule) {
      renderIcon(el, 'lucide:zap', 'zap', 'sm')
      el.append(String(n.rule.count))
      el.dataset.tip = t('ui.doctree.ruleTip', { n: n.rule.count })
      return el
    }
    if (cut) {
      renderIcon(el, 'lucide:scissors', 'scissors', 'sm')
      el.dataset.tip = t('ui.doctree.cutPending')
      return el
    }
    if (places < 2) return null
    el.textContent = t('ui.doctree.places', { n: places })
    el.dataset.tip = this.deps.placesTip?.(n) ?? t('ui.doctree.placesTip', { n: places })
    return el
  }

  /* ------------------------------------------------------------ 命名框 */

  private beginInput(value: string): void {
    this.inputEl.value = value
    this.paint()
    const at = this.lines.findIndex((l) =>
      l.kind === 'draft' ? this.editing?.kind === 'draft' : this.editing?.kind === 'rename' && l.node.id === this.editing.id,
    )
    this.scrollTo(at, 'nearest')
    this.inputEl.focus()
    this.inputEl.select()
  }

  private bindInput(): void {
    this.inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation()
      // 组字中的回车是选词，不是提交
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Enter') {
        e.preventDefault()
        this.endInput(true)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        this.endInput(false)
      }
    })
    this.inputEl.addEventListener('blur', () => this.endInput(true))
    this.inputEl.addEventListener('click', (e) => e.stopPropagation())
  }

  private endInput(commit: boolean): void {
    const editing = this.editing
    if (!editing) return
    this.editing = null
    const name = this.inputEl.value.trim()
    const tree = this.deps.tree()
    this.paint()
    this.scrollEl.focus({ preventScroll: true })
    if (!commit || name === '') return
    if (editing.kind === 'draft') this.deps.create(editing.parent === null ? null : (tree.byId.get(editing.parent) ?? null), name, editing.what)
    else {
      const n = tree.byId.get(editing.id)
      if (n?.block && name !== this.deps.label(n.block)) this.deps.rename(n, name)
    }
  }

  private clearSearch(): void {
    if (this.query === '') return
    this.query = ''
    this.searchEl.value = ''
    this.gate.reset()
    this.paint()
  }

  /* ------------------------------------------------------------ 指针与键盘 */

  private nodeAt(e: Event): DocTreeNode | null {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('.doctree-row[data-entry]') : null
    return el ? (this.deps.tree().byId.get(el.dataset.entry!) ?? null) : null
  }

  private bindPointer(): void {
    this.listEl.addEventListener('click', (e) => {
      const n = this.nodeAt(e)
      if (!n) return
      const act = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act
      this.cursor = n.id
      if (act === 'twist') this.toggle(n)
      else if (act === 'add') this.startDraft(n)
      else if (act === 'menu') this.openMenu(n)
      else if (n.block) this.deps.open(n, openActionOf(e))
    })
    this.listEl.addEventListener('contextmenu', (e) => {
      const n = this.nodeAt(e)
      if (!n) return
      e.preventDefault()
      e.stopPropagation()
      this.cursor = n.id
      this.openMenu(n, new DOMRect(e.clientX, e.clientY, 0, 0))
    })
  }

  private openMenu(n: DocTreeNode, at?: DOMRect): void {
    const row = this.rows.get(n.id)?.el
    if (row) this.deps.menu(n, at ?? row.getBoundingClientRect(), row)
  }

  private toggle(n: DocTreeNode): void {
    this.deps.setOpen(n, !this.deps.isOpen(n))
    this.slide(n.id)
    this.paint()
  }

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing || e.target !== this.scrollEl) return
    const at = this.lines.findIndex((l) => l.kind === 'node' && l.node.id === this.cursor)
    const line = this.lines[at]
    const n = line?.kind === 'node' ? line.node : null
    const run = (fn: () => void): void => {
      e.preventDefault()
      e.stopPropagation()
      fn()
    }
    const clip = this.deps.clip
    if (clip && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase()
      if ((k === 'c' || k === 'x') && n) {
        run(() => (k === 'c' ? clip.copy(n) : clip.cut(n)))
        return
      }
      if (k === 'v') {
        run(() => clip.paste(n))
        return
      }
    }
    if (clip && e.key === 'Escape' && clip.cancelCut()) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (e.key === 'ArrowDown') run(() => this.move(at < 0 ? 0 : at + 1))
    else if (e.key === 'ArrowUp') run(() => this.move(at < 0 ? 0 : at - 1))
    else if (!n) return
    else if (e.key === 'ArrowRight') run(() => (n.kids.length > 0 && !this.deps.isOpen(n) ? this.toggle(n) : this.move(at + 1)))
    else if (e.key === 'ArrowLeft') {
      run(() => {
        if (n.kids.length > 0 && this.deps.isOpen(n)) this.toggle(n)
        else if (n.parent) this.move(this.lines.findIndex((l) => l.kind === 'node' && l.node === n.parent))
      })
    } else if (e.key === 'Enter') run(() => n.block && this.deps.open(n, 'center'))
    else if (e.key === 'F2') run(() => n.block && this.startRename(n))
  }

  private move(to: number): void {
    const line = this.lines[Math.max(0, Math.min(to, this.lines.length - 1))]
    if (line?.kind !== 'node') return
    this.cursor = line.node.id
    this.scrollTo(this.lines.indexOf(line), 'nearest')
  }

  private scrollTo(index: number, how: 'nearest' | 'center'): void {
    if (index >= 0) {
      const h = this.rowHeight()
      const view = this.scrollEl.clientHeight
      const top = index * h
      if (how === 'center') this.scrollEl.scrollTop = top - view / 2
      else if (top < this.scrollEl.scrollTop) this.scrollEl.scrollTop = top
      else if (top + h > this.scrollEl.scrollTop + view) this.scrollEl.scrollTop = top + h - view
    }
    this.paintWindow()
  }

  /* ------------------------------------------------------------ 拖放 */

  private sourceOf(e: DragEvent): DropSource | null {
    const data = e.dataTransfer
    if (!data) return null
    const dropping = e.type === 'drop'
    if (data.types.includes(ENTRY_MIME)) {
      const id = dropping ? data.getData(ENTRY_MIME) : draggingEntry
      return id ? { kind: 'entry', id, copy: e.altKey } : null
    }
    if (hasBlockPayload(data)) {
      const id = dropping ? draggedBlockId(data) : currentDraggedId()
      if (!id) return null
      return { kind: 'blocks', ids: id === currentDraggedId() ? currentDraggedBlockIds() : [id] }
    }
    if (hasInternalPayload(data)) return null
    if (data.types.includes('Files')) return { kind: 'files', files: Array.from(data.files) }
    if (data.types.includes('text/uri-list') || data.types.includes('text/plain')) {
      const uri = data.getData('text/uri-list').split(/\r?\n/).find((s) => s && !s.startsWith('#'))
      return { kind: 'link', url: uri || data.getData('text/plain') }
    }
    return null
  }

  /** 拎起一行：它与展开着的下级离开队列，原处留空位 */
  private liftRow(n: DocTreeNode, x: number, y: number): void {
    const first = this.lines.findIndex((l) => l.kind === 'node' && l.node.id === n.id)
    if (first < 0 || this.query !== '' || calm()) return
    let end = first + 1
    while (end < this.lines.length && this.lines[end]!.depth > n.depth) end++
    const keys = new Set(this.lines.slice(first, end).map((l) => (l.kind === 'node' ? l.node.id : ' draft')))
    window.addEventListener('dragover', this.carry, true)
    window.addEventListener('dragend', this.onLiftDragEnd, true)
    const from = { depth: n.depth, x, y: y - this.listEl.getBoundingClientRect().top }
    this.lift = { keys, home: first, slot: first, depth: n.depth, from, dx: 0 }
    this.hand.jump(0, y)
  }

  /** 被拎起的行滚出窗口后会被摘掉 DOM：dragend 到不了 listEl，要在 window 收口 */
  private readonly onLiftDragEnd = (): void => {
    draggingEntry = null
    this.landRow()
    this.dropMark = null
    this.paintWindow()
  }

  private readonly carry = (e: DragEvent): void => {
    if (!this.lift) return
    const dx = e.clientX - this.lift.from.x
    this.lift = { ...this.lift, dx }
    this.hand.aim(dx, e.clientY)
    let i = this.lift.home
    for (const key of this.lift.keys) {
      const row = this.rows.get(key)
      if (row) flag(row.el, 'copy', e.altKey && i === this.lift.home)
      i++
    }
  }

  /** 放下（或取消）：被拎起的行从指针那里滑进新位置，其余行从此刻画着的地方滑过去 */
  private landRow(): void {
    const lift = this.lift
    if (!lift) return
    this.settleDwell(null)
    window.removeEventListener('dragover', this.carry, true)
    window.removeEventListener('dragend', this.onLiftDragEnd, true)
    this.hand.stop()
    this.lift = null
    this.slide()
  }

  /**
   * 拎着行时指针指着哪里。按起拖前的行位算（动画中途的位置会让落点来回跳）：
   * 文件夹正中 ⇒ 放进去；其余在行与行的缝里，横向位置挑层级，往左拖就退出文件夹。
   */
  private aim(e: DragEvent, from: DropSource): Mark | null {
    const lift = this.lift!
    const y = (e.clientY - this.listEl.getBoundingClientRect().top) / this.rowHeight()
    const index = Math.max(0, Math.min(Math.floor(y), this.lines.length - 1))
    const part = y - index
    const mine = (l: Line | undefined): boolean => l?.kind === 'node' && lift.keys.has(l.node.id)
    const over = this.lines[index]
    if (over?.kind === 'node' && !mine(over) && part > 0.3 && part < 0.7 && !this.showsKids(over.node) && this.deps.canDrop(from, over.node, 'into')) {
      return { id: over.node.id, place: 'into' }
    }
    let at = mine(over) ? lift.home : index + (part >= (over?.kind === 'node' && this.showsKids(over.node) ? 0.3 : 0.5) ? 1 : 0)
    while (mine(this.lines[at])) at++
    let up = at - 1
    while (mine(this.lines[up])) up--
    const prev = this.lines[up]
    const next = this.lines[at]
    const slot = this.lines.slice(0, at).filter((l) => !mine(l)).length
    const above = prev?.kind === 'node' ? prev.node : null
    const depth = landingDepth({
      prev: above?.depth ?? null,
      next: next?.depth ?? null,
      nests: above !== null && this.deps.canDrop(from, above, 'into'),
      floor: 0,
      want: lift.from.depth + lift.dx / 14,
      held: lift.slot === slot ? lift.depth : null,
    })
    const to = ((): { n: DocTreeNode; place: DropPlace } | null => {
      if (next?.kind === 'node' && next.depth === depth && (!above || above.depth < depth)) return { n: next.node, place: 'before' }
      if (!above) return null
      if (depth > above.depth) return { n: above, place: 'into' }
      let host = above
      while (host.depth > depth && host.parent) host = host.parent
      return { n: host, place: 'after' }
    })()
    return to && this.deps.canDrop(from, to.n, to.place) ? { id: to.n.id, place: to.place, slot, depth } : null
  }

  private readonly showsKids = (n: DocTreeNode): boolean => n.kids.length > 0 && this.deps.isOpen(n)

  private openSlot(mark: Mark): void {
    const lift = this.lift
    if (!lift || mark.slot === undefined || mark.depth === undefined) return
    if (mark.slot === lift.slot && mark.depth === lift.depth) return
    this.lift = { ...lift, slot: mark.slot, depth: mark.depth }
    this.slide()
  }

  /** 停在收起的文件夹上一会儿 ⇒ 展开它，好放到里面的某两行之间 */
  private settleDwell(id: string | null): void {
    if (this.dwell?.id === id) return
    if (this.dwell) window.clearTimeout(this.dwell.timer)
    this.dwell = null
    if (id === null) return
    const timer = window.setTimeout(() => {
      this.dwell = null
      const n = this.deps.tree().byId.get(id)
      if (!this.lift || !n || n.kids.length === 0 || this.deps.isOpen(n)) return
      const first = this.lines[this.lift.home]
      this.deps.setOpen(n, true)
      this.slide(id)
      this.paint()
      // 展开的行可能在原处上面：原处与空位都跟着往下挪
      const home = this.lines.findIndex((l) => l.kind === 'node' && first?.kind === 'node' && l.node.id === first.node.id)
      if (home < 0) return
      this.lift = { ...this.lift, slot: this.lift.slot + Math.max(0, home - this.lift.home), home }
      this.slide()
      this.paintWindow()
    }, DWELL)
    this.dwell = { id, timer }
  }

  private bindDrag(): void {
    const list = this.listEl
    const mark = (next: Mark | null): void => {
      this.settleDwell(next?.place === 'into' && next.slot === undefined ? next.id : null)
      const was = this.dropMark
      if (next?.id === was?.id && next?.place === was?.place && next?.slot === was?.slot && next?.depth === was?.depth) return
      this.dropMark = next
      if (next) this.openSlot(next)
      this.paintWindow()
    }
    list.addEventListener('dragstart', (e) => {
      const n = this.nodeAt(e)
      if (!n || !e.dataTransfer) return
      e.stopPropagation()
      draggingEntry = n.id
      e.dataTransfer.setData(ENTRY_MIME, n.id)
      e.dataTransfer.setData('text/plain', this.deps.label(n.block))
      const docRef = this.deps.docRefOf?.(n)
      if (docRef) setDragDocRef(e.dataTransfer, docRef)
      e.dataTransfer.effectAllowed = 'copyMove'
      if (calm() || this.query !== '') return
      hideNativeDragImage(e.dataTransfer)
      const { clientX, clientY } = e
      // 起拖这一拍改被拖行的样式，浏览器会当场取消这次拖拽
      requestAnimationFrame(() => {
        if (draggingEntry !== n.id) return
        this.liftRow(n, clientX, clientY)
        this.paintWindow()
      })
    })
    list.addEventListener('dragend', () => {
      draggingEntry = null
      this.landRow()
      this.dropMark = null
      this.paintWindow()
    })
    this.scrollEl.addEventListener('dragover', (e) => {
      const from = this.sourceOf(e)
      if (!from) return
      // 目录自己认领这次悬停：外层侧槽的落点含义是「开一扇窗口」，两种含义不能同时亮
      e.stopPropagation()
      if (this.lift && from.kind === 'entry') {
        const at = this.aim(e, from)
        if (!at) return mark(null)
        e.preventDefault()
        return mark(at)
      }
      const n = this.nodeAt(e)
      const row = n ? this.rows.get(n.id)?.el : undefined
      if (!n || !row) return mark(null)
      const r = row.getBoundingClientRect()
      const y = (e.clientY - r.top) / r.height
      const order: DropPlace[] = y < 0.28 ? ['before', 'into'] : y > 0.72 ? ['after', 'into'] : ['into', y < 0.5 ? 'before' : 'after']
      const place = order.find((p) => this.deps.canDrop(from, n, p))
      if (!place) return mark(null)
      e.preventDefault()
      mark({ id: n.id, place })
    })
    this.scrollEl.addEventListener('dragleave', (e) => {
      if (!(e.relatedTarget instanceof Node) || !this.scrollEl.contains(e.relatedTarget)) mark(null)
    })
    this.scrollEl.addEventListener('drop', (e) => {
      const from = this.sourceOf(e)
      const at = this.dropMark
      if (!from) return
      e.preventDefault()
      e.stopPropagation()
      draggingEntry = null
      if (from.kind === 'blocks') clearDragBlock()
      const lifted = this.lift !== null
      this.landRow()
      const glide = this.glide
      this.dropMark = null
      this.paintWindow()
      const n = at ? this.deps.tree().byId.get(at.id) : undefined
      // 上面那一次只是把行收回队列；真正的新顺序由写入触发的重画给，动画接着走
      this.glide = glide
      if (at && n && (lifted || this.nodeAt(e)?.id === n.id) && this.deps.canDrop(from, n, at.place)) this.deps.drop(from, n, at.place)
    })
  }
}

const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 大纲的「目录」 */
function outlineSkin(deps: DocTreeFaceDeps): DocTreeSkin {
  return {
    id: 'doctree',
    cardTitle: t('ui.doctree.title'),
    title: t('ui.doctree.title'),
    head: [
      { icon: 'lucide:crosshair', fallback: 'crosshair', label: t('ui.doctree.locate'), run: () => deps.locate() },
      { icon: 'lucide:plus', fallback: 'plus', label: t('ui.doctree.newNotebook'), run: (face) => face.startDraft(null) },
      { icon: 'lucide:ellipsis', fallback: 'ellipsis', label: t('ui.doctree.more'), run: (_face, el) => deps.moreMenu(el.getBoundingClientRect(), el) },
    ],
    searchable: true,
    rowActs: () => ['add', 'menu'],
    childKind: 'page',
    addLabel: t('ui.doctree.newChild'),
    draftIcon: (_kind, parent) => (parent ? 'lucide:file-text' : 'lucide:notebook'),
    empty: (face) => ({
      title: t('ui.doctree.emptyTitle'),
      hint: t('ui.doctree.empty'),
      icon: 'lucide:inbox',
      primary: { label: t('ui.doctree.newNotebook'), onClick: () => face.startDraft(null) },
      ...(deps.goJournal ? { secondary: { label: t('ui.doctree.goJournal'), onClick: () => deps.goJournal?.() } } : {}),
    }),
  }
}

function flag(el: HTMLElement, name: string, on: boolean): void {
  if (on) el.dataset[name] = '1'
  else delete el.dataset[name]
}

function actButton(act: string, icon: IconName, label: string): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.tabIndex = -1
  btn.className = 'dock-btn'
  btn.dataset.act = act
  btn.dataset.tip = label
  btn.setAttribute('aria-label', label)
  renderIcon(btn, `lucide:${icon}`, icon, 'sm')
  return btn
}
