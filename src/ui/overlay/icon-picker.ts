/**
 * **图标选择器**（浮层）：三源里本轮接**矢量**（全量 catalog 即目录）与**手动**
 * （一个输入框）；emoji 随数据集一轮接为默认 tab。
 *
 * 形状（浮层三问）：会消失 ⇒ 浮层语言（影与圆角）；36px 格＋2px gap、8 列
 * （命中区推到指头）；有选中态 ⇒ hover 中性、选中 accent。
 *
 * 键盘：开即聚焦搜索框；↑↓←→／↵／Esc；**IME 组合期不触发选中**（搜索面先例——
 * 组合中的 Enter 是「确认候选字」，不是「选这个图标」）。
 * 每格 `data-tip` 带图标名，无解释文字——名字即目录。
 *
 * 三件可选件（都是显式动作）：
 *   · **⊘ 无图标**：摘键，回落角色默认——「入口在，值可以不在」的摘法；
 *   · **最近使用**：设备态，由调用方给名单、在选中时记账（不进 KB）；
 *   · **颜色行**（调用方给了颜色回调才画）：⊘ 中性 ＋ 色板封闭集，
 *     点了立即生效不关浮层——色与脸是两条轴，一次只动一条。
 */
import { IDENTITY_COLORS, type DyeScope } from '../../core/index.ts'
import { ICON_PATHS, createIcon, hasIconName, isIconRef } from '../../view/icons.ts'
import { identityColorCss } from '../../core/identity/faces.ts'
import type { Layers } from './layers.ts'
import { t } from '../../core/infra/msg.ts'
import type { EmojiEntry } from './emoji-catalog.ts'

export interface IconPickerOpts {
  layers: Layers
  anchor: DOMRect | null
  trigger?: HTMLElement
  /** 当前图标值（'' ＝ 无脸）；当前值的那一格标选中态 */
  current: string
  /** 选了图标（'' ＝ 摘）⇒ 关浮层（`keepOpen` 时例外，见下） */
  onPick: (icon: string) => void
  /** 当前身份色（色板 key 或 ''）；给了 onColor 才画颜色行 */
  color?: string
  /** 选了色（'' ＝ 摘）⇒ 不关浮层、就地更新选中态 */
  onColor?: (color: string) => void
  /**
   * **正文染色范围**（有色时才画；点了不关浮层）：
   * `self` ＝ 本块正文 / 本块与子块；`member` ＝ 标签成员正文 / 成员与子块。
   * 无色时整段隐藏并清掉本地范围态（与写侧「无色即清 `_dye`」同一口径）。
   */
  dye?: {
    self: DyeScope | null
    member: DyeScope | null
    isTag?: boolean
    onChange: (patch: { self?: DyeScope | null; member?: DyeScope | null }) => void
  }
  /**
   * 最近使用的图标值（最新在前）；给了才画那一行。**给函数**：选择器会在
   * 自定义色后整棵重画（让新色立刻出现在色行），getter 保证读到的是最新一份。
   */
  recent?: readonly string[] | (() => readonly string[])
  /** 最近的自定义色（hex）；给了才画色行的那一段快捷点（同上，建议给函数） */
  recentColors?: readonly string[] | (() => readonly string[])
  /**
   * **选完不关**（宿主自己管理生命周期）：嵌在别的浮层/面板里时用——
   * 别的浮层（别名编辑器）已经占着 popover 位，再开一层就是把宿主顶掉了。
   * 选完重画自己以更新选中态，宿主在 onPick 里自己决定要不要收。
   */
  keepOpen?: boolean
}

/** 网格列数：键盘 ←→ 按它跨行（与 CSS 的 `grid-template-columns` 同一个数） */
const GRID_COLS = 8

/**
 * emoji 数据（**懒加载 chunk**：开选择器才拉——emoji 是默认 tab，
 * 但数据集有几十 KB gzip，不该在主包里等它）。
 * 静态 import 会被打进主包，所以这里必须是动态 import。
 */
let emojiData: EmojiEntry[] | null = null
const emojiReady: Promise<EmojiEntry[]> = import('./emoji-catalog.ts').then((m) => {
  emojiData = m.EMOJI_ENTRIES
  return emojiData
})

