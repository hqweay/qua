/**
 * **属性值的读投影**：一句 `FieldRow` 在阅读面上长什么样，只在这里回答。
 *
 * 块下属性行与卡片属性行共用这一份：值是什么（文本／chips／进度件／资产缩略图／
 * 文件 chip／缺失 chip）、点哪儿（引用／外链／资产动作／
 * 开检视卡）都不随表面变；块下行压缩多值，画廊卡完整换行。
 * 唯一例外是单值引用的点击：块下行在编辑器里，修饰键语义由编辑器事件层接管；
 * 卡片面注入 `openRef` 自己接。属性行本身的名字/图标/行高不归这里。
 */
import { t } from '../../core/infra/msg.ts'
import { assetRefsOf, enginePropText, isEngineProp, propValueText, stampTimeValue, valueItemsOf, valueListOf } from '../../core/index.ts'
import type { FieldRow } from '../../core/index.ts'
import { activateAssetRef, assetRefSummary, makeAssetThumb } from './asset-value.ts'
import { durationTextOf, isProgressRow, progressTextOf, progressViewOf, renderComputedValue } from './progress-value.ts'

/** 两个阅读面的密度档：`line`＝块下单行定高（1em 图、不换行）；`card`＝卡片属性行 */
export type FieldValueSurface = 'line' | 'card'

export interface FieldValueDeps {
  blockId: string
  refLabel: (id: string) => string
  openUrl: (url: string) => void
  inspect: (blockId: string, propId?: string) => void
  surface: FieldValueSurface
  /**
   * 单值引用的点击。块下属性行省略：让点击冒泡到编辑器事件层接修饰键；
   * 卡片面注入自己的打开动作（⇧／⌘ 的落点也由它决定）。
   */
  openRef?: (targetId: string, e: MouseEvent) => void
  /** 显式白名单里的待填行（卡片），画统一占位而非空值 */
  pending?: boolean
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
 * **一条多值画几枚**。判据是「两枚典型标签 ＋ 计数徽章落在 24ch 以里」：
 * 三枚时第四枚起会被静默裁掉——那种截断读作「这个值只有三项」，是投影在说谎。
 * 先在能装下的额度里画前几枚，**超出多少不靠裁、靠计数徽章说**。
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
    return valueListOf(row.value).map((id) => ({
      text: propValueText({ id: row.propId, kind: row.kind }, id, { refLabel }) ?? id,
      refId: id,
    }))
  }
  const asUrl = row.kind === 'text' && row.format === 'url'
  return valueItemsOf(row.value).map((v) => ({
    text: String(v),
    ...(asUrl ? { url: String(v) } : {}),
  }))
}

export function visibleWindowIndices(total: number, cap: number): number[] {
  if (total <= 0 || cap <= 0) return []
  return Array.from({ length: Math.min(total, cap) }, (_, i) => i)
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

function appendValueChips(value: HTMLElement, row: FieldRow, deps: FieldValueDeps): boolean {
  const items = valueChipItemsOf(row, deps.refLabel)
  if (items.length === 0) return false
  const shown = visibleWindowIndices(items.length, deps.surface === 'card' ? items.length : PROP_VALUE_CHIPS_SHOWN)
  const box = document.createElement('span')
  box.className = 'blk-prop-chips'
  for (const index of shown) {
    const item = items[index]!
    const chip = document.createElement('span')
    chip.className = deps.surface === 'card' ? 'blk-prop-chip' : 'blk-prop-chip ui-ellipsis'
    chip.textContent = item.text
    chip.dataset.valueIndex = String(index)
    if (item.refId !== undefined && item.refId !== '') {
      chip.dataset.refTo = item.refId
      chip.classList.add('blk-prop-ref')
      if (deps.openRef) {
        const targetId = item.refId
        chip.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          deps.openRef!(targetId, e)
        })
      }
    } else if (item.url !== undefined && item.url !== '') {
      chip.dataset.openUrl = item.url
      chip.classList.add('blk-prop-url')
      const url = item.url
      chip.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        deps.openUrl(url)
      })
    }
    box.appendChild(chip)
  }
  value.appendChild(box)
  if (items.length > shown.length) {
    value.dataset.tip = t('ui.props.valueAllTip', {
      n: items.length,
      list: items.map((item) => item.text).join('、'),
    })
    appendValueCount(value, items.length)
  }
  return true
}

