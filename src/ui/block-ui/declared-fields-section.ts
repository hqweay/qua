/**
 * **字段声明段**（标签属性）：我的成员会有哪些格子。
 *
 * 判据：声明是「我的成员/子块会有这一格」，不是「给这一块设一个值」——
 * 所以这一段只有清单和解除，没有值控件。值仍旧只在成员块上。
 *
 * ⚠️ 这一段**自带**自己的添加入口：它写 `_fieldDefs`，而「＋ 添加属性」写的是
 *    `_ownProps`。两个槽两个入口，共用一个入口就必须按块类型猜意图，而标签块恰好两个都需要。
 *
 * ⚠️ 这一段**不是一条属性行**（`props-section`，不是 `prop-row`）：视觉上它必须和
 *    「这一块自己的值」分开，否则用户会把声明当成另一条属性——去重也就跟着混了。
 *
 * ⚠️ 解除声明**不动值**：成员块上已有的值落回「本块自有」，重新声明后自动回来。
 *
 * ⚠️ **页不再有这一段**。页声明过 `_fieldDefs`，但**没有任何消费方**——子块不会因此
 *    获得那些字段，于是它只是「一个能写、没人读的值」。一个写进去却永远不会生效的入口
 *    比没有入口更糟：用户会以为「声明了，成员就有这一格了」。继承是另一个设计
 *    （需要先定「页的子块」与「标签的成员」谁说了算），在定下来之前，这一格就不该可写。
 *
 * 段不认识宿主，可被多个壳挂载（抽屉／将来的就地投影）：
 * 写能力由 deps 注入（命令面），「写完谁重画」由 `repaint` 带；草稿行的开合状态
 * 由宿主注入（`PropsDraftState`）——own 表单与声明表单共用一个槽位，
 * 同时开着会让「点了哪个」不可知，这个互斥是宿主的布局决定，不是段的。
 */
import type { Block, ClickMods, PropKind } from '../../core/index.ts'
import {
  cardinalityOf,
  exclusiveTagOf,
  hasList,
  clickModsOf,
  isFieldHidden,
  isPropDef,
  propKindOf,
  representativeOf,
} from '../../core/index.ts'
import type { PropCreateMode } from '../../core/infra/ports.ts'
import { t } from '../../core/infra/msg.ts'
import { plainText } from '../../core/model/runs.ts'
import { sectionInfo } from '../../view/info.ts'
import { renderIcon } from '../../view/icons.ts'
import { PROP_KIND_ICONS, iconAction, sectionHead, wrapSectionBody } from './props-chrome.ts'
import { ChoicesEditor, type ChoiceActions } from './choices-editor.ts'
import { buildAddForm, draftIsOpenFor, toggleDraftForm, type PropsAddFormDeps, type PropsDraftState } from './props-add-form.ts'

