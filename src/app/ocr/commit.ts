/**
 * **OCR 完成的提交**：一批结果 → 反查引用块 → 只重铺这些块的 `ocr` 索引行 →
 * **标记与索引行同一次 save（同事务）**。
 *
 * 为什么反查要三源、且判定不在 SQL 里：`assetRefBlocks` 只给超集（正文子串／属性值
 * 相等），真正的判据是 `blockRefsAsset`（与「资产就绪重画哪里」共用一份）。
 *
 * 为什么只重铺引用块：同一张图被 N 块引用只算一次、只写 N 行；逐个回调还让批量回填
 * 变成二次方。反查一次拿齐候选、装载、复核，再统一算文本。
 *
 * 事务边界的承诺：资产行的 `ocr_text/ocr_rev` 与这批 `BlockFTS/BlockFTSMap` 行在
 * 同一个 `save` 里。崩在中间时要么都没写（游标重选），要么都有（可搜）——
 * 不存在「标记 done 但搜不到」。
 */
import { blockRefsAsset } from '../../core/index.ts'
import type { Block } from '../../core/model/model.ts'
import { assetHashesOf } from '../../core/search/ocr-source.ts'
import type { RowWrite } from '../../core/storage/db-rows.ts'
import type { OcrCommitRow } from '../../core/ocr/gate.ts'
import type { OcrTextCache } from './text-cache.ts'
import type { KernelClient } from '../kernel-client.ts'

export interface OcrCommitPlan {
  writes: RowWrite[]
  apply: () => void
}

export interface OcrCommitDeps {
  /** 没有桥（web）⇒ 没有 OCR；`save` 会抛，调度器把它记成失败 */
  save: ((writes: unknown[], opts: Record<string, unknown>) => Promise<unknown>) | null
  /** 内核模式：整批提交交由宿主执行（资产行与索引行同事务） */
  kernel?: KernelClient
  /** 引用了这些 hash 的候选块 id（超集） */
  refBlocks: (hashes: readonly string[]) => Promise<string[]>
  /** 按 id 批量读 OCR 文本（缺的行不在 map 里） */
  texts: (hashes: readonly string[]) => Promise<Map<string, string>>
  /** 命中块连祖先链装进工作集；`find` 之后才读得到块对象 */
  loadBlocks: (ids: readonly string[]) => Promise<void>
  find: (id: string) => Block | undefined
  /** 重铺这些块的索引行（索引未就绪 ⇒ `null`：资产行照写，重建时补） */
  plan: (blockIds: readonly string[]) => Promise<OcrCommitPlan | null>
  cache: OcrTextCache
}

export function createOcrCommit(deps: OcrCommitDeps) {
  return async function commit(rows: readonly OcrCommitRow[]): Promise<void> {
    if (rows.length === 0) return
    const hashes = [...new Set(rows.map((r) => r.hash))]

    for (const row of rows) deps.cache.merge(new Map([[row.hash, row.text]]), [row.hash])

    if (deps.kernel) {
      const reply = (await deps.kernel.callLong('ocrCommit', [rows], 120_000)) as { ok?: boolean; error?: unknown } | null
      if (!reply || reply.ok !== true) throw new Error(`ocr save failed: ${String(reply?.error ?? 'unknown')}`)
      return
    }
    // 内核模式没有 `save` 桥：这道检查只属于下面的本地路径，放在内核分支前面会让桌面版永远存不下
    if (!deps.save) throw new Error('ocr commit: no library bridge')

    // ① 候选块（超集）——没有反查面就只落标记，索引等重建
    const candidates = await deps.refBlocks(hashes)
    const targets: string[] = []
    if (candidates.length > 0) {
      await deps.loadBlocks(candidates)
      for (const id of candidates) {
        const b = deps.find(id)
        if (!b) continue
        if (hashes.some((h) => blockRefsAsset(b, h))) targets.push(id)
      }
    }

    // ② 这些块引用的**全部** hash 的文本（不只这批新的）：一行 OCR 是块级的拼接投影
    if (targets.length > 0) {
      const all = new Set<string>()
      for (const id of targets) {
        const b = deps.find(id)
        if (!b) continue
        for (const h of assetHashesOf(b, deps.find)) all.add(h)
      }
      if (all.size > 0) {
        const list = [...all]
        deps.cache.merge(await deps.texts(list), list)
      }
    }

    // ③ 计划（索引未就绪 ⇒ null：标记照落，重建读到）
    const plan = targets.length > 0 ? await deps.plan(targets) : null
    const writes = plan?.writes ?? []
    const reply = (await deps.save(writes as unknown[], {
      derived: true,
      ocr: rows.map((r) => ({ hash: r.hash, text: r.text, rev: r.rev })),
    })) as { ok?: boolean; error?: unknown } | null
    if (!reply || reply.ok !== true) throw new Error(`ocr save failed: ${String(reply?.error ?? 'unknown')}`)
    plan?.apply()
  }
}
