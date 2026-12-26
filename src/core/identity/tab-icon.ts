/**
 * **页签图标**：一个纯函数回答「这个块在页签前部画什么」。
 *
 * 复用脸/信号链（`iconOf`／`faceOfByFind`）与模型真实判据（`blockTypeOf`／`styleOf`／
 * `presentedHeadingLevelAt`／身份谓词），不在 UI 里看标题猜。顺序：
 *   显式 `_icon` > 自身角色（标签/日记/页/查询/定义） > 类型（代码/数学/引用/分割线/
 *   图片/露面/自动化） > 任务状态属性（checkbox） > 借主标签的显式 `_icon` >
 *   行样式（标题级别 / 有序 / 段落 / 无序）。
 *
 * 页仍是 `file`（页面身份）；普通块不再拿 `file` 兜底——默认大纲行是 `list`。
 * 默认图标仍不落盘，换语言/主题/版本只影响这一层的回落。
 */
import {
  blockTypeOf,
  isAutomationBlock,
  prop,
  styleOf,
  type Block,
  type Doc,
} from '../model/model.ts'
import { presentedHeadingLevelAt } from '../model/style.ts'
import { pathTo } from '../model/tree.ts'
import {
  ASSET_TYPE,
  isDividerBlock,
  isMathBlock,
  isQuoteContainer,
} from '../model/types.ts'
import { isReferenceBlock } from '../views/embed.ts'
import { TASK_STATUS_PROP_ID } from '../props/props.ts'
import { faceOfByFind, iconOf } from './faces.ts'
import type { FindBlock } from '../relations/ref.ts'

export interface TabIconContext {
  /** 块页签装载的文档：用于按真实位置派生标题级别（缺失时退通用 heading） */
  doc?: Doc
  /** 查标签块（借主标签的显式 `_icon`）；不给则跳过借形档 */
  find?: FindBlock
  /** 呈现级别已经算好时直接给（文档行的抓手）；不给就从 `doc` 里现算 */
  headingLevel?: number
}

/**
 * 日记流页签的图标（视图级，不跟单日日记块走）。
 *
 * 单枚日历归日记流／回到今日（两者本来就同源）；带日格的日历让给「日历」
 * 视图与派生卡——那一面看的是一整月，日格才是它的形状。
 */
export const FEED_TAB_ICON = 'lucide:calendar'

/** 一级一名的标题图例（icon-catalog 的封闭集；超过 H6 封顶 H6） */
const HEADING_ICONS = [
  'lucide:heading-1',
  'lucide:heading-2',
  'lucide:heading-3',
  'lucide:heading-4',
  'lucide:heading-5',
  'lucide:heading-6',
] as const

/**
 * 这一块在页签前部应显示的图标（`lucide:*`；显式 `_icon` 原样返回）。
 * 只做判据与回落，不碰 DOM、不落盘。
 */
export function tabIconOf(b: Block, ctx: TabIconContext = {}): string {
  // 显式脸 + 角色 + code/math 由现有单一链回答；这里只补它没有的类型与行样式。
  const base = iconOf(b)
  if (base !== undefined) return base
  if (isAutomationBlock(b)) return 'lucide:zap'
  if (isQuoteContainer(b)) return 'lucide:quote'
  if (isDividerBlock(b)) return 'lucide:minus'
  if (blockTypeOf(b) === ASSET_TYPE) return 'lucide:image'
  if (isMathBlock(b)) return 'lucide:sigma'
  if (isReferenceBlock(b)) return 'lucide:layers'
  if (prop<unknown>(b, TASK_STATUS_PROP_ID) !== undefined) return 'lucide:check-square'
  const borrowed = faceOfByFind(b, ctx.find)
  if (borrowed !== undefined) return borrowed
  const style = styleOf(b)
  if (style === 'h') {
    const shown = ctx.headingLevel ?? (ctx.doc && pathTo(ctx.doc, b.id) ? presentedHeadingLevelAt(ctx.doc, b.id) : undefined)
    if (shown === undefined) return 'lucide:heading'
    const level = Math.min(6, Math.max(1, shown))
    return HEADING_ICONS[level - 1]!
  }
  if (style === 'ol') return 'lucide:list-ordered'
  if (style === 'p') return 'lucide:pilcrow'
  return 'lucide:list'
}
