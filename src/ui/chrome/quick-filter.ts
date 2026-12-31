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
 *   · **点已保存预设** ＝ 应用；**再点已应用的那颗** ＝ 取消（清条件）——与候选同一条 toggle。
 *
 * 每次手势后调用方重画这份内容（面板不关——用户常连点几颗），
 * 重画就是再调一次 `renderQuickFilter`，没有第二份渲染路径。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { matchingNameOf } from '../../core/search/name-match.ts'
import { renderIcon } from '../../view/icons.ts'
import { inlineTagEl, paintTargetColor } from './target-token.ts'
import {
  quickFilterActive,
  quickFilterAtomId,
  quickFilterCandidates,
  sameQuickFilterAtom,
  type FilterPreset,
  type QuickFilterAtom,
  type QuickFilterCandidate,
  type QuickFilterCandidates,
  type QuickFilterMode,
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
  /**
   * 标签原子的标签色原值（`_color`）：显式配色才染，未配色缺省中性 token。
   * 只作用于标签原子——筛选里的 `#名` 与正文行内标签同一身份，同一份色。
   */
  colorOf?: (atom: QuickFilterAtom) => string | undefined
  /** 加一颗（已在另一列时由模型层挪列）；改完由持有方重画这一屏与这份内容 */
  onAdd: (atom: QuickFilterAtom, to: 'include' | 'remove') => void
  /** 摘一颗 */
  onDrop: (atom: QuickFilterAtom) => void
  /**
   * 切换包含条件的组合方式（且／或）。不给 ⇒ 不画分段开关（仍是两列 chips 的旧面）；
   * 给了且包含列非空时画在状态段顶部，切换后由持有方落回条件树并重画。
   */
  onModeChange?: (mode: QuickFilterMode) => void
  /**
   * 清空条件树（有筛选时才有这颗按钮）。
   * 也是已应用预设的再点落点：预设应用的是整棵条件，再点 _取消_ 即清整棵，
   * 与「应用预设」互为逆操作；不给它（或没开清除钮的面）时保持重复应用。
   */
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
  /**
   * 搜索框里的字能直接当条件：给「正文含这几个字」的行数。
   * 第一颗候选就是它，回车即加。
   */
  textCount?: (q: string) => number
  /** 空候选时的那句话（各处材料不同，措辞跟着说） */
  emptyText?: MsgId
}

/**
 * **焦点按身份跨重画保全**：每次手势整面重画会把 DOM 全摘掉，
 * 焦点落在被摘的按钮上就掉回 `BODY`——连点/连按全断、后续按键落到背景编辑器。
 * 每个可聚焦件带稳定的 `data-focus-key`，重画前记下、画完按 key 寻回。
 * 宿主整面重画（视图轴面板）用同一对 helper 在自己的层保全，不各写一份。
 */
export function capturePanelFocus(root: HTMLElement): string | null {
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || !root.contains(el)) return null
  return el.dataset.focusKey ?? null
}

export function restorePanelFocus(root: HTMLElement, key: string | null): void {
  if (!key) return
  const find = (k: string) => root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(k)}"]`)
  let target = find(key)
  // 已选 chip 被摘掉/二级钮随菜单消失时，退回同一颗 atom 的候选（手还在同一件事上）
  // sel/more 键是 `<who>:<col>:<atomFocusKey>`，atomFocusKey 本身含 `:`（种类:目标），
  // 候选键是 `cand:<atomFocusKey>`——跳两段拼回，不按段数猜。
  if (!target && (key.startsWith('sel:') || key.startsWith('more:'))) {
    target = find(`cand:${key.split(':').slice(2).join(':')}`)
  }
  // 目标整体没了（清除筛选后钮不存在）→ 落到搜索框：面板里唯一恒在的输入
  if (!target) target = root.querySelector<HTMLElement>('[data-filter-search="1"]')
  if (target && document.activeElement !== target) target.focus()
}

