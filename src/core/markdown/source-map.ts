/**
 * **渲染字符 → 源文偏移**的最小映射。
 *
 * Markdown 阅读面的 locator 锚在**源文**（UTF-8 解码后的字符偏移，半开区间），
 * 而不是渲染文本：渲染规则升级不会让摘录漂到别的字上；源文档改一版后也能用
 * 同一份源偏移重新定位。DOM 与源文之间每一段文字都带一份分段映射：
 * 普通文本是 1:1 线性段；转义、实体、软换行这类「一渲染字符对应多源字符」
 * 的用单字符段 `srcEnd` 表达。映射纯函数与渲染器解耦，核心层与阅读面共用。
 */

export interface SourceSegment {
  /** 渲染文本里的起点（相对所在节点的文本） */
  at: number
  /** 渲染文本长度 */
  len: number
  /** 源文起点；线性段时第 i 个渲染字符对应 `[src+i, src+i+1)` */
  src: number
  /** 单字符多源字符段：该渲染字符对应源文 `[src, srcEnd)` */
  srcEnd?: number
}

export interface RenderedRange {
  start: number
  end: number
}

export function normalizeSegments(segments: readonly SourceSegment[]): SourceSegment[] {
  const out: SourceSegment[] = []
  for (const seg of segments) {
    if (seg.len <= 0) continue
    const prev = out[out.length - 1]
    if (
      prev &&
      prev.srcEnd === undefined &&
      seg.srcEnd === undefined &&
      prev.at + prev.len === seg.at &&
      prev.src + prev.len === seg.src
    ) {
      out[out.length - 1] = { ...prev, len: prev.len + seg.len }
      continue
    }
    out.push(seg)
  }
  return out
}

export function shiftSegments(segments: readonly SourceSegment[], delta: number): SourceSegment[] {
  if (delta === 0) return [...segments]
  return segments.map((seg) =>
    seg.srcEnd === undefined
      ? { at: seg.at, len: seg.len, src: seg.src + delta }
      : { at: seg.at, len: seg.len, src: seg.src + delta, srcEnd: seg.srcEnd + delta },
  )
}

/** 取出渲染范围 `[from, to)`，并把它重新从 0 计。 */
export function sliceSegments(segments: readonly SourceSegment[], from: number, to: number): SourceSegment[] {
  const out: SourceSegment[] = []
  for (const seg of segments) {
    const segEnd = seg.at + seg.len
    if (segEnd <= from || seg.at >= to) continue
    if (seg.srcEnd !== undefined) {
      if (seg.at >= from && segEnd <= to) {
        out.push({ at: seg.at - from, len: seg.len, src: seg.src, srcEnd: seg.srcEnd })
      }
      continue
    }
    const a = Math.max(seg.at, from)
    const b = Math.min(segEnd, to)
    if (b <= a) continue
    out.push({ at: a - from, len: b - a, src: seg.src + (a - seg.at) })
  }
  return normalizeSegments(out)
}

export function charSpanAt(segments: readonly SourceSegment[], index: number): { start: number; end: number } | null {
  for (const seg of segments) {
    if (index < seg.at || index >= seg.at + seg.len) continue
    if (seg.srcEnd !== undefined) return { start: seg.src, end: seg.srcEnd }
    const start = seg.src + (index - seg.at)
    return { start, end: start + 1 }
  }
  return null
}

/** DOM 选区起点（offset 是落点，指向从该字符开始；落在节点末尾＝节点右边界）→ 源文偏移。 */
export function sourceStartAt(
  segments: readonly SourceSegment[],
  offset: number,
  totalLen: number,
): number | null {
  if (totalLen <= 0 || segments.length === 0) return null
  const bounds = sourceBoundsOfSegments(segments)
  if (offset >= totalLen) return charSpanAt(segments, totalLen - 1)?.end ?? bounds?.end ?? null
  const index = Math.max(0, Math.floor(offset))
  const span = charSpanAt(segments, index)
  if (span) return span.start
  return bounds?.start ?? null
}

/** DOM 选区终点（offset 指向最后一个选中字符之后；落在节点开头＝节点左边界）→ 源文偏移。 */
export function sourceEndAt(
  segments: readonly SourceSegment[],
  offset: number,
  totalLen: number,
): number | null {
  if (totalLen <= 0 || segments.length === 0) return null
  const bounds = sourceBoundsOfSegments(segments)
  if (offset <= 0) return charSpanAt(segments, 0)?.start ?? bounds?.start ?? null
  if (offset >= totalLen) return charSpanAt(segments, totalLen - 1)?.end ?? bounds?.end ?? null
  const index = Math.max(0, Math.min(totalLen - 1, Math.ceil(offset) - 1))
  const span = charSpanAt(segments, index)
  if (span) return span.end
  return bounds?.end ?? null
}

/** 源文区间 `[start, end)` 落在渲染文本上的首尾字符范围（包含首尾）。 */
export function renderedRangeForSource(
  segments: readonly SourceSegment[],
  totalLen: number,
  start: number,
  end: number,
): RenderedRange | null {
  if (totalLen <= 0 || end <= start) return null
  let first = Infinity
  let last = -1
  for (const seg of segments) {
    if (seg.srcEnd !== undefined) {
      if (seg.src < end && seg.srcEnd > start) {
        if (seg.at < first) first = seg.at
        const segLast = Math.min(totalLen, seg.at + seg.len) - 1
        if (segLast > last) last = segLast
      }
      continue
    }
    const lo = Math.max(0, start - seg.src)
    const hi = Math.min(seg.len, end - seg.src)
    if (hi <= lo) continue
    const segFirst = seg.at + lo
    const segLast = seg.at + hi - 1
    if (segFirst < first) first = segFirst
    if (segLast > last) last = segLast
  }
  if (last < 0 || first === Infinity || first > last) return null
  return { start: Math.max(0, first), end: Math.min(totalLen, last + 1) }
}

export function sourceBoundsOfSegments(
  segments: readonly SourceSegment[],
): { start: number; end: number } | null {
  const sorted = [...segments].sort((a, b) => a.at - b.at)
  const first = sorted.find((s) => s.len > 0)
  if (!first) return null
  let last = first
  for (const seg of sorted) if (seg.at + seg.len > last.at + last.len) last = seg
  const firstSpan = charSpanAt([first], first.at)
  const lastSpan = charSpanAt([last], last.at + last.len - 1)
  if (!firstSpan || !lastSpan) return null
  return { start: firstSpan.start, end: lastSpan.end }
}