interface Cell {
  /** 图标槽的值（`lucide:<name>` 或字面）；'' ＝ ⊘ 摘键 */
  value: string
  el: HTMLButtonElement
}

/** 三源：emoji（默认）／矢量（lucide）／手动（任意字面） */
type Tab = 'emoji' | 'vector' | 'manual'

export function openIconPicker(o: IconPickerOpts): void {
  o.layers.openPopover(
    (host) => renderIconPicker(host, o),
    o.anchor,
    undefined,
    o.trigger ? { el: o.trigger } : undefined,
  )
}

/** 把选择器画进 `host`（独立浮层与内嵌宿主共用这一份装配；选中态每次现算） */
export function renderIconPicker(host: HTMLElement, o: IconPickerOpts): void {
  const recentOf = (): readonly string[] => (typeof o.recent === 'function' ? o.recent() : o.recent ?? [])
  const recentColorsOf = (): readonly string[] =>
    typeof o.recentColors === 'function' ? o.recentColors() : o.recentColors ?? []
  let tab: Tab = 'emoji'
  let query = ''
  let cells: Cell[] = []
  let active = -1

  const box = document.createElement('div')
  box.className = 'icon-picker'
  /** 颜色一变，染色段的显隐与选中态跟着走（定义在色行之后） */
  let syncDye: () => void = () => {}

  /* ------------------------------------------------------------ 颜色行 */

  if (o.onColor) {
    const colorRow = document.createElement('div')
    colorRow.className = 'icon-picker-colors'
    /** 每颗色点的选中态都归 `syncColor` 记账（含最近自定义色——重画后仍要对上） */
    const swatches = new Map<string, HTMLButtonElement>()
    const syncColor = (key: string): void => {
      for (const [k, el] of swatches) {
        if (k === key) el.dataset.on = '1'
        else delete el.dataset.on
      }
    }
    const mkSwatch = (key: string, tip: string): HTMLButtonElement => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'icon-picker-swatch'
      b.dataset.tip = tip
      if (key === '') b.dataset.none = '1'
      else b.style.setProperty('--swatch', identityColorCss(key))
      b.addEventListener('click', () => {
        o.color = key
        o.onColor!(key)
        if (key === '' && o.dye) {
          o.dye.self = null
          o.dye.member = null
        }
        syncColor(key)
        syncDye()
      })
      swatches.set(key, b)
      return b
    }
    // 三段：⊘ ＋ 内置板 ＋ 最近自定义 ＋ ＋（色盘）。内置板是默认路径（预调可读），
    // 自由色是显式动作——板常驻，用户色跟着「最近」走
    colorRow.appendChild(mkSwatch('', t('ui.iconPicker.noColor')))
    for (const key of IDENTITY_COLORS) {
      colorRow.appendChild(mkSwatch(key, t('ui.iconPicker.colorTip', { color: key })))
    }
    const recent = recentColorsOf()
    if (recent.length > 0) {
      const sep = document.createElement('span')
      sep.className = 'icon-picker-color-sep'
      colorRow.appendChild(sep)
      for (const hex of recent) colorRow.appendChild(mkSwatch(hex, hex))
    }
    const custom = document.createElement('button')
    custom.type = 'button'
    custom.className = 'icon-picker-swatch icon-picker-custom'
    custom.dataset.tip = t('ui.iconPicker.customColor')
    const eye = document.createElement('input')
    eye.type = 'color'
    // 原生色盘（色盘＋吸管＋RGB）是平台自己的脸——自建 HSV 面板不做
    eye.className = 'icon-picker-eye'
    eye.tabIndex = -1
    // 拖动只画在这一枚入口上：整棵重画会摘掉还被原生色盘使用的 input，
    // Windows 上表现为点击就上默认色、色盘却开不出来。确认那一刻才写库并重画色行。
    eye.addEventListener('input', () => {
      const hex = eye.value.toLowerCase()
      o.color = hex
      custom.style.background = identityColorCss(hex)
      custom.dataset.tip = hex
      syncColor(hex)
      syncDye()
    })
    eye.addEventListener('change', () => {
      const hex = eye.value.toLowerCase()
      o.color = hex
      o.onColor!(hex)
      renderIconPicker(host, o)
    })
    // 指针点击落在铺满入口的 input 上；只有键盘触发的 click 才转给原生控件
    custom.addEventListener('click', (e) => {
      if (e.target === custom && e.detail === 0) eye.click()
    })
    custom.append(eye)
    colorRow.appendChild(custom)
    syncColor(o.color ?? '')
    box.appendChild(colorRow)

    /* ---------------------------------------------------------- 染色范围 */
    // 有色才出现；无色时整段隐藏且本地范围态归零（写侧同样清 `_dye`）。
    // 状态写回 o.dye 本身——自定义色确认会整面重画，重画读到的须是点过后的值。
    if (o.dye) {
      const dyeBox = document.createElement('div')
      dyeBox.className = 'icon-picker-dye'
      const rows: {
        key: 'self' | 'member'
        get: () => DyeScope | null
        set: (v: DyeScope | null) => void
        label: string
        labels: Record<'off' | DyeScope, string>
      }[] = [
        {
          key: 'self',
          get: () => o.dye!.self,
          set: (v) => {
            o.dye!.self = v
            o.dye!.onChange({ self: v })
          },
          label: t('ui.iconPicker.dyeSelf'),
          labels: {
            off: t('ui.iconPicker.dyeOff'),
            line: t('ui.iconPicker.dyeSelfLine'),
            tree: t('ui.iconPicker.dyeSelfTree'),
          },
        },
      ]
      if (o.dye.isTag) {
        rows.push({
          key: 'member',
          get: () => o.dye!.member,
          set: (v) => {
            o.dye!.member = v
            o.dye!.onChange({ member: v })
          },
          label: t('ui.iconPicker.dyeMember'),
          labels: {
            off: t('ui.iconPicker.dyeOff'),
            line: t('ui.iconPicker.dyeMemberLine'),
            tree: t('ui.iconPicker.dyeMemberTree'),
          },
        })
      }
      const chipsByRow = new Map<string, { val: 'off' | DyeScope; el: HTMLButtonElement }[]>()
      for (const row of rows) {
        const rowEl = document.createElement('div')
        rowEl.className = 'icon-picker-dye-row'
        const label = document.createElement('span')
        label.className = 'icon-picker-dye-label'
        label.textContent = row.label
        rowEl.appendChild(label)
        const chips: { val: 'off' | DyeScope; el: HTMLButtonElement }[] = []
        for (const val of ['off', 'line', 'tree'] as const) {
          const chip = document.createElement('button')
          chip.type = 'button'
          chip.className = 'icon-picker-dye-chip ui-btn'
          chip.textContent = row.labels[val]
          chip.addEventListener('click', () => {
            row.set(val === 'off' ? null : val)
            syncDye()
          })
          rowEl.appendChild(chip)
          chips.push({ val, el: chip })
        }
        chipsByRow.set(row.key, chips)
        dyeBox.appendChild(rowEl)
      }
      syncDye = (): void => {
        dyeBox.hidden = (o.color ?? '') === ''
        for (const row of rows) {
          const cur = row.get() ?? 'off'
          for (const chip of chipsByRow.get(row.key) ?? []) {
            if (chip.val === cur) chip.el.dataset.on = '1'
            else delete chip.el.dataset.on
          }
        }
      }
      syncDye()
      box.appendChild(dyeBox)
    }
  }

  /* ------------------------------------------------------------ tab 条 */

  const tabs = document.createElement('div')
  tabs.className = 'icon-picker-tabs'
  /** 一枚 tab（emoji 是默认 tab——字符即数据，用户的第一个直觉就是它） */
  const mkTab = (key: Tab, label: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'icon-picker-tab ui-btn'
    b.textContent = label
    b.addEventListener('click', () => setTab(key))
    tabs.appendChild(b)
    return b
  }
  const tabEmoji = mkTab('emoji', t('ui.iconPicker.tabEmoji'))
  const tabVector = mkTab('vector', t('ui.iconPicker.tabVector'))
  const tabManual = mkTab('manual', t('ui.iconPicker.tabManual'))
  box.appendChild(tabs)

  /* ------------------------------------------------------------ 共用面 */

  const search = document.createElement('input')
  search.type = 'text'
  search.className = 'icon-picker-search ui-field'
  search.placeholder = t('ui.iconPicker.searchPlaceholder')
  search.spellcheck = false

  const recentRow = document.createElement('div')
  recentRow.className = 'icon-picker-grid icon-picker-recent'
  const recentTitle = document.createElement('div')
  recentTitle.className = 'icon-picker-section'
  recentTitle.textContent = t('ui.iconPicker.recent')

  const grid = document.createElement('div')
  grid.className = 'icon-picker-grid'

  /** 分类导航（只 emoji 有：lucide 没有机器可读分类，缓） */
  const catsRow = document.createElement('div')
  catsRow.className = 'icon-picker-cats'
  let emojiCat = ''
  const renderCats = (): void => {
    catsRow.replaceChildren()
    if (tab !== 'emoji') return
    const mkCat = (key: string, label: string): void => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'icon-picker-cat'
      b.textContent = label
      if (emojiCat === key) b.dataset.on = '1'
      b.addEventListener('click', () => {
        emojiCat = emojiCat === key ? '' : key
        renderCats()
        renderGrid()
      })
      catsRow.appendChild(b)
    }
    mkCat('', t('ui.iconPicker.catAll'))
    void import('./emoji-catalog.ts').then((m) => {
      for (const [key, label] of Object.entries(m.EMOJI_GROUPS)) mkCat(key, label)
    })
  }

  const setTab = (next: Tab): void => {
    tab = next
    for (const [b, key] of [
      [tabEmoji, 'emoji'],
      [tabVector, 'vector'],
      [tabManual, 'manual'],
    ] as const) {
      if (tab === key) b.dataset.on = '1'
      else delete b.dataset.on
    }
    manualBox.hidden = tab !== 'manual'
    search.hidden = tab === 'manual'
    // 计数进占位符：全量目录有多大、搜索是过滤入口——一条字带两个信息增量，不加新 chrome
    search.placeholder =
      tab === 'vector'
        ? t('ui.iconPicker.searchVectorPlaceholder', { n: String(Object.keys(ICON_PATHS).length) })
        : t('ui.iconPicker.searchPlaceholder')
    catsRow.hidden = tab !== 'emoji'
    const hasRecent = recentOf().length > 0
    recentRow.hidden = !hasRecent
    recentTitle.hidden = !hasRecent
    renderCats()
    renderGrid()
    if (tab === 'manual') {
      cells = []
      markActive()
      manualInput.focus()
    } else {
      search.focus()
    }
  }
  search.addEventListener('input', () => {
    query = search.value.trim().toLowerCase()
    renderGrid()
  })

  /** 一格：图标 ＋ 原始值住 data-icon（样式与断言都看它） */
  const mkCell = (value: string, tip: string): Cell => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'icon-picker-cell'
    b.dataset.tip = tip
    // 图标画 lg（18px）：这套矢量是 24 网格 2px 描边，缩到 sm（12px）描边只剩 1px，
    // 落在半像素上读成抗锯齿发丝线；18px 描边 1.5px，且与 emoji 格的 18px 字号同光学尺寸
    if (value === '') {
      b.dataset.none = '1'
      b.appendChild(createIcon('ban', 'lg'))
    } else {
      const host = document.createElement('span')
      b.dataset.icon = value
      if (isIconRef(value)) {
        const name = value.slice('lucide:'.length)
        if (hasIconName(name)) host.appendChild(createIcon(name as keyof typeof ICON_PATHS, 'lg'))
        else host.appendChild(createIcon('circle-help', 'lg'))
      } else {
        host.textContent = value
      }
      b.appendChild(host)
    }
    b.addEventListener('click', () => {
      o.onPick(value)
      if (o.keepOpen) renderIconPicker(host, o)
      else o.layers.closePopover()
    })
    return { value, el: b }
  }

  const renderGrid = (): void => {
    grid.replaceChildren()
    cells = []
    // ⊘ 排最前：显式摘键是显式动作，不该藏在滚动尽头
    const none = mkCell('', t('ui.iconPicker.noIcon'))
    cells.push(none)
    grid.appendChild(none.el)
    if (tab === 'emoji') {
      // 数据未到（chunk 在拉）⇒ 网格先空着，到了就补——不占位不转圈
      if (emojiData === null) return
      const hit = (e: EmojiEntry): boolean =>
        query === '' || e.l.includes(query) || (e.t ?? []).some((k) => k.includes(query))
      const list = emojiData.filter((e) => (emojiCat === '' || e.g === emojiCat) && hit(e))
      for (const e of list.slice(0, 128)) {
        const cell = mkCell(e.u, e.l)
        cells.push(cell)
        grid.appendChild(cell.el)
      }
    } else {
      // catalog 本来就是全量，截断只是把「浏览」砍成了「翻不到底的字母序前几十个」；
      // 全量铺开 ⇒ 视口外的布局/绘制成本由 content-visibility 兜住（CSS 侧），搜索仍是过滤入口
      const names = Object.keys(ICON_PATHS).filter((n) => n.includes(query))
      for (const n of names) {
        const cell = mkCell(`lucide:${n}`, n)
        cells.push(cell)
        grid.appendChild(cell.el)
      }
    }
    markActive()
  }

  /** 最近使用：同一套格子，行在最上（点了也记账——记账归调用方的 onPick） */
  const renderRecent = (): void => {
    recentRow.replaceChildren()
    for (const v of recentOf()) {
      // 名字已不在 catalog 的（vendor 升级后改名）不画——画出来只会是占位问号
      if (isIconRef(v) && !hasIconName(v.slice('lucide:'.length))) continue
      recentRow.appendChild(mkCell(v, v.startsWith('lucide:') ? v.slice('lucide:'.length) : v).el)
    }
  }
  renderRecent()
  // emoji chunk 到了就补网格（默认 tab 是 emoji，不劫持用户正在打的搜索）
  void emojiReady.then(() => {
    if (tab === 'emoji') renderGrid()
  })

  /* ------------------------------------------------------------ 手动面 */

  const manualBox = document.createElement('div')
  manualBox.className = 'icon-picker-manual'
  const manualInput = document.createElement('input')
  manualInput.type = 'text'
  manualInput.className = 'icon-picker-manual-input ui-field'
  manualInput.placeholder = t('ui.iconPicker.manualPlaceholder')
  manualInput.spellcheck = false
  const manualHint = document.createElement('p')
  manualHint.className = 'icon-picker-manual-hint'
  manualHint.textContent = t('ui.iconPicker.manualHint')
  const manualApply = (): void => {
    const v = manualInput.value.trim()
    if (v === '') return
    o.onPick(v)
    if (o.keepOpen) renderIconPicker(host, o)
    else o.layers.closePopover()
  }
  manualInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      manualApply()
    }
  })
  const manualBtn = document.createElement('button')
  manualBtn.type = 'button'
  manualBtn.className = 'ui-btn'
  manualBtn.textContent = t('ui.iconPicker.manualApply')
  manualBtn.addEventListener('click', manualApply)
  manualBox.append(manualInput, manualBtn, manualHint)

  /* ------------------------------------------------------------ 键盘 */

  const markActive = (): void => {
    cells.forEach((c, i) => {
      if (i === active) c.el.dataset.active = '1'
      else delete c.el.dataset.active
    })
  }
  box.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'Escape') {
      // 内嵌（keepOpen）时 Escape 归宿主管（外面那层浮层自己有关闭语义）；
      // 独立浮层时 Escape 就是收起自己
      if (!o.keepOpen) {
        e.stopPropagation()
        o.layers.closePopover()
      }
      return
    }
    if (tab === 'manual' || cells.length === 0) return
    const move = (delta: number): void => {
      e.preventDefault()
      active = Math.min(cells.length - 1, Math.max(0, (active < 0 ? 0 : active) + delta))
      markActive()
      cells[active]?.el.scrollIntoView({ block: 'nearest' })
    }
    if (e.key === 'ArrowRight') move(1)
    else if (e.key === 'ArrowLeft') move(-1)
    else if (e.key === 'ArrowDown') move(GRID_COLS)
    else if (e.key === 'ArrowUp') move(-GRID_COLS)
    else if (e.key === 'Enter') {
      if (active >= 0) {
        e.preventDefault()
        o.onPick(cells[active]!.value)
        if (o.keepOpen) renderIconPicker(host, o)
        else o.layers.closePopover()
      }
    }
  })

  /* ------------------------------------------------------------ 装配 */

  box.append(search, catsRow, recentTitle, recentRow, grid, manualBox)
  setTab('emoji')
  host.replaceChildren(box)
}
