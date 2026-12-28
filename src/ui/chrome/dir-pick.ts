/**
 * **开放目录取值器**：候选随库增长、名字由人写的目录（字段/排序字段/分组键/日期列/
 * 封面列/选项值/已有定义），单元格是一颗按钮，点开带搜索的菜单挑一个。
 *
 * 与 `pick-one.ts` 的原生 `<select>` 分工由**候选集语义**决定，不由当前长度决定：
 *   · 封闭词表（升/降、比例、每行几张、粒度、是/否）有限且短，永远不会变目录 —— 留原生；
 *   · 开放目录会随属性库变长，名字是人写的 —— 原生下拉只能按首字跳、滚长列表，中文名没法搜。
 * 长度阈值（「超过 N 条才切搜索」）会让同一个值因数量变成两种交互，判据不稳，故不设。
 *
 * 交互只有一份，与属性选值浮层（`app/choice-picker.ts`）同族：
 *   · 本地过滤用名字级谓词（空白切词多词 AND，每词字面或发音），经 `onQuery` 喂回去——
 *     Layers 内置的整串子串过滤搜不了「项目 计」这样的多词查询；
 *   · 当前值那一行带「当前」徽标；不可选的候选（如卡片的多值分组键）**禁用但留着**，
 *     理由在标签里，不藏掉；
 *   · 键盘/焦点归还/输入法组合期守卫全在 Layers，宿主面板要声明 `hostsMenus`
 *     才不会被菜单拆掉（见 `ui/overlay/layers.ts` 的 openMenu）。
 */
import { t } from '../../core/infra/msg.ts'
import { matchingNameOf } from '../../core/search/name-match.ts'
import { fuzzyNameTermsMatch } from '../../core/search/pinyin-match.ts'
import { markNameParts } from '../../core/search/query.ts'
import { renderIcon } from '../../view/icons.ts'
import type { ChildFormOpts, Layers, Row } from '../overlay/layers.ts'

/** 目录里的一项：`id` 是要写回去的东西（属性 id／分组键／选项 id…），不是显示名 */
export interface DirOption {
  id: string
  label: string
  /**
   * **搜索名**（不直接显示）：目标块的全部地址。显示名只是主名——
   * 只认它等于副别名永远搜不到。逐个名字判（多词只在同一个名字里全含）。
   */
  names?: readonly string[]
  /** 不可选（已在用／多值禁拖…）：行留着并禁用，理由写在 `label` 里 */
  disabled?: boolean
  /** 分组 id（在 `ui/overlay/group-titles.ts` 登记，与菜单渲染同一份） */
  group?: string
  /** 行尾的次要信息（覆盖率之外的补充说明）；也参与搜索词法 */
  hint?: string
  icon?: string
  /** 长解释：行内走 ⓘ tip 不占行宽（与 Row.tip 同一通道合同） */
  tip?: string
  /**
   * **这一项自带的下一层**（静态）：菜单里悬停／Enter 开子层，父层留着（`Layers` 的
   * 静态 children 通道）。查询词非空时子项拉平参与搜索（见 `dirHitOptions`）。
   */
  children?: readonly DirOption[]
  /** 选择后还要确认的表单。只在点击时打开，避免经过这一行就抢走搜索焦点。 */
  form?: ChildFormOpts
}

export interface DirPickRequest {
  /** 点的那颗按钮：菜单锚在它上，再点一次＝收起（toggle 在 Layers） */
  trigger: HTMLElement
  title?: string
  options: readonly DirOption[]
  /** 当前值（给那一行打「当前」徽标；不在目录里时调用方应把悬挂值本身列进来） */
  current?: string
  width?: number
  placeholder?: string
  /** 触发的那一行自己就像输入框：菜单盖在它上面开，别在它底下再摆一个输入框 */
  over?: boolean
  /** 由打进去的字现拼的候选，排在最前（「内容含…」）；没打字不出现 */
  compose?: (query: string) => readonly DirOption[]
  /** 第二格是挑中那一刻搜索框里的字 */
  onPick: (id: string, query: string) => void
}

/** 组件从装配层拿到的能力：只报「用户挑了哪个 id」，开菜单/过滤/焦点全在这一侧 */
export type OpenDirMenu = (o: DirPickRequest) => void

