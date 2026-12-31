import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import ts from 'typescript'
import { MANIFEST_FILE, REGISTRY_VERSION, serializeManifest } from '../src/core/identity/library.ts'
import { saveRegistry, type RegistryIo } from '../electron/library/registry.ts'

const electronStub = `
globalThis.__quaIpcListeners = new Map()
globalThis.__quaBrowserWindows = []
export class BrowserWindow {
  static getAllWindows() { return globalThis.__quaBrowserWindows }
}
export class MessageChannelMain {}
export const app = {}
export const clipboard = {}
export const contextBridge = {}
export const dialog = { showMessageBox: async () => ({ response: 0 }) }
export const globalShortcut = {}
export const ipcMain = {
  on(channel, listener) {
    const listeners = globalThis.__quaIpcListeners.get(channel) ?? []
    listeners.push(listener)
    globalThis.__quaIpcListeners.set(channel, listeners)
  },
  removeListener(channel, listener) {
    globalThis.__quaIpcListeners.set(channel, (globalThis.__quaIpcListeners.get(channel) ?? []).filter((item) => item !== listener))
  },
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
export const shell = { openPath: async () => '' }
export const utilityProcess = {}
export const webFrame = {}
export const webUtils = {}
`

Object.defineProperty(globalThis, '__dirname', { value: join(dirname(fileURLToPath(import.meta.url)), '..', 'electron', 'library') })
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { url: `data:text/javascript,${encodeURIComponent(electronStub)}`, shortCircuit: true }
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

type IpcListener = (event: { sender: { id: number } }, payload?: unknown) => void
type GlobalTestState = typeof globalThis & {
  __quaIpcListeners: Map<string, IpcListener[]>
  __quaBrowserWindows: FakeWindow[]
}
const globalState = globalThis as GlobalTestState

class FakeWebContents extends EventEmitter {
  readonly id: number
  readonly sent: Array<{ channel: string; args: unknown[] }> = []
  destroyed = false
  crashed = false
  throwOnSend = false

  constructor(id: number) {
    super()
    this.id = id
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.throwOnSend) throw new Error('send failed')
    this.sent.push({ channel, args })
  }

  isDestroyed(): boolean { return this.destroyed }
  isCrashed(): boolean { return this.crashed }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('destroyed')
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents: FakeWebContents
  destroyed = false
  minimized = false
  closeCalls = 0

  constructor(webContents: FakeWebContents) {
    super()
    this.webContents = webContents
  }

  isDestroyed(): boolean { return this.destroyed }
  isMinimized(): boolean { return this.minimized }
  restore(): void { this.minimized = false }
  show(): void {}
  focus(): void {}

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    // Windows can synchronously request app quit before webContents emits destroyed.
    this.emit('closed')
    this.webContents.destroy()
  }

  close(): void {
    this.closeCalls++
    if (this.destroyed) return
    let prevented = false
    this.emit('close', { preventDefault: () => { prevented = true } })
    if (!prevented) this.destroy()
  }
}

let nextContentsId = 100

function emitIpc(channel: string, senderId: number, payload?: unknown): void {
  const event = { sender: { id: senderId } }
  for (const listener of [...(globalState.__quaIpcListeners.get(channel) ?? [])]) listener(event, payload)
}

function flushRequests(win: FakeWindow): number[] {
  return win.webContents.sent
    .filter((message) => message.channel === 'qua:flush')
    .map((message) => message.args[0] as number)
}

function ack(win: FakeWindow, requestId: number, ok: boolean): void {
  emitIpc('qua:flush/ack', win.webContents.id, { requestId, ok })
}

function fixture(ids: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'qua-library-close-'))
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
  globalState.__quaIpcListeners = new Map()
  globalState.__quaBrowserWindows = []

  const kernel = {
    quitCalls: 0,
    start: async () => ({ ok: true as const, restoreErrors: [] as [] }),
    quitAll: async () => { kernel.quitCalls++ },
  }
  const boundsWrites: number[] = []
  const manager = new LibraryManager({
    io,
    kernel: kernel as never,
    userDataDir: root,
    readBounds: () => ({ width: 900, height: 700 }),
    writeBounds: (win) => { boundsWrites.push(win.webContents.id) },
    createWindow: () => {
      const win = new FakeWindow(new FakeWebContents(nextContentsId++))
      globalState.__quaBrowserWindows.push(win)
      return win as never
    },
  })
  const open = async (id: string): Promise<FakeWindow> => {
    const result = await manager.open(id)
    assert.equal(result.status, 'ok')
    if (result.status !== 'ok') throw new Error('fixture open failed')
    return result.window as unknown as FakeWindow
  }
  const ready = (win: FakeWindow): void => emitIpc('qua:flush/ready', win.webContents.id)
  return { root, manager, kernel, boundsWrites, open, ready }
}

