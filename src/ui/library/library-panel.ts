/**
 * 「资料库」—— Quiet 风格整窗体验面（原型）。
 *
 * 布局照 Quiet：左侧安静侧栏（主页 / 全部文档 / 笔记本树 / 标签 + 外观与动效），右侧扁平纸面
 * （顶部面包屑 + 搜索 / 新建 / 卡片⇄列表滑块，下面是文件夹卡堆或长文文档页）。
 * 开时贴到 body 覆盖整窗（--ui-z-library），「返回相」/ Esc 关层即回到 Qua 原界面；
 * 数据仍只经 `LibraryProtoDeps` 读 / 写 core 块：不新建 DB、不改 schema、普通笔记大纲页不动。
 *
 * 视觉与动效只用 `--ui-lib-*` / `--ui-*` 语义 token（见 styles/library.css）：
 *   · 文件夹卡三张纸走 JS 弹簧（core/library-proto/motion.ts 参数）；
 *   · 菜单 100ms + 8px、Tooltip 150ms、Toast 400ms、滑块 180ms；
 *   · 默认「克制」，「丰富」才给侧栏/列表行与折叠加过程；系统减弱动态一律直接到位；
 *   · 外观三档：跟随系统（Quiet Neutral 亮/暗）· 暖纸 · 深色。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { LIB_DURATIONS, LIB_SPRINGS, REDUCED_MOTION_QUERY, stepSpring, type SpringState } from '../../core/library-proto/motion.ts'
import { toggleInlineMark, type LfBlockVM, type LfDocVM, type LfInlineMark, type LfKind, type LfMeta, type LfRefView } from '../../core/library-proto/longform.ts'
import type { LibDocVM, LibHomeVM, LibNotebookVM } from '../../core/library-proto/home.ts'
import type { JournalPickItem, LibraryProtoDeps } from '../../core/library-proto/types.ts'
import type { Run, TextRun, Marks } from '../../core/model/runs.ts'
import { createIcon } from '../../view/icons.ts'
import type { DockCard } from '../dock/dock.ts'

const MOTION_KEY = 'qua.longlib.motion'
const LOOK_KEY = 'qua.longlib.look'

type Look = 'auto' | 'warm' | 'dark'
type HomeView = { mode: 'home' } | { mode: 'all' } | { mode: 'notebook'; notebookId: string } | { mode: 'tag'; tagId: string }

const ic = (name: string, size: 'sm' | 'md' | 'lg' = 'sm'): HTMLSpanElement => {
  const span = document.createElement('span')
  span.className = 'lf-ic'
  span.appendChild(createIcon(name, size))
  return span
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

const button = (cls: string, tip?: string, iconName?: string): HTMLButtonElement => {
  const b = el('button', cls)
  b.type = 'button'
  if (tip) {
    b.dataset.tip = tip
    b.setAttribute('aria-label', tip)
  }
  if (iconName) b.appendChild(ic(iconName))
  return b
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

const parseDate = (iso: string): { m: number; d: number } | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? { m: Number(m[2]), d: Number(m[3]) } : null
}

interface DocTab {
  key: string
  docId: string
  pane: HTMLElement
  scroll: HTMLElement
  body: HTMLElement
  meta: HTMLElement
  title: HTMLElement
  crumbNb: HTMLElement
  crumbDoc: HTMLElement
  loading: HTMLElement
  vm: LfDocVM | null
  activeBlockId: string | null
  dirty: boolean
  commitTimer: number
  lastText: Map<string, string>
  picker: HTMLElement | null
  pickerQuery: string
  pickerAfterId: string | null
  scrollTop: number
}

interface Tab {
  key: string
  docId: string
  title: string
}

interface LfMenuItem {
  id: string
  label: string
  icon?: string
  key?: string
  danger?: boolean
  disabled?: boolean
  checked?: boolean
  sep?: boolean
  onPick?: () => void
}

interface MenuState {
  el: HTMLElement
  rows: HTMLButtonElement[]
  items: LfMenuItem[]
  active: number
  trigger: HTMLElement | null
  cleanup: () => void
}

interface ToastSpec {
  kind: 'ok' | 'warn' | 'info'
  title: string
  desc?: string
  actionLabel?: string
  onAction?: () => void
}

interface StackSpring {
  open: SpringState
  papers: SpringState[]
  dip: SpringState
  dipTarget: number
  target: number
  rest: boolean
}

interface StackBinding {
  el: HTMLElement
  state: StackSpring
  reduced: boolean
}

export class LibraryProtoFace {
  readonly root: HTMLElement
  private readonly placeholder: HTMLElement
  private readonly deps: LibraryProtoDeps
  private readonly sideNav: HTMLElement
  private readonly menuLayer: HTMLElement
  private readonly toastLayer: HTMLElement
  private readonly panesEl: HTMLElement
  private readonly tabs: Tab[] = []
  private readonly vms = new Map<string, LfDocVM>()
  private activeKey = 'home'
  private view: HomeView = { mode: 'home' }
  private query = ''
  private viewMode: 'card' | 'list' = 'card'
  private readonly expanded = new Set<string>()
  private look: Look = 'auto'
  private motionRich = false
  private mounted = false
  private homeScrollTop = 0
  private homePane!: HTMLElement
  private homeScroll!: HTMLElement
  private homeSections!: HTMLElement
  private homeCrumb!: HTMLElement
  private searchInput!: HTMLInputElement
  private segEl!: HTMLElement
  private menu: MenuState | null = null
  private promptEl: HTMLElement | null = null
  private stacks: StackBinding[] = []
  private springRaf = 0
  private springLast = 0
  private readonly reduceMq: MediaQueryList
  private readonly disposeSub: () => void

  constructor(deps: LibraryProtoDeps) {
    this.deps = deps
    this.reduceMq = window.matchMedia(REDUCED_MOTION_QUERY)
    try {
      this.motionRich = window.localStorage.getItem(MOTION_KEY) === 'rich'
      const look = window.localStorage.getItem(LOOK_KEY)
      this.look = look === 'warm' || look === 'dark' ? look : 'auto'
    } catch {
      this.motionRich = false
      this.look = 'auto'
    }
    this.root = el('div', 'lf')
    this.root.dataset.look = this.look
    this.root.dataset.motion = this.motionRich ? 'rich' : 'restrained'
    this.root.hidden = true
    this.placeholder = el('div', 'lf-dock-stub')
    this.placeholder.setAttribute('aria-hidden', 'true')
    this.sideNav = el('nav', 'lf-side-nav')
    this.sideNav.setAttribute('aria-label', t('ui.longlib.title'))
    this.panesEl = el('div', 'lf-panes')
    this.menuLayer = el('div', 'lf-menu-layer')
    this.toastLayer = el('div', 'lf-toasts')
    this.toastLayer.setAttribute('role', 'status')
    this.toastLayer.setAttribute('aria-live', 'polite')

    const main = el('main', 'lf-main')
    main.appendChild(this.panesEl)
    this.buildHome()
    const side = this.buildSidebar()
    const navBackdrop = el('div', 'lf-nav-backdrop')
    navBackdrop.hidden = true
    this.root.append(side, main, this.menuLayer, this.toastLayer)
    this.root.addEventListener('keydown', (e) => this.onRootKey(e))
    this.root.addEventListener('pointerdown', (e) => this.onRootPointer(e), true)
    this.reduceMq.addEventListener('change', this.onReduceChange)
    this.disposeSub = deps.subscribe(() => this.onExternalChange())
  }

  /** 贴到 body 并亮出；docks 在整面页签里拿到的只是隐藏占位（整窗体验面在它上面） */
  sync(): DockCard {
    if (!this.mounted) {
      this.mounted = true
      document.body.appendChild(this.root)
      this.renderSidebar()
      if (this.activeKey === 'home') this.renderHome()
      else this.refreshDoc(this.activeKey.slice(4), false)
    }
    // 已打开时 docks 的每次重画（保存/角标等）只回一个隐藏占位：不重画面板，正在编辑的焦点与光标不被打断
    this.root.hidden = false
    return { id: 'longlib', title: t('ui.longlib.title'), body: this.placeholder }
  }

  dispose(): void {
    this.disposeSub()
    this.reduceMq.removeEventListener('change', this.onReduceChange)
    if (this.springRaf) cancelAnimationFrame(this.springRaf)
    this.springRaf = 0
    this.root.remove()
  }

  private readonly onReduceChange = (): void => {
    if (!this.reduceMq.matches) return
    for (const s of this.stacks) {
      s.state.open = { x: s.state.target, v: 0 }
      s.state.papers = s.state.papers.map(() => ({ x: s.state.target, v: 0 }))
      s.state.dip = { x: 0, v: 0 }
      s.state.rest = true
      this.paintStack(s)
    }
  }

  private closeExperience(): void {
    this.closeMenu()
    this.closePrompt()
    this.mounted = false
    this.root.remove()
    this.deps.closePanel()
  }

  /* ============================================================ 侧栏 */

  private buildSidebar(): HTMLElement {
    const side = el('aside', 'lf-side')
    const head = el('div', 'lf-side-head')
    const ws = el('button', 'lf-ws-btn')
    ws.type = 'button'
    ws.setAttribute('aria-label', t('ui.longlib.preferences'))
    ws.append(ic('library', 'md'), el('span', 'lf-ws-name ui-ellipsis', t('ui.longlib.title')), ic('chevron-down'))
    ws.addEventListener('click', () => this.openWorkspaceMenu(ws))
    const close = button('lf-icon-btn lf-close', t('ui.longlib.closePanel'), 'arrow-left')
    close.addEventListener('click', () => this.closeExperience())
    head.append(ws, close)
    const foot = el('div', 'lf-side-foot')
    const settings = el('button', 'lf-side-foot-btn')
    settings.type = 'button'
    settings.append(ic('settings'), el('span', '', t('ui.longlib.preferences')))
    settings.addEventListener('click', () => this.openWorkspaceMenu(settings))
    foot.appendChild(settings)
    side.append(head, this.sideNav, foot)
    return side
  }

  private navRow(
    iconName: string,
    label: string,
    o: {
      active?: boolean
      count?: number
      depth?: number
      cls?: string
      dataset?: Record<string, string>
      onPick: () => void
      onCaret?: () => void
      caretOpen?: boolean
    },
  ): HTMLElement {
    const wrap = el('div', 'lf-nav-line')
    if (o.onCaret) {
      const caret = button('lf-nav-caret', o.caretOpen ? t('ui.longlib.collapse') : t('ui.longlib.expand'), o.caretOpen ? 'chevron-down' : 'chevron-right')
      caret.dataset.caret = '1'
      caret.addEventListener('click', (e) => {
        e.stopPropagation()
        o.onCaret!()
      })
      wrap.appendChild(caret)
    } else {
      wrap.appendChild(el('span', 'lf-nav-caret-space'))
    }
    const row = el('button', `lf-nav-row${o.cls ? ` ${o.cls}` : ''}`)
    row.type = 'button'
    if (o.active) {
      row.dataset.active = '1'
      row.setAttribute('aria-current', 'page')
    }
    if (o.depth !== undefined && o.depth > 0) row.style.paddingLeft = CSS.px(8 + o.depth * 14).toString()
    if (o.dataset) for (const [k, v] of Object.entries(o.dataset)) row.dataset[k] = v
    row.append(ic(iconName), el('span', 'lf-nav-text ui-ellipsis', label))
    if (o.count !== undefined) row.appendChild(el('span', 'lf-nav-count', String(o.count)))
    row.addEventListener('click', o.onPick)
    wrap.appendChild(row)
    return wrap
  }

  private renderSidebar(): void {
    const home = this.deps.home()
    const tags = this.deps.tags()
    const activeDocId = this.activeKey.startsWith('doc:') ? this.activeKey.slice(4) : null
    const inHome = this.activeKey === 'home'
    const q = this.query.trim()
    const frag = document.createDocumentFragment()

    frag.appendChild(
      this.navRow('house', t('ui.longlib.home'), {
        active: inHome && q === '' && this.view.mode === 'home',
        dataset: { nav: 'home' },
        onPick: () => this.goHome({ mode: 'home' }),
      }),
    )
    frag.appendChild(
      this.navRow('library', t('ui.longlib.allDocuments'), {
        active: inHome && q === '' && this.view.mode === 'all',
        count: home.docs.length,
        dataset: { nav: 'all' },
        onPick: () => this.goHome({ mode: 'all' }),
      }),
    )
    frag.appendChild(el('div', 'lf-nav-sep'))

    const activeDoc = activeDocId ? home.docs.find((d) => d.id === activeDocId) : undefined
    for (const nb of home.notebooks) {
      const selected = inHome && q === '' && this.view.mode === 'notebook' && this.view.notebookId === nb.id
      const open = this.expanded.has(nb.id) || selected || (activeDoc !== undefined && nb.docIds.includes(activeDoc.id))
      frag.appendChild(
        this.navRow(nb.virtual ? 'file-text' : 'folder', nb.name, {
          active: selected,
          count: nb.docIds.length,
          cls: 'lf-nav-folder',
          dataset: { nbId: nb.id },
          onPick: () => {
            this.expanded.add(nb.id)
            this.goHome({ mode: 'notebook', notebookId: nb.id })
          },
          onCaret: () => {
            if (open && !selected) this.expanded.delete(nb.id)
            else this.expanded.add(nb.id)
            this.renderSidebar()
          },
          caretOpen: open,
        }),
      )
      if (!open) continue
      const docsIn = nb.docIds.map((id) => home.docs.find((d) => d.id === id)).filter((d): d is LibDocVM => d !== undefined)
      const kids = (parentId: string | null, depth: number): void => {
        for (const doc of docsIn) {
          if ((doc.parentId ?? null) !== parentId) continue
          frag.appendChild(
            this.navRow('file-text', doc.title, {
              active: doc.id === activeDocId,
              depth,
              cls: 'lf-nav-doc',
              dataset: { docId: doc.id },
              onPick: () => this.openDoc(doc.id),
            }),
          )
          kids(doc.id, depth + 1)
        }
      }
      kids(null, 1)
    }

    if (tags.length > 0) {
      frag.appendChild(el('div', 'lf-nav-sep'))
      frag.appendChild(el('div', 'lf-nav-label', t('ui.longlib.tags')))
      for (const tag of tags) {
        frag.appendChild(
          this.navRow('hash', tag.name, {
            active: inHome && q === '' && this.view.mode === 'tag' && this.view.tagId === tag.id,
            count: tag.count,
            cls: 'lf-nav-tag',
            dataset: { tagId: tag.id },
            onPick: () => this.goHome({ mode: 'tag', tagId: tag.id }),
          }),
        )
      }
    }
    this.sideNav.replaceChildren(frag)
  }

  private goHome(view: HomeView): void {
    this.view = view
    this.query = ''
    if (this.searchInput) this.searchInput.value = ''
    this.homeScrollTop = 0
    this.activateTab('home')
  }

  /* ============================================================ 导航（首页 ↔ 文档） */

  private activateTab(key: string): void {
    const tab = key === 'home' ? null : this.tabs.find((x) => x.key === key) ?? null
    if (key !== 'home' && !tab) return
    this.activeKey = key
    this.homePane.hidden = key !== 'home'
    for (const pane of Array.from(this.panesEl.querySelectorAll<HTMLElement>(':scope > .lf-doc'))) {
      pane.hidden = pane.dataset.docId !== tab?.docId
    }
    if (key === 'home') {
      this.renderHome()
      this.homeScroll.scrollTop = this.homeScrollTop
    } else if (tab) {
      this.refreshDoc(tab.docId, false)
    }
    this.renderSidebar()
  }

  private openDoc(docId: string): void {
    const key = `doc:${docId}`
    if (!this.tabs.some((x) => x.key === key)) {
      const doc = this.deps.home().docs.find((d) => d.id === docId)
      this.tabs.push({ key, docId, title: doc?.title ?? t('ui.longlib.docTitleFallback') })
      const pane = this.buildDocPane(docId)
      this.panesEl.appendChild(pane)
    }
    const doc = this.deps.home().docs.find((d) => d.id === docId)
    if (doc) this.expanded.add(doc.notebookId)
    this.activateTab(key)
  }

  private closeDocTab(key: string): void {
    const at = this.tabs.findIndex((x) => x.key === key)
    if (at < 0) return
    const [tab] = this.tabs.splice(at, 1)
    const docId = tab!.docId
    this.vms.delete(docId)
    this.panesEl.querySelector<HTMLElement>(`:scope > .lf-doc[data-doc-id="${CSS.escape(docId)}"]`)?.remove()
    if (this.activeKey === key) this.goHome(this.view)
    else this.renderSidebar()
  }

  private docTab(docId: string): DocTab | null {
    const key = `doc:${docId}`
    const tab = this.tabs.find((x) => x.key === key)
    if (!tab) return null
    const pane = this.panesEl.querySelector<HTMLElement>(`:scope > .lf-doc[data-doc-id="${CSS.escape(docId)}"]`)
    if (!pane) return null
    return {
      key,
      docId,
      pane,
      scroll: pane.querySelector<HTMLElement>('.lf-doc-scroll')!,
      body: pane.querySelector<HTMLElement>('.lf-body')!,
      meta: pane.querySelector<HTMLElement>('.lf-doc-meta')!,
      title: pane.querySelector<HTMLElement>('.lf-doc-title')!,
      crumbNb: pane.querySelector<HTMLElement>('[data-crumb="nb"]')!,
      crumbDoc: pane.querySelector<HTMLElement>('[data-crumb="doc"]')!,
      loading: pane.querySelector<HTMLElement>('.lf-doc-loading')!,
      vm: this.vms.get(docId) ?? null,
      activeBlockId: null,
      dirty: false,
      commitTimer: 0,
      lastText: new Map(),
      picker: null,
      pickerQuery: '',
      pickerAfterId: null,
      scrollTop: 0,
    }
  }

  /* ============================================================ 首页 */

  private buildHome(): void {
    this.homePane = el('section', 'lf-pane lf-home')
    this.homePane.dataset.pane = 'home'
    const top = el('header', 'lf-top')
    this.homeCrumb = el('nav', 'lf-crumb')
    this.homeCrumb.setAttribute('aria-label', t('ui.longlib.title'))
    const actions = el('div', 'lf-top-actions')

    const search = el('div', 'lf-top-search')
    search.appendChild(ic('search'))
    this.searchInput = el('input', 'lf-search-input')
    this.searchInput.type = 'search'
    this.searchInput.placeholder = t('ui.longlib.searchPages')
    this.searchInput.setAttribute('aria-label', t('ui.longlib.searchPages'))
    this.searchInput.addEventListener('input', () => {
      this.query = this.searchInput.value
      this.homeScrollTop = 0
      this.renderHome()
      this.renderSidebar()
    })
    this.searchInput.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape') {
        e.preventDefault()
        this.clearSearch()
        this.searchInput.blur()
      }
    })
    search.appendChild(this.searchInput)
    actions.appendChild(search)

    this.segEl = el('div', 'lf-seg')
    this.segEl.dataset.mode = this.viewMode
    this.segEl.setAttribute('role', 'group')
    this.segEl.setAttribute('aria-label', `${t('ui.longlib.viewCard')} / ${t('ui.longlib.viewList')}`)
    const thumb = el('span', 'lf-seg-thumb')
    thumb.setAttribute('aria-hidden', 'true')
    const cardBtn = button('lf-seg-btn')
    cardBtn.dataset.mode = 'card'
    cardBtn.append(ic('layout-grid'), el('span', '', t('ui.longlib.viewCard')))
    const listBtn = button('lf-seg-btn')
    listBtn.dataset.mode = 'list'
    listBtn.append(ic('list'), el('span', '', t('ui.longlib.viewList')))
    for (const b of [cardBtn, listBtn]) {
      b.addEventListener('click', () => this.setViewMode(b.dataset.mode === 'list' ? 'list' : 'card'))
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        const next = this.viewMode === 'card' ? 'list' : 'card'
        this.setViewMode(next)
        ;(next === 'card' ? cardBtn : listBtn).focus()
      })
    }
    this.segEl.append(thumb, cardBtn, listBtn)
    actions.appendChild(this.segEl)

    const newBtn = button('lf-top-btn lf-new-btn', t('ui.longlib.new'), 'plus')
    newBtn.addEventListener('click', () => this.openNewMenu(newBtn))
    const more = button('lf-icon-btn lf-home-more', t('ui.longlib.more'), 'ellipsis')
    more.addEventListener('click', () => this.openHomeMenu(more))
    actions.append(newBtn, more)
    top.append(this.homeCrumb, actions)

    this.homeScroll = el('div', 'lf-home-scroll')
    this.homeScroll.addEventListener('scroll', () => {
      this.homeScrollTop = this.homeScroll.scrollTop
    })
    this.homeSections = el('div', 'lf-home-inner')
    this.homeScroll.appendChild(this.homeSections)
    this.homePane.append(top, this.homeScroll)
    this.panesEl.appendChild(this.homePane)
  }

  private clearSearch(): void {
    this.query = ''
    this.searchInput.value = ''
    this.homeScrollTop = 0
    this.renderHome()
    this.renderSidebar()
  }

  private currentNotebookId(): string | null {
    const home = this.deps.home()
    if (this.activeKey.startsWith('doc:')) {
      const doc = home.docs.find((d) => d.id === this.activeKey.slice(4))
      const nb = doc ? home.notebooks.find((n) => n.id === doc.notebookId) : undefined
      return nb && !nb.virtual ? nb.id : null
    }
    const view = this.view
    if (view.mode === 'notebook') {
      const nb = home.notebooks.find((n) => n.id === view.notebookId)
      return nb && !nb.virtual ? nb.id : null
    }
    return null
  }

  private setViewMode(mode: 'card' | 'list'): void {
    if (this.viewMode === mode) return
    this.viewMode = mode
    this.segEl.dataset.mode = mode
    this.segEl.querySelectorAll<HTMLElement>('.lf-seg-btn').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false'))
    this.homeScrollTop = 0
    this.renderHome()
  }

  private renderHomeTopbar(home: LibHomeVM): void {
    const frag = document.createDocumentFragment()
    const sep = (): HTMLElement => el('span', 'lf-crumb-sep', '/')
    const link = (label: string, onClick: () => void): HTMLButtonElement => {
      const b = el('button', 'lf-crumb-link ui-ellipsis', label)
      b.type = 'button'
      b.addEventListener('click', onClick)
      return b
    }
    frag.appendChild(link(t('ui.longlib.title'), () => this.goHome({ mode: 'home' })))
    frag.appendChild(sep())
    const q = this.query.trim()
    const view = this.view
    if (q !== '') {
      frag.appendChild(el('span', 'lf-crumb-now ui-ellipsis', t('ui.longlib.searchResult', { q })))
    } else if (view.mode === 'notebook') {
      const nb = home.notebooks.find((n) => n.id === view.notebookId)
      frag.appendChild(el('span', 'lf-crumb-now ui-ellipsis', nb?.name ?? ''))
    } else if (view.mode === 'tag') {
      const tag = this.deps.tags().find((x) => x.id === view.tagId)
      frag.appendChild(el('span', 'lf-crumb-now ui-ellipsis', `#${tag?.name ?? ''}`))
    } else {
      frag.appendChild(el('span', 'lf-crumb-now ui-ellipsis', t(view.mode === 'all' ? 'ui.longlib.allDocuments' : 'ui.longlib.home')))
    }
    this.homeCrumb.replaceChildren(frag)
    if (this.searchInput.value !== this.query) this.searchInput.value = this.query
  }

  private renderHome(): void {
    const home = this.deps.home()
    const tags = this.deps.tags()
    let view: HomeView = this.view
    if (view.mode === 'notebook') {
      const id = view.notebookId
      if (!home.notebooks.some((n) => n.id === id)) view = { mode: 'home' }
    }
    if (view.mode === 'tag') {
      const id = view.tagId
      if (!tags.some((x) => x.id === id)) view = { mode: 'home' }
    }
    this.view = view
    this.renderHomeTopbar(home)
    this.segEl.dataset.mode = this.viewMode
    this.segEl.querySelectorAll<HTMLElement>('.lf-seg-btn').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === this.viewMode ? 'true' : 'false'))

    const q = this.query.trim().toLowerCase()
    const match = (d: LibDocVM): boolean => q === '' || d.title.toLowerCase().includes(q) || d.excerpt.toLowerCase().includes(q)
    let folders: LibNotebookVM[] = []
    let docs: LibDocVM[] = []
    let emptyText = ''
    if (q !== '') {
      docs = home.docs.filter(match)
      emptyText = t('ui.longlib.searchEmpty', { q: this.query.trim() })
    } else if (view.mode === 'home') {
      folders = home.notebooks.filter((n) => !n.virtual)
      docs = home.docs.filter((d) => d.notebookId === 'unsorted')
    } else if (view.mode === 'all') {
      docs = [...home.docs].sort((a, b) => b.updatedAt - a.updatedAt)
    } else if (view.mode === 'notebook') {
      const nb = home.notebooks.find((n) => n.id === view.notebookId)
      docs = nb ? nb.docIds.map((id) => home.docs.find((d) => d.id === id)).filter((d): d is LibDocVM => d !== undefined) : []
    } else {
      docs = home.docs.filter((d) => d.tags.includes(view.tagId))
    }

    const frag = document.createDocumentFragment()
    if (this.viewMode === 'card') {
      const grid = el('div', 'lf-grid')
      if (q === '' && view.mode === 'home') {
        grid.appendChild(this.buildNewFolderCard())
        for (const nb of folders) grid.appendChild(this.buildFolderCard(nb, home))
        if (docs.length > 0) {
          grid.appendChild(el('div', 'lf-grid-label', `${t('ui.longlib.unsorted')} · ${t('ui.longlib.count', { n: docs.length })}`))
          for (const d of docs) grid.appendChild(this.buildDocCard(d, home))
        }
      } else {
        for (const d of docs) grid.appendChild(this.buildDocCard(d, home))
      }
      frag.appendChild(grid)
    } else {
      const list = el('div', 'lf-list')
      const head = el('div', 'lf-list-head')
      head.append(
        el('span', '', t('ui.longlib.colName')),
        el('span', '', t('ui.longlib.colPlace')),
        el('span', '', t('ui.longlib.colUpdated')),
        el('span', ''),
      )
      list.appendChild(head)
      if (q === '' && view.mode === 'home') {
        for (const nb of folders) list.appendChild(this.buildFolderRow(nb, home))
        if (docs.length > 0) {
          const sub = el('div', 'lf-list-sep', `${t('ui.longlib.unsorted')} · ${t('ui.longlib.count', { n: docs.length })}`)
          list.appendChild(sub)
        }
      }
      for (const d of docs) list.appendChild(this.buildDocRow(d, home))
      frag.appendChild(list)
    }
    if (folders.length === 0 && docs.length === 0) frag.appendChild(this.buildEmpty(emptyText !== '' ? emptyText : view.mode === 'notebook' ? t('ui.longlib.emptyNotebook') : t('ui.longlib.empty')))
    this.homeSections.replaceChildren(frag)
    this.stacks = []
    this.bindStacks()
    this.homeScroll.scrollTop = this.homeScrollTop
  }

  private buildEmpty(text: string): HTMLElement {
    const empty = el('div', 'lf-empty')
    empty.appendChild(el('p', 'lf-empty-text', text))
    const actions = el('div', 'lf-empty-acts')
    const nbBtn = el('button', 'lf-btn lf-btn-ghost')
    nbBtn.type = 'button'
    nbBtn.append(ic('plus'), el('span', '', t('ui.longlib.newNotebook')))
    nbBtn.addEventListener('click', () => this.promptNewNotebook())
    const pgBtn = el('button', 'lf-btn lf-btn-primary')
    pgBtn.type = 'button'
    pgBtn.append(ic('plus'), el('span', '', t('ui.longlib.newPage')))
    pgBtn.addEventListener('click', () => this.promptNewPage(this.currentNotebookId()))
    const exBtn = el('button', 'lf-btn lf-btn-ghost')
    exBtn.type = 'button'
    exBtn.dataset.libExample = '1'
    exBtn.append(ic('sparkles'), el('span', '', t('ui.longlib.loadExample')))
    exBtn.addEventListener('click', () => void this.loadExample())
    actions.append(pgBtn, nbBtn, exBtn)
    empty.appendChild(actions)
    return empty
  }

  private buildNewFolderCard(): HTMLElement {
    const card = el('div', 'lf-folder lf-folder-new')
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.setAttribute('aria-label', t('ui.longlib.newNotebook'))
    const plus = el('span', 'lf-new-circle')
    plus.appendChild(ic('plus', 'md'))
    card.append(plus, el('span', 'lf-new-folder-label', t('ui.longlib.newNotebook')))
    const ex = el('button', 'lf-new-folder-example', t('ui.longlib.loadExample'))
    ex.type = 'button'
    ex.dataset.libExample = '1'
    ex.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.loadExample()
    })
    card.appendChild(ex)
    card.addEventListener('click', () => this.promptNewNotebook())
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        this.promptNewNotebook()
      }
    })
    return card
  }

  private buildFolderCard(n: LibNotebookVM, home: LibHomeVM): HTMLElement {
    const docsIn = n.docIds.map((id) => home.docs.find((d) => d.id === id)).filter((d): d is LibDocVM => d !== undefined)
    const card = el('div', 'lf-folder')
    card.dataset.nbId = n.id
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.setAttribute('aria-label', `${n.name} · ${t('ui.longlib.count', { n: n.docIds.length })}`)
    const stage = el('div', 'lf-folder-stage')
    stage.setAttribute('aria-hidden', 'true')
    for (let i = 2; i >= 0; i--) {
      const doc = docsIn[i]
      const paper = el('div', `lf-folder-paper p${i}`)
      if (doc) {
        paper.append(el('div', 'lf-fp-title', doc.title), el('div', 'lf-fp-lines', doc.excerpt !== '' ? doc.excerpt : t('ui.longlib.noExcerpt')))
      } else {
        paper.append(el('div', 'lf-fp-title', n.name), el('div', 'lf-fp-lines lf-fp-blank'))
      }
      stage.appendChild(paper)
    }
    const front = el('div', 'lf-folder-front')
    const info = el('div', 'lf-folder-info')
    info.append(el('div', 'lf-folder-name ui-ellipsis', n.name), el('div', 'lf-folder-meta', t('ui.longlib.count', { n: n.docIds.length })))
    front.appendChild(info)
    const acts = el('div', 'lf-folder-acts')
    const add = button('lf-round-btn lf-folder-add', t('ui.longlib.newPage'), 'plus')
    add.addEventListener('click', (e) => {
      e.stopPropagation()
      this.promptNewPage(n.virtual ? null : n.id)
    })
    const more = button('lf-round-btn lf-folder-more', t('ui.longlib.more'), 'ellipsis')
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openNotebookMenu(n, more)
    })
    acts.append(add, more)
    card.append(stage, front, acts)
    const enter = (): void => {
      this.expanded.add(n.id)
      this.goHome({ mode: 'notebook', notebookId: n.id })
    }
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.lf-folder-acts')) return
      enter()
    })
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        enter()
      }
    })
    return card
  }

  private buildFolderRow(n: LibNotebookVM, home: LibHomeVM): HTMLElement {
    const row = el('div', 'lf-row lf-row-folder')
    row.dataset.nbId = n.id
    row.tabIndex = 0
    row.setAttribute('role', 'button')
    row.append(ic('folder'), el('span', 'lf-row-title ui-ellipsis', n.name), el('span', 'lf-row-nb ui-ellipsis', t('ui.longlib.count', { n: n.docIds.length })))
    const latest = n.docIds.reduce((m, id) => Math.max(m, home.docs.find((d) => d.id === id)?.updatedAt ?? 0), 0)
    row.append(el('time', 'lf-row-date', latest > 0 ? this.dateTight(latest) : ''))
    const more = button('lf-row-more', t('ui.longlib.more'), 'ellipsis')
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openNotebookMenu(n, more)
    })
    row.appendChild(more)
    const enter = (): void => {
      this.expanded.add(n.id)
      this.goHome({ mode: 'notebook', notebookId: n.id })
    }
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.lf-row-more')) return
      enter()
    })
    row.addEventListener('keydown', (e) => {
      if (e.target !== row) return
      if (e.key === 'Enter') {
        e.preventDefault()
        enter()
      }
    })
    return row
  }

  private buildDocCard(d: LibDocVM, home: LibHomeVM): HTMLElement {
    const card = el('article', 'lf-card')
    card.dataset.docId = d.id
    card.tabIndex = 0
    const top = el('div', 'lf-card-top')
    top.appendChild(ic('file-text', 'md'))
    const more = button('lf-card-more', t('ui.longlib.more'), 'ellipsis')
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openDocMenu(d, more)
    })
    top.appendChild(more)
    const title = el('h3', 'lf-card-title', d.title)
    const ex = el('p', 'lf-card-excerpt', d.excerpt)
    const foot = el('footer', 'lf-card-foot')
    const nbName = home.notebooks.find((n) => n.id === d.notebookId)?.name ?? ''
    const chip = el('span', 'lf-chip')
    chip.append(ic('notebook'), el('span', 'lf-chip-t ui-ellipsis', nbName))
    const right = el('span', 'lf-card-foot-r')
    if (d.subpages > 0) right.appendChild(el('span', 'lf-card-sub', t('ui.longlib.subpages', { n: d.subpages })))
    right.appendChild(el('time', 'lf-card-date', this.dateTight(d.updatedAt)))
    foot.append(chip, right)
    card.append(top, title, ex, foot)
    card.addEventListener('click', () => this.openDoc(d.id))
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return
      if (e.key === 'Enter') {
        e.preventDefault()
        this.openDoc(d.id)
      } else if (e.key === 'F2') {
        e.preventDefault()
        this.promptRename(d)
      }
    })
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openDocMenu(d, card, { x: e.clientX, y: e.clientY })
    })
    return card
  }

  private buildDocRow(d: LibDocVM, home: LibHomeVM): HTMLElement {
    const row = el('div', 'lf-row')
    row.dataset.docId = d.id
    row.tabIndex = 0
    row.setAttribute('role', 'button')
    row.append(ic('file-text'), el('span', 'lf-row-title ui-ellipsis', d.title))
    const nbName = home.notebooks.find((n) => n.id === d.notebookId)?.name ?? ''
    row.append(el('span', 'lf-row-nb ui-ellipsis', nbName), el('time', 'lf-row-date', this.dateTight(d.updatedAt)))
    const more = button('lf-row-more', t('ui.longlib.more'), 'ellipsis')
    more.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openDocMenu(d, more)
    })
    row.appendChild(more)
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.lf-row-more')) return
      this.openDoc(d.id)
    })
    row.addEventListener('keydown', (e) => {
      if (e.target !== row) return
      if (e.key === 'Enter') {
        e.preventDefault()
        this.openDoc(d.id)
      } else if (e.key === 'F2') {
        e.preventDefault()
        this.promptRename(d)
      }
    })
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openDocMenu(d, row, { x: e.clientX, y: e.clientY })
    })
    return row
  }

  /* ---------------------------------------------------------- 文件夹卡弹簧（三纸 + 前片后仰 + 按下回弹） */

  private bindStacks(): void {
    for (const card of Array.from(this.homeSections.querySelectorAll<HTMLElement>('.lf-folder[data-nb-id]'))) {
      const state: StackSpring = {
        open: { x: 0, v: 0 },
        papers: LIB_SPRINGS.papers.map(() => ({ x: 0, v: 0 })),
        dip: { x: 0, v: 0 },
        dipTarget: 0,
        target: 0,
        rest: true,
      }
      const binding: StackBinding = { el: card, state, reduced: this.reduceMq.matches }
      this.stacks.push(binding)
      card.addEventListener('pointerenter', () => {
        state.target = 1
        this.pokeStack(binding)
      })
      card.addEventListener('pointerleave', () => {
        state.target = 0
        state.dipTarget = 0
        this.pokeStack(binding)
      })
      card.addEventListener('pointerdown', (e) => {
        if ((e.target as HTMLElement).closest('.lf-folder-acts')) return
        if (binding.reduced) return
        state.dipTarget = 1
        state.rest = false
        this.kickSpring()
      })
      card.addEventListener('pointerup', () => {
        if (binding.reduced) return
        state.dipTarget = 0
        state.rest = false
        this.kickSpring()
      })
      card.addEventListener('pointercancel', () => {
        state.dipTarget = 0
        this.pokeStack(binding)
      })
      card.addEventListener('focusin', () => {
        state.target = 1
        this.pokeStack(binding)
      })
      card.addEventListener('focusout', () => {
        if (card.contains(document.activeElement)) return
        state.target = 0
        this.pokeStack(binding)
      })
    }
  }

  private pokeStack(b: StackBinding): void {
    if (b.reduced) {
      const x = b.state.target
      b.state.open = { x, v: 0 }
      b.state.papers = b.state.papers.map(() => ({ x, v: 0 }))
      b.state.dip = { x: 0, v: 0 }
      b.state.rest = true
      this.paintStack(b)
      return
    }
    b.state.rest = false
    this.kickSpring()
  }

  private kickSpring(): void {
    if (this.springRaf) return
    this.springLast = performance.now()
    const tick = (now: number): void => {
      this.springRaf = 0
      const dt = Math.min(0.032, Math.max(0.001, (now - this.springLast) / 1000))
      this.springLast = now
      let alive = false
      for (const b of this.stacks) {
        if (!b.el.isConnected) continue
        const s = b.state
        if (s.rest) continue
        if (b.reduced || this.reduceMq.matches) {
          s.open = { x: s.target, v: 0 }
          s.papers = s.papers.map(() => ({ x: s.target, v: 0 }))
          s.dip = { x: 0, v: 0 }
          s.rest = true
          this.paintStack(b)
          continue
        }
        s.open = stepSpring(s.open, s.target, LIB_SPRINGS.open, dt)
        s.papers = s.papers.map((p, i) => stepSpring(p, s.target, LIB_SPRINGS.papers[i]!, dt))
        s.dip = stepSpring(s.dip, s.dipTarget, LIB_SPRINGS.dip, dt)
        this.paintStack(b)
        const still =
          Math.abs(s.open.x - s.target) < 0.002 &&
          Math.abs(s.open.v) < 0.01 &&
          s.papers.every((p) => Math.abs(p.x - s.target) < 0.002 && Math.abs(p.v) < 0.01) &&
          Math.abs(s.dip.x - s.dipTarget) < 0.002 &&
          Math.abs(s.dip.v) < 0.01
        if (still && s.target === 0 && s.dipTarget === 0) {
          s.open = { x: 0, v: 0 }
          s.papers = s.papers.map(() => ({ x: 0, v: 0 }))
          s.dip = { x: 0, v: 0 }
          s.rest = true
          this.paintStack(b)
        } else alive = true
      }
      if (alive) this.springRaf = requestAnimationFrame(tick)
    }
    this.springRaf = requestAnimationFrame(tick)
  }

  private paintStack(b: StackBinding): void {
    const s = b.state
    b.el.style.setProperty('--lf-open', s.open.x.toFixed(4))
    b.el.style.setProperty('--lf-dip', s.dip.x.toFixed(4))
    s.papers.forEach((p, i) => b.el.style.setProperty(`--lf-p${i}`, p.x.toFixed(4)))
  }

  /* ---------------------------------------------------------- 菜单 */

  private openWorkspaceMenu(trigger: HTMLElement): void {
    const items: LfMenuItem[] = [
      { id: 'look-auto', label: t('ui.longlib.lookAuto'), icon: 'monitor', checked: this.look === 'auto', onPick: () => this.setLook('auto') },
      { id: 'look-warm', label: t('ui.longlib.lookWarm'), icon: 'book-open', checked: this.look === 'warm', onPick: () => this.setLook('warm') },
      { id: 'look-dark', label: t('ui.longlib.lookDark'), icon: 'moon', checked: this.look === 'dark', onPick: () => this.setLook('dark') },
      { id: 'sep1', label: '', sep: true },
      {
        id: 'motion',
        label: t('ui.longlib.menu.motion', { mode: this.motionRich ? t('ui.longlib.motion.rich') : t('ui.longlib.motion.restrained') }),
        icon: 'sparkles',
        checked: this.motionRich,
        onPick: () => this.toggleMotion(),
      },
      { id: 'sep2', label: '', sep: true },
      { id: 'example', label: t('ui.longlib.loadExample'), icon: 'sparkles', onPick: () => void this.loadExample() },
      { id: 'export', label: t('ui.longlib.menu.export'), icon: 'download', onPick: () => this.exportToast() },
      { id: 'sep3', label: '', sep: true },
      { id: 'close', label: t('ui.longlib.closePanel'), icon: 'arrow-left', onPick: () => this.closeExperience() },
    ]
    const r = trigger.getBoundingClientRect()
    this.openMenu(items, r, trigger, null)
  }

  private openHomeMenu(trigger: HTMLElement): void {
    const items: LfMenuItem[] = [
      { id: 'export', label: t('ui.longlib.menu.export'), icon: 'download', onPick: () => this.exportToast() },
      { id: 'example', label: t('ui.longlib.loadExample'), icon: 'sparkles', onPick: () => void this.loadExample() },
      { id: 'sep1', label: '', sep: true },
      { id: 'motion', label: t('ui.longlib.menu.motion', { mode: this.motionRich ? t('ui.longlib.motion.rich') : t('ui.longlib.motion.restrained') }), icon: 'sparkles', onPick: () => this.toggleMotion() },
      { id: 'look', label: t('ui.longlib.preferences'), icon: 'settings', onPick: () => {
        const ws = this.root.querySelector<HTMLElement>('.lf-ws-btn')
        const anchor = this.menu?.el.getBoundingClientRect() ?? trigger.getBoundingClientRect()
        this.openMenu(this.workspaceItems(), anchor, ws ?? trigger, null)
      } },
      { id: 'sep2', label: '', sep: true },
      { id: 'close', label: t('ui.longlib.closePanel'), icon: 'arrow-left', onPick: () => this.closeExperience() },
    ]
    this.openMenu(items, trigger.getBoundingClientRect(), trigger, null)
  }

  private workspaceItems(): LfMenuItem[] {
    return [
      { id: 'look-auto', label: t('ui.longlib.lookAuto'), icon: 'monitor', checked: this.look === 'auto', onPick: () => this.setLook('auto') },
      { id: 'look-warm', label: t('ui.longlib.lookWarm'), icon: 'book-open', checked: this.look === 'warm', onPick: () => this.setLook('warm') },
      { id: 'look-dark', label: t('ui.longlib.lookDark'), icon: 'moon', checked: this.look === 'dark', onPick: () => this.setLook('dark') },
      { id: 'sep1', label: '', sep: true },
      { id: 'motion', label: t('ui.longlib.menu.motion', { mode: this.motionRich ? t('ui.longlib.motion.rich') : t('ui.longlib.motion.restrained') }), icon: 'sparkles', onPick: () => this.toggleMotion() },
    ]
  }

  private openNewMenu(trigger: HTMLElement): void {
    const nbId = this.currentNotebookId()
    const items: LfMenuItem[] = [
      { id: 'page', label: t('ui.longlib.newPage'), icon: 'file-plus', key: '⌘N', onPick: () => this.promptNewPage(nbId) },
      { id: 'notebook', label: t('ui.longlib.newNotebook'), icon: 'notebook', onPick: () => this.promptNewNotebook() },
      { id: 'sep', label: '', sep: true },
      { id: 'example', label: t('ui.longlib.loadExample'), icon: 'sparkles', onPick: () => void this.loadExample() },
    ]
    this.openMenu(items, trigger.getBoundingClientRect(), trigger, null)
  }

  private openNotebookMenu(n: LibNotebookVM, trigger: HTMLElement): void {
    const items: LfMenuItem[] = [
      { id: 'open', label: t('ui.longlib.menu.open'), icon: 'folder', key: '↵', onPick: () => {
        this.expanded.add(n.id)
        this.goHome({ mode: 'notebook', notebookId: n.id })
      } },
    ]
    if (!n.virtual) {
      const nb = this.deps.home().notebooks.find((x) => x.id === n.id)
      items.push(
        { id: 'newdoc', label: t('ui.longlib.menu.newDoc'), icon: 'file-plus', onPick: () => this.promptNewPage(n.id) },
        { id: 'rename', label: t('ui.longlib.menu.rename'), icon: 'pencil', key: 'F2', onPick: () => { if (nb?.blockId) this.promptRename({ id: nb.blockId, title: n.name }) } },
        { id: 'sep', label: '', sep: true },
        { id: 'del', label: t('ui.longlib.menu.deleteNb'), icon: 'trash-2', danger: true, onPick: () => { if (nb?.blockId) this.removeNotebook(nb.blockId, n.name) } },
      )
    }
    this.openMenu(items, trigger.getBoundingClientRect(), trigger, null)
  }

  private openDocMenu(d: LibDocVM, trigger: HTMLElement, at?: { x: number; y: number }): void {
    const short: LfMenuItem[] = [
      { id: 'open', label: t('ui.longlib.menu.open'), icon: 'file-text', key: '↵', onPick: () => this.openDoc(d.id) },
      { id: 'rename', label: t('ui.longlib.menu.rename'), icon: 'pencil', key: 'F2', onPick: () => this.promptRename(d) },
      { id: 'move', label: t('ui.longlib.menu.move'), icon: 'folder', key: '⇧M', onPick: () => this.openMoveMenu(d, trigger) },
      { id: 'copy', label: t('ui.longlib.menu.copyLink'), icon: 'link', key: '⌘L', onPick: () => this.copyLink(d) },
      { id: 'del', label: t('ui.longlib.menu.delete'), icon: 'trash-2', key: '⌫', danger: true, onPick: () => this.deleteDoc(d) },
      { id: 'sep', label: '', sep: true },
      { id: 'full', label: t('ui.longlib.menu.full'), icon: 'ellipsis', onPick: () => this.openFullMenu(d, trigger) },
    ]
    const rect = at ? ({ left: at.x, right: at.x, top: at.y, bottom: at.y, width: 0, height: 0 } as DOMRect) : trigger.getBoundingClientRect()
    this.openMenu(short, rect, trigger, null)
  }

  private openDocPageMenu(docId: string, trigger: HTMLElement): void {
    const d = this.deps.home().docs.find((x) => x.id === docId)
    if (!d) return
    const items: LfMenuItem[] = [
      { id: 'rename', label: t('ui.longlib.menu.rename'), icon: 'pencil', key: 'F2', onPick: () => this.promptRename(d) },
      { id: 'move', label: t('ui.longlib.menu.move'), icon: 'folder', key: '⇧M', onPick: () => this.openMoveMenu(d, trigger) },
      { id: 'copy', label: t('ui.longlib.menu.copyLink'), icon: 'link', key: '⌘L', onPick: () => this.copyLink(d) },
      { id: 'sep1', label: '', sep: true },
      { id: 'full', label: t('ui.longlib.menu.full'), icon: 'ellipsis', onPick: () => this.openFullMenu(d, trigger) },
      { id: 'sep2', label: '', sep: true },
      { id: 'del', label: t('ui.longlib.menu.delete'), icon: 'trash-2', key: '⌫', danger: true, onPick: () => this.deleteDoc(d) },
    ]
    this.openMenu(items, trigger.getBoundingClientRect(), trigger, null)
  }

  private openFullMenu(d: LibDocVM, trigger: HTMLElement): void {
    const notWired = (name: string): void => {
      this.toast({ kind: 'info', title: t('ui.longlib.toast.notWired'), desc: t('ui.longlib.toast.notWiredDesc', { name }) })
    }
    const full: LfMenuItem[] = [
      { id: 'open', label: t('ui.longlib.menu.open'), icon: 'file-text', key: '↵', onPick: () => this.openDoc(d.id) },
      { id: 'right', label: t('ui.longlib.menu.openRight'), icon: 'panel-right', key: '⇧↵', onPick: () => notWired(t('ui.longlib.menu.openRight')) },
      { id: 'child', label: t('ui.longlib.menu.newChild'), icon: 'file-plus', key: '⌘N', onPick: () => this.promptNewChild(d) },
      { id: 'rename', label: t('ui.longlib.menu.rename'), icon: 'pencil', key: 'F2', onPick: () => this.promptRename(d) },
      { id: 'move', label: t('ui.longlib.menu.move'), icon: 'folder', onPick: () => this.openMoveMenu(d, trigger) },
      { id: 'collect', label: t('ui.longlib.menu.collect'), icon: 'hash', onPick: () => notWired(t('ui.longlib.menu.collect')) },
      { id: 'export', label: t('ui.longlib.menu.export'), icon: 'download', onPick: () => this.exportToast() },
      { id: 'locate', label: t('ui.longlib.menu.locate'), icon: 'list-tree', onPick: () => {
        this.expanded.add(d.notebookId)
        this.goHome({ mode: 'notebook', notebookId: d.notebookId })
        this.toast({ kind: 'ok', title: t('ui.longlib.menu.locate'), desc: d.title })
      } },
      { id: 'copy', label: t('ui.longlib.menu.copyLink'), icon: 'link', key: '⌘L', onPick: () => this.copyLink(d) },
      { id: 'del', label: t('ui.longlib.menu.delete'), icon: 'trash-2', key: '⌫', danger: true, onPick: () => this.deleteDoc(d) },
    ]
    const anchor = this.menu?.el.getBoundingClientRect() ?? trigger.getBoundingClientRect()
    this.openMenu(full, anchor, trigger, t('ui.longlib.menu.fullTitle'))
  }

  private openMoveMenu(d: LibDocVM, trigger: HTMLElement): void {
    const home = this.deps.home()
    const targets = home.notebooks.filter((n) => n.id !== d.notebookId)
    const items: LfMenuItem[] =
      targets.length === 0
        ? [{ id: 'none', label: t('ui.longlib.menu.moveEmpty'), disabled: true }]
        : targets.map((n) => ({
            id: n.id,
            label: n.name,
            icon: n.virtual ? 'file-text' : 'notebook',
            onPick: () => {
              this.deps.moveDoc(d.id, n.id)
              this.expanded.add(n.id)
              if (this.view.mode === 'notebook' && this.view.notebookId === d.notebookId) this.view = { mode: 'home' }
              this.renderHome()
              this.renderSidebar()
              this.toast({ kind: 'ok', title: t('ui.longlib.menu.move'), desc: `${d.title} → ${n.name}` })
            },
          }))
    this.openMenu(items, trigger.getBoundingClientRect(), trigger, t('ui.longlib.menu.moveTitle'))
  }

  private openMenu(items: LfMenuItem[], anchor: DOMRect, trigger: HTMLElement | null, title: string | null): void {
    this.closeMenu()
    const rootRect = this.root.getBoundingClientRect()
    const menu = el('div', 'lf-menu')
    menu.setAttribute('role', 'menu')
    if (title) menu.appendChild(el('div', 'lf-menu-title', title))
    const rows: HTMLButtonElement[] = []
    const state: MenuState = { el: menu, rows, items, active: -1, trigger, cleanup: () => {} }
    const setActive = (i: number): void => {
      state.active = i
      rows.forEach((r, idx) => {
        if (idx === i) r.dataset.active = '1'
        else delete r.dataset.active
      })
    }
    for (const item of items) {
      if (item.sep) {
        const sep = el('div', 'lf-menu-sep')
        sep.setAttribute('role', 'separator')
        menu.appendChild(sep)
        continue
      }
      const row = el('button', 'lf-menu-row')
      row.type = 'button'
      row.setAttribute('role', 'menuitem')
      if (item.danger) row.dataset.danger = '1'
      if (item.checked) row.dataset.checked = '1'
      if (item.disabled) row.disabled = true
      row.appendChild(item.icon ? ic(item.icon) : el('span', 'lf-ic'))
      row.appendChild(el('span', 'lf-menu-label ui-ellipsis', item.label))
      if (item.checked) row.appendChild(ic('check'))
      else if (item.key) row.appendChild(el('kbd', 'lf-menu-key', item.key))
      const rowIndex = rows.length
      rows.push(row)
      row.addEventListener('pointerenter', () => setActive(rowIndex))
      row.addEventListener('pointermove', () => setActive(rowIndex))
      row.addEventListener('click', (e) => {
        e.stopPropagation()
        if (item.disabled) return
        const wasTrigger = trigger
        if (item.onPick) item.onPick()
        if (this.menu === state) {
          this.closeMenu()
          wasTrigger?.focus()
        }
      })
      menu.appendChild(row)
    }
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const enabled = rows.map((r, i) => (r.disabled ? -1 : i)).filter((i) => i >= 0)
        if (enabled.length === 0) return
        const at = enabled.indexOf(state.active)
        const next = e.key === 'ArrowDown' ? enabled[(at + 1 + enabled.length) % enabled.length]! : enabled[(at - 1 + enabled.length) % enabled.length]!
        setActive(next)
        rows[next]!.focus()
      } else if (e.key === 'Enter') {
        const row = rows[state.active]
        if (row && !row.disabled) {
          e.preventDefault()
          e.stopPropagation()
          row.click()
        }
      }
    })
    menu.addEventListener('pointerleave', () => setActive(-1))
    this.menuLayer.appendChild(menu)
    this.menu = state
    this.menuLayer.dataset.open = '1'
    const mw = menu.offsetWidth || 208
    const mh = menu.offsetHeight || 200
    let left: number
    let top: number
    if (anchor.width === 0 && anchor.height === 0 && anchor.left !== 0) {
      left = anchor.left - rootRect.left
      top = anchor.top - rootRect.top
    } else {
      left = anchor.right - rootRect.left - mw
      top = anchor.bottom - rootRect.top + 6
      if (left < 60 && anchor.left < rootRect.left + 320) left = anchor.left - rootRect.left
      if (top + mh > rootRect.height - 8) top = anchor.top - rootRect.top - mh - 6
    }
    left = Math.max(8, Math.min(left, rootRect.width - mw - 8))
    top = Math.max(8, Math.min(top, rootRect.height - mh - 8))
    menu.style.left = CSS.px(left).toString()
    menu.style.top = CSS.px(top).toString()
    const firstEnabled = rows.findIndex((r) => !r.disabled)
    if (firstEnabled >= 0) {
      setActive(firstEnabled)
      rows[firstEnabled]!.focus({ preventScroll: true })
    }
    const onDown = (e: PointerEvent): void => {
      if (menu.contains(e.target as Node)) return
      this.closeMenu()
    }
    window.addEventListener('pointerdown', onDown, true)
    state.cleanup = () => window.removeEventListener('pointerdown', onDown, true)
  }

  private closeMenu(): void {
    if (!this.menu) return
    this.menu.cleanup()
    this.menu.el.remove()
    this.menu = null
    this.menuLayer.dataset.open = '0'
  }

  /* ---------------------------------------------------------- Toast */

  private toast(spec: ToastSpec): void {
    const node = el('div', 'lf-toast')
    node.dataset.kind = spec.kind
    node.setAttribute('role', 'status')
    node.appendChild(ic(spec.kind === 'ok' ? 'circle-check' : spec.kind === 'warn' ? 'alert-triangle' : 'circle-help', 'md'))
    const text = el('div', 'lf-toast-text')
    text.append(el('div', 'lf-toast-title', spec.title))
    if (spec.desc) text.appendChild(el('div', 'lf-toast-desc', spec.desc))
    node.appendChild(text)
    if (spec.actionLabel) {
      const act = el('button', 'lf-toast-act', spec.actionLabel)
      act.type = 'button'
      act.addEventListener('click', () => {
        spec.onAction?.()
        node.remove()
      })
      node.appendChild(act)
    }
    this.toastLayer.appendChild(node)
    requestAnimationFrame(() => requestAnimationFrame(() => (node.dataset.in = '1')))
    window.setTimeout(() => {
      node.dataset.in = '0'
      window.setTimeout(() => node.remove(), 200)
    }, LIB_DURATIONS.toastHold)
  }

  private exportToast(): void {
    const n = this.deps.home().docs.length
    this.toast({
      kind: 'ok',
      title: t('ui.longlib.toast.exportedTitle'),
      desc: t('ui.longlib.toast.exportedDesc', { n }),
      actionLabel: t('ui.longlib.toast.openFolder'),
      onAction: () => this.toast({ kind: 'info', title: t('ui.longlib.toast.notWired'), desc: t('ui.longlib.toast.notWiredDesc', { name: t('ui.longlib.toast.openFolder') }) }),
    })
  }

  /* ---------------------------------------------------------- 弹窗（新建 / 改名） */

  private prompt(o: { title: string; placeholder: string; value?: string; onSubmit: (v: string) => Promise<string | null> | string | null }): void {
    this.closePrompt()
    const wrap = el('div', 'lf-prompt-wrap')
    const box = el('div', 'lf-prompt')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    box.setAttribute('aria-label', o.title)
    const title = el('div', 'lf-prompt-title', o.title)
    const input = el('input', 'lf-input lf-prompt-input')
    input.type = 'text'
    input.placeholder = o.placeholder
    input.value = o.value ?? ''
    input.setAttribute('aria-label', o.placeholder)
    const err = el('div', 'lf-prompt-err')
    err.hidden = true
    const acts = el('div', 'lf-prompt-acts')
    const cancel = el('button', 'lf-btn lf-btn-ghost', t('ui.longlib.cancel'))
    cancel.type = 'button'
    const ok = el('button', 'lf-btn lf-btn-primary', t('ui.longlib.confirm'))
    ok.type = 'button'
    acts.append(cancel, ok)
    box.append(title, input, err, acts)
    wrap.appendChild(box)
    this.root.appendChild(wrap)
    this.promptEl = wrap
    let busy = false
    const finish = (): void => {
      wrap.remove()
      if (this.promptEl === wrap) this.promptEl = null
    }
    const submit = async (): Promise<void> => {
      if (busy) return
      const v = input.value.trim()
      if (v === '') {
        err.textContent = t('ui.longlib.nameEmpty')
        err.hidden = false
        input.focus()
        return
      }
      busy = true
      let problem: string | null = null
      try {
        problem = await o.onSubmit(v)
      } catch {
        problem = t('ui.longlib.nameTaken')
      }
      busy = false
      if (problem) {
        err.textContent = problem
        err.hidden = false
        input.focus()
        input.select()
        return
      }
      finish()
    }
    cancel.addEventListener('click', () => finish())
    ok.addEventListener('click', () => void submit())
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        void submit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        finish()
      }
    })
    wrap.addEventListener('pointerdown', (e) => {
      if (e.target === wrap) finish()
    })
    requestAnimationFrame(() => {
      input.focus()
      input.select()
    })
  }

  private closePrompt(): void {
    this.promptEl?.remove()
    this.promptEl = null
  }

  private promptNewNotebook(): void {
    this.prompt({
      title: t('ui.longlib.newNotebook'),
      placeholder: t('ui.longlib.newNotebookPrompt'),
      onSubmit: async (v) => {
        const id = await this.deps.createNotebook(v)
        if (!id) return t('ui.longlib.nameTaken')
        this.expanded.add(`nb:${id}`)
        if (this.activeKey !== 'home') this.goHome({ mode: 'home' })
        else this.renderHome()
        this.renderSidebar()
        this.toast({ kind: 'ok', title: t('ui.longlib.newNotebook'), desc: v })
        return null
      },
    })
  }

  private promptNewPage(notebookId: string | null): void {
    this.prompt({
      title: t('ui.longlib.newPage'),
      placeholder: t('ui.longlib.newPagePrompt'),
      onSubmit: async (v) => {
        const id = await this.deps.createDoc(notebookId, v)
        if (!id) return t('ui.longlib.nameTaken')
        this.renderHome()
        this.openDoc(id)
        return null
      },
    })
  }

  private promptNewChild(d: LibDocVM): void {
    this.prompt({
      title: t('ui.longlib.menu.newChild'),
      placeholder: t('ui.longlib.newPagePrompt'),
      onSubmit: async (v) => {
        const id = await this.deps.createDoc(d.notebookId, v, d.id)
        if (!id) return t('ui.longlib.nameTaken')
        this.renderHome()
        this.openDoc(id)
        return null
      },
    })
  }

  private promptRename(d: { id: string; title: string }): void {
    this.prompt({
      title: t('ui.longlib.menu.rename'),
      placeholder: t('ui.longlib.renamePrompt'),
      value: d.title,
      onSubmit: (v) => {
        if (!this.deps.renamePage(d.id, v)) return t('ui.longlib.nameTaken')
        const tab = this.tabs.find((x) => x.docId === d.id)
        if (tab) tab.title = v
        this.renderHome()
        this.renderSidebar()
        if (tab) this.refreshDoc(d.id, true)
        return null
      },
    })
  }

  private deleteDoc(d: LibDocVM): void {
    this.closeMenu()
    this.deps.deletePage(d.id)
    if (this.tabs.some((x) => x.docId === d.id)) this.closeDocTab(`doc:${d.id}`)
    this.renderHome()
    this.renderSidebar()
    this.toast({
      kind: 'ok',
      title: t('ui.longlib.menu.delete'),
      desc: d.title,
      actionLabel: t('ui.longlib.toast.undo'),
      onAction: () => {
        this.deps.undo()
        this.renderHome()
        this.renderSidebar()
      },
    })
  }

  private removeNotebook(blockId: string, name: string): void {
    this.closeMenu()
    this.deps.deletePage(blockId)
    if (this.view.mode === 'notebook' && this.view.notebookId === `nb:${blockId}`) this.view = { mode: 'home' }
    this.renderHome()
    this.renderSidebar()
    this.toast({
      kind: 'ok',
      title: t('ui.longlib.menu.deleteNb'),
      desc: name,
      actionLabel: t('ui.longlib.toast.undo'),
      onAction: () => {
        this.deps.undo()
        this.renderHome()
        this.renderSidebar()
      },
    })
  }

  private copyLink(d: LibDocVM): void {
    const link = `qua://block/${d.id}`
    try {
      void navigator.clipboard?.writeText(link).catch(() => {})
    } catch {
      /* 剪贴板不可用：仍然提示原型行为 */
    }
    this.toast({ kind: 'ok', title: t('ui.longlib.menu.copyLink'), desc: link })
  }

  private toggleMotion(): void {
    this.motionRich = !this.motionRich
    this.root.dataset.motion = this.motionRich ? 'rich' : 'restrained'
    try {
      window.localStorage.setItem(MOTION_KEY, this.motionRich ? 'rich' : 'restrained')
    } catch {
      /* ignore */
    }
    this.toast({ kind: 'info', title: t('ui.longlib.toast.motion', { mode: this.motionRich ? t('ui.longlib.motion.rich') : t('ui.longlib.motion.restrained') }) })
  }

  private setLook(look: Look): void {
    this.look = look
    this.root.dataset.look = look
    try {
      window.localStorage.setItem(LOOK_KEY, look)
    } catch {
      /* ignore */
    }
    const name = look === 'warm' ? t('ui.longlib.lookWarm') : look === 'dark' ? t('ui.longlib.lookDark') : t('ui.longlib.lookAuto')
    this.toast({ kind: 'info', title: t('ui.longlib.lookToast', { name }) })
  }

  private async loadExample(): Promise<void> {
    const id = await this.deps.seedExample()
    this.renderHome()
    this.renderSidebar()
    if (id) {
      this.toast({ kind: 'ok', title: t('ui.longlib.toast.seeded'), desc: t('ui.longlib.toast.seededDesc') })
      this.openDoc(id)
    } else {
      this.toast({ kind: 'warn', title: t('ui.longlib.toast.seedFailed') })
    }
  }

  /* ============================================================ 文档页 */

  private buildDocPane(docId: string): HTMLElement {
    const pane = el('section', 'lf-pane lf-doc')
    pane.dataset.pane = 'doc'
    pane.dataset.docId = docId
    const top = el('header', 'lf-top lf-doc-top')
    const crumb = el('nav', 'lf-crumb')
    crumb.setAttribute('aria-label', t('ui.longlib.title'))
    const homeLink = el('button', 'lf-crumb-link', t('ui.longlib.title'))
    homeLink.type = 'button'
    homeLink.addEventListener('click', () => this.goHome({ mode: 'home' }))
    const sep1 = el('span', 'lf-crumb-sep', '/')
    const crumbNb = el('button', 'lf-crumb-link ui-ellipsis')
    crumbNb.type = 'button'
    crumbNb.dataset.crumb = 'nb'
    crumbNb.addEventListener('click', () => {
      const d = this.deps.home().docs.find((x) => x.id === docId)
      if (d) {
        this.expanded.add(d.notebookId)
        this.goHome({ mode: 'notebook', notebookId: d.notebookId })
      }
    })
    const sep2 = el('span', 'lf-crumb-sep', '/')
    const crumbDoc = el('span', 'lf-crumb-now ui-ellipsis')
    crumbDoc.dataset.crumb = 'doc'
    crumb.append(homeLink, sep1, crumbNb, sep2, crumbDoc)
    const more = button('lf-icon-btn lf-doc-more', t('ui.longlib.more'), 'ellipsis')
    more.addEventListener('click', () => this.openDocPageMenu(docId, more))
    top.append(crumb, more)

    const scroll = el('div', 'lf-doc-scroll')
    const inner = el('div', 'lf-doc-inner')
    const head = el('div', 'lf-doc-head')
    const title = el('h1', 'lf-doc-title')
    const meta = el('div', 'lf-doc-meta')
    const toolbar = this.buildToolbar(docId)
    head.append(title, meta, toolbar)
    const loading = el('div', 'lf-doc-loading', t('ui.longlib.loading'))
    const body = el('div', 'lf-body')
    body.setAttribute('role', 'textbox')
    body.setAttribute('aria-multiline', 'true')
    body.setAttribute('aria-label', t('ui.longlib.docType'))
    this.bindBody(docId, body)
    inner.append(head, loading, body)
    scroll.appendChild(inner)
    scroll.addEventListener('scroll', () => {
      const t = this.docTab(docId)
      if (t) t.scrollTop = scroll.scrollTop
    })
    pane.append(top, scroll)
    pane.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const t = this.docTab(docId)
        if (t?.picker) {
          e.preventDefault()
          e.stopPropagation()
          this.closePicker(t)
        }
      }
    })
    return pane
  }

  private buildToolbar(docId: string): HTMLElement {
    const bar = el('div', 'lf-toolbar')
    bar.setAttribute('role', 'toolbar')
    bar.setAttribute('aria-label', t('ui.longlib.docType'))
    const kinds: { k: LfKind; label: MsgId; icon: string }[] = [
      { k: 'h1', label: 'ui.longlib.tb.h1', icon: 'heading-1' },
      { k: 'h2', label: 'ui.longlib.tb.h2', icon: 'heading-2' },
      { k: 'h3', label: 'ui.longlib.tb.h3', icon: 'heading-3' },
      { k: 'p', label: 'ui.longlib.tb.p', icon: 'text' },
      { k: 'quote', label: 'ui.longlib.tb.quote', icon: 'quote' },
      { k: 'ul', label: 'ui.longlib.tb.ul', icon: 'list' },
      { k: 'ol', label: 'ui.longlib.tb.ol', icon: 'list-ordered' },
      { k: 'task', label: 'ui.longlib.tb.task', icon: 'list-checks' },
      { k: 'code', label: 'ui.longlib.tb.code', icon: 'code' },
    ]
    for (const k of kinds) {
      const b = button('lf-tb-btn', t(k.label), k.icon)
      b.dataset.tipPos = 'bottom'
      b.dataset.kind = k.k
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => this.setActiveKind(docId, k.k))
      bar.appendChild(b)
    }
    bar.appendChild(el('span', 'lf-tb-sep'))
    const inline: { cmd: string; label: MsgId; icon: string }[] = [
      { cmd: 'bold', label: 'ui.longlib.tb.bold', icon: 'bold' },
      { cmd: 'italic', label: 'ui.longlib.tb.italic', icon: 'italic' },
      { cmd: 'inlineCode', label: 'ui.longlib.tb.inlineCode', icon: 'code' },
    ]
    for (const x of inline) {
      const b = button('lf-tb-btn', t(x.label), x.icon)
      b.dataset.tipPos = 'bottom'
      b.dataset.inline = x.cmd
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => this.applyInline(docId, x.cmd))
      bar.appendChild(b)
    }
    bar.appendChild(el('span', 'lf-tb-sep'))
    const undo = button('lf-tb-btn', t('ui.longlib.tb.undo'), 'undo-2')
    undo.dataset.tipPos = 'bottom'
    undo.dataset.tb = 'undo'
    undo.addEventListener('click', () => this.history(docId, 'undo'))
    const redo = button('lf-tb-btn', t('ui.longlib.tb.redo'), 'redo-2')
    redo.dataset.tipPos = 'bottom'
    redo.dataset.tb = 'redo'
    redo.addEventListener('click', () => this.history(docId, 'redo'))
    bar.append(undo, redo)
    const cite = el('button', 'lf-btn lf-btn-primary lf-tb-cite')
    cite.type = 'button'
    cite.appendChild(ic('calendar'))
    cite.appendChild(el('span', '', t('ui.longlib.tb.cite')))
    cite.addEventListener('mousedown', (e) => e.preventDefault())
    cite.addEventListener('click', () => {
      const tab = this.docTab(docId)
      if (!tab || tab.picker) return
      this.openPicker(tab, tab.activeBlockId)
    })
    bar.appendChild(cite)
    return bar
  }

  private renderDocChrome(docId: string): void {
    const tab = this.docTab(docId)
    if (!tab) return
    const home = this.deps.home()
    const d = home.docs.find((x) => x.id === docId)
    const nbName = d ? home.notebooks.find((n) => n.id === d.notebookId)?.name ?? '' : ''
    tab.crumbNb.textContent = nbName
    tab.crumbNb.hidden = nbName === ''
    tab.crumbDoc.textContent = d?.title ?? ''
    const vm = this.vms.get(docId) ?? null
    if (!vm) return
    tab.title.textContent = vm.title
    const tTab = this.tabs.find((x) => x.key === tab.key)
    if (tTab && tTab.title !== vm.title) {
      tTab.title = vm.title
      this.renderSidebar()
    }
    const ms = d?.updatedAt ?? Date.now()
    const timeText = this.updatedText(ms)
    tab.meta.replaceChildren()
    const nbChip = el('span', 'lf-chip')
    nbChip.append(ic('notebook'), el('span', 'lf-chip-t ui-ellipsis', nbName || t('ui.longlib.unsorted')))
    tab.meta.append(nbChip, el('span', 'lf-dot', '·'), el('span', '', t('ui.longlib.docType')), el('span', 'lf-dot', '·'), el('span', '', timeText), el('span', 'lf-dot', '·'), el('span', 'lf-ref-count', t('ui.longlib.refCount', { n: vm.refCount })))
  }

  private refreshDoc(docId: string, force: boolean): void {
    const tab = this.docTab(docId)
    if (!tab) return
    const vm = this.deps.readDoc(docId)
    if (!vm) {
      const exists = this.deps.home().docs.some((d) => d.id === docId)
      tab.loading.hidden = false
      tab.loading.textContent = exists ? t('ui.longlib.loading') : t('ui.longlib.docMissing')
      tab.meta.replaceChildren()
      if (!exists && tab.vm) {
        tab.vm = null
        this.vms.delete(docId)
        tab.body.replaceChildren()
      }
      return
    }
    tab.loading.hidden = true
    this.vms.set(docId, vm)
    tab.vm = vm
    this.renderDocChrome(docId)
    const active = document.activeElement as HTMLElement | null
    const editing = active !== null && tab.body.contains(active) && tab.dirty
    if (editing && !force) return
    this.renderBlocks(tab, vm)
  }

  private renderBlocks(tab: DocTab, vm: LfDocVM): void {
    const frag = document.createDocumentFragment()
    let olIndex = 0
    for (const b of vm.blocks) {
      if (b.kind === 'ol') olIndex++
      else olIndex = 0
      frag.appendChild(this.buildBlockRow(b, olIndex))
    }
    if (vm.blocks.length === 0) {
      const empty = el('button', 'lf-start', t('ui.longlib.placeholder'))
      empty.type = 'button'
      empty.addEventListener('click', () => {
        const id = this.deps.insertBlock(tab.docId, null, { runs: [], meta: { k: 'p' } })
        if (!id) return
        this.refreshDoc(tab.docId, true)
        this.focusBlock(tab.docId, id, 'start')
      })
      frag.appendChild(empty)
    }
    tab.lastText = new Map(vm.blocks.map((b) => [b.id, b.text]))
    tab.body.replaceChildren(frag)
    tab.scroll.scrollTop = tab.scrollTop
    if (tab.activeBlockId && !tab.body.querySelector(`[data-block-id="${CSS.escape(tab.activeBlockId)}"]`)) tab.activeBlockId = null
  }

  private buildBlockRow(b: LfBlockVM, olIndex: number): HTMLElement {
    const row = el('div', 'lf-blk')
    row.dataset.blockId = b.id
    row.dataset.kind = b.kind
    if (b.kind === 'ref') {
      const ref = b.ref
      const box = el('div', 'lf-ref')
      box.dataset.view = ref?.view ?? 'embed'
      const head = el('div', 'lf-ref-head')
      const date = ref?.date ? parseDate(ref.date) : null
      const chip = el('button', 'lf-ref-chip')
      chip.type = 'button'
      chip.dataset.refGo = '1'
      chip.append(ic('calendar'), el('span', '', t('ui.longlib.ref.fromDiary', { date: date ? t('ui.longlib.dateMd', { m: date.m, d: date.d }) : ref?.date ?? '' })))
      head.appendChild(chip)
      const go = el('button', 'lf-ref-go', t('ui.longlib.ref.backToDiary'))
      go.type = 'button'
      go.dataset.refGo = '1'
      go.appendChild(ic('corner-up-left'))
      head.appendChild(go)
      const rm = button('lf-ref-rm', t('ui.longlib.ref.remove'), 'x')
      rm.dataset.refRemove = '1'
      head.appendChild(rm)
      const body = el('div', 'lf-ref-body')
      if (!ref || ref.missing) body.appendChild(el('span', 'lf-ref-missing', t('ui.longlib.ref.missing')))
      else body.appendChild(el('p', 'lf-ref-text', ref.text.trim() === '' ? t('ui.longlib.ref.emptyText') : ref.text))
      box.append(head, body)
      row.appendChild(box)
      return row
    }
    const kind = b.kind
    if (kind === 'task') {
      const check = el('button', 'lf-check')
      check.type = 'button'
      check.dataset.check = '1'
      check.setAttribute('role', 'checkbox')
      check.setAttribute('aria-checked', b.checked ? 'true' : 'false')
      check.setAttribute('aria-label', t('ui.longlib.taskDone'))
      if (b.checked) check.appendChild(ic('check'))
      row.appendChild(check)
    } else if (kind === 'ul') {
      row.appendChild(el('span', 'lf-mark', '•'))
    } else if (kind === 'ol') {
      row.appendChild(el('span', 'lf-mark lf-mark-ol', `${olIndex}.`))
    } else if (kind === 'code') {
      row.appendChild(el('span', 'lf-code-lang', b.lang ?? 'code'))
    }
    const editable = kind === 'code' ? el('pre', 'lf-txt lf-code') : kind === 'quote' ? el('blockquote', 'lf-txt lf-quote') : el('div', 'lf-txt')
    editable.dataset.editable = '1'
    editable.contentEditable = 'true'
    editable.spellcheck = false
    if (kind !== 'code' && b.text === '') editable.dataset.placeholder = t('ui.longlib.placeholder')
    this.paintRuns(editable, b)
    row.appendChild(editable)
    return row
  }

  private paintRuns(host: HTMLElement, b: LfBlockVM): void {
    host.replaceChildren()
    if (b.kind === 'code') {
      host.textContent = b.text
      return
    }
    const runs: readonly Run[] = b.runs.length > 0 ? b.runs : b.text === '' ? [] : [{ t: 'text', v: b.text }]
    for (const r of runs) {
      if (r.t !== 'text') continue
      const tr = r as TextRun
      const marks = tr.marks
      let node: Node = document.createTextNode(tr.v)
      const wrap = (tag: string): void => {
        const w = document.createElement(tag)
        w.appendChild(node)
        node = w
      }
      if (marks?.code) wrap('code')
      if (marks?.italic) wrap('em')
      if (marks?.bold) wrap('strong')
      host.appendChild(node)
    }
  }

  private editableOf(tab: DocTab, blockId: string): HTMLElement | null {
    const row = tab.body.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`)
    return row?.querySelector<HTMLElement>('[data-editable]') ?? null
  }

  private activeEditable(tab: DocTab): HTMLElement | null {
    const active = document.activeElement as HTMLElement | null
    if (active && tab.body.contains(active)) {
      const ed = active.closest<HTMLElement>('[data-editable]')
      if (ed) return ed
    }
    return null
  }

  private blockOf(tab: DocTab, blockId: string): LfBlockVM | null {
    return tab.vm?.blocks.find((b) => b.id === blockId) ?? null
  }

  private bindBody(docId: string, body: HTMLElement): void {
    const tabOf = (): DocTab | null => this.docTab(docId)
    body.addEventListener('focusin', (e) => {
      const tab = tabOf()
      const ed = (e.target as HTMLElement).closest<HTMLElement>('[data-editable]')
      if (!tab || !ed) return
      const row = ed.closest<HTMLElement>('[data-block-id]')
      if (row?.dataset.blockId) tab.activeBlockId = row.dataset.blockId
      ed.classList.add('is-focus')
    })
    body.addEventListener('focusout', (e) => {
      const tab = tabOf()
      const ed = (e.target as HTMLElement).closest<HTMLElement>('[data-editable]')
      if (!tab || !ed) return
      ed.classList.remove('is-focus')
      const row = ed.closest<HTMLElement>('[data-block-id]')
      if (row?.dataset.blockId) this.commitBlock(tab, row.dataset.blockId)
    })
    body.addEventListener('input', (e) => {
      const tab = tabOf()
      const ed = (e.target as HTMLElement).closest<HTMLElement>('[data-editable]')
      if (!tab || !ed) return
      const row = ed.closest<HTMLElement>('[data-block-id]')
      if (!row?.dataset.blockId) return
      this.handleInput(tab, row.dataset.blockId, ed)
    })
    body.addEventListener('keydown', (e) => {
      const tab = tabOf()
      const ed = (e.target as HTMLElement).closest<HTMLElement>('[data-editable]')
      if (!tab || !ed) return
      const row = ed.closest<HTMLElement>('[data-block-id]')
      if (!row?.dataset.blockId) return
      this.handleKey(tab, row.dataset.blockId, ed, e as KeyboardEvent)
    })
    body.addEventListener('paste', (e) => {
      const ed = (e.target as HTMLElement).closest<HTMLElement>('[data-editable]')
      if (!ed) return
      e.preventDefault()
      const text = (e as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
      document.execCommand('insertText', false, text.replace(/\r?\n+/g, ' '))
    })
    body.addEventListener('click', (e) => {
      const tab = tabOf()
      if (!tab) return
      const target = e.target as HTMLElement
      const go = target.closest<HTMLElement>('[data-ref-go]')
      if (go) {
        const row = go.closest<HTMLElement>('[data-block-id]')
        const b = row?.dataset.blockId ? this.blockOf(tab, row.dataset.blockId) : null
        const ref = b?.ref
        if (ref && !ref.missing && ref.journalId) this.deps.openJournal(ref.journalId, ref.targetId)
        return
      }
      const rm = target.closest<HTMLElement>('[data-ref-remove]')
      if (rm) {
        const row = rm.closest<HTMLElement>('[data-block-id]')
        if (row?.dataset.blockId) this.removeBlock(tab, row.dataset.blockId)
        return
      }
      const check = target.closest<HTMLElement>('[data-check]')
      if (check) {
        const row = check.closest<HTMLElement>('[data-block-id]')
        const b = row?.dataset.blockId ? this.blockOf(tab, row.dataset.blockId) : null
        if (b) {
          this.deps.setBlockMeta(b.id, { ...this.metaOfBlock(b), checked: !b.checked })
          this.refreshDoc(tab.docId, true)
        }
      }
    })
  }

  private metaOfBlock(b: LfBlockVM): LfMeta {
    const meta: LfMeta = { k: b.kind }
    if (b.kind === 'task' && b.checked) meta.checked = true
    if (b.lang) meta.lang = b.lang
    if (b.ref) {
      if (b.ref.targetId) meta.ref = b.ref.targetId
      if (b.ref.journalId) meta.day = b.ref.journalId
      meta.view = b.ref.view
    }
    return meta
  }

  private commitBlock(tab: DocTab, blockId: string): void {
    const b = this.blockOf(tab, blockId)
    if (!b || b.kind === 'ref') return
    const ed = this.editableOf(tab, blockId)
    if (!ed) return
    window.clearTimeout(tab.commitTimer)
    const text = this.editableText(ed)
    if (tab.lastText.get(blockId) === text) {
      tab.dirty = false
      return
    }
    // Qua 的事务出口可能把焦点带回主编辑器；提交前记下光标，写完把焦点与光标还给这块
    const hadFocus = document.activeElement === ed || ed.contains(document.activeElement)
    const caret = hadFocus ? this.caretOffset(ed) : 0
    tab.lastText.set(blockId, text)
    tab.dirty = false
    this.deps.setBlockRuns(blockId, this.runsFromEditable(ed))
    if (hadFocus) {
      // Qua 的事务出口在写完后（同步或下一帧）把焦点交回主编辑器：同步放回，并补微任务/下一帧两次看护
      this.placeCaret(ed, caret)
      const restore = (): void => {
        if (document.activeElement !== ed && ed.isConnected && tab.body.contains(ed) && this.activeKey === tab.key) this.placeCaret(ed, caret)
      }
      queueMicrotask(restore)
      requestAnimationFrame(restore)
    }
  }

  /** 把光标放回可编辑块内的第 offset 个字符（提交后恢复焦点用）。 */
  private placeCaret(ed: HTMLElement, offset: number): void {
    ed.focus({ preventScroll: true })
    const len = this.editableText(ed).length
    const off = Math.max(0, Math.min(len, offset))
    const sel = window.getSelection()
    if (!sel) return
    const range = document.createRange()
    if (off === 0) {
      range.selectNodeContents(ed)
      range.collapse(true)
    } else if (off === len) {
      range.selectNodeContents(ed)
      range.collapse(false)
    } else {
      const point = this.textPoint(ed, off)
      if (point) range.setStart(point.node, point.offset)
      range.collapse(true)
    }
    sel.removeAllRanges()
    sel.addRange(range)
  }

  private commitDirty(tab: DocTab): void {
    const active = this.activeEditable(tab)
    if (!active) return
    const row = active.closest<HTMLElement>('[data-block-id]')
    if (row?.dataset.blockId) this.commitBlock(tab, row.dataset.blockId)
    else tab.dirty = false
  }

  private editableText(ed: HTMLElement): string {
    if (ed.dataset.editable && ed.classList.contains('lf-code')) return ed.textContent ?? ''
    return ed.textContent ?? ''
  }

  private caretOffset(ed: HTMLElement): number {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return this.editableText(ed).length
    const range = sel.getRangeAt(0)
    if (!ed.contains(range.startContainer)) return this.editableText(ed).length
    const before = range.cloneRange()
    before.selectNodeContents(ed)
    before.setEnd(range.startContainer, range.startOffset)
    return before.toString().length
  }

  private runsFromEditable(ed: HTMLElement): Run[] {
    const out: TextRun[] = []
    const push = (v: string, marks: Marks): void => {
      if (v === '') return
      const last = out[out.length - 1]
      const same =
        last &&
        (last.marks?.bold ?? false) === (marks.bold ?? false) &&
        (last.marks?.italic ?? false) === (marks.italic ?? false) &&
        (last.marks?.code ?? false) === (marks.code ?? false)
      if (same) last.v += v
      else out.push(Object.keys(marks).length > 0 ? { t: 'text', v, marks: { ...marks } } : { t: 'text', v })
    }
    const walk = (node: Node, marks: Marks): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        push(node.textContent ?? '', marks)
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const elNode = node as HTMLElement
      const tag = elNode.tagName
      const next: Marks = { ...marks }
      if (tag === 'STRONG' || tag === 'B') next.bold = true
      else if (tag === 'EM' || tag === 'I') next.italic = true
      else if (tag === 'CODE') next.code = true
      else if (tag === 'BR') {
        push('\n', {})
        return
      }
      for (const child of Array.from(elNode.childNodes)) walk(child, next)
    }
    for (const child of Array.from(ed.childNodes)) walk(child, {})
    return out.length > 0 ? out : []
  }

  private focusBlock(docId: string, blockId: string, pos: 'start' | 'end' | number): void {
    const tab = this.docTab(docId)
    if (!tab) return
    const ed = this.editableOf(tab, blockId)
    if (!ed) return
    ed.focus({ preventScroll: false })
    const len = this.editableText(ed).length
    const off = pos === 'start' ? 0 : pos === 'end' ? len : Math.max(0, Math.min(len, pos))
    const sel = window.getSelection()
    if (!sel) return
    const range = document.createRange()
    if (off === 0) {
      range.selectNodeContents(ed)
      range.collapse(true)
    } else if (off === len) {
      range.selectNodeContents(ed)
      range.collapse(false)
    } else {
      const point = this.textPoint(ed, off)
      if (point) range.setStart(point.node, point.offset)
      range.collapse(true)
    }
    sel.removeAllRanges()
    sel.addRange(range)
  }

  private textPoint(root: Node, offset: number): { node: Node; offset: number } | null {
    let remaining = offset
    let found: { node: Node; offset: number } | null = null
    const walk = (node: Node): boolean => {
      if (node.nodeType === Node.TEXT_NODE) {
        const len = (node.textContent ?? '').length
        if (remaining <= len) {
          found = { node, offset: remaining }
          return true
        }
        remaining -= len
        return false
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        for (const child of Array.from(node.childNodes)) if (walk(child)) return true
      }
      return false
    }
    walk(root)
    return found
  }

  private handleInput(tab: DocTab, blockId: string, ed: HTMLElement): void {
    tab.dirty = true
    tab.activeBlockId = blockId
    const b = this.blockOf(tab, blockId)
    const text = this.editableText(ed)
    if (b && b.kind === 'p' && !ed.classList.contains('lf-code')) {
      const prefix = this.blockShortcut(text)
      if (prefix) {
        window.clearTimeout(tab.commitTimer)
        const rest = text.slice(prefix.len)
        tab.lastText.set(blockId, rest)
        tab.dirty = false
        this.deps.setBlockRuns(blockId, rest === '' ? [] : [{ t: 'text', v: rest }])
        this.deps.setBlockMeta(blockId, { k: prefix.kind })
        this.refreshDoc(tab.docId, true)
        this.focusBlock(tab.docId, blockId, 'start')
        return
      }
    }
    if (text === '@' && b && b.kind !== 'ref') {
      window.clearTimeout(tab.commitTimer)
      ed.textContent = ''
      tab.lastText.set(blockId, '')
      tab.dirty = false
      this.deps.setBlockRuns(blockId, [])
      if (!tab.picker) this.openPicker(tab, blockId)
      return
    }
    window.clearTimeout(tab.commitTimer)
    tab.commitTimer = window.setTimeout(() => {
      if (!tab.body.isConnected) return
      if (!tab.dirty) return
      this.commitBlock(tab, blockId)
    }, 350)
  }

  private blockShortcut(text: string): { kind: LfKind; len: number } | null {
    const table: [string, LfKind][] = [
      ['# ', 'h1'],
      ['## ', 'h2'],
      ['### ', 'h3'],
      ['> ', 'quote'],
      ['- ', 'ul'],
      ['* ', 'ul'],
      ['1. ', 'ol'],
      ['[] ', 'task'],
      ['[ ] ', 'task'],
      ['```', 'code'],
    ]
    for (const [prefix, kind] of table) {
      if (text === prefix || (prefix.endsWith(' ') && text.startsWith(prefix))) return { kind, len: prefix.length }
    }
    return null
  }

  private handleKey(tab: DocTab, blockId: string, ed: HTMLElement, e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault()
      e.stopPropagation()
      this.commitDirty(tab)
      this.history(tab.docId, e.shiftKey ? 'redo' : 'undo')
      return
    }
    if (mod && !e.altKey && e.key.toLowerCase() === 'y') {
      e.preventDefault()
      e.stopPropagation()
      this.commitDirty(tab)
      this.history(tab.docId, 'redo')
      return
    }
    const b = this.blockOf(tab, blockId)
    if (!b || b.kind === 'ref') return
    const text = this.editableText(ed)
    const collapsed = this.selectionCollapsed()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (b.kind === 'code') {
        const pos = this.caretOffset(ed)
        const next = text.slice(0, pos) + '\n' + text.slice(pos)
        tab.lastText.set(blockId, next)
        tab.dirty = false
        this.deps.setBlockRuns(blockId, [{ t: 'text', v: next }])
        this.refreshDoc(tab.docId, true)
        this.focusBlock(tab.docId, blockId, pos + 1)
        return
      }
      const pos = this.caretOffset(ed)
      const before = text.slice(0, pos)
      const after = text.slice(pos)
      const nextKind: LfKind = b.kind === 'ul' || b.kind === 'ol' || b.kind === 'task' ? b.kind : 'p'
      if (text.trim() === '' && (b.kind === 'ul' || b.kind === 'ol' || b.kind === 'task' || b.kind === 'quote')) {
        this.deps.setBlockMeta(blockId, { k: 'p' })
        this.refreshDoc(tab.docId, true)
        this.focusBlock(tab.docId, blockId, 'start')
        return
      }
      tab.lastText.set(blockId, before)
      tab.dirty = false
      this.deps.setBlockRuns(blockId, before === '' ? [] : [{ t: 'text', v: before }])
      const meta: LfMeta = nextKind === 'task' ? { k: 'task' } : { k: nextKind }
      const newId = this.deps.insertBlock(tab.docId, blockId, { runs: after === '' ? [] : [{ t: 'text', v: after }], meta })
      this.refreshDoc(tab.docId, true)
      if (newId) this.focusBlock(tab.docId, newId, 'start')
      return
    }
    if (e.key === 'Backspace' && collapsed && this.caretOffset(ed) === 0) {
      const blocks = tab.vm?.blocks ?? []
      const at = blocks.findIndex((x) => x.id === blockId)
      if (at < 0) return
      const prev = blocks[at - 1]
      if (prev && prev.kind !== 'ref') {
        e.preventDefault()
        const merged = prev.text + text
        tab.lastText.set(prev.id, merged)
        tab.lastText.set(blockId, '')
        tab.dirty = false
        if (merged !== prev.text) this.deps.setBlockRuns(prev.id, merged === '' ? [] : [{ t: 'text', v: merged }])
        this.deps.removeBlock(blockId)
        this.refreshDoc(tab.docId, true)
        this.focusBlock(tab.docId, prev.id, prev.text.length)
        return
      }
      if (text === '' && prev && prev.kind === 'ref') {
        e.preventDefault()
        this.deps.removeBlock(blockId)
        this.refreshDoc(tab.docId, true)
        const beforeRef = blocks[at - 2]
        if (beforeRef && beforeRef.kind !== 'ref') this.focusBlock(tab.docId, beforeRef.id, 'end')
        return
      }
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (!collapsed) return
      const blocks = tab.vm?.blocks ?? []
      const at = blocks.findIndex((x) => x.id === blockId)
      const to = e.key === 'ArrowUp' ? at - 1 : at + 1
      const target = blocks[to]
      if (!target) return
      const caret = this.caretOffset(ed)
      const len = text.length
      if ((e.key === 'ArrowUp' && caret === 0) || (e.key === 'ArrowDown' && caret === len)) {
        if (target.kind === 'ref') return
        e.preventDefault()
        this.commitBlock(tab, blockId)
        this.focusBlock(tab.docId, target.id, e.key === 'ArrowUp' ? 'end' : 'start')
      }
    }
  }

  private selectionCollapsed(): boolean {
    const sel = window.getSelection()
    return !sel || sel.rangeCount === 0 || sel.isCollapsed
  }

  private removeBlock(tab: DocTab, blockId: string): void {
    this.deps.removeBlock(blockId)
    const blocks = tab.vm?.blocks ?? []
    if (tab.activeBlockId === blockId) tab.activeBlockId = null
    this.refreshDoc(tab.docId, true)
    const next = blocks.find((b) => b.id !== blockId && b.kind !== 'ref')
    if (next) this.focusBlock(tab.docId, next.id, 'start')
  }

  private setActiveKind(docId: string, kind: LfKind): void {
    const tab = this.docTab(docId)
    if (!tab || !tab.vm) return
    this.commitDirty(tab)
    const blockId = tab.activeBlockId ?? tab.vm.blocks.find((b) => b.kind !== 'ref')?.id
    const b = blockId ? this.blockOf(tab, blockId) : null
    if (!b || !blockId) return
    this.deps.setBlockMeta(blockId, { k: kind })
    this.refreshDoc(docId, true)
    if (kind !== 'ref') this.focusBlock(docId, blockId, 'end')
  }

  private applyInline(docId: string, cmd: string): void {
    const tab = this.docTab(docId)
    if (!tab) return
    const mark: LfInlineMark = cmd === 'bold' ? 'bold' : cmd === 'italic' ? 'italic' : 'code'
    let ed = this.activeEditable(tab)
    let blockId = ed?.closest<HTMLElement>('[data-block-id]')?.dataset.blockId ?? ''
    if (!ed || blockId === '') {
      blockId = tab.activeBlockId ?? tab.vm?.blocks.find((b) => b.kind !== 'ref' && b.kind !== 'code')?.id ?? ''
      if (blockId === '') return
      ed = this.editableOf(tab, blockId)
    }
    if (!ed || ed.classList.contains('lf-code')) return
    const b = this.blockOf(tab, blockId)
    if (!b || b.kind === 'ref') return
    let start = 0
    let end = b.text.length
    const sel = window.getSelection()
    if (sel && sel.rangeCount > 0 && sel.anchorNode && sel.focusNode && ed.contains(sel.anchorNode) && ed.contains(sel.focusNode)) {
      const range = sel.getRangeAt(0)
      if (!range.collapsed) {
        const pre = range.cloneRange()
        pre.selectNodeContents(ed)
        pre.setEnd(range.startContainer, range.startOffset)
        start = pre.toString().length
        end = start + range.toString().length
      }
    }
    const runs: readonly Run[] = b.runs.length > 0 ? b.runs : b.text === '' ? [] : [{ t: 'text', v: b.text }]
    const next = toggleInlineMark(runs, b.text, start, end, mark)
    tab.lastText.set(blockId, b.text)
    tab.dirty = false
    this.deps.setBlockRuns(blockId, next)
    this.refreshDoc(docId, true)
    if (end > start) this.selectBlockRange(docId, blockId, start, end)
    else this.focusBlock(docId, blockId, 'end')
  }

  private selectBlockRange(docId: string, blockId: string, start: number, end: number): void {
    const tab = this.docTab(docId)
    if (!tab) return
    const ed = this.editableOf(tab, blockId)
    if (!ed) return
    ed.focus({ preventScroll: true })
    const a = this.textPoint(ed, start)
    const b = this.textPoint(ed, end)
    if (!a || !b) return
    const sel = window.getSelection()
    if (!sel) return
    const range = document.createRange()
    range.setStart(a.node, a.offset)
    range.setEnd(b.node, b.offset)
    sel.removeAllRanges()
    sel.addRange(range)
  }

  private history(docId: string, which: 'undo' | 'redo'): void {
    if (which === 'undo') this.deps.undo()
    else this.deps.redo()
    const tab = this.docTab(docId)
    if (!tab) return
    tab.dirty = false
    const activeId = tab.activeBlockId
    this.refreshDoc(docId, true)
    if (activeId && this.editableOf(tab, activeId)) this.focusBlock(docId, activeId, 'end')
  }

  /* ---------------------------------------------------------- 引用日记块选择器 */

  private openPicker(tab: DocTab, afterId: string | null): void {
    this.closePicker(tab)
    tab.pickerAfterId = afterId
    tab.pickerQuery = ''
    const picker = el('div', 'lf-picker')
    picker.setAttribute('role', 'dialog')
    picker.setAttribute('aria-label', t('ui.longlib.picker.title'))
    const head = el('div', 'lf-picker-head')
    const title = el('div', 'lf-picker-title', t('ui.longlib.picker.title'))
    const close = button('lf-icon-btn lf-picker-close', t('ui.longlib.cancel'), 'x')
    close.addEventListener('click', () => this.closePicker(tab))
    head.append(title, close)
    const search = el('div', 'lf-search')
    search.appendChild(ic('search'))
    const input = el('input', 'lf-input lf-picker-input')
    input.type = 'search'
    input.placeholder = t('ui.longlib.picker.placeholder')
    input.setAttribute('aria-label', t('ui.longlib.picker.placeholder'))
    input.addEventListener('input', () => {
      tab.pickerQuery = input.value
      this.renderPicker(tab)
    })
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape') {
        e.preventDefault()
        this.closePicker(tab)
      }
    })
    search.appendChild(input)
    const list = el('div', 'lf-picker-list')
    list.dataset.role = 'list'
    picker.append(head, search, list)
    picker.addEventListener('mousedown', (e) => e.stopPropagation())
    tab.pane.appendChild(picker)
    tab.picker = picker
    this.renderPicker(tab)
    requestAnimationFrame(() => input.focus())
  }

  private closePicker(tab: DocTab): void {
    tab.picker?.remove()
    tab.picker = null
    const active = tab.activeBlockId
    if (active) this.focusBlock(tab.docId, active, 'end')
  }

  private renderPicker(tab: DocTab): void {
    const picker = tab.picker
    if (!picker) return
    const list = picker.querySelector<HTMLElement>('.lf-picker-list')
    if (!list) return
    const items: JournalPickItem[] = this.deps.journalItems(tab.pickerQuery)
    const loading = this.deps.journalsLoading()
    if (items.length === 0) {
      const empty = el('div', 'lf-picker-empty', loading ? t('ui.longlib.picker.loading') : t('ui.longlib.picker.empty'))
      list.replaceChildren(empty)
      return
    }
    const frag = document.createDocumentFragment()
    for (const item of items.slice(0, 24)) {
      const row = el('div', 'lf-pick-row')
      row.dataset.blockId = item.blockId
      const main = el('div', 'lf-pick-main')
      const parsed = parseDate(item.date)
      const sub = el('div', 'lf-pick-sub')
      sub.append(ic('calendar'), el('span', '', parsed ? t('ui.longlib.dateMd', { m: parsed.m, d: parsed.d }) : item.date))
      const text = el('div', 'lf-pick-text', item.text.length > 64 ? `${item.text.slice(0, 64)}…` : item.text)
      main.append(sub, text)
      const acts = el('div', 'lf-pick-acts')
      const embed = el('button', 'lf-pill-btn', t('ui.longlib.picker.embed'))
      embed.type = 'button'
      embed.dataset.view = 'embed'
      const cite = el('button', 'lf-pill-btn', t('ui.longlib.picker.cite'))
      cite.type = 'button'
      cite.dataset.view = 'cite'
      acts.append(embed, cite)
      row.append(main, acts)
      embed.addEventListener('click', () => this.chooseRef(tab, item, 'embed'))
      cite.addEventListener('click', () => this.chooseRef(tab, item, 'cite'))
      frag.appendChild(row)
    }
    list.replaceChildren(frag)
    if (loading) list.appendChild(el('div', 'lf-picker-loading', t('ui.longlib.picker.loading')))
  }

  private chooseRef(tab: DocTab, item: JournalPickItem, view: LfRefView): void {
    this.commitDirty(tab)
    const afterId = tab.pickerAfterId ?? tab.activeBlockId
    const id = this.deps.insertRef(tab.docId, afterId, item.blockId, item.journalId, view)
    tab.picker?.remove()
    tab.picker = null
    this.refreshDoc(tab.docId, true)
    if (id) {
      tab.activeBlockId = id
      const row = tab.body.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`)
      row?.scrollIntoView({ block: 'nearest' })
    }
  }

  /* ============================================================ 全局事件 */

  private onRootKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return
    if (this.promptEl) {
      e.preventDefault()
      e.stopPropagation()
      this.closePrompt()
      return
    }
    if (this.menu) {
      e.preventDefault()
      e.stopPropagation()
      const trigger = this.menu.trigger
      this.closeMenu()
      trigger?.focus()
      return
    }
    const top = this.topDoc()
    if (top?.picker) {
      e.preventDefault()
      e.stopPropagation()
      this.closePicker(top)
      return
    }
    if (this.query !== '' && this.activeKey === 'home') {
      e.preventDefault()
      e.stopPropagation()
      this.clearSearch()
    }
  }

  private onRootPointer(e: PointerEvent): void {
    if (this.promptEl && !this.promptEl.contains(e.target as Node)) this.closePrompt()
  }

  private topDoc(): DocTab | null {
    if (this.activeKey === 'home') return null
    const tab = this.tabs.find((x) => x.key === this.activeKey)
    return tab?.docId ? this.docTab(tab.docId) : null
  }

  private onExternalChange(): void {
    if (!this.mounted) return
    this.renderSidebar()
    if (this.activeKey === 'home') this.renderHome()
    for (const tab of this.tabs) {
      if (tab.docId) this.refreshDoc(tab.docId, false)
    }
    const top = this.topDoc()
    if (top && top.picker) this.renderPicker(top)
  }

  /* ============================================================ 日期 */

  private dateTight(ms: number): string {
    const d = new Date(ms)
    return t('ui.longlib.dateMdTight', { m: d.getMonth() + 1, d: d.getDate() })
  }

  private updatedText(ms: number): string {
    const d = new Date(ms)
    const now = new Date(this.deps.now())
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
    if (sameDay) return t('ui.longlib.updatedToday', { time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` })
    return t('ui.longlib.updatedAt', { time: this.dateTight(ms) })
  }
}
