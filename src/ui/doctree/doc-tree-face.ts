/**
 * 资料库目录的面：搜索框 ＋ 一棵可拖、可就地命名的树。
 *
 * 行是**窗口化**的（只画看得见的那一段）：上万个入口时展开、滚动仍只碰几十行。
 * 树本身由装配层现算，这里只管「怎么画、手怎么动」；写入一律回调出去。
 *
 * 持久实例：重画只 `sync()`，搜索框与命名框不换节点（焦点与输入法组合字不丢）。
 */
import { docTreePath, type DocTree, type DocTreeNode } from '../../core/index.ts'
import type { Block, OpenAction } from '../../core/index.ts'
import { openActionOf } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { matchedNameOf } from '../../core/search/match-source.ts'
import { clearDragBlock, currentDraggedBlockIds, currentDraggedId, draggedBlockId, hasBlockPayload, hasInternalPayload } from '../../view/dnd.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import { syncChildren } from '../../view/reconcile.ts'
import { emptyState } from '../chrome/empty-state.ts'
import type { DockCard } from '../dock/dock.ts'
import { QueryGate } from '../overlay/query-gate.ts'

/** 目录行的拖拽载荷：只有目录自己认得。不带块载荷——拖一行去正文不该变成搬走那一页 */
const ENTRY_MIME = 'application/x-qua-doc-entry'
let draggingEntry: string | null = null

export type DropPlace = 'before' | 'after' | 'into'
export type DropSource = { kind: 'entry'; id: string } | { kind: 'blocks'; ids: readonly string[] }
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
  /** `parent` 为 null ＝ 新建笔记本 */
  create: (parent: DocTreeNode | null, name: string) => void
  rename: (n: DocTreeNode, name: string) => void
  menu: (n: DocTreeNode, anchor: DOMRect, trigger: HTMLElement) => void
  moreMenu: (anchor: DOMRect, trigger: HTMLElement) => void
  /** 正文里打开着的那一页在树上的位置：展开到它；不在树上由装配层说一句 */
  locate: () => void
  /** 空态次入口「先去看看日记流」：去今日日记（不开新机制，走 journal today 命令） */
  goJournal?: () => void
  canDrop: (from: DropSource, to: DocTreeNode, place: DropPlace) => boolean
  drop: (from: DropSource, to: DocTreeNode, place: DropPlace) => void
}

type Line = { kind: 'node'; node: DocTreeNode; depth: number } | { kind: 'draft'; parent: DocTreeNode | null; depth: number }
type Editing = { kind: 'draft'; parent: string | null } | { kind: 'rename'; id: string }

/** 视口上下各多画几行：滚动时不露白 */
const OVERSCAN = 8

export class DocTreeFace {
  readonly root = document.createElement('div')
  private readonly deps: DocTreeFaceDeps
  private readonly searchEl = document.createElement('input')
  private readonly scrollEl = document.createElement('div')
  private readonly listEl = document.createElement('div')
  private readonly emptyEl = document.createElement('div')
  private readonly inputEl = document.createElement('input')
  private readonly gate = new QueryGate()
  private query = ''
  private lines: Line[] = []
  private editing: Editing | null = null
  /** 键盘停在哪一行；鼠标点过的也算 */
  private cursor: string | null = null
  private dropMark: { id: string; place: DropPlace } | null = null
  private readonly rows = new Map<string, { el: HTMLElement; sig: string }>()

  constructor(deps: DocTreeFaceDeps) {
    this.deps = deps
    this.root.className = 'doctree'

    const head = document.createElement('div')
    head.className = 'doctree-head'
    const title = document.createElement('span')
    title.className = 'doctree-title'
    title.textContent = t('ui.doctree.title')
    head.append(
      title,
      this.headButton('lucide:crosshair', 'crosshair', t('ui.doctree.locate'), () => this.deps.locate()),
      this.headButton('lucide:plus', 'plus', t('ui.doctree.newNotebook'), () => this.startDraft(null)),
      this.headButton('lucide:ellipsis', 'ellipsis', t('ui.doctree.more'), (el) => this.deps.moreMenu(el.getBoundingClientRect(), el)),
    )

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
    this.scrollEl.setAttribute('aria-label', t('ui.doctree.title'))
    this.listEl.className = 'doctree-list'
    this.scrollEl.appendChild(this.listEl)
    this.scrollEl.addEventListener('scroll', () => this.paintWindow(), { passive: true })
    this.scrollEl.addEventListener('keydown', (e) => this.onKey(e))
    this.bindPointer()
    this.bindDrag()
    // 槽变宽变高时窗口里能放的行数也变
    new ResizeObserver(() => this.paintWindow()).observe(this.scrollEl)

    this.emptyEl.className = 'doctree-empty'
    this.inputEl.className = 'doctree-input'
    this.inputEl.setAttribute('aria-label', t('ui.doctree.name'))
    this.bindInput()
    this.root.append(head, this.searchEl, this.scrollEl, this.emptyEl)
  }

  sync(): DockCard {
    this.paint()
    return { id: 'doctree', title: t('ui.doctree.title'), body: this.root }
  }