export interface DeclaredFieldsSectionDeps {
  /** 主体块活引用（每次现取：撤销/换库后旧引用可能已经不在森林里） */
  owner: () => Block | undefined
  /** 写完谁重画（ctx 带）：宿主接自己的重画（抽屉＝整面板重画） */
  repaint: () => void
  /** 页/标签声明给成员的那些属性定义（`_fieldDefs` 的活块） */
  declaredFields: (b: Block) => Block[]
  /**
   * 声明指向的定义已失效（进回收站／已清除）的悬空 ref：仍留在 `_fieldDefs` 里。
   * 单列一组并给移除入口——否则标签上既看不见它、成员块上又冒出一行摘不掉的
   * 「未知属性」，用户没有地方删。`def` 给了就按定义名＋「已删除」显示。
   */
  danglingDeclaredFields?: (b: Block) => readonly { id: string; def?: Block }[]
  /** 短 id（定义彻底不在时的兜底显示） */
  shortId: (id: string) => string
  /**
   * 移除一条声明。有可清理的成员属性时由装配层弹两档选择（保留值 / 一并移除），
   * 没有时直接走安全档；`trigger` 用来锚定菜单。
   */
  undeclareField: (b: Block, propId: string, trigger?: HTMLElement) => void
  /** 重排一条声明：移到 `beforeId` 之前（空串＝末尾） */
  moveDeclaredProp: (b: Block, propId: string, beforeId: string) => void
  /** 成员块下是否展示这条声明（投影开关；声明与值都不动） */
  setDeclaredPropHidden: (b: Block, propId: string, hidden: boolean) => void
  /**
   * 提名/取消提名代表字段（`null` ＝ 摘键；未接 ⇒ 不画开关）。代表字段只在
   * 单值 `select` 行上出现——提名决定成员被引用时 idle 槽显哪条当前值。
   */
  setRepresentative?: (b: Block, propId: string | null) => void
  /** 专属定义提升为全局（删 `_exclusiveTo`，值／声明零迁移） */
  promoteDef: (defId: string) => void
  /** 复制另一标签的专属定义为 `ownerId` 的专属定义并声明给它 */
  copyExclusiveDef: (ownerId: string, defId: string) => void
  /** chip 名字可点＝打开定义块（与属性行的名字、标签 chip 的名字同一契约） */
  openRef: (to: string, mods: ClickMods) => void
  /* ---- 草稿行（声明槽） ---- */
  /** 开合状态由宿主注入：own 表单与声明表单共用一个槽位（互斥是宿主的布局决定） */
  draft: PropsDraftState
  /** 把已有属性**声明给成员**（写 `_fieldDefs`） */
  declareProp: (b: Block, propId: string) => void
  /** 新建一条定义并**声明给成员**（`format` ＝ text 格式轴；`ownerTagId` ＝ 标签专属） */
  createDeclaredDef: (
    b: Block,
    label: string,
    kind: PropKind,
    mode?: PropCreateMode,
    format?: string,
    ownerTagId?: string,
  ) => void
  /** 草稿行需要的最小能力（复用下拉的候选与本块的现状） */
  form: PropsAddFormDeps
  /* ---- 选项编辑器（标签视角） ---- */
  /** 选项的写入口（命令面；组件不直接改块） */
  choices: ChoiceActions
  /** 标签块的显示名（标签视角的抬头） */
  tagName: (id: string) => string
  /** 给选项选一个图标（装配层开浮层；未接 ⇒ 图标只读） */
  pickIcon?: (
    anchor: DOMRect,
    current: string,
    onPick: (icon: string) => void,
    trigger?: HTMLElement,
    face?: { color: string; onColor: (color: string) => void; recentColors: () => readonly string[] },
  ) => void
  /** 最近自定义色（设备态），与块脸选择器共用 */
  recentColors?: () => readonly string[]
}

export class DeclaredFieldsSection {
  private readonly deps: DeclaredFieldsSectionDeps
  /** 选项编辑器的标签视角实例（只读派生面，就地展开不叠抽屉） */
  private readonly choicesTag: ChoicesEditor
  /** 标签视角打开的是哪条属性的选项（chip 上的「选项」按钮切换它） */
  private tagChoices: { def: Block; owner: Block } | null = null
  /** 键盘重排后要还回的把手：重排会换 DOM，按 owner＋prop 记一次 */
  private pendingFocus: { ownerId: string; propId: string } | null = null

  constructor(deps: DeclaredFieldsSectionDeps) {
    this.deps = deps
    this.choicesTag = new ChoicesEditor({
      def: () => this.tagChoices?.def,
      write: deps.choices,
      tagName: deps.tagName,
      pickIcon: (anchor, current, onPick, trigger, face) =>
        deps.pickIcon?.(anchor, current, onPick, trigger, face),
      recentColors: deps.recentColors,
      // 标签视角是只读派生面；页的声明段没有标签视角可言
      // （`_fieldDefs` 在页上还没有消费方）：走全量视角
      focusTag: () => {
        const open = this.tagChoices
        return open && hasList(open.owner, 'tag') ? open.owner.id : ''
      },
    })
  }

