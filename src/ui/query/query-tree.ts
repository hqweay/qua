/**
 * **条件编辑**：最上面是搜索，下面一行一个条件，读成一句话，就地改，改了就生效。
 *
 *   · 行与行同时满足；「或」写在行里面，不为它套框、不留一列空白；
 *   · 只有值带底色。次要的词（全部引用、智能／精准）与手柄、删除，指到那一条才出现；
 *   · 词就是控件：「是／不是」「且／或」「及下级」点一下就换，不摆复选框和下拉；
 *   · 拖一条到两条之间换位置，叠到另一条上合成「满足一条就行」（`row-drag.ts`）；
 *   · 加条件只有一处入口：直接打字，或挑标签、属性值，一步落成一条填好的条件；
 *   · 没填完的那条先不算数，别的条件照常生效；
 *   · 自动化这类看不到结果的面不带 `live`：半套条件也会真跑，仍要按「应用」；
 *   · 拆不动的形状只读 JSON，不猜着拆一半——拼回去会悄悄丢掉原意。
 *
 * 转换（`treeOfSpec`／`specOfTree`）与移动（`moveTreeNode`）住在 core，这里只画与收手势。
 */
import {
  canonicalSpec,
  opsFor,
  SELF,
  specKeyOf,
  specOfTree,
  queryNodeOfTree,
  type QueryNode,
  treeIncomplete,
  treeLeafCount,
  treeOfSpec,
  treeNodeOfRow,
  batchSpecOfDraft,
  joinMatchWords,
  matchWords,
  moveTreeNode,
  tidyTree,
  boxRoot,
  pairTreeNode,
  groupRuleOf,
  setGroupRule,
  splitTreeGroup,
  type GroupRule,
  ROLE_KINDS,
  isRoleKind,
  isQueryableSystemProp,
  systemQueryFieldLabel,
  systemFieldOf,
  ENGINE_CREATED,
  ENGINE_MODIFIED,
  withCoverage,
  type Block,
  type FieldTable,
  type QuickFilterCandidates,
  type QuickFilterRow,
  type DraftOp,
  type PropKind,
  type QuerySpec,
  type RefKind,
  type TreeDraft,
  type TreeDir,
  type TreeGroup,
  type TreeNode,
  type TreeLeaf,
  type TreeRow,
  type TreeRowKind,
  isJournalDate,
} from '../../core/index.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { assetText, OP_TEXT, roleText } from './query-builder.ts'
import { ASSET_KINDS, isAssetKind } from '../../core/infra/assets.ts'
import { paintTargetColor } from '../chrome/target-token.ts'
import { markPicker } from './mark-picker.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton, setDirPickLabel, type OpenDirMenu } from '../chrome/dir-pick.ts'
import { isRelationPath, RELATION_PATHS } from '../../core/query/relation-path.ts'
import { isTagPath, TAG_PATHS } from '../../core/query/tag-paths.ts'
import { renderIcon } from '../../view/icons.ts'
import { conditionSuggestions } from '../../core/views/condition-suggest.ts'
import { bindRowDrag } from './row-drag.ts'
import { addMenuModel, type FieldOption, type TagOption, type TreeSuggestion } from './add-menu.ts'

export type { TreeSuggestion } from './add-menu.ts'

/** 装配层给的那几个选择器与名字解析；条件编辑开在哪都是同一份 */
export type ConditionDeps = Pick<
  QueryTreeDeps,
  'choices' | 'pickRef' | 'pickTag' | 'tagLabel' | 'refLabel' | 'targetColor' | 'tagHasChildren' | 'owner' | 'allTags'
>

/** 眼前这批结果 → 「添加条件」里现成的那些（各带条数） */
export function suggestRows(
  records: readonly QuickFilterRow[],
  candidates: QuickFilterCandidates,
  table: FieldTable,
  fields: readonly { id: string; label: string; kind?: string }[],
  choices: (propId: string) => readonly { id: string; label: string }[],
): TreeSuggestion[] {
  return conditionSuggestions(records, candidates, { table, fields, choices }).map((x) => ({
    id: x.id,
    label: x.label,
    group: x.group,
    icon: x.icon,
    hint: t('ui.query.count', { count: x.count }),
    count: x.count,
    row: x.row,
    ...(x.names !== undefined ? { names: x.names } : {}),
    ...(x.dir !== undefined ? { dir: x.dir } : {}),
  }))
}

export interface QueryTreeDeps {
  /** 从眼前这批结果里现算的现成条件（标签、属性值…），打开目录那一刻取一次 */
  suggest?: () => readonly TreeSuggestion[]
  /**
   * 全库标签（库序，带别名）：标签维度的完整二级名单。缺省只用现成的标签。
   * 与二级同源的候选域——搜索才搜得到「这批结果里没有的标签」，否则搜不到会被读成没有。
   */
  allTags?: () => readonly TagOption[]
  /** 这个标签有没有下级：没有就不提「及下级」 */
  tagHasChildren?: (tagId: string) => boolean
  /** 当前条件（现读：可能被命令／撤销改过） */
  spec: () => QuerySpec
  fields: (batch: QuerySpec | undefined) => readonly FieldOption[]
  /** 字段词与选项值词是开放目录：装配层开可搜索菜单（句子行的词仍是同一套皮肤） */
  openDirMenu: OpenDirMenu
  /** `select` 属性的选项（值是选项块 id） */
  choices?: (propId: string) => readonly { id: string; label: string; names?: readonly string[] }[]
  /** 写条件（一次事务／一轮撤销） */
  apply: (spec: QuerySpec) => void
  /** 改了就生效，没有「应用」；收起那颗写「完成」 */
  live?: boolean
  /** 把此刻的筛选存成一份独立查询；没有这回事的面不给 */
  onSave?: (anchor: HTMLElement) => void
  /** 「所在块」此刻就是哪一块：知道是谁就写它的名字，不让人猜 */
  selfName?: () => string
  /** 这几条是这一面的默认范围：打头写「范围」，去掉它就是搜索全库 */
  isScope?: (node: QueryNode) => boolean
  /** 这一面自带默认规则：改过就给一颗「恢复默认」 */
  reset?: { changed: () => boolean; run: () => void }
  /** 收起内联树／关掉弹层 */
  close?: () => void
  /** 内联树：收起按钮；弹层：关闭按钮 */
  inline?: boolean
  /**
   * 树上方的一句只读说明。放在组件里而不是调用方 append：`paint()` 每次重画都会
   * `replaceChildren()`，外部塞进去的节点会在第一下手势后消失。
   */
  note?: string
  /**
   * 块值选择器。`opts.rootBlock` 为真时候选里多一枚虚拟块「所在块」——
   * 只有条件树要它：属性区给某个块挑引用目标时，「随所在位置变化」没有意义。
   * `owner` 可缺省：它只用于排除自己，枚举候选不需要它（条件树未必有块宿主）。
   */
  pickRef?: (
    owner: Block | undefined,
    propId: string,
    current: string,
    onPick: (targetId: string) => void,
    anchor?: DOMRect,
    trigger?: HTMLElement,
    opts?: { rootBlock?: boolean },
  ) => void
  refLabel: (targetId: string) => string
  /** 块选择器的宿主（排除自己）；没有也能开 —— 见 `pickRef` */
  owner?: Block
  /** 标签值选择器：候选是库里已有的标签，可搜索；查询是读操作，不许顺手新建 */
  pickTag?: (current: string, onPick: (name: string) => void, anchor?: DOMRect, trigger?: HTMLElement) => void
  /** 标签块 id → 显示名（'' ＝ 解析不到：标签删了要给一句实话，而不是静默空集） */
  tagLabel?: (tagId: string) => string
  /**
   * 指向一块的值的身份色原值（`_color`）：标签值槽与正文行内标签同一份色；
   * 引用/这一块的值槽只染字。缺省不染，值槽仍是 pill 底。
   */
  targetColor?: (targetId: string) => string | undefined
  /**
   * 显示「最多」那一格；缺省 `true`。
   *
   * 切片编辑用 `false`：切片只是 `QueryNode`，没有 `limit` 的位置——
   * 画出来却存不进去，等于「点了没生效」。
   */
  showOptions?: boolean
  /**
   * **`$self` 的主语**：查询宿主（缺省）或被数的候选块。
   *
   * 汇总属性（`_rollup`）的条件按候选块逐块求值，「当前」指那一块——同一套条件语言
   * 在这里换一个主语，人话跟着换（否则「所在块」会把读者引向持有属性的那块）。
   */
  subject?: 'host' | 'candidate'
}

