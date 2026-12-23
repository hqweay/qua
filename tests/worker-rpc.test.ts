import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkerRpc } from '../src/app/worker-rpc.ts'

/** 假线程：收到请求后由测试决定何时回复 */
class FakeWorker {
  static made: FakeWorker[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: unknown = null
  onmessageerror: unknown = null
  terminated = false
  inbox: number[] = []
  constructor() { FakeWorker.made.push(this) }
  terminate(): void { this.terminated = true }
  reply(id: number, body: Record<string, unknown> = {}): void { this.onmessage?.({ data: { id, ...body } } as MessageEvent) }
}
const make = (idleMs?: number) => {
  FakeWorker.made = []
  return createWorkerRpc<string, string>({
    name: 'fake',
    load: () => Promise.resolve(FakeWorker as unknown as new () => Worker),
    post: (w, id) => void (w as unknown as FakeWorker).inbox.push(id),
    decode: (msg) => String(msg.value),
    ...(idleMs === undefined ? {} : { idleMs }),
  })
}
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

test('空闲满时限就结束线程，下一次请求照常重建并得到结果', async () => {
  const rpc = make(20)
  const first = rpc.call('a')
  await tick()
  const w1 = FakeWorker.made[0]!
  w1.reply(w1.inbox[0]!, { value: 'A' })
  assert.equal(await first, 'A')
  assert.equal(w1.terminated, false, '刚认完不收：下一张可能马上就来')
  await tick(50)
  assert.equal(w1.terminated, true)
  const second = rpc.call('b')
  await tick()
  const w2 = FakeWorker.made[1]!
  w2.reply(w2.inbox[0]!, { value: 'B' })
  assert.equal(await second, 'B')
  rpc.dispose()
})

test('有在途请求时再久也不收；时限内来了新请求就不重建', async () => {
  const rpc = make(20)
  const slow = rpc.call('slow')
  await tick(50)
  const w = FakeWorker.made[0]!
  assert.equal(w.terminated, false)
  w.reply(w.inbox[0]!, { value: 'ok' })
  await slow
  await tick(5)
  const next = rpc.call('next')
  await tick(40)
  assert.equal(FakeWorker.made.length, 1)
  assert.equal(w.terminated, false)
  w.reply(w.inbox[1]!, { value: 'ok2' })
  assert.equal(await next, 'ok2')
  rpc.dispose()
})

test('失败的回复同样算完成；不给时限就常驻；销毁后如实拒绝', async () => {
  const rpc = make(20)
  const bad = rpc.call('x')
  await tick()
  const w = FakeWorker.made[0]!
  w.reply(w.inbox[0]!, { error: '坏图' })
  await assert.rejects(bad, /坏图/)
  await tick(50)
  assert.equal(w.terminated, true)
  rpc.dispose()
  await assert.rejects(rpc.call('y'), /disposed/)

  const stay = make()
  const p = stay.call('z')
  await tick()
  const s = FakeWorker.made[0]!
  s.reply(s.inbox[0]!, { value: 'z' })
  await p
  await tick(50)
  assert.equal(s.terminated, false)
  stay.dispose()
})
