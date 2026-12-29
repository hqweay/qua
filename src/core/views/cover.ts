/**
 * **封面**：画廊卡的脸，也用于单主体屏根行（页／标签／聚焦块）顶部的可选封面横幅。
 *
 * 两块口径合成一条：
 *   · 画廊卡自动取图（`coverAssetOf`）：首个有值图片属性 → 身体槽 → 行内首图；
 *     钉了一栏只认那一栏；
 *   · 根行封面（`_cover`）：来源是**某一格属性**（属性定义块 id），值里的第一枚合法
 *     asset 引用（内态 hash 或外链）＝封面；多值属性只取第一枚，不另造「第二套封面」。
 *
 * 封面配置住块自身（系统属性 `_cover`），随普通属性格落盘／同步／撤销：
 *   `{ prop?, off?, h?, y? }` —— `prop` 是钉选来源；`off` 持久关闭自动首图；
 *   `h` 是横幅高度 px，`y` 是 `object-position` 垂直百分比。
 * 缺省值不落盘（`h: 200`、`y: 50` 读侧补）；坏形状读侧宽容（按缺省/缺席），
 * 写侧由 `SYSTEM_PROP_CHECKS` 用 `isCoverConfig` 同一份判据把守。
 *
 * 来源属性被删／不再是 asset／值空了／图缺失时**不假装有封面**：`coverDisplayOf`
 * 给出可解释的 fallback 态（界面画一条可恢复的轻提示），不把破图或空图当封面。
 */
import { assetViewUsable, isImageMime, type AssetView } from '../infra/assets.ts'
import { sameValue } from '../infra/same-value.ts'
import { assetOf, isDeleted, isPropDefBlock, prop, type Block } from '../model/model.ts'
import { assetRefsOf, fieldRows, formatOf, isImageAssetRow, propKindOf, propLabel, type FieldRow, type RowDerive } from '../props/props.ts'

/** 一块选定的封面来源属性里第一枚合法图片引用；给了 `find` 时顺带校验它确实是图片属性。 */
function coverRefOfProp(
  block: Block,
  propId: string,
  find?: (id: string) => Block | undefined,
): string {
  if (find) {
    const def = find(propId)
    if (!def || isDeleted(def) || !isPropDefBlock(def)) return ''
    if (!isImageAssetRow({ kind: propKindOf(def), format: formatOf(def) })) return ''
  }
  return assetRefsOf(block.props?.[propId])[0] ?? ''
}

/**
 * 画廊卡的封面取图：视图显式选择就是「这张视图按这个字段取图」的指令。
 *
 * 优先级：视图 `coverProp` > 块自己的 `_cover.prop` > 首个有值图片属性 > 身体槽／行内首图。
 * 视图不选（`''` 或缺省）时沿用块自己的来源，块也没有才自动。
 * 两种显式来源为空／悬空／非图片属性时都不回退到下一层——那是「按选定的那一栏它
 * 没有封面」这个事实，换一张图读起来像选错了栏；`find` 把非图片属性挡在来源之外。
 */
export function coverAssetOf(
  block: Block,
  pin?: string,
  find?: (id: string) => Block | undefined,
  firstImageProp = '',
): string {
  if (pin !== undefined && pin !== '') return coverRefOfProp(block, pin, find)
  if (coverConfigOf(block)?.off === true) return ''
  const recordProp = coverConfigOf(block)?.prop
  if (recordProp) return coverRefOfProp(block, recordProp, find)
  if (firstImageProp !== '') return firstImageProp
  const body = assetOf(block)
  if (body !== '') return body
  for (const run of block.content) if (run.t === 'asset') return run.asset
  return ''
}

/** 首个有值图片属性里的第一张图（`FieldRow` 顺序就是属性定义顺序）。 */
export function firstImageAssetOf(rows: readonly FieldRow[]): string {
  const row = firstImageRowOf(rows)
  return row ? assetRefsOf(row.value)[0] ?? '' : ''
}

function firstImageRowOf(rows: readonly FieldRow[]): FieldRow | undefined {
  for (const row of rows) {
    if (row.filled && isImageAssetRow(row) && assetRefsOf(row.value)[0] !== undefined) return row
  }
  return undefined
}

/** 稳定地把有图项放前面；组内次序保持传入顺序。 */
export function imagesFirst<T>(items: readonly T[], hasImage: (item: T) => boolean): T[] {
  const withImage: T[] = []
  const withoutImage: T[] = []
  for (const item of items) (hasImage(item) ? withImage : withoutImage).push(item)
  return [...withImage, ...withoutImage]
}

/** 块上的封面配置（系统属性）；值域见 `isCoverConfig`／`coverConfigOf`。 */
export const COVER_PROP = '_cover' as const

