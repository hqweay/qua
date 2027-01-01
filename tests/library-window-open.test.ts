import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'
import { registerHooks } from 'node:module'
import ts from 'typescript'
import { HELP_LIBRARY_ID, MANIFEST_FILE, REGISTRY_VERSION, serializeManifest } from '../src/core/identity/library.ts'
import { libraryDir, loadRegistry, saveRegistry, type RegistryIo } from '../electron/library/registry.ts'

const electronStub = `
export class BrowserWindow { static getAllWindows() { return [] } }
export class MessageChannelMain {}
export const app = {}
export const clipboard = {}
export const contextBridge = {}
export const dialog = {}
export const globalShortcut = {}
globalThis.__quaIpcListeners = new Map()
globalThis.__quaIpcHandlers = new Map()
export const ipcMain = {
  on(channel, listener) { globalThis.__quaIpcListeners.set(channel, listener) },
  handle(channel, listener) { globalThis.__quaIpcHandlers.set(channel, listener) },
  removeHandler() {},
}
export const ipcRenderer = {}
export const nativeImage = {}
export const net = {}
export const protocol = {}
export const safeStorage = {}
export const screen = {}
export const session = {}
export const shell = {}
export const utilityProcess = {}
export const webFrame = {}
export const webUtils = {}
`
Object.defineProperty(globalThis, '__dirname', { value: join(dirname(fileURLToPath(import.meta.url)), '..', 'electron', 'library') })
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { url: `data:text/javascript,${encodeURIComponent(electronStub)}`, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context)
    if (!url.endsWith('.ts') || loaded.source === undefined) return loaded
    return {
      format: 'module',
      source: ts.transpileModule(String(loaded.source), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      shortCircuit: true,
    }
  },
})
const { LibraryManager } = await import('../electron/library/windows.ts')

type GlobalTestState = typeof globalThis & {
  __quaIpcHandlers: Map<string, (...args: unknown[]) => unknown>
}
const globalState = globalThis as GlobalTestState

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function fixture(ids: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'qua-library-open-'))
  const reposDir = join(root, 'repos')
  mkdirSync(reposDir)
  const libraries = ids.map((id) => {
    const dir = join(reposDir, id)
    mkdirSync(dir)
    writeFileSync(join(dir, MANIFEST_FILE), serializeManifest(id))
    return { id, name: id, path: dir }
  })
  const io: RegistryIo = { file: join(root, 'app.json'), reposDir }
  saveRegistry(io, { version: REGISTRY_VERSION, deviceId: 'd'.repeat(32), libraries })
  return { root, io }
}

function fakeKernel() {
  const calls: string[] = []
  const shutdownCalls: string[] = []
  const starts: ReturnType<typeof deferred<{ ok: true; restoreErrors: [] } | { ok: false; error: string }>>[] = []
  return {
    calls,
    shutdownCalls,
    starts,
    start(init: { id: string }) {
      calls.push(init.id)
      const pending = deferred<{ ok: true; restoreErrors: [] } | { ok: false; error: string }>()
      starts.push(pending)
      return pending.promise
    },
    async shutdown(id: string) { shutdownCalls.push(id) },
  }
}

function makeManager(io: RegistryIo, kernel: ReturnType<typeof fakeKernel>) {
  let nextWebContentsId = 1
  const created: Array<{ id: string; blockId?: string; sent: unknown[][]; focuses: number }> = []
  let manager: InstanceType<typeof LibraryManager>
  manager = new LibraryManager({
    io,
    kernel: kernel as never,
    userDataDir: tmpdir(),
    readBounds: () => ({ width: 900, height: 700 }),
    writeBounds: () => {},
    createWindow(id, _title, blockId) {
      const sent: unknown[][] = []
      const row = { id, ...(blockId ? { blockId } : {}), sent, focuses: 0 }
      const wcId = nextWebContentsId++
      const win = {
        webContents: {
          id: wcId,
          send: (...args: unknown[]) => sent.push(args),
          on: () => {},
        },
        isDestroyed: () => false,
        isMinimized: () => false,
        restore: () => {},
        show: () => {},
        focus: () => { row.focuses++ },
        on: () => {},
      }
      created.push(row)
      return win as never
    },
  })
  return { manager, created }
}

