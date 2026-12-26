/**
 * **块下属性行**：一条只读投影 ＋ 一次点击进编辑面。
 *
 * 为什么是投影而不是第二个编辑器：值住在 `props`，这一行每次渲染从 `fieldRows`
 * 现算；写入仍然只有一条路（属性面板里的值控件 → `core.props/set-value`）。
 * 这就是它与「把属性写成正文」（`key:: value`）的分界 —— 位置变了，真相没变。
 *
 * 为什么点一下是开面板而不是就地出输入框：行在正文里、按行高估占位（list 长值可换行，
 * 窗口内由实测回填），常驻输入框会把「一行字」变成一排控件，还要处理焦点、IME、
 * 重排换掉正在输入的节点。
 * 面板里的值控件是现成的，点过去就落在那一栏上（`focusPropId`）。
 *
 * ⚠️ **值是引用时，值那一段不是「标签」而是「露面」**：它带 `data-ref-to`，
 *    该行是独立编辑岛，不能等待外层 click；值点击通过回调交给正文共用的导航入口，
 *    不重复实现「左键打开／⇧ 右槽／⌘ 新 tab／⌥ 看属性」语义。
 *    点名字／点空白仍只开面板。
 * ⚠️ 值投影归 `field-value.ts`（与卡片属性行共用一份）：这里只排块下行的
 *    名字／图标／点击落点，值是什么、画几项、怎么点由那份渲染器决定。
 * ⚠️ **不画来源徽章**（抽屉值行有「色点＋#名」）：这里是读值的投影面，来源在
 *    这一面没有动作可承接——一枚点用户什么也做不了，还得猜它是什么意思；
 *    归属要编辑时才用得上，点行进面板再看。装饰点还会与块标的身份点撞形。
 */
import { t } from '../../core/infra/msg.ts'
import { assetRefsOf } from '../../core/index.ts'
import type { BelowFields, FieldRow, PropsLineDensity } from '../../core/index.ts'
import { renderIcon } from '../../view/icons.ts'
import { assetThumbTextOf } from './asset-value.ts'
import { fieldRowText, renderFieldValue, valueChipItemsOf } from './field-value.ts'
import { propRowIconOf } from './props-chrome.ts'
import { isProgressRow, progressVisibleTextOf } from './progress-value.ts'

export interface PropsLineDeps {
  /** 点一项（或 `+N`）⇒ 打开属性面板；给了 `propId` 就聚焦那一栏 */
  inspect: (blockId: string, propId?: string) => void
  /** `ref` 值的显示名（目标可能已删，交给调用方兜底） */
  refLabel: (targetId: string) => string
  /** 把一个外态地址交给系统浏览器（与正文外链同一个落点；被拒的文案归那一层） */
  openUrl: (url: string) => void
  /** 属性投影属于独立编辑岛，引用点击交给与正文共用的导航入口。 */
  openRef: (targetId: string, event: MouseEvent, el: HTMLElement) => void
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
     * **一栏一行**：图标 + 属性名 + 「：」 + 值从左往右排；列宽由 CSS grid 统一
     * （父格 subgrid），冒号落同列、值列起点一致，长值在值列内换行。
     * 这一档存在的理由是「读全」——所以不设 cap，也不再有 `+N`。
     */
    for (const row of rows) {
      const pair = pairOf(blockId, row, deps, true)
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
    btn.dataset.tip = t(deps.onSetMode ? 'ui.props.lineMoreHint' : 'ui.block.properties')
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
 * 抽出来的原因是命中区：值那一段可能是引用（`data-ref-to`），整对按钮把它送到导航入口——
 * 两条画法各写一遍，迟早有一条忘了让位，症状是「点值开面板了」。
 */
function pairOf(blockId: string, row: FieldRow, deps: PropsLineDeps, withColon = false): HTMLElement {
  const pair = document.createElement('button')
  pair.type = 'button'
  pair.className = 'blk-prop'
  pair.dataset.propId = row.propId
  pair.dataset.tip = row.label
  const ico = document.createElement('span')
  ico.className = 'prop-field-ico blk-prop-ico'
  ico.setAttribute('aria-hidden', 'true')
  renderIcon(ico, propRowIconOf(row), 'list', 'sm')
  const name = document.createElement('span')
  name.className = 'blk-prop-name ui-ellipsis'
  name.textContent = row.label
  const value = document.createElement('span')
  value.className = 'blk-prop-value ui-ellipsis'
  renderFieldValue(value, row, {
    blockId,
    refLabel: deps.refLabel,
    openUrl: deps.openUrl,
    inspect: deps.inspect,
    surface: 'line',
  })
  if (withColon) {
    // 冒号是 list 档的对齐锚：它独占 grid 一列，落在属性名列右端（summary 不生成，外观不变）
    const colon = document.createElement('span')
    colon.className = 'blk-prop-colon'
    colon.setAttribute('aria-hidden', 'true')
    colon.textContent = '：'
    pair.append(ico, name, colon, value)
  } else {
    pair.append(ico, name, value)
  }
  pair.addEventListener('click', (e) => {
    const hit = e.target as HTMLElement | null
    const ref = hit?.closest<HTMLElement>('[data-ref-to]')
    if (ref?.dataset.refTo) {
      e.preventDefault()
      e.stopPropagation()
      deps.openRef(ref.dataset.refTo, e, ref)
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
