/**
 * `foliate-js` 只发布 JS，没有类型声明；这里只声明阅读适配器真正用到的那一角。
 *
 * 声明故意窄：解析器与 CFI 的其余 API 不该被别处顺手拿去用——它们一旦进 core/ui
 * 就会长出第二条解 epub 的路径（arch 断言只管 import 位置，管不到语义分叉）。
 */
declare module 'foliate-js/epub.js' {
  export interface EpubSection {
    id: string
    cfi: string
    createDocument(): Document
  }

  export interface EpubTocItem {
    label?: string
    href?: string
    subitems?: EpubTocItem[] | null
  }

  export class EPUB {
    constructor(opts: {
      loadText(uri: string): Promise<string>
      loadBlob(uri: string): Promise<Blob>
      getSize(uri: string): number
      sha1(uri: string): Promise<Uint8Array>
    })
    init(): Promise<this>
    readonly sections: EpubSection[]
    readonly toc?: EpubTocItem[] | null
    resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range }
    resolveHref(href: string): { index: number; anchor: (doc: Document) => unknown } | null
  }
}

declare module 'foliate-js/epubcfi.js' {
  export function fromRange(range: Range): string
  export function joinIndir(...cfis: string[]): string
}
