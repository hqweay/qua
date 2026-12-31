import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DerivedRowWindow, RowWindow, type DerivedRowStream, type RowCountState } from '../src/core/views/row-stream.ts'

function stream(count: () => Promise<RowCountState>): DerivedRowStream {
  return {
    order: 'sorted',
    count,
    async page(after) {
      const id = after ?? 'first'
      const block = { id, content: [], children: [], created: 1, modified: 1 }
      return {
        rows: [{ block, path: [], title: id, tags: [], values: {} }],
        next: after === null ? 'last' : null,
        revision: 1,
      }
    },
    async children() { return false },
    dispose() {},
  }
}

test('总数返回只更新计数，加载下一页不会再次请求总数或重画前缀', async () => {
  let calls = 0
  const win = new DerivedRowWindow(stream(async () => {
    calls++
    return { kind: 'exact', value: 2 }
  }), 1)
  const changes: string[] = []
  win.subscribe((change) => changes.push(change))
  await win.open()
  const first = win.snapshot().rows[0]
  await Promise.all([win.fetchCount(), win.fetchCount()])
  assert.deepEqual(win.snapshot().count, { kind: 'exact', value: 2 })
  assert.equal(win.snapshot().rows.length, 1)
  await win.more()
  assert.equal(win.snapshot().rows[0], first)
  assert.equal(calls, 1)
  assert.deepEqual(changes, ['rows', 'count', 'rows'])
})

test('反链首屏和续页失败都可重试，保留已读前缀并清除错误', async () => {
  const source = stream(async () => ({ kind: 'exact', value: 2 }))
  const page = source.page
  let fail = true
  source.page = async (cursor, size) => {
    if (fail) throw new Error('unavailable')
    return page(cursor, size)
  }
  const win = new DerivedRowWindow(source, 1)
  assert.equal((await win.open()).failed, true)
  fail = false
  await win.refresh()
  fail = true
  const failed = await win.more()
  assert.equal(failed.failed, true)
  assert.deepEqual(failed.rows.map((row) => row.block.id), ['first'])
  fail = false
  const next = await win.refresh(failed.rows.at(-1)?.block.id)
  assert.equal(next.failed, false)
  assert.deepEqual(next.rows.map((row) => row.block.id), ['first', 'last'])
  win.dispose()
})

test('切换条件后，旧请求晚到不能覆盖新总数或触发重画', async () => {
  const old = Promise.withResolvers<RowCountState>()
  const win = new DerivedRowWindow(stream(() => old.promise), 1)
  await win.open()
  const pending = win.fetchCount()
  await win.swap(stream(async () => ({ kind: 'exact', value: 2 })))
  await win.fetchCount()
  old.resolve({ kind: 'exact', value: 100 })
  await pending
  assert.deepEqual(win.snapshot().count, { kind: 'exact', value: 2 })
})

function stringWindow(data: string[], pageSize: number) {
  const reads: number[] = []
  const win = new RowWindow<string>({
    async page(after, limit) {
      const start = Number(after)
      reads.push(start)
      const end = start + limit
      return { rows: data.slice(start, end), next: end < data.length ? String(end) : null, revision: 1 }
    },
    dispose() {},
  }, { pageSize })
  return { win, reads }
}

test('没有大纲行锚点时刷新保留已读页数，不预取、不清空，续页从原游标继续', async () => {
  const data = Array.from({ length: 1152 }, (_, i) => String(i))
  const { win, reads } = stringWindow(data, 80)
  const changes: number[] = []
  win.subscribe(() => changes.push(win.snapshot().rows.length))
  await win.open()
  for (const pages of [1, 2, 3, 4, 5]) {
    const n = pages * 80
    reads.length = changes.length = 0
    const pending = win.refresh(null)
    assert.equal(win.snapshot().rows.length, n)
    const snap = await pending
    assert.deepEqual(snap.rows, data.slice(0, n))
    assert.deepEqual(reads, Array.from({ length: pages }, (_, i) => i * 80))
    assert.deepEqual(changes, [n])
    assert.equal(snap.next, String(n))
    assert.deepEqual((await win.more()).rows, data.slice(0, n + 80))
  }
  data.splice(90)
  reads.length = 0
  assert.deepEqual((await win.refresh()).rows, data)
  assert.deepEqual(reads, [0, 80])
  assert.equal(win.snapshot().complete, true)
  data.length = 0
  assert.deepEqual((await win.refresh()).rows, [])
  win.dispose()
})

test('大纲有锚点时续一页，旧窗口没有该锚点或显式重置时只读首页', async () => {
  const data = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const { win } = stringWindow(data, 2)
  await win.open()
  await win.more()
  assert.deepEqual((await win.refresh('d')).rows, data.slice(0, 6))
  assert.deepEqual((await win.refresh('g')).rows, data.slice(0, 2))
  await win.more()
  assert.deepEqual((await win.reset()).rows, data.slice(0, 2))
  data.shift()
  assert.deepEqual((await win.refresh('a')).rows, data)
  win.dispose()
})