const ids = ['a'.repeat(32), 'b'.repeat(32)] as const

function syncWindows(io: RegistryIo, call: (id: string, method: string, args: unknown[]) => Promise<unknown>) {
  const { manager } = makeManager(io, Object.assign(fakeKernel(), { call, async quitAll() {} }))
  for (const id of [1, 2]) manager.bindClient({ webContents: { id, on() {} }, on() {} } as never, ids[0])
  manager.installIpc()
  const invoke = globalState.__quaIpcHandlers.get('qua:sync/assets')!
  const sync = (id: number) => invoke({ sender: { id } }, []) as Promise<{ ok: boolean; downloaded?: number; error?: string }>
  return { manager, sync }
}

async function syncFolder(t: TestContext, root: string) {
  const { SyncService } = await import('../electron/sync/service.ts')
  const { FolderStore } = await import('../electron/sync/folder-store.ts')
  const { initCrypto, newRootKey } = await import('../electron/sync/envelope.ts')
  await initCrypto()
  const key = newRootKey()
  const remote = new FolderStore(root)
  t.mock.method(SyncService.prototype, 'tryKeychainUnlock', function (this: InstanceType<typeof SyncService>) {
    Object.assign(this, { rootKey: key })
    return true
  })
  t.mock.method(SyncService.prototype, 'currentStore', () => remote)
  return remote
}

async function attachmentWindows(t: TestContext) {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const remote = await syncFolder(t, root)
  const bytes = Buffer.from('shared attachment')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const meta = { hash, mime: 'application/octet-stream', size: bytes.length, createdAt: 1 }
  const path = join(root, 'local')
  writeFileSync(path, bytes)
  let present = true
  let settings = 0
  const connect = (referenced = [hash]) => syncWindows(io, async (_id, method, args) => {
    switch (method) {
      case 'settings/all': settings++; return { status: 'ok', values: {} }
      case 'syncHasBookkeeping': return { ok: true, value: false }
      case 'settings/set': return { ok: true }
      case 'syncAssetIndex': return { status: 'ok', rows: present ? [meta] : [], referenced }
      case 'assetLocateMany': return { status: 'ok', paths: { [hash]: path } }
      case 'assetPutByHash':
        assert.deepEqual(Buffer.from(args[1] as Uint8Array), bytes)
        present = true
        return { ok: true, meta }
      default: throw new Error(method)
    }
  })
  const uploaded = async () => {
    assert.equal((await connect().sync(1)).ok, true)
    settings = 0
    present = false
  }
  return { remote, hash, connect, uploaded, settings: () => settings }
}

test('两窗并发首次同步共用同库服务，只读取一次设置、只下载一份原件', async t => {
  const { remote, hash, connect, uploaded, settings } = await attachmentWindows(t)
  await uploaded()
  const { sync } = connect()
  const reads = t.mock.method(remote, 'get')
  const results = await Promise.all([sync(1), sync(2)])
  assert.deepEqual(results.map(r => r.downloaded), [1, 0])
  assert.equal(reads.mock.calls.filter(c => c.arguments[0] === `assets/${hash}`).length, 1)
  assert.equal(settings(), 1)
})

for (const close of ['remove', 'quit'] as const) {
  for (const pause of ['list', 'put', 'get'] as const) {
    test(`${close} 发生在 ${pause} 途中，已发请求可完成，但不能继续读写旧远端或虚报成功`, async t => {
      const { remote, hash, connect, uploaded } = await attachmentWindows(t)
      if (pause === 'get') await uploaded()
      const { sync, manager } = connect([hash, 'c'.repeat(64)])
      const started = deferred<void>()
      const resume = deferred<void>()
      const calls: string[] = []
      const record = async (method: string) => {
        calls.push(method)
        if (method !== pause) return
        started.resolve()
        await resume.promise
      }
      const list = remote.list.bind(remote)
      const put = remote.put.bind(remote)
      const get = remote.get.bind(remote)
      t.mock.method(remote, 'list', async (prefix: string) => { await record('list'); return list(prefix) })
      t.mock.method(remote, 'put', async (name: string, bytes: Uint8Array) => { await record('put'); return put(name, bytes) })
      t.mock.method(remote, 'get', async (name: string) => { await record('get'); return get(name) })
      const first = sync(1)
      await started.promise
      if (close === 'remove') assert.deepEqual(await manager.remove(ids[0]), { status: 'ok' })
      else assert.equal(await manager.quitAll(), true)
      const before = [...calls]
      resume.resolve()
      const result = await first
      assert.deepEqual(calls, before)
      assert.deepEqual(result, { ok: false, error: 'no-library' })
      assert.equal(!!await get(`assets/${hash}`), pause === 'get')
    })
  }
}

