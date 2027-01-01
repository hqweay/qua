/** Chromium 的复制事件不保留自定义 MIME，块身份随 HTML 注释跨窗口传递。只有缺少格式时才用会话记录补回。 */
import { buildCopyHtml, readClipboardPayload, type ClipboardObserver } from '../../view/editor/clipboard-flavor.ts'
import { clipboardLinkFromExtras, pasteLinkAnchorHtml, type PasteLinkCandidate } from '../../view/editor/clipboard-link.ts'
import { t } from '../../core/infra/msg.ts'
import { isImageMime } from '../../core/infra/assets.ts'
import { isBlocksPayload, isInlinePayload, isMdPayload, MD_PAYLOAD_MAX_CHARS, type ClipboardPayload, type ClipboardRefs } from '../../core/infra/clipboard-payload.ts'
import { markdownOutlineOfRoots, plainOutlineOfRoots } from '../../core/markdown/render.ts'
import type { Block } from '../../core/model/model.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { isLogicalLibraryId } from '../../core/identity/library.ts'
import type { App } from '../../core/infra/ports.ts'

type Flavors = { text: string; payload?: ClipboardPayload }
type Receipt = { library: string; text: string; refs: ClipboardRefs; format: 'html' | 'plain' | 'selection' }

function matchesFormat({ format, refs }: Receipt, html: string, payload: ClipboardPayload | null): boolean {
  if (format === 'plain') return !html
  if (format === 'selection') return !payload || isInlinePayload(payload)
  return isBlocksPayload(payload) && payload.move === refs.move && payload.anchor === refs.anchor &&
    payload.ids.length === refs.ids.length && payload.ids.every((id, i) => id === refs.ids[i])
}

export interface ClipboardDeps {
  logicalLibraryId?: () => string | null | undefined
  /** 用户可见提示（App 门面的 toast） */
  toast: App['toast']
  /** 活动编辑器（确认抓取的行抖走它） */
  getEd: () => import('../../view/editor/editor.ts').BlockEditor
  loadSubtreesForExport: (ids: readonly string[]) => Promise<Block[]>
  find: (id: string) => Block | undefined
  /**
   * macOS 浏览器私有带标题链接格式（Edge `titled-hyperlink` / `link-preview`）：
   * 标准 `text/html` 读不到，由桌面壳从系统剪贴板补读。
   */
  readLinkExtras?: () => Promise<unknown>
}

export function setupClipboard(deps: ClipboardDeps): Pick<
  App,
  'copy' | 'copyBlocks' | 'copyFlavors' | 'writeImage' | 'readFlavors' | 'readText'