/**
 * 整张面板拆了重画，手上的事不断：焦点回到同一件、搜索框里没打完的字还在。
 * 外层自己 `replaceChildren` 的宿主（轴面板、派生栏弹层）都从这里过，不各记一半。
 */
export function repaintPanel(root: HTMLElement, paint: () => void): void {
  const key = capturePanelFocus(root)
  const word = root.querySelector<HTMLInputElement>('[data-filter-search="1"]')?.value ?? ''
  paint()
  const box = root.querySelector<HTMLInputElement>('[data-filter-search="1"]')
  if (box && word !== '' && box.value === '') {
    box.value = word
    box.dispatchEvent(new Event('input'))
  }
  restorePanelFocus(root, key)
}

/** 一颗 atom 的稳定身份（种类＋目标 id）：只求重画前后对得上，不求可读 */
export function atomFocusKey(atom: QuickFilterAtom): string {
  const kind = 'tag' in atom
    ? 'tag'
    : 'text' in atom
      ? 'text'
    : 'search' in atom
      ? 'search'
    : 'role' in atom
      ? 'role'
    : 'prop' in atom
      ? 'prop'
      : 'ref' in atom
        ? `ref-${atom.ref.kind.join('+')}`
        : 'is' in atom.up
          ? 'up-is'
          : 'up-ref'
  return `${kind}:${quickFilterAtomId(atom)}`
}

/** 这颗 chip 是不是「标签」：块归属 `{tag}` 或行内标签 `{ref,tagMention}`——同画行内标签 token */
export function isTagAtom(atom: QuickFilterAtom): boolean {
  return 'tag' in atom || ('ref' in atom && atom.ref.kind.includes('tagMention'))
}

