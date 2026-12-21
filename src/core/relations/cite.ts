/**
 * **摘录出处槽**：摘录块 → 它引自哪本书、哪个位置。
 *
 * 摘录不是新实体，也不是新块类型：有合法 `_cite` 槽的块就是摘录。
 * `content` 是引文（唯一一份），槽回答「从哪来」——**组织住树，出处住槽**：
 * 把摘录拖到主题页之后，它仍标这本书；书页大纲里不再有它，但反链栏还列得出。
 *
 * 边在这里派生：槽是唯一真相，`cites` 边不落盘（与 `annotates` 同族）。
 * 为什么不是正文里的一枚 `*`：标记进 content 会被复制／搜索／导出带出去，
 * 删掉那枚字也删不掉关系——同一件事两个答案，迟早分叉。
 *
 * locator 的有效性靠**内容寻址的资产**：书块 `_asset` 是字节 hash，源不可变；
 * 因此位置写一次永久有效，不需要 `anno` 那套重定位。前提是 `_asset` 不原地换 hash
 * （换书＝新建块）；这条守卫住写入面，不在本文件里追。
 */
import { mkBlock, type Block } from '../model/model.ts'
import type { Run } from '../model/runs.ts'

/** 摘录块身上的系统槽：出处（书块 id）＋位置。 */
export const CITE_PROP = '_cite'

/** 归一化到页视口的矩形（0..1）。 */
export interface CiteRect {
  x: number
  y: number
  w: number
  h: number
}

/** PDF 的一页上的若干矩形；跨页选区＝多个 span（段落续页是常态）。 */
export interface CiteSpan {
  page: number
  rects: readonly CiteRect[]
}

/**
 * 出处记「这块从哪来、以哪种方式定位」。`source` 是产生方式，不是块类型：
 * 框选出的区域矩形与划选出的文字行矩形形状一样（都是 spans+rects），
 * 但前者画描边框、后者画填色高亮——这个区别必须住在出处里，
 * 否则消费侧只能拿块类型当代理，OCR 文字摘录（有出处、非资产）就会画错。
 * 缺省＝文字划选（历史摘录与 EPUB 都不写这一格）。
 */
export type CiteSource = 'text' | 'region'

export type CiteLocator =
  | { kind: 'pdf'; spans: readonly CiteSpan[]; source?: CiteSource }
  | { kind: 'epub'; cfi: string }
  /**
   * Markdown 源文区间（UTF-8 解码后的字符偏移，UTF-16 code unit，半开 `[start, end)`，
   * 含 frontmatter 原始坐标）。不是渲染文本偏移：渲染规则升级不会移动摘录。
   */
  | { kind: 'md'; start: number; end: number }
  /** 视频时刻（秒，允许小数）：笔记记的是「播放到哪一刻」。 */
  | { kind: 'video'; at: number }

/** 这条出处是不是区域框选（决定阅读面画描边框还是填色高亮） */
export function isRegionLocator(locator: CiteLocator): boolean {
  return locator.kind === 'pdf' && locator.source === 'region'
}

export interface CiteRef {
  /** 书块 id（出处）。 */
  block: string
  locator: CiteLocator
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isRect(v: unknown): v is CiteRect {
  if (!isPlainObject(v)) return false
  const { x, y, w, h } = v
  return (
    typeof x === 'number' &&
    typeof y === 'number' &&
    typeof w === 'number' &&
    typeof h === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    x >= 0 &&
    y >= 0 &&
    w > 0 &&
    h > 0
  )
}

function isSpan(v: unknown): v is CiteSpan {
  if (!isPlainObject(v)) return false
  return (
    typeof v.page === 'number' &&
    Number.isInteger(v.page) &&
    v.page >= 1 &&
    Array.isArray(v.rects) &&
    v.rects.length > 0 &&
    v.rects.every(isRect)
  )
}

function isLocator(v: unknown): v is CiteLocator {
  if (!isPlainObject(v)) return false
  if (v.kind === 'pdf') {
    if (!Array.isArray(v.spans) || v.spans.length === 0 || !v.spans.every(isSpan)) return false
    return v.source === undefined || v.source === 'text' || v.source === 'region'
  }
  if (v.kind === 'epub') {
    return typeof v.cfi === 'string' && v.cfi.trim() !== ''
  }
  if (v.kind === 'md') {
    return (
      typeof v.start === 'number' &&
      typeof v.end === 'number' &&
      Number.isInteger(v.start) &&
      Number.isInteger(v.end) &&
      v.start >= 0 &&
      v.end > v.start
    )
  }
  if (v.kind === 'video') {
    return typeof v.at === 'number' && Number.isFinite(v.at) && v.at >= 0
  }
  return false
}

/**
 * `_cite` 的形状判据（op 产出／op 收端共用同一份）。
 *
 * 严格到「读侧不猜」：块 id 非空、locator 是已知 kind 之一、页码是正整数、
 * 矩形是有限的非零面积、Markdown 源文区间半开且非空。坏值不产生边——摘录退化成普通块，
 * 不静默指一个不存在的书。
 */
export function isCiteValue(v: unknown): v is CiteRef {
  if (!isPlainObject(v)) return false
  return typeof v.block === 'string' && v.block.trim() !== '' && isLocator(v.locator)
}

/**
 * 这块的出处（没有／不合法 ⇒ `null`）。
 *
 * 边派生只需要目标块 id；读侧要 locator 时再走 `citeOf` 拿整格。
 */
export function citeTargetOf(b: Block): string | null {
  const raw = b.props?.[CITE_PROP]
  return isCiteValue(raw) ? raw.block : null
}

/** 这块的完整出处（含 locator）；没有／不合法 ⇒ `null`。只读，不改输入。 */
export function citeOf(b: Block): CiteRef | null {
  const raw = b.props?.[CITE_PROP]
  return isCiteValue(raw) ? raw : null
}

/**
 * 造一条摘录块：`init` 是引文（文字划选）或空正文（区域图摘录，字节在 `props` 里）。
 *
 * `annotate` 时在摘录下预配**一个空子块**当批注落点——引文是来源的声音，子块是读者
 * 当场的话；位置即归属，不另加标记。子块不在构造里写字：光标落进去之后才有内容，
 * 读者反悔就是删掉这一个空块，摘录本身不受影响。
 */
export function mkExcerptBlock(
  bookId: string,
  locator: CiteLocator,
  init: string | readonly Run[] = '',
  opts?: { props?: Record<string, unknown>; annotate?: boolean },
): { excerpt: Block; anno: Block | null } {
  const anno = opts?.annotate ? mkBlock('') : null
  const excerpt = mkBlock(init, {
    props: { ...(opts?.props ?? {}), [CITE_PROP]: { block: bookId, locator } },
  })
  if (anno) excerpt.children.push(anno)
  return { excerpt, anno }
}
