/**
 * CSS Custom Highlight 的最小能力口：PDF/EPUB/Markdown 共用同一对高亮名字。
 *
 * 它属于 Range 所在的文档（EPUB 在 iframe 里、其余在父文档），所以调用方
 * 必须问对 window，不能拿着父窗的 registry 往子文档的 Range 上贴。
 */

export const CITE_HIGHLIGHT = 'qua-reader-cite'
export const FLASH_HIGHLIGHT = 'qua-reader-flash'

export interface HighlightApi {
  registry: { set(name: string, value: object): void; delete(name: string): void }
  ctor: new (...ranges: Range[]) => object
}

export function highlightApi(win: Window): HighlightApi | null {
  const host = win as unknown as { CSS?: { highlights?: HighlightApi['registry'] }; Highlight?: HighlightApi['ctor'] }
  return host.CSS?.highlights && host.Highlight
    ? { registry: host.CSS.highlights, ctor: host.Highlight }
    : null
}
