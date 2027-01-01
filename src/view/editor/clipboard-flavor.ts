/**
 * 剪贴板多味载体。
 *
 * 为什么载荷住在 `text/html` 的注释里而不是自定义 MIME：Chromium 在 `copy` 事件里
 * `setData` 的自定义类型不会出现在读回的剪贴板里（实测只有 text/plain + text/html），
 * 写了等于没写；而 `text/html` 两端都活着，注释对外部应用不可见。
 * ⇒ 一份载荷、两个读者：本应用读意图，外部应用只看到正文。
 *
 * 纯函数：编解码不碰 DOM，事件的读写都发生在调用方。
 */
import {
  MD_PAYLOAD_MAX_CHARS,
  isBlocksPayload,
  isInlinePayload,
  isMdPayload,
  isTagPayload,
  type ClipboardInlinePayload,
  type ClipboardMdPayload,
  type ClipboardPayload,
  type ClipboardRefs,
  type ClipboardTagPayload,
} from '../../core/infra/clipboard-payload.ts'
import { isLogicalLibraryId } from '../../core/identity/library.ts'
import { clozeOf, cloneRunsNewIds, isRun, normMarks, normalizeRuns, type AssetRun, type LinkRun, type MathRun, type RefRun, type Run, withCloze } from '../../core/model/runs.ts'

export type { ClipboardInlinePayload, ClipboardPayload, ClipboardRefs, ClipboardTagPayload }
export { isTagPayload }
export type ClipboardObserver = (text: string, html: string | undefined, payload: ClipboardPayload | 'literal' | null) => void

const MARK = 'qua:refs:'
const MAX_INLINE_LINES = 1000
const MAX_INLINE_RUNS = 20000
const MAX_INLINE_STRING = 200_000
const MAX_RUN_ID = 128

/** 剪贴板里的 run 也要按当前形状守卫：坏载荷或未来类型退回纯文本，不写半截进库 */
function inlineRunOf(raw: unknown): Run | null {
  const run = isRun(raw) ? plainRunOf(raw) : null
  if (!run) return null
  const cloze = clozeOf(raw as Run)
  return cloze !== undefined && cloze.length <= MAX_RUN_ID ? withCloze(run, cloze) : run
}

function plainRunOf(o: Run): Run | null {
  const long = (s: string | undefined): boolean => s !== undefined && s.length > MAX_INLINE_STRING
  if (o.t === 'text') {
    if (o.v === '' || long(o.v)) return null
    return o.marks ? { t: 'text', v: o.v, marks: normMarks(o.marks) } : { t: 'text', v: o.v }
  }
  if (o.id === '' || o.id.length > MAX_RUN_ID || /\s/.test(o.id)) return null
  if (o.t === 'ref') {
    const ref: RefRun = { id: o.id, t: 'ref' }
    if (o.to !== undefined) {
      if (o.to.length > MAX_RUN_ID) return null
      if (o.to !== '') ref.to = o.to
    }
    if (o.date !== undefined) ref.date = o.date
    if (o.flavor !== undefined) ref.flavor = o.flavor
    if (long(o.anchor) || long(o.label)) return null
    if (o.anchor !== undefined && o.anchor !== '') ref.anchor = o.anchor
    if (o.label !== undefined) ref.label = o.label
    if (o.marks) ref.marks = normMarks(o.marks)
    return ref
  }
  if (o.t === 'link') {
    if (long(o.v) || o.url === '' || long(o.url) || long(o.title)) return null
    const link: LinkRun = { id: o.id, t: 'link', v: o.v, url: o.url }
    if (o.title !== undefined && o.title !== '') link.title = o.title
    if (o.marks) link.marks = normMarks(o.marks)
    return link
  }
  if (o.t === 'asset') {
    if (o.asset === '' || long(o.asset) || long(o.label)) return null
    const asset: AssetRun = { id: o.id, t: 'asset', asset: o.asset }
    if (o.label !== undefined) asset.label = o.label
    return asset
  }
  if (o.t === 'math') {
    if (long(o.tex)) return null
    const math: MathRun = { id: o.id, t: 'math', tex: o.tex }
    if (o.display === true) math.display = true
    return math
  }
  if (o.t === 'card') return { id: o.id, t: 'card', dir: o.dir }
  return null
}

function inlineLinesOf(raw: unknown): Run[][] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_INLINE_LINES) return null
  const lines: Run[][] = []
  let total = 0
  for (const rawLine of raw) {
    if (!Array.isArray(rawLine)) return null
    const line: Run[] = []
    for (const rawRun of rawLine) {
      if (++total > MAX_INLINE_RUNS) return null
      const run = inlineRunOf(rawRun)
      if (!run) return null
      line.push(run)
    }
    lines.push(line)
  }
  return total > 0 ? lines : null
}


/**
 * 编码成注释。载荷经 `encodeURIComponent`——它不产 `-`，注释结构不会被
 * 正文内容撞破（锚文本是用户输入，可能含任何字符）。
 */
export function payloadToComment(payload: ClipboardPayload, logicalLibraryId?: string | null): string {
  return `<!--${MARK}${encodeURIComponent(JSON.stringify({ ...payload, logicalLibraryId }))}-->`
}