export const COVER_MIN_HEIGHT = 80
export const COVER_MAX_HEIGHT = 480
export const COVER_DEFAULT_HEIGHT = 200
export const COVER_MIN_Y = 0
export const COVER_MAX_Y = 100
export const COVER_DEFAULT_Y = 50
export const COVER_HEIGHT_STEP = 16
export const COVER_Y_STEP = 5
/** Shift 加速档（键盘一次调四步） */
export const COVER_KEY_BOOST = 4

export interface CoverConfig {
  /** 来源属性定义块 id（值里的第一枚合法 asset 引用＝封面）；缺省表示自动首图 */
  prop?: string
  /** 用户明确关闭自动封面时为 true；与来源属性互斥 */
  off?: true
  /** 横幅高度 px（缺省 200） */
  h?: number
  /** object-position 垂直百分比 0–100（缺省 50；0 露顶，100 露底） */
  y?: number
}

export interface CoverPatch {
  /** `null`／空串＝回到自动来源；省略＝不动来源 */
  prop?: string | null
  /** 是否显示封面；false 持久关闭，true 回到自动首图；选来源也会隐含开启 */
  enabled?: boolean
  /** `null`＝回到缺省高度；省略＝不动 */
  height?: number | null
  /** `null`＝回到缺省位置；省略＝不动 */
  y?: number | null
}

/** `_cover` 的写侧/落盘形状判据（与 `SYSTEM_PROP_CHECKS`、`shape.ts` 共用）。 */
export function isCoverConfig(v: unknown): v is CoverConfig {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const r = v as Record<string, unknown>
  for (const k of Object.keys(r)) {
    if (k !== 'prop' && k !== 'off' && k !== 'h' && k !== 'y') return false
  }
  if ('prop' in r && (typeof r.prop !== 'string' || r.prop.trim() === '')) return false
  if ('off' in r && r.off !== true) return false
  if (r.off === true && 'prop' in r) return false
  if ('h' in r) {
    if (typeof r.h !== 'number' || !Number.isFinite(r.h) || r.h < COVER_MIN_HEIGHT || r.h > COVER_MAX_HEIGHT) return false
  }
  if ('y' in r) {
    if (typeof r.y !== 'number' || !Number.isFinite(r.y) || r.y < COVER_MIN_Y || r.y > COVER_MAX_Y) return false
  }
  return 'prop' in r || r.off === true || 'h' in r || 'y' in r
}

export function clampCoverHeight(n: number): number {
  if (!Number.isFinite(n)) return COVER_DEFAULT_HEIGHT
  return Math.min(COVER_MAX_HEIGHT, Math.max(COVER_MIN_HEIGHT, Math.round(n)))
}

export function clampCoverY(n: number): number {
  if (!Number.isFinite(n)) return COVER_DEFAULT_Y
  return Math.min(COVER_MAX_Y, Math.max(COVER_MIN_Y, Math.round(n)))
}

