import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import { setupClipboard, type ClipboardDeps } from '../src/app/wiring/clipboard.ts'
import { t } from '../src/core/infra/msg.ts'
import { logicalLibraryId } from '../src/core/identity/library.ts'
import type { App } from '../src/core/infra/ports.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { buildCopyHtml, mdFromHtml, refsFromHtml } from '../src/view/editor/clipboard-flavor.ts'

const text = '相同的正文'
const cut = { ids: ['source'], move: true }
const library = logicalLibraryId()
const flavors = { text, payload: cut }
const warning = [t('err.clipboardFailed'), 'warn']
const denied = async (): Promise<never> => { throw new Error('denied') }

class Item {
  data: Record<string, Blob>
  types: string[]
  constructor(data: Record<string, Blob>) {
    this.data = data
    this.types = Object.keys(data)
  }
  async getType(type: string) { return this.data[type]! }
}

function fixture(ctx: TestContext, api?: object, opts?: { reduce?: boolean; load?: ClipboardDeps['loadSubtreesForExport'] }) {
  const notices: unknown[][] = []
  const pulses: string[][] = []
  const row = { ...mkBlock(text), id: 'source' }
  const find = (id: string) => id === row.id ? row : undefined
  const ed = { store: { find }, pulseBlocks: (ids: string[]) => pulses.push([...ids]) }
  const globals = { navigator: { clipboard: api }, ClipboardItem: Item, matchMedia: () => ({ matches: opts?.reduce ?? false }) }
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    ctx.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const clipboard = setupClipboard({
    logicalLibraryId: () => library,
    toast: (...args) => void notices.push(args),
    getEd: () => ed as unknown as ReturnType<ClipboardDeps['getEd']>,
    find,
    loadSubtreesForExport: opts?.load ?? (async () => [row]),
  })
  const app = { ed, ...clipboard } as unknown as App
  const run = (cmd: string) => STRUCT_HANDLERS['core.editor/' + cmd]!({ targetIds: [row.id] }, app)
  return { clipboard, app, run, row, notices, pulses }
}

test('无剪贴板时文本和多格式写入都各警告一次，读取拒绝而非返回空串', async (ctx) => {
  const { clipboard, notices } = fixture(ctx)
  await clipboard.copy(text)
  await clipboard.copyFlavors(flavors)
  assert.deepEqual(notices, [warning, warning])
  await assert.rejects(clipboard.readText())
  await assert.rejects(clipboard.readFlavors())
})

test('普通文本写入被拒或同步抛错均只警告一次，不报成功', async (ctx) => {
  const api = { writeText: denied }
  const { clipboard, notices } = fixture(ctx, api)
  await clipboard.copy(text)
  api.writeText = () => { throw new Error('denied') }
  await clipboard.copy(text)
  assert.deepEqual(notices, [warning, warning])
})

test('写入完成前及写入被拒后，同文的系统剪贴板都不携带此次剪切意图', async (ctx) => {
  const pending = Promise.withResolvers<void>()
  const { clipboard, notices } = fixture(ctx, { readText: async () => text, writeText: () => pending.promise })
  const done = clipboard.copyFlavors(flavors)
  assert.equal((await clipboard.readFlavors()).refs, null)
  assert.deepEqual(notices, [])
  pending.reject(new Error('denied'))
  await done
  assert.deepEqual(notices, [warning])
  assert.equal((await clipboard.readFlavors()).refs, null)
  assert.equal(await clipboard.readText(), text)
})

test('正文、普通文本和图片成功写入都淘汰同文的旧剪切记录', async (ctx) => {
  const { clipboard } = fixture(ctx, { readText: async () => text, writeText: async () => {}, write: async () => {} })
  for (const write of [
    () => clipboard.copy(text),
    () => clipboard.copyFlavors({ text, payload: { kind: 'blocks-md', md: '- ' + text } }),
    () => clipboard.writeImage(new Blob([], { type: 'image/png' })),
  ]) {
    await clipboard.copyFlavors(flavors)
    assert.deepEqual((await clipboard.readFlavors()).refs, cut)
    assert.equal(await clipboard.readText(), text, '纯文本和 Markdown 命令读取字面文本，引用只由 readFlavors 提供')
    await write()
    assert.equal((await clipboard.readFlavors()).refs, null)
    assert.equal(await clipboard.readText(), text)
  }
})

