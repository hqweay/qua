import test from 'node:test'
import assert from 'node:assert/strict'
import { listenToAiRun, requestAiDraft } from '../src/app/wiring/ai-draft.ts'
import type { AiStreamEvent } from '../src/core/ai/stream.ts'

class MemoryBridge {
  readonly listeners = new Set<(payload: unknown) => void>()
  readonly cancelled: string[] = []
  offCount = 0
  onAiStream = (listener: (payload: unknown) => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.offCount++
      this.listeners.delete(listener)
    }
  }
  aiCancel = (runId: string): void => { this.cancelled.push(runId) }
  emit(runId: string, event: unknown): void {
    for (const listener of [...this.listeners]) listener({ runId, event })
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('并发草稿按 runId 隔离，reset 与 replace 快照生效，思考事件不进入预览', async () => {
  const bridge = new MemoryBridge()
  const firstText: string[] = []
  const secondText: string[] = []
  const first = deferred<string>()
  const second = deferred<string>()
  let firstRun = ''
  let secondRun = ''
  const a = requestAiDraft(bridge, { preview: (text) => firstText.push(text) }, (runId, stream) => {
    assert.equal(stream, true)
    firstRun = runId
    return first.promise
  })
  const b = requestAiDraft(bridge, { preview: (text) => secondText.push(text) }, (runId, stream) => {
    assert.equal(stream, true)
    secondRun = runId
    return second.promise
  })
  assert.notEqual(firstRun, secondRun)
  bridge.emit(firstRun, { type: 'text', delta: 'A' })
  bridge.emit(firstRun, { type: 'reasoning', delta: 'hidden thought' })
  bridge.emit(secondRun, { type: 'text', delta: 'B' })
  bridge.emit(firstRun, { type: 'text', delta: 'C' })
  bridge.emit(firstRun, { type: 'reset' })
  bridge.emit(firstRun, { type: 'text', delta: 'replacement', replace: true })
  bridge.emit(firstRun, { type: 'text', delta: '!', replace: undefined })
  bridge.emit(secondRun, { type: 'text', delta: '2' })
  assert.deepEqual(firstText, ['A', 'AC', '', 'replacement', 'replacement!'])
  assert.deepEqual(secondText, ['B', 'B2'])
  first.resolve('first result')
  second.resolve('second result')
  assert.equal(await a, 'first result')
  assert.equal(await b, 'second result')
  assert.equal(bridge.offCount, 2)
  assert.equal(bridge.listeners.size, 0)
})

test('listenToAiRun 只转发匹配且有效的事件，并可退订', () => {
  const bridge = new MemoryBridge()
  const got: AiStreamEvent[] = []
  const off = listenToAiRun(bridge, 'wanted', (event) => got.push(event))
  bridge.emit('other', { type: 'text', delta: 'ignored' })
  bridge.emit('wanted', { type: 'text', delta: 'kept' })
  bridge.emit('wanted', { type: 'invalid' })
  assert.deepEqual(got, [{ type: 'text', delta: 'kept' }])
  off()
  bridge.emit('wanted', { type: 'text', delta: 'late' })
  assert.deepEqual(got, [{ type: 'text', delta: 'kept' }])
})

test('停止同步取消当前 run 一次，迟到文本和完成结果都被丢弃', async () => {
  const bridge = new MemoryBridge()
  const controller = new AbortController()
  const previews: string[] = []
  const result = deferred<string>()
  let runId = ''
  const pending = requestAiDraft(bridge, { signal: controller.signal, preview: (text) => previews.push(text) }, (id) => {
    runId = id
    return result.promise
  })
  bridge.emit(runId, { type: 'text', delta: 'before' })
  controller.abort()
  controller.abort()
  assert.deepEqual(bridge.cancelled, [runId], 'abort 事件同步只发一次取消')
  bridge.emit(runId, { type: 'text', delta: 'late' })
  result.resolve('late completion')
  assert.equal(await pending, null)
  assert.deepEqual(previews, ['before'])
  assert.equal(bridge.offCount, 1)
})

test('请求拒绝时也退订，拒绝后的迟到事件不再改预览', async () => {
  const bridge = new MemoryBridge()
  const previews: string[] = []
  let runId = ''
  const pending = requestAiDraft(bridge, { preview: (text) => previews.push(text) }, (id) => {
    runId = id
    return Promise.reject(new Error('offline'))
  })
  await assert.rejects(pending, /offline/)
  assert.equal(bridge.offCount, 1)
  assert.equal(bridge.listeners.size, 0)
  bridge.emit(runId, { type: 'text', delta: 'late' })
  assert.deepEqual(previews, [])
})

test('已中止的请求不启动；无流能力或结构化结果不注册监听', async () => {
  const bridge = new MemoryBridge()
  const stopped = new AbortController()
  stopped.abort()
  let starts = 0
  assert.equal(await requestAiDraft(bridge, { signal: stopped.signal, preview: () => {} }, async () => {
    starts++
    return 'unexpected'
  }), null)
  assert.equal(starts, 0)
  assert.equal(bridge.listeners.size, 0)

  let stream = true
  const noCapability = { aiCancel: bridge.aiCancel }
  assert.equal(await requestAiDraft(noCapability, { preview: () => {} }, async (_id, value) => {
    stream = value
    return 'plain'
  }), 'plain')
  assert.equal(stream, false)

  assert.deepEqual(await requestAiDraft(bridge, {}, async (_id, value) => {
    stream = value
    return { steps: [{ step: 'done', status: 'completed' }] }
  }), { steps: [{ step: 'done', status: 'completed' }] })
  assert.equal(stream, false)
  assert.equal(bridge.listeners.size, 0)
  assert.equal(bridge.offCount, 0)
})
