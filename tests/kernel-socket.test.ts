import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KernelHost } from '../src/kernel/host.ts'
import { connectKernelSocket, kernelSocketPath, listenKernelSocket } from '../src/kernel/socket.ts'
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