test('多格式写被拒或同步抛错时回退纯文本，成功后保留本会话引用和锚文', async (ctx) => {
  const writes: string[] = []
  const api = { write: denied, readText: async () => text, writeText: async (s: string) => { writes.push(s) } }
  const { clipboard, notices } = fixture(ctx, api)
  const clip = { ids: ['target'], anchor: text }
  for (const write of [denied, () => { throw new Error('format') }]) {
    api.write = write
    await clipboard.copyFlavors({ text, payload: clip }, 'ok')
    assert.deepEqual((await clipboard.readFlavors()).refs, clip)
  }
  assert.deepEqual(writes, [text, text])
  assert.deepEqual(notices, [['ok'], ['ok']])
})

test('复制和剪切命令把确认交给写入方，子树还没装完时不抖动', (ctx) => {
  const { app, run, pulses, notices } = fixture(ctx)
  app.copyBlocks = async () => {}
  for (const cmd of ['copy-block', 'copy-block-ref', 'copy-block-text', 'cut-blocks']) assert.equal(run(cmd), true)
  assert.deepEqual(pulses, [])
  assert.deepEqual(notices, [])
})

test('剪切写入完成后抖动一次，复制正文保留 Markdown 且不另弹成功提示', async (ctx) => {
  const pending = Promise.withResolvers<void>()
  const items: Item[] = []
  const { run, pulses, notices } = fixture(ctx, {
    write: ([item]: Item[]) => { items.push(item!); return pending.promise },
  })
  assert.equal(run('cut-blocks'), true)
  await settle()
  assert.deepEqual(pulses, [])
  assert.deepEqual(refsFromHtml(await items[0]!.data['text/html']!.text()), cut)
  pending.resolve()
  await settle()
  assert.deepEqual(pulses, [['source']])
  assert.equal(run('copy-block-text'), true)
  await settle()
  assert.ok(mdFromHtml(await items[1]!.data['text/html']!.text())?.includes(text))
  assert.deepEqual(pulses, [['source'], ['source']])
  assert.deepEqual(notices, [])
})

test('减少动效时纯文本回退成功只提示一次，双写失败只警告一次', async (ctx) => {
  const api = { write: denied, writeText: async () => {} }
  const { run, notices, pulses } = fixture(ctx, api, { reduce: true })
  run('copy-block')
  await settle()
  assert.deepEqual(notices, [[t('ui.toast.blockRefCopied')]])
  api.writeText = denied
  run('cut-blocks')
  await settle()
  assert.deepEqual(notices, [[t('ui.toast.blockRefCopied')], warning])
  assert.deepEqual(pulses, [])
})

test('慢子树不能覆盖后来的普通复制', async (ctx) => {
  const load = Promise.withResolvers<Block[]>()
  const writes: string[] = []
  const { run, clipboard, row, notices, pulses } = fixture(ctx, {
    writeText: async (s: string) => { writes.push(s) },
  }, { load: () => load.promise })
  run('cut-blocks')
  await clipboard.copy('new', 'latest')
  load.resolve([row])
  await settle()
  assert.deepEqual(writes, ['new'])
  assert.deepEqual(notices, [['latest']])
  assert.deepEqual(pulses, [])
})

test('新复制后旧写请求迟到，不能再补写纯文本、恢复移动意图或报成功', async (ctx) => {
  const old = Promise.withResolvers<void>()
  const writes: string[] = []
  const { clipboard, notices } = fixture(ctx, {
    write: () => old.promise, readText: async () => text, writeText: async (s: string) => { writes.push(s) },
  })
  const stale = clipboard.copyFlavors(flavors)
  await clipboard.copy(text, 'latest')
  old.reject(new Error('denied'))
  await stale
  assert.deepEqual(writes, [text])
  assert.deepEqual(notices, [['latest']])
  assert.equal((await clipboard.readFlavors()).refs, null)
})