/** 把配置归一化成落盘形状：缺省值不落盘，数值夹进合法区间。 */
export function canonicalCoverConfig(cfg: CoverConfig | undefined): CoverConfig | undefined {
  if (!cfg) return undefined
  const propId = cfg.prop?.trim() ?? ''
  if (cfg.off !== true && propId === '' && cfg.h === undefined && cfg.y === undefined) return undefined
  const out: CoverConfig = {}
  if (cfg.off === true) out.off = true
  else if (propId !== '') out.prop = propId
  if (cfg.h !== undefined) {
    const h = clampCoverHeight(cfg.h)
    if (h !== COVER_DEFAULT_HEIGHT) out.h = h
  }
  if (cfg.y !== undefined) {
    const y = clampCoverY(cfg.y)
    if (y !== COVER_DEFAULT_Y) out.y = y
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** 读侧宽容取法：坏值按缺席处理，数值夹进合法区间，缺省值不返回。 */
export function coverConfigOf(b: Block | null | undefined): CoverConfig | undefined {
  const raw = b ? prop<unknown>(b, COVER_PROP) : undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const propId = typeof r.prop === 'string' ? r.prop.trim() : ''
  const off = r.off === true && propId === ''
  if (!off && propId === '' && typeof r.h !== 'number' && typeof r.y !== 'number') return undefined
  const out: CoverConfig = {}
  if (off) out.off = true
  else if (propId !== '') out.prop = propId
  if (typeof r.h === 'number' && Number.isFinite(r.h)) {
    const h = clampCoverHeight(r.h)
    if (h !== COVER_DEFAULT_HEIGHT) out.h = h
  }
  if (typeof r.y === 'number' && Number.isFinite(r.y)) {
    const y = clampCoverY(r.y)
    if (y !== COVER_DEFAULT_Y) out.y = y
  }
  return out
}

export function coverHeightOf(b: Block | null | undefined): number {
  return coverConfigOf(b)?.h ?? COVER_DEFAULT_HEIGHT
}

export function coverYOf(b: Block | null | undefined): number {
  return coverConfigOf(b)?.y ?? COVER_DEFAULT_Y
}

/**
 * 把一次补丁写进块的 `_cover`（纯函数、就地改 `props`）。
 * 返回是否真的变了；没变不写，免得占一格撤销。
 */
export function applyCoverPatch(b: Block, patch: CoverPatch): boolean {
  const before = coverConfigOf(b)
  let next: CoverConfig | undefined = before ? { ...before } : undefined
  if ('prop' in patch) {
    const p = typeof patch.prop === 'string' ? patch.prop.trim() : ''
    if (p === '') {
      if (next) { delete next.prop; delete next.off }
    }
    else if (next) { next.prop = p; delete next.off }
    else next = { prop: p }
  }
  if ('enabled' in patch) {
    if (patch.enabled === false) {
      if (next) { delete next.prop; next.off = true }
      else next = { off: true }
    } else if (patch.enabled === true && next) delete next.off
  }
  if (('height' in patch || 'y' in patch) && !next) next = {}
  if ('height' in patch) {
    if (patch.height === null) {
      if (next) delete next.h
    } else if (typeof patch.height === 'number' && Number.isFinite(patch.height)) {
      if (next) next.h = clampCoverHeight(patch.height)
    }
  }
  if ('y' in patch) {
    if (patch.y === null) {
      if (next) delete next.y
    } else if (typeof patch.y === 'number' && Number.isFinite(patch.y)) {
      if (next) next.y = clampCoverY(patch.y)
    }
  }
  const canonical = canonicalCoverConfig(next)
  const beforeCanonical = canonicalCoverConfig(before)
  const hadKey = b.props !== undefined && COVER_PROP in (b.props ?? {})
  if (sameValue(canonical ?? null, beforeCanonical ?? null) && hadKey === (canonical !== undefined)) {
    return false
  }
  const props = { ...(b.props ?? {}) }
  if (canonical !== undefined) props[COVER_PROP] = canonical
  else delete props[COVER_PROP]
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
  return true
}

/** 拖拽手柄：从起始高度量起，向下拉大、向上缩小，夹进合法区间。 */
export function coverHeightAfterDrag(startHeight: number, deltaY: number): number {
  return clampCoverHeight(clampCoverHeight(startHeight) + (Number.isFinite(deltaY) ? deltaY : 0))
}

/**
 * 拖拽图片：只改垂直位置（横向位移不参与）。
 * 向下拉（deltaY > 0）露出图片上部 ⇒ `object-position` 的 Y 减小；向上拉露出下部 ⇒ Y 增大。
 */
export function coverYAfterDrag(startY: number, deltaY: number, heightPx: number): number {
  const base = clampCoverY(startY)
  if (!Number.isFinite(deltaY) || !Number.isFinite(heightPx) || heightPx <= 0) return base
  return clampCoverY(base - (deltaY / heightPx) * 100)
}

/** 键盘调整高度：↑ 收短（手柄上移）、↓ 拉高；Shift 加速。 */
export function coverHeightAfterKey(startHeight: number, key: string, boost = false): number | null {
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null
  const step = COVER_HEIGHT_STEP * (boost ? COVER_KEY_BOOST : 1)
  return clampCoverHeight(clampCoverHeight(startHeight) + (key === 'ArrowDown' ? step : -step))
}

/** 键盘调整垂直位置：↑ 看图片上部（Y 减小）、↓ 看下部（Y 增大）；Shift 加速。 */
export function coverYAfterKey(startY: number, key: string, boost = false): number | null {
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null
  const step = COVER_Y_STEP * (boost ? COVER_KEY_BOOST : 1)
  return clampCoverY(clampCoverY(startY) + (key === 'ArrowDown' ? step : -step))
}

/** 封面来源候选：块上声明的图片 `asset` 属性（可多值）；显示首图数量与封面引用。 */
export interface CoverSourceChoice {
  propId: string
  label: string
  count: number
  ref: string
}

export function coverSourceChoices(block: Block, rows: readonly FieldRow[]): CoverSourceChoice[] {
  const out: CoverSourceChoice[] = []
  for (const row of rows) {
    if (!isImageAssetRow(row)) continue
    if (!row.def || isDeleted(row.def) || !isPropDefBlock(row.def)) continue
    const refs = assetRefsOf(row.value !== undefined ? row.value : block.props?.[row.propId])
    out.push({
      propId: row.propId,
      label: row.label || propLabel(row.def) || row.propId,
      count: refs.length,
      ref: refs[0] ?? '',
    })
  }
  return out
}

export type CoverFallbackReason = 'dangling' | 'not-asset' | 'empty' | 'not-image' | 'missing' | 'unavailable'

export type CoverDisplay =
  | { state: 'none' }
  | {
      state: 'ready'
      prop: string
      label: string
      ref: string
      count: number
      url: string
      height: number
      y: number
    }
  | {
      state: 'pending'
      prop: string
      label: string
      ref: string
      count: number
      height: number
      y: number
    }
  | {
      state: 'fallback'
      reason: CoverFallbackReason
      prop: string
      label: string
      count: number
      y: number
    }

/**
 * 这一块此刻的封面呈现（纯判据）：没有配置＝`none`；来源属性断了／空了／不是图片
 * 属性、或资产缺失／不可用／不是图片＝`fallback`；同步在途＝`pending`；有地址＝`ready`。
 *
 * `find` 必须查得到属性定义块（编辑器传共享 store 的 find）；`refView` 把资产引用
 * 变成此刻的 `AssetView`（视图层传 `assetRefView`，测试传替身）。
 */
export function coverDisplayOf(
  block: Block,
  find: (id: string) => Block | undefined,
  refView: (ref: string) => AssetView,
  /** 临时预览首图（拖拽重排途中）；省略＝按值里的首枚引用。 */
  firstRefOverride?: string,
  /** 自动来源属性；由调用方按块的 field rows 派生。 */
  automaticProp = '',
): CoverDisplay {
  const cfg = coverConfigOf(block)
  if (cfg?.off === true) return { state: 'none' }
  const sourceProp = cfg?.prop ?? automaticProp
  if (!sourceProp) return { state: 'none' }
  const height = cfg?.h ?? COVER_DEFAULT_HEIGHT
  const y = cfg?.y ?? COVER_DEFAULT_Y
  const def = find(sourceProp)
  if (!def || isDeleted(def) || !isPropDefBlock(def)) {
    return { state: 'fallback', reason: 'dangling', prop: sourceProp, label: sourceProp, count: 0, y }
  }
  const label = propLabel(def) || sourceProp
  if (propKindOf(def) !== 'asset') {
    return { state: 'fallback', reason: 'not-asset', prop: sourceProp, label, count: 0, y }
  }
  const refs = assetRefsOf(block.props?.[sourceProp])
  const ref = firstRefOverride || refs[0] || ''
  if (ref === '') {
    return { state: 'fallback', reason: 'empty', prop: sourceProp, label, count: 0, y }
  }
  const view = refView(ref)
  if (view.state === 'pending') {
    return { state: 'pending', prop: sourceProp, label, ref, count: refs.length, height, y }
  }
  if (assetViewUsable(view)) {
    if (view.mime !== undefined && !isImageMime(view.mime)) {
      return { state: 'fallback', reason: 'not-image', prop: sourceProp, label, count: refs.length, y }
    }
    return { state: 'ready', prop: sourceProp, label, ref, count: refs.length, url: view.url, height, y }
  }
  return {
    state: 'fallback',
    reason: view.state === 'missing' ? 'missing' : 'unavailable',
    prop: sourceProp,
    label,
    count: refs.length,
    y,
  }
}

/** 当前块自动封面属性：按直接标签声明及块自身字段顺序，取首个已填图片属性。 */
export function automaticCoverPropOf(block: Block, forest: readonly Block[], derive?: RowDerive): string {
  return firstImageRowOf(fieldRows(block, forest, derive))?.propId ?? ''
}

/** 多值图片属性中将已存在的引用移到首位；其它项顺序不变；单值／缺席返回 undefined。 */
export function assetRefsWithFirst(value: unknown, ref: string): string[] | undefined {
  const refs = assetRefsOf(value)
  const index = refs.indexOf(ref)
  if (refs.length < 2 || index <= 0) return undefined
  const next = [...refs]
  next.splice(index, 1)
  next.unshift(ref)
  return next
}

/** 将已存在的图片设为封面：首图顺序与来源配置合并为同一个块补丁。 */
export function applyAssetCover(block: Block, propId: string, ref: string): boolean {
  if (!propId || !ref) return false
  const refs = assetRefsOf(block.props?.[propId])
  if (!refs.includes(ref)) return false
  const reordered = assetRefsWithFirst(block.props?.[propId], ref)
  const probe: Block = { ...block, ...(block.props ? { props: { ...block.props } } : {}) }
  if (reordered) probe.props = { ...(probe.props ?? {}), [propId]: reordered }
  const coverChanged = applyCoverPatch(probe, { prop: propId })
  if (!reordered && !coverChanged) return false
  block.props = probe.props
  return true
}
