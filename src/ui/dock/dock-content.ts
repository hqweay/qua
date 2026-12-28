/**
 * 两个侧槽的**派生卡**：回收站。
 *
 * 这里只产「一张卡的内容」，不负责排槽、不负责卡片的头/折叠/单卡——
 * 那些是 `ui/dock.ts` 的事。原先这些函数各自排一整槽，导致槽的顺序只能写死在
 * 两个函数里；拆成「产卡」之后，装配层才能按 `cards` 列表把窗口与派生卡混排。
 *
 * ⚠️ 挂载区卡不在这里：它要**直接渲染并编辑源块**，卡身就是块底那台挂载区组件
 *    （`ui/chrome/mount-area.ts`），住在 `ui/cards/mount-card.ts`。这里只放「一行只读」的卡。
 * ⚠️ 这里**不认 `ws`／`ed`／`registry`**，只认下面这个 `DockContentDeps`。
 *
 * 没有「我选的一组块」这种卡：那个概念（用户自己命名的分组）还没有载体。曾用「普通块 ＋
 * 一个专用角色 ＋ 内部一列块 id」冒充它 —— 而冒充出来的东西会被读成产品概念，还白占一个
 * 角色值；等真概念从模型里长出来时再进槽。
 */
import { blockSummary, isBlankTrashEntry, isDeleted, type Block } from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t } from '../../core/infra/msg.ts'
import { entriesOf } from '../../core/sync/conflicts.ts'
import { createIcon } from '../../view/icons.ts'
import { setDragTrashBlock } from '../../view/dnd.ts'
import type { DockCard } from './dock.ts'
import { cardList, cardNote } from '../chrome/card-parts.ts'
import { emptyState } from '../chrome/empty-state.ts'
import { KeyedNodes, syncChildren } from '../../view/reconcile.ts'

/** 清空的口径：全部条目，或只有「空块」（判据在 core，`isBlankTrashEntry`） */
export type TrashScope = 'all' | 'blank'

/** 一层最多列几项；超出收成「还有 N 项」（展开是看成员，不是把整棵树倒出来） */
const TRASH_CHILD_CAP = 50

/** 确认框的形状（`Layers.confirm` 的参数子集——卡不关心焦点归还这些实现细节） */
export interface TrashConfirm {
  title: string
  body: string
  confirmLabel: string
  danger: boolean
  onConfirm: () => void
}

export interface DockContentDeps {
  /** 读门面：回收站项按 id 取数 */
  kb: KbClient
  /**
   * 从回收站恢复一块（走命令面，不在这里直接改模型）。
   *
   * 为什么收成依赖而不是让卡自己改：恢复要进撤销栈、要排落盘、要让索引失效——
   * 三条路径只有一处入口（命令 → 编辑器写入口）。卡里直接改会漏掉撤销与落盘。
   */
  restoreBlock: (id: string) => void
  /**
   * **回收站行的冲突入口**：这块有未决的 `_conflicts` 时，行尾给一枚可点的记号。
   *
   * 为什么回收站也要有：一边删、一边改时块是软删的，正文行不画（`visibleRows` 跳过
   * 软删块）⇒ 徽章没有宿主，那条冲突就永远够不着。而「恢复这块」这个决定恰恰
   * 应该在用户看得见它的地方做——回收站就是那个地方。省略 ⇒ 不画（不是所有宿主都接）。
   */
  openConflicts?: (blockId: string, trigger: HTMLElement) => void
  /**
   * 永久清除一批操作根（含子树，不可恢复）。同样走命令面：op 要落盘、索引要修补。
   */
  purgeTrash: (ids: readonly string[]) => void
  /** 切口径（口径是卡内视图状态）：宿主把重画传出去 */
  onTrashScope: (s: TrashScope) => void
  /**
   * 预览展开前补齐子树（工作集下的裸根只有自己一行）；装配层保证「读全才回调」
   * （与打开入口同一条收尾判据），读不到就不展开，不把「没读到」当「没有子块」。
   */
  loadDoc: (id: string, then: () => void) => void
  /** 展开/收起变了：宿主重画（切口径同一条路） */
  onTrashToggled: () => void
  /** 空态出口：去日记流 / 打开资料库（由装配层注入；未注入时只显示空态说明） */
  goJournal?: () => void
  goLibrary?: () => void
  /** 后果性操作的确认框（`Layers.confirm`）：清空前的最后一道闸 */
  confirm: (o: TrashConfirm) => void
}


