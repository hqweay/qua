/**
 * **添加属性的草稿行**：own（这一块自己的值）与 declared（字段声明）两个入口共用一份形状。
 *
 * 差异只有四处（槽 / 外层类名 / 两条按钮文案 / 两个回调），所以收成一份：
 * 创建是主路径（名字＋类型，Enter 提交），浏览已有定义收在次级开关后面——
 * 分两份写就会出现「一个表单 Enter 能用、另一个不能」。
 *
 * 开合状态住在装配层（`PropsDraftState`）而不是 DOM 上：宿主会随焦点变化整卡重建，
 * 状态写在 DOM 上一次重建就被拔掉；两个入口共用一个槽位（`formOpen`），
 * 同时开着会让「点了哪个」变得不可知。谁重建谁照着摆。
 *
 * ⚠️ **同名不是错**：输入已有同名同 kind 时，两个动作同时可见——
 *    复用（默认，误复用可无损改回）与新建同名属性（另一个 `propId`，各自有值）。
 */
import type { Block, FieldRow, PropKind } from '../../core/index.ts'
import {
  PROP_KINDS,
  declaredFieldIds,
  displayNameOf,
  exclusiveTagOf,
  formatOf,
  hasList,
  normalizeAlias,
  propKindOf,
  propLabel,
} from '../../core/index.ts'
import type { PropCreateMode } from '../../core/infra/ports.ts'
import { t } from '../../core/infra/msg.ts'
import { plainText } from '../../core/model/runs.ts'
import { renderIcon } from '../../view/icons.ts'
import { onCommitKeys } from './keys.ts'

/**
 * 下拉里「这条属性装什么」的目录名：`text` 的格式轴给一等名（链接／邮箱／电话），
 * 其余按 kind。用户按内容类型认一条属性（「主页 · 链接」），不按 kind/format 的分界认。
 */
function defCatalogLabel(def: Block): string {
  const kind = propKindOf(def)
  if (kind === 'text') {
    const f = formatOf(def)
    if (f === 'url' || f === 'email' || f === 'phone') return t(`ui.props.format.${f}`)
  }
  return t(`ui.props.kind.${kind}`)
}

/**
 * 两个添加入口共用的草稿行状态（住装配层，跨宿主重建保留）。
 *
 * `formOpen` 不能是一个布尔：own 写 `_ownProps`、declared 写 `_fieldDefs`，
 * 两个入口写的是两个槽，同时开着会让「点了哪个」变得不可知——打开一个就关掉另一个。
 */
export class PropsDraftState {
  /** 哪个添加表单开着：`own`（这一块自己的值）／`declared`（标签属性／字段声明）／`null` */
  formOpen: 'own' | 'declared' | null = null
  /**
   * 「这一次打开草稿行才聚焦」的旗：添加入口点下时置位，草稿行构造时消费
   * （聚焦＋滚进视口），别的路径触发的重画不许抢焦点。
   */
  draftFocusPending = false
  /**
   * 草稿行次级「浏览已有定义」的开合。**跨重建保留**：开合若只写在 DOM 上，
   * 一次重建就把展开的下拉收回去（用户刚点到一半）；与 `formOpen` 同一待遇。
   */
  browseOpen = false
  /**
   * 标签页新建的**归属**：默认仅本标签（专属定义的家在标签页），切到全局则复用/新建
   * 全局定义。块自己的添加入口不读这一格。
   */
  ownerMode: 'private' | 'global' = 'private'
}

/**
 * 两个入口共用的开合：打开一个槽就关掉另一个（同一个槽位），
 * 只有「这一次打开」才置焦点旗（别的路径触发的重画不许抢焦点）。
 */
export function toggleDraftForm(draft: PropsDraftState, slot: 'own' | 'declared'): void {
  const opening = draft.formOpen !== slot
  draft.formOpen = opening ? slot : null
  draft.draftFocusPending = opening
}