  /** 新建：先出一行命名框，回车才真的建（取消不留空页） */
  startDraft(parent: DocTreeNode | null): void {
    this.query = ''
    this.searchEl.value = ''
    if (parent) this.deps.setOpen(parent, true)
    this.editing = { kind: 'draft', parent: parent?.id ?? null }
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
    this.paintEmpty(q)
    this.paintWindow()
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
    this.emptyEl.replaceChildren(
      emptyState({
        title: t('ui.doctree.emptyTitle'),
        hint: t('ui.doctree.empty'),
        icon: 'lucide:inbox',
        primary: { label: t('ui.doctree.newNotebook'), onClick: () => this.startDraft(null) },
        ...(this.deps.goJournal
          ? { secondary: { label: t('ui.doctree.goJournal'), onClick: () => this.deps.goJournal?.() } }
          : {}),
      }),
    )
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
      const el = this.rowFor(key, line, current)
      el.style.transform = `translateY(${CSS.px(i * h).toString()})`
      desired.push(el)
    }
    syncChildren(this.listEl, desired)
    for (const key of this.rows.keys()) if (!live.has(key)) this.rows.delete(key)
  }

  private rowFor(key: string, line: Line, current: string | null): HTMLElement {
    let row = this.rows.get(key)
    if (!row) {
      row = { el: document.createElement('div'), sig: '' }
      row.el.className = 'doctree-row'
      row.el.setAttribute('role', 'treeitem')
      this.rows.set(key, row)
    }
    const { el } = row
    el.style.setProperty('--depth', String(line.depth))
    if (line.kind === 'draft') {
      if (row.sig !== 'draft') {
        row.sig = 'draft'
        const icon = document.createElement('span')
        icon.className = 'doctree-icon'
        renderIcon(icon, line.parent ? 'lucide:file-text' : 'lucide:notebook', 'file-text')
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
    el.dataset.entry = n.id
    el.draggable = !renaming
    el.setAttribute('aria-level', String(n.depth + 1))
    if (n.kids.length > 0) el.setAttribute('aria-expanded', String(open))
    else el.removeAttribute('aria-expanded')
    flag(el, 'active', n.id === current)
    flag(el, 'cursor', n.id === this.cursor)
    flag(el, 'root', n.depth === 0)
    if (this.dropMark?.id === n.id) el.dataset.drop = this.dropMark.place
    else delete el.dataset.drop
    // 内容没变就不换子节点：悬停中的按钮与正在播的过渡不被打断
    const sig = [label, icon, open, n.kids.length > 0, renaming, path, places, n.origin, n.rule?.tag, n.rule?.gone, n.rule?.count].join('|')
    if (sig === row.sig) return el
    row.sig = sig
    el.dataset.tip = [...docTreePath(n), n].map((p) => this.deps.label(p.block)).join(' / ')
    el.replaceChildren(...this.rowParts(n, { label, icon, open, renaming, path, places }))
    return el
  }

  private rowParts(
    n: DocTreeNode,
    v: { label: string; icon: string; open: boolean; renaming: boolean; path: string; places: number },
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
    const mark = this.markOf(n, v.places)
    if (mark) out.push(mark)
    const acts = document.createElement('span')
    acts.className = 'doctree-acts'
    acts.append(actButton('add', 'plus', t('ui.doctree.newChild')), actButton('menu', 'ellipsis', t('ui.doctree.more')))
    out.push(acts)
    return out
  }

  /** 行尾只说一件事：出了问题先说问题，其次自动收录的个数，再次「还放在别处」 */
  private markOf(n: DocTreeNode, places: number): HTMLElement | null {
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
    if (places < 2) return null
    el.textContent = t('ui.doctree.places', { n: places })
    el.dataset.tip = t('ui.doctree.placesTip', { n: places })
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
    if (editing.kind === 'draft') this.deps.create(editing.parent === null ? null : (tree.byId.get(editing.parent) ?? null), name)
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
      return id ? { kind: 'entry', id } : null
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

  private bindDrag(): void {
    const list = this.listEl
    const mark = (next: { id: string; place: DropPlace } | null): void => {
      if (next?.id === this.dropMark?.id && next?.place === this.dropMark?.place) return
      this.dropMark = next
      this.paintWindow()
    }
    list.addEventListener('dragstart', (e) => {
      const n = this.nodeAt(e)
      if (!n || !e.dataTransfer) return
      e.stopPropagation()
      draggingEntry = n.id
      e.dataTransfer.setData(ENTRY_MIME, n.id)
      e.dataTransfer.setData('text/plain', this.deps.label(n.block))
      e.dataTransfer.effectAllowed = 'copyMove'
    })
    list.addEventListener('dragend', () => {
      draggingEntry = null
      mark(null)
    })
    this.scrollEl.addEventListener('dragover', (e) => {
      const from = this.sourceOf(e)
      if (!from) return
      // 目录自己认领这次悬停：外层侧槽的落点含义是「开一扇窗口」，两种含义不能同时亮
      e.stopPropagation()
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
      mark(null)
      const n = at ? this.deps.tree().byId.get(at.id) : undefined
      if (at && n && this.nodeAt(e)?.id === n.id && this.deps.canDrop(from, n, at.place)) this.deps.drop(from, n, at.place)
    })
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
