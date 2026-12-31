/**
 * **目录卡**（左槽）：库里四类「结构块」各占一面。
 *
 * 页/标签两面走**归属边**：`belongsToTree` 把 `_belongsTo` 摊成导航行，根按本树重算
 * （父被露面筛掉 ⇒ 子升级为根，否则那块会从树里消失）。
 * 属性/自动化两面走**派生身份**：它们不参与归属组织，只按 `_kind`／`_automation`
 * 从索引列表平铺出来——没有边可摊，所以缩进恒为 0。
 *
 * ⚠️ 两种判据共用一行导航的形状，但只有前两面接拖拽：给身份块「归到它下面」写不进
 *    任何读路径（身份按 id 找、不看位置），亮起来的落点会是半个件。
 * ⚠️ 这里的行不是可编辑的块：`renderBlock` 只出图标＋名字，没有 `contenteditable`。
 *
 * 面内过滤与排序是本卡的**视图状态**（实例内、切面清空），判据在
 * `core/views/directory-rows.ts`：过滤只按块名（不搜正文，那是 ⌘O 的活），
 * 排序按一级段——根之间按名/时间换序、子树整段跟随（平铺面每行一段即全排）。
 * 列表封顶内滚：短目录自然高、长目录不撑爆槽。
 *
 * ⚠️ **持久实例、只对账不重建**（同回收站卡一条理由）：面 tab／排序钮正被点着、
 *    过滤框正输着字的时候整槽重画现造身体，钮闪、输入框丢焦点丢组合字。
 *    静态零件（tab 条／过滤框／排序条）建一次，`sync()` 只写状态；行按块 id
 *    复用外壳，内层行元素按块签名（modified＋激活＋命中别名）没变就不换。
 */
import type { BelongsRow } from '../../core/relations/hierarchy.ts'
import type { OpenAction } from '../../core/index.ts'
import { blockLabel, coverAssetOf, firstImageAssetOf, type Block, type FieldRow, type FindBlock } from '../../core/index.ts'
import { assetViewUsable, isImageMime } from '../../core/infra/assets.ts'
import { assetRefView, onAssetsChange } from '../../view/asset-views.ts'
import type { IdentityKind } from '../../core/model/model.ts'
import { t } from '../../core/infra/msg.ts'
import {
  directoryPage,
  directoryPageBudget,
  directoryRowsByKey,
  filterDirectoryRows,
  sortDirectoryRows,
  type DirectorySort,
} from '../../core/views/directory-rows.ts'
import { matchedNameOf } from '../../core/search/match-source.ts'
import { renderBlock, type BlockRenderCtx } from '../block-ui/block-renderers.ts'
import { cardList, cardNote } from '../chrome/card-parts.ts'
import { KeyedNodes, syncChildren } from '../../view/reconcile.ts'
import type { DockCard } from '../dock/dock.ts'
import { QueryGate } from '../overlay/query-gate.ts'
import { bindDropTarget, setDragBlock } from '../../view/dnd.ts'

/** 面顺序只在这里；新增身份要显式进来，不会从 `IDENTITY_KINDS` 自动漏入。 */
export type DirectoryFace = Extract<IdentityKind, 'page' | 'tag' | 'schema' | 'automation'>
export const DIRECTORY_FACES: readonly DirectoryFace[] = ['page', 'tag', 'schema', 'automation']

const FACE_LABELS = {
  page: 'ui.belongs.pages',
  tag: 'ui.belongs.tags',
  schema: 'ui.belongs.defs',
  automation: 'ui.belongs.automations',
} as const
const FACE_EMPTIES = {
  page: 'ui.belongs.emptyPages',
  tag: 'ui.belongs.emptyTags',
  schema: 'ui.belongs.emptyDefs',
  automation: 'ui.belongs.emptyAutomations',
} as const
const FACE_PLACEHOLDERS = {
  page: 'ui.page.pickerPlaceholder',
  tag: 'ui.belongs.tagFilter',
  schema: 'ui.belongs.schemaFilter',
  automation: 'ui.belongs.automationFilter',
} as const
const SORT_DEFS = [
  { key: 'default', label: 'ui.belongs.sortDefault' },
  { key: 'name', label: 'ui.belongs.sortName' },
  { key: 'time', label: 'ui.belongs.sortTime' },
] as const satisfies readonly { key: DirectorySort; label: string }[]
const DIRECTORY_PAGE_SIZE = 80

