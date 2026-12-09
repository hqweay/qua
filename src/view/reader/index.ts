/**
 * **格式 → 引擎**的唯一分派点（同 `embedBodyOf`／`BodyKind` 的手法）。
 *
 * 动态 import：pdf.js ＋ inline worker 是一条几 MB 的依赖，只有真正打开一本书时才
 * 进内存（首屏与「我只是在笔记里贴了个文件」不该付这份代价）。因此 `createReaderEngine`
 * 是异步的，而阅读面本来就要等文档解析。
 */
import type { BookKind } from '../../core/infra/assets.ts'
import type { ReaderEngine, ReaderEngineOptions } from './engine.ts'

export async function createReaderEngine(kind: BookKind, opts: ReaderEngineOptions): Promise<ReaderEngine> {
  if (kind === 'pdf') {
    const { createPdfEngine } = await import('./pdf.ts')
    return createPdfEngine(opts)
  }
  throw new Error(`no reader engine for ${kind}`)
}
