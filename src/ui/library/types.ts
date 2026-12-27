/** 资料库卡片 ↔ 装配层的契约：面只认这一份，怎么从块投影出来由 `app/wiring/library.ts` 决定。 */
import type { OpenAction } from '../../core/index.ts'

export interface LibraryPaperVM {
  title: string
  /** 正文前几段，换行分隔；还没装好或是空的 ⇒ '' */
  excerpt: string
}

export interface LibraryItemVM extends LibraryPaperVM {
  /** 文档的块 id */
  id: string
  /** 下面装了东西的画成文件夹，没装的画成一张纸 */
  kind: 'folder' | 'doc'
  updatedAt: number
  /** 文件夹：最前面三篇（露在外面的纸）与下面一共几篇 */
  papers: readonly LibraryPaperVM[]
  count: number
  /** 这一篇连同下级今天该复习几张卡 */
  due: number
  /** 这一篇连同下级的实际闪卡数 */
  cards: number
}

export interface LibraryFolderVM {
  id: string
  title: string
  items: readonly LibraryItemVM[]
}

export interface FolderFaceDeps {
  /** 这一层此刻的样子；已经不在 ⇒ null */
  read: (folderId: string) => LibraryFolderVM | null
  open: (id: string, place: OpenAction) => void
  review: (id: string) => void
  newDoc: (folderId: string) => void
  menu: (id: string, anchor: DOMRect, trigger: HTMLElement) => void
  /** 放进某一篇下面（末尾）；`copy` ＝ 原处也留着 */
  moveInto: (id: string, folderId: string, copy: boolean) => boolean
  /** 在这一层里换位置 */
  reorder: (id: string, nearId: string, place: 'before' | 'after') => void
  viewMode: () => 'card' | 'list'
  setViewMode: (mode: 'card' | 'list') => void
}
