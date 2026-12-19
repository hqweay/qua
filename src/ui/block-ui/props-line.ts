/**
 * **块下属性行**：一条只读投影 ＋ 一次点击进编辑面。
 *
 * 为什么是投影而不是第二个编辑器：值住在 `props`，这一行每次渲染从 `fieldRows`
 * 现算；写入仍然只有一条路（属性面板里的值控件 → `core.props/set-value`）。
 * 这就是它与「把属性写成正文」（`key:: value`）的分界 —— 位置变了，真相没变。
 *
 * 为什么点一下是开面板而不是就地出输入框：行在正文里、只有一行高（虚拟化按定高估），
 * 常驻输入框会把「一行字」变成一排控件，还要处理焦点、IME、重排换掉正在输入的节点。
 * 面板里的值控件是现成的，点过去就落在那一栏上（`focusPropId`）。
 *
 * ⚠️ **值是引用时，值那一段不是「标签」而是「露面」**：它带 `data-ref-to`，
 *    于是「左键打开／⇧ 右槽／⌘ 新 tab／⌥ 看属性」由事件层那一条分支接管
 *    （判据与正文引用、行尾 chip 同一份）。本文件**不实现跳转**：第二份实现＝第二套语义。
 *    整对按钮只兜住「点名字／点空白」那条老路（开面板）。
 * ⚠️ 值文本**只在这里格式化**：gutter 图标、表格列、面板各自有自己的画法，
 *    但「这一行写什么」只有这一份，免得同一块在四个面上给出四种说法。
 * ⚠️ **不画来源徽章**（抽屉值行有「色点＋#名」）：这里是读值的投影面，来源在
 *    这一面没有动作可承接——一枚点用户什么也做不了，还得猜它是什么意思；
 *    归属要编辑时才用得上，点行进面板再看。装饰点还会与块标的身份点撞形。
 */
import { t } from '../../core/infra/msg.ts'
import { assetRefsOf, enginePropText, isEngineProp, propValueText, stampTimeValue, valueItemsOf, valueListOf } from '../../core/index.ts'
import type { BelowFields, FieldRow, PropsLineDensity } from '../../core/index.ts'
import { renderIcon } from '../../view/icons.ts'
import { activateAssetRef, assetRefSummary, assetThumbTextOf, makeAssetThumb } from './asset-value.ts'
import { propRowIconOf } from './props-chrome.ts'
import { durationTextOf, isProgressRow, progressTextOf, progressViewOf, progressVisibleTextOf, renderComputedValue } from './progress-value.ts'

export interface PropsLineDeps {
  /** 点一项（或 `+N`）⇒ 打开属性面板；给了 `propId` 就聚焦那一栏 */
  inspect: (blockId: string, propId?: string) => void
  /** `ref` 值的显示名（目标可能已删，交给调用方兜底） */
  refLabel: (targetId: string) => string
  /** 把一个外态地址交给系统浏览器（与正文外链同一个落点；被拒的文案归那一层） */
  openUrl: (url: string) => void
  /**
   * **这一块此刻用哪一档**（`summary` 一行／`list` 一栏一行）。
   * 由调用方按「默认档 ＋ 这一块的显式覆盖」算好——渲染不认识偏好。
   */
  density?: PropsLineDensity
  /**
   * **改这一块的档**：`'list'` 展开／`'summary'` 收起／`''` 清除覆盖回默认。
   *
   * 三个动作走同一条回调：它们是同一件事（这一块怎么排）的三个取值，
   * 分成三个回调就会有一条忘了接（症状：某个入口点了没反应）。
   */
  onSetMode?: (blockId: string, mode: PropsLineDensity | '') => void
  /** 打开「这一块怎么排」的菜单（三态；`⋯` 与右键共用，浮层归装配层） */
  onMenu?: (blockId: string, anchor: DOMRect) => void
  /** 最多画几**条属性**（其余收成 `+N`）；缺省 3。与「一条值里画几项」是两条轴（后者见 `PROP_VALUE_CHIPS_SHOWN`） */
  cap?: number
}

