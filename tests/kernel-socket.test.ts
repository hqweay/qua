import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KernelHost } from '../src/kernel/host.ts'
import { LineSplitter, connectKernelSocket, kernelSocketPath, listenKernelSocket } from '../src/kernel/socket.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { diff } from '../src/core/kb/diff.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'

test('库宿主 socket：两客户端共用同一宿主；提交广播、重复监听拒绝、关闭清理 socket', async (t) => {
  const userData = mkdtempSync(join(tmpdir(), 'qua-socket-user-'))
  const dir = mkdtempSync(join(tmpdir(), 'qua-socket-lib-'))
  const id = libraryId()
  const seed = mkBlock('seed')
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  saveContent(
    opened.session,
    workspaceToRowWrites({ version: WORKSPACE_VERSION, blocks: [seed], savedAt: 1, activeId: seed.id }),
    { replace: true },
  )
  opened.session.close()
  const host = new KernelHost()
  await host.start({ id, dir, name: 'socket-test' })
  const socketPath = kernelSocketPath(userData, id)
  const server = await listenKernelSocket(host, socketPath)
  const linkA = await connectKernelSocket(socketPath)
  const linkB = await connectKernelSocket(socketPath)
  t.after(async () => {
    linkA.close()
    linkB.close()
    await server.close()
    await host.dispose()
    rmSync(userData, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  })

  const hello = await linkA.request({ op: 'hello' })
  assert.equal(hello.ok, true)
  assert.equal((hello.result as { libraryId?: string }).libraryId, id)

  const subscribe = await linkB.request({ op: 'subscribe' })
  assert.equal(subscribe.ok, true)
  const events: unknown[] = []
  linkB.onMessage((message) => {
    events.push(message)
  })

  const added = mkBlock('added')
  const tx = await linkA.request({
    op: 'tx',
    ops: diff([], [added]),
    meta: { origin: 'user', undo: { mode: 'entry', kind: 'other' } },
  })
  assert.equal(tx.ok, true)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.ok(events.some((message) => {
    const m = message as { type?: string; event?: string; body?: { ops?: { id?: string; e?: string }[] } }
    return m.type === 'event' && m.event === 'change' && (m.body?.ops ?? []).some((op) => op.e === 'block' && op.id === added.id)
  }))

  await assert.rejects(() => listenKernelSocket(host, socketPath), /already in use/)
  const read = await linkB.request({ op: 'call', method: 'blocks', args: [[added.id]] })
  assert.equal(read.ok, true)

  await server.close()
  assert.equal(await connectKernelSocket(socketPath, 150).then(() => false, () => true), true)
})

test('切帧：跨段的行、一段多行、被切开的多字节字都还原', () => {
  const lines = ['{"a":"相"}', '', 'x'.repeat(10), '末行']
  const raw = Buffer.from(lines.join('\n') + '\n尾', 'utf8')
  for (let size = 1; size <= raw.length; size++) {
    const s = new LineSplitter()
    const got: string[] = []
    for (let i = 0; i < raw.length; i += size) got.push(...s.push(raw.subarray(i, i + size)))
    assert.deepEqual(got, lines, `段长 ${size}`)
    assert.equal(s.end(), '尾')
  }
})

test('切帧：一行大载荷的耗时随体积线性增长，不是平方级', () => {
  const cost = (mb: number): number => {
    const chunk = Buffer.alloc(16 * 1024, 97)
    const s = new LineSplitter()
    const t0 = performance.now()
    for (let i = 0; i < mb * 64; i++) s.push(chunk)
    assert.equal(s.push(Buffer.from('\n'))[0]?.length, mb * 1024 * 1024)
    return performance.now() - t0
  }
  cost(8)
  // 32MB 从头扫的实现要扫 32GB；线性实现几十毫秒，给足慢机器余量
  assert.ok(cost(32) < 2000)
})