/** 「添加条件」目录里的问法名 */
const ROW_KIND_TEXT: Record<TreeRowKind, MsgId> = {
  tag: 'ui.query.say.tag',
  text: 'ui.query.say.text',
  prop: 'ui.query.prefix.prop',
  ref: 'ui.query.say.ref',
  children: 'ui.query.say.children',
  is: 'ui.query.prefix.is',
  role: 'ui.query.kind.role',
  asset: 'ui.query.kind.asset',
  day: 'ui.query.kind.day',
  stamp: 'ui.query.kind.stamp',
  mark: 'ui.query.prefix.mark',
  link: 'ui.query.prefix.link',
}

/** 主语后面那个词：正着说／反着说。属性行的词由算子说，不在这里 */
const RELATION: Record<Exclude<TreeRowKind, 'prop'>, readonly [MsgId, MsgId]> = {
  tag: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  text: ['ui.query.rel.has', 'ui.query.rel.hasNot'],
  ref: ['ui.query.rel.points', 'ui.query.rel.pointsNot'],
  children: ['ui.query.rel.exists', 'ui.query.rel.existsNot'],
  is: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  role: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  asset: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  day: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  stamp: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  mark: ['ui.query.rel.is', 'ui.query.rel.isNot'],
  link: ['ui.query.rel.has', 'ui.query.rel.hasNot'],
}

const GROUP_RULE_TEXT: Record<GroupRule, MsgId> = {
  any: 'ui.query.tree.ruleAny',
  all: 'ui.query.tree.ruleAll',
  none: 'ui.query.tree.ruleNone',
  notAll: 'ui.query.tree.ruleNotAll',
}

const DIR_TEXT: Record<TreeDir, MsgId> = { up: 'ui.query.dir.up', down: 'ui.query.dir.down', near: 'ui.query.dir.near' }

function selectEl(
  options: readonly { value: string; label: string }[],
  value: string,
  onChange: (next: string) => void,
  cls: string,
  data?: string,
): HTMLSelectElement {
  const sel = pickOne({ className: cls, options, value, onChange })
  if (data) sel.dataset.qt = data
  return sel
}

function buttonEl(label: string, cls: string, data: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = cls.includes('ui-btn') ? cls : `${cls} ui-bare`
  b.dataset.qt = data
  b.textContent = label
  return b
}

/** 条件树组件：创建一次、`render()` 可反复调；草稿只在外部条件真变时重置 */
export class QueryTree {
  private readonly box: HTMLElement
  private readonly deps: QueryTreeDeps
  private draft: TreeDraft | null = null
  private painted = false
  private key = ''
  private json = ''
  /** 重画之后焦点落到哪一条的哪一格（重画会换掉整棵 DOM） */
  private focusAt: { node: TreeNode; what: string } | null = null
  /** 画出来的行／组 ↔ 草稿节点 */
  private nodeOf = new WeakMap<Element, TreeNode>()
  /** 「应用」按钮：填完一行时只更新它，不重画（重画会把焦点冲掉） */
  private applyBtn: HTMLButtonElement | null = null

  constructor(box: HTMLElement, deps: QueryTreeDeps) {
    this.box = box
    this.deps = deps
    this.box.classList.add('qt')
    // 输入框在失焦／回车时才算改完：逐字写会把 ⌘Z 变成一个字一步，结果也跟着每个字跳
    if (deps.live) this.box.addEventListener('change', () => this.commit())
    bindRowDrag(this.box, {
      row: '.qt-row',
      skip: 'input, select, textarea, a, button:not(.qt-grip)',
      onDrop: (from, to, drop) => {
        const a = this.nodeOf.get(from)
        const b = this.nodeOf.get(to)
        if (!a || !b || !this.draft || !moveTreeNode(this.draft, a, b, drop)) return
        this.focusAt = { node: a, what: 'grip' }
        this.paint()
      },
    })
  }

  /**
   * 草稿里**已经圈出的那批块**（没填完的行摘掉；一条完整的都没有 ⇒ `undefined`）。
   * 字段下拉的覆盖率分母从这儿来——跟草稿走，不跟已存储的 spec（弹层树点「应用」才落）。
   */
  private batchSpec(): QuerySpec | undefined {
    return this.draft ? batchSpecOfDraft(this.draft) : undefined
  }

  /**
   * 按当前 spec 重画。
   *
   * `key` 没变就直接返回：草稿还在编辑中，store 的无关通知不该把用户正在敲的字冲掉。
   * 「应用」会先把 `key` 推到新 spec，再调 `deps.apply` —— 这样 apply 同步触发的重画也不会重置。
   */
  render(force = false): void {
    const spec = this.deps.spec()
    const key = specKeyOf(spec)
    if (!force && this.painted && key === this.key) return
    this.key = key
    this.draft = treeOfSpec(spec)
    if (this.draft) boxRoot(this.draft)
    this.json = JSON.stringify(canonicalSpec(spec), null, 2)
    this.painted = true
    this.paint()
  }

  /** 这一块此刻不适用（同一格里还有别的条件编辑）：藏起来，草稿留着 */
  setHidden(hidden: boolean): void {
    this.box.hidden = hidden
  }

  /** 浮层要关了：输入框还没失焦，刚打的字先写进去（Esc 与点外面都不会触发 change） */
  flush(): void {
    // 输入框还没失焦：先让它自己收口（词还没成颗的那种要靠 change 落进草稿）
    for (const el of this.box.querySelectorAll('input')) if (el.value !== '' && el.dataset.qt === 'value') el.dispatchEvent(new Event('change'))
    this.commit()
  }

  /** 此刻该生效的条件：没填完的那几条先摘掉，不拖住别的条件 */
  private current(draft: TreeDraft): QuerySpec {
    if (!this.deps.live) return specOfTree(draft)
    return this.batchSpec() ?? specOfTree({ ...draft, root: { kind: 'group', mode: 'all', not: false, items: [] }, synthesizedRoot: true })
  }

  /** 立即生效那一档：确实变了才写（没变的那些 change 不产生撤销步） */
  private commit(): void {
    if (this.deps.live && this.draft && this.dirty()) this.apply()
  }

  private apply(): void {
    if (!this.draft) return
    const spec = this.current(this.draft)
    this.key = specKeyOf(spec)
    this.painted = true
    this.deps.apply(spec)
    // 应用完这一刻草稿又与 spec 相同了：按钮要跟着回到不可点
    this.syncApply()
    this.syncFoot()
  }

  /** 改结构（删、反、换且或）：收拾完空组再重画 */
  private edit(fn: () => void, focus?: { node: TreeNode; what: string }): void {
    if (!this.draft) return
    fn()
    tidyTree(this.draft)
    if (focus) this.focusAt = focus
    this.paint()
  }

  /**
   * 一行填完/清空：只更新「应用」的可用性，不重画（重画会把焦点冲掉）。
   * 未填态由那格值控件自己的 placeholder ＋ 下划线表达，不再往行里插一句提示——
   * 一条新加的行必然未填，用警告色和独占一行的文字迎接它，等于把正常初态当错误。
   */
  private syncRow(el: HTMLElement, row: TreeRow): void {
    const rowEl = el.closest<HTMLElement>('.qt-row')
    if (rowEl) {
      if (treeNodeOfRow(row) === null) rowEl.dataset.qtIncomplete = '1'
      else delete rowEl.dataset.qtIncomplete
      rowEl.querySelector('.qt-hint')?.remove()
    }
    this.syncApply()
  }

  /** 草稿与当前 spec 是否不同：没改动就不该给一颗能点的「应用」 */
  private dirty(): boolean {
    if (!this.draft) return false
    return specKeyOf(this.current(this.draft)) !== this.key
  }