/**
 * 一行属性画成什么字（**这一行的唯一格式化点**）。
 *
 * 空值不进来（`belowFieldsFor` 只给有值的行），所以这里不做「待填」分支；
 * 选项已删/作用域隐藏时保留旧名并标注 —— 与面板同一条兜底。
 */
export function fieldRowText(row: FieldRow, refLabel: (id: string) => string): string {
  // 引擎行先于 kind 分支：合成定义的 kind 只是兜底，走到 date 分支会把毫秒数画成日期串
  if (isEngineProp(row.propId)) return enginePropText(row.propId, Number(row.value))
  /**
   * 进度格式：`detail` 是比率值的分子／分母，`target` 是定义块上的比较基准。
   * 两者都无时值就是 0..1 的比率，只显示百分比（手填百分比走这条）。
   * 空域（`total === 0`）是「—」而不是 0%：没有可数的东西，和「一个都没完成」是两件事。
   */
  if (isProgressRow(row)) return progressTextOf(progressViewOf(row.value, row.detail, row.target), row.duration === true, row.unit)
  // 派生（汇总／公式）的「算不出数」与进度同一条口径：显式「—」，不是空白
  if ((row.rollup || row.formula) && row.value === undefined) return '—'
  // 时长格式：规范分钟数按量级自动选单位（与面板同一份投影 `durationTextOf`）
  if (row.duration && typeof row.value === 'number' && Number.isFinite(row.value)) {
    return durationTextOf(row.value)
  }
  // 手配/继承单位：裸数后缀（只贴显示，值仍是裸数；多值在 effectiveUnitOf 已排除）
  if (row.unit && row.kind === 'number' && typeof row.value === 'number' && Number.isFinite(row.value)) {
    return `${row.value} ${row.unit}`
  }
  if (row.kind === 'select') {
    if (row.cardinality === 'many') return (row.currentChoiceLabels ?? []).join('、')
    return row.currentChoiceLabel ?? t('ui.props.choice.deleted')
  }
  if (row.kind === 'checkbox') {
    return row.value === true ? t('ui.props.checkboxOn') : t('ui.props.checkboxOff')
  }
  /**
   * **多值在这里也只有一个读法：读成列表再逐项格式化。**
   * 直接 `String(value)` 会把数组压成 `a,b` —— 显示面看起来像「一个名叫 a,b 的值」，
   * 读者与下一次写入都会把它当单值（List 就这么被抹掉了）。
   * 逐项都问 core 的唯一判据（`propValueText`）：id 值的 kind 翻名字，翻不动原样。
   */
  if (row.cardinality === 'many') {
    return valueItemsOf(row.value)
      .map((v) => propValueText({ id: row.propId, kind: row.kind }, v, { refLabel }) ?? String(v))
      .join('、')
  }
  if (row.value === undefined || row.value === null || row.value === '') return ''
  /**
   * 日期/日期时间按**值形状**投影（日值不画时钟、带刻的不吞时刻）；认不出的形状
   * 原样显示——数据不静默消失。与元数据/表格共用同一档（`stampTimeValue`）。
   */
  if (row.kind === 'date') return stampTimeValue(row.value) ?? String(row.value)
  return propValueText({ id: row.propId, kind: row.kind }, row.value, { refLabel }) ?? String(row.value)
}

/**
 * **一条多值在块下行画几枚**。
 *
 * 判据是「两枚典型标签 ＋ 计数徽章落在 24ch 以里」（见 `.blk-prop-value` 的宽度）：
 * 三枚时第四枚起会被静默裁掉——那种截断读作「这个值只有三项」，是投影在说谎。
 * 所以先在能装下的额度里画前几枚，**超出多少不靠裁、靠计数徽章说**。
 */
export const PROP_VALUE_CHIPS_SHOWN = 2