export interface BelongsTreeDeps {
  /**
   * 当前面的行（装配层现算）。页/标签走 `belongsToTree`，属性/自动化读索引列表平铺。
   * ⚠️ 每次重画都现算，不缓存：根集合随露面变，缓存会出现「补了露面位置还是旧的」。
   */
  rows: (face: DirectoryFace) => readonly BelongsRow[]
  fieldsOf: (id: string) => readonly FieldRow[]
  activeId: () => string
  /** 点一行：打开它（页/标签都是块，落点由 `place` 说） */
  open: (id: string, place?: OpenAction) => void
  /** 换面之后重画这一槽（槽内容由装配层排，组件自己不动别人的 DOM） */
  refresh: () => void
  /** 把一个块归到另一个块下面（拖入的落点含义；由装配层转成命令） */
  link: (childId: string, parentId: string) => void
  /** 当前面的排序键（偏好，从 prefs 读；default = 没选过） */
  sortOf: (face: DirectoryFace) => DirectorySort
  /** 写排序键偏好（default = 删掉那一格，不写盘） */
  setSort: (face: DirectoryFace, sort: DirectorySort) => void
  showMenu: (blockId: string, parentId: string | undefined, anchor: DOMRect, trigger: HTMLElement, face: DirectoryFace) => void
  /** 名字是否已被任何地址占用（不是只看当前面）：决定要不要给「新建」行 */
  hasName: (name: string) => boolean
  /** 按当前面建身份块（过滤框「无同名项」行走这一条；事务在装配层） */
  create: (face: DirectoryFace, name: string) => void
  /** 引用解析用（行名现算引用目标的名字）；不给 ⇒ 引用退回快照名 */
  find?: FindBlock
}

/** 一行的外壳零件：外壳按块 id 复用，内层行元素按签名换（见 `syncWrap`） */
interface BelongsWrapParts {
  wrap: HTMLElement
  rowEl: HTMLElement | null
  alias: HTMLElement
  sig: string
  row: BelongsRow | null
  linkable: boolean
}

export class BelongsTree {
  /** 当前看哪一面（**视图状态**：只在这一屏里，不落库、不落设备偏好） */
  private face: DirectoryFace = 'page'
  /** 面内过滤词（视图状态，切面清空） */
  private query = ''
  private shownRows = DIRECTORY_PAGE_SIZE

