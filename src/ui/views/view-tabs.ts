/**
 * **页签**：一次只看一个子块；页签＝直接子块，身体渲染那一块的整棵子树。
 *
 * 三条判据：
 *   · 页签是**独立的视图种类**，不是卡片的一种摆法——身体是普通块的行
 *     （可编辑大纲），不是卡片（标题＋字段＋封面）；页签还有自己的状态
 *     （激活项），而卡片的两副面孔（网格／看板）身体是同一份。
 *   · **激活项是视图实例状态**：不进 KB、不跨表面同步。切走再回来回落第一页；
 *     那一页被删后解析不到也回落第一页——不留一个点不亮的状态。
 *   · 身体是**一台 `EditableBlock`**（与侧槽窗口同一装配）：在页签里打的字
 *     就落在那一块上；换页签＝换 roots，不重建编辑器（选区不丢）。
 */
import {
  blockLabel,
  openActionOf,
  ownerDataOfBlock,
  type Block,
  type FindBlock,
  type BlockStore,
  type OpenAction,
  type StructureGroup,
  type ViewConfig,
} from '../../core/index.ts'
import { type BlockEditor, type Run } from '../../view/editor/editor.ts'
import { EditableBlock } from '../block-ui/editable-block.ts'
import { t } from '../../core/infra/msg.ts'
import { viewNote } from './view-note.ts'

export interface ViewTabsDeps {
  store: BlockStore
  /** 写入事务入口（页签里的编辑与别处的编辑同一条写路径） */
  write: Run
  /** 页签＝这一块的直接子块（只有 children 源会有；查询源命中是平的，没有「页」） */
  tabs: () => readonly StructureGroup[]
  view: () => ViewConfig | null
  /** 与正文同一份事件表（右键块菜单、`#`·`@` 补全、划选气泡） */
  wire: (ed: BlockEditor, change: (kind: string) => void) => void
  onChange: () => void
  onFocus: (ed: BlockEditor) => void
  /** 页签有身份（那一块）：双击打开它（单击是切换，不抢走） */
  openBlock: (blockId: string, place?: OpenAction) => void
}

let nextPanel = 0

export class ViewTabs {
  private readonly kbFind: FindBlock
  readonly root = document.createElement('section')
  private readonly deps: ViewTabsDeps
  private memberIds = ''
  /** 激活页是视图实例状态，不进 KB、不跨表面同步。 */
  private active = ''
  private component: EditableBlock | null = null
  private readonly strip = document.createElement('div')
  private readonly body = document.createElement('div')