/** 同一行里资产是 1em 缩略图，比 chip 窄；3 枚仍放得下，沿用原判据 */
export const PROP_VALUE_ASSETS_SHOWN = 3

export interface ValueChipItem {
  text: string
  /** 值是引用时带上目标 id：每一枚 chip 各带自己的 `data-ref-to` */
  refId?: string
  /** `text` 的 url 格式：每一枚各自可点 */
  url?: string
}

/**
 * 多值的**全量**项投影（纯函数，不碰 DOM）。
 *
 * 为什么全量而不是「已经截好的前两枚」：截断的**额度**是版面的决定，
 * 而「一共有几项」是语义——两者必须分开算，否则计数会跟着标签长度漂。
 * 顺序沿用值的规范序（select 走选项兄弟序），不重排、不按频率取。
 */
export function valueChipItemsOf(row: FieldRow, refLabel: (id: string) => string): ValueChipItem[] {
  if (row.kind === 'select') return (row.currentChoiceLabels ?? []).map((text) => ({ text }))
  if (row.kind === 'ref') {
    // 名字问 core 的唯一判据；`refId` 留原值——每一枚 chip 各带自己的 `data-ref-to`
    return valueListOf(row.value).map((id) => ({ text: propValueText({ id: row.propId, kind: row.kind }, id, { refLabel }) ?? id, refId: id }))
  }
  const asUrl = row.kind === 'text' && row.format === 'url'
  return valueItemsOf(row.value).map((v) => ({
    text: String(v),
    ...(asUrl ? { url: String(v) } : {}),
  }))
}

/**
 * 多值在块下行的露面：一行 chips（不换行；引用项各自带 `data-ref-to`）。
 *
 * `text`／`number` 的 chips 只是分段，不承载任何跳转 —— 它们的值是字面量，
 * `data-ref-to` 挂上去会让「点一个数字」去开别的块。
 *
 * **装不下的项收成计数徽章**（总项数，不是剩余项数）：chip 自己可以省略号缩字，
 * 但「还有几项」必须与当前宽度无关。徽章是值里的最后一个 flex 项且不收缩，
 * 所以被裁的永远是 chip、不会是计数。
 */
export function visibleWindowIndices(total: number, cap: number): number[] {
  if (total <= 0 || cap <= 0) return []
  return Array.from({ length: Math.min(total, cap) }, (_, i) => i)
}

function appendValueChips(value: HTMLElement, row: FieldRow, deps: PropsLineDeps): void {
  const items = valueChipItemsOf(row, deps.refLabel)
  const shown = visibleWindowIndices(items.length, PROP_VALUE_CHIPS_SHOWN)
  const box = document.createElement('span')
  box.className = 'blk-prop-chips'
  for (const index of shown) {
    const item = items[index]!
    const chip = document.createElement('span')
    chip.className = 'blk-prop-chip ui-ellipsis'
    chip.textContent = item.text
    chip.dataset.valueIndex = String(index)
    if (item.refId !== undefined && item.refId !== '') {
      chip.dataset.refTo = item.refId
      chip.classList.add('blk-prop-ref')
    } else if (item.url !== undefined && item.url !== '') {
      chip.dataset.openUrl = item.url
      chip.classList.add('blk-prop-url')
    }
    box.appendChild(chip)
  }
  value.appendChild(box)
  if (items.length > PROP_VALUE_CHIPS_SHOWN) {
    value.dataset.tip = t('ui.props.valueAllTip', {
      n: items.length,
      list: items.map((item) => item.text).join('、'),
    })
    appendValueCount(value, items.length)
  }
}

/**
 * 值内截断的计数徽章：**写总项数**（`5 项`），不写剩余数（`+3`）。
 *
 * 两种写法的差别不是口味：剩余数只有「画了几枚」确定时才对，而 chip 会被压缩、
 * 窗口宽度会变；总项数是值本身的事实，任何版面下都成立。
 * 不另挂点击监听：它冒泡到整对按钮，落点就是「打开面板并聚焦这一栏」——
 * 与点名字、点空白同一条路（值内唯一例外是引用与链接，各归各的落点）。
 */