  /** 主体不带 tag 露面 ⇒ 不画（返回 null，宿主不挂） */
  render(labels: ReadonlyMap<string, string>, opts: { scopedOwner?: boolean } = {}): HTMLElement | null {
    const target = this.deps.owner()
    if (!target || !hasList(target, 'tag')) return null

    // 走到这里只可能是标签（页那一段已移除，见文件头判据）
    const section = document.createElement('section')
    // `prop-declared` 是既有断言的选择器锚点（`.prop-declared [data-declared-prop-id]`），
    // `props-declared` 是这一段自己的名字（新的断言与样式用它）
    section.className = 'prop-declared props-declared props-section'
    section.dataset.declaredSection = 'tag'
    section.dataset.declaredOwnerId = target.id

    const defs = this.deps.declaredFields(target)
    const head = sectionHead(
      'lucide:tag',
      opts.scopedOwner ? t('ui.props.tagPropsFor', { tag: this.deps.tagName(target.id) }) : t('ui.props.tagPropsTitle'),
      defs.length,
    )

    /**
     * 添加入口住段头：它是这一列的「新条目」，不是清单尾部的一条数据。
     * 图标＋tooltip，`data-declare-add` 保留给断言认「这是声明那一个」。
     */
    const add = iconAction(
      'lucide:plus',
      t('ui.props.addTagPropTitle'),
      () => {
        toggleDraftForm(this.deps.draft, 'declared', target.id)
        this.deps.repaint()
      },
      'props-section-add',
    )
    add.dataset.declareAdd = '1'
    add.setAttribute('aria-label', t('ui.props.addTagProp'))
    // 说明退成段头上的 ⓘ：解释不占正文宽度，悬停/聚焦可读（文案同 `ui.props.tagPropsHint`）
    head.append(sectionInfo(t('ui.props.tagPropsHint')), add)

    section.appendChild(head)

    const list = document.createElement('div')
    list.className = 'props-declared-list'
    if (defs.length === 0) {
      const empty = document.createElement('span')
      empty.className = 'props-empty'
      empty.textContent = t('ui.props.tagPropsEmpty')
      list.appendChild(empty)
    }
    for (const def of defs) {
      const owner = exclusiveTagOf(def)
      const raw = plainText(def.content).trim() || def.id
      const duplicatePrivate =
        owner === target.id &&
        defs.filter((d) => (plainText(d.content).trim() || d.id) === raw).length > 1
      const shown = owner === target.id ? (duplicatePrivate ? `${raw}（${def.id.slice(-6)}）` : raw) : labels.get(def.id) ?? raw
      list.appendChild(this.buildDefRow(def, target, shown, true))
    }
    section.appendChild(list)
    this.bindDrag(list, target)

    const dangling = this.deps.danglingDeclaredFields?.(target) ?? []
    if (dangling.length > 0) {
      const group = document.createElement('div')
      group.className = 'props-declared-undeclared props-declared-dangling'
      group.dataset.danglingDeclared = '1'
      const title = document.createElement('div')
      title.className = 'props-declared-undeclared-title'
      title.dataset.tip = t('ui.props.declaredDanglingHint')
      const titleIcon = document.createElement('span')
      titleIcon.className = 'props-declared-undeclared-icon'
      renderIcon(titleIcon, 'lucide:trash-2', 'trash', 'sm')
      const titleText = document.createElement('span')
      titleText.textContent = t('ui.props.declaredDanglingTitle', { count: dangling.length })
      title.append(titleIcon, titleText)
      group.appendChild(title)
      for (const item of dangling) group.appendChild(this.buildDanglingRow(item, target))
      section.appendChild(group)
    }

    /**
     * **本标签的专属属性（未声明）**：解除声明之后，专属定义仍归这个标签，
     * 但不能从标签页消失——否则「建了看不见」，只能去定义页找回来。
     * 这里给回声明入口；提升/删定义的入口在定义页与主清单的 chip 上。
     */
    const declaredIds = new Set(defs.map((def) => def.id))
    const undeclaredExclusive = this.deps.form
      .defs()
      .filter((def) => exclusiveTagOf(def) === target.id && !declaredIds.has(def.id))
    if (undeclaredExclusive.length > 0) {
      const group = document.createElement('div')
      group.className = 'props-declared-undeclared'
      group.dataset.exclusiveUndeclared = '1'
      const title = document.createElement('div')
      title.className = 'props-declared-undeclared-title'
      title.dataset.tip = t('ui.props.exclusiveUndeclared')
      const titleIcon = document.createElement('span')
      titleIcon.className = 'props-declared-undeclared-icon'
      renderIcon(titleIcon, 'lucide:lock', 'lock', 'sm')
      const titleText = document.createElement('span')
      titleText.textContent = t('ui.props.groupUndeclared')
      title.append(titleIcon, titleText)
      group.appendChild(title)
      for (const def of undeclaredExclusive) {
        group.appendChild(this.buildDefRow(def, target, plainText(def.content).trim() || def.id, false))
      }
      section.appendChild(group)
    }

    const openChoices = this.tagChoices && this.tagChoices.owner.id === target.id ? this.tagChoices : null
    if (openChoices) {
      this.choicesTag.render()
      section.appendChild(this.choicesTag.root)
    }

    // 草稿行贴着清单（新声明的落点）；添加入口在段头
    if (draftIsOpenFor(this.deps.draft, target.id)) section.appendChild(this.buildDeclareForm(target, labels))
    wrapSectionBody(section)
    return section
  }

