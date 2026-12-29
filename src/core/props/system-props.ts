/**
 * **系统属性值的判据登记表**：`_` 前缀保留区里每一个键，「什么值算合法」只有这一个答案。
 *
 * 三个消费者吃同一张表（「什么算坏只能有一个答案」——`storage/shape.ts` 的既有纪律，
 * 从「7 个键各自内联」收成「每个键一份判据、三处共用」）：
 *
 *   · **op 产出**（`kb/diff.ts` 的 `propOps`）：tx 里的任何属性写——`setProp`、各专用方法、
 *     `patch` 的就地改——最终都从这里变成 op。在发看点判，非法值当场抛、事务逆序回滚，
 *     坏值进不了内存，更进不了日志；
 *   · **op 收端**（`kb/validate.ts`）：撤销/回放的日志与将来的远端 op 流，先验再吃；
 *   · **落盘校验**（`storage/shape.ts`）：冷启动读盘，坏形状判 corrupt（不是所有键都上落盘闸，
 *     见下）。同一份判据保证「写不进的读不出、读得出的写得过」，不会出现两档严格度。
 *
 * 判据本体住在各领域模块（alias/model/tags/hierarchy/journal/props/query/view/mount/embed）——
 * 本文件**只做表**，不写第二份判据。
 *
 * ## 刻意不上落盘闸的演进键
 *
 *   · `_automation`：旧定义需保留而不能执行；历史/同步重放仍识别已知旧形状，新写入
 *     与执行只认当前定义。不能因一条遗留规则阻断其他数据或丢失旧规则。
 *
 *   · `_query`：条件形状会演进，旧条件读不出来是**已设计的降级态**（读侧显式提示，
 *     照 `_views` 逐项宽容的先例）；写侧照条件源／SQL 源的判据拒，读侧不判 corrupt。
 *   · `_type`：写侧接受未知 id 是设计（读侧降级成默认类型画，`types.ts` 的 `typeDeclOf`）。
 *     校验它等于假装认识所有类型——登记为「开放」，检查恒真。
 *
 * ⚠️ 本文件零 DOM、零持久化、零 store：纯表 ＋ 一个纯函数，能直接单测。
 */