function anchorOf(o: DirPickRequest): DOMRect {
  const r = o.trigger.getBoundingClientRect()
  return o.over === true ? new DOMRect(r.left, r.top - 6, r.width, 0) : r
}

/** 打开目录菜单（搜索常驻；当前值带徽标；多词查询按 `termsMatch` 过滤） */
export function openDirMenu(layers: Layers, o: DirPickRequest): void {
  const rowsFor = dirRowsFor(layers, o)
  let query = ''
  layers.openMenu({
    rows: rowsFor(''),
    anchor: anchorOf(o),
    trigger: o.trigger,
    ...(o.title !== undefined ? { title: o.title } : {}),
    width: o.width ?? 300,
    searchable: true,
    focusSearch: true,
    ...(o.placeholder !== undefined ? { placeholder: o.placeholder } : {}),
    onQuery: (q) => {
      query = q
      // 根菜单换了行集：原先悬停开着的子层已不属于任何一行，先收掉（留着就是一块对不上号的浮板）
      layers.closeTopChild()
      layers.setRows(rowsFor(q))
    },
    onPick: (row) => o.onPick(String(row.id), query),
  })
}

/**
 * **在表单子层上面开目录菜单**（不拆表单）。
 *
 * 用于「视图选项」这类级联进右键菜单的表单：表单里的排序键／分组键／封面列仍是
 * 开放目录（候选随库变长、要能多词搜），但取值这一下不能把整条级联拆掉——
 * 否则每改一个轴都得重开一次菜单。子菜单归属表单那一层，选完回到表单。
 */
export function openDirMenuAsChild(layers: Layers, o: DirPickRequest): void {
  const rowsFor = dirRowsFor(layers, o)
  let query = ''
  layers.openChildMenu({
    rows: rowsFor(''),
    ...(o.title !== undefined ? { title: o.title } : {}),
    width: o.width ?? 300,
    searchable: true,
    placeholder: o.placeholder ?? t('ui.search.placeholder'),
    onQuery: (q) => {
      query = q
      layers.setChildRows(rowsFor(q), q)
    },
    // 选完只收这一层（表单留着）：目录是表单里的一格，不是「换一张面」
    keepOpen: true,
    onPick: (row) => {
      o.onPick(String(row.id), query)
      layers.closeTopChild()
    },
  })
}

/**
 * 这一项是被哪个名字搜中的（搜索名的那一个）：显示名/说明命不中、
 * 某个搜索名命中 ⇒ 返回它（行上要露面自证）；只命中显示面 ⇒ `null`。
 */
export function dirMatchedName(op: DirOption, query: string): string | null {
  if (fuzzyNameTermsMatch(`${op.label} ${op.hint ?? ''}`, query)) return null
  return matchingNameOf(op.names ?? [], query)
}

/** 这一项自己命中查询词吗（显示名／说明／搜索名，词法与全站候选面同一份） */
function dirOptionHit(op: DirOption, query: string): boolean {
  return fuzzyNameTermsMatch(`${op.label} ${op.hint ?? ''}`, query) || dirMatchedName(op, query) !== null
}

/**
 * 按查询词挑出要显示哪些项：
 *   · 空词 ⇒ 原样（保留 `children`）：一级维度各自占一行，悬停／Enter 开子层；
 *   · 非空 ⇒ **把子项拉平**：搜索跨两级直达（只认一级名字就搜不到「日记」这类二级值，
 *     逼人先记分类＝把二级做成藏）。一级自己也能被搜到（按名字或说明，如「位置」命中关系），
 *     命中时仍带子层；同 `id` 只留先出现的那条（现成值与二级里同一枚标签同 id）。
 */
export function dirHitOptions(options: readonly DirOption[], query: string): readonly DirOption[] {
  if (query === '') return options
  const found: DirOption[] = []
  for (const op of options) {
    if (op.children !== undefined && op.children.length > 0) {
      if (dirOptionHit(op, query)) found.push(op)
      for (const child of op.children) if (dirOptionHit(child, query)) found.push(child)
    } else if (dirOptionHit(op, query)) {
      found.push(op)
    }
  }
  const seen = new Set<string>()
  return found.filter((op) => !seen.has(op.id) && (seen.add(op.id), true))
}

