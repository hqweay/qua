import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { OcrLine, OcrPort } from '../src/core/ocr/port.ts'
import { createOcrManager } from '../src/app/ocr/manager.ts'
import { createOcrTextCache } from '../src/app/ocr/text-cache.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

test('recognizeNow 冷读只补当前图片的已存原文，空白图不重算，旧版结果重新识别', async () => {
  const cache = createOcrTextCache()
  const recognized: string[] = []
  const saved: unknown[] = []
  const manager = createOcrManager({
    port: {
      recognize: async (url) => {
        recognized.push(url)
        return [{ text: '新版', confidence: 1 }]
      },
      recognizeBytes: async () => assert.fail('unexpected byte recognition'),
      dispose() {},
    },
    store: {
      gap: async () => assert.fail('single image must not page through the library'),
      state: async (hash) => ({ text: hash === 'blank' ? '' : '原文\nabc', rev: hash === 'old' ? 1 : 2 }),
    },
    rev: 2,
    urlOf: (hash) => hash,
    cache,
    commit: async (rows) => { saved.push(...rows) },
  })

  await manager.recognizeNow('image')
  assert.equal(cache.get('image'), '原文\nabc')
  assert.equal(cache.get('blank'), undefined)
  await manager.recognizeNow('blank')
  assert.equal(cache.get('blank'), '')
  await manager.recognizeNow('old')
  assert.equal(cache.get('old'), '新版')
  assert.equal(cache.get('image'), '原文\nabc')
  assert.deepEqual(recognized, ['old'])
  assert.deepEqual(saved, [{ hash: 'old', text: '新版', rev: 2 }])
  manager.dispose()
})

test('dispose rejects queued one-shot OCR requests after the active request settles', async () => {
  const active = deferred<OcrLine[]>()
  const started = deferred<void>()
  let calls = 0
  const port: OcrPort = {
    recognize: async () => [],
    recognizeBytes: () => {
      calls++
      started.resolve()
      return active.promise
    },
    dispose() {},
  }
  const manager = createOcrManager({
    port,
    store: { gap: async () => null, state: async () => null },
    rev: 1,
    urlOf: (hash) => hash,
    cache: createOcrTextCache(),
    commit: async () => {},
  })

  const first = manager.recognizeBlob(new Blob(['first']))
  await started.promise
  const queued = manager.recognizeBlob(new Blob(['queued']))
  manager.dispose()

  let timer: ReturnType<typeof setTimeout> | undefined
  const result = await Promise.race([
    queued.then(
      () => 'resolved',
      (error: unknown) => (error instanceof Error && error.message === 'ocr manager disposed' ? 'rejected' : 'wrong-error'),
    ),
    new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), 100) }),
  ])
  if (timer !== undefined) clearTimeout(timer)
  assert.equal(result, 'rejected', 'dispose must reject every request still waiting in oneShots')

  active.resolve([{ text: 'first result', confidence: 1 }])
  assert.equal(await first, 'first result', 'already active OCR keeps its own result')
  assert.equal(calls, 1, 'disposed manager must not start the queued request')
})
