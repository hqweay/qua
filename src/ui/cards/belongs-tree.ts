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
 */
import type { BelongsRow } from '../../core/relations/hierarchy.ts'
import type { OpenAction } from '../../core/index.ts'
import { blockLabel, type Block, type FindBlock } from '../../core/index.ts'
import type { IdentityKind } from '../../core/model/model.ts'
import { t } from '../../core/infra/msg.ts'
import {
  filterDirectoryRows,
  sortDirectoryRows,
  type DirectorySort,
} from '../../core/views/directory-rows.ts'
import { matchedNameOf } from '../../core/search/match-source.ts'
import { renderBlock, type BlockRenderCtx } from '../block-ui/block-renderers.ts'
import { cardList, cardNote } from '../chrome/card-parts.ts'
import type { DockCard } from '../dock/dock.ts'
import { QueryGate } from '../overlay/query-gate.ts'
import { bindDropTarget, setDragBlock } from '../../view/dnd.ts'

/** 面顺序只在这里；新增身份要显式进来，不会从 `IDENTITY_KINDS` 自动漏入。 */
export type DirectoryFace = Extract<IdentityKind, 'page' | 'tag' | 'schema' | 'automation'>
export const DIRECTORY_FACES: readonly DirectoryFace[] = ['page', 'tag', 'schema', 'automation']



export interface BelongsTreeDeps {
  /**
   * 当前面的行（装配层现算）。页/标签走 `belongsToTree`，属性/自动化读索引列表平铺。
   * ⚠️ 每次重画都现算，不缓存：根集合随露面变，缓存会出现「补了露面位置还是旧的」。
   */
  rows: (face: DirectoryFace) => readonly BelongsRow[]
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
  /** 当前面按名字建身份块；ui 只报意图，命令与事务都在装配层 */
  create: (face: DirectoryFace, name: string) => void
  /** 引用解析用（行名现算引用目标的名字）；不给 ⇒ 引用退回快照名 */
  find?: FindBlock
}

export class BelongsTree {
  /** 当前看哪一面（**视图状态**：只在这一屏里，不落库、不落设备偏好） */
  private face: DirectoryFace = 'page'
  /** 面内过滤词（视图状态，切面清空） */
  private query = ''

  /** 输入法组合闸：组合期不过滤，组合结束只发一次 */
  private readonly gate = new QueryGate()
  private readonly deps: BelongsTreeDeps

  constructor(deps: BelongsTreeDeps) {
    this.deps = deps
  }

  /** 每次整槽重画都从这里取一张卡：面与过滤词在实例里；排序键从 prefs 读（偏好，跟库走） */
  card(): DockCard {
    const body = document.createElement('div')
    body.className = 'belongs-tree'

    const labels: Record<DirectoryFace, string> = {
      page: t('ui.belongs.pages'),
      tag: t('ui.belongs.tags'),
      schema: t('ui.belongs.defs'),
      automation: t('ui.belongs.automations'),
    }
    const empties: Record<DirectoryFace, string> = {
      page: t('ui.belongs.emptyPages'),
      tag: t('ui.belongs.emptyTags'),
      schema: t('ui.belongs.emptyDefs'),
      automation: t('ui.belongs.emptyAutomations'),
    }
    const placeholders: Record<DirectoryFace, string> = {
      page: t('ui.page.pickerPlaceholder'),
      tag: t('ui.belongs.tagFilter'),
      schema: t('ui.belongs.schemaFilter'),
      automation: t('ui.belongs.automationFilter'),
    }

    // 面 tab：换面即清过滤与排序（视图状态随面重置），重画交给装配层
    const tabs = document.createElement('div')
    tabs.className = 'belongs-tabs'
    for (const face of DIRECTORY_FACES) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'belongs-tab'
      btn.dataset.face = face
      btn.textContent = labels[face]
      if (face === this.face) btn.dataset.active = '1'
      btn.setAttribute('aria-pressed', face === this.face ? 'true' : 'false')
      btn.addEventListener('click', () => {
        if (this.face === face) return
        this.face = face
        this.query = ''

        this.gate.reset()
        this.deps.refresh()
      })
      tabs.appendChild(btn)
    }
    body.appendChild(tabs)

    // 面内过滤：一个输入框，只按块名筛当前面。输入走 IME 闸、局部重画列表
    // （不调 refresh——整槽重画会换掉这个输入框、丢焦点与光标）。
    const filter = document.createElement('input')
    filter.type = 'search'
    filter.className = 'belongs-filter'
    filter.placeholder = placeholders[this.face]
    filter.value = this.query
    body.appendChild(filter)

    // 排序切换：四面都有。排的是一级——根之间按名/时间，子树整段跟随；局部重画保住过滤框焦点。
    const sortBar = document.createElement('div')
    sortBar.className = 'belongs-sort'
    sortBar.title = t('ui.belongs.sortTitle')
    const sortDefs: readonly { key: DirectorySort; label: string }[] = [
      { key: 'default', label: t('ui.belongs.sortDefault') },
      { key: 'name', label: t('ui.belongs.sortName') },
      { key: 'time', label: t('ui.belongs.sortTime') },
    ]
    for (const def of sortDefs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'belongs-sort-btn'
      btn.dataset.sort = def.key
      btn.textContent = def.label
      const active = this.deps.sortOf(this.face)
      if (def.key === active) btn.dataset.active = '1'
      btn.setAttribute('aria-pressed', def.key === active ? 'true' : 'false')
      btn.addEventListener('click', () => {
        if (this.deps.sortOf(this.face) === def.key) return
        this.deps.setSort(this.face, def.key)
        for (const other of sortBar.querySelectorAll('button')) {
          const on = other === btn
          if (on) other.dataset.active = '1'
          else delete other.dataset.active
          other.setAttribute('aria-pressed', on ? 'true' : 'false')
        }
        paint()
      })
      sortBar.appendChild(btn)
    }
    body.appendChild(sortBar)