function appendValueCount(value: HTMLElement, total: number): void {
  const badge = document.createElement('span')
  badge.className = 'blk-prop-count'
  badge.textContent = t('ui.props.valueCount', { n: total })
  value.appendChild(badge)
}

export interface AssetValueDeps {
  blockId: string
  inspect: (blockId: string, propId?: string) => void
  openUrl: (url: string) => void
  size?: 'line' | 'card'
  cap?: number
}

/**
 * **asset 属性的读值投影**（块下属性行与卡片属性行共用这一份）。
 *
 * 图就是值本身，不是一串地址：图值画缩略图，非图片画文件 chip，缺失/在途画状态 chip；
 * 点一枚＝这枚资产自己的动作（lightbox／外链／详情），`⌥`＝看宿主块属性，与正文原子
 * 同一份判据。多值只画前 `cap` 枚，超出的用总数徽章说明；原值留在 `data-tip`。
 * 返回 false ＝ 这格没有可画的引用，由调用方决定回落文本格式化。
 */
export function appendAssetThumbValue(value: HTMLElement, row: FieldRow, deps: AssetValueDeps): boolean {
  if (row.kind !== 'asset') return false
  const refs = assetRefsOf(row.value)
  if (refs.length === 0) return false
  const cap = deps.cap ?? PROP_VALUE_ASSETS_SHOWN
  value.classList.remove('ui-ellipsis')
  value.classList.add('blk-prop-multi')
  const box = document.createElement('span')
  box.className = 'blk-prop-assets'
  const shown = visibleWindowIndices(refs.length, cap)
  for (const index of shown) {
    const ref = refs[index]!
    const thumb = makeAssetThumb(ref, { size: deps.size ?? 'line' })
    thumb.dataset.valueIndex = String(index)
    if (index === 0) thumb.dataset.primary = '1'
    thumb.addEventListener('click', (e) => {
      e.stopPropagation()
      const focusColumn = () => deps.inspect(deps.blockId, row.propId)
      if (e.altKey) focusColumn()
      else activateAssetRef(ref, { label: row.label, openUrl: deps.openUrl, onDetails: focusColumn })
    })
    box.appendChild(thumb)
  }
  value.appendChild(box)
  value.dataset.tip = refs.map((ref) => assetRefSummary(ref)).join('、')
  if (refs.length > cap) appendValueCount(value, refs.length)
  return true
}

/** 这一档此刻真正画出来的行（摘要档按 cap 截，清单档全画）——渲染与查找同一份判据。 */
export function propsLineRowsOf(
  data: BelowFields,
  density: PropsLineDensity = 'summary',
  cap = 3,
): readonly FieldRow[] {
  return density === 'list' ? data.rows : data.rows.slice(0, cap)
}

/** 一行值在块下行里画成哪几段可见文字（多值/多资产按当前显示额度拆段）。 */
export interface PropsValueSegment {
  text: string
  part: 'value' | 'chip' | 'asset'
  /** 多值 chip 或多资产缩略图的下标；`value` 段省略 */
  index?: number
}

export function propsLineValueSegmentsOf(
  row: FieldRow,
  refLabel: (id: string) => string,
): PropsValueSegment[] {
  if (isProgressRow(row)) {
    const text = progressVisibleTextOf(row)
    return text === '' ? [] : [{ part: 'value', text }]
  }
  if (row.kind === 'asset') {
    const refs = assetRefsOf(row.value)
    if (refs.length > 0) {
      const out: PropsValueSegment[] = []
      refs.forEach((ref, index) => {
        const text = assetThumbTextOf(ref)
        if (text !== '') out.push({ part: 'asset', index, text })
      })
      return out
    }
    const text = fieldRowText(row, refLabel)
    return text === '' ? [] : [{ part: 'value', text }]
  }
  if (row.cardinality === 'many') {
    const out: PropsValueSegment[] = []
    valueChipItemsOf(row, refLabel).forEach((item, index) => {
      if (item.text !== '') out.push({ part: 'chip', index, text: item.text })
    })
    return out
  }
  const text = fieldRowText(row, refLabel)
  return text === '' ? [] : [{ part: 'value', text }]
}

