/**
 * 属性命令：值的读写、字段定义的声明与摘除。
 */
import {
  CARDINALITY_PROP,
  EXCLUSIVE_TO_PROP,
  FORMAT_PROP,
  PROP_KIND_SPECS,
  REF_DOMAIN_PROP,
  REF_TAGS_PROP,
  REF_VIEW_PROP,
  ROLLUP_PROP,
  FORMULA_PROP,
  DURATION_FORMAT,
  TARGET_PROP,
  TARGET_PROPERTY_PROP,
  UNIT_PROP,
  isUnitValue,
  valueExprOf,
  exprResultKind,
  foldAccepts,
  calcAvailable,
  readFormula,
  type ValueExpr,
  isRefDomainValue,
  isTargetValue,
  type RefDomain,
  REF_DISPLAY_FOLLOW_PROP,
  REF_DISPLAY_INHERIT_PROP,
  CHILD_PROPS_PROP,
  UI_POSITION_PROP,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  allChoicesOf,
  allowsMany,
  canTagUseDef,
  cardinalityOf,
  childDisplayProps,
  copyPropDefShape,
  declaringTagsOf,
  descendants,
  exclusiveTagOf,
  flatten,
  formatOf,
  hasList,
  hasTag,
  isPropDef,
  isCurrentPropKind,
  isExclusiveDef,
  isDeleted,
  isRefViewValue,
  isColorValue,
  nextTransparentRef,
  valueListOf,
  walkForest,
  clearKeepsField,
  cleanableDeclarationMemberIds,
  clearValue,
  declareField,
  declareOwnProp,
  declaredFieldIds,
  displayNameOf,
  ensurePageInTx,
  fieldDeclared,
  fieldTableOf,
  membersOf,
  mkPropDef,
  moveDeclaredField,
  newChoiceId,
  nextCycleValue,
  normalizeAlias,
  parseRollup,
  patchChoice,
  propKindOf,
  propLabel,
  propValueIssueOf,
  setChoices,
  isFieldHidden,
  setFieldHidden,
  setRepresentativeField,
  setValue,
  tagMemberIds,
  undeclareField,
  type Block,
  type Cardinality,
  type UiPosition,
} from '../../core/index.ts'
import { ensureTaskStatusInTx } from '../../core/kb/ensure-task.ts'
import { t } from '../../core/infra/msg.ts'
import { AliasClaimError } from '../../core/kb/unsupported.ts'
import { aliasClaimBlockReason, deferAliasGate, deferUnloadedAlias } from '../../core/kb/alias-gate.ts'
import type { App, RefDisplayFollowMode, PropCreateMode, PropTarget } from '../../core/infra/ports.ts'
import type { PropsDeps } from './types.ts'
import { choiceConsumerIds } from '../choice-usage.ts'

/** 文本格式的显示名（`ui.props.format.*` 的一张小表；缺省按纯文本） */
function textFormatLabel(format: string | undefined): string {
  if (format === 'url') return t('ui.props.format.url')
  if (format === 'email') return t('ui.props.format.email')
  if (format === 'phone') return t('ui.props.format.phone')
  return t('ui.props.format.plain')
}

/**
 * 一格值的**形状校验**（写侧唯一的闸）：合法给 `null`，不合法给**直接可 toast** 的那句话。
 *
 * 为什么校验放在命令这一侧、而不是控件里：值的形状是**模型**的事
 * （查询算子全靠它正确），控件只是入口之一；只在校验控件里做，
 * 换一个入口（表格、命令面、同步）就能落进坏值。
 */
export function propValueIssue(def: Block | undefined, value: unknown): string | null {
  if (!def || value === undefined || value === null) return null
  const kind = propKindOf(def)
  const issue = propValueIssueOf(def, value)
  if (issue === 'shape') {
    return t('ui.props.valueShapeInvalid', { kind: t(`ui.props.kind.${kind}`) })
  }
  if (issue === 'format') return t('ui.props.formatInvalid', { format: textFormatLabel(formatOf(def)) })
  if (issue === 'asset') return t('ui.props.assetInvalid')
  return null
}

export function propsCommands(
  d: PropsDeps,
): Pick<
  App,
  | 'setPropValue'
  | 'setPropValueMany'
  | 'clearPropValue'
  | 'clearPropValueMany'
  | 'cyclePropValue'
  | 'renamePropDef'
  | 'createPropDef'
  | 'copyPropDef'
  | 'promotePropDef'
  | 'demotePropDef'
  | 'addProp'
  | 'undeclareProp'
  | 'moveDeclaredProp'
  | 'setDeclaredPropHidden'
  | 'addChoice'
  | 'createChoiceAndSet'
  | 'setChoiceLabel'
  | 'moveChoice'
  | 'setChoiceColor'
  | 'setChoiceIcon'
  | 'setChoiceCardinality'
  | 'setUiPosition'
  | 'setRepresentative'
  | 'setChildProps'
  | 'setRefDisplayFollow'
  | 'setRefDisplayInherit'
  | 'deleteChoice'
  | 'restoreChoice'
  | 'purgeChoice'
  | 'setPropFormat'
  | 'setPropTarget'
  | 'setPropTargetProp'
  | 'setPropUnit'
  | 'setPropRollup'
  | 'setPropFormula'
  | 'setPropKind'
  | 'setPropRefView'
  | 'setPropRefDomain'
  | 'createPropRefTarget'