  private syncApply(): void {
    if (!this.applyBtn || !this.draft) return
    const incomplete = treeIncomplete(this.draft.root)
    this.applyBtn.disabled = incomplete || !this.dirty()
    if (incomplete) this.applyBtn.dataset.tip = t('ui.query.tree.incomplete')
    else this.applyBtn.removeAttribute('title')
  }

  private paint(): void {
    this.box.replaceChildren()
    this.box.hidden = false
    this.applyBtn = null
    if (this.deps.note) {
      const note = document.createElement('p')
      // 弹层里用现成的说明排版；内联树也读同一句（类名只决定字号/色阶）
      note.className = 'popover-note qt-note'
      note.textContent = this.deps.note
      this.box.append(note)
    }
    if (!this.draft) {
      this.box.append(this.jsonOnlyEl())
      if (!this.deps.live) this.box.append(this.headEl())
      return
    }
    const body = document.createElement('div')
    body.className = 'qt-body'
    this.nodeOf = new WeakMap()
    body.append(this.addEl(), ...this.groupEl(this.draft.root), ...this.footEl(this.draft.root))
    this.box.append(body)
    if (!this.deps.live) this.box.append(this.headEl())
    // 加行／删行／换组这些手势走 paint()，不经过 syncRow —— 重画后要重算一次按钮
    this.syncApply()
    this.commit()
    const at = this.focusAt
    this.focusAt = null
    if (!at) return
    const host = [...this.box.querySelectorAll('.qt-row, .qt-group')].find((el) => this.nodeOf.get(el) === at.node)
    const el =
      host?.querySelector<HTMLElement>(`[data-qt="${at.what}"]`) ??
      host?.querySelector<HTMLElement>('input, [data-qt="value"], [data-qt="ref"]')
    el?.focus({ preventScroll: true })
  }

  /**
   * 要按「应用」的那一档才有的收尾行。改了就生效的面没有它：条件填完就算数，
   * 「最多几条」住在分组排序那块面板里。
   */
  private headEl(): HTMLElement {
    const head = document.createElement('div')
    head.className = 'qt-head'
    const spacer = document.createElement('span')
    spacer.className = 'qt-spacer'
    head.append(spacer)
    if (this.deps.showOptions !== false && this.draft) head.append(this.limitEl())

    // 拆不动的形状是只读 JSON：那里没有草稿可以「应用」，连灰着的按钮都不该摆
    if (this.draft) {
      const apply = buttonEl(t('ui.query.builder.apply'), 'qt-apply ui-btn', 'apply')
      apply.disabled = true
      apply.addEventListener('click', () => {
        this.apply()
        this.painted = true
      })
      this.applyBtn = apply
      head.append(apply)
    }
    if (this.deps.close) {
      const close = buttonEl(
        t('ui.query.builder.cancel'),
        'qt-close ui-btn',
        'close',
      )
      close.addEventListener('click', () => this.deps.close?.())
      head.append(close)
    }
    return head
  }

  private limitEl(): HTMLElement {
    const wrap = document.createElement('label')
    wrap.className = 'qt-limit-wrap'
    const label = document.createElement('span')
    label.className = 'qt-opt-label'
    label.textContent = t('ui.query.builder.limit')
    const input = document.createElement('input')
    input.type = 'number'
    input.min = '0'
    input.className = 'qt-limit ui-input'
    input.dataset.qt = 'limit'
    input.placeholder = t('ui.query.builder.noLimit')
    input.value = this.draft?.limit === undefined ? '' : String(this.draft.limit)
    input.addEventListener('input', () => {
      if (!this.draft) return
      const n = Number(input.value)
      if (input.value.trim() === '' || !Number.isFinite(n) || n <= 0) delete this.draft.limit
      else this.draft.limit = Math.floor(n)
      this.syncApply()
    })
    wrap.append(label, input)
    return wrap
  }

  private jsonOnlyEl(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'qt-jsononly'
    wrap.dataset.qt = 'jsononly'
    const hint = document.createElement('p')
    hint.className = 'qt-jsonhint'
    hint.textContent = t('ui.query.jsonOnly')
    const pre = document.createElement('pre')
    pre.className = 'qt-json'
    pre.dataset.qt = 'json'
    pre.textContent = this.json
    wrap.append(hint, pre)
    return wrap
  }

  /* ---------------------------------------------------------- 组 */

  /** 一组条件：最外层一条一行；套在里面的写成一句，用「或」「且」接起来 */
  private groupEl(group: TreeGroup): HTMLElement[] {
    return group.items.map((child, i) => {
      if (child.kind === 'leaf') return this.rowEl(child, group, i)
      const el = document.createElement('div')
      el.className = 'qt-group'
      el.dataset.qt = 'group'
      this.nodeOf.set(el, child)
      el.append(...this.leadEl(group, i))
      if (child.dir) el.append(this.dirWord(child))
      // 「任意一条」「全部」由中间的「或」「且」说清楚；反着问才需要多说一句
      if (child.not) el.append(this.ruleWord(child, t(GROUP_RULE_TEXT[groupRuleOf(child)])))
      const add = buttonEl(t(child.mode === 'any' ? 'ui.query.tree.addOr' : 'ui.query.tree.addAnd'), 'qt-more', 'addIn')
      add.addEventListener('click', () => this.openAdd(add, (node) => child.items.push(node)))
      el.append(...this.groupEl(child), add, this.delEl(child, group, i))
      return el
    })
  }

  private ruleWord(group: TreeGroup, text: string): HTMLButtonElement {
    const b = buttonEl(text, 'qt-join', 'rule')
    b.dataset.mode = group.mode
    b.setAttribute('aria-haspopup', 'menu')
    b.dataset.tip = t('ui.query.tree.rule')
    b.addEventListener('click', () => this.openRule(group, b))
    return b
  }

  private delEl(node: TreeNode, parent: TreeGroup, index: number): HTMLButtonElement {
    const del = buttonEl('', 'qt-del', 'del')
    renderIcon(del, 'lucide:x', 'x', 'sm')
    const label = t(this.scoped(node, parent) ? 'ui.query.tree.dropScope' : 'ui.query.builder.removeRow')
    del.setAttribute('aria-label', label)
    del.dataset.tip = label
    del.addEventListener('click', () => {
      this.edit(() => parent.items.splice(index, 1))
      this.box.querySelector<HTMLElement>('[data-qt="add"]')?.focus({ preventScroll: true })
    })
    return del
  }

  private scoped(node: TreeNode, parent: TreeGroup): boolean {
    if (parent !== this.draft?.root || !this.deps.isScope) return false
    const q = queryNodeOfTree(node)
    return q !== null && this.deps.isScope(q)
  }

  /** 这一组怎么算数：任意一条、全部、都不；不要这一组了就拆开 */
  private openRule(group: TreeGroup, trigger: HTMLElement): void {
    const plain = !group.not && group.dir === undefined
    this.deps.openDirMenu({
      trigger,
      title: t('ui.query.tree.rule'),
      current: groupRuleOf(group),
      options: [
        ...(['any', 'all', 'none'] as const).map((id) => ({ id, label: t(GROUP_RULE_TEXT[id]) })),
        ...(plain ? [{ id: 'split', label: t('ui.query.tree.split') }] : []),
      ],
      onPick: (id) =>
        this.edit(() => {
          if (id === 'split') splitTreeGroup(this.draft!, group)
          else if (id === 'any' || id === 'all' || id === 'none') setGroupRule(group, id)
        }, { node: group, what: 'rule' }),
    })
  }

  /** 打头的那个词：最外层写「范围」或「且」；组里面写「或」「且」，点它改这一组怎么算 */
  private leadEl(parent: TreeGroup, index: number): HTMLElement[] {
    if (parent !== this.draft?.root) {
      return index === 0 ? [] : [this.ruleWord(parent, t(parent.mode === 'any' ? 'ui.query.group.or' : 'ui.query.group.and'))]
    }
    const key = this.scoped(parent.items[index]!, parent) ? 'ui.query.tree.scope' : index > 0 ? 'ui.query.group.and' : null
    if (key === null) return []
    const word = document.createElement('span')
    word.className = 'qt-lead'
    word.textContent = t(key)
    return [word]
  }

