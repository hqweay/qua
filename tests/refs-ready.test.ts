import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRefsReady } from '../src/ui/block-refs/refs-ready.ts'
import { mkJournalBlock } from '../src/core/index.ts'

test('反链 readiness:宿主随 ensure 传给补装函数(虚拟日记宿主不被丢掉)', () => {
  const host = mkJournalBlock('2026-12-05')
  let seenHost: unknown = null
  const ready = createRefsReady({
    settled: () => false,
    ensure: (id, then, h) => {
      seenHost = h
      assert.equal(id, host.id)
      then()
    },
  })
  const owner = ready.owner()
  let called = 0
  owner.whenReady(
    host.id,
    () => {
      called++
    },
    undefined,
    host,
  )
  assert.equal(called, 1)
  assert.equal(seenHost, host)
  owner.dispose()
})
