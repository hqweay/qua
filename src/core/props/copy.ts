/**
 * **复制一条属性定义**（标签专属属性的「复制为本标签专属」）。
 *
 * 复制的是 **schema**，不是值：kind／format／基数／选项／默认值／ref 候选域与看法、
 * 编辑位置、图标。新定义拿到新 `propId` 与新选项记录 id；`_default` 指向选项的那
 * 一份要跟着重映射。`_use` 不复制——唯一用途（任务状态等）复刻第二份会撞唯一性。
 * 来源（`_rollup`／`_formula`）同样不复制：两者都引用别条定义的 id，复刻会先天悬空
 * （与既有汇总不复制同一条口径）；`duration` 格式随来源一起摘（见下）。
 *
 * 值不住在这里：成员块上的 `props[oldPropId]` 一个字节不动，新属性从空开始。
 */
import { ICON_PROP, prop, type Block, type BlockProps } from '../model/model.ts'
import {
  CARDINALITY_PROP,
  DEFAULT_PROP,
  EXCLUSIVE_TO_PROP,
  FORMAT_PROP,
  REF_VIEW_PROP,
  UI_POSITION_PROP,
  allChoicesOf,
  cardinalityOf,
  formatOf,
  isDefaultValue,
  mkPropDef,
  newChoiceId,
  propKindOf,
  propLabel,
  refViewOf,
  setChoices,
  uiPositionOf,
} from './props.ts'
import { REF_DOMAIN_PROP, refDomainOf } from './ref-domain.ts'
import { DURATION_FORMAT } from './formula.ts'
import { UNIT_PROP, isUnitValue } from './props.ts'

/**
 * 造一条与 `source` 同 schema 的新定义，`_exclusiveTo = ownerTagId`。
 *
 * ⚠️ **选项 id 必须换新**：两个定义共用记录 id 时，按 id 反查定义会撞第一条。
 *    `_default` 里指向旧选项 id 的那一格按同一张映射表改。
 */
export function copyPropDefShape(source: Block, ownerTagId: string): Block {
  const kind = propKindOf(source)
  const extra: BlockProps = { [EXCLUSIVE_TO_PROP]: ownerTagId }

  const fmt = formatOf(source)
  // duration 格式只对「时长公式」的规范分钟数有意义（来源不复制，见下）：
  // 带到手工数字定义上会把裸数画成时长，属错位，摘掉。progress 格式对手填 number 仍是合法画法，照常复制。
  if (fmt !== undefined && fmt !== DURATION_FORMAT) extra[FORMAT_PROP] = fmt
  if (cardinalityOf(source) === 'many') extra[CARDINALITY_PROP] = 'many'
  const icon = prop<string>(source, ICON_PROP)
  if (icon !== undefined && icon !== '') extra[ICON_PROP] = icon
  // 手配单位是 schema 的显示标注，跟着复制（来源不复制、duration 格式不带走——见头注释）
  const unit = prop<unknown>(source, UNIT_PROP)
  if (kind === 'number' && isUnitValue(unit)) extra[UNIT_PROP] = unit.trim()
  if (uiPositionOf(source) === 'block-left') extra[UI_POSITION_PROP] = 'block-left'
  if (kind === 'ref' && refViewOf(source) !== 'chip') extra[REF_VIEW_PROP] = refViewOf(source)
  if (kind === 'ref') {
    const domain = refDomainOf(source)
    if (domain !== undefined) extra[REF_DOMAIN_PROP] = domain
  }

  const choiceIds = new Map<string, string>()
  const choices =
    kind === 'select'
      ? allChoicesOf(source)
          .filter((choice) => choice.deleted !== true)
          .map((choice) => {
            const id = newChoiceId()
            choiceIds.set(choice.id, id)
            return { ...choice, id }
          })
      : []

  const rawDefault = prop<unknown>(source, DEFAULT_PROP)
  if (kind === 'select' && typeof rawDefault === 'string') {
    const mapped = choiceIds.get(rawDefault)
    if (mapped !== undefined) extra[DEFAULT_PROP] = mapped
  } else if (kind !== 'select' && isDefaultValue(rawDefault)) {
    extra[DEFAULT_PROP] = rawDefault
  }

  const copy = mkPropDef(propLabel(source) || source.id, kind, extra)
  if (choices.length > 0) setChoices(copy, choices)
  return copy
}