export function renderPropsLine(
  blockId: string,
  data: BelowFields,
  into: HTMLElement,
  deps: PropsLineDeps,
): void {
  const cap = deps.cap ?? 3
  const list = (deps.density ?? 'summary') === 'list'
  /**
   * **画几行与「画什么」是同一件事**：行数由 `belowFieldsRows` 给（与虚拟化估高
   * 同一个函数），`list` 时每栏占一行、`summary` 时全部挤在一行里。
   */
  const rows = propsLineRowsOf(data, deps.density, cap)
  into.replaceChildren()
  into.dataset.propsDensity = list ? 'list' : 'summary'

  if (list) {
    /**
     * **一栏一行**：名字与值各占一段，值靠右（`ui-ellipsis` 截断）。
     * 这一档存在的理由是「读全」——所以不设 cap，也不再有 `+N`；
     * 唯一的多余入口是「收起」（只在这个 list 来自单块展开时出现）。
     */
    for (const row of rows) {
      const pair = pairOf(blockId, row, deps)
      pair.classList.add('blk-prop--row')
      into.appendChild(pair)
    }
    /**
     * **待填不逐栏画行**：空值没有可投影的东西，画「名 · 待填」会让空栏的出现
     * 取决于兄弟属性有没有值（单独时整格不出、有了兄弟就冒出一排空行）。
     * 只收成一行聚合条数（与管理档同一个计数件），点它开面板去填——要逐栏填，
     * 面板/管理档展开才是那一面。行数与 `belowFieldsRows` 同一份口径。
     */
    if (data.pending > 0) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'blk-prop-more'
      btn.dataset.propPending = '1'
      btn.textContent = t('ui.props.managePending', { n: data.pending })
      btn.dataset.tip = t('ui.props.managePendingHint')
      btn.addEventListener('click', () => deps.inspect(blockId))
      into.appendChild(btn)
    }
    /*
     * **不摆「收起」按钮**：它会独占一行，而估高是按「行数 × 行高」算的——
     * 多出来的那一行没人算，滚动条就会偏小。三个动作（跟随默认／一行／一栏一行）
     * 统一由行尾那颗 `⋯` 的菜单承担；`+N` 保留成「一栏一行」的快捷入口。
     */
    appendModeButton(blockId, into, deps)
    return
  }

  into.dataset.tip = t('ui.props.lineHint')
  rows.forEach((row, i) => {
    if (i > 0) {
      const sep = document.createElement('span')
      sep.className = 'blk-prop-sep'
      sep.textContent = '·'
      sep.setAttribute('aria-hidden', 'true')
      into.appendChild(sep)
    }
    into.appendChild(pairOf(blockId, row, deps))
  })

  /**
   * `+N` ＝ **没画出来的有值行**；空值不进读投影（显式白名单另算，入口仍在这里）。
   *
   * 点它**就地展开**（不再跳面板）：摘要是「帮我认出这块」，展开是「让我读完它」——
   * 后者是同一块上的第二个意图，用动作表达，不要求用户先去设置里改档。
   */
  const more = data.rows.length - rows.length + data.pending
  if (more > 0) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'blk-prop-more'
    btn.dataset.propExpand = blockId
    btn.textContent = t('ui.props.lineMore', { n: more })
    btn.dataset.tip = t('ui.props.lineMoreHint')
    btn.addEventListener('click', () => {
      if (deps.onSetMode) deps.onSetMode(blockId, 'list')
      else deps.inspect(blockId)
    })
    into.appendChild(btn)
  }
  appendModeButton(blockId, into, deps)
}