/**
 * **asset 属性的读值投影**：图就是值本身，不是一串地址。
 *
 * 图值画缩略图，非图片画文件 chip，缺失/在途画状态 chip；点一枚＝这枚资产自己的
 * 动作（lightbox／外链／详情），`⌥`＝看宿主块属性，与正文原子同一份判据。
 * 多值只画前 `cap` 枚，超出的用总数徽章说明；原值留在 `data-tip`。
 */
function appendAssetThumbs(value: HTMLElement, row: FieldRow, deps: FieldValueDeps): boolean {
  const refs = assetRefsOf(row.value)
  if (refs.length === 0) return false
  value.classList.add('blk-prop-multi')
  const box = document.createElement('span')
  box.className = 'blk-prop-assets'
  const shown = visibleWindowIndices(refs.length, deps.surface === 'card' ? refs.length : PROP_VALUE_ASSETS_SHOWN)
  for (const index of shown) {
    const ref = refs[index]!
    const thumb = makeAssetThumb(ref, { size: deps.surface === 'line' ? 'line' : 'card' })
    thumb.dataset.valueIndex = String(index)
    if (index === 0) thumb.dataset.primary = '1'
    thumb.addEventListener('click', (e) => {
      e.stopPropagation()
      const focusColumn = () => deps.inspect(deps.blockId, row.propId)
      if (e.altKey) focusColumn()
      else activateAssetRef(ref, row, thumb, { openUrl: deps.openUrl, onDetails: focusColumn })
    })
    box.appendChild(thumb)
  }
  value.appendChild(box)
  value.dataset.tip = refs.map((ref) => assetRefSummary(ref)).join('、')
  if (refs.length > shown.length) appendValueCount(value, refs.length)
  return true
}

/**
 * **把一条属性值画进 `value`**（块下属性行与卡片属性行唯一的渲染入口）。
 *
 * 顺序是语义优先级：待填 → 进度件 → asset 缩略图／文件 chip → 多值 chips →
 * 单值文本（引用／外链各带自己的落点）。`surface` 决定多值密度与
 * 引用点击的归属（见 `FieldValueDeps`），不改任何分支语义。
 * 返回是否画出了可见内容（空文本由卡片跳过整行，块下行仍保留标签）。
 */
export function renderFieldValue(value: HTMLElement, row: FieldRow, deps: FieldValueDeps): boolean {
  value.replaceChildren()
  value.classList.remove('blk-prop-multi', 'blk-prop-progress', 'prop-value-assets')
  if (deps.pending) {
    value.textContent = t('ui.props.pending')
    return true
  }
  if (isProgressRow(row)) {
    value.classList.remove('ui-ellipsis')
    value.classList.add('blk-prop-progress')
    value.appendChild(renderComputedValue(row))
    return true
  }
  if (row.kind === 'asset') {
    if (appendAssetThumbs(value, row, deps)) {
      value.classList.add('prop-value-assets')
      return true
    }
    value.textContent = fieldRowText(row, deps.refLabel)
    return value.textContent !== ''
  }
  if (row.cardinality === 'many') {
    if (!appendValueChips(value, row, deps)) return false
    value.classList.remove('ui-ellipsis')
    value.classList.add('blk-prop-multi')
    return true
  }
  value.textContent = fieldRowText(row, deps.refLabel)
  // 汇总待定（域还没装齐）：「—」呼吸提示在装，与空域的静态「—」分开（样式在 blocks.css）
  if (row.pending) {
    value.classList.add('prop-pending')
    value.setAttribute('aria-busy', 'true')
  }
  if (row.kind === 'ref' && row.value !== undefined && row.value !== null && row.value !== '') {
    const targetId = String(row.value)
    value.dataset.refTo = targetId
    value.classList.add('blk-prop-ref')
    if (deps.openRef) {
      value.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        deps.openRef!(targetId, e)
      })
    }
  }
  if (row.kind === 'text' && row.format === 'url' && row.value !== undefined && row.value !== null && row.value !== '') {
    const url = String(row.value)
    value.dataset.openUrl = url
    value.classList.add('blk-prop-url')
    value.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      deps.openUrl(url)
    })
  }
  return value.textContent !== '' || value.childElementCount > 0
}