/**
 * 读回一份载荷；不是本应用的 HTML（或载荷损坏）⇒ null。
 *
 * 标签载荷校验 `kind:'tag'` + 单枚 id + 可选 values（propId → 值）；
 * 块载荷保持旧行为（`kind` 缺省，ids 非空）。值形状不在剪贴板上判——
 * 写入时走既有的 `setPropValue` 闸，粘贴端不在这里复制第二套校验。
 */
export function readClipboardPayload(html: string | null | undefined): ClipboardPayload | null
export function readClipboardPayload(html: string | null | undefined, library: string | null): ClipboardPayload | 'literal' | null
export function readClipboardPayload(html: string | null | undefined, library?: string | null): ClipboardPayload | 'literal' | null {
  if (!html) return null
  const at = html.indexOf(`<!--${MARK}`)
  if (at < 0) return null
  const start = at + MARK.length + 4
  const end = html.indexOf('-->', start)
  if (end < 0) return null
  try {
    const raw: unknown = JSON.parse(decodeURIComponent(html.slice(start, end)))
    if (typeof raw !== 'object' || raw === null) return null
    // 只有传输入口能决定来源；下游的格式读口只解包已通过校验的 HTML。
    // 异库和旧载荷必须按字面落地，普通文本路径还会把 ((id)) 重新解释成本库引用。
    if (library !== undefined && (!isLogicalLibraryId(library) || !('logicalLibraryId' in raw) || raw.logicalLibraryId !== library)) return 'literal'
    const kind = 'kind' in raw ? raw.kind : undefined
    if (kind === 'text') return { kind }
    // Markdown 源载荷没有 ids：先分流，否则空 ids 守卫会把它当损坏载荷拒掉
    if (kind === 'blocks-md') {
      const md = 'md' in raw ? raw.md : undefined
      if (typeof md !== 'string' || md === '' || md.length > MD_PAYLOAD_MAX_CHARS) return null
      const payload: ClipboardMdPayload = { kind: 'blocks-md', md }
      return payload
    }
    if (kind === 'inline') {
      const lines = inlineLinesOf('lines' in raw ? raw.lines : undefined)
      return lines ? { kind: 'inline', lines } : null
    }
    const ids = 'ids' in raw ? raw.ids : undefined
    if (!Array.isArray(ids) || ids.length === 0) return null
    if (!ids.every((x) => typeof x === 'string' && x.length >= 1 && x.length <= 128 && !/\s/.test(x))) return null
    if (kind === 'tag') {
      if (ids.length !== 1) return null
      const payload: ClipboardTagPayload = { kind: 'tag', ids: [ids[0]!] }
      const values = 'values' in raw ? raw.values : undefined
      if (values !== undefined && values !== null && typeof values === 'object' && !Array.isArray(values)) {
        const entries = Object.entries(values).filter(([pid]) => pid !== '')
        if (entries.length > 0) payload.values = Object.fromEntries(entries)
      }
      return payload
    }
    if (kind !== undefined && kind !== 'blocks') return null
    const refs: ClipboardRefs = { ids: ids as string[] }
    const move = 'move' in raw ? raw.move : undefined
    if (move === true) refs.move = true
    const anchor = 'anchor' in raw ? raw.anchor : undefined
    if (typeof anchor === 'string' && anchor !== '') refs.anchor = anchor
    return refs
  } catch {
    return null
  }
}

/** 块引用读口：标签载荷在这里返回 null，沿用原调用方的块粘贴路径 */
export function refsFromHtml(html: string | null | undefined): ClipboardRefs | null {
  const p = readClipboardPayload(html)
  return isBlocksPayload(p) ? p : null
}

/** Markdown 源读口（「复制块正文」的结构化往返）：非该载荷返回 null */
export function mdFromHtml(html: string | null | undefined): string | null {
  const p = readClipboardPayload(html)
  return isMdPayload(p) ? p.md : null
}

/** 标签引用读口：块载荷在这里返回 null，不会误贴成引用块 */
export function tagPayloadFromHtml(html: string | null | undefined): ClipboardTagPayload | null {
  const p = readClipboardPayload(html)
  return isTagPayload(p) ? p : null
}

/** 划选 run 切片读口：其它载荷返回 null */
export function inlinePayloadFromHtml(html: string | null | undefined): ClipboardInlinePayload | null {
  const p = readClipboardPayload(html)
  return isInlinePayload(p) ? p : null
}

/** 粘贴时原子换新 id：run 的身份只属于这一处，目标身份（ref.to）原样保留 */
export function freshInlineLines(lines: readonly (readonly Run[])[]): Run[][] {
  return lines.map((line) => cloneRunsNewIds(normalizeRuns(line)))
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * 复制端要写的完整 `text/html`：正文按行分 `<div>`（外部应用贴出的是普通富文本），
 * 尾部追加载荷注释。
 */
export function buildCopyHtml(text: string, payload: ClipboardPayload, logicalLibraryId?: string | null): string {
  const body = text
    .split('\n')
    .map((line) => `<div>${line === '' ? '<br>' : escapeHtml(line)}</div>`)
    .join('')
  return body + payloadToComment(payload, logicalLibraryId)
}
