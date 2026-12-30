import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import type { HostInit } from '../src/kernel/host.ts'

const stub = 'data:text/javascript,' + encodeURIComponent(`
export class MessageChannelMain {}
export const utilityProcess = {}
export const kernelSocketPath = (_, id) => id
export const connectKernelSocket = (id) => utilityProcess.connect(id)
`)
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron' || specifier === '../src/kernel/socket.ts') return { url: stub, shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    if (!url.endsWith('/electron/kernel-registry.ts')) return loaded
    return {
      format: 'module',
      source: ts.transpileModule(String(loaded.source), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      shortCircuit: true,
    }
  },
})
const { utilityProcess } = await import(stub)
const { KernelRegistry } = await import('../electron/kernel-registry.ts')
const init = (id: string) => ({ id, dir: join('repos', id) })
const file = (id: string, name: string) => join(init(id).dir, 'backups', name)

function fixture(restoreFiles: readonly string[]) {
  const launches: HostInit[] = []
  const reports: string[][] = []
  const children = new Map<string, EventEmitter>()
  const fail = { fork: false, hello: false, restore: false }
  const exit = (id: string) => {
    const child = children.get(id)
    children.delete(id)
    child?.emit('exit', 1)
  }
  utilityProcess.fork = (_path: string, _args: string[], { env }: { env: Record<string, string> }) => {
    if (fail.fork) throw new Error('fork rejected')
    const payload: HostInit = JSON.parse(Buffer.from(env.QUA_KERNEL_INIT!, 'base64').toString())
    launches.push(payload)
    const child = Object.assign(new EventEmitter(), { kill: () => exit(payload.id) })
    children.set(payload.id, child)
    return child
  }
  utilityProcess.connect = async (id: string) => {
    if (!children.has(id)) throw new Error('not listening')
    return {
      close() {},
      onClose() {},
      async request({ op }: { op: string }) {
        if (op === 'shutdown') exit(id)
        if (op === 'hello' && fail.hello) return { ok: false }
        return { ok: true, result: { libraryId: id, restoreErrors: fail.restore ? ['too-new'] : [] } }
      },
    }
  }
  const registry = new KernelRegistry({
    userDataDir: 'test',
    kernelPath: 'test',
    resolveInit: init,
    restoreFiles,
    onRestoreErrors: (errors) => reports.push([...errors]),
  })
  return { registry, launches, children, fail, exit, reports }
}

test('startup restore follows its library once through concurrent opens, removal, and crash recovery', async () => {
  const first = file('a', 'first.db')
  const second = file('a', 'second.db')
  const other = file('b', 'other.db')
  const { registry, launches, exit } = fixture([first, other, second, first])
  await registry.start(init('unrelated'))
  await Promise.all([registry.start(init('a')), registry.start(init('a'))])
  await registry.start(init('a'))
  assert.deepEqual(launches.map((r) => r.restore), [undefined, [first, second, first]])
  await registry.shutdown('a')
  await Promise.all([registry.start(init('a')), registry.call('b', 'read')])
  exit('b')
  await registry.call('b', 'read')
  assert.deepEqual(launches.filter((r) => r.id === 'a').map((r) => r.restore), [[first, second, first], undefined])
  assert.deepEqual(launches.filter((r) => r.id === 'b').map((r) => r.restore), [[other], undefined])
})

test('external host refusal and synchronous fork failure leave the startup restore available for retry', async () => {
  const path = file('a', 'restore.db')
  const { registry, launches, children, exit, fail } = fixture([path])
  children.set('a', new EventEmitter())
  assert.equal((await registry.start(init('a'))).ok, false)
  exit('a')
  fail.fork = true
  assert.equal((await registry.start(init('a'))).ok, false)
  fail.fork = false
  assert.equal((await registry.start(init('a'))).ok, true)
  assert.deepEqual(launches.map((r) => r.restore), [[path]])
  children.set('b', new EventEmitter())
  assert.equal((await registry.start({ ...init('b'), restorePending: 'remote' })).ok, false)
  assert.equal((await registry.start(init('b'))).ok, true)
})

test('a host can replace the database before hello, so failed hello must not replay the restore', async () => {
  const path = file('a', 'restore.db')
  const { registry, launches, fail } = fixture([path])
  fail.hello = true
  assert.equal((await registry.start(init('a'))).ok, false)
  fail.hello = false
  assert.equal((await registry.start(init('a'))).ok, true)
  assert.deepEqual(launches.map((r) => r.restore), [[path], undefined])
})

test('a rejected backup is reported once even when a background call starts the library first', async () => {
  const path = file('a', 'newer.db')
  const { registry, launches, fail, exit, reports } = fixture([path])
  fail.restore = true
  await Promise.all([registry.call('a', 'read'), registry.start(init('a'))])
  await registry.start(init('a'))
  assert.deepEqual(reports, [['too-new']])
  exit('a')
  fail.restore = false
  await registry.start(init('a'))
  assert.deepEqual(launches.map((r) => r.restore), [[path], undefined])
  assert.deepEqual(reports, [['too-new']])
})
