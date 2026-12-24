/** 资料库文件夹页 ↔ 装配层的契约：面只认这一份，怎么从块投影出来由 `app/wiring/library.ts` 决定。 */
import type { OpenAction } from '../../core/index.ts'

export interface LibraryPaperVM {
  title: string
  /** 正文前几段，换行分隔；还没装好或是空的 ⇒ '' */
  excerpt: string
}

export interface LibraryItemVM extends LibraryPaperVM {
  /** 块 id（文件夹或文档） */
  id: string
  kind: 'folder' | 'doc'
  updatedAt: number
  /** 文件夹：最前面三篇（露在外面的纸）与里面一共几篇 */
  papers: readonly LibraryPaperVM[]
  count: number
}

export interface LibraryFolderVM {
  id: string
  title: string
  /** 从「我的资料库」到上一级；第一层自己没有上级 ⇒ 空 */
  crumbs: readonly { id: string; title: string }[]
  items: readonly LibraryItemVM[]
}

export interface FolderFaceDeps {
  /** 这个文件夹此刻的样子；已经不在 ⇒ null */
  read: (folderId: string) => LibraryFolderVM | null
  open: (id: string, place: OpenAction) => void
  newDoc: (folderId: string) => void
  newFolder: (folderId: string) => void
  menu: (id: string, anchor: DOMRect, trigger: HTMLElement) => void
  /** 放进某个文件夹（末尾） */
  moveInto: (id: string, folderId: string) => void
  /** 在这一层里换位置 */
  reorder: (id: string, nearId: string, place: 'before' | 'after') => void
  viewMode: () => 'card' | 'list'
  setViewMode: (mode: 'card' | 'list') => void
}