const ids = ['a'.repeat(32), 'b'.repeat(32)] as const

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

test('last-window quit is blocked before the flush ack but succeeds synchronously on closed before webContents destruction', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const win = await f.open(ids[0])
  f.ready(win)
  let quit: Promise<boolean> | undefined
  win.once('closed', () => {
    assert.equal(win.webContents.isDestroyed(), false)
    quit = f.manager.quitAll()
  })
  win.close()
  assert.equal(await f.manager.quitAll(), false)
  assert.equal(f.kernel.quitCalls, 0)
  ack(win, flushRequests(win)[0]!, true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(await quit, true)
  assert.equal(f.kernel.quitCalls, 1)
})

test('close false ack leaves the same window retryable and a repeated close does not bypass the pending ack', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const win = await f.open(ids[0])
  f.ready(win)

  win.close()
  const [firstRequest] = flushRequests(win)
  assert.equal(typeof firstRequest, 'number', 'closing a ready library window starts one flush attempt')
  win.close()
  assert.equal(win.closeCalls, 2)
  assert.deepEqual(flushRequests(win), [firstRequest], 'a concurrent second close cannot start another path around the pending ack')
  assert.equal(win.isDestroyed(), false)

  ack(win, firstRequest!, false)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.isDestroyed(), false, 'failed save leaves the window alive')
  assert.deepEqual(f.boundsWrites, [], 'blocked close does not persist bounds or destroy the window')

  win.close()
  const requests = flushRequests(win)
  assert.equal(requests.length, 2, 'after the failed attempt settles, the user can retry')
  ack(win, requests[1]!, true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.isDestroyed(), true, 'only a successful retry closes the window')
  assert.deepEqual(f.boundsWrites, [win.webContents.id])
})

test('opening the same library during close waits for the decision and never returns a window that is about to die', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const existing = await f.open(ids[0])
  f.ready(existing)

  existing.close()
  const [requestId] = flushRequests(existing)
  assert.equal(typeof requestId, 'number')
  let settled = false
  const reopening = f.manager.open(ids[0]).then((result) => {
    settled = true
    return result
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(settled, false, 'open must wait for the in-flight flush decision')
  const secondReopening = f.manager.open(ids[0])
  ack(existing, requestId!, true)

  const [opened, secondOpened] = await Promise.all([reopening, secondReopening])
  assert.equal(existing.isDestroyed(), true, 'the acknowledged close destroys the old window')
  assert.equal(opened.status, 'ok')
  if (opened.status !== 'ok') return
  assert.notEqual(opened.window, existing, 'open waits for close, then returns a replacement window')
  assert.equal(secondOpened.status, 'ok')
  if (secondOpened.status !== 'ok') return
  assert.equal(secondOpened.window, opened.window, 'concurrent opens share the single replacement window')
  assert.equal((opened.window as unknown as FakeWindow).isDestroyed(), false)
})

test('opening the same library during a failed close focuses the still-live window', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const existing = await f.open(ids[0])
  f.ready(existing)

  existing.close()
  const [requestId] = flushRequests(existing)
  assert.equal(typeof requestId, 'number')
  const reopening = f.manager.open(ids[0])
  ack(existing, requestId!, false)

  const opened = await reopening
  assert.equal(opened.status, 'ok')
  if (opened.status !== 'ok') return
  assert.equal(opened.window, existing, 'failed flush leaves the original window as the open result')
  assert.equal(existing.isDestroyed(), false)
})

