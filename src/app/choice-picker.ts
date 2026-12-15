/**
 * **属性取值菜单**：单选关掉即写，多选留在原地逐项勾。
 *
 * 为什么住在 app 层：它要开浮层（`Layers`）＋ 写值（调用方给命令/回调），
 * 而视图层不能 import ui（`view` 不得反向依赖 `ui`）。正文 gutter、属性卡、
 * 表格共用这一个实现——三处各写一份，就会出现「正文能多选、表格只能单选」。
 *
 * 单选/多选不是两个菜单：行、图标、空态都一样，差别只有「选中后关不关」与
 * 「写回 string 还是 string[]」。这个差别由定义的 `_cardinality` 决定，不由调用方猜。
 */
import { allChoicesOf, choiceColorCss, ICON_PROP, cardinalityOf, choicesOf, prop, type Block, type PropChoice } from '../core/index.ts'
import { t } from '../core/infra/msg.ts'
import { fullNamePinyinEquals, fuzzyNameTermsMatch } from '../core/search/pinyin-match.ts'
import { markNameParts } from '../core/search/query.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../ui/overlay/layers.ts'

export interface ChoicePickerOpts {
  layers: Layers
  /** 属性定义块（`_cardinality` 从这里读，调用方不再传「是不是多选」） */
  def: Block
  /** 这个块此刻能选的选项（已按作用域过滤，记录序） */
  choices: readonly PropChoice[]
  /** 单选：当前选项 id；多选：当前选项 id 列表 */
  current: string | readonly string[]
  /** 锚点（缺省 ⇒ 菜单自己找落点，与命令面板同一条兜底） */
  anchor?: DOMRect | null
  /** 这次打开的触发元素（点的那颗图标／按钮）；给了它，同一颗再点一次＝收起 */
  trigger?: HTMLElement
  /** 选项显示名（同名选项带作用域；缺省只用记录里的 label） */
  labelOf?: (choice: PropChoice) => string
  /** 选中后写回：单选给 string，多选给 string[]（顺序＝选项序） */
  onPick: (next: string | string[]) => void
  /** 新建或复活同名软删项后，由调用点走同一条写命令；不给 ＝ 这个面不能建选项 */
  onCreate?: (label: string) => string | void
  title?: string
}

/** 打开取值菜单；多选时保持打开，每点一行写一次（每次一次撤销） */
export function openChoicePicker(o: ChoicePickerOpts): void {
  let choices = [...o.choices]
  const multi = cardinalityOf(o.def) === 'many'
  // 呈现摘要：记录自带 label（遗留选项块的投影也带），不露裸 id
  const labelOf = o.labelOf ?? ((c: PropChoice) => c.label)
  const iconOf = (c: PropChoice): string | undefined => c.icon ?? prop<string>(o.def, ICON_PROP)
  const known = new Set(choicesOf(o.def).map((c) => c.id))
  const selected = new Set<string>(
    multi
      ? Array.isArray(o.current)
        ? o.current
        : o.current === ''
          ? []
          : [String(o.current)]
      : o.current === ''
        ? []
        : [String(o.current)],
  )
  let query = ''

  const rows = (): Row[] => {
    const visible = choices
      .filter((c) => query === '' || fuzzyNameTermsMatch(labelOf(c), query))
      .map((c) => {
        const icon = iconOf(c)
        const tint = choiceColorCss(c)
        return {
          id: `choice/${c.id}`,
          label: labelOf(c),
          ...(query.trim() !== '' ? { parts: markNameParts(labelOf(c), query) } : {}),
          ...(icon ? { icon } : {}),
          ...(tint ? { iconColor: tint } : {}),
          ...(selected.has(c.id) ? { keyHint: multi ? '✓' : t('ui.props.choice.current') } : {}),
        }
      })
    const name = query.trim()
    if (!o.onCreate || name === '') return visible
    // 活着的同名项已在列表里 ⇒ 不选它却给「新建」，等于制造第二个同名身份
    const exact = allChoicesOf(o.def).find((c) => c.label.trim() === name)
    if (exact && exact.deleted !== true) return visible
    // 拼音全称已是某选项的名字（`rb` = 日本的完整首字母）⇒ 同理不给新建行（与字面同名同待遇）
    if (choices.some((c) => fullNamePinyinEquals(labelOf(c), name))) return visible
    return [
      ...visible,
      {
        id: `choice/new:${name}`,
        label: t(exact ? 'ui.props.choice.revive' : 'ui.props.choice.create', { name }),
        icon: 'lucide:plus',
      },
    ]
  }

  o.layers.openMenu({
    rows: rows(),
    anchor: o.anchor ?? null,
    ...(o.trigger ? { trigger: o.trigger } : {}),
    title: o.title ?? t(multi ? 'ui.props.pickChoiceMulti' : 'ui.props.pickChoice'),
    width: MENU_WIDTHS.standard,
    searchable: true,
    focusSearch: true,
    emptyText: t('ui.props.choice.empty'),
    // 多选：勾一项不关，继续勾；单选沿用「选中即关」
    ...(multi ? { keepOpen: true } : {}),
    onQuery: (q) => {
      query = q
      o.layers.setRows(rows())
    },
    onPick: (row) => {
      const id = String(row.id)
      if (id.startsWith('choice/new:')) {
        const name = id.slice('choice/new:'.length)
        const created = o.onCreate!(name)
        if (created && !choices.some((c) => c.id === created)) {
          choices = [...choices, { id: created, label: name }]
          known.add(created)
        }
        if (multi && created) selected.add(created)
        if (multi) o.layers.setRows(rows())
        return
      }
      const choiceId = id.slice('choice/'.length)
      if (!multi) {
        o.onPick(choiceId)
        return
      }
      if (selected.has(choiceId)) selected.delete(choiceId)
      else selected.add(choiceId)
      /**
       * 写回的顺序＝**选项序**（不是勾选顺序）：多值是一个集合，
       * 顺序再承载语义就得维护第二份 order，而选项的顺序已经有一份了。
       * 不在定义里的旧值（遗留块/另一个库/已 purge）原样留在末尾，不静默丢。
       */
      const next = choicesOf(o.def)
        .filter((c) => selected.has(c.id))
        .map((c) => c.id)
      for (const x of selected) if (!known.has(x)) next.push(x)
      o.onPick(next)
      o.layers.setRows(rows())
    },
  })
}
