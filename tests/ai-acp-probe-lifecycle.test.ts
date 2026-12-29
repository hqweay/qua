import { test } from 'node:test'
import assert from 'node:assert/strict'
import { probeAcpCapabilities, probeAcpHandle } from '../src/core/ai/acp-probe.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

test('ACP probe waits for the spawned process to exit before resolving a successful handshake', async () => {
  const exited = deferred<void>()
  let closed = false
  let complete = false
  const probe = probeAcpHandle((onStdout) => ({
    write: (text) => {
      const request = JSON.parse(text) as { id: number; method: string }
      const result = request.method === 'initialize'
        ? { protocolVersion: 1, authMethods: [{ id: 'agent-login' }] }
        : request.method === 'authenticate' ? {} : { sessionId: 's1' }
      queueMicrotask(() => onStdout(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`))
    },
    close: () => { closed = true },
    waitForClose: () => exited.promise,
  }), { cwd: '/tmp/empty', authMethodId: 'agent-login' }).then((result) => { complete = true; return result })

  await flushMicrotasks()
  assert.equal(closed, true)
  assert.equal(complete, false)
  exited.resolve()
  assert.equal((await probe).ok, true)
})

test('ACP probe waits for the spawned process to exit after authentication is rejected', async () => {
  const exited = deferred<void>()
  let closed = false
  let complete = false
  const probe = probeAcpHandle((onStdout) => ({
    write: (text) => {
      const request = JSON.parse(text) as { id: number; method: string }
      const response = request.method === 'initialize'
        ? { result: { protocolVersion: 1, authMethods: [{ id: 'agent-login' }] } }
        : { error: { code: -32000, message: 'cancelled' } }
      queueMicrotask(() => onStdout(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response })}\n`))
    },
    close: () => { closed = true },
    waitForClose: () => exited.promise,
  }), { cwd: '/tmp/empty', authMethodId: 'agent-login' }).then((result) => { complete = true; return result })

  await flushMicrotasks()
  assert.equal(closed, true)
  assert.equal(complete, false)
  exited.resolve()
  assert.equal((await probe).ok, false)
})

test('ACP probe waits for the spawned process to exit when the connection throws', async () => {
  const exited = deferred<void>()
  let closed = false
  let complete = false
  const probe = probeAcpCapabilities({
    request: async () => { throw new Error('connection failed') },
    close: () => { closed = true },
    waitForClose: () => exited.promise,
  }, { cwd: '/tmp/empty' }).then((result) => { complete = true; return result }).catch(() => null)
  await flushMicrotasks()
  assert.equal(closed, true)
  assert.equal(complete, false)
  exited.resolve()
  assert.equal(await probe, null)
})
