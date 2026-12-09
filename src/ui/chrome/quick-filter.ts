/**
 * 快速筛选的 chips 面板：两列（包含／排除）＋ 候选 chips。
 *
 * 这是**每一个可筛表面**共用的 chrome（派生栏、查询块、中心大纲）：它
 * **不持有状态**——两列 chips 与记录集都由调用方现给，组件只画与转发手势。
 * 状态住调用方（查询块＝视图配置 `filter`；派生栏／大纲＝会话瞬态）。
 *
 * 手势三条，与列头写的一致：
 *   · **点候选** ＝ 加入「包含」；**Shift+点候选** ＝ 加入「排除」。
 *   · **点已选 chip** ＝ 摘除；**Shift+点包含列的 chip** ＝ 挪到排除列。
 *   · **有筛选时给「清除筛选」**：一次退回没有条件，不必逐颗摘。
 *
 * 每次手势后调用方重画这份内容（面板不关——用户常连点几颗），
 * 重画就是再调一次 `renderQuickFilter`，没有第二份渲染路径。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import {
  quickFilterActive,
  quickFilterCandidates,
  sameQuickFilterAtom,
  type FilterPreset,
  type QuickFilterAtom,
  type QuickFilterCandidate,
  type QuickFilterCandidates,
  type QuickFilterState,
  type QuickFilterRow,
} from '../../core/index.ts'

export interface QuickFilterDeps {
  /** 候选与计数的数据源：这一屏**未筛**的那批记录 */
  records: () => readonly QuickFilterRow[]
  /**
   * 已解析的候选（页／标签／引用／属性）。给了就用它——中心大纲要按 id 现解析目标名，
   * 组件不该认识库；不给 ⇒ 退回只从记录里收页与标签。
   */
  candidates?: () => QuickFilterCandidates
  /** 现在的两列 chips（组件不持有状态） */
  state: () => QuickFilterState
  /**
   * 条件树里有换不成两列 chips 的部分（复合／嵌套）。给了就画成一行摘要，
   * 不假装能拆成 chip；候选仍然可点，追加进原树。
   */
  complexSummary?: string
  /** 这棵树算不算在筛（复杂条件时 `state` 是空的，不能用它判断） */
  active?: boolean
  /**
   * 这一屏的实时结果计数（弹层挡住正文时，用户不用关弹层也知道筛得对不对）。
   * 只有 active 时才画。
   */
  resultCount?: () => { shown: number; total: number }
  /** 已保存的筛选预设（调用方持有名字与持久化，组件只画与转发手势） */
  saved?: readonly FilterPreset[]
  /** 当前条件与哪一颗预设完全相同 */
  activePresetId?: string | null
  /** 有可保存的条件时给「保存当前筛选…」 */
  onSavePreset?: () => void
  onApplyPreset?: (preset: FilterPreset) => void
  onDeletePreset?: (preset: FilterPreset) => void
  /** 已选 chip 的显示名（名字是显示层的事，不进状态） */
  labelOf: (atom: QuickFilterAtom) => string
  /** 加一颗（已在另一列时由模型层挪列）；改完由持有方重画这一屏与这份内容 */
  onAdd: (atom: QuickFilterAtom, to: 'include' | 'remove') => void
  /** 摘一颗 */
  onDrop: (atom: QuickFilterAtom) => void
  /** 清空条件树（有筛选时才有这颗按钮） */
  onClear?: () => void
  /**
   * 打开完整条件树（任意嵌套、任意算子、任意属性）。
   * 这是「面板只是快捷入口，条件语言才是全集」的出口；没有它的面不给按钮。
   */
  onEdit?: (anchor: HTMLElement) => void
  /**
   * 已选 chip 的二级动作（移到另一列／移除）。
   *
   * 只在宿主能安全叠菜单时给（中心筛选是就地面板，不是浮层）；不给 ⇒ 不画 `⋯`，
   * 保留原来的 click／Shift+click 手势。菜单只收**这一颗对象**的从属动作，
   * 主手势（点 chip 摘除）仍留在 chip 本身上。
   */
  onChipMenu?: (atom: QuickFilterAtom, side: 'include' | 'remove', anchor: HTMLElement) => void
  /**
   * 候选多了要能找：给输入框（词只筛候选，不筛已选）。
   * 只在候选可能成百的面（查询结果／整页大纲）打开；窄栏不加，省一行。
   */
  search?: boolean
  /** 空候选时的那句话（各处材料不同，措辞跟着说） */
  emptyText?: MsgId
}

