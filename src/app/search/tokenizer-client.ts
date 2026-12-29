/**
 * 分词 worker 的**主线程客户端**：请求/回复按 id 配对，失败如实拒绝。
 *
 * worker 懒建与构造器懒加载的口径在 `worker-rpc.ts`：web 宿主（没有库／没有 FTS）
 * 与注入假实现的单测都不该付 4MB WASM 的代价。
 */
import type { TokenizedText } from '../../core/search/tokenizer.ts'
import { createWorkerRpc } from '../worker-rpc.ts'

export interface TokenizerClient {
  tokenize(items: readonly { id: string; text: string }[]): Promise<Map<string, TokenizedText>>
  dispose(): void
}

interface TokenizeRow {
  id: string
  seg: string
  chars: string
  pinyin: string
  syllables?: readonly string[]
  cand_chars?: string
  cand_pinyin?: string
}

export function createTokenizerClient(): TokenizerClient {
  const rpc = createWorkerRpc<readonly { id: string; text: string }[], Map<string, TokenizedText>>({
    name: 'fts',
    idleMs: 60_000,
    load: () => import('./fts-worker.ts?worker').then((m) => m.default),
    post: (worker, id, items) => worker.postMessage({ id, items: items.map((x) => ({ id: x.id, text: x.text })) }),
    decode: (msg) => {
      const out = new Map<string, TokenizedText>()
      for (const r of (Array.isArray(msg.rows) ? (msg.rows as TokenizeRow[]) : [])) {
        out.set(r.id, {
          seg: r.seg,
          chars: r.chars,
          pinyin: r.pinyin,
          ...(r.syllables ? { syllables: r.syllables } : {}),
          ...(r.cand_chars !== undefined ? { cand_chars: r.cand_chars } : {}),
          ...(r.cand_pinyin !== undefined ? { cand_pinyin: r.cand_pinyin } : {}),
        })
      }
      return out
    },
  })

  return {
    tokenize(items) {
      if (items.length === 0) return Promise.resolve(new Map())
      return rpc.call(items)
    },
    dispose: () => rpc.dispose(),
  }
}