test('原生选区复制也使旧剪切的迟到成功失效', async (ctx) => {
  const old = Promise.withResolvers<void>()
  const { clipboard, notices } = fixture(ctx, { writeText: () => old.promise, readText: async () => text })
  const stale = clipboard.copyFlavors(flavors)
  clipboard.remember({ ids: ['picked'], text })
  old.resolve()
  await stale
  assert.deepEqual((await clipboard.readFlavors()).refs, { ids: ['picked'] })
  assert.deepEqual(notices, [])
})

test('读取受限时允许回退到空文本，两个读取渠道都拒绝时抛错', async (ctx) => {
  const api = { read: denied, readText: async () => '' }
  const { clipboard } = fixture(ctx, api)
  assert.equal((await clipboard.readFlavors()).text, '')
  assert.equal(await clipboard.readText(), '')
  api.readText = denied
  await assert.rejects(clipboard.readFlavors())
  await assert.rejects(clipboard.readText())
})

test('格式列表为空仍可读正文，但已经确认没有原 HTML，不恢复上次剪切', async (ctx) => {
  const { clipboard } = fixture(ctx, { write: async () => {}, read: async () => [], readText: async () => text })
  await clipboard.copyFlavors(flavors)
  const result = await clipboard.readFlavors()
  assert.equal(result.text, text)
  assert.equal(result.refs, null)
})

test('系统剪贴板的 HTML 被外部同文覆盖时不搬旧块，不能读取格式时才复用本次富文本记录', async (ctx) => {
  const plain = new Blob([text], { type: 'text/plain' })
  const formatted = new Item({ 'text/plain': plain, 'text/html': new Blob([buildCopyHtml(text, cut, library)]) })
  const api = { write: async () => {}, read: async () => [formatted], readText: async () => text }
  const { clipboard } = fixture(ctx, api)
  await clipboard.copyFlavors(flavors)
  assert.deepEqual((await clipboard.readFlavors()).refs, cut)
  api.read = denied
  assert.deepEqual((await clipboard.readFlavors()).refs, cut)
  api.read = async () => [new Item({ 'text/plain': plain })]
  assert.equal((await clipboard.readFlavors()).refs, null)
  api.read = denied
  assert.equal((await clipboard.readFlavors()).refs, null, '确认格式已变后，不因读取权限又变而复活旧记录')
})

test('确实降级成纯文本时，能读取格式的同会话粘贴仍认已有块；新 HTML 正文优先', async (ctx) => {
  const plain = new Blob([text])
  const api = { write: denied, writeText: async () => {}, read: async () => [new Item({ 'text/plain': plain })] }
  const { clipboard } = fixture(ctx, api)
  await clipboard.copyFlavors(flavors)
  assert.deepEqual((await clipboard.readFlavors()).refs, cut)
  const md = '- ' + text
  api.read = async () => [new Item({ 'text/plain': plain, 'text/html': new Blob([buildCopyHtml(text, { kind: 'blocks-md', md }, library)]) })]
  const result = await clipboard.readFlavors()
  assert.equal(result.refs, null)
  assert.equal(result.text, md)
  assert.equal(result.force, 'markdown')
})

test('原生文字选区有浏览器生成的 HTML 时仍能粘贴为块引用', async (ctx) => {
  const item = new Item({ 'text/plain': new Blob([text]), 'text/html': new Blob(['<span>' + text + '</span>']) })
  const { clipboard } = fixture(ctx, { read: async () => [item] })
  clipboard.remember({ ids: ['picked'], text })
  assert.deepEqual((await clipboard.readFlavors()).refs, { ids: ['picked'] })
})

test('读取等待期间同文被再次剪切，旧读取不能借用新剪切的身份', async (ctx) => {
  const pending = Promise.withResolvers<string>()
  const { clipboard } = fixture(ctx, { writeText: async () => {}, readText: () => pending.promise })
  const earlier = clipboard.readFlavors()
  await clipboard.copyFlavors(flavors)
  pending.resolve(text)
  assert.equal((await earlier).refs, null)
  assert.deepEqual((await clipboard.readFlavors()).refs, cut)
})