> & {
  clipboardLibraryId: () => string | null
  observeClipboard: ClipboardObserver
  /** 原生选区的复制事件已经把内容交给系统。 */
  remember: (c: { ids: readonly string[]; text: string }) => void
  /**
   * 光标粘贴用的链接候选补读：标准 `text/html` 为空时取系统私有带标题链接；
   * 没有私有格式或读取失败回原候选（自动取标题开关仍由写回路径决定）。
   */
  resolvePastedLink?: (fallback: PasteLinkCandidate) => Promise<PasteLinkCandidate>
} {
  // Web 单库没有库接口，只在本次装配内共享。桌面身份未确认时不能借临时身份认领。
  const session = deps.logicalLibraryId ? null : uuidv7Hex()
  const clipboardLibraryId = () => {
    const id = deps.logicalLibraryId?.() ?? session
    return isLogicalLibraryId(id) ? id : null
  }
  let copiedClip: Receipt | null = null
  // 原生粘贴也能证明剪贴板已被覆盖，后续即使读不到格式也不能再借旧回执恢复剪切。
  const observeClipboard: ClipboardObserver = (text, html, payload) => {
    if (copiedClip && (payload === 'literal' || copiedClip.library !== clipboardLibraryId() ||
      copiedClip.text !== text || (html !== undefined && !matchesFormat(copiedClip, html, payload)))) copiedClip = null
  }
  // 子树补读、HTML 降级和写入都可能晚于下一次复制。旧请求不能再写入或认领同文的剪贴板。
  let revision = 0

  const readExtras = deps.readLinkExtras
    ? async (): Promise<PasteLinkCandidate | null> => {
        const raw = await deps.readLinkExtras!().catch(() => null)
        return clipboardLinkFromExtras(raw)
      }
    : null
  const resolvePastedLink = readExtras
    ? async (fallback: PasteLinkCandidate): Promise<PasteLinkCandidate> => {
        const extra = await readExtras()
        // 只有剪贴板自带作者标题才覆盖标准候选；裸地址仍走原候选，由开关决定是否联网取标题。
        return extra && !extra.autoTitle ? extra : fallback
      }
    : undefined

  const writeSystem = async (data: Flavors | { png: Blob }, request: number, library: string | null): Promise<Receipt | null> => {
    const clip = navigator.clipboard
    if (!clip) throw new Error('clipboard unavailable')
    if ('png' in data) {
      await clip.write([new ClipboardItem({ 'image/png': data.png })])
      return null
    }
    const { text, payload } = data
    const html = payload && buildCopyHtml(text, payload, library)
    const refs = isBlocksPayload(payload) && { ...payload, ids: [...payload.ids] }
    if ((html || !clip.writeText) && typeof ClipboardItem !== 'undefined' && clip.write) {
      try {
        await clip.write([new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          ...(html ? { 'text/html': new Blob([html], { type: 'text/html' }) } : {}),
        })])
        return refs && library ? { library, text, refs, format: 'html' } : null
      } catch (err) {
        if (!clip.writeText) throw err
        if (request !== revision || library !== clipboardLibraryId()) return null
      }
    }
    await clip.writeText(text)
    return refs && library ? { library, text, refs, format: 'plain' } : null
  }

  const write = async (data: Flavors | { png: Blob }, label: string, request = ++revision, pulse?: readonly string[]) => {
    const library = clipboardLibraryId()
    let receipt: Receipt | null
    try {
      receipt = await writeSystem(data, request, library)
    } catch {
      if (request === revision) deps.toast(t('err.clipboardFailed'), 'warn')
      return
    }
    if (request !== revision || library !== clipboardLibraryId()) return
    copiedClip = receipt
    if (pulse && !matchMedia('(prefers-reduced-motion: reduce)').matches) deps.getEd().pulseBlocks(pulse)
    else deps.toast(label)
  }

  const readText = async (): Promise<string> => {
    const clip = navigator.clipboard
    if (!clip?.readText) throw new Error('clipboard unavailable')
    return clip.readText()
  }

  return {
    clipboardLibraryId,
    observeClipboard,
    copy: (text, label) => write({ text }, label ?? t('ui.toast.copied')),
    copyFlavors: (f, label) => write(f, label ?? t('ui.toast.copied')),
    writeImage: (png, label) => write({ png }, label ?? t('ui.toast.imageCopied')),
    copyBlocks: async (ids, opts) => {
      const roots = [...new Set(ids)]
      if (!roots.length) return
      const request = ++revision
      const library = clipboardLibraryId()
      const refs = opts?.refs && { ...opts.refs, ids: [...opts.refs.ids] }
      try {
        const loaded = await deps.loadSubtreesForExport(roots)
        if (request !== revision || library !== clipboardLibraryId()) return
        if (!loaded.length) return deps.toast(t('err.exportEmpty'), 'warn')
        const options = { find: deps.find }
        const md = refs ? '' : markdownOutlineOfRoots(loaded, options)
        if (!refs && !md.trim()) return deps.toast(t('err.exportEmpty'), 'warn')
        if (opts?.markdown) return write({ text: md, payload: { kind: 'text' } }, t('ui.toast.markdownCopied'), request)
        const text = plainOutlineOfRoots(loaded, options)
        const data: Flavors = refs
          ? { text, payload: refs }
          : md.length <= MD_PAYLOAD_MAX_CHARS
            ? { text, payload: { kind: 'blocks-md', md } }
            : { text, payload: { kind: 'text' } }
        const label = t(refs?.move ? 'ui.toast.cutBlocks' : refs ? 'ui.toast.blockRefCopied' : 'ui.toast.blocksCopied')
        return write(data, label, request, roots)
      } catch (err) {
        if (request !== revision) return
        console.warn('[copy] export failed:', err instanceof Error ? err.message : String(err))
        deps.toast(t('err.exportFailed'), 'warn')
      }
    },
    /**
     * 读剪贴板的引用味、正文味与 HTML 原文（块选区态的 ⌘V：那边没有 paste 事件可读）。
     * 解析链与 paste 事件同序：HTML 注释载荷 → 结构化 HTML →（都没有就）纯文本。
     * clipboard.read() 不可用（权限／旧 webview）⇒ 退回 readText 那条会话对账，HTML 为空。
     */
    readFlavors: async (mode) => {
      const receipt = copiedClip
      const library = clipboardLibraryId()
      let text: string | undefined
      // 空串代表确认没有 HTML，undefined 代表无法检查格式。只有后者可为富文本剪切补回移动意图。
      let html: string | undefined
      let uriList = ''
      const files: File[] = []
      try {
        const items = await navigator.clipboard.read()
        html = ''
        if (mode !== 'text') {
          for (const [i, it] of items.entries()) {
            const type = it.types.find(isImageMime)
            if (type !== undefined) files.push(new File([await it.getType(type)], `image-${i + 1}.${type.slice(6)}`, { type }))
          }
        }
        const item = items[0]
        if (item) {
          if (item.types.includes('text/html')) {
            html = await (await item.getType('text/html')).text()
          }
          text = item.types.includes('text/plain') ? await (await item.getType('text/plain')).text() : ''
          if (mode !== 'text' && item.types.includes('text/uri-list')) {
            try {
              uriList = await (await item.getType('text/uri-list')).text()
            } catch {
              uriList = ''
            }
          }
        } else if (!navigator.clipboard.readText) text = ''
      } catch {
        // 不能把未读完的旧 HTML 载荷拼到另一次读取的纯文本上。
        if (html !== undefined) html = ''
        files.length = 0
      }
      text ??= await readText()
      if (mode !== 'text' && !html && readExtras) {
        const extra = await readExtras()
        if (extra) html = pasteLinkAnchorHtml(extra)
      }
      const payload = library === clipboardLibraryId() ? readClipboardPayload(html, library) : 'literal'
      if (receipt === copiedClip) observeClipboard(text, html, payload)
      if (payload === 'literal') return { refs: null, text, html: '', force: 'literal', uriList: '', files }
      // 指定格式只解析用户能看到的原文，不用私有 Markdown 替换，也不恢复剪切。
      if (mode === 'text' || payload?.kind === 'text') return { refs: null, text, html: '', uriList: '', files }
      let refs = isBlocksPayload(payload) ? payload : null
      // 空正文与空剪贴板在纯文本上无法区分，只允许 HTML 载荷认领。
      if (receipt && receipt === copiedClip && text && !payload) refs = { ...receipt.refs, ids: [...receipt.refs.ids] }
      const data = { refs, text, html: html ?? '', uriList, files }
      return isMdPayload(payload) ? { ...data, text: payload.md, force: 'markdown' } : data
    },
    readText,
    remember: ({ ids, text }) => {
      revision++
      const library = clipboardLibraryId()
      copiedClip = library ? { library, text, refs: { ids: [...ids] }, format: 'selection' } : null
    },
    ...(resolvePastedLink ? { resolvePastedLink } : {}),
  }
}