test('timeout and late ack do not close the window or satisfy a later retry', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const win = await f.open(ids[0])
  f.ready(win)
  t.mock.timers.enable({ apis: ['setTimeout'] })

  win.close()
  const [timedOutRequest] = flushRequests(win)
  assert.equal(typeof timedOutRequest, 'number')
  t.mock.timers.tick(3000)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.isDestroyed(), false, 'missing ack times out without destroying the window')
  assert.deepEqual(f.boundsWrites, [])

  ack(win, timedOutRequest!, true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.isDestroyed(), false, 'a late ack for a timed-out request is ignored')
  win.close()
  const requests = flushRequests(win)
  assert.equal(requests.length, 2)
  assert.notEqual(requests[1], timedOutRequest, 'retry has a fresh request id')
  ack(win, timedOutRequest!, true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.isDestroyed(), false, 'old request id cannot satisfy the retry')
  ack(win, requests[1]!, true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.isDestroyed(), true)
})

test('quitAll with two libraries is all-or-nothing; success closes libraries, normal-closes non-library windows, then quits kernel', async (t) => {
  const f = fixture(ids)
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const [a, b] = await Promise.all([f.open(ids[0]), f.open(ids[1])])
  f.ready(a)
  f.ready(b)
  const nonLibrary = new FakeWindow(new FakeWebContents(nextContentsId++))
  globalState.__quaBrowserWindows.push(nonLibrary)
  emitIpc('qua:flush/ready', nonLibrary.webContents.id)

  const failedQuit = f.manager.quitAll()
  const aRequest = flushRequests(a)[0]!
  const bRequest = flushRequests(b)[0]!
  assert.ok(aRequest !== undefined && bRequest !== undefined)
  assert.equal(nonLibrary.webContents.sent.length, 0, 'unregistered non-library sender cannot start a flush')
  ack(a, aRequest, true)
  ack(b, bRequest, false)
  assert.equal(await failedQuit, false)
  assert.equal(a.isDestroyed(), false)
  assert.equal(b.isDestroyed(), false)
  assert.equal(nonLibrary.isDestroyed(), false, 'partial failure leaves all windows untouched')
  assert.deepEqual(f.boundsWrites, [])
  assert.equal(f.kernel.quitCalls, 0, 'kernel remains alive after any library refuses flush')

  const successfulQuit = f.manager.quitAll()
  const aRetry = flushRequests(a)[1]!
  const bRetry = flushRequests(b)[1]!
  ack(a, aRetry, true)
  ack(b, bRetry, true)
  assert.equal(await successfulQuit, true)
  assert.equal(a.isDestroyed(), true)
  assert.equal(b.isDestroyed(), true)
  assert.equal(nonLibrary.isDestroyed(), true, 'non-library window follows its ordinary close path')
  assert.deepEqual(f.boundsWrites, [a.webContents.id, b.webContents.id].sort((x, y) => x - y))
  assert.equal(f.kernel.quitCalls, 1, 'kernel quits only after every ready library has acknowledged')
})

test('prepareQuit preflights only bound ready senders and never destroys windows', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const library = await f.open(ids[0])
  const unregistered = new FakeWindow(new FakeWebContents(nextContentsId++))
  globalState.__quaBrowserWindows.push(unregistered)
  f.ready(library)
  emitIpc('qua:flush/ready', unregistered.webContents.id)

  const preflight = f.manager.prepareQuit()
  const [requestId] = flushRequests(library)
  assert.equal(typeof requestId, 'number')
  assert.equal(unregistered.webContents.sent.length, 0, 'an unregistered sender cannot request a flush')
  ack(library, requestId!, false)

  assert.equal(await preflight, false, 'a failed bound sender makes preflight refuse quit')
  assert.equal(library.isDestroyed(), false)
  assert.equal(unregistered.isDestroyed(), false)
  assert.deepEqual(f.boundsWrites, [])
  assert.equal(f.kernel.quitCalls, 0)
})

test('not-ready windows are treated as having no renderer flush; destroyed sender resolves the pending close', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const win = await f.open(ids[0])

  win.close()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(win.webContents.sent.length, 0, 'no flush message is sent before renderer readiness')
  assert.equal(win.isDestroyed(), true, 'not-ready close does not wait for an impossible ack')

  const second = await f.open(ids[0])
  f.ready(second)
  second.close()
  assert.equal(flushRequests(second).length, 1)
  second.webContents.destroy()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(second.isDestroyed(), true, 'destroyed sender resolves the pending attempt without hanging')
})