/** 草稿行需要的**最小能力**：复用下拉的候选与本块的现状（值行／标签／声明） */
export interface PropsAddFormDeps {
  /** 森林里全部定义（「浏览已有定义」的候选） */
  defs: () => Block[]
  /** 本块现有的值行（own 槽去重） */
  rows: (b: Block) => FieldRow[]
  /** 这块带着哪些标签（own 槽 picker 的「本标签」分组用） */
  tags: (b: Block) => Block[]
  /** `propId → 声明它的标签`（picker 的「本标签／未声明／其他标签」分组用） */
  fieldDeclarations: () => ReadonlyMap<string, readonly Block[]>
  /** 标签显示名（专属属性组的「仅 #X」与悬空 owner 文案用） */
  tagName: (id: string) => string
  /** 拒绝/提示（空名字） */
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

/** 这个表单写哪个槽：own ＝ `_ownProps`，declared ＝ `_fieldDefs` */
export interface PropsAddFormSlot {
  slot: 'own' | 'declared'
  className: string
  pick: string
  use: string
  onUse: (propId: string) => void
  /** `ownerTagId` 有值 ⇒ 新建标签专属定义（只有声明槽、标签页会给） */
  onCreate: (label: string, kind: PropKind, mode?: PropCreateMode, format?: string, ownerTagId?: string) => void
  /** 复制另一标签的专属定义为本标签专属（只有标签页声明槽给；块自己的槽不给） */
  onCopyExclusive?: (defId: string) => void
  /** 把另一标签的专属定义提升为全局（同上，只有标签页声明槽给） */
  onPromote?: (defId: string) => void
}

/**
 * 草稿行本体。`draft` 由宿主注入（own 与 declared 共用同一个槽位）；
 * `onClose` 是「关掉之后谁重画」——写完谁重画由 ctx 带，表单不自画。
 */
export function buildAddForm(
  target: Block,
  labels: ReadonlyMap<string, string>,
  opts: PropsAddFormSlot,
  deps: PropsAddFormDeps,
  draft: PropsDraftState,
  onClose: () => void,
): HTMLElement {
  const closeForm = (): void => {
    draft.formOpen = null
    draft.browseOpen = false
    onClose()
  }

  const form = document.createElement('form')
  form.className = opts.className
  form.addEventListener('submit', (e) => e.preventDefault())

  const pick = document.createElement('select')
  pick.className = 'prop-input props-pick'
  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = opts.pick
  pick.appendChild(placeholder)
  /**
   * **每个表单只按自己写的那个槽去重，两个槽互不占位。**
   *
   *   · `own` 写 `_ownProps`：已经在本块的行里（`fieldRows`，含标签声明来的行）就不可再加；
   *   · `declared` 写 `_fieldDefs`：只有已经声明过才不可再加。
   *
   * 所以：
   *   · 标签把 P 声明给成员后，标签自己**仍可以**有一条 P 的值（声明不占值槽）；
   *   · 本块已经有 P 的值/行，也**仍可以**把 P 声明给成员（值不让声明失效）。
   *
   * 曾经两个表单共用一套 `used = rows ∪ declared`：两个方向互相挡住，用户报的就是这个。
   * 这些项**留在列表里但不可选**，而不是从列表里删掉：小库的下拉会变空，
   * 用户分不清「库里没有这条属性」与「本块已经有了」。
   */
  const defs = deps.defs()
  const declarations = deps.fieldDeclarations()
  const rows = new Set(deps.rows(target).map((r) => r.propId))
  const declared = hasList(target, 'page') || hasList(target, 'tag') ? new Set(declaredFieldIds(target)) : new Set<string>()

  /**
   * picker 分组：**本标签 / 全局 / 其他标签专属**。
   *
   *   · 本标签：被本块（或其标签）声明，或专属 owner ∈ 本块的标签集；
   *   · 全局：缺省 `_exclusiveTo`，且未被本标签声明（平铺可选）；
   *   · 其他标签专属：`_exclusiveTo` ∉ 本块的标签集。**不可选**，默认折叠在
   *     select 下方的只读面板里——折叠不是隐藏：组头带计数，展开后能看见
   *     「库里有这些属性，只是不归当前标签用」。
   *
   * 专属定义不参与「未声明」这一档：未声明的全局定义与已声明给别人的全局定义
   * 都是「任何标签可以声明」的，同属全局；区别只由 mark 提示。
   */
  const ownTags =
    opts.slot === 'declared' ? (hasList(target, 'page') || hasList(target, 'tag') ? [target] : []) : [...deps.tags(target)]
  const ownIds = new Set(ownTags.map((tag) => tag.id))
  const groupOf = (def: Block): 0 | 1 | 2 => {
    const owner = exclusiveTagOf(def)
    if (owner !== undefined) return ownIds.has(owner) ? 0 : 2
    const declaring = declarations.get(def.id) ?? []
    return declaring.some((tag) => ownIds.has(tag.id)) ? 0 : 1
  }
  const groupLabels = [t('ui.props.groupOwn'), t('ui.props.groupGlobal')]
  const groups: HTMLOptGroupElement[] = groupLabels.map((label) => {
    const g = document.createElement('optgroup')
    g.label = label
    return g
  })
  const shownOf = (def: Block): string => labels.get(def.id) ?? (plainText(def.content).trim() || def.id)
  const otherExclusive = defs.filter((def) => groupOf(def) === 2)

  for (const def of defs) {
    if (groupOf(def) === 2) continue
    let mark = ''
    let disabled = false
    if (opts.slot === 'own') {
      if (rows.has(def.id)) {
        mark = t('ui.props.alreadyOn')
        disabled = true
      } else if (declared.has(def.id)) {
        // 已经声明给成员，但自己的值槽还空着：这一条**可选中**（只是标出来由）
        mark = t(hasList(target, 'tag') ? 'ui.props.isTagProp' : 'ui.props.isFieldDecl')
      }
    } else if (declared.has(def.id)) {
      mark = t('ui.props.declaredOn')
      disabled = true
    }
    const o = document.createElement('option')
    o.value = def.id
    o.textContent = `${shownOf(def)} · ${defCatalogLabel(def)}${mark ? `（${mark}）` : ''}`
    o.disabled = disabled
    groups[groupOf(def)]!.appendChild(o)
  }
  for (const g of groups) if (g.childElementCount > 0) pick.appendChild(g)

  const pickBtn = document.createElement('button')
  pickBtn.type = 'button'
  pickBtn.className = 'props-use ui-btn'
  pickBtn.textContent = opts.use
  pickBtn.addEventListener('click', () => {
    if (!pick.value) return
    opts.onUse(pick.value)
    closeForm()
  })

  const label = document.createElement('input')
  label.className = 'prop-input'
  label.placeholder = t('ui.props.newLabel')
  /**
   * **新建的「装什么」目录：kind 闭集 ＋ `text` 格式轴的一等入口。**
   *
   * `url`/`email`/`phone` 不是 kind（kind 按**值的存储形状**分，都是字符串），
   * 但用户按内容类型想——「我要一条链接」，不是「我要一个 text 再去配置里补格式」。
   * 所以目录层给它们一等名，落盘仍是 `text + _format`（模型不动）；
   * 「纯文本」就是 kind 的 text 本名，不带格式。
   */
  const kindOptions: { value: string; kind: PropKind; format?: 'url' | 'email' | 'phone' }[] = []
  for (const k of PROP_KINDS) {
    kindOptions.push({ value: k, kind: k })
    if (k === 'text')
      for (const f of ['url', 'email', 'phone'] as const) kindOptions.push({ value: `text:${f}`, kind: 'text', format: f })
  }
  const kind = document.createElement('select')
  kind.className = 'prop-input'
  for (const opt of kindOptions) {
    const o = document.createElement('option')
    o.value = opt.value
    o.textContent = opt.format ? t(`ui.props.format.${opt.format}`) : t(`ui.props.kind.${opt.kind}`)
    kind.appendChild(o)
  }

  /** 下拉此刻选中的那条目录项（kind ＋ 可选格式） */
  const pickedOf = (): { kind: PropKind; format?: string } => {
    const opt = kindOptions.find((x) => x.value === kind.value) ?? kindOptions[0]!
    return opt.format ? { kind: opt.kind, format: opt.format } : { kind: opt.kind }
  }

  /** 标签页的声明槽才有归属选择；块自己的添加不建专属（专属的家是标签页）。 */
  const tagOwner = opts.slot === 'declared' && hasList(target, 'tag') ? target : undefined
  const ownerOfNew = (): string | undefined =>
    tagOwner && draft.ownerMode === 'private' ? tagOwner.id : undefined
  /** 同一个名字能不能当复用候选：按归属与块自己的标签集过滤（专属不跨归属复用）。 */
  const sameScope = (def: Block): boolean => {
    const owner = exclusiveTagOf(def)
    if (tagOwner) return owner === ownerOfNew()
    return owner === undefined || ownIds.has(owner)
  }

  /**
   * **AO4：同一个名字可以有两个 `propId`。**
   *
   * 默认复用（错了好改），但「新建同名属性」也必须当下可见 ——
   * 藏进对话框的那一下会被当成「复用失败」，而用户真正要的是另一个定义。
   * 匹配按 **kind ＋ 有效格式**：声明的格式不同就是两条属性（链接 ≠ 纯文本）——
   * 复用一条纯文本定义会让「要链接」静默丢格式。
   */
  const matchNow = (): Block | undefined => {
    const name = normalizeAlias(label.value.trim())
    if (name === '') return undefined
    const picked = pickedOf()
    return defs.find((d) => {
      if (!sameScope(d)) return false
      if (propKindOf(d) !== picked.kind || normalizeAlias(propLabel(d)) !== name) return false
      const defFormat = picked.kind === 'text' ? (formatOf(d) ?? 'plain') : undefined
      return defFormat === (picked.format ?? (picked.kind === 'text' ? 'plain' : undefined))
    })
  }
  /** 同名同 kind 但只命中**别的标签的专属**：AO4 给一句「为什么不能复用」。 */
  const otherExclusiveMatch = (): Block | undefined => {
    const name = normalizeAlias(label.value.trim())
    if (name === '' || !tagOwner) return undefined
    const picked = pickedOf()
    return otherExclusive.find((d) => {
      if (normalizeAlias(propLabel(d)) !== name || propKindOf(d) !== picked.kind) return false
      const defFormat = picked.kind === 'text' ? (formatOf(d) ?? 'plain') : undefined
      return defFormat === (picked.format ?? (picked.kind === 'text' ? 'plain' : undefined))
    })
  }
  const ao4 = document.createElement('div')
  ao4.className = 'props-ao4'
  ao4.hidden = true
  ao4.dataset.ao4 = '1'
  const reuse = document.createElement('button')
  reuse.type = 'button'
  reuse.className = 'props-reuse'
  reuse.dataset.ao4Reuse = '1'
  const fresh = document.createElement('button')
  fresh.type = 'button'
  fresh.className = 'props-create-new'
  fresh.dataset.ao4New = '1'
  fresh.textContent = t('ui.props.createSameName')
  const exclusiveHint = document.createElement('div')
  exclusiveHint.className = 'props-exclusive-hint'
  exclusiveHint.dataset.exclusiveHint = '1'
  exclusiveHint.hidden = true
  ao4.append(reuse, fresh)

  const commit = (mode: 'auto' | 'new'): void => {
    const name = label.value.trim()
    if (name === '') {
      deps.toast(t('ui.props.needLabel'), 'warn')
      return
    }
    const picked = pickedOf()
    const match = matchNow()
    opts.onCreate(
      name,
      picked.kind,
      mode === 'new' ? 'new' : match ? 'reuse' : undefined,
      picked.format,
      ownerOfNew(),
    )
    closeForm()
  }

  const create = document.createElement('button')
  create.type = 'submit'
  create.className = 'props-create ui-btn'
  create.textContent = t('ui.props.create')
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    commit('auto')
  })
  const kindRow = document.createElement('div')
  kindRow.className = 'props-kind-row'
  kindRow.append(kind, create)

  /** 名字/类型/归属一变就重算：有可复用同 scope 定义 ⇒ 两个动作；只命中别人专属 ⇒ 一句提示。 */
  const syncAo4 = (): void => {
    const match = matchNow()
    const other = otherExclusiveMatch()
    if (!match) {
      ao4.hidden = true
      create.hidden = false
      exclusiveHint.hidden = !other
      if (other) {
        const owner = exclusiveTagOf(other)!
        exclusiveHint.replaceChildren()
        const text = document.createElement('span')
        text.textContent = t('ui.props.exclusiveHint', {
          label: plainText(other.content).trim() || other.id,
          tag: deps.tagName(owner),
        })
        exclusiveHint.appendChild(text)
        if (tagOwner && opts.onCopyExclusive) {
          const copy = document.createElement('button')
          copy.type = 'button'
          copy.className = 'props-exclusive-copy'
          copy.textContent = t('ui.props.copyExclusive')
          copy.addEventListener('click', () => {
            opts.onCopyExclusive!(other.id)
            closeForm()
          })
          exclusiveHint.appendChild(copy)
        }
      }
      return
    }
    exclusiveHint.hidden = true
    const declaring = declarations.get(match.id) ?? []
    const source = declaring.length > 0 ? declaring.map((tag) => `#${displayNameOf(tag)}`).join('、') : t('ui.props.own')
    reuse.textContent = t('ui.props.reuseNamed', { label: shownOf(match), source })
    ao4.hidden = false
    create.hidden = true
  }
  reuse.addEventListener('click', () => commit('auto'))
  fresh.addEventListener('click', () => commit('new'))
  label.addEventListener('input', syncAo4)
  kind.addEventListener('change', syncAo4)
  onCommitKeys(label, { commit: () => commit('auto') })

  /**
   * **归属**：标签页新建默认「仅本标签」。切到全局就只复用/新建全局定义；
   * 专属定义要跨标签复用，入口是提升为全局，不是在这里猜。
   */
  const ownerRow = document.createElement('div')
  ownerRow.className = 'props-owner-row'
  if (tagOwner) {
    const ownerLabel = document.createElement('span')
    ownerLabel.className = 'props-owner-label'
    ownerLabel.textContent = t('ui.props.scope.label')
    const ownerInfo = document.createElement('span')
    ownerInfo.className = 'props-owner-info'
    ownerInfo.dataset.tip = t('ui.props.scope.hint')
    ownerInfo.setAttribute('aria-label', t('ui.props.scope.hint'))
    ownerInfo.tabIndex = 0
    renderIcon(ownerInfo, 'lucide:info', 'info', 'sm')
    ownerRow.append(ownerLabel, ownerInfo)
    for (const mode of ['private', 'global'] as const) {
      const opt = document.createElement('label')
      opt.className = 'props-owner-opt'
      const radio = document.createElement('input')
      radio.type = 'radio'
      radio.name = 'props-owner-mode'
      radio.value = mode
      radio.checked = draft.ownerMode === mode
      radio.dataset.ownerMode = mode
      radio.addEventListener('change', () => {
        if (!radio.checked) return
        draft.ownerMode = mode
        syncAo4()
      })
      const text = document.createElement('span')
      text.textContent = t(`ui.props.scope.${mode}`)
      opt.append(radio, text)
      ownerRow.appendChild(opt)
    }
  }

  // 新建组整块占一行：名字、归属、类型＋提交是创建的主路径，草稿行常开这一形态
  const newGroup = document.createElement('div')
  newGroup.className = 'props-new-group'
  if (tagOwner) newGroup.appendChild(ownerRow)
  newGroup.append(label, kindRow, ao4, exclusiveHint)
  form.appendChild(newGroup)

  /**
   * **浏览已有定义收进次级**：AO4 只做精确的同名同 kind 匹配，覆盖不了
   * 「不记得确切名字、想翻一遍库里有什么」——分组下拉（含禁用标记）原样
   * 保留在这道开关后面。库里一条定义都没有时次级区整个不画（空下拉是死路；
   * 「定义都在本块上」不算——那些灰掉的项正是用户要的答案）。
   */
  const secondary = document.createElement('div')
  secondary.className = 'props-secondary'
  if (defs.length > 0) {
    const browseToggle = document.createElement('button')
    browseToggle.type = 'button'
    browseToggle.className = 'props-browse-toggle'
    const chevron = document.createElement('span')
    chevron.className = 'props-browse-chev'
    renderIcon(chevron, 'lucide:chevron-right', 'chevron-right', 'sm')
    const browseToggleText = document.createElement('span')
    browseToggleText.textContent = t('ui.props.browseExisting')
    browseToggle.append(chevron, browseToggleText)
    const browse = document.createElement('div')
    browse.className = 'props-browse'
    browse.hidden = !draft.browseOpen
    browseToggle.dataset.open = draft.browseOpen ? '1' : '0'
    browseToggle.setAttribute('aria-expanded', String(draft.browseOpen))
    browseToggle.addEventListener('click', () => {
      draft.browseOpen = !draft.browseOpen
      browse.hidden = !draft.browseOpen
      browseToggle.dataset.open = draft.browseOpen ? '1' : '0'
      browseToggle.setAttribute('aria-expanded', String(draft.browseOpen))
      if (!browse.hidden) pick.focus()
    })

    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ghost'
    cancel.textContent = t('ui.props.cancel')
    cancel.addEventListener('click', () => closeForm())

    browse.append(pick, pickBtn)
    /**
     * **其他标签专属是可复制/可提升的候选源**，不是只读名录：
     *   · 复制＝新 `propId`＋本标签专属（值不复制）；
     *   · 提升＝删归属，所有标签可用。
     * 块自己的添加槽没有确定的 owner，所以这一组只在标签页的声明槽出现。
     */
    if (otherExclusive.length > 0 && tagOwner && opts.onCopyExclusive) {
      const hasActionable = defs.some((def) => groupOf(def) !== 2)
      if (!hasActionable) {
        const empty = document.createElement('div')
        empty.className = 'props-empty props-exclusive-empty'
        empty.textContent = t('ui.props.groupOtherExclusiveEmpty', { count: String(otherExclusive.length) })
        browse.appendChild(empty)
      }
      const panel = document.createElement('details')
      panel.className = 'props-other-exclusive'
      panel.dataset.otherExclusive = '1'
      // 没有可用项时这组就是唯一出路：默认展开，不让用户再点一次。
      if (!hasActionable) panel.open = true
      const summary = document.createElement('summary')
      summary.textContent = t('ui.props.groupOtherExclusive', { count: String(otherExclusive.length) })
      const note = document.createElement('div')
      note.className = 'props-other-exclusive-hint'
      note.textContent = t('ui.props.groupOtherExclusiveHint')
      const list = document.createElement('div')
      list.className = 'props-other-exclusive-list'
      for (const def of otherExclusive) {
        const owner = exclusiveTagOf(def)!
        const row = document.createElement('div')
        row.className = 'props-other-exclusive-row'
        const name = document.createElement('span')
        name.className = 'props-other-exclusive-name'
        const raw = plainText(def.content).trim() || def.id
        name.textContent = `${raw} · ${defCatalogLabel(def)} · ${t('ui.props.exclusiveSuffix', {
          tag: deps.tagName(owner),
        })}`
        const actions = document.createElement('span')
        actions.className = 'props-other-exclusive-actions'
        const copy = document.createElement('button')
        copy.type = 'button'
        copy.className = 'props-other-copy ui-btn'
        copy.textContent = t('ui.props.copyExclusive')
        copy.addEventListener('click', () => {
          opts.onCopyExclusive!(def.id)
          closeForm()
        })
        actions.appendChild(copy)
        if (opts.onPromote) {
          const promote = document.createElement('button')
          promote.type = 'button'
          promote.className = 'props-tag-promote'
          promote.textContent = t('ui.props.promote')
          promote.addEventListener('click', () => {
            opts.onPromote!(def.id)
            closeForm()
          })
          actions.appendChild(promote)
        }
        row.append(name, actions)
        list.appendChild(row)
      }
      panel.append(summary, note, list)
      browse.appendChild(panel)
    }
    browse.appendChild(cancel)
    secondary.append(browseToggle, browse)
    form.appendChild(secondary)
  }

  // Esc 收起草稿行：焦点在行内任何控件上都生效（名字输入/类型/浏览下拉）
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeForm()
  })

  syncAo4()

  // 打开的那一次：名字输入聚焦＋滚进视口（构造时表单还没挂进文档，等一帧）
  if (draft.draftFocusPending) {
    draft.draftFocusPending = false
    requestAnimationFrame(() => {
      label.focus()
      form.scrollIntoView({ block: 'nearest' })
    })
  }
  return form
}