export function filterSearch(hint: string, draw: (query: string) => void): HTMLInputElement {
  const term = document.createElement('input')
  term.type = 'search'
  term.className = 'quick-filter-search'
  term.placeholder = hint
  term.setAttribute('aria-label', hint)
  term.dataset.filterSearch = '1'
  term.dataset.focusKey = 'search'
  term.addEventListener('input', (e) => {
    if (!(e instanceof InputEvent && e.isComposing)) draw(term.value.trim())
  })
  term.addEventListener('compositionend', () => draw(term.value.trim()))
  return term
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
  const focusKey = capturePanelFocus(host)
  host.replaceChildren()

  const state = deps.state()
  const active = deps.active ?? quickFilterActive(state)
  const complex = deps.complexSummary !== undefined
  // 候选整面只算一次：已选列的别名辅层与候选列共用同一份事实
  const candidatesAll = deps.candidates?.() ?? quickFilterCandidates(deps.records())
  const alsoByAtom = new Map<string, readonly string[]>()
  for (const c of [...candidatesAll.pages, ...candidatesAll.tags, ...candidatesAll.inlineTags, ...candidatesAll.refs, ...candidatesAll.fields]) {
    if (c.also !== undefined && c.also.length > 0) alsoByAtom.set(atomFocusKey(c.atom), c.also)
  }

  if (complex) {
    const row = document.createElement('div')
    row.className = 'quick-filter-status quick-filter-complex'
    row.dataset.tip = deps.complexSummary
    row.setAttribute('aria-label', deps.complexSummary ?? '')
    renderIcon(row, 'lucide:quote', 'quote', 'sm')
    row.append(document.createTextNode(deps.complexSummary ?? ''))
    if (deps.onSavePreset) row.appendChild(savePresetButton(deps))
    host.appendChild(row)
  } else if (!active) {
    /* 没有条件就不画两列空壳：一句「显示全部」就是当前状态 */
    const row = document.createElement('div')
    row.className = 'quick-filter-status quick-filter-status-empty'
    row.textContent = t('ui.filter.noFilter')
    host.appendChild(row)
  } else {
    /* 两列已选 chips：点候选后常连点，列与 chips 都留在原位 */
    const status = document.createElement('div')
    status.className = 'quick-filter-status'
    /*
      且／或只作用于「包含」这一组；排除列永远是「不许命中」。没有包含 chips 时
      切换不改变判定，不画一个点了没反应的旋钮。
    */
    if (deps.onModeChange !== undefined && state.include.length > 0) {
      status.appendChild(modeSwitch(state.mode, deps.onModeChange))
    }
    const cols = document.createElement('div')
    cols.className = 'quick-filter-cols'
    cols.append(
      selectedAtomColumn('include', state.include, deps, alsoByAtom),
      selectedAtomColumn('remove', state.remove, deps, alsoByAtom),
    )
    if (deps.onSavePreset) cols.appendChild(savePresetButton(deps))
    status.appendChild(cols)
    host.appendChild(status)
  }

  const saved = deps.saved ?? []
  if (saved.length > 0) {
    const section = document.createElement('div')
    section.className = 'quick-filter-saved'
    const head = document.createElement('div')
    head.className = 'quick-filter-saved-head'
    const title = document.createElement('span')
    title.className = 'quick-filter-saved-title'
    title.textContent = t('ui.filter.saved')
    head.appendChild(title)
    section.appendChild(head)
    const list = document.createElement('div')
    list.className = 'quick-filter-saved-list'
    for (const preset of saved) {
      const isActive = preset.id === deps.activePresetId
      const item = document.createElement('span')
      item.className = 'quick-filter-saved-item'
      if (isActive) item.dataset.active = '1'
      const apply = document.createElement('button')
      apply.type = 'button'
      apply.className = 'quick-filter-saved-name ui-ellipsis'
      apply.dataset.focusKey = `preset:${preset.id}`
      // 再点已应用的预设 ＝ 取消选择（清条件），与候选 chip 的 toggle 同一条手势；
      // 提示与 aria-pressed 跟着当前态走，hover 时就说得出下一步会发生什么。
      apply.dataset.tip = t(isActive ? 'ui.filter.presetCancel' : 'ui.filter.presetApply')
      apply.setAttribute('aria-pressed', isActive ? 'true' : 'false')
      apply.textContent = preset.name
      apply.addEventListener('click', (e) => {
        e.stopPropagation()
        if (isActive && deps.onClear) deps.onClear()
        else deps.onApplyPreset?.(preset)
      })
      item.appendChild(apply)
      if (deps.onDeletePreset) {
        const del = document.createElement('button')
        del.type = 'button'
        del.className = 'quick-filter-saved-del'
        del.dataset.focusKey = `preset-del:${preset.id}`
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
    host.appendChild(section)
  }

  /**
   * 搜索框：只筛候选，不筛已选（已选那两列是这一屏的条件本身，被搜索藏掉
   * 就会出现「有条件却看不见」）。输入即重画，词随重画保住——
   * 词是这份面板的局部状态，不改调用方手里那份 chips。
   */
  // 只有接了 `textCount` 的面能直接拿打的字筛正文；中心大纲那台只用来找候选
  const hint = t(deps.textCount ? 'ui.filter.typeHint' : 'ui.filter.searchHint')
  const term = filterSearch(hint, (q) => drawCandidates(q))
  term.value = keepValue
  if (deps.search === true) host.appendChild(term)

  const candidates = candidatesAll
  // 当前查询词（group 画 chip 时读它补「命中的那个名字」；drawCandidates 每次刷新）
  let queryNow = ''
  /**
   * 这一颗为什么能被搜中：显示名、辅层别名、全部地址（`names`）逐个名字判——
   * 多词只在同一个名字里全含（与目录/⌘O 同一份词法）。返回命中的那个名字。
   */
  const matchOf = (c: QuickFilterCandidate, q: string): string | null =>
    matchingNameOf([c.label, ...(c.also ?? []), ...(c.names ?? [])], q)
  const drawCandidates = (q: string): void => {
    queryNow = q
    const hitCand = (c: QuickFilterCandidate): boolean => q === '' || matchOf(c, q) !== null
    const pages = candidates.pages.filter(hitCand)
    const tags = candidates.tags.filter(hitCand)
    const inlineTags = candidates.inlineTags.filter(hitCand)
    const refs = candidates.refs.filter(hitCand)
    const fields = candidates.fields.filter(hitCand)
    lists.replaceChildren()
    if (q !== '' && deps.textCount) {
      group('quick-filter-text', 'ui.query.kind.text', 'lucide:type', [
        { atom: { search: { match: q } }, label: t('ui.filter.textWord', { q }), names: [q], count: deps.textCount(q) },
      ])
    } else if (pages.length === 0 && tags.length === 0 && inlineTags.length === 0 && refs.length === 0 && fields.length === 0) {
      /**
       * 空态要直接可见：解释埋进 hover tip 等于没说（搜索打错时只剩一颗图标）。
       * 搜索无命中再给「清除搜索」当场出口，不用先把词逐字删回去试。
       */
      const p = document.createElement('p')
      p.className = 'quick-filter-empty'
      renderIcon(p, 'lucide:filter-x', 'filter-x', 'sm')
      if (q !== '') {
        p.append(document.createTextNode(t('ui.filter.noHit', { q })))
        const clearSearch = document.createElement('button')
        clearSearch.type = 'button'
        clearSearch.className = 'quick-filter-search-clear'
        clearSearch.dataset.focusKey = 'search-clear'
        clearSearch.textContent = t('ui.filter.clearSearch')
        clearSearch.addEventListener('click', (e) => {
          e.stopPropagation()
          term.value = ''
          drawCandidates('')
          term.focus()
        })
        p.appendChild(clearSearch)
      } else {
        p.append(document.createTextNode(t(deps.emptyText ?? 'ui.filter.empty')))
      }
      lists.appendChild(p)
      return
    }
    group('quick-filter-pages', 'ui.filter.pages', 'lucide:file', pages)
    group('quick-filter-tags', 'ui.filter.tags', 'lucide:tag', tags)
    group('quick-filter-inline-tags', 'ui.mount.kind.tagMention', 'lucide:hash', inlineTags)
    group('quick-filter-refs', 'ui.filter.refs', 'lucide:link', refs)
    group('quick-filter-fields', 'ui.filter.fields', 'lucide:sliders-horizontal', fields)
  }
  /**
   * 手势提示常驻候选区上方一行：Shift+点＝排除是核心手势，
   * 只藏在 hover tip 里等于触屏/键盘用户看不见这条路（提示行是教学，不是说明文）。
   */
  const totalCandidates = candidates.pages.length + candidates.tags.length + candidates.inlineTags.length + candidates.refs.length + candidates.fields.length
  if (totalCandidates > 0) {
    const hint = document.createElement('div')
    hint.className = 'quick-filter-hint'
    hint.textContent = t('ui.filter.chipHint')
    host.appendChild(hint)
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
      const col = inColumn(c.atom, 'include') ? 'include' : inColumn(c.atom, 'remove') ? 'remove' : ''
      // 按路径段命中的地址不在辅层叶子上：把命中的那个名字补进辅层（命中自证）
      const matched = matchOf(c, queryNow)
      const displayAlso = [
        ...(c.also ?? []),
        ...(matched !== null && matched !== c.label && !(c.also ?? []).includes(matched) ? [matched] : []),
      ]
      const el = filterChip(
        c.atom,
        c.label,
        c.count,
        {
          click: (a) => (inColumn(a, 'include') ? deps.onDrop(a) : deps.onAdd(a, 'include')),
          shift: (a) => (inColumn(a, 'remove') ? deps.onDrop(a) : deps.onAdd(a, 'remove')),
          hint: 'ui.filter.chipHint',
        },
        undefined,
        {
          focusKey: `cand:${atomFocusKey(c.atom)}`,
          pressed: col !== '',
          tag: isTagAtom(c.atom),
          tagColor: deps.colorOf?.(c.atom),
          also: displayAlso.length > 0 ? displayAlso : undefined,
          ariaLabel:
            col === ''
              ? undefined
              : `${c.label}${displayAlso.length > 0 ? ` · ${displayAlso.join('、')}` : ''} · ${c.count} · ${t(col === 'include' ? 'ui.filter.include' : 'ui.filter.remove')}`,
        },
      )
      if (col !== '') el.dataset.on = col
      g.appendChild(el)
    }
    lists.appendChild(g)
  }
  drawCandidates(keepValue.trim())
  if (deps.search === true) {
    term.addEventListener('keydown', (e) => {
      const q = term.value.trim()
      // 组合期的回车是在选字，不是在加条件
      if (e.key !== 'Enter' || e.isComposing || q === '' || !deps.textCount) return
      e.preventDefault()
      term.value = ''
      deps.onAdd({ search: { match: q } }, 'include')
    })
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
    edit.dataset.focusKey = 'edit'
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
    clear.dataset.focusKey = 'clear'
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
    count.setAttribute('aria-live', 'polite')
    count.textContent = t('ui.filter.resultCount', { shown: stats.shown, total: stats.total })
    foot.appendChild(count)
  }
  if (foot.childElementCount > 0) host.appendChild(foot)
  restorePanelFocus(host, focusKey)
}

/** 包含条件的且／或分段开关：两段都带可见短词，选中态归 `.ui-btn[data-active]` */
function modeSwitch(mode: QuickFilterMode, onChange: (mode: QuickFilterMode) => void): HTMLElement {
  const row = document.createElement('div')
  row.className = 'quick-filter-mode'
  row.setAttribute('role', 'group')
  row.setAttribute('aria-label', t('ui.filter.modeLabel'))
  const label = document.createElement('span')
  label.className = 'quick-filter-mode-label'
  label.textContent = t('ui.filter.modeLabel')
  row.appendChild(label)
  const seg = document.createElement('div')
  seg.className = 'quick-filter-mode-seg'
  const current: QuickFilterMode = mode === 'any' ? 'any' : 'all'
  for (const value of ['all', 'any'] as const) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn quick-filter-mode-btn'
    btn.dataset.filterMode = value
    btn.dataset.focusKey = `mode:${value}`
    btn.dataset.tip = t(value === 'all' ? 'ui.filter.modeAndHint' : 'ui.filter.modeOrHint')
    btn.setAttribute('aria-label', t(value === 'all' ? 'ui.filter.modeAndHint' : 'ui.filter.modeOrHint'))
    btn.setAttribute('aria-pressed', current === value ? 'true' : 'false')
    if (current === value) btn.dataset.active = '1'
    btn.textContent = t(value === 'all' ? 'ui.filter.modeAnd' : 'ui.filter.modeOr')
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (current === value) return
      onChange(value)
    })
    seg.appendChild(btn)
  }
  row.appendChild(seg)
  return row
}

