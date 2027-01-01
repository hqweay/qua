import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { withAncestors } from '../src/app/boot/doc-windows.ts'
import { buildBlockLink, parseBlockLink } from '../src/core/identity/block-link.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { relationsTo } from '../src/core/infra/index-port.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { AliasClaimError } from '../src/core/kb/unsupported.ts'
import { uuidv7Hex } from '../src/core/model/ids.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { visibleRows } from '../src/core/model/tree.ts'
import { resolveRef } from '../src/core/relations/ref.ts'
import { rowsToWorkspace, workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { Workset } from '../src/core/storage/workset.ts'
import { readBlockRows, readDocRows, readIdentityRows } from '../src/kernel/library/reads.ts'
import { openLibraryDb, readContentRows, replaceContentRows } from '../src/kernel/library/sqlite.ts'
import { buildCopyHtml, refsFromHtml } from '../src/view/editor/clipboard-flavor.ts'
import { ClipboardOps } from '../src/view/editor/clipboard-ops.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'
import { fillBlockText } from '../src/view/editor/block-dom.ts'
import { refTargetLoader } from '../src/view/editor/ref-target-load.ts'

function draw(store: BlockStore, row: Block, load?: (id: string) => void) {
  const element = () => ({
    dataset: {}, classList: { add() {} }, childNodes: [] as unknown[],
    appendChild(child: unknown) { this.childNodes.push(child) }, prepend() {}, append() {},
  })
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: element, createTextNode: element } })
  try {
    fillBlockText(element() as unknown as HTMLElement, row, id => store.find(id), undefined, undefined, undefined, load)
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else Reflect.deleteProperty(globalThis, 'document')
  }
}

function fixture(ctx: TestContext) {
  const opened = openLibraryDb(':memory:')
  assert.equal(opened.status, 'created')
  const { db } = opened
  ctx.after(() => db.close())
  const current = mkBlock('here', { props: { _lists: ['page'] } })
  const other = mkBlock('there', { props: { _lists: ['page'] } })
  const dest = mkBlock(), same = mkBlock('same'), target = mkBlock('same')
  current.children = [dest, same]
  other.children = [target]
  const save = (page: Block) => replaceContentRows(db, workspaceToRowWrites({ blocks: [page, other], activeId: current.id, savedAt: 42 }))
  const open = () => {
    const store = new BlockStore([])
    const workset = new Workset(store)
    const rows = readDocRows(db, [current.id])
    workset.loadDoc(withAncestors(rows), rows.rootIds)
    workset.loadBlocks(readIdentityRows(db), true)
    const load = (ids: readonly string[]) => workset.loadBlocks(readBlockRows(db, ids))
    return { store, load }
  }
  save(current)
  const { store, load } = open()
  assert.equal(store.isLoaded(target.id), false)
  const requests: string[][] = [], refreshed: string[] = []
  let complete = () => {}
  store.setBareLoader((ids, done) => {
    requests.push([...ids])
    complete = () => { load(ids); done() }
  })
  const kb = new MemoryKb(store)
  const ed = {
    store, viewEpoch: 0, doc: { roots: [store.find(current.id)!] }, structuralScope: 'document',
    bsel: { selectedRootIds: () => [dest.id], paintBlockSel() {} },
    structTail() { this.renderAll() }, beginUndoEntry() {}, finishUndoEntry() {}, placeCaret() {}, emitChange() {},
    renderAll() { for (const row of store.find(current.id)!.children) draw(store, row, request) },
    write(fn: Parameters<MemoryKb['tx']>[0]) {
      store.record(kb.tx(fn).undo, null, 'insert', Date.now(), { standalone: true })
    },
    renderRefSources(ids: readonly string[]) { refreshed.push(...ids.flatMap(id => relationsTo(store.index, id).map(edge => edge.from))) },
  }
  const request = refTargetLoader(ed)
  const ops = new ClipboardOps(ed as unknown as BlockEditor)
  const at = { viewEpoch: 0, blockId: dest.id, offset: 0, cut: null, selection: null }
  const paste = (id: string, opts?: { move?: boolean; anchor?: string }) =>
    ops.pasteRefsAt(at, refsFromHtml(buildCopyHtml('same', { ids: [id], ...opts }))!)
  const run = (s = store) => {
    const atom = s.find(dest.id)!.content[0]
    assert.ok(atom && atom.t === 'ref')
    return atom
  }
  const resolve = (s = store) => resolveRef(id => s.find(id), run(s))
  const reopen = async () => {
    save(store.find(current.id)!)
    const fresh = open()
    assert.equal(fresh.store.isLoaded(target.id), false)
    fresh.store.setBareLoader((ids, done) => { fresh.load(ids); done() })
    const read = refTargetLoader({ store: fresh.store, viewEpoch: 0, renderRefSources() {} })
    draw(fresh.store, fresh.store.find(dest.id)!, read)
    await Promise.resolve()
    return fresh.store
  }
  return { ed, request, store, ops, at, dest, same, target, paste, run, resolve, reopen, requests, refreshed, finish: () => complete() }
}

