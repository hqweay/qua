/**
 * 渲染层的 **OCR 窄读面**：缺口游标、单 hash 状态、批量文本、引用方反查。
 *
 * 为什么不并进 `AssetStorePort`：那边是「字节去哪儿」的契约（`put`/`index`/`urlOf`），
 * 每一格都随库装载进内存；OCR 文本恰恰不能进那份索引（长文本会把开库拖慢并常驻）。
 * 这是一组**按需的窄查询**，与 FTS 映射（`ftsMapOf`）同一条取舍。
 *
 * web 宿主没有库桥 ⇒ 全部退化（游标 `null`、状态 `undefined`）：浏览器端 v1 不做 OCR，
 * 显式「没有这个能力」比假装算过更诚实。
 */
import type { OcrGapPage, OcrRowState } from '../ocr/gate.ts'

export interface OcrBridge {
  assetOcrGap?(q: { rev: number; afterAt?: number; afterHash?: string; limit: number }): Promise<unknown>
  assetOcrState?(hash: string): Promise<unknown>
  assetOcrTexts?(hashes: readonly string[]): Promise<unknown>
  assetRefBlocks?(hashes: readonly string[]): Promise<unknown>
}

export interface OcrStore {
  /** 缺口游标一页；`null` ＝ 没有这个能力或没有库（后台道停在这里） */
  gap(q: { rev: number; afterAt?: number; afterHash?: string; limit: number }): Promise<OcrGapPage | null>
  /** 单 hash 的持久态；`null` ＝ 行里没有它（要算），`undefined` ＝ 问不到（跳过） */
  state(hash: string): Promise<OcrRowState | null | undefined>
  /** 一批 hash 的文本（缺的行不在 map 里，由调用方按「已问过 ⇒ 没有」处理） */
  texts(hashes: readonly string[]): Promise<Map<string, string>>
  /** 引用了这些 hash 的候选块 id（超集；判定在 `blockRefsAsset`） */
  refBlocks(hashes: readonly string[]): Promise<string[]>
}

function statusOf(raw: unknown): string {
  const r = raw && typeof raw === 'object' ? (raw as { status?: unknown }) : {}
  return typeof r.status === 'string' ? r.status : 'bad-reply'
}

export function createOcrStore(bridge: OcrBridge | null): OcrStore {
  const b = bridge ?? {}
  return {
    async gap(q) {
      if (!b.assetOcrGap) return null
      try {
        const raw = await b.assetOcrGap(q)
        if (statusOf(raw) !== 'ok') return null
        const page = (raw as { page?: unknown }).page as OcrGapPage | undefined
        if (!page || !Array.isArray(page.rows)) return null
        return page
      } catch (e) {
        console.warn(`[ocr] gap page failed: ${e instanceof Error ? e.message : String(e)}`)
        return null
      }
    },

    async state(hash) {
      if (!b.assetOcrState) return undefined
      try {
        const raw = await b.assetOcrState(hash)
        if (statusOf(raw) !== 'ok') return undefined
        const state = (raw as { state?: unknown }).state
        if (state === null) return null
        if (!state || typeof state !== 'object') return undefined
        const s = state as { text?: unknown; rev?: unknown }
        if (typeof s.text !== 'string' && s.text !== null) return undefined
        if (typeof s.rev !== 'number' && s.rev !== null) return undefined
        return { text: s.text as string | null, rev: s.rev as number | null }
      } catch (e) {
        console.warn(`[ocr] state failed: ${e instanceof Error ? e.message : String(e)}`)
        return undefined
      }
    },

    async texts(hashes) {
      const out = new Map<string, string>()
      if (!b.assetOcrTexts || hashes.length === 0) return out
      const uniq = [...new Set(hashes.filter((h) => typeof h === 'string' && h !== ''))]
      if (uniq.length === 0) return out
      try {
        const raw = await b.assetOcrTexts(uniq)
        if (statusOf(raw) !== 'ok') return out
        const texts = (raw as { texts?: unknown }).texts
        if (!texts || typeof texts !== 'object') return out
        for (const [hash, text] of Object.entries(texts as Record<string, unknown>)) {
          if (typeof text === 'string') out.set(hash, text)
        }
      } catch (e) {
        console.warn(`[ocr] texts failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      return out
    },

    async refBlocks(hashes) {
      if (!b.assetRefBlocks || hashes.length === 0) return []
      try {
        const raw = await b.assetRefBlocks(hashes)
        if (statusOf(raw) !== 'ok') return []
        const ids = (raw as { ids?: unknown }).ids
        return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && x !== '') : []
      } catch (e) {
        console.warn(`[ocr] ref blocks failed: ${e instanceof Error ? e.message : String(e)}`)
        return []
      }
    },
  }
}