/** 保存当前筛选的按钮：非空时留在已保存段头，空列表时挪到脚部，拼装只有这一份 */
function savePresetButton(deps: QuickFilterDeps): HTMLButtonElement {
  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'quick-filter-save'
  save.dataset.filterSave = '1'
  save.dataset.focusKey = 'save'
  renderIcon(save, 'lucide:bookmark-plus', 'bookmark-plus', 'sm')
  save.append(document.createTextNode(t('ui.filter.saveCurrent')))
  save.addEventListener('click', (e) => {
    e.stopPropagation()
    deps.onSavePreset?.()
  })
  return save
}

export function filterColumn(col: 'include' | 'remove'): HTMLElement {
  const el = document.createElement('div')
  el.className = 'quick-filter-col'
  el.dataset.col = col
  const h = document.createElement('span')
  h.className = 'quick-filter-col-title'
  h.dataset.col = col
  renderIcon(h, col === 'include' ? 'lucide:plus' : 'lucide:minus', col === 'include' ? 'plus' : 'minus', 'sm')
  h.append(document.createTextNode(t(col === 'include' ? 'ui.filter.include' : 'ui.filter.remove')))
  el.appendChild(h)
  return el
}

function selectedAtomColumn(
  col: 'include' | 'remove',
  atoms: readonly QuickFilterAtom[],
  deps: QuickFilterDeps,
  alsoByAtom: ReadonlyMap<string, readonly string[]>,
): HTMLElement {
  const el = filterColumn(col)
  const gestures =
    col === 'include'
      ? { click: (a: QuickFilterAtom) => deps.onDrop(a), shift: (a: QuickFilterAtom) => deps.onAdd(a, 'remove'), hint: 'ui.filter.activeHint' as MsgId }
      : { click: (a: QuickFilterAtom) => deps.onDrop(a), shift: () => {}, hint: 'ui.filter.chipHintRemove' as MsgId }
  for (const a of atoms) {
    const label = deps.labelOf(a)
    const also = alsoByAtom.get(atomFocusKey(a))
    el.appendChild(
      filterChip(a, label, undefined, gestures, deps.onChipMenu ? (anchor) => deps.onChipMenu!(a, col, anchor) : undefined, {
        focusKey: `sel:${col}:${atomFocusKey(a)}`,
        tag: isTagAtom(a),
        tagColor: deps.colorOf?.(a),
        also,
        ariaLabel: `${label}${also !== undefined && also.length > 0 ? ` · ${also.join('、')}` : ''} · ${t(col === 'include' ? 'ui.filter.include' : 'ui.filter.remove')}`,
      }),
    )
  }
  return el
}