import {
  ACTIVE_VIEW_PROP,
  ALIASES_PROP,
  ASSET_ALIGN_PROP,
  ASSET_PROP,
  ASSET_W_PROP,
  CALLOUT_PROP,
  CALLOUT_TYPES_PROP,
  CODE_TEXT_PROP,
  HTML_HEIGHT_PROP,
  HTML_SOURCE_PROP,
  MATH_TEXT_PROP,
  isMathTextValue,
  REMOTE_PROP,
  POSTER_PROP,
  isRemoteMediaUrlValue,
  COLOR_PROP,
  CONFLICTS_PROP,
  DYE_PROP,
  DEFAULT_DISPLAY_PROPS_PROP,
  DEFAULT_FILTER_PROP,
  DEFAULT_GROUP_PROP,
  DEFAULT_SHOW_PATHS_PROP,
  DELETED_AT_PROP,
  DISPLAY_PROP,
  DOC_MODE_PROP,
  ICON_PROP,
  LANG_PROP,
  LISTS_PROP,
  LOOK_PROP,
  REF_PROP,
  START_PROP,
  STYLE_PROP,
  VIEWS_PROP,
} from '../model/model.ts'
import { isAliasesValue } from '../identity/alias.ts'
import { isColorSlot } from '../model/runs.ts'
import { FILL_PROP, isAssetAlignValue, isAssetRefValue, isAssetSlotValue, isAssetWidthValue, isBlockStyle, isCodeTextValue, isColorValue, isDisplayValue, isDyeConfig, isIconValue, isListsValue } from '../model/model.ts'
import { TAGS_PROP, isTagRefList } from '../identity/tags.ts'
import { BELONGS_TO_PROP, isBelongsToRefs } from '../relations/hierarchy.ts'
import { ANNOTATES_PROP, isAnnotatesPairs } from '../relations/annotates.ts'
import { CITE_PROP, isCiteValue } from '../relations/cite.ts'
import { isJournalDate } from '../identity/journal.ts'
import { isConflictEntries } from '../sync/conflicts.ts'
import {
  CARDINALITY_PROP,
  REF_DISPLAY_FOLLOW_PROP,
  REF_DISPLAY_INHERIT_PROP,
  CHILD_PROPS_PROP,
  CHOICES_PROP,
  DEFAULT_PROP,
  EXCLUSIVE_TO_PROP,
  FIELD_DEFS_PROP,
  FIELD_HIDDEN_PROP,
  FORMAT_PROP,
  OWN_PROPS_PROP,
  REF_TAGS_PROP,
  REPRESENTATIVE_PROP,
  REF_VIEW_PROP,
  ROLLUP_PROP,
  TARGET_PROP,
  TARGET_PROPERTY_PROP,
  UNIT_PROP,
  UI_POSITION_PROP,
  USE_PROP,
  isCardinalityValue,
  isRefDisplayFollowValue,
  isRefDisplayInheritValue,
  isChildPropsValue,
  isChoicesValue,
  isDefaultValue,
  isFieldDefRefs,
  isFieldHiddenRefs,
  isFormatValue,
  isOwnPropSlots,
  isPropKind,
  isRefTagIds,
  isRepresentativeValue,
  isRefViewValue,
  isUiPositionValue,
  isUseValue,
  isTargetValue,
  isUnitValue,
} from './props.ts'
import { isQueryNode, isQuerySpec } from '../query/query.ts'
import { isSqlQuerySpec } from '../query/sql.ts'
import { isAutomationDef, isHistoricalAutomationDef } from '../automation/automation.ts'
import { REF_DOMAIN_PROP, isRefDomainValue } from './ref-domain.ts'
import { isRollupValue } from '../rollup.ts'
import { FORMULA_PROP, isFormulaValue } from './formula.ts'
import { isActiveViewValue, isViewsValue } from '../views/view.ts'
import { MOUNTS_PROP, isMountsValue } from '../views/mount.ts'
import { isLookValue } from '../views/embed.ts'
import { COVER_PROP, isCoverConfig } from '../views/cover.ts'
import { isPosterValue } from '../views/poster.ts'
import { DOC_TREE_PROP, isDocTreeValue } from '../doctree/doc-tree.ts'
import { ASKS_PROP, isAskList } from '../cards/asks.ts'
import { MASKS_PROP, QUIZ_PROP, isMaskList, isQuiz } from '../cards/masks.ts'
import { CARD_FLAGS_PROP, REVIEWS_PROP, isCardFlagList, isReviewList } from '../cards/record.ts'
import { isHtmlHeightValue, isHtmlSourceValue } from '../widget/widget.ts'

/**
 * 键 → 值判据。**这张表就是「系统键总清单」的运行时权威**（与 `model.ts` 的
 * `SystemPropId` 一一对应，`arch-check` 钉住两边不漂）；
 * 不在表里的 `_` 键一律拒绝写入——新键必须先来这里登记，没有「顺手写一个」这回事。
 */