test('旧待办的写入回执迟到，新一轮 LIST 失败后仍要写回新待办', async t => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const remote = await syncFolder(t, root)
  const writing = deferred<void>()
  const ack = deferred<void>()
  const listing = deferred<void>()
  const fail = deferred<void>()
  let referenced = [ids[0].repeat(2)]
  const writes: string[] = []
  const { sync } = syncWindows(io, async (_id, method, args) => {
    if (method === 'settings/all') return { status: 'ok', values: {} }
    if (method === 'syncAssetIndex') return { status: 'ok', rows: [], referenced }
    if (method === 'settings/set') {
      writes.push(String(args[1]))
      writing.resolve()
      await ack.promise
    }
    return { ok: true }
  })
  const first = sync(1)
  await writing.promise
  t.mock.method(remote, 'list', async () => {
    listing.resolve()
    await fail.promise
    throw new Error('offline')
  })
  referenced = [ids[1].repeat(2)]
  const second = sync(2)
  await listing.promise
  ack.resolve()
  assert.equal((await first).ok, true)
  fail.resolve()
  assert.deepEqual(await second, { ok: false, error: 'offline' })
  assert.deepEqual(writes, ids.map(id => JSON.stringify([id.repeat(2)])))
})

test('库移除时尚未返回的设置不能复活旧同步服务，初始化失败也不缓存', async t => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const settings = deferred<{ status: 'ok'; values: Record<string, string> }>()
  let reads = 0
  const { manager, sync } = syncWindows(io, async (_id, method) => {
    if (method === 'settings/all') return ++reads === 1 ? { status: 'no-library' } : settings.promise
    return { ok: true, value: false }
  })
  const unavailable = { ok: false, error: 'no-library' }
  assert.deepEqual(await sync(1), unavailable)
  const waiting = sync(2)
  assert.equal(reads, 2)
  assert.deepEqual(await manager.remove(ids[0]), { status: 'ok' })
  settings.resolve({ status: 'ok', values: {} })
  assert.deepEqual(await waiting, unavailable)
  assert.deepEqual(await sync(1), unavailable)
})

for (const close of ['remove', 'quit'] as const) {
  test(`${close} 后等索引和仍排队的请求都不能继续访问宿主、远端或写回旧设置`, async t => {
    const { root, io } = fixture([ids[0]])
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const remote = await syncFolder(t, root)
    const lists = t.mock.method(remote, 'list')
    const started = deferred<void>()
    const release = deferred<void>()
    const calls: string[] = []
    const { manager, sync } = syncWindows(io, async (_id, method) => {
      if (method === 'settings/all') return { status: 'ok', values: {} }
      if (method === 'syncHasBookkeeping') return { ok: true, value: false }
      calls.push(method)
      if (method === 'syncAssetIndex') {
        started.resolve()
        await release.promise
        return { status: 'ok', rows: [], referenced: [ids[0].repeat(2)] }
      }
      return { ok: true }
    })
    const first = sync(1)
    await started.promise
    const later = sync(2)
    await new Promise<void>(resolve => setImmediate(resolve))
    if (close === 'remove') assert.deepEqual(await manager.remove(ids[0]), { status: 'ok' })
    else assert.equal(await manager.quitAll(), true)
    release.resolve()
    const unavailable = { ok: false, error: 'no-library' }
    assert.deepEqual(await Promise.all([first, later]), [unavailable, unavailable])
    assert.deepEqual(calls, ['syncAssetIndex'])
    assert.equal(lists.mock.callCount(), 0)
  })
}