/** 还有后代可看、或子树还没读全（裸根）：两种都给展开钮，后者点了先补读 */
function trashExpandable(deps: DockContentDeps, b: Block): boolean {
  return b.children.length > 0 || !deps.kb.childrenKnown(b.id)
}

/** 一行的零件各一份（按块 id 从池里复用；kind 根/子每次 sync 现写） */
interface TrashRowParts {
  id: string
  row: HTMLElement
  toggle: HTMLButtonElement
  text: HTMLElement
  conflict: HTMLButtonElement
  conflictCount: Text
  restore: HTMLButtonElement
  expandable: boolean
}

/**
 * **回收站卡**（派生，持久实例）：身体建一次，宿主每次重画只调 `sync()` 对账。
 *
 * 口径与展开集也住实例：每个回收站视图（多个侧槽实例＋中心面）互不影响。
 *
 * 为什么不每次现造一棵 DOM：展开钮正被点着的时候整片重建，会让那颗钮的悬停
 * 底色与说明层各闪一次（节点被摘 → 底色掉回透明重淡、tip 淡出后按新节点身份
 * 重新排程浮回来）——这正是「折叠按钮上面的阴影闪烁」。行按块 id 复用
 * （根行／子行同一池，kind 每次现写），展开/收起只在行后插/摘一盒子行，
 * 钮与正文一个节点不动；数据真变了（恢复/清空/别处写库）也只退场消失的行、
 * 就地改还在场的行的字。
 *
 * 五条判据（与旧builder 同；预览是列成员、逐层展开，不是画子树）：
 *   ① 只列**操作根**（`kb.trash()` 已经是这个口径）：删一棵子树只出现一条，
 *      后代的不可见是继承来的；
 *   ② 每一行带它自己的正文（不是空白行）：用户靠正文认出「这是我删的那个」；
 *   ③ 恢复与清空都走命令面，不在这里直接改模型——
 *      撤销（恢复）、落盘、索引三条路径只有一处入口；
 *   ④ **清空作用于当前口径下的可见集合**（全部／空块）：删什么在按之前就看得见，
 *      确认框只负责告知后果（数量、含子树、不可恢复），不承担选范围——
 *      不可逆动作的透明性优先于 chrome 最小化；
 *   ⑤ **预览是「列成员」不是「画子树」**：展开只列直接子块的摘要行（与外层行
 *      同一渲染法），深层靠逐层展开——把整棵树渲染成编辑器行要另开含删口径
 *      与身体接线，而决定去留只需要看清成员。
 *
 * ⚠️ 这一行**不是**库里的块，是回收站里那一块的一次露面：所以不 `renderBlock`
 *    （那会把它画成可编辑的行、带上块标与菜单），而是画一行只读的「正文 ＋ 恢复」。
 *    渲染成可编辑行会诱使人就地改它——而它此刻是「被删的」，改它没有语义。
 */
export class TrashCard {
  private readonly deps: DockContentDeps
  private readonly bodyEl: HTMLElement
  private readonly toolsEl: HTMLElement
  private readonly scopeBtns = new Map<TrashScope, HTMLButtonElement>()
  private readonly clearBtn: HTMLButtonElement
  private readonly listEl: HTMLElement
  private readonly emptyEl: HTMLElement
  private readonly scopeEmptyEl: HTMLElement
  private readonly rows = new KeyedNodes<string, TrashRowParts>()
  private readonly boxes = new KeyedNodes<string, HTMLElement>()
  private readonly boxNotes = new Map<string, HTMLElement>()
  /** 视图状态：清空口径（会话内记忆，不落库） */
  private scope: TrashScope = 'all'
  /** 视图状态：展开预览的集合（按块 id）；每个实例独立 */
  private readonly expandedIds = new Set<string>()
  /** 正在补子树的 id（防连点：连点两次会翻两遍、净效果变回没展开） */
  private readonly loadingIds = new Set<string>()

