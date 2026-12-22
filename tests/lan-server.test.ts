import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanServer, type LanHostConnection, type LanHostsGateway } from '../electron/lan-server.ts'
import { KernelHost } from '../src/kernel/host.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import { decodeWire, encodeWire } from '../src/core/kernel/wire.ts'

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'qua-lan-'))
  const dir = join(root, 'lib')
  mkdirSync(dir, { recursive: true })
  const id = libraryId()
  const seed = mkBlock('lan seed')
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  saveContent(opened.session, workspaceToRowWrites({ version: WORKSPACE_VERSION, blocks: [seed], savedAt: 1, activeId: seed.id }), { replace: true })
  opened.session.close()

  const host = new KernelHost()
  await host.start({ id, dir, name: 'LAN Test' })
  const distDir = join(root, 'dist')
  mkdirSync(join(distDir, 'assets'), { recursive: true })
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><title>Qua LAN</title>')
  writeFileSync(join(distDir, 'assets', 'app.js'), 'console.log("ok")')
  const assetFile = join(root, 'asset.bin')
  writeFileSync(assetFile, Buffer.from([1, 2, 3, 4]))

  const gateway: LanHostsGateway = {
    libraries: () => [{ id, name: 'LAN Test' }],
    activeLibraryId: () => id,
    attach: async (_libraryId, clientId, onMessage): Promise<LanHostConnection> => {
      let closed = false
      const closeCbs: (() => void)[] = []
      host.attachClient({
        id: clientId,
        post: (message) => {
          if (!closed) onMessage(message)
        },
        close: () => {
          closed = true
          for (const cb of closeCbs) cb()
        },
      })
      return {
        post: (message) => {
          void host.handleRequest(clientId, message).then((reply) => {
            if (reply && !closed) onMessage(reply)
          })
        },
        close: () => {
          if (closed) return
          closed = true
          host.detachClient(clientId)
          for (const cb of closeCbs) cb()
        },
        onClose: (cb) => {
          if (closed) cb()
          else closeCbs.push(cb)
        },
      }
    },
    locateAsset: async (_libraryId, hash) => {
      if (hash === 'a'.repeat(64)) return { path: assetFile, mime: 'application/octet-stream' }
      const reply = await host.handleRequest('locate', {
        id: `locate-${hash}`,
        op: 'call',
        method: 'assetLocate',
        args: [hash],
      })
      if (reply && reply.ok && reply.result && typeof reply.result === 'object' && 'path' in reply.result && 'mime' in reply.result) {
        return { path: String((reply.result as { path: unknown }).path), mime: String((reply.result as { mime: unknown }).mime) }
      }
      return null
    },
  }
  const server = new LanServer({ distDir, hosts: gateway, port: 0 })
  const initial = await server.init()
  assert.equal(initial.running, false)
  const info = await server.setEnabled(true)
  assert.equal(info.running, true)
  assert.ok(info.port !== null)
  const base = `http://127.0.0.1:${info.port}`
  t.after(async () => {
    await server.stop()
    await host.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  return { server, info, base, id, seed, assetFile }
}

async function pair(base: string, code: string): Promise<string> {
  const res = await fetch(`${base}/api/pair`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
    body: `code=${encodeURIComponent(code)}`,
  })
  assert.equal(res.status, 303)
  const cookie = res.headers.get('set-cookie') ?? ''
  const match = /qua_lan_session=([^;]+)/.exec(cookie)
  assert.ok(match?.[1], 'pairing must set a session cookie')
  return match[1]!
}

