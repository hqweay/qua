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
  isMdPayload,
  isTagPayload,
  type ClipboardMdPayload,
  type ClipboardPayload,
  type ClipboardRefs,
  type ClipboardTagPayload,
} from '../../core/infra/clipboard-payload.ts'

export type { ClipboardPayload, ClipboardRefs, ClipboardTagPayload }
export { isTagPayload }

const MARK = 'qua:refs:'

/**
 * 编码成注释。载荷经 `encodeURIComponent`——它不产 `-`，注释结构不会被
 * 正文内容撞破（锚文本是用户输入，可能含任何字符）。
 */
export function payloadToComment(payload: ClipboardPayload): string {
  return `<!--${MARK}${encodeURIComponent(JSON.stringify(payload))}-->`
}

/**
 * 读回一份载荷；不是本应用的 HTML（或载荷损坏）⇒ null。
 *
 * 标签载荷校验 `kind:'tag'` + 单枚 id + 可选 values（propId → 值）；
 * 块载荷保持旧行为（`kind` 缺省，ids 非空）。值形状不在剪贴板上判——
 * 写入时走既有的 `setPropValue` 闸，粘贴端不在这里复制第二套校验。
 */
export function readClipboardPayload(html: string | null | undefined): ClipboardPayload | null {
  if (!html) return null
  const at = html.indexOf(`<!--${MARK}`)
  if (at < 0) return null
  const start = at + MARK.length + 4
  const end = html.indexOf('-->', start)
  if (end < 0) return null
  try {
    const raw: unknown = JSON.parse(decodeURIComponent(html.slice(start, end)))
    if (typeof raw !== 'object' || raw === null) return null
    const kind = 'kind' in raw ? raw.kind : undefined
    // Markdown 源载荷没有 ids：先分流，否则空 ids 守卫会把它当损坏载荷拒掉
    if (kind === 'blocks-md') {
      const md = 'md' in raw ? raw.md : undefined
      if (typeof md !== 'string' || md === '' || md.length > MD_PAYLOAD_MAX_CHARS) return null
      const payload: ClipboardMdPayload = { kind: 'blocks-md', md }
      return payload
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

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * 复制端要写的完整 `text/html`：正文按行分 `<div>`（外部应用贴出的是普通富文本），
 * 尾部追加载荷注释。
 */
export function buildCopyHtml(text: string, payload: ClipboardPayload): string {
  const body = text
    .split('\n')
    .map((line) => `<div>${line === '' ? '<br>' : escapeHtml(line)}</div>`)
    .join('')
  return body + payloadToComment(payload)
}