test('only an explicit example request creates the help id, even with a namesake and concurrent clicks', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)
  manager.rename(ids[0], 'Help')
  assert.equal((await manager.open(HELP_LIBRARY_ID, 'linked-block')).status, 'failed')
  assert.deepEqual(kernel.calls, [])
  const first = manager.openExample('Help')
  const second = manager.openExample('Help')
  assert.deepEqual(kernel.calls, [HELP_LIBRARY_ID])
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await first).status, 'ok')
  assert.equal((await second).status, 'ok')
  assert.equal(created.length, 1)
  assert.deepEqual(manager.registry.registry.libraries.map((l) => l.id), [ids[0], HELP_LIBRARY_ID])
})

test('examples reuse the renamed library and reopen its unique manifest after removal', async (t) => {
  const { root, io } = fixture([HELP_LIBRARY_ID])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager } = makeManager(io, kernel)
  manager.rename(HELP_LIBRARY_ID, 'My notes')
  const first = manager.openExample('Help')
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await first).status, 'ok')
  assert.equal(manager.registry.registry.libraries[0]!.name, 'My notes')

  const next = makeManager(io, kernel).manager
  assert.equal((await next.remove(HELP_LIBRARY_ID)).status, 'ok')
  const original = join(io.reposDir, 'moved')
  renameSync(join(io.reposDir, HELP_LIBRARY_ID), original)
  const reopened = next.openExample('Help')
  kernel.starts[1]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await reopened).status, 'ok')
  assert.equal(next.registry.registry.libraries[0]!.path, original)
  assert.equal(next.registry.registry.libraries[0]!.name, 'Help')
})

test('ambiguous unregistered example copies neither launch nor create a library', async (t) => {
  const { root, io } = fixture([])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ['one', 'two']) {
    const dir = join(io.reposDir, name)
    mkdirSync(dir)
    writeFileSync(join(dir, MANIFEST_FILE), serializeManifest(HELP_LIBRARY_ID))
  }
  const kernel = fakeKernel()
  const { manager } = makeManager(io, kernel)
  assert.equal((await manager.openExample('Help')).status, 'failed')
  assert.deepEqual(kernel.calls, [])
  assert.deepEqual(manager.registry.registry.libraries, [])
})

test('same-library overlapping opens share one window and route each block request', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)
  manager.installIpc()

  const first = manager.open(ids[0], 'block-first')
  const second = manager.open(ids[0], 'block-second')
  assert.deepEqual(kernel.calls, [ids[0]])
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  const [a, b] = await Promise.all([first, second])

  assert.equal(created.length, 1)
  assert.equal(created[0]!.blockId, 'block-first')
  assert.equal(a.status, 'ok')
  assert.equal(b.status, 'ok')
  if (a.status === 'ok' && b.status === 'ok') assert.equal(a.window, b.window)
  const ready = (globalThis as unknown as { __quaIpcListeners: Map<string, (e: unknown) => void> })
    .__quaIpcListeners.get('qua:deep-link-ready')!
  const wcId = 1
  ready({ sender: { id: wcId, send: (...args: unknown[]) => created[0]!.sent.push(args) } })
  assert.deepEqual(created[0]!.sent, [['qua:open-block', 'block-second']])

  const reused = await manager.open(ids[0], 'block-third')
  assert.equal(reused.status, 'ok')
  assert.equal(created.length, 1)
  assert.deepEqual(created[0]!.sent, [['qua:open-block', 'block-second'], ['qua:open-block', 'block-third']])
})

test('failed same-library open clears its in-flight entry for retry', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)

  const failedOpen = manager.open(ids[0])
  kernel.starts[0]!.resolve({ ok: false, error: 'start failed' })
  const failed = await failedOpen
  assert.equal(failed.status, 'failed')
  assert.equal(created.length, 0)

  const retriedOpen = manager.open(ids[0])
  assert.deepEqual(kernel.calls, [ids[0], ids[0]])
  kernel.starts[1]!.resolve({ ok: true, restoreErrors: [] })
  const retried = await retriedOpen
  assert.equal(retried.status, 'ok')
  assert.equal(created.length, 1)
})