/**
 * 行尾那颗「这一块怎么排」（三态菜单的入口）。
 *
 * 为什么每块都给、且不依赖有没有被截断：**覆盖必须双向**——只有 `+N` 时，
 * 一个只有两栏的块在 `list` 默认下永远收不回去，而一个满栏的块在 `summary`
 * 下也没有「回到默认」的路。这颗按钮只在悬停/聚焦时显形，不占阅读时的视觉。
 */
function appendModeButton(blockId: string, into: HTMLElement, deps: PropsLineDeps): void {
  if (!deps.onMenu) return
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'blk-prop-mode'
  btn.dataset.propMode = blockId
  btn.dataset.tip = t('ui.props.lineMode')
  btn.setAttribute('aria-haspopup', 'menu')
  btn.textContent = '⋯'
  btn.addEventListener('click', () => deps.onMenu?.(blockId, btn.getBoundingClientRect()))
  into.appendChild(btn)
}

/**
 * 一对「名字 值」（摘要与清单共用，只有排布不同）。
 *
 * 抽出来的原因是命中区：值那一段可能是引用（`data-ref-to`），整对按钮让位给它——
 * 两条画法各写一遍，迟早有一条忘了让位，症状是「点值开面板了」。
 */
function pairOf(blockId: string, row: FieldRow, deps: PropsLineDeps): HTMLElement {
  const pair = document.createElement('button')
  pair.type = 'button'
  pair.className = 'blk-prop'
  pair.dataset.propId = row.propId
  const ico = document.createElement('span')
  ico.className = 'prop-field-ico blk-prop-ico'
  ico.setAttribute('aria-hidden', 'true')
  renderIcon(ico, propRowIconOf(row), 'list', 'sm')
  const name = document.createElement('span')
  name.className = 'blk-prop-name'
  name.textContent = row.label
  const value = document.createElement('span')
  value.className = 'blk-prop-value ui-ellipsis'
  /**
   * **多值画成一行 chips**（`select`／`ref`／`text`／`number`；`asset` 走缩略图那一支）。
   *
   * 为什么是 chips 而不是「a、b」一句话：块下行是**读值**的投影面，一串逗号串
   * 读不出「这是几项」，而 chips 让每一项各占一段、引用项各自可点（`data-ref-to`）。
   * 它必须**不换行**：这一行的行高是虚拟化估高的输入（268 的判据是「行数 × 行高」），
   * 一换行就多出一行没人算，滚动条会系统性偏小。
   */
  const manyChips = row.cardinality === 'many' && row.kind !== 'asset'
  /**
   * **进度值是「进度件＋分数」**，不是一句话：整段换成只读进度件，走与属性面板、
   * 表格格**同一份路由** `renderComputedValue`（条／环／点阵按配置画法分派）。
   * 此前这里写死条渲染、是环诞生时漏接的一支入口——配置了环在块下只剩条，
   * 与「同一份画法」的注释自相矛盾。`ui-ellipsis` 让位给它自己的收缩分配
   * （分数不缩、百分比可省；环 20px 与条同高、不撑行高）。
   */
  if (isProgressRow(row)) {
    value.classList.remove('ui-ellipsis')
    value.classList.add('blk-prop-progress')
    value.appendChild(renderComputedValue(row))
  } else if (row.kind === 'asset') {
    /**
     * **asset 值画成露面，不画裸 hash／裸链接**：这一行是「读值」的投影面，
     * 一枚 1em 高的行内缩略图不改变行高（估高按行数 × 定高，多一行就漏算）。
     * 多值最多画三枚；超出的项由计数徽章报总数，原值留在 `data-tip` 里。
     */
    if (
      !appendAssetThumbValue(value, row, {
        blockId,
        inspect: deps.inspect,
        openUrl: deps.openUrl,
        size: 'line',
      })
    ) {
      value.textContent = fieldRowText(row, deps.refLabel)
    }
  } else if (manyChips) {
    value.classList.remove('ui-ellipsis')
    value.classList.add('blk-prop-multi')
    appendValueChips(value, row, deps)
  } else {
    value.textContent = fieldRowText(row, deps.refLabel)
    // 汇总待定（域还没装齐）：「—」呼吸提示在装，与空域的静态「—」分开（样式在 blocks.css）
    if (row.pending) {
      value.classList.add('prop-pending')
      value.setAttribute('aria-busy', 'true')
    }
  }
  /**
   * **值是引用 ⇒ 值本身是一枚「指向某块的露面」**（`data-ref-to` 是应用里唯一的判据）。
   *
   * 这一行画在 `.blk` 里，也就在编辑器宿主内 ⇒ 事件层那一条分支把左键／⇧／⌘／⌥
   * 全套接上，这里一个事件都不挂。此前它是一段纯文本：点了只会冒泡到整对按钮去开面板，
   * 所以「引用打不开」。
   *
   * 多值的每一枚 chip 各自带 `data-ref-to`（由 `appendValueChips` 挂）——
   * 整格只挂一次会让「点第二枚去第一块」变成静默的错误。
   */
  if (!manyChips && row.kind === 'ref' && row.value !== undefined && row.value !== null && row.value !== '') {
    value.dataset.refTo = String(row.value)
    value.classList.add('blk-prop-ref')
  }
  /**
   * **值是 `text` 的 url 格式 ⇒ 值本身是一条链接**（单值；多值在 chips 里逐枚挂）。
   *
   * 与 ref 同构但不共用判据：ref 的 `data-ref-to` 说「zoom 到某个块」，
   * 这里的 `data-open-url` 说「把这个地址交给系统浏览器」——挂错了判据，
   * 点一个链接会跳进某块，或者反过来。
   */
  if (
    !manyChips &&
    row.kind === 'text' &&
    row.format === 'url' &&
    row.value !== undefined &&
    row.value !== null &&
    row.value !== ''
  ) {
    value.dataset.openUrl = String(row.value)
    value.classList.add('blk-prop-url')
  }
  pair.append(ico, name, value)
  pair.addEventListener('click', (e) => {
    const hit = e.target as HTMLElement | null
    // 值那一段是引用：点击归事件层（去目标块），整对按钮不抢这一下
    if (hit?.closest('[data-ref-to]')) return
    // 值那一段是链接：交给系统浏览器（白名单与被拒文案都在那一层）
    const urlEl = hit?.closest<HTMLElement>('[data-open-url]')
    if (urlEl?.dataset.openUrl) {
      deps.openUrl(urlEl.dataset.openUrl)
      return
    }
    deps.inspect(blockId, row.propId)
  })
  return pair
}

/**
 * **块的「属性行怎么排」变了** —— 投影面的失效通道。
 *
 * 档位住在设备偏好里，写点（视图选项 / 行尾 `⋯`）会走 `refreshLayout`，那条路重画
 * 的是**编辑器**；卡片读态不是编辑器（它是一份投影），没人告诉它重画 ⇒ 改了档卡片
 * 还按旧档画（摘要 vs 一栏一行，进编辑那一下高度跳一行）。写到 pref 的那一处发一条，
 * 读面自己决定重画哪一张。
 *
 * `blockId === null` ⇒ 默认档变了，所有块都受影响。
 */
type PropsLineModeListener = (blockId: string | null) => void
const modeListeners = new Set<PropsLineModeListener>()

export function onPropsLineModeChange(fn: PropsLineModeListener): () => void {
  modeListeners.add(fn)
  return () => {
    modeListeners.delete(fn)
  }
}

export function notifyPropsLineModeChange(blockId: string | null): void {
  for (const fn of [...modeListeners]) fn(blockId)
}