  constructor(deps: ViewTabsDeps) {
    this.deps = deps
    this.kbFind = (id) => deps.store.find(id)
    this.root.className = 'vtabs-view'
    this.strip.className = 'vtabs'
    this.strip.setAttribute('role', 'tablist')
    this.strip.addEventListener('keydown', (e) => this.onTabKey(e))
    this.strip.addEventListener('wheel', (e) => {
      if (this.root.dataset.direction !== 'horizontal' || e.deltaX || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      const before = this.strip.scrollLeft
      this.strip.scrollLeft += e.deltaY
      if (this.strip.scrollLeft !== before) e.preventDefault()
    })
    this.body.className = 'vtabs-body'
    this.body.id = `vtabs-panel-${++nextPanel}`
    this.body.setAttribute('role', 'tabpanel')
    this.root.append(this.strip, this.body)
  }

  dispose(): void {
    const component = this.component
    this.component = null
    if (!component) return
    component.flush()
    component.dispose()
    component.root.remove()
  }

  render(): void {
    const groups = this.deps.tabs()
    const direction = this.deps.view()?.tabs?.direction === 'vertical' ? 'vertical' : 'horizontal'
    this.root.dataset.direction = direction
    this.strip.setAttribute('aria-orientation', direction)
    const ids = groups.map((g) => g.block.id).join('|')
    if (ids !== this.memberIds) {
      this.memberIds = ids
      this.strip.replaceChildren(...groups.map((g) => this.tab(g)))
    } else {
      groups.forEach((g, i) => this.label(this.strip.children[i] as HTMLElement, g))
    }
    this.paint(groups)
  }

  /** 改正文也会改页签名，就地更新，避免在输入中搬动编辑器。 */
  sync(ids?: readonly string[]): void {
    const groups = this.deps.tabs()
    if (groups.map((g) => g.block.id).join('|') !== this.memberIds) {
      this.render()
      return
    }
    if (!ids?.length) return
    const changed = new Set(ids)
    groups.forEach((g, i) => {
      if (changed.has(g.block.id)) this.label(this.strip.children[i] as HTMLElement, g)
    })
  }

  private label(tab: HTMLElement, group: StructureGroup): void {
    const name = blockLabel(group.block, this.kbFind)
    tab.querySelector('.vtab-name')!.textContent = name
    tab.querySelector('.vtab-count')!.textContent = String(group.records.length)
    tab.dataset.tip = `${name}\n${t('ui.cards.openGroupHint')}`
  }

  private onTabKey(e: KeyboardEvent): void {
    const tab = e.target
    if (!(tab instanceof HTMLButtonElement) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
    const vertical = this.root.dataset.direction === 'vertical'
    let next: Element | null
    if (e.key === 'Home') next = this.strip.firstElementChild
    else if (e.key === 'End') next = this.strip.lastElementChild
    else if (e.key === (vertical ? 'ArrowDown' : 'ArrowRight')) next = tab.nextElementSibling ?? this.strip.firstElementChild
    else if (e.key === (vertical ? 'ArrowUp' : 'ArrowLeft')) next = tab.previousElementSibling ?? this.strip.lastElementChild
    else return
    e.preventDefault()
    e.stopPropagation()
    if (next instanceof HTMLButtonElement) {
      next.focus()
      next.click()
    }
  }

  private tab(g: StructureGroup): HTMLElement {
    const tab = document.createElement('button')
    tab.type = 'button'
    tab.className = 'vtab'
    tab.dataset.groupKey = g.block.id
    tab.id = `${this.body.id}-${g.block.id}`
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', this.body.id)
    const name = document.createElement('span')
    name.className = 'vtab-name ui-ellipsis'
    const count = document.createElement('span')
    count.className = 'vtab-count'
    tab.append(name, count)
    this.label(tab, g)
    tab.addEventListener('click', () => {
      const rail = this.strip.getBoundingClientRect()
      const item = tab.getBoundingClientRect()
      if (item.left < rail.left) this.strip.scrollLeft -= rail.left - item.left
      else if (item.right > rail.right) this.strip.scrollLeft += item.right - rail.right
      if (this.active === g.block.id) return
      this.active = g.block.id
      this.paint(this.deps.tabs())
    })
    tab.addEventListener('dblclick', (e) => {
      e.preventDefault()
      this.deps.openBlock(g.block.id, openActionOf(e))
    })
    return tab
  }

  private paint(groups: readonly StructureGroup[]): void {
    const active = groups.find((g) => g.block.id === this.active) ?? groups[0]
    this.active = active?.block.id ?? ''
    for (const el of this.strip.children) {
      const on = el.getAttribute('data-group-key') === this.active
      if (on) el.setAttribute('data-active', '1')
      else el.removeAttribute('data-active')
      el.setAttribute('aria-selected', on ? 'true' : 'false')
      el.setAttribute('tabindex', on ? '0' : '-1')
    }
    if (!active) {
      this.body.removeAttribute('aria-labelledby')
      if (!this.body.querySelector('.view-note')) this.body.replaceChildren(viewNote(t('ui.tabs.empty'), t('ui.tabs.emptyHint')))
      return
    }
    this.body.setAttribute('aria-labelledby', `${this.body.id}-${this.active}`)
    const block = this.deps.store.find(this.active)
    if (block) this.paintEditor(block)
  }

  private paintEditor(block: Block): void {
    if (!this.component) {
      const host = document.createElement('div')
      host.className = 'vtabs-editor'
      host.spellcheck = false
      this.component = new EditableBlock({
        host,
        store: this.deps.store,
        write: this.deps.write,
        // 页的根是派生的行：不能并进上一行／搬出这一页；根内部照常编辑。
        // 首行就是页签本身（容器的真实子块）：右键「删除块」＝删这一页（软删可回，
        // 默认放行）。fill 关：一段恒一页，补空块会把「删这一页」变成「原地换空块」；
        // 落点由视图回落激活页给
        structuralScope: 'roots',
        rootRemoveFill: false,
        load: (ed, ids) => {
          if (!ed) return
          // 与己无关的变化不重装：这一格只装激活页那一块，别处敲字不该换掉身体
          // 的 DOM（title-editor/note-popover 同一条判据）。拿不到 ids（结构欠账）照旧装。
          const active = this.active
          if (active !== '' && ids && ids.length > 0 && !ids.includes(active)) return
          ed.reloadFromStore()
        },
        wire: (editor, change) => this.deps.wire(editor, change),
        onChange: () => this.deps.onChange(),
        onFocus: (editor) => this.deps.onFocus(editor),
      })
      this.component.ensureEditor()
    }
    if (this.component.root.parentNode !== this.body) this.body.replaceChildren(this.component.root)
    const ed = this.component.ed
    if (ed) {
      const displayProps = ownerDataOfBlock(block).defaultDisplayProps
      ed.loadPage({ roots: [block], folded: ed.doc.folded, ...(displayProps !== undefined ? { displayProps } : {}) })
    }
  }
}