test('different-library opens proceed independently', async (t) => {
  const { root, io } = fixture(ids)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)

  const aOpen = manager.open(ids[0])
  const bOpen = manager.open(ids[1])
  assert.deepEqual(kernel.calls, [ids[0], ids[1]])
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  kernel.starts[1]!.resolve({ ok: true, restoreErrors: [] })
  const [a, b] = await Promise.all([aOpen, bOpen])

  assert.equal(a.status, 'ok')
  assert.equal(b.status, 'ok')
  assert.equal(created.length, 2)
  assert.notEqual(created[0]!.id, created[1]!.id)
})

test('concurrent create with the same id rejects the duplicate and registers one window', async (t) => {
  const { root, io } = fixture([])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)
  manager.installIpc()

  const createLibrary = globalState.__quaIpcHandlers.get('qua:library/create')!
  type CreateReply = { status: 'ok' } | { status: 'failed'; failure: { reason: string } }
  const first = createLibrary({}, ids[0], 'first name', undefined) as Promise<CreateReply>
  const duplicate = createLibrary({}, ids[0], 'second name', undefined) as Promise<CreateReply>
  for (const pending of kernel.starts) pending.resolve({ ok: true, restoreErrors: [] })
  const [firstResult, duplicateResult] = await Promise.all([first, duplicate])

  assert.equal(firstResult.status, 'ok')
  assert.equal(duplicateResult.status, 'failed', 'one id cannot create a second host/window')
  if (duplicateResult.status === 'failed') assert.equal(duplicateResult.failure.reason, 'identity-conflict')
  assert.equal(kernel.calls.length, 1)
  assert.equal(created.length, 1)
  assert.deepEqual(manager.registry.registry.libraries.map(({ id, name }) => ({ id, name })), [{ id: ids[0], name: 'first name' }])
})

test('create refuses a registered id without changing its path or host', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)
  const originalPath = libraryDir(io, manager.registry.registry.libraries[0]!)

  const creating = manager.create(ids[0], 'replacement name')
  for (const pending of kernel.starts) pending.resolve({ ok: true, restoreErrors: [] })
  const result = await creating

  assert.equal(result.status, 'failed')
  if (result.status === 'failed') assert.equal(result.failure.reason, 'identity-conflict')
  assert.deepEqual(kernel.calls, [], 'existing identities are rejected before KernelRegistry.start')
  assert.equal(created.length, 0)
  assert.equal(libraryDir(io, manager.registry.registry.libraries[0]!), originalPath, 'duplicate create leaves the registry path intact')
})

test('a create whose registry write fails shuts down the unregistered host before retry', async (t) => {
  const { root, io } = fixture([])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const starts: Array<{ id: string; dir: string; resolve: (value: { ok: true; restoreErrors: [] } | { ok: false; error: string }) => void }> = []
  const hostDirs = new Map<string, string>()
  const shutdownCalls: string[] = []
  const kernel = {
    start(init: { id: string; dir: string }) {
      const existing = hostDirs.get(init.id)
      if (existing) return Promise.resolve({ ok: true as const, restoreErrors: [] as [] })
      const pending = deferred<{ ok: true; restoreErrors: [] } | { ok: false; error: string }>()
      starts.push({ id: init.id, dir: init.dir, resolve: (value) => {
        if (value.ok) {
          mkdirSync(init.dir, { recursive: true })
          writeFileSync(join(init.dir, MANIFEST_FILE), serializeManifest(init.id))
          hostDirs.set(init.id, init.dir)
        }
        pending.resolve(value)
      } })
      return pending.promise
    },
    async shutdown(id: string) {
      shutdownCalls.push(id)
      hostDirs.delete(id)
      rmSync(`${io.file}.tmp-${process.pid}`, { recursive: true, force: true })
    },
  }
  const { manager } = makeManager(io, kernel as never)
  const temporaryPath = `${io.file}.tmp-${process.pid}`

  const creating = manager.create(ids[0], 'recoverable')
  assert.equal(starts.length, 1)
  mkdirSync(temporaryPath)
  starts[0]!.resolve({ ok: true, restoreErrors: [] })
  const first = await creating

  assert.equal(first.status, 'failed', 'registry persistence failure is reported as a create failure')
  assert.deepEqual(shutdownCalls, [ids[0]], 'the host is released when its identity was not persisted')
  assert.deepEqual(loadRegistry(io).registry.libraries, [])
  const retry = manager.create(ids[0], 'recoverable')
  assert.equal(starts.length, 2, 'retry starts a host for the retry path instead of reusing the failed attempt')
  starts[1]!.resolve({ ok: true, restoreErrors: [] })
  const retried = await retry
  assert.equal(retried.status, 'ok', retried.status === 'failed' ? JSON.stringify(retried.failure) : '')
  assert.equal(hostDirs.get(ids[0]), libraryDir(io, manager.registry.registry.libraries[0]!))
})