async function postKernel(base: string, cookie: string, library: string, message: Record<string, unknown>) {
  const res = await fetch(`${base}/api/kernel?library=${library}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `qua_lan_session=${cookie}`, origin: base },
    body: JSON.stringify(encodeWire(message)),
  })
  assert.equal(res.status, 200)
  return decodeWire(await res.json()) as { type: string; id: string; ok: boolean; result?: any; error?: any }
}

test('LAN gateway: 配对/会话/鉴权与静态资源', async (t) => {
  const { base, info, id } = await fixture(t)
  const unauth = await fetch(`${base}/api/config?library=${id}`)
  assert.equal(unauth.status, 401)
  const pairPage = await (await fetch(`${base}/`)).text()
  assert.match(pairPage, /form|pairing|配对/i)

  const bad = await fetch(`${base}/api/pair`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
    body: 'code=WRONG',
  })
  assert.equal(bad.status, 401)

  const cookie = await pair(base, info.code)
  const config = await fetch(`${base}/api/config?library=${id}`, { headers: { cookie: `qua_lan_session=${cookie}` } })
  assert.equal(config.status, 200)
  assert.deepEqual(await config.json(), { ok: true, mode: 'lan', libraryId: id, name: 'LAN Test' })
  const index = await fetch(`${base}/?library=${id}`, { headers: { cookie: `qua_lan_session=${cookie}` } })
  assert.equal(index.status, 200)
  assert.match(await index.text(), /Qua LAN/)
  const assetJs = await fetch(`${base}/assets/app.js`, { headers: { cookie: `qua_lan_session=${cookie}` } })
  assert.equal(assetJs.status, 200)
  assert.equal(assetJs.headers.get('content-type')?.startsWith('text/javascript'), true)
  const assetBytes = await fetch(`${base}/l/${id}/asset/${'a'.repeat(64)}`, { headers: { cookie: `qua_lan_session=${cookie}` } })
  assert.equal(assetBytes.status, 200)
  assert.deepEqual([...new Uint8Array(await assetBytes.arrayBuffer())], [1, 2, 3, 4])
  const unknownLib = await fetch(`${base}/?library=unknown`, { headers: { cookie: `qua_lan_session=${cookie}` } })
  assert.equal(unknownLib.status, 404)

  const upload = await fetch(`${base}/l/${id}/asset`, {
    method: 'POST',
    headers: {
      cookie: `qua_lan_session=${cookie}`,
      origin: base,
      'x-qua-mime': 'application/octet-stream',
    },
    body: new Uint8Array([5, 6, 7]),
  })
  assert.equal(upload.status, 200)
  const uploaded = (await upload.json()) as { status?: string; meta?: { hash?: string; size?: number } }
  assert.equal(uploaded.status, 'ok')
  assert.equal(typeof uploaded.meta?.hash, 'string')
  const fetched = await fetch(`${base}/l/${id}/asset/${uploaded.meta!.hash}`, {
    headers: { cookie: `qua_lan_session=${cookie}` },
  })
  assert.equal(fetched.status, 200)
  assert.deepEqual([...new Uint8Array(await fetched.arrayBuffer())], [5, 6, 7])
})

test('LAN gateway: 同一 KernelClient 协议走 HTTP，值类型与订阅事件都通', async (t) => {
  const { base, info, id } = await fixture(t)
  const cookie = await pair(base, info.code)
  const pingPayload = {
    hello: '世界',
    map: new Map<unknown, unknown>([['k', new Set([1, 2])]]),
    bytes: new Uint8Array([7, 8]),
  }
  const ping = await postKernel(base, cookie, id, { id: 'p1', op: 'ping', payload: pingPayload })
  assert.equal(ping.ok, true)
  assert.equal(ping.result.hello, '世界')
  assert.ok(ping.result.map instanceof Map)
  assert.ok(ping.result.map.get('k') instanceof Set)
  assert.ok(ping.result.bytes instanceof Uint8Array)
  assert.deepEqual([...ping.result.bytes], [7, 8])

  const shutdown = await postKernel(base, cookie, id, { id: 'p2', op: 'shutdown' })
  assert.equal(shutdown.ok, false)

  const subscribed = await postKernel(base, cookie, id, { id: 'p3', op: 'subscribe' })
  assert.equal(subscribed.ok, true)

  const controller = new AbortController()
  const eventsRes = await fetch(`${base}/api/events?library=${id}`, {
    headers: { cookie: `qua_lan_session=${cookie}` },
    signal: controller.signal,
  })
  assert.equal(eventsRes.status, 200)
  assert.equal(eventsRes.headers.get('content-type')?.startsWith('text/event-stream'), true)
  const reader = eventsRes.body!.getReader()
  const decoder = new TextDecoder()
  let sseText = ''
  const reading = (async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      sseText += decoder.decode(value, { stream: true })
      if (sseText.includes('"event":"invalidate"')) break
    }
  })()
  const set = await postKernel(base, cookie, id, {
    id: 'p4',
    op: 'call',
    method: 'settings/set',
    args: ['lan-test', 'v'],
  })
  assert.equal(set.ok, true)
  await Promise.race([reading, new Promise((_, reject) => setTimeout(() => reject(new Error('SSE timeout')), 3000))])
  controller.abort()
  assert.match(sseText, /"topics":\["settings"\]/)

  const infoRead = await postKernel(base, cookie, id, { id: 'p5', op: 'call', method: 'libraryInfo', args: [] })
  assert.equal(infoRead.result.status, 'ok')
  assert.equal(infoRead.result.id, id)
})
