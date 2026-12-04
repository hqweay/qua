/**
 * **同步 push 编排的确定性单测**：分片、ack 时机、全量断点、孤儿收尾。
 *
 * 这些判据原先住在 `main.ts`（渲染层入口，不可单测）。抽到 `app/sync/read-face.ts`
 * 之后用假 deps 钉住——它是同步读面里唯一「多页 + 多次 push + 事务边界」的路径，
 * 出错的表现是「中途失败后脏行永远清不掉」或「断点跳过一页」，真机上很难复现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { pushDirty, pushFullPass, type ReadFaceDeps } from '../src/app/sync/read-face.ts'
import type { PushInput } from '../src/core/sync/engine.ts'
import type { Hlc } from '../src/core/sync/cells.ts'

const tick = (): Hlc => ({ wall: 1, counter: 0, dev: 'd' })
const ids = (n: number, prefix = 'b'): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}`)

function fakeDeps(
  order: string[],
  opts: { beginOk?: boolean; pushed?: boolean; orphanIds?: string[] } = {},
): { deps: ReadFaceDeps; calls: PushInput[]; beginCalls: () => number } {
  const calls: PushInput[] = []
  let begins = 0
  const deps: ReadFaceDeps = {
    async readEntries(want) {
      return want.map((id) => ({
        block: { ...mkBlock(id), id },
        place: { parent: null, ord: id },
      }))
    },
    async order() {
      return order
    },
    async push(_t, input) {
      calls.push(input)
      return { pushed: opts.pushed ?? true, seq: calls.length, cells: input.blocks.length, bytes: 1 }
    },
    async beginFull() {
      begins += 1
      return opts.beginOk ?? true
    },
    async orphanHashes() {
      const orphans = opts.orphanIds ?? []
      return { ids: orphans, rows: orphans.map((id) => ({ key: `b:${id}#p:x`, hash: 'h' })) }
    },
  }
  return { deps, calls, beginCalls: () => begins }
}

test('脏块按 200 分片：ack 只在最后一批，中途失败不确认水位', async () => {
  const f = fakeDeps([])
  const seen: number[] = []
  const packs = await pushDirty(f.deps, tick, ids(450), 7, (hit) => seen.push(hit.length))
  assert.deepEqual(f.calls.map((c) => c.blockIds.length), [200, 200, 50])
  assert.deepEqual(f.calls.map((c) => c.ack), [undefined, undefined, { dirtySeq: 7 }])
  assert.deepEqual(seen, [200, 200, 50], '每页的块都交给 scope 收集（资产引用）')
  assert.equal(packs, 3)
})

test('无变化的页不算包（快照计数按实际包数）', async () => {
  const f = fakeDeps([], { pushed: false })
  assert.equal(await pushDirty(f.deps, tick, ids(450), 1), 0)
  assert.equal(f.calls.length, 3, '页照样推（引擎自己过滤），只是没有包')
})

test('零脏块：仍推一次空批次（purge 墓碑随包走，同时 ack 墓碑脏行）', async () => {
  const f = fakeDeps(ids(0), { pushed: false })
  const packs = await pushDirty(f.deps, tick, [], 9)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0]!.blockIds, [])
  assert.deepEqual(f.calls[0]!.blocks, [])
  assert.deepEqual(f.calls[0]!.ack, { dirtySeq: 9 })
  assert.equal(packs, 0)
})

test('全量首轮：begin 一次；每页推进断点；最后孤儿收尾并关开关', async () => {
  const f = fakeDeps(ids(3))
  const packs = await pushFullPass(f.deps, tick, null)
  assert.equal(f.beginCalls(), 1)
  assert.deepEqual(f.calls.map((c) => c.blockIds), [ids(3), []])
  assert.deepEqual(f.calls[0]!.ack, { fullAfter: 'b2' })
  assert.deepEqual(f.calls[1]!.ack, { finishFull: true })
  assert.equal(packs, 2)
})

test('全量续跑：断点之后的页；不再 begin', async () => {
  const order = ['a', 'b', 'c']
  const f = fakeDeps(order)
  await pushFullPass(f.deps, tick, 'a')
  assert.equal(f.beginCalls(), 0)
  assert.deepEqual(f.calls[0]!.blockIds, ['b', 'c'])
  assert.deepEqual(f.calls[0]!.ack, { fullAfter: 'c' })
})

test('断点找不到（块被清除）⇒ 从头重扫（hash 过滤让重复发送无害）', async () => {
  const order = ['a', 'b']
  const f = fakeDeps(order)
  await pushFullPass(f.deps, tick, 'gone')
  assert.deepEqual(f.calls[0]!.blockIds, order)
})

test('孤儿哈希：收尾那笔带 ids ＋ hashes，同一事务关全量', async () => {
  const f = fakeDeps([], { orphanIds: ['x1', 'x2'] })
  await pushFullPass(f.deps, tick, '')
  const tail = f.calls.at(-1)!
  assert.deepEqual(tail.blockIds, ['x1', 'x2'])
  assert.deepEqual([...tail.hashes!.keys()].sort(), ['b:x1#p:x', 'b:x2#p:x'])
  assert.deepEqual(tail.ack, { finishFull: true })
  assert.equal(tail.blocks.length, 0)
})

test('全量开关没接住 ⇒ 整轮失败，不推任何包', async () => {
  const f = fakeDeps([], { beginOk: false })
  await assert.rejects(() => pushFullPass(f.deps, tick, null), /full-pass start failed/)
  assert.equal(f.calls.length, 0)
})