  /** 输入法组合闸：组合期不过滤，组合结束只发一次 */
  private readonly gate = new QueryGate()
  private readonly deps: BelongsTreeDeps
  private readonly bodyEl: HTMLElement
  private readonly tabBtns = new Map<DirectoryFace, HTMLButtonElement>()
  private readonly filterEl: HTMLInputElement
  private readonly sortBtns = new Map<DirectorySort, HTMLButtonElement>()
  private readonly listEl: HTMLElement
  private readonly emptyEl: HTMLElement
  private readonly createBtn: HTMLButtonElement
  private readonly countEl: HTMLElement
  private readonly moreBtn: HTMLButtonElement
  private readonly pageObserver: IntersectionObserver
  private readonly wraps = new KeyedNodes<string, BelongsWrapParts>()
  private readonly visible = new Set<BelongsWrapParts>()
  private cardVisible = false
  private readonly observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const parts = this.wraps.peek((target as HTMLElement).dataset.belongsRowKey ?? '')
      if (!parts || parts.wrap !== target) continue
      if (isIntersecting) this.visible.add(parts)
      else this.visible.delete(parts)
      this.syncCover(parts)
    }
  })
  private readonly offAssets = onAssetsChange(() => {
    for (const parts of this.visible) this.syncCover(parts)
  })
  private paintedRows = new Map<string, Map<string, BelongsRow>>()
  private readonly ctx: BlockRenderCtx

  constructor(deps: BelongsTreeDeps) {
    this.deps = deps
    this.ctx = {
      isActive: (id) => id === this.deps.activeId(),
      onOpen: (b, place) => this.deps.open(b.id, place),
      find: this.deps.find,
    }

    const body = document.createElement('div')
    body.className = 'belongs-tree'
    this.bodyEl = body

    // 面 tab：换面即清过滤与排序（视图状态随面重置），重画交给装配层
    const tabs = document.createElement('div')
    tabs.className = 'belongs-tabs'
    for (const face of DIRECTORY_FACES) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'belongs-tab'
      btn.dataset.face = face
      btn.textContent = t(FACE_LABELS[face])
      btn.addEventListener('click', () => {
        if (this.face === face) return
        this.face = face
        this.query = ''
        this.resetPage()
        this.filterEl.value = ''
        this.gate.reset()
        this.deps.refresh()
      })
      this.tabBtns.set(face, btn)
      tabs.appendChild(btn)
    }
    body.appendChild(tabs)

    // 面内过滤：一个输入框，只按块名筛当前面。输入走 IME 闸、局部重画列表
    // （不调 refresh——整槽重画会换掉这个输入框、丢焦点与光标）。
    const filter = document.createElement('input')
    filter.type = 'search'
    filter.className = 'belongs-filter'
    filter.addEventListener('compositionstart', () => this.gate.compositionStart())
    filter.addEventListener('compositionend', () => {
      if (this.gate.compositionEnd(filter.value)) {
        this.query = filter.value
        this.resetPage()
        this.paintList()
      }
    })
    filter.addEventListener('input', () => {
      if (this.gate.input(filter.value)) {
        this.query = filter.value
        this.resetPage()
        this.paintList()
      }
    })
    filter.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing) return
      const name = this.query.trim()
      if (name === '' || this.deps.hasName(name)) return
      e.preventDefault()
      this.submitCreate(name)
    })
    this.filterEl = filter
    body.appendChild(filter)

    // 排序切换：切的是当前面（偏好由装配层持有）；按钮常驻，激活态 sync 时现写
    const sortBar = document.createElement('div')
    sortBar.className = 'belongs-sort'
    sortBar.title = t('ui.belongs.sortTitle')
    for (const def of SORT_DEFS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'belongs-sort-btn'
      btn.dataset.sort = def.key
      btn.textContent = t(def.label)
      btn.addEventListener('click', () => {
        if (this.deps.sortOf(this.face) === def.key) return
        this.deps.setSort(this.face, def.key)
        this.resetPage()
        this.sync()
      })
      this.sortBtns.set(def.key, btn)
      sortBar.appendChild(btn)
    }
    body.appendChild(sortBar)

    this.listEl = cardList('belongs-list')
    body.appendChild(this.listEl)

    this.emptyEl = cardNote('')

    this.countEl = document.createElement('span')
    this.moreBtn = document.createElement('button')
    this.moreBtn.type = 'button'
    this.moreBtn.className = 'belongs-more'
    this.moreBtn.addEventListener('click', () => this.showMore())
    // 外槽可能裁掉目录下半截。分页看列表自己的视口，封面仍看整个窗口。
    this.pageObserver = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      // 换词或手动翻页后，上一批的相交通知可能才送到。
      if (this.moreBtn.getBoundingClientRect().top <= this.listEl.getBoundingClientRect().bottom) this.showMore()
    }, { root: this.listEl })

    this.createBtn = document.createElement('button')
    this.createBtn.type = 'button'
    this.createBtn.className = 'belongs-create'
    this.createBtn.addEventListener('click', () => this.submitCreate(this.createBtn.dataset.createName ?? ''))
  }

  /** 每次整槽重画都从这里取一张卡（身体恒为同一棵，只对账） */
  card(visible: boolean): DockCard {
    if (!visible) {
      this.cardVisible = false
      for (const parts of this.visible) this.syncCover(parts)
      this.observer.disconnect()
      this.pageObserver.disconnect()
      this.visible.clear()
    } else {
      this.cardVisible = true
      this.sync()
    }
    return { id: 'belongs', title: t('ui.belongs.treeTitle'), body: this.bodyEl }
  }

  dispose(): void {
    this.cardVisible = false
    this.offAssets()
    this.observer.disconnect()
    this.pageObserver.disconnect()
    this.visible.clear()
  }

  private syncCover(parts: BelongsWrapParts): void {
    const block = parts.row?.block
    const slot = parts.rowEl?.querySelector<HTMLElement>('.p-ico[data-icon=""]')
    if (!slot || !block) return
    const previous = slot.querySelector<HTMLImageElement>('.belongs-cover')
    const ref = this.face === 'page' && this.visible.has(parts)
      ? coverAssetOf(block, undefined, this.deps.find, firstImageAssetOf(this.deps.fieldsOf(block.id)))
      : ''
    const asset = ref ? assetRefView(ref) : null
    if (!asset || !assetViewUsable(asset) || (asset.mime && !isImageMime(asset.mime))) {
      previous?.remove()
      return
    }
    if (previous?.getAttribute('src') === asset.url) return
    previous?.remove()
    const img = document.createElement('img')
    img.className = 'belongs-cover'
    img.alt = ''
    img.draggable = false
    img.decoding = 'async'
    img.hidden = true
    img.addEventListener('load', () => { img.hidden = false }, { once: true })
    img.src = asset.url
    slot.appendChild(img)
  }

  /** 把静态零件与列表写成当前这一份的形状（同序的节点一个不动） */
  private sync(): void {
    for (const [face, btn] of this.tabBtns) {
      const on = face === this.face
      if (on) btn.dataset.active = '1'
      else delete btn.dataset.active
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    const placeholder = t(FACE_PLACEHOLDERS[this.face])
    if (this.filterEl.placeholder !== placeholder) this.filterEl.placeholder = placeholder
    // 过滤词只在非聚焦时从状态回写：正输着字（含组合期）时输入框是当前真相
    if (document.activeElement !== this.filterEl && this.filterEl.value !== this.query) {
      this.filterEl.value = this.query
    }
    const sort = this.deps.sortOf(this.face)
    for (const [key, btn] of this.sortBtns) {
      const on = key === sort
      if (on) btn.dataset.active = '1'
      else delete btn.dataset.active
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
    this.paintList()
  }

  // 本面的有效行：先按名字过滤，再按一级段排序——根之间换序、子树整段跟随；
  // 平铺面每行 depth=0，各自成段，自然就是全排。一个算法覆盖两种面。
  private visibleRows(): readonly BelongsRow[] {
    const all = this.deps.rows(this.face)
    const matched = this.query.trim() === '' ? all : filterDirectoryRows(all, this.query, this.deps.find)
    const sort = this.deps.sortOf(this.face)
    return sort === 'default' ? matched : sortDirectoryRows(matched, sort, this.deps.find)
  }

  private submitCreate(name: string): void {
    if (name === '' || this.deps.hasName(name)) return
    this.query = ''
    this.resetPage()
    this.filterEl.value = ''
    this.deps.create(this.face, name)
  }

  /**
   * **名字变更的局部对账**：只重画当前已在池里且 id 命中的行（不重扫目录、不重建列表）。
   * 行的 `sig` 已含 `blockLabel`，所以同一毫秒内连续改名/撤销也会换字。
   */
  relabel(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return
    for (const id of ids) {
      for (const [key, row] of this.paintedRows.get(id) ?? []) this.syncWrap(key, row)
    }
  }

  private resetPage(): void {
    this.shownRows = DIRECTORY_PAGE_SIZE
    this.listEl.scrollTop = 0
  }

  private showMore(): void {
    if (!this.cardVisible || !this.moreBtn.isConnected) return
    this.shownRows += DIRECTORY_PAGE_SIZE
    this.paintList()
  }

  /** 局部重画列表：过滤/排序都不动过滤框与卡壳；行按块 id 复用外壳 */
  private paintList(): void {
    const allRows = this.visibleRows()
    this.shownRows = directoryPageBudget(this.shownRows, allRows.length, DIRECTORY_PAGE_SIZE)
    const page = directoryPage(allRows, this.shownRows)
    const keyedRows = directoryRowsByKey(page.rows)
    this.paintedRows = new Map()
    for (const [key, row] of keyedRows) {
      let occurrences = this.paintedRows.get(row.block.id)
      if (!occurrences) this.paintedRows.set(row.block.id, (occurrences = new Map()))
      occurrences.set(key, row)
    }
    const name = this.query.trim()
    const creatable = name !== '' && !this.deps.hasName(name)
    const desired: Node[] = []
    if (page.total > DIRECTORY_PAGE_SIZE) {
      this.countEl.className = 'belongs-count'
      this.countEl.textContent = `${page.shown} / ${page.total}`
      desired.push(this.countEl)
    }
    if (page.shown === 0) {
      if (creatable) desired.push(this.syncCreateBtn(name))
      else {
        const text = t(FACE_EMPTIES[this.face])
        if (this.emptyEl.textContent !== text) this.emptyEl.textContent = text
        desired.push(this.emptyEl)
      }
    } else {
      for (const occurrences of this.paintedRows.values()) {
        for (const [key, row] of occurrences) desired.push(this.syncWrap(key, row))
      }
      if (creatable) desired.push(this.syncCreateBtn(name))
    }
    if (page.hasMore) {
      this.moreBtn.textContent = t('ui.doctree.more')
      desired.push(this.moreBtn)
    }
    syncChildren(this.listEl, desired)
    // 追加后若仍未撑满列表，页尾不会重新跨过视口边界，需要再观察一次。
    this.pageObserver.disconnect()
    if (this.cardVisible && page.hasMore) this.pageObserver.observe(this.moreBtn)
    const pageKeys = [...keyedRows.keys()]
    if (this.cardVisible) for (const key of pageKeys) {
      const parts = this.wraps.peek(key)
      if (parts) this.observer.observe(parts.wrap)
    }
    this.wraps.retain(pageKeys, (parts) => {
      this.observer.unobserve(parts.wrap)
      this.visible.delete(parts)
    })
  }

  /** 「无同名项」才给新建行：它是列表的最后一行，不是第二个表单（一颗复用，字现写） */
  private syncCreateBtn(name: string): HTMLButtonElement {
    this.createBtn.dataset.createName = name
    const text = t('ui.belongs.create', { name })
    if (this.createBtn.textContent !== text) this.createBtn.textContent = text
    return this.createBtn
  }

  private wrapFor(key: string, id: string): BelongsWrapParts {
    return this.wraps.take(key, () => {
      const wrap = document.createElement('div')
      wrap.className = 'belongs-row'
      const parts: BelongsWrapParts = {
        wrap,
        rowEl: null,
        alias: document.createElement('span'),
        sig: '',
        row: null,
        linkable: false,
      }
      parts.alias.className = 'belongs-row-alias ui-ellipsis'
      // 右键：块操作 + 这一行的归属边（parentId 只有页/标签树里的非根行有）——
      // 监听只绑一次，读当前记录（行可能已换父）
      wrap.addEventListener('contextmenu', (e) => {
        const row = parts.row
        if (!row) return
        e.preventDefault()
        e.stopPropagation()
        this.deps.showMenu(row.block.id, row.parentId, wrap.getBoundingClientRect(), wrap, this.face)
      })
      wrap.addEventListener('dragstart', (e) => {
        if (!parts.linkable) return
        setDragBlock(e.dataTransfer, id)
      })
      bindDropTarget(wrap, {
        effect: 'link',
        targetId: () => id,
        // 自己落自己没意思（命令层也会拒，但悬停就不该亮）；非 linkable 面不亮落点
        accept: (other) => parts.linkable && other !== id,
        hint: () =>
          t('ui.dnd.linkTo', {
            name: parts.row ? blockLabel(parts.row.block, this.deps.find) : id,
          }),
        onDrop: (childId, parentId) => {
          if (parentId) this.deps.link(childId, parentId)
        },
      })
      return parts
    })
  }

  /** 一行写成当前这一份：外壳复用，内层行按签名（块改过/激活/命中别名变了才换） */
  private syncWrap(key: string, row: BelongsRow): HTMLElement {
    const parts = this.wrapFor(key, row.block.id)
    parts.row = row
    // 身份块不参与归属组织：给它亮一个「归到它下面」的落点，写了也不改变任何读路径
    const linkable = this.face === 'page' || this.face === 'tag'
    parts.linkable = linkable
    const { wrap } = parts
    wrap.dataset.depth = String(row.depth)
    wrap.dataset.belongsId = row.block.id
    wrap.dataset.belongsRowKey = key
    if (linkable) wrap.dataset.peekTo = row.block.id
    else delete wrap.dataset.peekTo
    if (wrap.style.getPropertyValue('--depth') !== String(row.depth)) {
      wrap.style.setProperty('--depth', String(row.depth))
    }
    wrap.draggable = linkable

    // 命中自证：按副别名筛进来、行上却只画主名 ⇒ 用户看不出为什么留下；命中名挂在行尾
    const hit = this.query.trim() === '' ? null : matchedNameOf(row.block, this.query)
    const showAlias = hit !== null && !hit.isPrimary
    const label = blockLabel(row.block, this.deps.find)
    // `modified` is a timestamp, not a render version: two commits can share one millisecond.
    // Include the value this row paints so rapid icon picks cannot keep the previous SVG.
    const sig = belongsRowRenderSignature(
      row.block,
      label,
      row.block.id === this.deps.activeId(),
      showAlias && hit ? hit.text : '',
    )
    if (sig !== parts.sig) {
      parts.sig = sig
      parts.rowEl = renderRow(row.block, this.ctx)
    }
    if (this.visible.has(parts)) this.syncCover(parts)
    const desired: Node[] = []
    if (parts.rowEl) desired.push(parts.rowEl)
    if (showAlias) {
      if (parts.alias.textContent !== hit.text) parts.alias.textContent = hit.text
      parts.alias.title = t('ui.nameChoice.aliasOf', { alias: hit.text, name: blockLabel(row.block, this.deps.find) })
      desired.push(parts.alias)
    }
    syncChildren(wrap, desired)
    return wrap
  }
}

/** The row shell's painted fields participate in keyed DOM reuse. */
export function belongsRowRenderSignature(b: Block, label: string, active: boolean, alias: string): string {
  return JSON.stringify([b.modified, b.props?._icon ?? '', label, active, alias])
}

/** 一行导航（与槽里其它块走同一个渲染器；这里只包一个缩进壳） */
function renderRow(b: Block, ctx: BlockRenderCtx): HTMLElement {
  return renderBlock(b, ctx)
}
