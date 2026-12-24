/**
 * **剪贴板五件**（copy／copyFlavors／confirmGrab／readFlavors／readText）＋
 * 「同会话里刚才复制的是哪一块」的会话账。
 *
 * 为什么会话账不放剪贴板：自定义 MIME 在 Chromium 的 copy 事件里写不进去（实测读回只有
 * text/plain + text/html）；改纯文本又会让外部应用看到协议串。文本对得上才用，
 * 对不上就退回纯文本——宁可给一句实话，也不插错块。
 * 块复制（⌘C／⌘X）的正式通道是 `text/html` 尾部的载荷注释（跨窗口、跨应用都在），
 * 这份会话账是 clipboard.read() 不可用时的兜底对账。
 */
import { inlinePayloadFromHtml, mdFromHtml, refsFromHtml } from '../../view/editor/clipboard-flavor.ts'
import { clipboardLinkFromExtras, pasteLinkAnchorHtml, type PasteLinkCandidate } from '../../view/editor/clipboard-link.ts'
import { t } from '../../core/infra/msg.ts'
import { isImageMime } from '../../core/infra/assets.ts'
import type { App } from '../../core/infra/ports.ts'

export interface ClipboardDeps {
  /** 用户可见提示（App 门面的 toast） */
  toast: App['toast']
  /** 活动编辑器（确认抓取的行抖走它） */
  getEd: () => import('../../view/editor/editor.ts').BlockEditor
  /**
   * macOS 浏览器私有带标题链接格式（Edge `titled-hyperlink` / `link-preview`）：
   * 标准 `text/html` 读不到，由桌面壳从系统剪贴板补读。
   */
  readLinkExtras?: () => Promise<unknown>
}

export function setupClipboard(deps: ClipboardDeps): Pick<
  App,
  'copy' | 'copyFlavors' | 'writeImage' | 'confirmGrab' | 'readFlavors' | 'readText' | 'readRawText'