  /** 点一下就换的词 */
  private wordEl(text: string, data: string, node: TreeNode, change: () => void, tip?: string): HTMLButtonElement {
    const b = buttonEl(text, 'qt-word', data)
    if (tip !== undefined) b.dataset.tip = tip
    b.addEventListener('click', () => this.edit(change, { node, what: data }))
    return b
  }

  /** 属性行反着问时才出现；点掉就回到正着问 */
  private notWord(node: TreeNode): HTMLElement {
    const b = this.wordEl(t('ui.query.tree.not'), 'not', node, () => {
      node.not = false
    }, t('ui.query.tree.notHint'))
    b.dataset.on = '1'
    return b
  }

  private dirWord(node: TreeNode): HTMLElement {
    const b = buttonEl(t(DIR_TEXT[node.dir!]), 'qt-word', 'dir')
    b.dataset.tip = t('ui.query.tree.dirHint')
    b.addEventListener('click', () => this.openPlace(node, b))
    return b
  }

  /** 问的是这一块自己，还是它的上级、下级 */
  private openPlace(node: TreeNode, trigger: HTMLElement, parent?: TreeGroup): void {
    const pair = node.kind === 'leaf' && parent !== undefined && parent !== this.draft?.root
    this.deps.openDirMenu({
      trigger,
      title: t('ui.query.tree.place'),
      current: node.dir ?? 'self',
      options: [
        { id: 'self', label: t('ui.query.tree.placeSelf') },
        ...(['up', 'down', 'near'] as const).map((d) => ({ id: d, label: t(DIR_TEXT[d]) })),
        ...(pair ? [{ id: 'pair', label: t(parent.mode === 'any' ? 'ui.query.tree.pairAndHint' : 'ui.query.tree.pairOrHint') }] : []),
      ],
      onPick: (id) => {
        if (id === 'pair') {
          this.openAdd(trigger, (added) => pairTreeNode(this.draft!, node, added))
          return
        }
        this.edit(() => {
          if (id === 'up' || id === 'down' || id === 'near') node.dir = id
          else delete node.dir
        }, { node, what: 'grip' })
      },
    })
  }

  /**
   * 搜索：打字就是「内容含…」，挑标签或属性值直接落成一条填好的条件；
   * 只挑属性名或问法的，落行后焦点进值位接着填。
   */
  private addEl(): HTMLElement {
    const b = buttonEl('', 'qt-add', 'add')
    renderIcon(b, 'lucide:search', 'search', 'sm')
    b.append(document.createTextNode(t('ui.query.tree.addFirst')))
    b.addEventListener('click', () => this.openAdd(b))
    return b
  }

  /** 收尾那一行看的是**存下来的**条件（改没改过默认规则）：先画后存，存完要重画它 */
  private syncFoot(): void {
    const body = this.box.querySelector('.qt-body')
    if (!body || !this.draft) return
    body.querySelector(':scope > .qt-foot')?.remove()
    body.append(...this.footEl(this.draft.root))
  }

  /** 对整份条件做的事；一件都没有就不占这一行 */
  private footEl(root: TreeGroup): HTMLElement[] {
    const acts: HTMLElement[] = []
    if (this.deps.reset?.changed()) {
      const reset = buttonEl(t('ui.query.tree.reset'), 'qt-word', 'reset')
      reset.addEventListener('click', () => this.deps.reset?.run())
      acts.push(reset)
    }
    if (root.items.length > 0 && this.deps.live) {
      if (root.items.some((x) => !this.scoped(x, root))) {
        const clear = buttonEl(t('ui.filter.clearAll'), 'qt-word', 'clear')
        clear.addEventListener('click', () => {
          this.edit(() => {
            // 范围不是用户加的条件，清除时留着；不要范围点它自己的 ×
            root.items = root.items.filter((x) => this.scoped(x, root))
          })
          this.box.querySelector<HTMLElement>('[data-qt="add"]')?.focus({ preventScroll: true })
        })
        acts.push(clear)
      }
      if (this.deps.onSave) {
        const save = buttonEl(t('ui.mount.materialize'), 'qt-word', 'save')
        save.addEventListener('click', () => this.deps.onSave?.(save))
        acts.push(save)
      }
    }
    if (acts.length === 0) return []
    const foot = document.createElement('div')
    foot.className = 'qt-foot'
    foot.append(...acts)
    return [foot]
  }

  /** 用户点了「添加条件」：直接开始加第一条。展开条件编辑不许顺手调它——那是替用户弹窗 */
  startAdd(): void {
    const trigger = this.box.querySelector<HTMLElement>('[data-qt="add"]')
    if (trigger) this.openAdd(trigger)
  }

  /**
   * 打开「添加条件」；`place` 决定新的一条落在哪，缺省落在最外层。
   *
   * 菜单的形（值层＋六个维度两级）在 `add-menu.ts`：这里只管把选中的叶子落成行、送焦点。
   * 传送同一个 `onPick` 给根层与子层：叶子选项的 id 全局唯一（`actions` 一张表查）。
   */
  private openAdd(trigger: HTMLElement, place?: (node: TreeLeaf) => void): void {
    if (!this.draft) return
    const add = (row: TreeRow, dir?: TreeDir): void => {
      const root = this.draft?.root
      if (!root) return
      const node: TreeLeaf = { kind: 'leaf', not: false, row, ...(dir ? { dir } : {}) }
      const done = treeNodeOfRow(row) !== null
      if (place) place(node)
      else root.items.push(node)
      this.draft!.synthesizedRoot = true
      this.focusAt = { node, what: done ? 'grip' : 'value' }
      this.paint()
      // 填好的一条落下就能接着加下一条
      if (done && !place) this.box.querySelector<HTMLElement>('[data-qt="add"]')?.focus({ preventScroll: true })
    }
    const model = addMenuModel({
      ready: this.deps.suggest?.() ?? [],
      fields: this.deps.fields(this.batchSpec()),
      ...(this.deps.allTags ? { allTags: this.deps.allTags() } : {}),
      choices: (propId) => this.deps.choices?.(propId) ?? [],
    })
    this.deps.openDirMenu({
      trigger,
      ...(place ? {} : { over: true }),
      placeholder: t('ui.query.tree.addHint'),
      compose: (q) => [{ id: 'text', label: t('ui.query.tree.addText', { q }), icon: 'lucide:type' }],
      options: model.options,
      onPick: (id, q) => {
        if (id === 'text') {
          add({ kind: 'text', value: joinMatchWords(matchWords(q)), how: 'smart' })
          return
        }
        const hit = model.actions.get(id)
        if (hit) add(hit.row, hit.dir)
      },
    })
  }

  /* ---------------------------------------------------------- 行 */

