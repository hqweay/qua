import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import ts from 'typescript'
import { MANIFEST_FILE, REGISTRY_VERSION, serializeManifest } from '../src/core/identity/library.ts'
import { saveRegistry, type RegistryIo } from '../electron/library/registry.ts'

const electronStub = `
export class BrowserWindow {}
export class MessageChannelMain {}
export const app = {}
export const clipboard = {}
export const contextBridge = {}
export const dialog = {}
export const globalShortcut = {}
globalThis.__quaIpcListeners = new Map()
export const ipcMain = {
  on(channel, listener) { globalThis.__quaIpcListeners.set(channel, listener) },
  handle() {},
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
  const starts: ReturnType<typeof deferred<{ ok: true; restoreErrors: [] } | { ok: false; error: string }>>[] = []
  return {
    calls,
    starts,
    start(init: { id: string }) {
      calls.push(init.id)
      const pending = deferred<{ ok: true; restoreErrors: [] } | { ok: false; error: string }>()
      starts.push(pending)
      return pending.promise
    },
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