  /** 悬空声明的行：定义已删/不在库里，只剩 `_fieldDefs` 里的 id 与「移除声明」入口。 */
  private buildDanglingRow(item: { id: string; def?: Block }, target: Block): HTMLElement {
    const row = document.createElement('div')
    row.className = 'props-def-row props-def-row--dangling'
    row.dataset.danglingPropId = item.id
    const rail = document.createElement('span')
    rail.className = 'props-def-rail'
    const kind = document.createElement('span')
    kind.className = 'props-def-kind'
    const kindId = item.def && isPropDef(item.def) ? propKindOf(item.def) : 'text'
    const kindLabel = t(`ui.props.kind.${kindId}`)
    kind.dataset.tip = kindLabel
    kind.setAttribute('aria-label', kindLabel)
    renderIcon(kind, PROP_KIND_ICONS[kindId], 'circle-help', 'sm')
    const name = document.createElement('span')
    name.className = 'props-tag-name ui-ellipsis'
    const raw = item.def ? plainText(item.def.content).trim() : ''
    name.textContent = raw
      ? t('ui.props.declaredDanglingName', { label: raw })
      : t('ui.props.unknown', { id: this.deps.shortId(item.id) })
    const scope = document.createElement('span')
    scope.className = 'props-def-scope'
    const actions = document.createElement('span')
    actions.className = 'props-def-actions'
    let del: HTMLButtonElement
    del = iconAction(
      'lucide:minus',
      t('ui.props.undeclare'),
      () => this.deps.undeclareField(target, item.id, del),
      'props-def-action props-tag-x',
    )
    del.dataset.undeclare = item.id
    actions.appendChild(del)
    row.append(rail, kind, name, scope, actions)
    return row
  }

