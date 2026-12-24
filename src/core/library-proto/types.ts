/**
 * 资料库长文面板 ↔ 装配层适配器的契约（只有类型，没有实现）。
 * UI 只认这一份；数据怎么从 core 块 / 目录树投影出来由 `app/wiring/library-proto.ts` 决定。
 */
import type { Run } from '../model/runs.ts'
import type { LibHomeVM } from './home.ts'
import type { LfDocVM, LfMeta, LfRefView } from './longform.ts'

export interface JournalPickItem {
  blockId: string
  journalId: string
  date: string
  text: string
}

export interface LibTagVM {
  id: string
  name: string
  count: number
}

export interface LibraryProtoDeps {
  /** 首页视图模型（笔记本 / 文档） */
  home(): LibHomeVM
  /** 侧栏「标签」：库里的标签与命中页面数 */
  tags(): LibTagVM[]
  /** 外部变化（别处写了库、日记改了、文档加载完）→ 面板重画 */
  subscribe(listener: () => void): () => void

  /** 读一篇文档的长文投影；未装载时返回 null（适配器会触发装载并通知） */
  readDoc(docId: string): LfDocVM | null

  createNotebook(name: string): Promise<string | null>
  /** `parentDocId` 给了就建成那篇文档的子页 */
  createDoc(notebookId: string | null, title: string, parentDocId?: string | null): Promise<string | null>
  renamePage(blockId: string, title: string): boolean
  deletePage(blockId: string): void
  moveDoc(docId: string, notebookId: string): void
  /** 载入 Houdini 示例（真实建块 + 目录项 + 引用日记块）；日记未加载完时返回 null */
  seedExample(): Promise<string | null>

  setBlockRuns(blockId: string, runs: Run[]): void
  setBlockMeta(blockId: string, meta: LfMeta): void
  insertBlock(docId: string, afterId: string | null, init: { runs: Run[]; meta: LfMeta }): string | null
  removeBlock(blockId: string): void
  insertRef(docId: string, afterId: string | null, target: string, day: string, view: LfRefView): string | null
  undo(): void
  redo(): void

  /** 日记块候选（按日期倒序；只含已装载的，装载完会通知） */
  journalItems(query: string): JournalPickItem[]
  journalsLoading(): boolean
  openJournal(journalId: string, blockId: string): void

  /** 关掉整个资料库面板（根页签 ×） */
  closePanel(): void
  now(): number
}