test('另一页的块未装载时保留引用 ID，延迟读到与重新打开都指原块，不指同文块', async ctx => {
  const f = fixture(ctx)
  assert.equal(f.paste(f.target.id, { anchor: 'excerpt' }), 'pasted')
  assert.equal(f.run().to, f.target.id)
  assert.equal(f.resolve().state, 'dangling')
  await Promise.resolve()
  assert.deepEqual(f.requests, [[f.target.id]])
  const reopened = await f.reopen()
  assert.equal(f.resolve(reopened).state, 'resolved')
  assert.equal(reopened.find(f.run(reopened).to!)?.id, f.target.id)
  f.finish()
  assert.equal(f.resolve().state, 'resolved')
  assert.equal(f.resolve().label, 'excerpt')
  assert.equal(f.store.find(f.run().to!)?.id, f.target.id)
  assert.deepEqual(f.refreshed, [f.dest.id])
  assert.equal(f.store.undoStack.depth(), 1)
})

test('粘贴后立刻撤销，晚到的目标只补读，重做才恢复原引用', async ctx => {
  const f = fixture(ctx)
  assert.equal(f.paste(f.target.id), 'pasted')
  await Promise.resolve()
  assert.ok(f.store.undo(null, null))
  f.finish()
  assert.deepEqual(f.store.find(f.dest.id)!.content, [])
  assert.deepEqual(f.refreshed, [])
  assert.equal(f.store.undoStack.depth(), 0)
  assert.ok(f.store.redo(null, null))
  assert.equal(f.run().to, f.target.id)
  assert.equal(f.resolve().state, 'resolved')
})

test('已装载块直接解析，非法 ID、已知软删与外库剪切均不补读也不误搬', async ctx => {
  const f = fixture(ctx)
  assert.equal(f.paste(f.same.id), 'pasted')
  assert.equal(f.resolve().state, 'resolved')
  assert.equal(f.run().to, f.same.id)
  const bad = f.target.id.slice(0, 12) + '4' + f.target.id.slice(13)
  assert.equal(f.paste(bad), 'pasted')
  assert.equal(f.run().to, undefined)
  new MemoryKb(f.store).tx(tx => tx.remove(f.same.id))
  assert.equal(f.paste(f.same.id), 'pasted')
  assert.equal(f.run().to, undefined)
  assert.equal(f.paste(mkBlock().id, { move: true }), 'gone')
  await Promise.resolve()
  assert.deepEqual(f.requests, [])
})

test('查无此块的外库引用保持悬空，不解析到同文块', async ctx => {
  const f = fixture(ctx)
  const missing = mkBlock().id
  assert.equal(f.paste(missing), 'pasted')
  await Promise.resolve()
  f.finish()
  f.ed.renderAll()
  await Promise.resolve()
  assert.deepEqual(f.requests, [[missing]])
  assert.equal(f.resolve().state, 'dangling')
  assert.deepEqual(f.refreshed, [])
})

test('多行粘贴和块选区粘贴按目标去重补读，不合并相同指向的引用', async ctx => {
  for (const selection of [false, true]) {
    const f = fixture(ctx)
    const ids = [f.target.id, f.same.id, f.target.id, mkBlock().id]
    const result = selection ? f.ops.pasteIntoSelection({ ids }, '') : f.ops.pasteRefsAt(f.at, { ids })
    assert.equal(result, 'pasted')
    await Promise.resolve()
    assert.deepEqual(f.requests, [[f.target.id, ids[3]]])
    f.finish()
    const refs = f.store.blocks.flatMap(page => page.children).flatMap(row => row.content).filter(run => run.t === 'ref')
    assert.deepEqual(refs.map(run => run.to), ids)
    assert.equal(f.refreshed.length, 2)
  }
})

test('连续装行与在途重画合并为一次补读，换页或销毁后不刷新旧行', async ctx => {
  const f = fixture(ctx)
  const other = mkBlock().id
  for (let i = 0; i < 1000; ++i) f.request(i % 2 ? f.target.id : other)
  assert.deepEqual(f.requests, [])
  await Promise.resolve()
  f.request(f.target.id)
  await Promise.resolve()
  assert.deepEqual(f.requests, [[other, f.target.id]])
  f.ed.viewEpoch++
  f.finish()
  assert.deepEqual(f.refreshed, [])
  f.request(other)
  f.ed.viewEpoch++
  await Promise.resolve()
  assert.equal(f.requests.length, 1)
})