    const list = cardList('belongs-list')
    body.appendChild(list)

    const ctx: BlockRenderCtx = {
      isActive: (id) => id === this.deps.activeId(),
      onOpen: (b, place) => this.deps.open(b.id, place),
      find: this.deps.find,
    }

    // 本面的有效行：先按名字过滤，再按一级段排序——根之间换序、子树整段跟随；
    // 平铺面每行 depth=0，各自成段，自然就是全排。一个算法覆盖两种面。
    const visibleRows = (): readonly BelongsRow[] => {
      const all = this.deps.rows(this.face)
      const matched = filterDirectoryRows(all, this.query, this.deps.find)
      return sortDirectoryRows(matched, this.deps.sortOf(this.face), this.deps.find)
    }

    // 没命中且名字没被占用时的那一行：它是列表的最后一行，不是第二个表单
    const createRow = (name: string): HTMLElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'belongs-create'
      btn.dataset.createName = name
      btn.textContent = t('ui.belongs.create', { name })
      btn.addEventListener('click', () => submitCreate(filter, name))
      return btn
    }
    const submitCreate = (input: HTMLInputElement, name: string): void => {
      if (name === '' || this.deps.hasName(name)) return
      this.query = ''
      input.value = ''
      this.deps.create(this.face, name)
    }

    // 局部重画列表：过滤/排序都不动输入框与卡壳，焦点留在原处
    const paint = (): void => {
      list.replaceChildren()
      const rows = visibleRows()
      const name = this.query.trim()
      const creatable = name !== '' && !this.deps.hasName(name)
      if (rows.length === 0) {
        if (creatable) list.appendChild(createRow(name))
        else list.appendChild(cardNote(empties[this.face]))
        return
      }
      // 身份块不参与归属组织：给它亮一个「归到它下面」的落点，写了也不改变任何读路径
      const linkable = this.face === 'page' || this.face === 'tag'
      for (const row of rows) {
        const wrap = document.createElement('div')
        wrap.className = 'belongs-row'
        wrap.dataset.depth = String(row.depth)
        wrap.dataset.belongsId = row.block.id
        wrap.style.setProperty('--depth', String(row.depth))
        const rowEl = renderRow(row.block, ctx)
        // 命中自证：按副别名筛进来、行上却只画主名 ⇒ 用户看不出为什么留下。
        // 命中名挂在行尾（与 name-choice 的「别名 → 主名」同一句话，只是这里主名已在行上）。
        const hit = this.query.trim() === '' ? null : matchedNameOf(row.block, this.query)
        if (hit !== null && !hit.isPrimary) {
          const alias = document.createElement('span')
          alias.className = 'belongs-row-alias ui-ellipsis'
          alias.textContent = hit.text
          alias.title = t('ui.nameChoice.aliasOf', { alias: hit.text, name: blockLabel(row.block, this.deps.find) })
          rowEl.appendChild(alias)
        }
        wrap.appendChild(rowEl)
        // 右键：块操作 + 这一行的归属边（parentId 只有页/标签树里的非根行有）
        wrap.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          e.stopPropagation()
          this.deps.showMenu(row.block.id, row.parentId, wrap.getBoundingClientRect(), wrap, this.face)
        })
        if (linkable) {
          wrap.draggable = true
          wrap.addEventListener('dragstart', (e) => setDragBlock(e.dataTransfer, row.block.id))
          const name = blockLabel(row.block, this.deps.find)
          bindDropTarget(wrap, {
            effect: 'link',
            targetId: () => row.block.id,
            // 自己落自己没意思（命令层也会拒，但悬停就不该亮）
            accept: (id) => id !== row.block.id,
            hint: () => t('ui.dnd.linkTo', { name }),
            onDrop: (childId, parentId) => {
              if (parentId) this.deps.link(childId, parentId)
            },
          })
        }
        list.appendChild(wrap)
      }
      if (creatable) list.appendChild(createRow(name))
    }

    filter.addEventListener('compositionstart', () => this.gate.compositionStart())
    filter.addEventListener('compositionend', () => {
      if (this.gate.compositionEnd(filter.value)) {
        this.query = filter.value
        paint()
      }
    })
    filter.addEventListener('input', () => {
      if (this.gate.input(filter.value)) {
        this.query = filter.value
        paint()
      }
    })
    filter.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing) return
      const name = this.query.trim()
      if (name === '' || this.deps.hasName(name)) return
      e.preventDefault()
      submitCreate(filter, name)
    })

    paint()
    return { id: 'belongs', title: t('ui.belongs.treeTitle'), body }
  }
}

/** 一行导航（与槽里其它块走同一个渲染器；这里只包一个缩进壳） */
function renderRow(b: Block, ctx: BlockRenderCtx): HTMLElement {
  return renderBlock(b, ctx)
}
