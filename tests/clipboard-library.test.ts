import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import { EMBED_HANDLERS } from '../src/app/handlers/embed.ts'
import { EXPORT_HANDLERS } from '../src/app/handlers/export.ts'
import { automationCommands } from '../src/app/commands/automation.ts'
import { mkAutomationBlock } from '../src/core/automation/automation.ts'
import { setupClipboard } from '../src/app/wiring/clipboard.ts'
import { logicalLibraryId } from '../src/core/identity/library.ts'
import { MD_PAYLOAD_MAX_CHARS } from '../src/core/infra/clipboard-payload.ts'
import type { App } from '../src/core/infra/ports.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { plainText } from '../src/core/model/runs.ts'
import { CODE_TYPE } from '../src/core/model/types.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { buildCopyHtml } from '../src/view/editor/clipboard-flavor.ts'
import { ClipboardOps, literalClipboardLines } from '../src/view/editor/clipboard-ops.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

const a = logicalLibraryId(), b = logicalLibraryId()
const id = '264ad7bfdbea7b35f9121064b957525f'
const text = '正文 ((' + id + '))'

class Item {
  types: string[]
  data: Record<string, Blob>
  constructor(data: Record<string, Blob>) {
    this.data = data
    this.types = Object.keys(data)
  }
  async getType(type: string) { return this.data[type]! }
}