/** 目录项 → 菜单行（子层行原样挂上；搜索名进 `search`，子层自带的搜索同样能吃别名） */
function dirOptionRow(layers: Layers, op: DirOption, o: DirPickRequest, query: string): Row {
  // 命中的搜索名不是显示名时露到行尾：行上若只剩主名，用户看不出为什么留下
  const matched = query === '' ? null : dirMatchedName(op, query)
  const hint =
    matched !== null && matched.trim().toLowerCase() !== op.label.trim().toLowerCase()
      ? (op.hint ? `${op.hint} · ${matched}` : matched)
      : op.hint
  const children = op.children?.map((child) => dirOptionRow(layers, child, o, ''))
  const form = op.form
  return {
    id: op.id,
    label: op.label,
    ...(query !== '' ? { parts: markNameParts(op.label, query) } : {}),
    ...(op.icon ? { icon: op.icon } : {}),
    ...(hint ? { hint } : {}),
    ...(op.tip ? { tip: op.tip } : {}),
    ...(op.group ? { group: op.group } : {}),
    ...(op.disabled ? { disabled: true } : {}),
    ...(op.id === o.current ? { selected: true } : {}),
    ...(op.names !== undefined && op.names.length > 0 ? { search: op.names.join(' ') } : {}),
    ...(children !== undefined && children.length > 0 ? { children } : {}),
    ...(form && { opensChild: true, keepOpen: true, onActivate: () => layers.openChildForm(form) }),
  }
}

/** 目录候选 → 行（两处共用一份：搜索词法与「当前」徽标只有一份判据） */
function dirRowsFor(layers: Layers, o: DirPickRequest): (q: string) => Row[] {
  return (q: string): Row[] => {
    const query = q.trim()
    const made = query === '' ? [] : (o.compose?.(query) ?? [])
    const seen = new Set<string>(made.map((op) => op.id))
    const hits = dirHitOptions(o.options, query).filter((op) => !seen.has(op.id))
    return [...made, ...hits].map((op) => dirOptionRow(layers, op, o, query))
  }
}

/**
 * 单元格按钮：显示当前值的人话（与原生 select 的闭合态同义），点开目录。
 * 皮肤归 `.ui-dirpick`（与 `.ui-pick` 同源）；句子行里的词不要箭头（`chevron` 缺省关），
 * 可点性由 hover 底色与 focus 描边示意，与同一行的其他词一致。
 */
export function dirPickButton(args: {
  className: string
  label: string
  ariaLabel?: string
  disabled?: boolean
  chevron?: boolean
  onOpen: (btn: HTMLButtonElement) => void
}): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `${args.className} ui-dirpick`
  b.dataset.dirpick = '1'
  if (args.ariaLabel) b.setAttribute('aria-label', args.ariaLabel)
  b.disabled = args.disabled === true
  const span = document.createElement('span')
  span.className = 'ui-dirpick-label'
  span.textContent = args.label
  b.title = args.label
  b.dataset.tip = args.label
  b.append(span)
  if (args.chevron === true) {
    const ico = document.createElement('span')
    ico.className = 'ui-dirpick-ico'
    ico.setAttribute('aria-hidden', 'true')
    renderIcon(ico, 'lucide:chevron-down', 'circle-help', 'sm')
    b.append(ico)
  }
  b.addEventListener('click', () => args.onOpen(b))
  return b
}

/** 就地换闭合态的人话（不重画整行时用，如条件树的选项值词） */
export function setDirPickLabel(btn: HTMLButtonElement, label: string): void {
  const span = btn.querySelector('.ui-dirpick-label')
  if (span) span.textContent = label
  btn.title = label
  btn.dataset.tip = label
}

/**
 * 挑完之后把焦点送回**新画出来的那颗**按钮：菜单关时焦点先回旧按钮，
 * 随后宿主重画会把它摘掉（焦点落空）——不接这一步，键盘流就断在「选完」那一下。
 */
export function focusDirPick(root: HTMLElement, key: string): boolean {
  const el = root.querySelector<HTMLElement>(`[data-dirpick-key="${key}"]`)
  if (!el) return false
  el.focus({ preventScroll: true })
  return true
}