interface ChipGestures<T> {
  click: (atom: T) => void
  shift: (atom: T) => void
  /** 提示这一颗上两种手势各是什么（`title`） */
  hint: MsgId
}

/**
 * 一颗 chip。候选带计数徽标（数＝这批记录里命中行数）；已选的不带——
 * 那颗数字在筛选生效后就说不清是「总命中」还是「剩余」，两说都错，干脆不说。
 */
export function filterChip<T extends QuickFilterAtom | string>(
  atom: T,
  label: string,
  count: number | undefined,
  gestures: ChipGestures<T>,
  menu?: (anchor: HTMLElement) => void,
  opts?: { focusKey?: string; pressed?: boolean; ariaLabel?: string; tag?: boolean; tagColor?: string; also?: readonly string[] },
): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'quick-filter-chip'
  if (opts?.focusKey) btn.dataset.focusKey = opts.focusKey
  if (opts?.pressed !== undefined) btn.setAttribute('aria-pressed', opts.pressed ? 'true' : 'false')
  if (opts?.ariaLabel) btn.setAttribute('aria-label', opts.ariaLabel)
  const name = document.createElement('span')
  name.className = 'quick-filter-chip-name ui-ellipsis'
  if (opts?.tag === true) {
    /**
     * 标签原子画成正文里的行内标签（`#名` token）：容器是可点按钮（边框＝态），
     * 名本身是 token——类一眼可读，显式配色时色跟块走。选中列的底色归状态
     * （包含/排除），token 底只在候选态在场。
     */
    btn.classList.add('quick-filter-chip--tag')
    const id = typeof atom === 'string' ? atom : quickFilterAtomId(atom)
    if (id) name.dataset.peekTo = id
    paintTargetColor(btn, opts.tagColor)
    name.appendChild(inlineTagEl(label, opts.tagColor))
  } else {
    name.textContent = label
  }
  // 别名辅层：身份仍是一颗 chip，主名之外把这批记录里实际写过的拼写 muted 附在名后——
  // 认得出「我写的是哪个字」，又不把同一条件拆成两个开关。
  if (opts?.also !== undefined && opts.also.length > 0) {
    const also = document.createElement('span')
    also.className = 'quick-filter-chip-also'
    also.textContent = ` · ${opts.also.join('、')}`
    name.appendChild(also)
  }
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
  if (opts?.focusKey) more.dataset.focusKey = opts.focusKey.replace(/^sel:/, 'more:')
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
