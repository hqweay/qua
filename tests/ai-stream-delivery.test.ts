import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAiStreamDelivery, finishAiStream } from '../electron/ai/stream-delivery.ts'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function flushPromiseJobs(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

test('finishAiStream only wraps a safe positive ticket after successfully sending its marker', () => {
  const reply = { ok: true, text: 'done' }
  const sent: Array<{ streamEnd: number }> = []

  assert.deepEqual(finishAiStream(7, reply, marker => sent.push(marker)), { streamEnd: 7, reply })
  assert.deepEqual(sent, [{ streamEnd: 7 }])

  for (const ticket of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '7', null, undefined]) {
    assert.equal(finishAiStream(ticket, reply, marker => sent.push(marker)), reply)
  }
  assert.deepEqual(sent, [{ streamEnd: 7 }], 'invalid tickets do not emit an end marker')

  const failedSend = finishAiStream(8, reply, () => { throw new Error('closed sender') })
  assert.equal(failedSend, reply, 'a failed marker send preserves the original reply')
})

test('delivery pairs markers sent before and after matching invoke replies across interleaved rounds', async () => {
  const delivery = createAiStreamDelivery()
  const start = () => {
    const response = deferred<unknown>()
    let ticket = 0
    let settled = false
    const result = delivery.invoke(value => {
      ticket = value
      return response.promise
    })
    const observed = result.then(() => { settled = true }, () => { settled = true })
    return { response, result, observed, get ticket() { return ticket }, isSettled: () => settled }
  }

  const first = start()
  const second = start()
  assert.ok(first.ticket > 0)
  assert.notEqual(first.ticket, second.ticket)

  delivery.receive({ streamEnd: first.ticket })
  second.response.resolve({ streamEnd: second.ticket, reply: 'second, marker last' })
  await flushPromiseJobs()
  assert.equal(second.isSettled(), false, 'a wrapped invoke waits until its own marker arrives')
  delivery.receive({ streamEnd: second.ticket })
  assert.equal(await second.result, 'second, marker last')
  await second.observed

  first.response.resolve({ streamEnd: first.ticket, reply: 'first, marker first' })
  assert.equal(await first.result, 'first, marker first')
  await first.observed
  delivery.receive({ streamEnd: first.ticket })

  const third = start()
  const fourth = start()
  assert.notEqual(third.ticket, first.ticket)
  assert.notEqual(fourth.ticket, second.ticket)
  third.response.resolve({ streamEnd: third.ticket, reply: 'third' })
  fourth.response.resolve({ streamEnd: fourth.ticket, reply: 'fourth' })
  await flushPromiseJobs()

  for (const marker of [
    { streamEnd: first.ticket },
    { streamEnd: first.ticket },
    { streamEnd: second.ticket },
    { streamEnd: third.ticket + fourth.ticket + 1 },
    { streamEnd: 'forged' },
    { streamEnd: 0 },
  ]) delivery.receive(marker)
  await flushPromiseJobs()
  assert.equal(third.isSettled(), false, 'old, duplicate, and forged markers cannot satisfy a later ticket')
  assert.equal(fourth.isSettled(), false, 'a marker for a concurrent ticket cannot satisfy its neighbor')

  delivery.receive({ streamEnd: fourth.ticket })
  assert.equal(await fourth.result, 'fourth')
  await fourth.observed
  delivery.receive({ streamEnd: third.ticket })
  assert.equal(await third.result, 'third')
  await third.observed
})

test('delivery preserves throws, early replies, and replies wrapped for another ticket', async () => {
  const delivery = createAiStreamDelivery()
  const failure = new Error('invoke failed')
  await assert.rejects(delivery.invoke(() => { throw failure }), error => error === failure)

  const early = { ok: false, reason: 'no active run' }
  assert.equal(await delivery.invoke(() => Promise.resolve(early)), early)

  let ticket = 0
  const mismatch = { streamEnd: 999_999, reply: { ok: true } }
  const result = await delivery.invoke(value => {
    ticket = value
    return Promise.resolve(mismatch)
  })
  assert.ok(ticket > 0)
  assert.equal(result, mismatch, 'a reply for a different ticket is returned intact without waiting')
})