  constructor(deps: DockContentDeps) {
    this.deps = deps
    this.bodyEl = document.createElement('div')
    this.bodyEl.className = 'trash-content'

    // 工具行长在 body 里（卡头没有本卡专属动作的通道）：左边口径切换（两颗常驻），
    // 右边「清空 N」——N 是当前口径下的条数，sync 时现写。
    this.toolsEl = document.createElement('div')
    this.toolsEl.className = 'trash-tools'
    for (const s of ['all', 'blank'] as const) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'trash-scope'
      btn.textContent = t(s === 'all' ? 'ui.dock.trashScopeAll' : 'ui.dock.trashScopeBlank')
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (this.scope !== s) {
          this.scope = s
          deps.onTrashScope(s)
        }
      })
      this.scopeBtns.set(s, btn)
      this.toolsEl.appendChild(btn)
    }
    this.clearBtn = document.createElement('button')
    this.clearBtn.type = 'button'
    this.clearBtn.className = 'trash-clear'
    this.clearBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      const ids = this.currentEntries().map((b) => b.id)
      if (ids.length === 0) return
      deps.confirm({
        title: t('ui.dock.trashClearTitle'),
        body: t('ui.dock.trashClearBody', { count: String(ids.length) }),
        confirmLabel: t('ui.dock.trashClearConfirm'),
        danger: true,
        onConfirm: () => deps.purgeTrash(ids),
      })
    })
    this.toolsEl.appendChild(this.clearBtn)

    this.listEl = cardList()
    // 空态（设计稿 05）：标题＋一句解释＋紫色主按钮（去写日记）＋次入口（去资料库）
    this.emptyEl = emptyState({
      title: t('ui.dock.trashEmpty'),
      hint: t('ui.dock.trashHint'),
      icon: 'lucide:trash-2',
      ...(this.deps.goJournal
        ? { primary: { label: t('ui.dock.trashGoJournal'), onClick: () => this.deps.goJournal?.() } }
        : {}),
      ...(this.deps.goLibrary
        ? { secondary: { label: t('ui.dock.trashGoLibrary'), onClick: () => this.deps.goLibrary?.() } }
        : {}),
    })
    this.scopeEmptyEl = cardNote(t('ui.dock.trashScopeBlankEmpty'))
  }

  /** 当前口径下的条目（`kb.trash()` 现算；口径只是清空与列表前的一次筛选） */
  private currentEntries(): readonly Block[] {
    const items = this.deps.kb.trash()
    if (this.scope !== 'blank') return items
    const kbGet = (id: string) => this.deps.kb.get(id)
    return items.filter((b) => isBlankTrashEntry(b, kbGet))
  }

  private rowFor(block: Block): TrashRowParts {
    const id = block.id
    return this.rows.take(id, () => {
      const row = document.createElement('div')
      const parts: TrashRowParts = {
        id,
        row,
        toggle: document.createElement('button'),
        text: document.createElement('span'),
        conflict: document.createElement('button'),
        conflictCount: document.createTextNode(''),
        restore: document.createElement('button'),
        expandable: false,
      }
      const btn = parts.toggle
      btn.type = 'button'
      btn.className = 'trash-toggle'
      btn.dataset.trashExpand = id
      btn.appendChild(createIcon('chevron-right', 'sm'))
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.toggleExpanded(id)
      })
      const text = parts.text
      text.className = 'trash-text ui-ellipsis ui-ellipsis-grow'
      text.addEventListener('click', () => {
        if (parts.expandable) this.toggleExpanded(id)
      })
      /**
       * 行本身是拖源（只有根行在 `syncRow` 里设 `draggable`）；行内按钮各管各的
       * 展开/冲突/恢复，从按钮起拖先取消，避免把一次点按误当成拖出。
       */
      row.addEventListener('dragstart', (e) => {
        if (!row.draggable) return
        const target = e.target instanceof Element ? e.target : null
        if (target?.closest('button')) {
          e.preventDefault()
          return
        }
        setDragTrashBlock(e.dataTransfer, id)
      })
      const mark = parts.conflict
      mark.type = 'button'
      mark.className = 'trash-conflict'
      mark.dataset.trashConflict = id
      mark.appendChild(createIcon('git-compare', 'sm'))
      mark.appendChild(parts.conflictCount)
      mark.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.deps.openConflicts?.(id, mark)
      })
      const restore = parts.restore
      restore.type = 'button'
      restore.className = 'trash-restore'
      restore.textContent = t('ui.dock.trashRestore')
      restore.dataset.tip = t('cmd.block.restore')
      restore.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.deps.restoreBlock(id)
      })
      return parts
    })
  }

  /** 把一行的零件写成当前这一份（kind 现写；变化的只有字/按压态/在场零件） */
  private syncRow(parts: TrashRowParts, block: Block, kind: 'root' | 'child', liveRows: Set<string>): HTMLElement {
    liveRows.add(block.id)
    const { row, toggle, text, conflict } = parts
    const isRoot = kind === 'root'
    row.className = isRoot ? 'trash-row' : isDeleted(block) ? 'trash-child trash-child-deleted' : 'trash-child'
    // 只有回收站根条目可拖出恢复；预览子行仍只读，不把「继承删除」的后代当独立可恢复块
    row.draggable = isRoot
    if (isRoot) row.dataset.tip = t('ui.dock.trashDrag')
    else delete row.dataset.tip
    // 读数契约：冒烟与探针按这两个属性取「回收站里有哪些块」/「子块有哪些」
    if (isRoot) {
      row.dataset.trashRow = block.id
      delete row.dataset.trashChild
    } else {
      row.dataset.trashChild = block.id
      delete row.dataset.trashRow
    }

    const expandable = trashExpandable(this.deps, block)
    parts.expandable = expandable
    const expanded = this.expandedIds.has(block.id)
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false')
    const label = t(expanded ? 'ui.dock.trashCollapse' : 'ui.dock.trashExpand')
    toggle.setAttribute('aria-label', label)
    toggle.dataset.tip = label
    toggle.disabled = this.loadingIds.has(block.id)

    const kbGet = (bid: string) => this.deps.kb.get(bid)
    const plain = blockSummary(block, kbGet)
    const shown = plain === '' ? t('ui.dock.trashBlank') : plain
    if (text.textContent !== shown) text.textContent = shown
    if (expandable) text.dataset.trashExpandable = ''
    else delete text.dataset.trashExpandable

    /**
     * **冲突记号**：这块身上还有未决的两版时，行尾先给一枚可点的记号。
     *
     * 位置在「恢复」之前：冲突是「要不要它回来、回来哪一版」的问题，恢复只是
     * 「先让它回来」——顺序反了会让用户先恢复、再发现还有一版要选。
     */
    const conflictCount = isRoot && this.deps.openConflicts ? entriesOf(block).length : 0
    const showConflict = conflictCount > 0
    if (showConflict) {
      parts.conflictCount.textContent = String(conflictCount)
      const tip = t('ui.conflict.badgeTip', { count: String(conflictCount) })
      conflict.dataset.tip = tip
      conflict.setAttribute('aria-label', tip)
    }

    const desired: Node[] = []
    if (expandable) desired.push(toggle)
    desired.push(text)
    if (showConflict) desired.push(conflict)
    if (isRoot) desired.push(parts.restore)
    syncChildren(row, desired)
    return row
  }

  /** 一个父块的预览盒（子行＋可选的「还有 N 项」注记）；盒与注记都按父 id 复用 */
  private syncBox(parent: Block, liveBoxes: Set<string>, liveRows: Set<string>): HTMLElement {
    liveBoxes.add(parent.id)
    const box = this.boxes.take(parent.id, () => {
      const el = document.createElement('div')
      el.className = 'trash-children'
      return el
    })
    const desired: Node[] = []
    const shown = parent.children.slice(0, TRASH_CHILD_CAP)
    for (const child of shown) {
      desired.push(this.syncRow(this.rowFor(child), child, 'child', liveRows))
      if (this.expandedIds.has(child.id)) desired.push(this.syncBox(child, liveBoxes, liveRows))
    }
    if (parent.children.length > shown.length) {
      let note = this.boxNotes.get(parent.id)
      if (!note) {
        note = cardNote(t('ui.dock.trashMore', { count: String(parent.children.length - shown.length) }))
        this.boxNotes.set(parent.id, note)
      } else {
        const text = t('ui.dock.trashMore', { count: String(parent.children.length - shown.length) })
        if (note.textContent !== text) note.textContent = text
      }
      desired.push(note)
    }
    syncChildren(box, desired)
    return box
  }

  /**
   * 展开/收起一项预览：已装载的直接翻集合并就地 sync（只插/摘行后的一盒）；
   * 裸根先补子树，就地把钮置灰，读全后在回调里展开。翻完通知宿主——另一台
   * （侧槽↔中心面）经它自己的 `sync()` 跟上，本机这台的节点一个不动。
   */
  private toggleExpanded(id: string): void {
    if (this.expandedIds.has(id)) {
      this.expandedIds.delete(id)
      this.sync()
      this.deps.onTrashToggled()
      return
    }
    if (this.loadingIds.has(id)) return
    if (this.deps.kb.needsDoc(id)) {
      this.loadingIds.add(id)
      this.sync()
      this.deps.loadDoc(id, () => {
        this.loadingIds.delete(id)
        this.expandedIds.add(id)
        this.sync()
        this.deps.onTrashToggled()
      })
      return
    }
    this.expandedIds.add(id)
    this.sync()
    this.deps.onTrashToggled()
  }

  /** 就地同步到当前数据并交出卡规格：身体恒为同一棵（`syncChildren` 同序时零触碰） */
  sync(): DockCard {
    const deps = this.deps
    // 展开集合跟着条目走：已被清掉/恢复的 id 留在集合里只会积灰，顺手 prune。
    // 判据必须含软删（`kb.get` 只看可见集，删掉的根永远查不到，会把刚展开的当场摘掉）。
    for (const id of [...this.expandedIds]) if (!deps.kb.getIncludingDeleted(id)) this.expandedIds.delete(id)

    const items = deps.kb.trash()
    const liveRows = new Set<string>()
    const liveBoxes = new Set<string>()
    if (items.length === 0) {
      // 空态要说两句：一句「为什么是空的」，一句「删掉的东西去哪了」；没有东西就没有工具行
      syncChildren(this.bodyEl, [this.emptyEl])
      this.rows.retain(liveRows)
      this.boxes.retain(liveBoxes)
      this.boxNotes.clear()
      return { id: 'trash', title: t('ui.dock.trash'), body: this.bodyEl }
    }

    const entries = this.currentEntries()
    for (const [s, btn] of this.scopeBtns) btn.setAttribute('aria-pressed', this.scope === s ? 'true' : 'false')
    const clearText = `${t('ui.dock.trashClear')} ${entries.length}`
    if (this.clearBtn.textContent !== clearText) this.clearBtn.textContent = clearText
    this.clearBtn.disabled = entries.length === 0

    if (entries.length === 0) {
      syncChildren(this.bodyEl, [this.toolsEl, this.scopeEmptyEl])
    } else {
      const desired: Node[] = []
      for (const b of entries) {
        desired.push(this.syncRow(this.rowFor(b), b, 'root', liveRows))
        if (this.expandedIds.has(b.id)) desired.push(this.syncBox(b, liveBoxes, liveRows))
      }
      syncChildren(this.listEl, desired)
      syncChildren(this.bodyEl, [this.toolsEl, this.listEl])
    }
    this.rows.retain(liveRows)
    this.boxes.retain(liveBoxes)
    for (const id of this.boxNotes.keys()) if (!liveBoxes.has(id)) this.boxNotes.delete(id)
    return { id: 'trash', title: t('ui.dock.trash'), body: this.bodyEl }
  }
}
