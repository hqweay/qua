/**
 * 属性 handler：值的写与清、字段定义的新建/加/摘。
 */
import type { RefDomain } from '../../core/props/ref-domain.ts'
import type { Handler, PropTarget } from '../../core/infra/ports.ts'
import { curBlock, S, targetIdsOf } from './shared.ts'

/**
 * 属性挂到块上的两个去处（`own` / `declared`）。
 *
 * **缺省 `own`**：不传就是「给这一块自己加一条」——这是最不会误解的那一边。
 * 以前靠「这个块有没有 page/tag 露面」推断，于是标签块永远加不了自己的属性；
 * 现在意图必须显式给，没给就按「自己的值」办。
 */
const propTargetOf = (v: unknown): PropTarget => (v === 'declared' ? 'declared' : 'own')

export const PROPS_HANDLERS: Record<string, Handler> = {
  /* ---- 属性 ---- */
  'core.props/set-value': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.setPropValue(blockId, propId, a.value)
    return true
  },
  'core.props/set-value-many': (a, app) => {
    const propId = S(a.propId)
    const ids = targetIdsOf(a.targetIds)
    if (!propId || ids.length === 0) return false
    return app.setPropValueMany(ids, propId, a.value)
  },
  'core.props/clear-value': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.clearPropValue(blockId, propId, a.drop === true ? { drop: true } : undefined)
    return true
  },
  'core.props/clear-value-many': (a, app) => {
    const propId = S(a.propId)
    const ids = targetIdsOf(a.targetIds)
    if (!propId || ids.length === 0) return false
    return app.clearPropValueMany(ids, propId, a.drop === true)
  },
  /** 循环一格值：目标缺省当前块（键位/机器面可省 blockId） */
  'core.props/cycle': (a, app) => {
    const propId = S(a.propId)
    const blockId = S(a.blockId) || curBlock(app)
    if (!propId || !blockId) return false
    return app.cyclePropValue(blockId, propId)
  },
  'core.props/create-def': (a, app) => {
    const blockId = S(a.blockId)
    const label = S(a.label)
    const kind = S(a.kind, 'text')
    const target = propTargetOf(a.target)
    if (!label) return false
    // 同名两义：显式「新建同名属性」跳过同名复用；其它值一律按默认复用
    const mode = a.mode === 'new' ? 'new' : 'reuse'
    const format = S(a.format)
    const ownerTagId = S(a.ownerTagId)
    return (
      app.createPropDef(blockId, label, kind, target, mode, format || undefined, ownerTagId || undefined) !== ''
    )
  },
  'core.props/rename-def': (a, app) => {
    const defId = S(a.defId)
    const label = S(a.label)
    if (!defId || !label) return false
    return app.renamePropDef(defId, label)
  },
  'core.props/promote-def': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    return app.promotePropDef(defId)
  },
  'core.props/demote-def': (a, app) => {
    const defId = S(a.defId)
    const ownerTagId = S(a.ownerTagId)
    if (!defId || !ownerTagId) return false
    return app.demotePropDef(defId, ownerTagId)
  },
  'core.props/copy-def': (a, app) => {
    const defId = S(a.defId)
    const ownerTagId = S(a.ownerTagId)
    if (!defId || !ownerTagId) return false
    return app.copyPropDef(defId, ownerTagId) !== ''
  },
  'core.props/add-field': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    const target = propTargetOf(a.target)
    if (!blockId || !propId) return false
    app.addProp(blockId, propId, target)
    return true
  },
  'core.props/set-format': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    app.setPropFormat(defId, S(a.format))
    return true
  },
  'core.props/set-target': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    // 形状由命令层判（`isTargetValue`）：坏了静默拒绝，不往库里写半个目标
    app.setPropTarget(defId, a.target == null ? null : (a.target as number))
    return true
  },
  'core.props/set-rollup': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    // 形状由命令层判（`parseRollup`）：坏了静默拒绝，不往库里写半个来源
    app.setPropRollup(defId, a.rollup == null ? null : a.rollup)
    return true
  },
  'core.props/set-unit': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    // 形状由命令层判（number 定义＋长度上限）：坏了静默拒绝，不往库里写超长单位
    app.setPropUnit(defId, a.unit == null ? null : S(a.unit))
    return true
  },
  'core.props/set-target-prop': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    // 形状由命令层判（源存在／number／单值／非自己）：坏了静默拒绝，不往库里写悬空引用
    app.setPropTargetProp(defId, a.targetPropId == null ? null : S(a.targetPropId))
    return true
  },
  'core.props/set-formula': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    // 形状与类型由命令层判（`valueExprOf` + 类型表）：坏了静默拒绝，不往库里写半个公式
    app.setPropFormula(defId, a.formula == null ? null : a.formula)
    return true
  },
  'core.props/set-kind': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    app.setPropKind(defId, S(a.kind))
    return true
  },
  'core.props/set-ref-domain': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    // 形状由命令层判（`isRefDomainValue`）：坏了就静默拒绝，不往库里写半个约束
    app.setPropRefDomain(defId, a.domain == null ? null : (a.domain as RefDomain))
    return true
  },
  'core.props/set-ref-view': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    app.setPropRefView(defId, S(a.view))
    return true
  },
  'core.props/create-ref-target': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    const name = S(a.name)
    if (!blockId || !propId || !name) return false
    return app.createPropRefTarget(blockId, propId, name) !== ''
  },
  'core.props/undeclare': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.undeclareProp(blockId, propId)
    return true
  },
  'core.props/undeclare-with-values': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.undeclareProp(blockId, propId, { clearMemberValues: true })
    return true
  },
  'core.props/move-declared': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.moveDeclaredProp(blockId, propId, S(a.beforeId))
    return true
  },
  'core.props/set-declared-hidden': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.setDeclaredPropHidden(blockId, propId, a.hidden === true)
    return true
  },
  /* ---- 选项（select）：选项是定义块上的记录，值存记录 id ---- */
  'core.props/add-choice': (a, app) => {
    const defId = S(a.defId)
    const label = S(a.label)
    if (!defId || !label) return false
    return app.addChoice(defId, label) !== ''
  },
  /**
   * 建选项并切值：一笔事务；同名复用、软删复活都在命令实现里判，入口只转意图。
   */
  'core.props/create-choice-and-set': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    const label = S(a.label)
    if (!blockId || !propId || label.trim() === '') return false
    return app.createChoiceAndSet(blockId, propId, label)
  },
  /** 只清零引用的墓碑；仍有块选着它就由命令层拒绝并说清数量 */
  'core.props/purge-choice': (a, app) => {
    const choiceId = S(a.choiceId)
    return choiceId !== '' && app.purgeChoice(choiceId)
  },
  'core.props/set-choice-label': (a, app) => {
    const choiceId = S(a.choiceId)
    const label = S(a.label)
    if (!choiceId || !label) return false
    app.setChoiceLabel(choiceId, label)
    return true
  },
  'core.props/move-choice': (a, app) => {
    const defId = S(a.defId)
    const choiceId = S(a.choiceId)
    if (!defId || !choiceId) return false
    app.moveChoice(defId, choiceId, S(a.beforeId))
    return true
  },
  'core.props/set-choice-icon': (a, app) => {
    const choiceId = S(a.choiceId)
    if (!choiceId) return false
    app.setChoiceIcon(choiceId, S(a.icon))
    return true
  },
  'core.props/set-choice-color': (a, app) => {
    const choiceId = S(a.choiceId)
    if (!choiceId) return false
    app.setChoiceColor(choiceId, S(a.color))
    return true
  },
  'core.props/set-choice-cardinality': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    app.setChoiceCardinality(defId, a.cardinality === 'many' ? 'many' : 'one')
    return true
  },
  'core.props/set-ui-position': (a, app) => {
    const defId = S(a.defId)
    if (!defId) return false
    app.setUiPosition(defId, a.position === 'block-left' ? 'block-left' : 'panel')
    return true
  },
  'core.props/set-representative': (a, app) => {
    const tagId = S(a.tagId)
    if (!tagId) return false
    app.setRepresentative(tagId, S(a.propId) || null)
    return true
  },
  'core.props/set-child-props': (a, app) => {
    const blockId = S(a.blockId)
    const propId = S(a.propId)
    if (!blockId || !propId) return false
    app.setChildProps(blockId, propId, a.on === true)
    return true
  },
  'core.props/set-ref-display-follow': (a, app) => {
    const blockId = S(a.blockId)
    const mode = a.mode
    if (!blockId || (mode !== 'follow' && mode !== 'on' && mode !== 'off')) return false
    app.setRefDisplayFollow(blockId, mode)
    return true
  },
  'core.props/set-ref-display-inherit': (a, app) => {
    const blockId = S(a.blockId)
    if (!blockId) return false
    app.setRefDisplayInherit(blockId, a.on === true)
    return true
  },
  'core.props/child-props-menu': (a, app) => {
    const blockId = S(a.blockId) || curBlock(app)
    if (!blockId) return false
    app.showChildPropsPicker(blockId)
    return true
  },
  'core.props/delete-choice': (a, app) => {
    const choiceId = S(a.choiceId)
    if (!choiceId) return false
    app.deleteChoice(choiceId)
    return true
  },
  'core.props/restore-choice': (a, app) => {
    const choiceId = S(a.choiceId)
    if (!choiceId) return false
    app.restoreChoice(choiceId)
    return true
  },
}