> & {
  /** 块选区路径直接记会话账（⌘C 走命令层，块选区的复制从事件表来） */
  remember: (c: { ids: string[]; text: string; move?: boolean; anchor?: string }) => void
  /**
   * 光标粘贴用的链接候选补读：标准 `text/html` 为空时取系统私有带标题链接；
   * 没有私有格式或读取失败回原候选（自动取标题开关仍由写回路径决定）。
   */
  resolvePastedLink?: (fallback: PasteLinkCandidate) => Promise<PasteLinkCandidate>
} {
  let copiedClip: { ids: string[]; text: string; move?: boolean; anchor?: string } | null = null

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

  const clipToRefs = (c: NonNullable<typeof copiedClip>): { ids: string[]; move?: boolean; anchor?: string } => ({
    ids: [...c.ids],
    ...(c.move ? { move: true } : {}),
    ...(c.anchor ? { anchor: c.anchor } : {}),
  })

  return {
    copy: (text, label) => {
      void navigator.clipboard?.writeText(text).then(
        () => deps.toast(label ?? t('ui.toast.copied')),
        () => deps.toast(t('err.clipboardFailed'), 'warn'),
      )
    },
    /**
     * 多味载体：`text` 给外部应用，`html` 尾部的注释载荷给本应用；`clip` 同时更新会话账
     * （「粘贴为…」的对账仍然成立）。`ClipboardItem` 不可用 ⇒ 退回纯文本——
     * 软内软外都拿到正文，只损失引用味，不损失数据。
     */
    copyFlavors: (f, label) => {
      if (f.clip) copiedClip = { ids: [...f.clip.ids], text: f.text, ...(f.clip.move ? { move: true } : {}), ...(f.clip.anchor ? { anchor: f.clip.anchor } : {}) }
      const write = typeof ClipboardItem !== 'undefined' && f.html ? navigator.clipboard?.write?.([new ClipboardItem({
        'text/plain': new Blob([f.text], { type: 'text/plain' }),
        'text/html': new Blob([f.html], { type: 'text/html' }),
      })]) : undefined
      const done = () => {
        // label 为 null ⇒ 调用方已另给画面反馈（如剪切抖动），不叠一句重复的话
        if (label !== null) deps.toast(label ?? t('ui.toast.copied'))
      }
      if (!write) {
        void navigator.clipboard?.writeText(f.text).then(done, () => deps.toast(t('err.clipboardFailed'), 'warn'))
        return
      }
      void write.then(done, () => deps.toast(t('err.clipboardFailed'), 'warn'))
    },
    /**
     * 一张 PNG 进剪贴板：`ClipboardItem` 允许的格式里有 `image/png`（不加味、不混文本——
     * 混了文本味，有的聊天应用会贴文本而不是图）。
     */
    writeImage: (png, label) => {
      const clip = navigator.clipboard
      if (typeof ClipboardItem === 'undefined' || !clip?.write) {
        deps.toast(t('err.clipboardFailed'), 'warn')
        return
      }
      void clip.write([new ClipboardItem({ 'image/png': png })]).then(
        () => deps.toast(label ?? t('ui.toast.imageCopied')),
        () => deps.toast(t('err.clipboardFailed'), 'warn'),
      )
    },
    confirmGrab: (ids, label) => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        deps.toast(label)
        return
      }
      deps.getEd().pulseBlocks(ids)
    },
    /**
     * 读剪贴板的引用味、正文味与 HTML 原文（块选区态的 ⌘V：那边没有 paste 事件可读）。
     * 解析链与 paste 事件同序：HTML 注释载荷 → 结构化 HTML →（都没有就）纯文本。
     * clipboard.read() 不可用（权限／旧 webview）⇒ 退回 readText 那条会话对账，HTML 为空。
     */
    readFlavors: async () => {
      let refs: { ids: string[]; move?: boolean; anchor?: string } | null = null
      let text = ''
      let html = ''
      let uriList = ''
      const files: File[] = []
      let got = false
      try {
        const items = (await navigator.clipboard?.read?.()) ?? []
        for (const [i, it] of items.entries()) {
          const type = it.types.find(isImageMime)
          if (type !== undefined) files.push(new File([await it.getType(type)], `image-${i + 1}.${type.slice(6)}`, { type }))
        }
        const item = items[0]
        if (item) {
          got = true
          if (item.types.includes('text/html')) {
            html = await (await item.getType('text/html')).text()
            refs = refsFromHtml(html)
          }
          if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
          if (item.types.includes('text/uri-list')) {
            try {
              uriList = await (await item.getType('text/uri-list')).text()
            } catch {
              uriList = ''
            }
          }
        }
      } catch {
        got = false
      }
      if (!got) text = (await navigator.clipboard?.readText?.().catch(() => '')) ?? ''
      /**
       * 空正文不参与对账：账里「复制过一块空正文的块」与「剪贴板是空的」在纯文本上
       * 长得一样，对上去就会插错块。空正文的块靠 text/html 载荷认（复制端总会写），
       * read() 不可用就照实报「没有这一库的块」——不猜。
       */
      const inline = inlinePayloadFromHtml(html)
      if (!refs && !inline && copiedClip && text !== '' && copiedClip.text === text) refs = clipToRefs(copiedClip)
      // 「复制块正文」：text/plain 是纯文本大纲，结构化源在 HTML 注释里——换回源走结构化粘贴
      let fromMd = false
      if (!html && readExtras) {
        const extra = await readExtras()
        if (extra) {
          html = pasteLinkAnchorHtml(extra)
          refs ??= refsFromHtml(html)
        }
      }
      if (!refs) {
        const md = mdFromHtml(html)
        if (md) {
          text = md
          fromMd = true
        }
      }
      return { refs, text, html, fromMd, uriList, files }
    },
    /**
     * 读剪贴板文本：命令层不直接碰浏览器全局（与 `copy` 对称）。
     *
     * **同会话里复制过一块时**，把那段文本对一遍：对得上就补回 `((id))`，
     * 「粘贴为…」不必要求用户先点「复制为块引用」。对不上（在别处复制过）就只给纯文本，
     * 命令层会给一句「剪贴板里没有这一库的块」——不猜、不插错块。
     */
    readText: async () => {
      const text = (await navigator.clipboard?.readText?.().catch(() => '')) ?? ''
      if (text === '') return ''
      if (copiedClip && copiedClip.text === text) return copiedClip.ids.map((id) => `((${id}))`).join('\n')
      return text
    },
    /**
     * 字面文本动作要的那份：不把「同会话复制过的块」对上 `((id))`。
     * 失败**抛出**，让调用方说「读不到剪贴板」；空串是合法结果（剪贴板为空）。
     */
    readRawText: async () => {
      const clip = navigator.clipboard
      if (!clip?.readText) throw new Error('clipboard unavailable')
      return await clip.readText()
    },
    remember: (c) => {
      copiedClip = { ids: [...c.ids], text: c.text, ...(c.move ? { move: true } : {}), ...(c.anchor ? { anchor: c.anchor } : {}) }
    },
    ...(resolvePastedLink ? { resolvePastedLink } : {}),
  }
}