test('quit refuses while open is already starting and the refused quit can be retried after open settles', async (t) => {
  const f = fixture([ids[0]])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const start = deferred<{ ok: true; restoreErrors: [] }>()
  Object.assign(f.kernel, { start: () => start.promise })

  const opening = f.manager.open(ids[0])
  const firstQuit = await f.manager.quitAll()
  assert.equal(firstQuit, false, 'quit cannot pass an in-flight startHost that can create a window after its snapshot')
  assert.equal(f.kernel.quitCalls, 0)

  start.resolve({ ok: true, restoreErrors: [] })
  const opened = await opening
  assert.equal(opened.status, 'ok')
  if (opened.status !== 'ok') return
  const win = opened.window as unknown as FakeWindow
  f.ready(win)
  const retry = f.manager.quitAll()
  const [requestId] = flushRequests(win)
  assert.equal(typeof requestId, 'number')
  ack(win, requestId!, true)
  assert.equal(await retry, true, 'a refused quit leaves the manager available for a later successful quit')
  assert.equal(win.isDestroyed(), true)
  assert.equal(f.kernel.quitCalls, 1)
})

test('quit preflight includes kernel starts from create and a refused exit lets create finish normally', async (t) => {
  const f = fixture([])
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const start = deferred<{ ok: true; restoreErrors: [] }>()
  let starting = true
  Object.assign(f.kernel, { start: () => start.promise })
  Object.defineProperty(f.kernel, 'pendingStarts', { get: () => starting ? 1 : 0 })

  const creating = f.manager.create(ids[0], 'created during startup')
  const refusedQuit = await f.manager.quitAll()
  assert.equal(refusedQuit, false, 'kernel start registry keeps exit from missing an unregistered create')
  assert.equal(f.kernel.quitCalls, 0)

  starting = false
  start.resolve({ ok: true, restoreErrors: [] })
  const created = await creating
  assert.equal(created.status, 'ok')
  if (created.status !== 'ok') return
  const win = created.window as unknown as FakeWindow
  f.ready(win)
  const retry = f.manager.quitAll()
  const [requestId] = flushRequests(win)
  assert.equal(typeof requestId, 'number')
  ack(win, requestId!, true)
  assert.equal(await retry, true)
  assert.equal(win.isDestroyed(), true)
  assert.equal(f.kernel.quitCalls, 1)
})

test('a new open during the initial flush is refused, and a failed quit does not leave open blocked', async (t) => {
  const f = fixture(ids)
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const existing = await f.open(ids[0])
  f.ready(existing)

  const quitting = f.manager.quitAll()
  const [requestId] = flushRequests(existing)
  const attemptedOpen = await f.manager.open(ids[1])
  ack(existing, requestId!, false)
  assert.equal(await quitting, false)
  assert.equal(attemptedOpen.status, 'failed', 'open is refused while quit is pending')
  assert.equal(existing.isDestroyed(), false)
  assert.equal(f.kernel.quitCalls, 0)

  const reopened = await f.manager.open(ids[1])
  assert.equal(reopened.status, 'ok', 'after quit refusal, a normal open is allowed')
})

test('a new open during non-library close wait cannot escape the quit window set', async (t) => {
  const f = fixture(ids)
  t.after(() => rmSync(f.root, { recursive: true, force: true }))
  const existing = await f.open(ids[0])
  f.ready(existing)
  const closeStarted = deferred<void>()
  const nonLibrary = new FakeWindow(new FakeWebContents(nextContentsId++))
  nonLibrary.close = () => {
    nonLibrary.closeCalls++
    closeStarted.resolve()
  }
  globalState.__quaBrowserWindows.push(nonLibrary)

  const quitting = f.manager.quitAll()
  const [requestId] = flushRequests(existing)
  ack(existing, requestId!, true)
  await closeStarted.promise

  const attemptedOpen = await f.manager.open(ids[1])
  nonLibrary.destroy()
  assert.equal(await quitting, true)
  assert.equal(attemptedOpen.status, 'failed', 'open is refused until the close sequence finishes')
  assert.equal(f.kernel.quitCalls, 1)
  assert.deepEqual(f.boundsWrites, [existing.webContents.id])
})