test('openAt still moves a missing registered directory under the same library id', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const originalPath = libraryDir(io, loadRegistry(io).registry.libraries[0]!)
  const movedPath = join(root, 'moved-library')
  renameSync(originalPath, movedPath)
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)

  const opening = manager.openAt(movedPath)
  assert.deepEqual(kernel.calls, [ids[0]])
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  const result = await opening

  assert.equal(result.status, 'ok')
  assert.equal(libraryDir(io, manager.registry.registry.libraries[0]!), movedPath)
  assert.equal(created.length, 1)
})

test('concurrent creates with different ids merge against the current registry', async (t) => {
  const { root, io } = fixture([])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager } = makeManager(io, kernel)

  const first = manager.create(ids[0], 'first')
  const second = manager.create(ids[1], 'second')
  kernel.starts[1]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await second).status, 'ok')
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await first).status, 'ok')

  assert.deepEqual(manager.registry.registry.libraries.map((entry) => entry.id).sort(), [...ids].sort())
})

test('an open completing after another create preserves the newly registered id', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager } = makeManager(io, kernel)

  const opening = manager.open(ids[0])
  const creating = manager.create(ids[1], 'new library')
  kernel.starts[1]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await creating).status, 'ok')
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await opening).status, 'ok')

  assert.deepEqual(manager.registry.registry.libraries.map((entry) => entry.id).sort(), [...ids].sort())
})

test('an in-flight open cannot resurrect an id removed before host start completes', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)

  const opening = manager.open(ids[0])
  assert.equal((await manager.remove(ids[0])).status, 'ok')
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  const result = await opening

  assert.equal(result.status, 'failed', 'the loaded registry snapshot is stale after remove')
  assert.deepEqual(manager.registry.registry.libraries, [])
  assert.deepEqual(kernel.shutdownCalls, [ids[0], ids[0]], 'late-start host is shut down after remove already ran')
  assert.equal(created.length, 0)
})

test('an in-flight open does not restore the old path after openAt migrates a missing directory', async (t) => {
  const { root, io } = fixture([ids[0]])
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const originalPath = libraryDir(io, loadRegistry(io).registry.libraries[0]!)
  const kernel = fakeKernel()
  const { manager, created } = makeManager(io, kernel)

  const opening = manager.open(ids[0])
  const movedPath = join(root, 'moved-during-open')
  renameSync(originalPath, movedPath)
  const movingOpen = manager.openAt(movedPath)
  assert.equal(kernel.starts.length, 1, 'openAt coalesces with the original in-flight open')
  kernel.starts[0]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await opening).status, 'failed', 'old host path is rejected after registry path changes')
  assert.equal((await movingOpen).status, 'failed')
  assert.equal(libraryDir(io, manager.registry.registry.libraries[0]!), movedPath)
  assert.deepEqual(kernel.shutdownCalls, [ids[0]])
  assert.equal(created.length, 0)

  const retry = manager.openAt(movedPath)
  kernel.starts[1]!.resolve({ ok: true, restoreErrors: [] })
  assert.equal((await retry).status, 'ok', 'the moved library remains openable on retry')
  assert.equal(libraryDir(io, manager.registry.registry.libraries[0]!), movedPath)
})