  private rowEl(leaf: TreeLeaf, parent: TreeGroup, index: number): HTMLElement {
    const row = leaf.row
    const el = document.createElement('div')
    el.className = 'qt-row'
    el.dataset.qt = 'row'
    el.dataset.qtRow = row.kind
    const incomplete = treeNodeOfRow(row) === null
    if (incomplete) el.dataset.qtIncomplete = '1'

    this.nodeOf.set(el, leaf)
    const grip = buttonEl('', 'qt-grip', 'grip')
    renderIcon(grip, 'lucide:grip-vertical', 'grip-vertical', 'sm')
    grip.setAttribute('aria-label', t('ui.query.tree.grip'))
    grip.dataset.tip = t('ui.query.tree.grip')
    grip.addEventListener('click', () => this.openPlace(leaf, grip, parent))
    el.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
      const to = parent.items[index + (e.key === 'ArrowUp' ? -1 : 1)]
      if (!to || !this.draft) return
      e.preventDefault()
      e.stopPropagation()
      if (!moveTreeNode(this.draft, leaf, to, e.key === 'ArrowUp' ? 'before' : 'after')) return
      this.focusAt = { node: leaf, what: 'grip' }
      this.paint()
    })
    // 点这一条的空处就是选中它：收着的次要选项这时摊开（悬停不摊，免得一行字跟着鼠标跳）
    el.addEventListener('click', (e) => {
      if (e.target instanceof Element && !e.target.closest('button, input, select, a')) grip.focus({ preventScroll: true })
    })
    const shell = el
    shell.append(grip, ...this.leadEl(parent, index))
    const say = document.createElement('span')
    say.className = 'qt-say'
    shell.append(say)
    if (leaf.dir) say.append(this.dirWord(leaf))
    if (row.kind !== 'prop') {
      // 时间行的字段词就是主语；存量的「只比正文」照实说是正文
      if (row.kind !== 'stamp') {
        const subject = document.createElement('span')
        subject.className = 'qt-subject'
        subject.textContent = t(row.kind === 'ref' && row.path ? 'ui.query.path.scope' : row.kind === 'text' && row.how === undefined ? 'ui.query.kind.text' : ROW_KIND_TEXT[row.kind])
        say.append(subject)
      }
      const [yes, no] = RELATION[row.kind === 'ref' && row.path ? 'is' : row.kind]
      const word = this.wordEl(t(leaf.not ? no : yes), 'not', leaf, () => {
        leaf.not = !leaf.not
      }, t('ui.query.tree.flip'))
      word.setAttribute('aria-pressed', leaf.not ? 'true' : 'false')
      if (leaf.not) word.dataset.on = '1'
      say.append(word)
    } else if (leaf.not && row.op !== 'contains') say.append(this.notWord(leaf))
    switch (row.kind) {
      case 'tag':
        say.append(this.textRowControls(leaf, row))
        say.append(...this.descControls(leaf, row))
        break
      case 'text':
        say.append(this.textRowControls(leaf, row))
        break
      case 'prop':
        say.append(...this.propControls(leaf))
        break
      case 'ref':
        say.append(...this.refRowControls(row))
        break
      case 'is':
        say.append(this.refControls(row))
        break
      case 'asset':
        say.append(
          selectEl(
            // 值域与文案同一份（`ASSET_KINDS`／`assetText`）：加一种身体只改判据
            ASSET_KINDS.map((k) => ({ value: k, label: assetText(k) })),
            row.value,
            (next) => {
              row.value = isAssetKind(next) ? next : 'book'
              this.paint()
            },
            'qt-value',
            'asset',
          ),
        )
        break
      case 'role':
        say.append(
          selectEl(
            // 值域与文案都问同一份（`ROLE_KINDS`／`roleText`）：加一个身份值只改判据，
            // 不在下拉里另抄一张清单——漏抄的表现是「这个值选不出来」
            ROLE_KINDS.map((role) => ({ value: role, label: roleText(role) })),
            row.role,
            (next) => {
              // 未知值不静默落回「日记」：选择器给不出未知值，真给了就是接缝坏了
              row.role = isRoleKind(next) ? next : 'journal'
              this.paint()
            },
            'qt-value',
            'role',
          ),
        )
        break
      case 'children':
        // 无值位：一行就是一条完整条件（「叶子块」＝ 挂「非」），与 role 行同款
        break
      case 'day':
        say.append(...this.dayControls(row))
        break
      case 'stamp':
        say.append(...this.stampControls(row))
        break
      case 'mark':
        // 编辑面不进行内排布——条件行之后由 rowEl 尾部包成独占一行
        break
      case 'link':
        say.append(this.linkControl(row))
        break
    }

    // 套组合只有这一处入口：不用先建空组再往里填，也不用知道能拖。组里的那几条走手柄菜单
    if (parent === this.draft?.root) {
      const pair = buttonEl(t('ui.query.tree.addOr'), 'qt-more', 'pair')
      pair.dataset.tip = t('ui.query.tree.pairOrHint')
      pair.addEventListener('click', () => this.openAdd(pair, (node) => pairTreeNode(this.draft!, leaf, node)))
      shell.append(pair)
    }
    shell.append(this.delEl(leaf, parent, index))
    /**
     * 格式行的编辑面**独占一行**：条件行只留 [方向][种类][×]，按钮条与预览挪到下一行——
     * 行内控件宽窄悬殊时混排会歪，删行钮也会被挤到孤行。
     */
    if (row.kind === 'mark') {
      const wrap = document.createElement('div')
      wrap.className = 'qt-rowwrap'
      wrap.append(el, this.markControls(row))
      return wrap
    }
    return el
  }

  /**
   * 系统预填的派生值只显示人话，不给输入框 —— 用户没有机会敲出 `$self`，
   * 「正文里真的含这几个字」与相对语义在数据层同字节的歧义也就碰不到。
   */
  private selfChip(text: string): HTMLElement {
    const chip = document.createElement('span')
    chip.className = 'qt-chip qt-chip--self'
    chip.dataset.qt = 'value'
    chip.textContent = text
    return chip
  }

  /** `$self` 的人话随主语变（查询宿主／被数的候选块）；两种说法各有一组文案 */
  private selfLabel(kind: 'tag' | 'text' | 'prop' | 'date' | 'block'): string {
    const candidate = this.deps.subject === 'candidate'
    if (kind === 'block' && !candidate && this.deps.selfName) return this.deps.selfName()
    if (kind === 'block') return t(candidate ? 'ui.query.rootBlockCandidate' : 'ui.query.rootBlock')
    if (kind === 'tag') return t(candidate ? 'ui.query.selfTagCandidate' : 'ui.query.selfTag')
    if (kind === 'text') return t(candidate ? 'ui.query.selfTextCandidate' : 'ui.query.selfText')
    if (kind === 'prop') return t(candidate ? 'ui.query.selfPropCandidate' : 'ui.query.selfProp')
    return t(candidate ? 'ui.query.selfDateCandidate' : 'ui.query.selfDate')
  }

  /** 「及下级」：点一下连下级标签一起看。这个标签没有下级就不提 */
  private descControls(leaf: TreeLeaf, row: Extract<TreeRow, { kind: 'tag' }>): HTMLElement[] {
    if (row.value.trim() === '' || row.value === SELF) return []
    const on = row.desc === true
    if (!on && this.deps.tagHasChildren?.(row.value) === false) return []
    const b = this.wordEl(t(on ? 'ui.query.tagDesc' : 'ui.query.tagDescAdd'), 'desc', leaf, () => {
      if (on) delete row.desc
      else row.desc = true
    }, t(on ? 'ui.query.tagDescOff' : 'ui.query.tagDescHint'))
    b.setAttribute('aria-pressed', on ? 'true' : 'false')
    return [b]
  }

  private textRowControls(leaf: TreeLeaf, row: Extract<TreeRow, { kind: 'tag' | 'text' }>): HTMLElement {
    if (row.kind === 'tag') {
      if (row.value === SELF) return this.selfChip(this.selfLabel('tag'))
      // 条件按**标签块 id**存：显示名现解析；解析不到（标签删了）给一句实话，别让查询静默变空集
      const name = row.value === '' ? '' : (this.deps.tagLabel?.(row.value) ?? row.value)
      const label =
        row.value === ''
          ? t('ui.query.pickTag')
          : name === ''
            ? t('ui.query.tagMissing')
            : `#${name}`
      const b = buttonEl(
        label,
        `qt-value qt-chip-btn qt-slot${row.value === '' ? ' qt-placeholder' : ''}${name === '' ? ' qt-missing' : ''}`,
        'value',
      )
      // 已解析的标签值＝正文行内标签进值槽：token 底（配色时换 soft）＋600，
      // 与 `#名` 在正文里的长相同一份；解析不到/占位不染，走缺省 pill。
      if (row.value !== '' && name !== '') {
        b.classList.add('qt-tagval')
        paintTargetColor(b, this.deps.targetColor?.(row.value))
      }
      b.dataset.tip = t('ui.query.pickTagHint')
      b.addEventListener('click', () => {
        this.deps.pickTag?.(row.value, (next) => {
          row.value = next
          this.paint()
        }, b.getBoundingClientRect(), b)
      })
      return b
    }
    // 只有存量形态认 `$self`；「内容含 $self」就是在找这几个字
    if (row.how === undefined && row.value === SELF) return this.selfChip(this.selfLabel('text'))
    return this.wordsEl(leaf, row)
  }

  /**
   * 要找的词：打完一个按空格就成一颗，每颗都得找到。点一颗去掉它，退格去掉最后一颗。
   * 「智能」认拼音和漏字，「精准」只认原字；存量的「只比正文」两颗都不亮，点哪颗就换成哪种。
   */
  private wordsEl(leaf: TreeLeaf, row: Extract<TreeRow, { kind: 'text' }>): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'qt-words'
    const legacy = row.how === undefined
    // 现读：失焦收口只改草稿不重画，这里的按钮随后还会被点到
    const now = (): string[] => (row.how !== undefined ? matchWords(row.value) : row.value === '' ? [] : [row.value])
    const words = now()
    const write = (next: readonly string[], focus = 'value'): void => {
      this.edit(() => {
        row.value = joinMatchWords(next)
        row.how ??= 'smart'
      }, { node: leaf, what: focus })
    }
    const chip = (w: string, i: number): HTMLElement => {
      const b = buttonEl(w, 'qt-value qt-chip-btn qt-slot', 'word')
      b.dataset.tip = t('ui.query.tree.wordDrop')
      b.addEventListener('click', () => write(now().filter((_, k) => k !== i)))
      return b
    }
    wrap.append(...words.map(chip))
    if (legacy && row.value === '') {
      const any = document.createElement('span')
      any.className = 'qt-subject'
      any.textContent = t('ui.query.tree.anyText')
      wrap.append(any)
      return wrap
    }
    const input = document.createElement('input')
    input.className = 'qt-wordbox'
    input.dataset.qt = 'value'
    input.spellcheck = false
    input.autocomplete = 'off'
    input.placeholder = t(words.length === 0 ? 'ui.query.tree.wordFirst' : 'ui.query.tree.wordMore')
    input.setAttribute('aria-label', t('ui.query.tree.wordFirst'))
    if (words.length > 0) input.dataset.more = '1'
    const seal = (): void => {
      const more = matchWords(input.value)
      if (more.length === 0) return
      input.value = ''
      write([...now(), ...more])
    }
    /**
     * 失焦、浮层关闭：打了一半没按空格的词也算数。这里不能重画——失焦往往正是因为在点旁边的
     * 按钮，重画会把那颗按钮换掉（点击落空），还会把焦点从正文抢回来。
     */
    const settle = (): void => {
      const more = matchWords(input.value)
      if (more.length === 0) return
      const had = now()
      input.value = ''
      row.value = joinMatchWords([...had, ...more])
      row.how ??= 'smart'
      input.before(...more.map((w, k) => chip(w, had.length + k)))
      input.dataset.more = '1'
      this.syncRow(input, row)
    }
    input.addEventListener('input', (e) => {
      if (e instanceof InputEvent && e.isComposing) return
      // 引号没关上之前，空格是词的一部分
      if (/\s$/.test(input.value) && (input.value.match(/["“”]/g)?.length ?? 0) % 2 === 0) seal()
    })
    input.addEventListener('change', settle)
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Enter') {
        e.preventDefault()
        seal()
      } else if (e.key === 'Backspace' && input.value === '' && now().length > 0) {
        e.preventDefault()
        write(now().slice(0, -1))
      }
    })
    wrap.append(input)
    const seg = document.createElement('span')
    seg.className = 'qt-how'
    if (row.how === 'smart') seg.dataset.default = '1'
    for (const how of ['smart', 'exact'] as const) {
      const b = buttonEl(t(how === 'smart' ? 'ui.query.how.smart' : 'ui.query.how.exact'), 'qt-word', how)
      b.setAttribute('aria-pressed', row.how === how ? 'true' : 'false')
      b.dataset.tip = t(how === 'smart' ? 'ui.query.how.smartHint' : 'ui.query.how.exactHint')
      b.addEventListener('click', () =>
        this.edit(() => {
          if (row.how === undefined) row.value = joinMatchWords(now())
          row.how = how
        }, { node: leaf, what: how }),
      )
      seg.append(b)
    }
    wrap.append(seg)
    return wrap
  }

  private fieldOption(id: string): FieldOption | undefined {
    return this.deps.fields(this.batchSpec()).find((f) => f.id === id)
  }

  private fieldKind(id: string): PropKind | undefined {
    return this.fieldOption(id)?.kind
  }

  private propControls(leaf: TreeLeaf): HTMLElement[] {
    if (leaf.row.kind !== 'prop') return []
    const row = leaf.row
    const out: HTMLElement[] = []
    const fields = this.deps.fields(this.batchSpec())
    // 覆盖率标在选项上（与分组下拉同一格式）：只对这批结果有意义的栏才值得出现在前面
    const fieldOptions = fields.map((f) => ({
      value: f.id,
      label: withCoverage(f.label, f.count, f.total),
      system: isQueryableSystemProp(f.id),
      ...(f.names !== undefined ? { names: f.names } : {}),
    }))
    if (row.field !== '' && !fields.some((f) => f.id === row.field)) {
      /**
       * 不在下拉里有两种情况，必须分开说：
       *   · **系统槽白名单**（`_date`／`_tags`／`core/created`…）：求值认它 —— 下拉不列是因为
       *     新增条件时不该看到内部 id；这一行由 JSON 或预设而来，如实显示它问的是什么；
       *   · 其余：属性定义真的不在了（删了／拼错了）—— 求值也不认它（一个块都不命中）。
       */
      const sys = isQueryableSystemProp(row.field)
      fieldOptions.push({
        value: row.field,
        label: sys ? (systemQueryFieldLabel(row.field) ?? row.field) : t('ui.query.fieldMissing'),
        system: sys,
      })
    }
    out.push(
      // 句子里只说名字；「几条有」留在挑属性的列表里
      this.fieldSelect(fieldOptions, row.field, fields.find((f) => f.id === row.field)?.label, (next) => {
        row.field = next
        row.value = ''
        this.paint()
      }),
    )
    out.push(
      selectEl(
        opsFor(this.fieldKind(row.field), row.op, systemFieldOf(row.field)).flatMap((op) => [
          { value: op as string, label: t(OP_TEXT[op]) },
          ...(op === 'contains' ? [{ value: 'without', label: t('ui.query.op.without') }] : []),
        ]),
        leaf.not && row.op === 'contains' ? 'without' : row.op,
        (next) => {
          if (row.op === 'contains') leaf.not = false
          if (next === 'without') leaf.not = true
          row.op = next === 'without' ? 'contains' : (next as DraftOp)
          if (row.op === 'exists' || row.op === 'empty') row.value = row.value === 'false' ? 'false' : 'true'
          else if (row.value === 'true' || row.value === 'false') row.value = ''
          this.paint()
        },
        'qt-op',
        'op',
      ),
    )
    out.push(this.valueControl(leaf, row))
    return out
  }

  /**
   * 字段下拉分两节：**属性**（用户自己配的定义块，按覆盖率排）／**系统**（块类型、
   * 别名、日记日期这些块自带的槽，固定殿后）。排序判据（系统槽不参与覆盖率排序）
   * 已经是这么划的，这里只是把边界**画出来**——「属性」这个词留给用户配的东西，
   * 系统问法不借它的名字。节空了就不画标头。
   */
  private fieldSelect(
    options: readonly { value: string; label: string; system: boolean; names?: readonly string[] }[],
    current: string,
    name: string | undefined,
    onChange: (next: string) => void,
  ): HTMLButtonElement {
    const btn = dirPickButton({
      className: 'qt-field ui-bare',
      label: name ?? options.find((o) => o.value === current)?.label ?? current,
      onOpen: (trigger) => {
        // paint() 会整行重画（旧按钮被摘）：先记位序，挑完把焦点送回同位序的新按钮
        const idx = [...this.box.querySelectorAll('[data-qt="field"]')].indexOf(btn)
        this.deps.openDirMenu({
          trigger,
          current,
          options: options.map((o) => ({
            id: o.value,
            label: o.label,
            ...(o.names !== undefined ? { names: o.names } : {}),
            group: o.system ? 'dir/2-system' : 'dir/1-props',
          })),
          onPick: (next) => {
            onChange(next)
            const again = this.box.querySelectorAll('[data-qt="field"]')[idx]
            if (again instanceof HTMLElement) again.focus({ preventScroll: true })
          },
        })
      },
    })
    btn.dataset.qt = 'field'
    return btn
  }

  private valueControl(leaf: TreeLeaf, row: Extract<TreeRow, { kind: 'prop' }>): HTMLElement {
    // `{prop:{eq:'$self'}}` 是「取所在块同一栏的值」，系统预填；显示成一句人话，不给输入框
    if (row.value === SELF) return this.selfChip(this.selfLabel('prop'))
    if (row.op === 'exists' || row.op === 'empty') {
      const sel = selectEl(
        [
          { value: 'true', label: t('ui.query.builder.yes') },
          { value: 'false', label: t('ui.query.builder.no') },
        ],
        row.value === 'false' ? 'false' : 'true',
        (next) => {
          row.value = next
          this.syncRow(sel, row)
        },
        'qt-value',
        'value',
      )
      return sel
    }
    const kind = this.fieldKind(row.field)
    if (kind === 'checkbox' && row.op === 'eq') {
      if (row.value !== 'true' && row.value !== 'false') row.value = 'true'
      const b = buttonEl(t(row.value === 'true' ? 'ui.query.builder.yes' : 'ui.query.builder.no'), 'qt-value qt-chip-btn qt-slot', 'value')
      b.addEventListener('click', () =>
        this.edit(() => {
          row.value = row.value === 'true' ? 'false' : 'true'
        }, { node: leaf, what: 'value' }),
      )
      return b
    }
    if (kind === 'select') {
      const options = this.deps.choices?.(row.field) ?? []
      const current = row.value
      const field = this.fieldOption(row.field)
      // 值域开放（`_lang`）：未知写法是合法数据，照原文显示；闭合值域才说「已删除」
      const missingLabel = field?.open === true ? current : t('ui.query.choiceDeleted')
      const labelOfValue = (v: string): string =>
        v === '' ? t('ui.query.builder.noValue') : (options.find((c) => c.id === v)?.label ?? missingLabel)
      const btn = dirPickButton({
        className: 'qt-value ui-bare',
        label: labelOfValue(current),
        onOpen: (trigger) => {
          this.deps.openDirMenu({
            trigger,
            current,
            options: [
              { id: '', label: t('ui.query.builder.noValue') },
              ...(current !== '' && !options.some((c) => c.id === current)
                ? [{ id: current, label: missingLabel }]
                : []),
              ...options.map((c) => ({ id: c.id, label: c.label, ...(c.names !== undefined ? { names: c.names } : {}) })),
            ],
            onPick: (next) => {
              row.value = next
              this.syncRow(btn, row)
              setDirPickLabel(btn, labelOfValue(next))
              this.commit()
            },
          })
        },
      })
      btn.dataset.qt = 'value'
      return btn
    }
    if (kind === 'date') {
      if (row.value !== '' && !isJournalDate(row.value)) return this.relativeInput(row)
      const input = document.createElement('input')
      input.type = 'date'
      input.className = 'qt-value'
      input.dataset.qt = 'value'
      input.value = row.value
      input.addEventListener('input', () => {
        row.value = input.value
        this.syncRow(input, row)
      })
      return input
    }
    if (kind === 'ref') {
      const b = this.refButton(row.value, (id) => {
        row.value = id
        this.paint()
      })
      return b
    }
    const input = document.createElement('input')
    input.className = 'qt-value ui-input'
    input.dataset.qt = 'value'
    if (kind === 'number') {
      input.type = 'number'
      input.inputMode = 'decimal'
    }
    input.value = row.value
    input.addEventListener('input', () => {
      row.value = input.value
      this.syncRow(input, row)
    })
    return input
  }

  /** 非日期的日期字面量：原样显示，给一个「相对」标记；裸哨兵已改走 `selfChip` */
  private relativeInput(row: Extract<TreeRow, { kind: 'prop' }>): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'qt-inline'
    const input = document.createElement('input')
    input.className = 'qt-value ui-input'
    input.dataset.qt = 'value'
    input.dataset.qtRelative = '1'
    input.value = row.value
    input.addEventListener('input', () => {
      row.value = input.value
      this.syncRow(input, row)
    })
    const chip = document.createElement('span')
    chip.className = 'qt-chip'
    chip.textContent = t('ui.query.tree.relative')
    wrap.append(input, chip)
    return wrap
  }

  private refControls(row: Extract<TreeRow, { kind: 'ref' | 'is' }>): HTMLElement {
    if (row.kind === 'is') {
      return this.refButton(row.target, (id) => {
        row.target = id
        this.paint()
      })
    }
    return this.refButton(row.target, (id) => {
      row.target = id
      this.paint()
    })
  }

  /**
   * 引用行：kind 收窄一格 ＋ 目标值位。
   *
   * **空目标 ＝ 不限目标**（「有引用即可」）——那是一条完整的条件，不是没填完；
   * 点选块收窄成「只认引用它的块」。kind 缺省三类全算（与求值同一口径）。
   */
  private refRowControls(row: Extract<TreeRow, { kind: 'ref' }>): HTMLElement[] {
    const out: HTMLElement[] = []
    const kinds = row.kinds
    const single = kinds !== undefined && kinds.length === 1 ? kinds[0]! : ''
    const allTags = this.deps.allTags?.()
    const knownNonTagTarget = row.target !== '' && row.target !== SELF && allTags !== undefined && !allTags.some((tag) => tag.id === row.target)
    const options: { value: string; label: string }[] = [
      { value: '', label: t('ui.query.refkind.all') },
      { value: 'inline', label: t('ui.query.refkind.inline') },
      { value: 'property', label: t('ui.query.refkind.property') },
      // 行内标签＝正文 `#名` 指名标签块（tagMention 边）：与归属 `{tag}` 是两问，
      // 引用行里选它读作「正文里写了 #这个标签」
      { value: 'tagMention', label: t('ui.query.refkind.tagMention') },
      { value: 'cites', label: t('ui.query.refkind.cites') },
      ...Object.keys(RELATION_PATHS).filter((p) => !isTagPath(p)).map((p) => ({ value: p, label: t(`ui.query.path.${p}` as MsgId),
        group: t('ui.query.path.label'), disabled: row.target === '' })),
      ...Object.keys(TAG_PATHS).map((p, i) => ({
        value: p,
        label: t(`ui.query.path.${p}` as MsgId),
        group: t(i < 5 ? 'ui.query.path.tagGroup' : i < 10 ? 'ui.query.path.pagesGroup' : 'ui.query.path.backlinksGroup'),
        disabled: row.target === '' || knownNonTagTarget,
      })),
    ]
    // 收窄到多个 kind 的形状（手工 JSON 来的）如实显示；换到任何一格都会重写成单值
    if (kinds !== undefined && single === '') {
      options.push({ value: 'multi', label: kinds.map((k) => t(`ui.query.refkind.${k}` as MsgId)).join('／') })
    }
    const kind = selectEl(options, row.path ?? (kinds === undefined ? '' : single === '' ? 'multi' : single), (next) => {
      if (isRelationPath(next)) { row.path = next; delete row.kinds }
      else {
        delete row.path
        if (next === '' || next === 'multi') delete row.kinds
        else row.kinds = [next as RefKind]
      }
      this.paint()
    }, 'qt-refkind', 'refkind')
    if (row.target === '' && kinds === undefined && !row.path) kind.dataset.default = '1'
    kind.setAttribute('aria-label', t('ui.query.path.label'))
    if (row.target === '') kind.dataset.tip = t('ui.query.path.pick')
    else if (knownNonTagTarget && row.path && isTagPath(row.path)) kind.dataset.tip = t('ui.query.path.tagTarget')
    out.push(kind)
    const label =
      row.target === ''
        ? t(row.path ? 'ui.query.path.pick' : 'ui.query.tree.refAny')
        : row.target === SELF
          ? this.selfLabel('block')
          : (this.deps.refLabel?.(row.target) ?? row.target)
    const b = buttonEl(label, `qt-value qt-ref qt-slot${row.target === '' ? ' qt-placeholder' : ''}`, 'ref')
    // 已填块值与标签值槽同一待遇（pill 底＋身份色字）——同是「指向一块」，
    // 不该一支有底一支透明；括号语法不借：种类词（引用/这一块）已在句首说了。
    if (row.target !== '' && row.target !== SELF) {
      b.classList.add('qt-chip-btn')
      paintTargetColor(b, this.deps.targetColor?.(row.target))
    }
    if (!this.deps.pickRef && row.target !== '') {
      b.disabled = true
      b.dataset.tip = t('ui.query.noBlockPicker')
    } else {
      if (row.target === '') b.dataset.tip = t('ui.query.tree.refAnyHint')
      b.addEventListener('click', () => {
        this.deps.pickRef?.(
          this.deps.owner,
          '',
          row.target,
          (id) => {
            row.target = id
            this.paint()
          },
          b.getBoundingClientRect(),
          b,
          { rootBlock: true },
        )
      })
    }
    if (row.path) out.unshift(b)
    else out.push(b)
    return out
  }

  /** 格式行：词汇表组件（按钮 ＋ 色轴 ＋ 预览）；空 marks ＝ 还没选，行未完成 */
  private markControls(row: Extract<TreeRow, { kind: 'mark' }>): HTMLElement {
    const picker = markPicker({
      marks: () => row.value,
      onChange: (next) => {
        row.value = next
        this.syncRow(picker, row)
        this.commit()
      },
    })
    return picker
  }

  /** 外链行：空 ＝「有外链即可」（完整条件）；填了比 contains */
  private linkControl(row: Extract<TreeRow, { kind: 'link' }>): HTMLElement {
    const input = document.createElement('input')
    input.className = 'qt-value ui-input qt-slot'
    input.dataset.qt = 'value'
    input.placeholder = t('ui.query.link.any')
    input.value = row.url
    input.addEventListener('input', () => {
      row.url = input.value
      this.syncRow(input, row)
    })
    return input
  }

  /**
   * 块值位统一走选择器：「所在块」是候选里的一块，不是一枚独立的魔法按钮。
   * 也**不退成手输 id** —— 那正是让用户去写 `$self` 的口子；没有选择器就明说不可选。
   */
  private refButton(current: string, onPick: (id: string) => void): HTMLElement {
    const label =
      current === ''
        ? t('ui.query.tree.pickBlock')
        : current === SELF
          ? this.selfLabel('block')
          : (this.deps.refLabel?.(current) ?? current)
    const b = buttonEl(label, `qt-value qt-ref qt-slot${current === '' ? ' qt-placeholder' : ''}`, 'ref')
    if (current !== '' && current !== SELF) {
      b.classList.add('qt-chip-btn')
      paintTargetColor(b, this.deps.targetColor?.(current))
    }
    if (!this.deps.pickRef) {
      b.disabled = true
      b.dataset.tip = t('ui.query.noBlockPicker')
      return b
    }
    b.addEventListener('click', () => {
      this.deps.pickRef?.(this.deps.owner, '', current, onPick, b.getBoundingClientRect(), b, { rootBlock: true })
    })
    return b
  }

  /**
   * 「某一天」行：**一个模式词 ＋ 一个值控件**（方向已上收到 `dirEl`）。
   *
   * 三态：固定日期（`{all:[role,_date]}`）／相对（`{today:{offset}}`，存表达式）／
   * 与所在块同一天（`eq:'$self'`）。它们是同一件事的三种问法，收进一个模式词。
   */
  private dayControls(row: Extract<TreeRow, { kind: 'day' }>): HTMLElement[] {
    const mode = this.dayModeOf(row)
    const sel = selectEl(
      [
        { value: 'abs', label: t('ui.query.pathMode.day') },
        { value: 'rel', label: t('ui.query.pathMode.today') },
        { value: 'host', label: t('ui.query.pathMode.host') },
      ],
      mode,
      (next) => {
        if (next === 'rel') {
          row.date = ''
          row.rel = row.rel ?? 0
        } else if (next === 'host') {
          row.rel = undefined
          row.date = SELF
        } else {
          row.rel = undefined
          if (row.date === SELF || !isJournalDate(row.date)) row.date = ''
        }
        this.paint()
      },
      'qt-day-mode',
      'day-mode',
    )
    return [sel, this.dayValue(row, mode)]
  }

  /**
   * **时间范围**那一行：字段（创建／修改）＋ 问法（就在这一天／从这天起／早于这一天）＋ 日期。
   *
   * 值存绝对毫秒（本地日零点），「就在这一天」展开成「当天零点 ≤ t < 次日零点」两条——
   * 与「某一天」预设同一种做法：一行可以拼成不止一个节点，但字节是确定的。
   */
  private stampControls(row: Extract<TreeRow, { kind: 'stamp' }>): HTMLElement[] {
    const field = selectEl(
      [
        { value: ENGINE_CREATED, label: t('ui.query.stamp.created') },
        { value: ENGINE_MODIFIED, label: t('ui.query.stamp.modified') },
      ],
      row.field,
      (next) => {
        row.field = next === ENGINE_MODIFIED ? 'core/modified' : 'core/created'
        this.syncApply()
      },
      'qt-stamp-field',
      'stamp-field',
    )
    const op = selectEl(
      [
        { value: 'on', label: t('ui.query.stamp.on') },
        { value: 'after', label: t('ui.query.stamp.after') },
        { value: 'before', label: t('ui.query.stamp.before') },
        { value: 'recent', label: t('ui.query.stamp.recentWord') },
      ],
      row.op,
      (next) => {
        row.op = next === 'after' ? 'after' : next === 'before' ? 'before' : next === 'recent' ? 'recent' : 'on'
        if (row.op === 'recent' && (row.days === undefined || row.days <= 0)) row.days = 7
        this.paint()
      },
      'qt-stamp-op',
      'stamp-op',
    )
    // 「最近 N 天」存**表达式**（`{rel:{days}}`），值位是天数不是日期——写死日期隔天就说谎
    if (row.op === 'recent') {
      const days = document.createElement('input')
      days.type = 'number'
      days.min = '1'
      days.className = 'qt-value ui-input qt-slot'
      days.dataset.qt = 'value'
      days.value = String(row.days ?? 7)
      days.addEventListener('input', () => {
        const n = Number(days.value)
        row.days = Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined
        this.syncRow(days, row)
      })
      const unit = document.createElement('span')
      unit.className = 'qt-chip'
      unit.textContent = t('ui.query.stamp.recentUnit')
      return [field, op, days, unit]
    }
    const date = document.createElement('input')
    date.type = 'date'
    date.className = 'qt-value ui-input qt-slot'
    date.dataset.qt = 'value'
    date.value = row.date
    date.addEventListener('input', () => {
      row.date = date.value
      this.syncRow(date, row)
    })
    return [field, op, date]
  }

  private dayModeOf(row: Extract<TreeRow, { kind: 'day' }>): 'abs' | 'rel' | 'host' {
    if (row.date === SELF) return 'host'
    return row.rel !== undefined ? 'rel' : 'abs'
  }

  private dayValue(row: Extract<TreeRow, { kind: 'day' }>, mode: 'abs' | 'rel' | 'host'): HTMLElement {
    // 「这一天」用所在块的日期：`eq:SELF` 是既有形状，显示成一句人话，不给输入框
    if (mode === 'host') return this.selfChip(this.selfLabel('date'))
    if (mode === 'rel') {
      const wrap = document.createElement('span')
      wrap.className = 'qt-inline'
      const input = document.createElement('input')
      input.type = 'number'
      input.step = '1'
      input.className = 'qt-value ui-input qt-slot'
      input.dataset.qt = 'value'
      input.value = String(row.rel ?? 0)
      input.addEventListener('input', () => {
        const n = Number(input.value)
        if (input.value.trim() !== '' && Number.isFinite(n)) row.rel = Math.trunc(n)
        this.syncRow(input, row)
      })
      const chip = document.createElement('span')
      chip.className = 'qt-chip'
      chip.textContent = t('ui.query.tree.relative')
      wrap.append(input, chip)
      return wrap
    }
    const input = document.createElement('input')
    input.type = row.date !== '' && !isJournalDate(row.date) ? 'text' : 'date'
    input.className = 'qt-value ui-input qt-slot'
    input.dataset.qt = 'value'
    input.value = row.date
    input.addEventListener('input', () => {
      row.date = input.value
      this.syncRow(input, row)
    })
    return input
  }
}

/** 树的收缩态 chip 文案（`条件 · N 条`）；拆不动的形状给一句「复合条件」 */
export function treeSummary(spec: QuerySpec): string {
  const draft = treeOfSpec(spec)
  if (!draft) return t('ui.query.builder.complex')
  return t('ui.query.tree.summary', { count: treeLeafCount(draft.root) })
}