/** 把 chips 面板画进 `host`。一次手势后由调用方重画 */
export function renderQuickFilter(host: HTMLElement, deps: QuickFilterDeps): void {
  host.classList.add('quick-filter')
  /** 重画（点 chip／清条件）不该把正在输入的搜索词和焦点冲掉 */
  const prev = host.querySelector<HTMLInputElement>('.quick-filter-search')
  const keepSearch = prev !== null && document.activeElement === prev
  const keepValue = prev?.value ?? ''
  const keepStart = prev?.selectionStart ?? null
  const keepEnd = prev?.selectionEnd ?? null
  /** 预设区折叠是纯 UI 态：重画后原样带回，不进调用方的筛选状态 */
  const savedOpen = host.querySelector<HTMLDetailsElement>('.quick-filter-saved')?.open ?? false
  host.replaceChildren()

  const state = deps.state()
  const active = deps.active ?? quickFilterActive(state)
  const complex = deps.complexSummary !== undefined

  if (complex) {
    const row = document.createElement('div')
    row.className = 'quick-filter-status quick-filter-complex'
    row.dataset.tip = deps.complexSummary
    row.setAttribute('aria-label', deps.complexSummary ?? '')
    renderIcon(row, 'lucide:quote', 'quote', 'sm')
    row.append(document.createTextNode(deps.complexSummary ?? ''))
    host.appendChild(row)
  } else if (!active) {
    /* 没有条件就不画两列空壳：一句「显示全部」就是当前状态 */
    const row = document.createElement('div')
    row.className = 'quick-filter-status quick-filter-status-empty'
    row.textContent = t('ui.filter.noFilter')
    host.appendChild(row)
  } else {
    /* 两列已选 chips：点候选后常连点，列与 chips 都留在原位 */
    const cols = document.createElement('div')
    cols.className = 'quick-filter-status quick-filter-cols'
    cols.append(
      filterCol('include', 'ui.filter.include', state.include, deps),
      filterCol('remove', 'ui.filter.remove', state.remove, deps),
    )
    host.appendChild(cols)
  }

  const saved = deps.saved ?? []
  if (saved.length > 0 || deps.onSavePreset) {
    const section = document.createElement('details')
    section.className = 'quick-filter-saved'
    section.open = savedOpen
    if (saved.some((p) => p.id === deps.activePresetId)) section.dataset.active = '1'
    const head = document.createElement('summary')
    head.className = 'quick-filter-saved-head'
    const title = document.createElement('span')
    title.className = 'quick-filter-saved-title'
    title.textContent = t('ui.filter.saved')
    head.appendChild(title)
    if (saved.length > 0) {
      const n = document.createElement('span')
      n.className = 'quick-filter-saved-n'
      n.textContent = String(saved.length)
      head.appendChild(n)
    }
    if (deps.onSavePreset) {
      const save = document.createElement('button')
      save.type = 'button'
      save.className = 'quick-filter-save'
      save.dataset.filterSave = '1'
      renderIcon(save, 'lucide:bookmark-plus', 'bookmark-plus', 'sm')
      save.append(document.createTextNode(t('ui.filter.saveCurrent')))
      save.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        deps.onSavePreset?.()
      })
      head.appendChild(save)
    }
    section.appendChild(head)
    if (saved.length > 0) {
      const list = document.createElement('div')
      list.className = 'quick-filter-saved-list'
      for (const preset of saved) {
        const item = document.createElement('span')
        item.className = 'quick-filter-saved-item'
        if (preset.id === deps.activePresetId) item.dataset.active = '1'
        const apply = document.createElement('button')
        apply.type = 'button'
        apply.className = 'quick-filter-saved-name ui-ellipsis'
        apply.dataset.tip = t('ui.filter.presetApply')
        apply.textContent = preset.name
        apply.addEventListener('click', (e) => {
          e.stopPropagation()
          deps.onApplyPreset?.(preset)
        })
        item.appendChild(apply)
        if (deps.onDeletePreset) {
          const del = document.createElement('button')
          del.type = 'button'
          del.className = 'quick-filter-saved-del'
          del.dataset.tip = t('ui.filter.presetDelete')
          del.setAttribute('aria-label', t('ui.filter.presetDelete'))
          renderIcon(del, 'lucide:x', 'x', 'sm')
          del.addEventListener('click', (e) => {
            e.stopPropagation()
            deps.onDeletePreset?.(preset)
          })
          item.appendChild(del)
        }
        list.appendChild(item)
      }
      section.appendChild(list)
    }
    host.appendChild(section)
  }

  /**
   * 搜索框：只筛候选，不筛已选（已选那两列是这一屏的条件本身，被搜索藏掉
   * 就会出现「有条件却看不见」）。输入即重画，词随重画保住——
   * 词是这份面板的局部状态，不改调用方手里那份 chips。
   */
  const term = document.createElement('input')
  term.type = 'search'
  term.className = 'quick-filter-search'
  term.placeholder = t('ui.filter.searchHint')
  term.setAttribute('aria-label', t('ui.filter.searchHint'))
  term.dataset.filterSearch = '1'
  term.value = keepValue
  if (deps.search === true) host.appendChild(term)

  const candidates = deps.candidates?.() ?? quickFilterCandidates(deps.records())
  const drawCandidates = (q: string): void => {
    const hit = (label: string): boolean => q === '' || label.toLowerCase().includes(q.toLowerCase())
    const pages = candidates.pages.filter((c) => hit(c.label))
    const tags = candidates.tags.filter((c) => hit(c.label))
    const refs = candidates.refs.filter((c) => hit(c.label))
    const fields = candidates.fields.filter((c) => hit(c.label))
    lists.replaceChildren()
    if (pages.length === 0 && tags.length === 0 && refs.length === 0 && fields.length === 0) {
      const p = document.createElement('p')
      p.className = 'quick-filter-empty'
      p.dataset.tip = t(deps.emptyText ?? 'ui.filter.empty')
      p.setAttribute('aria-label', t(deps.emptyText ?? 'ui.filter.empty'))
      renderIcon(p, 'lucide:filter-x', 'filter-x', 'sm')
      lists.appendChild(p)
      return
    }
    group('quick-filter-pages', 'ui.filter.pages', 'lucide:file', pages)
    group('quick-filter-tags', 'ui.filter.tags', 'lucide:tag', tags)
    group('quick-filter-refs', 'ui.filter.refs', 'lucide:link', refs)
    group('quick-filter-fields', 'ui.filter.fields', 'lucide:sliders-horizontal', fields)
  }
  const lists = document.createElement('div')
  lists.className = 'quick-filter-candidates'
  host.appendChild(lists)
  const group = (cls: string, title: MsgId, icon: string, items: readonly QuickFilterCandidate[]): void => {
    if (items.length === 0) return
    const g = document.createElement('div')
    g.className = `quick-filter-group ${cls}`
    const h = document.createElement('span')
    h.className = 'quick-filter-group-title'
    renderIcon(h, icon, 'tag', 'sm')
    h.append(document.createTextNode(t(title)))
    g.appendChild(h)
    const inColumn = (atom: QuickFilterAtom, col: 'include' | 'remove'): boolean =>
      state[col].some((a) => sameQuickFilterAtom(a, atom))
    for (const c of items) {
      const el = chip(c.atom, c.label, c.count, {
        click: (a) => (inColumn(a, 'include') ? deps.onDrop(a) : deps.onAdd(a, 'include')),
        shift: (a) => (inColumn(a, 'remove') ? deps.onDrop(a) : deps.onAdd(a, 'remove')),
        hint: 'ui.filter.chipHint',
      })
      const col = inColumn(c.atom, 'include') ? 'include' : inColumn(c.atom, 'remove') ? 'remove' : ''
      if (col !== '') el.dataset.on = col
      g.appendChild(el)
    }
    lists.appendChild(g)
  }
  drawCandidates(keepValue.trim())
  if (deps.search === true) {
    term.addEventListener('input', () => drawCandidates(term.value.trim()))
  }
  if (keepSearch) {
    term.focus()
    if (keepStart !== null && keepEnd !== null) term.setSelectionRange(keepStart, keepEnd)
  }

  const foot = document.createElement('div')
  foot.className = 'quick-filter-foot'
  if (deps.onEdit) {
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.className = 'quick-filter-edit'
    edit.dataset.filterEdit = '1'
    renderIcon(edit, 'lucide:sliders-horizontal', 'sliders-horizontal', 'sm')
    edit.append(document.createTextNode(t('ui.filter.editCondition')))
    edit.addEventListener('click', (e) => {
      e.stopPropagation()
      deps.onEdit?.(edit)
    })
    foot.appendChild(edit)
  }
  if (active && deps.onClear) {
    const clear = document.createElement('button')
    clear.type = 'button'
    clear.className = 'quick-filter-clear'
    clear.dataset.filterClear = '1'
    renderIcon(clear, 'lucide:x', 'x', 'sm')
    clear.append(document.createTextNode(t('ui.filter.clear')))
    clear.addEventListener('click', (e) => {
      e.stopPropagation()
      deps.onClear?.()
    })
    foot.appendChild(clear)
  }
  const stats = active ? deps.resultCount?.() : undefined
  if (stats) {
    const count = document.createElement('span')
    count.className = 'quick-filter-count'
    count.textContent = t('ui.filter.resultCount', { shown: stats.shown, total: stats.total })
    foot.appendChild(count)
  }
  if (foot.childElementCount > 0) host.appendChild(foot)
}