export const SYSTEM_PROP_CHECKS: Readonly<Record<string, (value: unknown) => boolean>> = {
  // 结构槽（model.ts）
  _type: () => true, // 开放：未知 id 读侧降级，写侧不假装认识
  [LANG_PROP]: (v) => typeof v === 'string' && v.trim() !== '',
  // 行样式：封闭四值。未知值读侧按缺省 ul 画（不判 corrupt、不静默改盘）
  [STYLE_PROP]: isBlockStyle,
  // 有序列表起始数：非负整数（只有 ol 的第一项会写；序号本身是位置）
  [START_PROP]: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0,
  // 文档模式：布尔（缺省关）；只在中心聚焦面读，读写都不碰 `_style`
  [DOC_MODE_PROP]: (v) => typeof v === 'boolean',
  // 引述类型：值域开放（类型记录 id），只挡空值。拼错的 id 由命令层的
  // 「类型存在且未删」闸拦；读侧遇到未知值按缺省画，不静默改盘
  [CALLOUT_PROP]: (v) => typeof v === 'string' && v.trim() !== '',
  // 引述类型表（隐藏单例块上的记录域）：与 `_choices` 同一份形状判据
  [CALLOUT_TYPES_PROP]: isChoicesValue,
  [DOC_TREE_PROP]: isDocTreeValue,
  [REVIEWS_PROP]: isReviewList,
  [CARD_FLAGS_PROP]: isCardFlagList,
  [MASKS_PROP]: isMaskList,
  [QUIZ_PROP]: isQuiz,
  [ASKS_PROP]: isAskList,
  [FILL_PROP]: isColorSlot,
  [CODE_TEXT_PROP]: isCodeTextValue,
  [HTML_SOURCE_PROP]: isHtmlSourceValue,
  [HTML_HEIGHT_PROP]: isHtmlHeightValue,
  [MATH_TEXT_PROP]: isMathTextValue,
  [REMOTE_PROP]: isRemoteMediaUrlValue,
  [POSTER_PROP]: isPosterValue,
  // 图片块的身体：资产 hash（非空字符串）。字节在资产库，这里只有地址
  [ASSET_PROP]: isAssetSlotValue,
  // 外部来源：根 id ＋ 相对路径 ＋ 引用时版本快照；字节在库外，不随库走
  [REF_PROP]: isAssetRefValue,
  // 图片块的显示：宽度比例（0,1] 与对齐（l/c/r）——只影响这一块，不动资产
  [ASSET_W_PROP]: isAssetWidthValue,
  [ASSET_ALIGN_PROP]: isAssetAlignValue,
  [ICON_PROP]: isIconValue,
  [COLOR_PROP]: isColorValue, // 身份色：色板封闭集（identity/faces.ts 的链只认封闭集内的值）
  // 正文染色范围：{ self?, member? } 各取 line|tree；空对象不留盘（关＝删键）
  [DYE_PROP]: isDyeConfig,
  _date: isJournalDate,
  [ALIASES_PROP]: isAliasesValue,
  [LISTS_PROP]: isListsValue,
  [DISPLAY_PROP]: isDisplayValue,
  _query: (v) => isQuerySpec(v) || isSqlQuerySpec(v),
  // 自动化定义（触发器＋条件＋步骤）：写侧只收合法定义（`mkAutomationBlock` 的 canonical 形状）；
  // 读侧（shape.ts）不上落盘闸——坏形状按「定义读不出来」降级显示，与 `_query` 同一条宽容
  _automation: isAutomationDef,
  [VIEWS_PROP]: isViewsValue,
  [ACTIVE_VIEW_PROP]: isActiveViewValue,
  [DEFAULT_FILTER_PROP]: isQueryNode,
  // 默认看法的显示覆写：白名单（非空字符串数组），空数组＝只标题也合法——同一形状复用 `_childProps` 判据
  [DEFAULT_DISPLAY_PROPS_PROP]: isChildPropsValue,
  // 默认看法的行首路径开关：只有 false 一个合法值（开回默认＝删格，恒真 true 不落盘）
  [DEFAULT_SHOW_PATHS_PROP]: (v) => v === false,
  // 默认看法的分段键：现阶段只有 'hostPage' 有面（语义校验在命令层，这里只挡形状）
  [DEFAULT_GROUP_PROP]: (v) => typeof v === 'string' && v !== '',
  [LOOK_PROP]: isLookValue,
  // 封面配置：来源属性 id + 高度/垂直位置（缺省值可不落）；坏形状写侧拒、读侧降级
  [COVER_PROP]: isCoverConfig,
  // 字段定义（props.ts）
  _kind: isPropKind,
  [FORMAT_PROP]: isFormatValue,
  // 汇总来源（域＋谓词＋度量）：形状判据只在 `core/rollup.ts` 一份（写侧同一条）
  [ROLLUP_PROP]: isRollupValue,
  // 公式来源（值表达式）：形状判据只在 `core/props/value-expr.ts` 一份（经 formula.ts 转口）
  [FORMULA_PROP]: isFormulaValue,
  [TARGET_PROP]: isTargetValue,
  [TARGET_PROPERTY_PROP]: (v) => typeof v === 'string' && v.trim() !== '',
  [UNIT_PROP]: isUnitValue,
  [FIELD_DEFS_PROP]: isFieldDefRefs,
  // 声明的显示过滤：`_fieldDefs` 的子集（同一形状；悬空由读侧忽略）
  [FIELD_HIDDEN_PROP]: isFieldHiddenRefs,
  // 提名代表字段：定义块 id（非空字符串；悬空合法，读侧按缺席处理）
  [REPRESENTATIVE_PROP]: isRepresentativeValue,
  // 定义专属标签：缺省＝全局；有值＝该标签块 id（非空字符串）
  [EXCLUSIVE_TO_PROP]: (v) => typeof v === 'string' && v.trim() !== '',
  // 选项记录域：`select` 的值域住定义块上；记录**不进森林**
  [CHOICES_PROP]: isChoicesValue,
  [USE_PROP]: isUseValue,
  [CARDINALITY_PROP]: isCardinalityValue,
  [OWN_PROPS_PROP]: isOwnPropSlots,
  [CHILD_PROPS_PROP]: isChildPropsValue,
  [REF_DISPLAY_FOLLOW_PROP]: isRefDisplayFollowValue,
  [REF_DISPLAY_INHERIT_PROP]: isRefDisplayInheritValue,
  [UI_POSITION_PROP]: isUiPositionValue,
  // `ref` 定义的候选标签（旧形状：读侧当标签档认；新写入走后一条）
  [REF_TAGS_PROP]: isRefTagIds,
  // `ref` 定义的默认看法（看法槽：只改值行的画法，值层的块 id 不动）
  [REF_VIEW_PROP]: isRefViewValue,
  // `ref` 定义的候选域（软约束：标签成员／锚块子树／查询结果；缺席＝不限）
  [REF_DOMAIN_PROP]: isRefDomainValue,
  [DEFAULT_PROP]: isDefaultValue,
  // 归属与标签
  [BELONGS_TO_PROP]: isBelongsToRefs,
  [TAGS_PROP]: isTagRefList,
  [MOUNTS_PROP]: isMountsValue,
  // 真并发的输家：每条冲突一个元素格，模型里这一格是它们的数组（形状见 `sync/conflicts.ts`）
  [CONFLICTS_PROP]: isConflictEntries,
  // 备注边：备注块 → 它标注的（宿主块，区间锚）对
  [ANNOTATES_PROP]: isAnnotatesPairs,
  // 摘录出处：摘录块 → 书块 id ＋ locator；槽是唯一真相，cites 边由它派生
  [CITE_PROP]: isCiteValue,
  // 删除标记：正常只经 `block.exist` 走（`isPropCell` 把它挡在 prop op 外），
  // 登记在这里是收端的完整性——真有人把它当 prop.set 送来，值必须是毫秒数
  [DELETED_AT_PROP]: (v) => typeof v === 'number',
}

/**
 * 系统键判据的统一入口：`null` ＝ 合法；否则给一句英文理由（开发者日志与断言用，
 * 不是用户文案）。**未登记的 `_` 键也算非法**——保留区里没有「临时随便放一个」的格子。
 */
export type SystemPropContext = 'write' | 'replay'

export function systemPropViolation(name: string, value: unknown, context: SystemPropContext = 'write'): string | null {
  if (!name.startsWith('_')) return null
  const check = SYSTEM_PROP_CHECKS[name]
  if (!check) return `unregistered system prop "${name}" — add it to core/system-props.ts`
  if (check(value)) return null
  // 只有历史流/同步可原样接收已知旧定义；新写入与执行仍走同一份严格登记表。
  if (context === 'replay' && name === '_automation' && isHistoricalAutomationDef(value)) return null
  return `invalid value for system prop "${name}"`
}