> {
  const find = (id: string): Block | undefined => d.kb.get(id)
  const liveTargets = (ids: readonly string[]): Block[] =>
    [...new Set(ids)].map(find).filter((b): b is Block => b !== undefined)

  /**
   * 写/摘一个系统键，并保持「属性袋不留空壳」的既有形状（`{}` 与「没有属性」是两件事）。
   * `value === undefined` ⇒ 删键。
   */
  const patchProp = (b: Block, key: string, value: unknown): void => {
    const props = { ...(b.props ?? {}) }
    if (value === undefined) delete props[key]
    else props[key] = value
    if (Object.keys(props).length === 0) delete b.props
    else b.props = props
  }

  /**
   * 一条定义的**来源/类型**变了 ⇒ 画着这一栏的块全部重画。
   *
   * 读时派生的值没有第二份缓存可以失效：行重画的失效范围必须覆盖「谁有这一栏」——
   * 标签声明的成员（块上不写值）与自有槽／值的块都在里面。配置改动低频，
   * 全库一趟可以接受；不这么做就是「改了来源，屏幕停在旧值」的静默写入。
   */
  const repaintDefUsers = (defId: string): void => {
    const forest = [...d.kb.roots()]
    const fields = fieldTableOf(forest)
    const ids: string[] = []
    for (const b of flatten({ roots: forest })) {
      if (fieldDeclared(b, defId, fields)) ids.push(b.id)
    }
    if (ids.length > 0) d.repaintBlocks(ids)
  }

  const addProp = (blockId: string, propId: string, target: PropTarget): void => {
    const b = find(blockId)
    if (!b) return
    const def = d.kb.propDefs().find((x) => x.id === propId)
    /**
     * **专属定义只归它的标签用**（`_exclusiveTo` 是定义准入，不是值的访问控制）：
     *   · 声明槽：只有 owner 标签能声明它；
     *   · 自有值槽：owner 标签自己，或打着 owner 标签的块可以填值。
     * 拒绝要说话——静默 no-op 会让用户以为点了没生效是界面坏了。
     */
    const owner = exclusiveTagOf(def)
    if (owner !== undefined) {
      const label = def ? propLabel(def) || def.id : propId
      const ownerBlock = d.kb.get(owner)
      const ownerName = ownerBlock ? displayNameOf(ownerBlock) : owner.slice(-6)
      if (target === 'declared' && !canTagUseDef(def, blockId)) {
        d.toast(t('ui.props.exclusiveNotYours', { label, tag: ownerName }), 'warn')
        return
      }
      if (target === 'own' && b.id !== owner && !hasTag(b, owner)) {
        d.toast(t('ui.props.exclusiveNotMember', { tag: ownerName }), 'warn')
        return
      }
    }
    // 两个去处写两个不同的槽，**不按块类型猜**：
    // 「自己的值」与「成员的声明」可以同时存在于同一个页/标签块上。
    if (target === 'declared') {
      // 声明必须有自动获得方（标签的成员、页的子块）—— 普通块没有，返回 false 不写
      d.write(blockId, () => void declareField(b, propId))
      return
    }
    d.write(blockId, () => declareOwnProp(b, propId))
  }

  /**
   * 选项 id → 宿主定义块。
   *
   * **记录不在森林里**，没有 `store.find` 可走，而端口签名只给 `choiceId`
   * （面板/编辑器手里只有「我改的是哪一条」）。反查走命名库读 `kb.propDefs()`
   * ——定义数量级、且不在打字路径上，可以接受。
   * 返回 undefined ＝ 这条记录真没了（另一个库／定义被删）：命令静默 no-op。
   */
  const defOfChoice = (choiceId: string): Block | undefined =>
    d.kb.propDefs().find((def) => allChoicesOf(def).some((c) => c.id === choiceId))

  /** 新建并引用的实现（公开形状与判据见下面 `createPropRefTarget` 的文档） */
  const createPropRefTargetIn = (blockId: string, propId: string, name: string): string => {
    if (!find(blockId)) return ''
    const def = d.kb.propDefs().find((x) => x.id === propId)
    if (!def || propKindOf(def) !== 'ref') return ''
    const title = name.trim()
    if (title === '') return ''
    // 归属还没问过库 ⇒ 问一次再重放（闸的语义见 `core/kb/alias-gate.ts`）
    if (deferAliasGate(d.kb, title, () => createPropRefTargetIn(blockId, propId, name))) return ''
    // 名字归一个未装载的块 ⇒ 先装它再重放（ensure 会给目标补页露面，要见着那块本身；只装块一行）
    if (deferUnloadedAlias(d.kb, title, () => createPropRefTargetIn(blockId, propId, name), { light: true })) return ''
    const blocked = aliasClaimBlockReason(d.kb, title)
    if (blocked) {
      d.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
      return ''
    }
    const made: { id: string } = { id: '' }
    try {
      d.run((tx) => {
        const target = ensurePageInTx(d.kb, title, tx)
        if (!target) return
        made.id = target.id
        tx.patch(blockId, (b) => {
        /**
         * 多值：**追加**（与多值控件写回整份数组同一条语义）。
         * 已经引用过 ⇒ 零 op —— 不重写、也不「摘出来再追加」（那会把顺序换一遍，
         * 用户看到的是一次无意义的位移）。
         */
        if (cardinalityOf(def) === 'many') {
          const list = valueListOf(b.props?.[propId])
          if (list.includes(target.id)) return
          setValue(b, propId, [...list, target.id])
          return
        }
          setValue(b, propId, target.id)
        })
      })
    } catch (e) {
      // 名字被一个未装载的块占着 ⇒ 不新建；说一句实话，值格一个字节不动
      if (e instanceof AliasClaimError) {
        const reason = aliasClaimBlockReason(d.kb, title)
        d.toast(t(reason === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
        return ''
      }
      throw e
    }
    // 值变了但块不是「写入回调」那一块：这一行要当场重画（不等下一次 store 通知）
    if (made.id !== '') {
      d.repaintBlocks([blockId])
      // 选择器关掉就走了，「建了什么」得有一句回执（否则同名复用与新建成页看起来一样）
      d.toast(t('ui.props.newRefTargetDone', { name: title }), 'ok')
    }
    return made.id
  }

  /**
   * 声明写在父块，显示变在**子块的行**——写回调只重画父块，受影响的行在这里列出来：
   * 普通块 ⇒ 它的孩子；**标签块** ⇒ 全体成员的孩子（解析链含标签声明，成员的子块都显示）。
   * 两种写口（逐格声明／是否沿引用继承）共用这一份，免得一处改了另一处漏重画。
   */
  const repaintChildRows = (parent: Block): void => {
    const affected = hasList(parent, 'tag')
      ? [...membersOf(parent.id, d.kb.roots())].flatMap((mid) => d.kb.get(mid)?.children.map((c) => c.id) ?? [])
      : parent.children.map((c) => c.id)
    d.repaintBlocks([parent.id, ...affected])
  }

  /**
   * 这一跳的显示透明策略变了：childProps 只影响直接子块，但正文染色会沿有效上下文
   * 传到整棵子树——两件事同一次写入，重画范围取并集（整棵子树）。
   */
  const repaintSubtree = (root: Block): void => {
    d.repaintBlocks([root.id, ...descendants(root).map((b) => b.id)])
  }

  /**
   * 源块策略变了：显示变在**所有沿传递型引用继承它的子块行**上。
   * 那些行可能不在源块子树里（引用可以出现在任何地方）⇒ 按模型父链找一遍受影响的子块。
   * 这是低频配置写，O(N) 扫描可接受；不整库重画（大库会闪）。
   * 判据取**语法可达**（父链上有传递型引用指向源块），比实际策略宽一点——多画不漏画。
   */
  const repaintRefChildren = (sourceId: string): void => {
    const memo = new Map<string, boolean>()
    const visiting = new Set<string>()
    const reaches = (b: Block): boolean => {
      if (b.id === sourceId) return true
      const cached = memo.get(b.id)
      if (cached !== undefined) return cached
      if (visiting.has(b.id)) return false
      visiting.add(b.id)
      // 沿传递型引用走一步（判据/防环归 relations/transparent-ref.ts，这里只做可达扫描）
      const target = nextTransparentRef(b, d.kb, { seen: visiting })
      const hit = target ? reaches(target) : false
      visiting.delete(b.id)
      memo.set(b.id, hit)
      return hit
    }
    const affected: string[] = []
    walkForest(d.kb.roots(), (b) => {
      const parent = d.kb.parentOf(b.id)
      if (parent && reaches(parent)) {
        affected.push(b.id)
        for (const c of descendants(b)) affected.push(c.id)
      }
    })
    d.repaintBlocks([sourceId, ...affected])
  }

  /**
   * 选项记录的脸/名字变了：显示变在**所有正选着这一条的块**上，写回调只重画定义页。
   * 值存的是记录 id，扫一遍森林按值找消费者即可；这是低频配置写，O(N) 可以接受。
   * 定义块自己也进表，兼容不从属性面板发起的写口。
   */
  const repaintChoiceConsumers = (choiceId: string): void => {
    const def = defOfChoice(choiceId)
    d.repaintBlocks([...(def ? [def.id] : []), ...choiceConsumerIds(d.kb.roots(), choiceId)])
  }

  return {
    /**
     * 写一格值：**按定义声明的 kind／format 校验**，不合就不写。
     *
     * 为什么校验放在命令这一侧、而不是控件里：值的形状是**模型**的事
     * （查询算子全靠它正确），控件只是入口之一；只在校验控件里做，
     * 换一个入口（表格、命令面、同步）就能落进坏值。
     * 拒写时不静默：给一句提示，用户知道刚才那次没生效。
     */
    setPropValue: (blockId, propId, value) => {
      const b = find(blockId)
      if (!b) return
      const def = d.kb.propDefs().find((x) => x.id === propId)
      // 拒写时不静默：给一句提示，用户知道刚才那次没生效
      const issue = propValueIssue(def, value)
      if (issue) {
        d.toast(issue, 'warn')
        return
      }
      d.write(blockId, () => setValue(b, propId, value))
    },

    /**
     * 批量设同一格值：**一笔事务、一次撤销**。
     *
     * 值形状与单格走同一道闸（`propValueIssue`）——批量不是第二种写路径，
     * 只是同一个 `setValue` 在同一笔事务里落 N 次。拒写时一个都不写并给提示。
     */
    setPropValueMany: (blockIds, propId, value) => {
      const def = d.kb.propDefs().find((x) => x.id === propId)
      const issue = propValueIssue(def, value)
      if (issue) {
        d.toast(issue, 'warn')
        return false
      }
      const targets = liveTargets(blockIds)
      if (targets.length === 0) return false
      d.run((tx) => {
        for (const b of targets) tx.patch(b.id, (blk) => setValue(blk, propId, value))
      })
      d.repaintBlocks(targets.map((b) => b.id))
      return true
    },

    /**
     * **循环一格值**（命令与自动化步骤共用 `nextCycleValue`）。
     *
     * checkbox 翻布尔；select 单值按活选项数组序循环（末项回绕）。多值/非法属性
     * 不写，给一句提示——拒绝不静默（用户要知道刚才那次没生效）。
     */
    cyclePropValue: (blockId, propId) => {
      const b = find(blockId)
      if (!b) return false
      const def = d.kb.propDefs().find((x) => x.id === propId)
      /**
       * 默认 ⌘↵ 的槽指向任务状态：普通块第一次循环时定义块可能还不在库里
       * （空白库／定义被清掉）。定义与首值必须在**同一笔事务**里落地，否则
       * 撤销与落盘会把这件事拆成两半。
       */
      if (propId === TASK_STATUS_PROP_ID && def === undefined) {
        let ensured = false
        d.run((tx) => {
          ensured = ensureTaskStatusInTx(d.kb.roots(), tx)
          if (ensured) tx.patch(blockId, (blk) => setValue(blk, propId, TASK_STATUS_TODO_ID))
        })
        if (!ensured) {
          d.toast(t('ui.props.definitionDeleted'), 'warn')
          return false
        }
        d.repaintBlocks([blockId])
        return true
      }
      if (!def) return false
      const next = nextCycleValue(def, b.props?.[propId])
      if (!next.ok) {
        d.toast(t(next.reason === 'no-choices' ? 'ui.props.cycleNoChoices' : 'ui.props.cycleBlocked'), 'warn')
        return false
      }
      d.write(blockId, () => setValue(b, propId, next.value))
      return true
    },

    clearPropValue: (blockId, propId, opts) => {
      const b = find(blockId)
      if (!b) return
      const def = d.kb.propDefs().find((x) => x.id === propId)
      /**
       * 两条语义：
       *   · 值控件清空（不传 `drop`）：定义给了缺省值的字段停在「待填」，行不摘 ——
       *     「未填」是定义支持的读侧状态；
       *   · 「删掉这一栏」（`drop`）：值连自有槽一起走。对自有行这就是行消失；
       *     对标签声明来的行只是清值（声明在标签上，行该留着）——那是正确结果。
       */
      const keepField = opts?.drop === true ? false : clearKeepsField(def)
      d.write(blockId, () => clearValue(b, propId, { keepField }))
    },

    /** 批量清同一格值：一笔事务、一次撤销；`drop` 与单格同一条语义 */
    clearPropValueMany: (blockIds, propId, drop = false) => {
      const def = d.kb.propDefs().find((x) => x.id === propId)
      const keepField = drop ? false : clearKeepsField(def)
      const targets = liveTargets(blockIds)
      if (targets.length === 0) return false
      d.run((tx) => {
        for (const b of targets) tx.patch(b.id, (blk) => clearValue(blk, propId, { keepField }))
      })
      d.repaintBlocks(targets.map((b) => b.id))
      return true
    },

    /**
     * 新建字段定义。
     *
     * **默认复用**：已有**同名同 kind** 的定义 ⇒ 指向同一个 `propId`，
     * 并显示来源（「已有同名定义（来自 #书）」）；kind 不同或显式新建 ⇒ 新定义。
     * 误复用可改回、误分槽要迁数据 ⇒ 默认选「错了好改」的那一边。
     * `mode: 'new'` 是那条「错了好改」的退路：同名两义是合法的，各自一个 `propId`。
     * 定义清单与标签清单都是**命名的库读**（`kb.propDefs`／`kb.tags`），不扫森林。
     */
    createPropDef: (blockId, label, kind, target, mode: PropCreateMode = 'reuse', format?: string, ownerTagId?: string) => {
      const name = label.trim()
      if (name === '') {
        d.toast(t('ui.props.needLabel'), 'warn')
        return ''
      }
      /**
       * **专属定义的家是标签页的声明槽**：owner 必须是活标签，且这一笔就是
       * 「在该标签上声明」。块自己的「添加属性」不建专属（它只填已有专属的值）。
       */
      if (ownerTagId !== undefined) {
        const owner = d.kb.tags().find((tag) => tag.id === ownerTagId)
        if (!owner) {
          d.toast(t('ui.props.exclusiveOwnerMissing'), 'warn')
          return ''
        }
        if (target !== 'declared' || blockId !== ownerTagId) {
          d.toast(t('ui.props.exclusiveTarget'), 'warn')
          return ''
        }
      }
      const k = kind.trim() === '' ? 'text' : kind.trim()
      const effKind = isCurrentPropKind(k) ? k : 'text'
      // 格式只在 kind 的允许集里收；不在允许集 ⇒ 忽略（宽容面与 set-format 同一条：坏值不写，不拒整笔）
      const fmt =
        format !== undefined && format !== '' && PROP_KIND_SPECS[effKind].formats.includes(format) ? format : undefined
      // text 的复用按**有效格式**双向对齐：要链接、已有同名纯文本（或反过来）都是
      // 两条属性——单向判会有一边静默丢格式。其余 kind 没有格式轴，维持旧口径。
      const wantFormat = effKind === 'text' ? (fmt ?? 'plain') : undefined
      /**
       * **复用不跨归属**：请求专属只复用同一 owner 的专属定义；请求全局只复用
       * 全局定义。另一个标签的专属定义永远不复用——同名就新建本标签自己的
       * （两个 `propId`，正是「同名两义」）。
       */
      const existing =
        mode === 'new'
          ? undefined
          : d.kb.propDefs().find(
              (def) =>
                normalizeAlias(propLabel(def)) === normalizeAlias(name) &&
                propKindOf(def) === k &&
                exclusiveTagOf(def) === ownerTagId &&
                (wantFormat === undefined || (formatOf(def) ?? 'plain') === wantFormat),
            )
      let propId = ''
      if (existing) {
        propId = existing.id
        const from = d.kb
          .tags()
          .filter((tag) => declaredFieldIds(tag).includes(propId))
          .map((tag) => `#${displayNameOf(tag)}`)
          .join('、')
        d.toast(t('ui.props.reused', { source: from === '' ? t('ui.props.own') : from }), 'info')
      } else {
        const def = mkPropDef(name, effKind, {
          ...(fmt !== undefined ? { [FORMAT_PROP]: fmt } : {}),
          ...(ownerTagId !== undefined ? { [EXCLUSIVE_TO_PROP]: ownerTagId } : {}),
        })
        propId = def.id
        // 定义块与「挂到这一块」是**同一笔**：拆开就会留下「定义有了、没人用它」的半批。
        // 定义住**森林顶层**（不被任何标签子树带走）；结构写经 `tx.insert` 产 op，
        // 不再零 op 直写——换库之后这条定义才有行可落。
        d.run((tx) => {
          tx.insert(def, null, d.kb.roots().length)
          if (blockId) {
            const b = d.kb.get(blockId)
            if (b) {
              if (target === 'declared') tx.patch(blockId, (x) => void declareField(x, def.id))
              else tx.patch(blockId, (x) => declareOwnProp(x, def.id))
            }
          }
        })
        d.toast(t('ui.props.created', { label: name }))
      }
      if (blockId && existing) addProp(blockId, propId, target)
      return propId
    },

    /**
     * **复制另一标签的专属定义为本标签专属**。
     *
     * 新 `propId`、新选项记录 id；只复制 schema（kind/format/基数/选项/默认值/ref 域），
     * 不复制任何块上的值。当前标签已有同名同 kind 的专属定义时退化成「声明已有的」，
     * 不再造第二个同名属性。
     */
    copyPropDef: (defId, ownerTagId) => {
      const source = d.kb.propDefs().find((x) => x.id === defId)
      const owner = d.kb.tags().find((tag) => tag.id === ownerTagId)
      if (!source || !owner) {
        d.toast(t('ui.props.exclusiveOwnerMissing'), 'warn')
        return ''
      }
      const sourceOwner = exclusiveTagOf(source)
      if (sourceOwner === undefined) {
        d.toast(t('ui.props.copyNeedsExclusive'), 'warn')
        return ''
      }
      const label = propLabel(source) || source.id
      if (sourceOwner === ownerTagId) {
        d.run((tx) => tx.patch(ownerTagId, (b) => void declareField(b, source.id)))
        d.repaintBlocks([ownerTagId])
        return source.id
      }
      const name = normalizeAlias(label)
      const existing = d.kb.propDefs().find(
        (def) =>
          def.id !== source.id &&
          exclusiveTagOf(def) === ownerTagId &&
          normalizeAlias(propLabel(def)) === name &&
          propKindOf(def) === propKindOf(source) &&
          (propKindOf(def) !== 'text' || (formatOf(def) ?? 'plain') === (formatOf(source) ?? 'plain')),
      )
      if (existing) {
        d.run((tx) => tx.patch(ownerTagId, (b) => void declareField(b, existing.id)))
        d.repaintBlocks([ownerTagId])
        d.toast(t('ui.props.reused', { source: `#${displayNameOf(owner)}` }), 'info')
        return existing.id
      }
      const copy = copyPropDefShape(source, ownerTagId)
      d.run((tx) => {
        tx.insert(copy, null, d.kb.roots().length)
        tx.patch(ownerTagId, (b) => void declareField(b, copy.id))
      })
      d.repaintBlocks([ownerTagId, copy.id])
      d.toast(t('ui.props.copied', { label }))
      return copy.id
    },

    /**
     * 字段定义改名：名字就是定义块的正文（唯一的显示名），值与查询都按 id 走 ⇒ 零值迁移。
     */
    renamePropDef: (defId, label) => {
      const name = label.trim()
      const def = d.kb.propDefs().find((x) => x.id === defId)
      if (!def || name === '' || propLabel(def) === name) return false
      d.run((tx) => tx.renameDef(defId, name))
      return true
    },

    /**
     * **专属定义提升为全局**：只删 `_exclusiveTo`。
     *
     * 值、`propId`、各标签的 `_fieldDefs` 一个字节不动——原标签仍声明它；
     * 别的标签要显式声明才获得这一行。已有同名同 kind 的全局定义时拒绝（改名的
     * 入口比重名并存清楚），不静默挑一条合并。
     */
    promotePropDef: (defId) => {
      const def = d.kb.propDefs().find((x) => x.id === defId)
      if (!def || !isExclusiveDef(def)) {
        d.toast(t('ui.props.alreadyGlobal'), 'info')
        return false
      }
      const label = propLabel(def) || def.id
      const name = normalizeAlias(label)
      const conflict = d.kb.propDefs().find(
        (other) =>
          other.id !== defId &&
          exclusiveTagOf(other) === undefined &&
          normalizeAlias(propLabel(other)) === name &&
          propKindOf(other) === propKindOf(def),
      )
      if (conflict) {
        d.toast(t('ui.props.promoteConflict', { label }), 'warn')
        return false
      }
      const owners = d.kb.tags().filter((tag) => declaredFieldIds(tag).includes(defId))
      d.run((tx) => tx.patch(defId, (b) => patchProp(b, EXCLUSIVE_TO_PROP, undefined)))
      d.repaintBlocks([defId, ...owners.map((tag) => tag.id)])
      d.toast(t('ui.props.promoted', { label }))
      return true
    },

    /**
     * **全局定义收窄为标签专属**：写 `_exclusiveTo = ownerTagId`。
     *
     * 与提升是**同一条判据的两个方向**（只动这一个键）：`propId`、块上的值、
     * 各标签的 `_fieldDefs` 一个字节不动——变的只是「以后谁能声明/复用它」。
     *
     * 四个拒绝档，都是「静默改窄会留下半成品」：
     *   · owner 不是活着的标签（空壳归属没有意义）；
     *   · 已归另一个标签（先提升为全局再改，别直接抢）；
     *   · 已是该标签专属（重复动作）；
     *   · **还有别的页/标签声明着它**——留着就是「声明了却不再有准入」，
     *     必须先在那几处摘掉声明。
     */
    demotePropDef: (defId, ownerTagId) => {
      const def = d.kb.propDefs().find((x) => x.id === defId)
      if (!def) return false
      const owner = d.kb.get(ownerTagId)
      if (!owner || !hasList(owner, 'tag') || isDeleted(owner)) {
        d.toast(t('ui.props.demoteOwnerMissing'), 'warn')
        return false
      }
      const current = exclusiveTagOf(def)
      if (current === ownerTagId) {
        d.toast(t('ui.props.alreadyExclusive'), 'info')
        return false
      }
      if (current !== undefined) {
        const cur = d.kb.get(current)
        d.toast(
          t('ui.props.exclusiveBelongsToOther', {
            label: propLabel(def) || def.id,
            tag: cur ? displayNameOf(cur) : current.slice(-6),
          }),
          'warn',
        )
        return false
      }
      const others = declaringTagsOf(defId, d.kb.tags()).filter((b) => b.id !== ownerTagId)
      if (others.length > 0) {
        d.toast(
          t('ui.props.demoteBlockedByDeclaration', {
            label: propLabel(def) || def.id,
            tags: others.map((b) => `#${displayNameOf(b)}`).join('、'),
          }),
          'warn',
        )
        return false
      }
      d.run((tx) => tx.patch(defId, (b) => patchProp(b, EXCLUSIVE_TO_PROP, ownerTagId)))
      d.repaintBlocks([defId, ownerTagId])
      d.toast(t('ui.props.demoted', { label: propLabel(def) || def.id, tag: displayNameOf(owner) }))
      return true
    },

    addProp,

    undeclareProp: (blockId, propId, opts) => {
      const b = find(blockId)
      if (!b || !declaredFieldIds(b).includes(propId)) return
      const roots = d.kb.roots()
      const members = [...tagMemberIds(blockId, roots)]
      const clearMembers =
        opts?.clearMemberValues === true ? cleanableDeclarationMemberIds(b, propId, roots) : []
      // 声明与成员清理同属一笔：一次撤销能把声明和成员值一起恢复
      d.run((tx) => {
        tx.patch(blockId, (tag) => {
          undeclareField(tag, propId)
        })
        for (const id of clearMembers) tx.patch(id, (member) => clearValue(member, propId, { keepField: false }))
      })
      // 声明是成员的派生来源：成员行变了，但没被写到的成员不会自动重画
      d.repaintBlocks(members)
    },

    /**
     * **重排标签声明**：顺序的唯一存储是 `_fieldDefs` 的数组序。
     *
     * 成员行的顺序从它派生，而 `write` 只重画被 patch 的那一块 ⇒ 写完把在场成员
     * 一起重画，否则标签页里拖完，成员块下的行序停在旧样子。
     */
    moveDeclaredProp: (blockId, propId, beforeId) => {
      const b = find(blockId)
      if (!b) return
      let changed = false
      d.write(blockId, () => {
        changed = moveDeclaredField(b, propId, beforeId)
      })
      if (!changed) return
      d.repaintBlocks([...tagMemberIds(blockId, d.kb.roots())])
    },

    /**
     * **显示开关**：隐藏只撤掉这条属性在成员块下的那一行；声明、定义与值都不动。
     * 同一条属性可能被几个标签声明，成员块上却只有一行——开关跟着属性走，一次写齐所有声明它的
     * 标签（一笔撤销），否则关了这个标签、行还因为另一个标签留着，看起来像开关没用。
     */
    setDeclaredPropHidden: (blockId, propId, hidden) => {
      const b = find(blockId)
      if (!b) return
      const owners = d.kb.tags().filter((tag) => declaredFieldIds(tag).includes(propId) && isFieldHidden(tag, propId) !== hidden)
      if (owners.length === 0) return
      d.run((tx) => {
        for (const owner of owners) tx.patch(owner.id, (x) => void setFieldHidden(x, propId, hidden))
      })
      const roots = d.kb.roots()
      d.repaintBlocks([...new Set(owners.flatMap((owner) => [owner.id, ...tagMemberIds(owner.id, roots)]))])
    },

    /* ---------------------------------------------------------- 选项 */

    /**
     * 加一个选项 ＝ 往定义块的 `_choices` 追加一条记录。
     *
     * 值与顺序都不在这条路径上（值是块上的记录 id、顺序是数组序），
     * 所以这里只做一次属性写 —— **不再插子块**。
     */
    addChoice: (defId, label) => {
      const name = label.trim()
      if (name === '') {
        d.toast(t('ui.props.needLabel'), 'warn')
        return ''
      }
      const def = find(defId)
      if (!def || propKindOf(def) !== 'select') return ''
      const id = newChoiceId()
      d.run((tx) =>
        tx.patch(defId, (b) => setChoices(b, [...allChoicesOf(b), { id, label: name }])),
      )
      return id
    },

    /**
     * 建选项并切值：一笔 `tx` 同时 patch 定义的 `_choices` 与宿主的值。
     * 同名活选项复用、软删同名复活（撤墓碑、id 不变）；两个写分开会让撤销栈里
     * 出现「建了选项但值还没切」的中间态，命令层也拿不到 add-choice 的新 id。
     */
    createChoiceAndSet: (blockId, propId, label) => {
      const name = label.trim()
      if (name === '') {
        d.toast(t('ui.props.needLabel'), 'warn')
        return false
      }
      const b = find(blockId)
      const def = find(propId) ?? d.kb.propDefs().find((x) => x.id === propId)
      if (!b || !def || propKindOf(def) !== 'select') return false
      const found = allChoicesOf(def).find((c) => c.label.trim() === name)
      const choiceId = found?.id ?? newChoiceId()
      const current = valueListOf(b.props?.[propId])
      const next = cardinalityOf(def) === 'many'
        ? current.includes(choiceId)
          ? current
          : [...current, choiceId]
        : choiceId
      d.run((tx) => {
        if (!found) {
          tx.patch(def.id, (x) => setChoices(x, [...allChoicesOf(x), { id: choiceId, label: name }]))
        } else if (found.deleted === true) {
          tx.patch(def.id, (x) =>
            setChoices(
              x,
              patchChoice(allChoicesOf(x), choiceId, (c) => {
                const revived = { ...c }
                delete revived.deleted
                return revived
              }),
            ),
          )
        }
        tx.patch(b.id, (x) => setValue(x, propId, next))
      })
      return true
    },
    /** 改选项名：名字就是记录里的 `label`，值存的是 id ⇒ **零值迁移** */
    setChoiceLabel: (choiceId, label) => {
      const name = label.trim()
      if (name === '') return
      const def = defOfChoice(choiceId)
      if (!def) return
      d.run((tx) =>
        tx.patch(def.id, (b) => setChoices(b, patchChoice(allChoicesOf(b), choiceId, (c) => ({ ...c, label: name })))),
      )
      repaintChoiceConsumers(choiceId)
    },

    /**
     * 重排选项：`beforeId` **之前**的那个位置就是最终下标。
     *
     * 数组重排＝先把这一条摘出来，再插到目标之前（目标在它后面时，摘出后下标自然前移）。
     * `beforeId` 为空 ⇒ 末尾。
     */
    moveChoice: (defId, choiceId, beforeId) => {
      const def = find(defId)
      if (!def) return
      const list = allChoicesOf(def)
      const from = list.findIndex((c) => c.id === choiceId)
      if (from < 0) return
      if (choiceId === beforeId) return
      const moved = list[from]!
      const rest = list.filter((c) => c.id !== choiceId)
      const before = beforeId === '' ? -1 : rest.findIndex((c) => c.id === beforeId)
      const index = before < 0 ? rest.length : before
      const next = [...rest.slice(0, index), moved, ...rest.slice(index)]
      d.run((tx) => tx.patch(defId, (b) => setChoices(b, next)))
      repaintChoiceConsumers(choiceId)
    },


    /** 写选项图标：空串 ＝ 摘掉这一格（无图标，回落定义块的图标） */
    setChoiceIcon: (choiceId, icon) => {
      const def = defOfChoice(choiceId)
      if (!def) return
      const value = icon.trim()
      d.run((tx) =>
        tx.patch(def.id, (b) =>
          setChoices(
            b,
            patchChoice(allChoicesOf(b), choiceId, (c) => {
              const { icon: _drop, ...rest } = c
              return value === '' ? rest : { ...rest, icon: value }
            }),
          ),
        ),
      )
      repaintChoiceConsumers(choiceId)
    },

    /** 写选项颜色：空串＝摘色（渲染中性）；坏值不写，避免把非法色值落进库 */
    setChoiceColor: (choiceId, color) => {
      const def = defOfChoice(choiceId)
      if (!def) return
      const value = color.trim()
      if (value !== '' && !isColorValue(value)) {
        d.toast(t('ui.props.choice.colorInvalid'), 'warn')
        return
      }
      d.run((tx) =>
        tx.patch(def.id, (b) =>
          setChoices(
            b,
            patchChoice(allChoicesOf(b), choiceId, (c) => {
              const { color: _drop, ...rest } = c
              return value === '' ? rest : { ...rest, color: value }
            }),
          ),
        ),
      )
      repaintChoiceConsumers(choiceId)
    },

    /**
     * 切换单值/多值。
     *
     * 切到多值不需要迁移旧值：读路径把单值当作「只有一个」（`valueListOf`），
     * 下一次写值自然归一成数组。切回单值要**挡住仍有 >1 个值的库**——
     * 否则那些值会在界面上静默变成「只显示第一个」，而数据还在。
     * 这是一次罕见动作，扫一遍森林可以接受；不在打字路径上。
     */
    setChoiceCardinality: (defId, cardinality: Cardinality) => {
      const def = find(defId)
      if (!def) return
      const kind = propKindOf(def)
      // 基数轴已从 select 推广到全 kind，但**允许集按 kind 收**：
      // date 先只 one、checkbox 永不 many —— 注册表 `many` 是唯一判据
      if (cardinality === 'many' && !allowsMany(kind)) {
        d.toast(t('ui.props.cardinality.notAllowed', { kind: t(`ui.props.kind.${kind}`) }), 'warn')
        return
      }
      if (cardinality === 'one') {
        const hasMulti = flatten({ roots: [...d.kb.roots()] }).some((b) => valueListOf(b.props?.[defId]).length > 1)
        if (hasMulti) {
          d.toast(t('ui.props.choice.multiBlocked'), 'warn')
          return
        }
      }
      d.run((tx) =>
        tx.patch(defId, (b) => patchProp(b, CARDINALITY_PROP, cardinality === 'many' ? 'many' : undefined)),
      )
    },

    /**
     * 写/摘定义的**格式**（同值形状内的约束与画法）。
     *
     * 没有格式轴的 kind（checkbox／select／ref）拒绝写入 —— 写进去也没人读，
     * 而「读不出来」会让人以为格式坏了。
     * `plain` 与「没有这一格」是同一个答案：摘键，不留空壳。
     */
    setPropFormat: (defId, format) => {
      const def = find(defId)
      if (!def) return
      const kind = propKindOf(def)
      const spec = PROP_KIND_SPECS[kind]
      if (spec.formats.length === 0) {
        d.toast(t('ui.props.formatNotAllowed', { kind: t(`ui.props.kind.${kind}`) }), 'warn')
        return
      }
      const next = format.trim()
      if (next !== '' && next !== 'plain' && !spec.formats.includes(next)) {
        d.toast(t('ui.props.formatUnknown', { format: next }), 'warn')
        return
      }
      d.run((tx) => tx.patch(defId, (b) => patchProp(b, FORMAT_PROP, next === '' || next === 'plain' ? undefined : next)))
    },

    /**
     * 写/摘一条 number 定义的**目标值**（`_target`）：进度条的比较基准。
     *
     * 目标是配置、不是值：只写在定义块上，成员块的 `props` 一格都不动——
     * 混进值里 `sum`/`count` 就会把基准当成实际数加起来。
     * 形状验在写侧（`isTargetValue`）：坏值静默拒绝；`null` 摘键。
     */
    setPropTarget: (defId, target) => {
      const def = find(defId)
      if (!def || !isPropDef(def) || propKindOf(def) !== 'number') return
      if (target === null) {
        d.run((tx) => tx.patch(defId, (b) => patchProp(b, TARGET_PROP, undefined)))
        repaintDefUsers(defId)
        return
      }
      if (!isTargetValue(target)) return
      d.run((tx) =>
        tx.patch(defId, (b) => {
          patchProp(b, TARGET_PROP, target)
          // 两种分母互斥：写了常数就摘掉目标属性（分母只有一个答案）
          patchProp(b, TARGET_PROPERTY_PROP, undefined)
        }),
      )
      repaintDefUsers(defId)
    },

    /**
     * 写/摘一条 number 定义的**目标属性**（`_targetProp`）：进度分母取同块另一条属性的值。
     *
     * 常数 `_target` 是定义级政策（对所有块一样）；目标属性是块级事实（每单任务的计划工时）。
     * 准入与写侧同一套：源须是存在的 number 定义、不是自己、单值；与常数互斥（写一条摘另一条）。
     * 解析只在行派生（`targetValueOf`）——值层与查询不认目标，目标值缺席的块按无目标降级。
     */
    setPropTargetProp: (defId, targetPropId) => {
      const def = find(defId)
      if (!def || !isPropDef(def) || propKindOf(def) !== 'number') return
      if (targetPropId === null) {
        d.run((tx) => tx.patch(defId, (b) => patchProp(b, TARGET_PROPERTY_PROP, undefined)))
        repaintDefUsers(defId)
        return
      }
      const src = find(targetPropId)
      if (!src || targetPropId === defId || propKindOf(src) !== 'number' || cardinalityOf(src) === 'many') return
      d.run((tx) =>
        tx.patch(defId, (b) => {
          patchProp(b, TARGET_PROPERTY_PROP, targetPropId)
          patchProp(b, TARGET_PROP, undefined)
        }),
      )
      repaintDefUsers(defId)
    },

    /**
     * 写/摘一条 number 定义的**单位**（`_unit`）：数值显示的后缀标注（如「杯」）。
     *
     * 单位与画法（`_format`）正交、与来源无关：只影响显示，值层永远是裸数。
     * 统计对源属性折叠时量纲随源继承（行派生 `effectiveUnitOf`），本定义的手配单位优先于继承。
     * 形状验在写侧（`isUnitValue`：修剪后非空、至多 16 字）：坏值静默拒绝；`null`/空白摘键。
     */
    setPropUnit: (defId, unit) => {
      const def = find(defId)
      if (!def || !isPropDef(def) || propKindOf(def) !== 'number') return
      const trimmed = unit === null ? '' : unit.trim()
      if (trimmed !== '' && !isUnitValue(trimmed)) return
      d.run((tx) =>
        tx.patch(defId, (b) => patchProp(b, UNIT_PROP, trimmed === '' ? undefined : trimmed)),
      )
      repaintDefUsers(defId)
    },

    /**
     * 写/摘定义的**汇总来源**（`_rollup`）：值由一批子块折叠出来，读时算、不落盘。
     *
     * 三条口径：
     *   · **只有 number 定义有来源**——别的 kind 的值形状不是数，写了 `_rollup` 也没有读路径；
     *   · **形状验在写侧**（`parseRollup`）：坏值静默拒绝，不往库里写半个来源。
     *     落盘的是**归一后的规格**，不是调用方递来的原样对象（手写 JSON 的杂键不跟进来）；
     *   · **`_format` 跟着来源走**：比率＝`progress`，统计＝摘掉。摘来源（手填）**不动格式**——
     *     手填的 number 仍可用进度格式（0..1 百分比），这是格式轴的事、不是来源的事。
     */
    setPropRollup: (defId, rollup) => {
      const def = find(defId)
      if (!def || !isPropDef(def) || propKindOf(def) !== 'number') return
      if (rollup === null) {
        d.run((tx) => tx.patch(defId, (b) => patchProp(b, ROLLUP_PROP, undefined)))
        repaintDefUsers(defId)
        return
      }
      const spec = parseRollup(rollup)
      if (!spec) return
      // 画法口径：比率必须进度类（已是 ring/dots 就保留，否则写 progress）；
      // 统计保留用户画法，但若没有目标值又留着进度画法，会把「平均 3.2 天」画成 320%
      // ⇒ 摘回裸数。配了目标的 count 统计（打卡）则保留。
      const cur = formatOf(def)
      const isProgressStyle = cur === 'progress' || cur === 'ring' || cur === 'dots'
      const hasTarget = def.props?.[TARGET_PROP] !== undefined
      // 时长公式的 duration 格式是公式来源的画法：换汇总来源时它不跟着走（统计裸数、比率进度）
      const baseFmt = cur === DURATION_FORMAT ? undefined : cur
      const fmt = spec.measure.kind === 'ratio'
        ? (isProgressStyle ? cur : 'progress')
        : (isProgressStyle && !hasTarget ? undefined : baseFmt)
      d.run((tx) =>
        tx.patch(defId, (b) => {
          patchProp(b, ROLLUP_PROP, spec)
          // 来源轴互斥：写了汇总就摘掉公式（一条定义只有一个来源）
          patchProp(b, FORMULA_PROP, undefined)
          patchProp(b, FORMAT_PROP, fmt)
          // 派生值是单值：`many` 对汇总不参与任何读路径，留着只会误导（定义页也不再画它）
          patchProp(b, CARDINALITY_PROP, undefined)
        }),
      )
      // 来源一换，所有「有这一栏」的块显示的就不是同一个数了 ⇒ 逐块重画那一行
      repaintDefUsers(defId)
    },

    /**
     * 写/摘定义的**公式来源**（`_formula`）：值由同一块自己的格子经值表达式算出，读时算、不落盘。
     *
     * 与 `setPropRollup` 同一条来源轴，口径对齐：
     *   · **目标 kind 必须有运算来源**（`calcAvailable` 推导：number/text/date 可算，
     *     其余 kind 连一格运算结果都落不进去——不给它画公式段）；
     *   · **形状与类型在写侧验**（`valueExprOf` 验形、`exprResultKind`+`foldAccepts` 验类型表）：
     *     坏值静默拒绝，不往库里写半个公式。落盘的是归一后的表达式（旧引用形状在入口翻成新形状）；
     *   · **源属性必须存在、不是自己、单值**（悬空/自引在写入那一刻拦下；
     *     之后被删的源由读侧降级为「不可用」，不回头追责库里已有的公式）；
     *   · **与 `_rollup` 互斥**，且和汇总摘来源同一条：派生值是单值，`many` 一并摘掉；
     *   · **画法**：结果是时长、目标是 number、表达式没设 unit 且用户没选进度画法 ⇒ 盖 `duration` 格式
     *     （规范分钟数自动单位显示）；用户已选条／环／点阵时保留之（时长语义由公式派生、画法不丢）；
     *     其余情况若还挂着 duration 格式则摘掉——格式跟着来源走，来源换了画法不留错位。
     */
    setPropFormula: (defId, formula) => {
      const def = find(defId)
      if (!def || !isPropDef(def)) return
      const targetKind = propKindOf(def)
      if (!calcAvailable(targetKind)) return
      if (formula === null) {
        d.run((tx) =>
          tx.patch(defId, (b) => {
            patchProp(b, FORMULA_PROP, undefined)
            if (formatOf(def) === DURATION_FORMAT) patchProp(b, FORMAT_PROP, undefined)
          }),
        )
        repaintDefUsers(defId)
        return
      }
      const expr = valueExprOf(formula)
      if (!expr) return
      const kindOf = (id: string): string | undefined => {
        const src = find(id)
        return src ? propKindOf(src) : undefined
      }
      const sourcesOf = (e: ValueExpr): string[] =>
        'from' in e ? (e.from === 'prop' ? [e.prop] : []) : [...sourcesOf(e.left), ...sourcesOf(e.right)]
      for (const srcId of sourcesOf(expr)) {
        const src = find(srcId)
        if (!src || srcId === defId || cardinalityOf(src) === 'many') return
      }
      const rk = exprResultKind(expr, kindOf)
      if (!rk || !foldAccepts(rk, targetKind)) return
      const cur = formatOf(def)
      const hasUnit = 'op' in expr && expr.unit !== undefined
      // 画法优先于默认格式：用户已选条／环／点阵时不许来源把它冲成 duration——
      // 时长语义由公式本身派生（行派生 `isDurationField`），选环照样按自动单位读数。
      const userStyle = cur === 'progress' || cur === 'ring' || cur === 'dots'
      const fmt = rk === 'duration' && targetKind === 'number' && !hasUnit && !userStyle
        ? DURATION_FORMAT
        : cur === DURATION_FORMAT ? undefined : cur
      d.run((tx) =>
        tx.patch(defId, (b) => {
          patchProp(b, FORMULA_PROP, expr)
          // 来源轴互斥：写了公式就摘掉汇总
          patchProp(b, ROLLUP_PROP, undefined)
          patchProp(b, FORMAT_PROP, fmt)
          // 派生值是单值：`many` 对公式不参与任何读路径（与汇总同一条）
          patchProp(b, CARDINALITY_PROP, undefined)
        }),
      )
      repaintDefUsers(defId)
    },

    /**
     * 改一条定义的**类型**。这是目录新建那条路的另一半：建出来的 text 空壳
     * 到这里改成真正的类型，不必删了重建。
     *
     * **值一个字节不动**：改的是读法的声明，不是存量数据。读侧按新 kind 重新解释，
     * 形状对不上的值当没填（`isKindValue`）——与改格式「改配置不动值」同一条。
     * 格式则跟随新 kind：新 kind 没有格式轴、或旧格式不在允许集里，就摘掉
     * （否则格式下拉会拿到一个不在选项里的值）。其余 kind 专属槽（选项／候选域）
     * 留着不删——切回来还要用，删了才叫丢数据。
     */
    setPropKind: (defId, kind) => {
      const def = find(defId)
      if (!def || !isPropDef(def) || !isCurrentPropKind(kind)) return
      const fmt = formatOf(def)
      const allowed = PROP_KIND_SPECS[kind].formats
      // number 的格式轴是开放集（`progress` 由来源段写，注册表 formats 为空）——
      // 「切回 number」不该把刚写好的进度格式摘掉
      const keepFmt = fmt !== undefined && (allowed.includes(fmt) || (kind === 'number' && fmt === 'progress'))
      const dropsRollup = kind !== 'number' && def.props?.[ROLLUP_PROP] !== undefined
      // 公式按类型表决定去留：新 kind 还接受这个表达式的结果类型就留着（number→text 的数值式
      // 落不进文本格 ⇒ 摘掉）；结果算不出「新 kind 能不能接」时按摘掉处理——不留一个
      // 「被静默忽略的来源」。duration 格式是公式画法：公式摘了它也没有意义，一并摘（keepFmt
      // 对非 number 本就为假、已覆盖；number→text/date 时 fmt 是 duration 而 allowed 不含 ⇒ 同样摘）
      const formula = readFormula(def)
      const formulaRk = formula
        ? exprResultKind(formula, (id) => {
            const src = find(id)
            return src ? propKindOf(src) : undefined
          })
        : null
      const dropsFormula = formula !== null && (!formulaRk || !foldAccepts(formulaRk, kind) || !calcAvailable(kind))
      // 单位只对 number 有意义：换走 number 一并摘（与汇总来源同一条去留）
      const dropsUnit = kind !== 'number' && def.props?.[UNIT_PROP] !== undefined
      d.run((tx) =>
        tx.patch(defId, (b) => {
          patchProp(b, '_kind', kind)
          if (!keepFmt) patchProp(b, FORMAT_PROP, undefined)
          // 汇总来源只对 number 成立：换走就摘掉，不留一个「被静默忽略的来源」
          if (kind !== 'number') patchProp(b, ROLLUP_PROP, undefined)
          if (dropsFormula) patchProp(b, FORMULA_PROP, undefined)
          if (dropsUnit) patchProp(b, UNIT_PROP, undefined)
        }),
      )
      // 来源被摘掉 ⇒ 画着这一栏的块从「派生数」变回「手填／待填」，行面要跟着重画
      if (dropsRollup || dropsFormula || dropsUnit) repaintDefUsers(defId)
    },

    /**
     * 写/摘 `ref` 定义的**候选域**（`_refDomain`，软约束）。
     *
     * 一次只写**一个槽**：标签／锚块／查询是同一个判别联合的成员，`null` ＝ 不限（摘键）。
     * 顺手删掉旧形状 `_refTags` —— 两份同时在场就有「谁赢」的静默规则；
     * 读侧让 `_refDomain` 赢，写侧负责把旧键清干净（惰性迁移，不做批量搬迁）。
     * **不校验目标是否还活着**：悬空是状态不是坏形状，读侧退回不限。
     */
    setPropRefDomain: (defId: string, domain: RefDomain | null) => {
      const def = find(defId)
      if (!def || propKindOf(def) !== 'ref') return
      if (domain !== null && !isRefDomainValue(domain)) return
      // 去重是写路径的事（读路径只认形状）；两个清单档都保持用户选定的顺序
      const next =
        domain === null
          ? undefined
          : domain.kind === 'tags' || domain.kind === 'blocks'
            ? { kind: domain.kind, ids: [...new Set(domain.ids)] }
            : domain
      if (next !== undefined && (next.kind === 'tags' || next.kind === 'blocks') && next.ids.length === 0) return
      d.run((tx) =>
        tx.patch(defId, (b) => {
          patchProp(b, REF_DOMAIN_PROP, next)
          patchProp(b, REF_TAGS_PROP, undefined)
        }),
      )
    },

    /**
     * 写 `ref` 定义的**默认看法**（`_refView`）。
     *
     * 这是**看法**不是值：值层的块 id 一个字节不动。缺省态不落盘（`chip` ＝ 摘键，
     * 与格式命令「缺省不落空壳」同一口径）；非法值与非 ref 定义静默拒绝——
     * 开关只对存在的槽负责，不往坏形状里写。
     */
    setPropRefView: (defId, view) => {
      const def = find(defId)
      if (!def || propKindOf(def) !== 'ref' || !isRefViewValue(view)) return
      d.run((tx) => tx.patch(defId, (b) => patchProp(b, REF_VIEW_PROP, view === 'chip' ? undefined : view)))
    },

    /**
     * **新建并引用**：物化一个块（页块，落森林顶层）并把它的 id 写进这一格。
     *
     * 判据：这是「`@` 建页」在属性行的转世 ——
     *   · 同名地址已存在 ⇒ 直接引用它（**不改它的身份**，与 `@` 同一条口径：
     *     一个已经存在的标签不该因为被引用一次就变成页）；
     *   · 建页与写值**同一笔**事务：拆开就会留下「页建了、值没写」的半批，
     *     而用户只点了一次。
     *
     * 返回新值指向的 id（空串＝没写：名字空 / 不是 `ref` 定义 / 块不在）。
     */
    createPropRefTarget: createPropRefTargetIn,

    /** 写定义块的快捷入口位置（`panel` ＝ 摘键，回到缺省） */
    setUiPosition: (defId, position: UiPosition) => {
      if (!find(defId)) return
      d.run((tx) =>
        tx.patch(defId, (b) => patchProp(b, UI_POSITION_PROP, position === 'panel' ? undefined : position)),
      )
    },

    /**
     * **提名/取消提名代表字段**（标签块上的 `_representative`；`null` ＝ 摘键）。
     * 准入判据在核心写入口（已声明、单值 select、只有标签能提名），这里只做装配：
     * 定义块找不到就整笔不动（与 `setUiPosition` 同一失败形态）。
     */
    setRepresentative: (tagId, propId: string | null) => {
      if (!find(tagId)) return
      const def = propId === null ? null : find(propId)
      if (propId !== null && !def) return
      d.run((tx) => tx.patch(tagId, (b) => void setRepresentativeField(b, def ?? null)))
    },

    /**
     * 写/摘「子块行内属性显示」声明（`_childProps`）：`on` 加一格、`off` 摘一格，
     * 清空＝摘键（「没有声明」与「空声明」是两件事）。
     */
    setChildProps: (blockId, propId, on: boolean) => {
      const parent = find(blockId)
      if (!parent) return
      d.run((tx) =>
        tx.patch(blockId, (b) => {
          const next = childDisplayProps(b).filter((id) => id !== propId)
          if (on) next.push(propId)
          patchProp(b, CHILD_PROPS_PROP, next.length > 0 ? next : undefined)
        }),
      )
      repaintChildRows(parent)
    },

    /**
     * 写引用块这一跳的**覆盖**（`_refDisplayFollow`）：`follow` ＝ 跟随源块（删格），
     * `on`／`off` ＝ 这一跳强制继承／强制停止。
     *
     * 只对当前是传递型引用的块有可见效果；非引用块写了也只是记下意图（正文以后
     * 变成纯引用时生效），不做「现在不是就拒写」——界面只在真有这一跳时露出这一行。
     */
    setRefDisplayFollow: (blockId, mode: RefDisplayFollowMode) => {
      const parent = find(blockId)
      if (!parent) return
      const next = mode === 'follow' ? undefined : mode === 'on'
      d.run((tx) => tx.patch(blockId, (b) => patchProp(b, REF_DISPLAY_FOLLOW_PROP, next)))
      repaintSubtree(parent)
    },

    /**
     * 写源块级默认（`_refDisplayInherit`）：`on` ＝ 恢复继承（删格），
     * `off` ＝ 所有指向本块的引用都不再继承这份显示（子块属性与正文染色；引用块仍可逐跳覆盖）。
     */
    setRefDisplayInherit: (blockId, on: boolean) => {
      if (!find(blockId)) return
      d.run((tx) =>
        tx.patch(blockId, (b) => patchProp(b, REF_DISPLAY_INHERIT_PROP, on ? undefined : false)),
      )
      repaintRefChildren(blockId)
    },

    /**
     * 删一个选项 ＝ **给记录立墓碑**。
     *
     * 值一个字节都不动：记录仍在数组原位、仍读得出名字，控件显示「已删除」。
     * 恢复选项＝撤掉墓碑（入口随选项编辑器排轮）；清值是不可逆的第二个动作，
     * 不该藏在「删选项」里 —— 同类工具的数据库版「删选项连值一起删」正是这条的反面。
     */
    deleteChoice: (choiceId) => {
      const def = defOfChoice(choiceId)
      if (!def) return
      d.run((tx) =>
        tx.patch(def.id, (b) =>
          setChoices(b, patchChoice(allChoicesOf(b), choiceId, (c) => ({ ...c, deleted: true as const }))),
        ),
      )
      repaintChoiceConsumers(choiceId)
    },

    /** 撤墓碑：记录回到候选，所有还指着它的块当场解析回旧名（值一个字节不动） */
    restoreChoice: (choiceId) => {
      const def = defOfChoice(choiceId)
      if (!def) return
      d.run((tx) =>
        tx.patch(def.id, (b) =>
          setChoices(
            b,
            patchChoice(allChoicesOf(b), choiceId, (c) => {
              const { deleted: _drop, ...rest } = c
              return rest
            }),
          ),
        ),
      )
      repaintChoiceConsumers(choiceId)
    },
    /**
     * 彻底删除一条**已删除**的记录：只在权威零引用时成立。
     * 工作集模式下内存没装全 ⇒ 没核定就拒写，不把「没看到」当「没有」。
     */
    purgeChoice: (choiceId) => {
      const def = defOfChoice(choiceId)
      if (!def) return false
      const record = allChoicesOf(def).find((c) => c.id === choiceId)
      if (!record || record.deleted !== true) return false
      const used = d.choiceUsageIds(choiceId)
      if (used === null) {
        d.toast(t('ui.props.choice.unchecked'), 'warn')
        return false
      }
      if (used.length > 0) {
        d.toast(t('ui.props.choice.inUse', { count: String(used.length) }), 'warn')
        return false
      }
      d.run((tx) =>
        tx.patch(def.id, (b) => setChoices(b, allChoicesOf(b).filter((c) => c.id !== choiceId))),
      )
      return true
    },
  }
}