/** 一列已选 chips：列头 ＋ 这一颗颗（点击＝摘，Shift+点＝挪列） */
function filterCol(col: 'include' | 'remove', title: MsgId, atoms: readonly QuickFilterAtom[], deps: QuickFilterDeps): HTMLElement {
  const el = document.createElement('div')
  el.className = 'quick-filter-col'
  el.dataset.col = col
  const h = document.createElement('span')
  h.className = 'quick-filter-col-title'
  h.dataset.col = col
  renderIcon(h, col === 'include' ? 'lucide:plus' : 'lucide:minus', col === 'include' ? 'plus' : 'minus', 'sm')
  h.append(document.createTextNode(t(title)))
  el.appendChild(h)
  const gestures =
    col === 'include'
      ? { click: (a: QuickFilterAtom) => deps.onDrop(a), shift: (a: QuickFilterAtom) => deps.onAdd(a, 'remove'), hint: 'ui.filter.activeHint' as MsgId }
      : { click: (a: QuickFilterAtom) => deps.onDrop(a), shift: () => {}, hint: 'ui.filter.chipHintRemove' as MsgId }
  for (const a of atoms) {
    el.appendChild(
      chip(a, deps.labelOf(a), undefined, gestures, deps.onChipMenu ? (anchor) => deps.onChipMenu!(a, col, anchor) : undefined),
    )
  }
  return el
}

