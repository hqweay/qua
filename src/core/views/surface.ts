/**
 * 中心的一个「位置」可以由块视图或系统面来承载：
 * 内容从「块」扩成 `{block | derived | utility}`。
 *
 * · **块**：一份保存的视图（已有机制，不在这里）；
 * · **派生面**：宿主现算的卡（目录＝`DERIVED_CARDS`）在中心的一次露面；
 * · **工具面**：应用自带的系统级表面（搜索、设置…），**闭集目录**在本文件。
 *
 * 工具面为什么收成目录（与派生卡目录同一条判据）：打开入口、固定名、渲染分支穷举，
 * 都从这一份来；加一行＝编译期全红，而不是「点了没反应」。
 * 工具面不是块（不可寻址、不进回收站），也不是派生卡（没有拥有者、没有条件）——
 * 它是「这台应用自带的一个面」。
 *
 * 面是 tab 的一个**落点**（tab 的当前所在与前进/后退栈都是落点）：打开一张面＝在当前
 * 页签里导航过去，⌘[ 退回离开前的位置。导航唯一按视图去重的是块（一块只有一个家 tab）。
 */
import type { MsgId } from '../infra/msg.ts'
import type { CalendarMode } from './view.ts'
import { DERIVED_CARDS, isDerivedCardId, type DerivedCardId } from './dock.ts'
// 工具面目录住叶子（槽与中心两边共用，见 `utility-face.ts` 的说明）；这里再出口给既有读者
export { isUtilityFaceId, UTILITY_FACES, type UtilityFaceDecl, type UtilityFaceId } from './utility-face.ts'
import { isUtilityFaceId, UTILITY_FACES, type UtilityFaceId } from './utility-face.ts'

/** 一张表面的身份（tab 落点与历史点里只存这一份；块落点不用它） */
export type SurfaceRef =
  | { kind: 'derived'; card: DerivedCardId }
  | { kind: 'utility'; face: UtilityFaceId }

/**
 * 中心表面宿主能收的一格：一张面（派生/工具）或空白页签的起步面。
 * 阅读/播放是块落点的另外两面，走各自通道，不在这里。
 */
export type CenterBodyRef = SurfaceRef | { kind: 'newtab' }

/**
 * 一张表面的身份键：派生/工具按 kind。用于标题/图标取目录、历史快照比对与
 * 面实例是否还被引用的判据；「这个 id 存不存在」归两张目录各自的守卫。
 */
export function surfaceRefKey(ref: SurfaceRef): string {
  return ref.kind === 'derived' ? `derived:${ref.card}` : `utility:${ref.face}`
}

/**
 * 中心能直接接住的**派生卡**：身体是纯派生 DOM（每次现造、无槽绑定）。
 * 反链卡的身体是绑在槽上的持久实例（表单/编辑器），把它搬进中心
 * 要么搬走槽里的 DOM、要么造第二份——进中心等各自的中心身体立项。
 */
export const CENTER_DERIVED_CARDS: readonly DerivedCardId[] = ['trash', 'calendar']

/** 这个派生卡 id 能不能作为中心位置打开（目录成员 ∧ 中心接得住） */
export function centerDerivedOpenable(card: string): card is DerivedCardId {
  return isDerivedCardId(card) && CENTER_DERIVED_CARDS.includes(card)
}

/**
 * 一张表面引用过不过守卫（打开入口的唯一放行判据；未知 id 与坏形状都在这里挡下，不到渲染）。
 *
 * 入口线上传的是**宽形状**（`{kind, id}`，命令参数与门面签名共用），这里返回**规范形态**
 * （派生＝`card`、工具＝`face`）——守卫不但说「过不过」，还把形状换好，调用方不再各判一遍。
 */
export function validSurfaceRef(ref: unknown): SurfaceRef | null {
  if (!ref || typeof ref !== 'object') return null
  const o = ref as Record<string, unknown>
  if (typeof o.id !== 'string') return null
  if (o.kind === 'derived') return centerDerivedOpenable(o.id) ? { kind: 'derived', card: o.id } : null
  if (o.kind === 'utility') return isUtilityFaceId(o.id) ? { kind: 'utility', face: o.id } : null
  return null
}

/** 表面的固定名（派生取派生卡目录、工具取工具面目录；不认识的 id 返回 null） */
export function surfaceTitleOf(ref: SurfaceRef): MsgId | null {
  if (ref.kind === 'derived') {
    return DERIVED_CARDS.find((d) => d.id === ref.card)?.label ?? null
  }
  return UTILITY_FACES.find((d) => d.id === ref.face)?.label ?? null
}

/** 表面的固定图标（与标题同一份目录；块不走这里，走 iconOf/faceOf） */
export function surfaceIconOf(ref: SurfaceRef): string | null {
  if (ref.kind === 'derived') {
    return DERIVED_CARDS.find((d) => d.id === ref.card)?.icon ?? null
  }
  return UTILITY_FACES.find((d) => d.id === ref.face)?.icon ?? null
}

/**
 * **面内位置快照**：历史点回到离开那一刻，而不是面「现在」在哪（与块视图的 ViewState 同一条）。
 * 只有「看的是哪一页/哪一词/哪一天」的面有位置；单一视图的面（回收站/卡片/助手）位置就是它本身。
 */
export type SurfacePlaceState =
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'search'; term: string; selectedId: string }
  | { kind: 'calendar'; date: string; mode: CalendarMode }

/**
 * 设置面的**页**：命令带页名进来时用（同步入口落「连接」）。
 * 闭集住 core：命令参数与设置面的位置共用同一份，写错一个值在守卫处就被挡下。
 */
export type SettingsSection = 'interface' | 'theme' | 'plugins' | 'calendar' | 'cards' | 'keys' | 'sync' | 'ai' | 'api' | 'about'

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  'interface',
  'theme',
  'plugins',
  'calendar',
  'cards',
  'keys',
  'sync',
  'ai',
  'api',
  'about',
]

export function isSettingsSection(v: unknown): v is SettingsSection {
  return typeof v === 'string' && (SETTINGS_SECTIONS as readonly string[]).includes(v)
}