  /**
   * **一条属性定义的行**：类型图标／名字／归属图标／动作图标。
   *
   * 类型与归属都由**形状＋颜色**回答，不重复成「Text / Global」两列文字；
   * 动作只留图标，tooltip 补全。扫一列时四列对齐：类型、名字、状态、动作。
   */
  private buildDefRow(def: Block, target: Block, shown: string, declared: boolean): HTMLElement {
    const owner = exclusiveTagOf(def)
    const kind = propKindOf(def)
    const row = document.createElement('div')
    row.className = declared ? 'props-def-row' : 'props-def-row props-def-row--undeclared'
    if (declared) row.dataset.declaredPropId = def.id
    else row.dataset.undeclaredExclusivePropId = def.id

    /**
     * **schema 轨**（只有已声明行有控件）：拖动＝重排、眼睛＝成员块下是否展示。
     * 两者都是**声明级**动作，所以住在名字左侧；值/解除在右侧，不共用一个刻度。
     * 未声明行留同宽的空气轨，两个分组的名列仍对齐。
     */
    const rail = document.createElement('span')
    rail.className = 'props-def-rail'
    if (declared) {
      const hidden = isFieldHidden(target, def.id)
      if (hidden) row.dataset.fieldHidden = '1'
      const drag = document.createElement('button')
      drag.type = 'button'
      drag.className = 'props-def-rail-btn props-def-drag'
      drag.dataset.fieldDrag = def.id
      drag.dataset.tip = t('ui.props.moveField')
      drag.setAttribute('aria-label', t('ui.props.moveField'))
      renderIcon(drag, 'lucide:grip-vertical', 'circle-help', 'sm')
      const eye = iconAction(
        hidden ? 'lucide:eye-off' : 'lucide:eye',
        t(hidden ? 'ui.props.showField' : 'ui.props.hideField'),
        () => this.deps.setDeclaredPropHidden(target, def.id, !hidden),
        'props-def-rail-btn props-def-visible',
      )
      eye.dataset.fieldVisible = hidden ? '0' : '1'
      eye.setAttribute('aria-pressed', hidden ? 'false' : 'true')
      rail.append(drag, eye)
    }

    const kindIcon = document.createElement('span')
    kindIcon.className = 'props-def-kind'
    const kindLabel = t(`ui.props.kind.${kind}`)
    kindIcon.dataset.tip = kindLabel
    kindIcon.setAttribute('aria-label', kindLabel)
    renderIcon(kindIcon, PROP_KIND_ICONS[kind], 'circle-help', 'sm')

    /**
     * **名字可点＝打开定义块**：与属性行的名字、标签 chip 的名字同一契约
     * （`data-ref-to`）。动作各有自己的命中区，可点的只有名字。
     */
    const name = document.createElement('span')
    name.className = 'props-tag-name ui-ellipsis'
    name.dataset.refTo = def.id
    name.dataset.tip = t('ui.props.openDef')
    name.textContent = shown
    name.addEventListener('click', (e) => this.deps.openRef(def.id, clickModsOf(e)))

    const scope = document.createElement('span')
    scope.className = 'props-def-scope'
    scope.dataset.propScope = owner === undefined ? 'global' : owner === target.id ? 'private' : 'other'
    const scopeTip =
      owner === undefined
        ? t('ui.props.scope.globalHint')
        : owner === target.id
          ? t('ui.props.scope.privateHint')
          : t('ui.props.exclusiveSuffix', { tag: this.deps.tagName(owner) })
    scope.dataset.tip = scopeTip
    scope.setAttribute('aria-label', scopeTip)
    renderIcon(scope, owner === undefined ? 'lucide:globe' : 'lucide:lock', 'lock', 'sm')

    const actions = document.createElement('span')
    actions.className = 'props-def-actions'
    if (declared) {
      /**
       * **提名开关**：一标签至多一名（再点已提名者＝取消）。只在单值 select 行上：
       * 代表字段回答「成员此刻处于什么状态」，多值没有单数答案、非 select 没有
       * 选项图标可画（核心写入口同样拒绝，见 `setRepresentativeField`）。
       * 按下态走 `aria-pressed`（与范围钮同一档 accent 软底）。
       */
      if (kind === 'select' && cardinalityOf(def) === 'one' && this.deps.setRepresentative) {
        const isRep = representativeOf(target) === def.id
        const rep = iconAction(
          'lucide:flag',
          t(isRep ? 'ui.props.representativeOn' : 'ui.props.representative'),
          () => this.deps.setRepresentative?.(target, isRep ? null : def.id),
          'props-def-action props-def-representative',
        )
        rep.dataset.representativePropId = def.id
        rep.setAttribute('aria-pressed', isRep ? 'true' : 'false')
        actions.appendChild(rep)
      }
      if (kind === 'select') {
        const choices = iconAction('lucide:sliders-horizontal', t('ui.props.choice.openTitle'), () => {
          const open = this.tagChoices
          this.tagChoices = open && open.def.id === def.id && open.owner.id === target.id ? null : { def, owner: target }
          this.deps.repaint()
        })
        choices.dataset.declaredChoices = def.id
        actions.appendChild(choices)
      }
      if (owner !== undefined) {
        const promote = iconAction('lucide:globe', t('ui.props.promote'), () => this.deps.promoteDef(def.id))
        promote.dataset.promoteDef = def.id
        actions.appendChild(promote)
      }
      let del: HTMLButtonElement
      del = iconAction(
        'lucide:minus',
        t('ui.props.undeclare'),
        () => this.deps.undeclareField(target, def.id, del),
        'props-def-action props-tag-x',
      )
      del.dataset.undeclare = def.id
      actions.appendChild(del)
    } else {
      actions.appendChild(iconAction('lucide:plus', t('ui.props.exclusiveDeclare'), () => this.deps.declareProp(target, def.id)))
      actions.appendChild(iconAction('lucide:globe', t('ui.props.promote'), () => this.deps.promoteDef(def.id)))
    }

    row.append(rail, kindIcon, name, scope, actions)
    return row
  }

