/**
 * **派生栏候选的完整收集入口**（显式全量动作用：汇总/导出/接口准备）。
 *
 * 面板渲染已经改走 `derived-stream.ts` 的按页行流；这里保留的唯一职责是
 * “确实要全部来源块时，沿同一条流收集到 `next === null`”，不再另外写一份
 * 候选加载、匹配或装饰口径。
 */
import type { Block } from '../../core/model/model.ts'
import type { KbClient } from '../../core/kb/types.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import type { Workset } from '../../core/storage/workset.ts'
import type { DerivedSource } from '../../core/views/mount.ts'
import { createDerivedRowStream, type DerivedStreamStore } from './derived-stream.ts'

export interface DerivedLoadStore extends DerivedStreamStore {
  readonly loadedCount?: number
}

export interface DerivedLoadDeps {
  /** 库读面（web 单库没有 ⇒ 不装：那里的内存读面本来就是全量） */
  client: LibraryClient | null
  /** 工作集（装载落点） */
  workset: Workset | null
  /** 判工作集 / 判已装载 / 构条件用的森林（见 `DerivedStreamStore`） */
  store: DerivedLoadStore
  /** 与 store 共享对象的读门面；行匹配与整库口径同一份 */
  kb: KbClient
}

/** 这一栏的候选装进工作集了没有（`true` ＝ 真的装进了新块，值得重画一次） */
export async function ensureDerivedLoaded(
  deps: DerivedLoadDeps,
  host: Block,
  source: DerivedSource,
  /** 这一栏是不是大纲（要摊记录的子级）；省略 ＝ 沿用旧口径（引用栏要一层） */
  withChildren?: boolean,
): Promise<boolean> {
  const { client, workset, store } = deps
  if (!client || !workset || !store.partial) return false
  const stream = createDerivedRowStream({ client, workset, store, kb: deps.kb }, host, source, { refKind: 'all' })
  const before = store.loadedCount ?? store.blocks.length
  let after: string | null = null
  let loaded = false
  let pages = 0
  try {
    for (;;) {
      const page = await stream.page(after, 400)
      if (page.rows.length > 0 && (withChildren ?? source === 'refs')) {
        const changed = await stream.children(page.rows.map((r) => r.block.id))
        loaded = loaded || changed
      }
      after = page.next
      if (after === null) break
      pages++
      if (pages > 10_000) throw new Error('derived stream did not terminate')
    }
    if (store.loadedCount !== undefined && store.loadedCount > before) loaded = true
    return loaded
  } finally {
    stream.dispose()
  }
}