function fixture(ctx: TestContext) {
  let items: Item[] = []
  const api = {
    write: async (data: Item[]) => { items = data },
    read: async () => items,
    readText: async () => (await items[0]!.getType('text/plain')).text(),
  }
  for (const [key, value] of Object.entries({ navigator: { clipboard: api }, ClipboardItem: Item, matchMedia: () => ({ matches: true }) })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    ctx.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  function open(library?: string | null, title = text, children: Block[] = []) {
    const source = mkBlock('原位'), target = mkBlock('目标页'), row = mkBlock('入口')
    const book = { ...mkBlock(title), id, children }
    source.children.push(book)
    target.children.push(row)
    const store = new BlockStore([source, target])
    const kb = new MemoryKb(store)
    const embeds: string[] = []
    const ed = {
      store, doc: { roots: [target] }, viewEpoch: 0, structuralScope: 'document',
      bsel: { selectedRootIds: () => [row.id], hasBlockSelection: () => true, paintBlockSel() {} },
      selectionSpot: () => ({ blockId: id, text, start: 0, end: text.length }),
      selectionTargetIds: () => [row.id], beginUndoEntry() {}, finishUndoEntry() {}, structTail() {},
      emitChange() {}, placeCaret() {}, renderAll() {},
      write(fn: Parameters<MemoryKb['tx']>[0]) {
        store.record(kb.tx(fn).undo, null, 'other', Date.now(), { standalone: true })
      },
    } as unknown as BlockEditor
    Object.assign(ed, { clip: new ClipboardOps(ed) })
    const clip = setupClipboard({
      getEd: () => ed, toast() {}, find: key => store.find(key),
      ...(library === undefined ? {} : { logicalLibraryId: () => library }),
      loadSubtreesForExport: async ids => ids.map(key => store.find(key)!).filter(Boolean),
    })
    const app = { ...clip, ed, toast() {}, insertEmbed: (_at: string, key: string) => { embeds.push(key) } } as unknown as App
    const paste = async (mode: 'into-selection' | 'plain' | 'markdown' = 'into-selection', selected = true) => {
      ed.bsel.hasBlockSelection = () => selected
      ed.sel = { aBlock: row.id, aOff: 2, hBlock: row.id, hOff: 2 }
      assert.ok(STRUCT_HANDLERS['core.editor/paste-' + mode]!({}, app))
      await settle()
      return store.find(target.id)!.children.slice(selected ? 1 : 0)
    }
    const mirror = async () => {
      assert.ok(EMBED_HANDLERS['core.embed/paste']!({ blockId: row.id }, app))
      await settle()
      return embeds
    }
    return {
      clip, ed, row, source, target, store, paste, mirror, switchTo: (next: string | null) => { library = next },
      copy: async (cmd: string) => {
        const handler = cmd === 'markdown-outline' ? EXPORT_HANDLERS['core.export/markdown-outline'] : STRUCT_HANDLERS['core.editor/' + cmd]
        assert.ok(handler!({ targetIds: [id] }, app))
        await settle()
      },
    }
  }
  return { api, open }
}

test('两库固定 ID 相同，异库引用与剪切只粘贴可读文字，含 ((id)) 也不变成本库引用或镜像', async ctx => {
  const { open } = fixture(ctx)
  const original = open(a)
  for (const cmd of ['copy-block-ref', 'cut-blocks', 'copy-block-text']) {
    await original.copy(cmd)
    const destination = open(b, '另一库的书')
    assert.deepEqual(await destination.mirror(), [])
    const rows = await destination.paste()
    assert.equal(destination.store.parentIdInTree(id), destination.source.id)
    assert.equal(original.store.parentIdInTree(id), original.source.id)
    assert.deepEqual(rows.map(row => row.content), [mkBlock(text).content])
    assert.ok(destination.store.undo(null, null))
    assert.equal(destination.store.find(destination.target.id)!.children.length, 1)
  }
})

test('异库剪切父块仅粘贴文字，子块、代码缩进和空行保留，撤销后两棵原树都不动', async ctx => {
  const { open, api } = fixture(ctx)
  const code = mkBlock('代码名', { props: { _type: CODE_TYPE, _code: 'first\n\n    third' } })
  const source = open(a, '父', [mkBlock('    缩进'), mkBlock(), code, mkBlock('末行')])
  const original = structuredClone(source.store.find(id))
  await source.copy('cut-blocks')
  const exported = await api.readText()
  assert.equal(exported, '父\n      缩进\n\n  代码名\nfirst\n\n    third\n  末行')
  for (const selection of [true, false]) {
    const dest = open(b, '本库原件', [mkBlock('本库孩子')])
    const before = structuredClone(dest.store.find(id))
    if (selection) await dest.paste()
    else {
      const at = { blockId: dest.row.id, offset: 2, selection: null, cut: null, viewEpoch: 0 }
      assert.equal(dest.ed.clip.pasteInlineRuns(at, literalClipboardLines(exported, 'literal'), 'literal'), 'pasted')
    }
    const rows = dest.store.find(dest.target.id)!.children
    assert.equal(rows.map(row => plainText(row.content)).join('\n'), (selection ? '入口\n' : '入口') + exported)
    assert.deepEqual(dest.store.find(id), before)
    assert.ok(dest.store.undo(null, null))
    assert.deepEqual(dest.store.find(dest.target.id)!.children.map(row => plainText(row.content)), ['入口'])
    assert.deepEqual(dest.store.find(id), before)
    assert.deepEqual(source.store.find(id), original)
  }
})

test('异库正文中的子块引用降为可见文字，私有 Markdown 和标签值不进入目标库', async ctx => {
  const { open } = fixture(ctx)
  const child = mkBlock([{ t: 'ref', id: mkBlock().id, to: id, anchor: '显示名' }])
  const original = open(a, '说明', [child])
  await original.copy('copy-block-text')
  const destination = open(b)
  const rows = await destination.paste()
  assert.equal(rows.length, 2)
  assert.equal(rows[1]?.content[0]?.t, 'text')
  assert.match(JSON.stringify(rows[1]?.content), /显示名/)
  await original.clip.copyFlavors({ text: '标签', payload: { kind: 'tag', ids: [id], values: { name: 'private' } } })
  assert.equal((await destination.clip.readFlavors()).html, '')
  assert.deepEqual((await open(b).paste())[0]?.content, mkBlock('标签').content)
})

test('换窗口后逻辑库相同，仍能按原 ID 引用或移动并撤销，普通 URL 仍按链接粘贴', async ctx => {
  const { open, api } = fixture(ctx)
  const original = open(a), replica = open(a)
  await original.copy('copy-block-ref')
  assert.deepEqual(await replica.mirror(), [id])
  const [inserted] = await replica.paste()
  const atom = inserted!.content[0]
  assert.ok(atom?.t === 'ref' && atom.to === id)
  assert.ok(replica.store.undo(null, null))
  await original.copy('cut-blocks')
  assert.equal((await replica.paste())[0]?.id, id)
  assert.ok(replica.store.undo(null, null))
  assert.equal(replica.store.parentIdInTree(id), replica.source.id)
  await api.write([new Item({ 'text/plain': new Blob(['https://example.org/']) })])
  assert.equal((await replica.paste())[0]?.content[0]?.t, 'link')
})

test('无来源旧注释和未知库不能认领同文，异库载荷先于会话回执，切库后旧回执不复活', async ctx => {
  const { open, api } = fixture(ctx)
  const old = open(a), other = open(b), pending = open(null)
  await old.copy('cut-blocks')
  assert.equal((await pending.clip.readFlavors()).refs, null)
  await other.copy('cut-blocks')
  assert.equal((await old.clip.readFlavors()).refs, null)
  await pending.copy('cut-blocks')
  assert.equal((await pending.clip.readFlavors()).refs, null)
  const legacy = buildCopyHtml(text, { ids: [id], move: true })
  await api.write([new Item({ 'text/plain': new Blob([text]), 'text/html': new Blob([legacy]) })])
  assert.deepEqual((await other.paste())[0]?.content, mkBlock(text).content)
  await old.copy('cut-blocks')
  old.switchTo(b)
  api.read = async () => { throw new Error('unavailable') }
  assert.equal((await old.clip.readFlavors()).refs, null)
  old.switchTo(a)
  assert.equal((await old.clip.readFlavors()).refs, null)
})

test('原生粘贴已看到异库或同文普通复制，稍后读不到格式也不能复活旧剪切', async ctx => {
  const { open, api } = fixture(ctx)
  const original = open(a)
  api.read = async () => { throw new Error('unavailable') }
  for (const [html, payload] of [[buildCopyHtml(text, { ids: [id], move: true }, b), 'literal'], ['', null]] as const) {
    await original.copy('cut-blocks')
    assert.equal((await original.clip.readFlavors()).refs?.move, true)
    original.clip.observeClipboard(text, html, payload)
    assert.equal((await original.clip.readFlavors()).refs, null)
  }
})

test('剪切开始后切库，迟到的子树不能被标为新库内容或覆盖系统剪贴板', async ctx => {
  const { open, api } = fixture(ctx)
  const source = open(a)
  await api.write([new Item({ 'text/plain': new Blob(['原来的内容']) })])
  const copy = source.clip.copyBlocks([id], { refs: { ids: [id], move: true } })
  source.switchTo(b)
  await copy
  assert.equal(await api.readText(), '原来的内容')
})

test('读剪贴板期间换库，即使剪贴板恰好来自新库也不认领其剪切意图', async ctx => {
  const { open } = fixture(ctx)
  const reader = open(a)
  await open(b).copy('cut-blocks')
  const inFlight = reader.clip.readFlavors()
  reader.switchTo(b)
  const read = await inFlight
  assert.equal(read.refs, null)
  assert.equal(read.force, 'literal')
  assert.equal((await reader.clip.readFlavors()).refs?.move, true)
})

test('无库接口的单库宿主只在同一装配内接受自己的剪切', async ctx => {
  const { open } = fixture(ctx)
  const web = open()
  await web.copy('cut-blocks')
  assert.equal((await web.clip.readFlavors()).refs?.move, true)
  assert.equal((await open().clip.readFlavors()).force, 'literal')
})

test('异库显式粘贴在光标和块选区都不重认 ((id))，Markdown 导出也不绕过来源判断', async ctx => {
  const { open, api } = fixture(ctx)
  const src = open(a)
  for (const cmd of ['cut-blocks', 'copy-block-ref', 'copy-block-text', 'copy-ref-anchor', 'inline', 'markdown-outline', 'legacy']) {
    if (cmd === 'legacy') {
      const html = buildCopyHtml(text, { ids: [id], move: true })
      await api.write([new Item({ 'text/plain': new Blob([text]), 'text/html': new Blob([html]) })])
    } else if (cmd === 'inline') {
      await src.clip.copyFlavors({ text, payload: { kind: 'inline', lines: [[{ t: 'ref', id: mkBlock().id, to: id, anchor: text }]] } })
    } else await src.copy(cmd)
    const plain = await api.readText()
    assert.equal(plain, cmd === 'markdown-outline' ? '- ' + text : text)
    for (const selected of [true, false]) {
      for (const mode of ['plain', 'markdown'] as const) {
        const dest = open(b, '另一库私有内容')
        const rows = await dest.paste(mode, selected)
        const runs = rows.flatMap(row => row.content)
        assert.ok(runs.length && runs.every(r => r.t === 'text'), [cmd, selected, mode].join('/'))
        assert.ok(plainText(runs).endsWith(mode === 'plain' ? plain : text))
        assert.equal(dest.store.parentIdInTree(id), dest.source.id)
        assert.ok(dest.store.undo(null, null))
        assert.deepEqual(dest.store.find(dest.target.id)!.children.map(r => plainText(r.content)), ['入口'])
      }
    }
    assert.deepEqual(await open(b).mirror(), [])
    assert.deepEqual((await open(b).paste()).map(row => plainText(row.content)), [plain])
  }
})

test('异库显式 Markdown 仍有列表、粗体、外链；普通外部和同库正文仍按原规则解析块记号', async ctx => {
  const { open, api } = fixture(ctx)
  const md = '- **加粗** ((' + id + '))\n- [站外](https://example.org/) $a=b$'
  await open(a).clip.copyFlavors({ text: md, payload: { kind: 'blocks-md', md: '- 这是另一份私有格式' } })
  for (const from of ['foreign', 'same', 'external']) {
    if (from === 'external') await api.write([new Item({ 'text/plain': new Blob([md]) })])
    const rows = await open(from === 'same' ? a : b).paste('markdown')
    assert.equal(rows.length, 2)
    assert.ok(rows[0]!.content.some(r => r.t === 'text' && r.marks?.bold && r.v === '加粗'))
    assert.ok(rows[1]!.content.some(r => r.t === 'link' && r.url === 'https://example.org/'))
    assert.ok(rows[1]!.content.some(r => r.t === 'math' && r.tex === 'a=b'))
    assert.equal(rows[0]!.content.some(r => r.t === 'ref' && r.to === id), from !== 'foreign')
    if (from === 'foreign') assert.ok(plainText(rows[0]!.content).includes('((' + id + '))'))
  }
})

test('同库 Markdown 大纲粘回仍按公开文本判断格式，显式纯文本不替换成私有 Markdown', async ctx => {
  const { open, api } = fixture(ctx)
  const original = open(a)
  await original.copy('markdown-outline')
  const raw = await api.readText()
  const flavors = await open(a).clip.readFlavors()
  assert.equal(flavors.force, undefined)
  assert.equal(flavors.html, '')
  assert.equal(flavors.text, raw)
  assert.ok((await open(a).paste())[0]?.content.some(r => r.t === 'ref' && r.to === id))
  await original.clip.copyFlavors({ text: '**可见文字**', payload: { kind: 'blocks-md', md: '- 私有结构' } })
  assert.equal(plainText((await open(a).paste('plain'))[0]!.content), '**可见文字**')
})

test('120046 字正文超过 Markdown 载荷上限时，只附轻量来源，异库默认粘贴和镜像都不重新绑定', async ctx => {
  const { open, api } = fixture(ctx)
  const content = '源库原块\n  ' + text + '长'.repeat(MD_PAYLOAD_MAX_CHARS)
  await open(a, '源库原块', [mkBlock(text + '长'.repeat(MD_PAYLOAD_MAX_CHARS))]).copy('copy-block-text')
  assert.equal(content.length, 120046)
  assert.equal(await api.readText(), content)
  const html = await (await (await api.read())[0]!.getType('text/html')).text()
  const comment = html.split('<!--qua:refs:')[1]!.split('-->')[0]!
  assert.deepEqual(JSON.parse(decodeURIComponent(comment)), { kind: 'text', logicalLibraryId: a })
  assert.deepEqual(await open(b).mirror(), [])
  const rows = await open(b).paste()
  assert.equal(rows.map(row => plainText(row.content)).join('\n'), content)
  assert.ok(rows.every(row => row.content.every(r => r.t === 'text')))
  assert.ok((await open(a).paste()).some(row => row.content.some(r => r.t === 'ref' && r.to === id)))
})

test('自动化只在消费异库剪贴板的混排步骤保留裸编号，静态步骤、本库与外部文字仍能引用', async ctx => {
  const { open, api } = fixture(ctx)
  const source = open(a)
  await source.copy('copy-block-ref')
  for (const from of ['foreign', 'same', 'external']) {
    if (from === 'external') await api.write([new Item({ 'text/plain': new Blob([text]) })])
    const { clip } = open(from === 'same' ? a : b)
    const rule = mkAutomationBlock({
      name: '混排', def: { enabled: true, triggers: ['manual'], branches: [{ steps: [
        { cmd: 'core.editor/insert-text', args: { text: text + ' {{clipboard}}' } },
        { cmd: 'core.editor/insert-text', args: { text: ' 单独步骤 ((' + id + '))' } },
        { cmd: 'core.tree/insert-template', args: { text: '**子项** {{clipboard}}' } },
      ] }] },
    })
    const row = mkBlock('目标')
    const store = new BlockStore([rule, row, { ...mkBlock('本库另一块'), id }])
    const kb = new MemoryKb(store)
    let reads = 0
    const commands = automationCommands({
      kb, tx: fn => kb.tx(fn), runGroup: fn => fn(), repaintBlocks() {}, openBlock() {}, toast() {}, proposeAiRecipe() {},
      snapshot: () => ({
        caret: { blockId: row.id, from: 0, to: 0, selectionText: '' }, revision: store.revision, nowMs: 123, document: false,
      }),
      readClipboardText: () => { reads++; return clip.readFlavors('text') },
    })
    assert.equal(commands.runAutomationAtCaret(rule.id, row.id), true)
    await settle()
    assert.equal(reads, 1)
    const current = kb.get(row.id)!
    assert.equal(current.content.filter(r => r.t === 'ref' && r.to === id).length, from === 'foreign' ? 1 : 3)
    if (from === 'foreign') assert.ok(plainText(current.content).startsWith(text + ' ' + text))
    const child = current.children[0]!
    assert.ok(child.content.some(r => r.t === 'text' && r.marks?.bold))
    assert.equal(child.content.some(r => r.t === 'ref' && r.to === id), from !== 'foreign')
  }
})