  /**
   * **拖拽重排**：只有按在把手上才起拖，落点按目标行的上下半区算。
   *
   * 拒绝整行 draggable：这一列住在编辑器/定义身体里，整行起拖会和文本选择、
   * 块拖拽抢事件；指针捕获在把手上，拖动期间只做「标记落点」，松手才写一笔。
   * 落点语义与 `moveChoice` 同一条：`beforeId` 之前；空串＝末尾。
   */
  private bindDrag(list: HTMLElement, owner: Block): void {
    // 拖动期间不重排 DOM：行集合在松手写库前不变，先取一次即可
    const rows = [...list.querySelectorAll<HTMLElement>('[data-declared-prop-id]')]
    const focus = this.pendingFocus
    if (focus && focus.ownerId === owner.id) {
      this.pendingFocus = null
      const row = rows.find((r) => r.dataset.declaredPropId === focus.propId)
      const target = row?.querySelector<HTMLElement>('[data-field-drag]')
      // 宿主在 render 返回后才把 section 挂进 DOM；微任务里再还焦点
      if (target) queueMicrotask(() => { if (target.isConnected) target.focus() })
    }
    for (const handle of list.querySelectorAll<HTMLElement>('[data-field-drag]')) {
      /**
       * **键盘等价**：把手是一个可聚焦按钮，不能只对指针有反应。
       * 聚焦后 ↑/↓ 移一格；顺序语义与拖动同一条（beforeId 之前，末尾用空串）。
       * 重排后宿主会重画这一列 ⇒ 用 `pendingFocus` 把焦点还回同一枚把手。
       */
      handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
      handle.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        e.stopPropagation()
        const row = handle.closest<HTMLElement>('[data-declared-prop-id]')
        const propId = row?.dataset.declaredPropId
        const index = row ? rows.indexOf(row) : -1
        if (!row || !propId || index < 0) return
        if (e.key === 'ArrowUp' && index === 0) return
        if (e.key === 'ArrowDown' && index === rows.length - 1) return
        const beforeId =
          e.key === 'ArrowUp' ? rows[index - 1]?.dataset.declaredPropId : (rows[index + 2]?.dataset.declaredPropId ?? '')
        if (beforeId === undefined) return
        this.pendingFocus = { ownerId: owner.id, propId }
        this.deps.moveDeclaredProp(owner, propId, beforeId)
      })
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        const row = handle.closest<HTMLElement>('[data-declared-prop-id]')
        const propId = row?.dataset.declaredPropId
        if (!row || !propId) return
        if (handle.hasPointerCapture?.(e.pointerId) !== true) {
          try {
            handle.setPointerCapture(e.pointerId)
          } catch {
            // 合成指针（无活动 pointer）没有捕获；拖拽照常按事件走
          }
        }
        row.dataset.dragging = '1'
        let beforeId = ''
        let moved = false

        const clearDrop = (): void => {
          for (const r of rows) delete r.dataset.dropBefore
        }
        const onMove = (ev: PointerEvent): void => {
          if (!moved && Math.abs(ev.clientY - e.clientY) <= 2) return
          moved = true
          clearDrop()
          const hit = rows.find((r) => {
            if (r === row) return false
            const rect = r.getBoundingClientRect()
            return ev.clientY < rect.top + rect.height / 2
          })
          if (hit) hit.dataset.dropBefore = '1'
          beforeId = hit?.dataset.declaredPropId ?? ''
        }
        const end = (drop: boolean): void => {
          handle.removeEventListener('pointermove', onMove)
          handle.removeEventListener('pointerup', onUp)
          handle.removeEventListener('pointercancel', onCancel)
          if (handle.hasPointerCapture?.(e.pointerId) === true) {
            try {
              handle.releasePointerCapture(e.pointerId)
            } catch {
              // 指针已经消失：无需释放
            }
          }
          delete row.dataset.dragging
          clearDrop()
          if (drop && moved) this.deps.moveDeclaredProp(owner, propId, beforeId)
        }
        const onUp = (): void => end(true)
        const onCancel = (): void => end(false)
        handle.addEventListener('pointermove', onMove)
        handle.addEventListener('pointerup', onUp)
        handle.addEventListener('pointercancel', onCancel)
      })
    }
  }

  /**
   * **添加标签属性 / 字段声明**（只有页/标签有这个入口）。
   *
   * 与 own 表单的差别是「挂到哪个槽」、`slot` 的去重口径和文案；形状完全共用一份——
   * 两处各写一份表单迟早会长出两种键盘行为（Enter 提交 / Esc 取消 / 新建哨兵）。
   */
  private buildDeclareForm(target: Block, labels: ReadonlyMap<string, string>): HTMLElement {
    const isTag = hasList(target, 'tag')
    return buildAddForm(
      target,
      labels,
      {
        slot: 'declared',
        className: 'props-form props-form--declared',
        pick: t(isTag ? 'ui.props.pickTagProp' : 'ui.props.pickPageField'),
        use: t('ui.props.useDeclared'),
        onUse: (propId) => this.deps.declareProp(target, propId),
        onCreate: (label, kind, mode, format, ownerTagId) =>
          this.deps.createDeclaredDef(target, label, kind, mode, format, ownerTagId),
        onCopyExclusive: (defId) => this.deps.copyExclusiveDef(target.id, defId),
        onPromote: this.deps.promoteDef,
      },
      this.deps.form,
      this.deps.draft,
      this.deps.repaint,
    )
  }
}
