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