interface ChipGestures {
  click: (atom: QuickFilterAtom) => void
  shift: (atom: QuickFilterAtom) => void
  /** 提示这一颗上两种手势各是什么（`title`） */
  hint: MsgId
}

/**
 * 一颗 chip。候选带计数徽标（数＝这批记录里命中行数）；已选的不带——
 * 那颗数字在筛选生效后就说不清是「总命中」还是「剩余」，两说都错，干脆不说。
 */
function chip(
  atom: QuickFilterAtom,
  label: string,
  count: number | undefined,
  gestures: ChipGestures,
  menu?: (anchor: HTMLElement) => void,
): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'quick-filter-chip'
  const name = document.createElement('span')
  name.className = 'quick-filter-chip-name ui-ellipsis'
  name.textContent = label
  btn.appendChild(name)
  if (count !== undefined) {
    const n = document.createElement('span')
    n.className = 'quick-filter-chip-n'
    n.textContent = String(count)
    btn.appendChild(n)
  }
  btn.dataset.tip = t(gestures.hint)
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (e.shiftKey) gestures.shift(atom)
    else gestures.click(atom)
  })
  if (!menu) return btn
  /**
   * 二级动作只给已选 chip：点 chip 仍是主手势（摘除），`⋯` 承接「移到另一列／移除」。
   * 包一层只为让两颗按钮并排；主 chip 的 class 与手势不动，既有调用点照常按它找。
   */
  const wrap = document.createElement('span')
  wrap.className = 'quick-filter-chip-wrap'
  wrap.appendChild(btn)
  const more = document.createElement('button')
  more.type = 'button'
  more.className = 'quick-filter-chip-more'
  more.dataset.tip = t('ui.filter.chipMenu')
  more.setAttribute('aria-label', t('ui.filter.chipMenu'))
  renderIcon(more, 'lucide:ellipsis', 'ellipsis', 'sm')
  more.addEventListener('click', (e) => {
    e.stopPropagation()
    menu(more)
  })
  wrap.appendChild(more)
  return wrap
}