test('轻读失败只在新文档重试，整库、未物化日记和未挂载行不触发读取', async ctx => {
  const f = fixture(ctx)
  const id = f.target.id
  let attempts = 0
  f.store.setBareLoader((_ids, done) => { attempts++; done() })
  const row = mkBlock([{ t: 'ref', id: 'atom', to: id }])
  draw(f.store, row)
  draw(f.store, mkBlock([{ t: 'ref', id: 'day', to: id, date: '2027-01-01' }]), f.request)
  const full = new BlockStore([])
  full.setBareLoader(() => assert.fail('整库不可补读'))
  draw(full, row, refTargetLoader({ ...f.ed, store: full }))
  await Promise.resolve()
  assert.equal(attempts, 0)
  for (let i = 0; i < 3; i++) {
    draw(f.store, row, f.request)
    await Promise.resolve()
  }
  assert.equal(attempts, 1)
  f.ed.viewEpoch++
  draw(f.store, row, f.request)
  await Promise.resolve()
  assert.equal(attempts, 2)
  assert.deepEqual(f.refreshed, [])
})

test('跨页改名和移动保留折叠行的引用与链接，删除后同名同文重建不接管旧 ID，逐步撤销回原位', ctx => {
  const opened = openLibraryDb(':memory:')
  assert.equal(opened.status, 'created')
  const { db } = opened
  ctx.after(() => db.close())
  const named = (name: string) => mkBlock('同文', { props: { _aliases: [name] } })
  const original = named('原名'), folder = mkBlock('折叠')
  const cite = () => mkBlock([{ t: 'text', v: '查看' }, { t: 'ref', id: uuidv7Hex(), to: original.id, label: '原名' }])
  const hidden = cite(), external = cite()
  const home = mkPageBlock('来源'), away = mkPageBlock('另一页'), archive = mkPageBlock('归档')
  folder.children.push(hidden)
  home.children.push(original, folder)
  away.children.push(external)
  const store = new BlockStore([home, away, archive]), kb = new MemoryKb(store)
  const link = buildBlockLink(uuidv7Hex(), original.id)
  const edit = (fn: Parameters<MemoryKb['tx']>[0]) => store.record(kb.tx(fn).undo, null, 'other', Date.now(), { standalone: true })
  const undo = () => assert.ok(store.undo(null, null))
  const check = (label: string | null, parent?: Block, replacement?: Block, live = store) => {
    replaceContentRows(db, workspaceToRowWrites({ blocks: live.blocks, activeId: away.id, savedAt: 42 }))
    const fresh = new BlockStore(rowsToWorkspace(readContentRows(db)).blocks)
    for (const s of [live, fresh]) {
      const parsed = parseBlockLink(link)
      assert.equal(parsed.status, 'ok')
      assert.equal(s.find(parsed.link.blockId)?.id, label ? original.id : undefined)
      if (parent) assert.equal(s.parentIdInTree(original.id), parent.id)
      const rows = visibleRows({ roots: s.blocks, folded: { [folder.id]: true } })
      assert.equal(rows.find(r => r.block.id === hidden.id)?.hidden, true)
      const sources = (id: string) => relationsTo(s.index, id).filter(e => e.kind === 'inline').map(e => e.from).sort()
      assert.deepEqual(sources(original.id), [hidden.id, external.id].sort())
      if (replacement) {
        assert.equal(s.find(replacement.id)?.id, replacement.id)
        assert.deepEqual(sources(replacement.id), [])
      }
      for (const source of [hidden, external]) {
        const ref = s.find(source.id)!.content[1]!
        assert.ok(ref.t === 'ref' && ref.to === original.id)
        const view = resolveRef(id => s.find(id), ref)
        assert.equal(view.state, label ? 'resolved' : 'dangling')
        assert.equal(view.label, label ?? '原名')
      }
    }
    return fresh
  }
  edit(tx => tx.setAliases(original.id, ['新名']))
  check('新名', home)
  edit(tx => tx.move(original.id, archive.id, 0))
  check('新名', archive)
  edit(tx => tx.remove(original.id))
  const fork = check(null)
  assert.throws(() => edit(tx => tx.insert(named('新名'), home.id, 0)), AliasClaimError)
  const oldName = named('原名')
  edit(tx => tx.insert(oldName, home.id, 0))
  check(null, undefined, oldName)
  undo()
  assert.equal(store.find(oldName.id), undefined)
  check(null)
  undo()
  check('新名', archive)
  undo()
  check('新名', home)
  undo()
  check('原名', home)

  const purged = new MemoryKb(fork), sameName = named('新名')
  purged.purgeTrash([original.id])
  purged.tx(tx => tx.insert(sameName, archive.id, 0))
  assert.equal(purged.resolveAlias('新名')?.id, sameName.id)
  check(null, undefined, sameName, fork)
})
