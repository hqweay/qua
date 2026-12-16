/**
 * **OCR 文本的会话缓存**：索引重铺、命中解释、面板三处共用同一份。
 *
 * 为什么不是「整库装进内存」：`ocr_text` 有意不进资产索引（那是开库时逐行读、
 * 常驻内存的那一份）。这里只缓存**问过的那几批**；「问过但没有文本」用 `''` 记着，
 * 与「还没问过」分开——否则每次命中都会重新去问一遍空图。
 */
export interface OcrTextCache {
  /** 已知文本；`''` ＝ 问过，没有（空白图／未算）。`undefined` ＝ 还没问过 */
  get(hash: string): string | undefined
  /** 合并一批查询结果；`requested` 里的每个 hash 都记为「问过」 */
  merge(texts: ReadonlyMap<string, string>, requested: readonly string[]): void
  clear(): void
  readonly size: number
  /** 文本缓存变化（提交、按需装入、清空）；调用方据此刷新依赖文本的派生面 */
  subscribe(fn: (hashes: readonly string[]) => void): () => void
}

export function createOcrTextCache(limit = 2000): OcrTextCache {
  const map = new Map<string, string>()
  const loaded = new Set<string>()
  const listeners = new Set<(hashes: readonly string[]) => void>()
  const notify = (hashes: readonly string[]): void => {
    if (hashes.length === 0) return
    for (const fn of [...listeners]) fn(hashes)
  }

  /** 简易上限：超了就整批丢掉（OCR 文本可按需重取，不值得做 LRU 的簿记） */
  const trim = (): void => {
    if (map.size <= limit) return
    map.clear()
    loaded.clear()
  }

  return {
    get(hash) {
      if (!loaded.has(hash)) return undefined
      return map.get(hash) ?? ''
    },
    merge(texts, requested) {
      for (const hash of requested) {
        if (typeof hash !== 'string' || hash === '') continue
        loaded.add(hash)
        const text = texts.get(hash)
        if (typeof text === 'string') map.set(hash, text)
      }
      trim()
      notify(requested)
    },
    clear() {
      const hashes = [...loaded]
      map.clear()
      loaded.clear()
      notify(hashes)
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    get size() {
      return map.size
    },
  }
}
