import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assetReferrerIds, referencedAssetHashes, rebuild, type Index } from '../src/core/infra/index-port.ts'
import { applyOps } from '../src/core/kb/diff.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import type { Op } from '../src/core/kb/types.ts'
import { mkBlock, writeBlockContent, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { mkPropDef, propKindOf } from '../src/core/props/props.ts'
import { assetRefsOfBlock, assetRefsOfForest } from '../src/core/sync/asset-refs.ts'
import { ClipboardOps } from '../src/view/editor/clipboard-ops.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

const a = 'ab'.repeat(32), b = 'bc'.repeat(32), c = 'cd'.repeat(32), d = 'de'.repeat(32)
const image = (asset: string) => ({ id: 'image', t: 'asset' as const, asset })

function snapshot(index: Index) {
  return referencedAssetHashes(index).sort().map(hash => [hash, assetReferrerIds(index, hash).sort()])
}

function check(store: BlockStore) {
  const rebuilt = rebuild(store.blocks)
  const isAssetProp = (name: string) => {
    const def = rebuilt.blocks.get(name)
    return !!def && propKindOf(def) === 'asset'
  }
  assert.deepEqual(referencedAssetHashes(store.index).sort(), assetRefsOfForest(store.blocks, { isAssetProp }).sort())
  assert.deepEqual(snapshot(store.index), snapshot(rebuilt))
  assert.deepEqual(store.index.assetRefs, rebuilt.assetRefs)
}

test('仅收本块真实引用，含软删父子、封面、嵌套正文、大小写和多值字段，普通文本及属性不算', () => {
  const field = mkPropDef('附件', 'asset')
  const parent = mkBlock(d, { props: { _deletedAt: 1, _poster: a.toUpperCase(), note: d } })
  const child = mkBlock('', { props: { _asset: b, [field.id]: [b, 'https://example.com', a, a] } })
  child.content = [Object.assign({ t: 'text' as const, v: d }, { nested: [[image(c)]] })]
  parent.children.push(child)
  const store = new BlockStore([parent, field])
  check(store)
  assert.deepEqual(assetRefsOfBlock(parent), [a])
  assert.deepEqual(referencedAssetHashes(store.index).sort(), [a, b, c])
  assert.deepEqual(assetReferrerIds(store.index, a.toUpperCase()).sort(), [parent.id, child.id].sort())
  assert.deepEqual(assetReferrerIds(store.index, d), [])
})

test('先有值后装载定义、类型切换、清除类型、软删和恢复定义，同步改变已有块的引用', () => {
  const field = mkPropDef('附件', 'asset')
  const item = mkBlock('', { props: { [field.id]: [a, b] } })
  const store = new BlockStore([item])
  const kb = new MemoryKb(store)
  const expect = (...hashes: string[]) => {
    check(store)
    assert.deepEqual(referencedAssetHashes(store.index).sort(), hashes)
  }
  expect()
  store.blocks.push(field)
  store.indexLoaded([{ block: field, parent: null }])
  expect(a, b)
  kb.tx(tx => tx.setProp(field.id, '_kind', 'text'))
  expect()
  kb.tx(tx => tx.setProp(field.id, '_kind', 'asset'))
  expect(a, b)
  kb.tx(tx => tx.clearProp(field.id, '_kind'))
  expect()
  kb.tx(tx => tx.setProp(field.id, '_kind', 'asset'))
  expect(a, b)
  kb.tx(tx => tx.remove(field.id))
  expect()
  kb.tx(tx => tx.restore(field.id))
  expect(a, b)
})

test('共享同一附件的块改单值、清除属性、移动、软删、还原和彻底清除后，正反向表与全量重建一致', () => {
  const field = mkPropDef('附件', 'asset')
  const root = mkBlock('', { props: { _poster: a } })
  const child = mkBlock([image(a)], { props: { [field.id]: b } })
  const other = mkBlock([image(a)])
  const store = new BlockStore([root, field, other])
  const kb = new MemoryKb(store)
  check(store)
  kb.tx(tx => tx.insert(child, root.id, 0))
  check(store)
  kb.tx(tx => tx.setProp(child.id, field.id, c))
  check(store)
  assert.deepEqual(assetReferrerIds(store.index, b), [])
  kb.tx(tx => tx.clearProp(child.id, field.id))
  check(store)
  kb.tx(tx => tx.move(root.id, other.id, 0))
  check(store)
  kb.tx(tx => tx.remove(root.id))
  check(store)
  assert.deepEqual(assetReferrerIds(store.index, a).sort(), [root.id, child.id, other.id].sort())
  const remote: Op[] = [{ e: 'block', id: child.id, op: 'upsert', value: { content: [image(d)] }, at: 1 }]
  applyOps(store.blocks, remote, store.undoLookup())
  store.apply(remote)
  check(store)
  assert.deepEqual(assetReferrerIds(store.index, d), [child.id])
  kb.tx(tx => tx.restore(root.id))
  check(store)
  kb.tx(tx => tx.remove(child.id))
  kb.tx(tx => tx.remove(root.id))
  check(store)
  const purge: Op[] = [{ e: 'block', op: 'exist', id: root.id, state: 'purged', at: 1 }]
  applyOps(store.blocks, purge, store.undoLookup())
  store.apply(purge)
  check(store)
  assert.deepEqual(assetReferrerIds(store.index, a), [other.id])
})

test('跨行粘贴附件替换原子后撤销和重做，引用回到对应块且不遗留已撤销的新块', () => {
  const target = mkBlock([image(a)])
  const store = new BlockStore([target])
  const kb = new MemoryKb(store)
  const editor = {
    store, doc: { roots: store.blocks }, sel: null,
    beginUndoEntry() {}, finishUndoEntry() {}, renderAll() {}, placeCaret() {}, emitChange() {},
    write(fn: Parameters<MemoryKb['tx']>[0]) {
      store.record(kb.tx(fn).undo, null, 'insert', 1, { standalone: true })
    },
  }
  check(store)
  const ops = new ClipboardOps(editor as unknown as BlockEditor)
  const at = { viewEpoch: 0, blockId: target.id, offset: 0, cut: { from: 0, to: 1 }, selection: null }
  assert.equal(ops.pasteInlineRuns(at, [[image(b)], [image(c)]]), 'pasted')
  check(store)
  assert.deepEqual(assetReferrerIds(store.index, b), [target.id])
  assert.deepEqual(assetReferrerIds(store.index, c), [target.children[0]!.id])
  const pasted = snapshot(store.index)
  assert.ok(store.undo('test', null))
  check(store)
  assert.deepEqual(snapshot(store.index), [[a, [target.id]]])
  assert.ok(store.redo('test', null))
  check(store)
  assert.deepEqual(snapshot(store.index), pasted)
})

test('草稿分叉和换库不共享附件索引，清空后不泄漏原库引用', () => {
  const original = mkBlock([image(a)])
  const store = new BlockStore([original])
  check(store)
  const draft = store.fork()
  check(draft)
  new MemoryKb(draft).tx(tx => tx.patch(original.id, block => writeBlockContent(block, [image(b)])))
  check(draft)
  check(store)
  assert.deepEqual(snapshot(draft.index), [[b, [original.id]]])
  assert.deepEqual(snapshot(store.index), [[a, [original.id]]])
  store.reset([mkBlock([image(c)])])
  check(store)
  assert.deepEqual(referencedAssetHashes(store.index), [c])
  store.reset([])
  check(store)
  assert.deepEqual(snapshot(store.index), [])
})

test('100 与 10000 块只有首次附件查询读取全库，日常编辑后只读变动块一次，重复查询不碰正文', t => {
  function measure(count: number) {
    const blocks = Array.from({ length: count }, () => mkBlock('plain'))
    const target = blocks[0]!
    const store = new BlockStore(blocks)
    const kb = new MemoryKb(store)
    const edit = (hash: string) => kb.tx(tx => tx.patch(target.id, row => writeBlockContent(row, [image(hash)])))
    edit(a)
    assert.equal(store.index.assetRefs, null)
    let reads = 0, bytes = 0
    for (const block of blocks) {
      let content = block.content
      Object.defineProperty(block, 'content', {
        get() {
          reads++
          bytes += Buffer.byteLength(JSON.stringify(content))
          return content
        },
        set(value: Block['content']) { content = value },
      })
    }
    assert.deepEqual(referencedAssetHashes(store.index), [a])
    assert.equal(reads, count)
    reads = bytes = 0
    edit(b)
    const write = { reads, bytes }
    reads = bytes = 0
    assert.deepEqual(assetReferrerIds(store.index, b), [target.id])
    assert.equal(reads, 1)
    const refresh = { reads, bytes }
    reads = bytes = 0
    assert.deepEqual(referencedAssetHashes(store.index), [b])
    assert.deepEqual(assetReferrerIds(store.index, a), [])
    assert.deepEqual(assetReferrerIds(store.index, b), [target.id])
    assert.equal(reads, 0)
    t.diagnostic(`${count} blocks ${JSON.stringify({ write, refresh, repeat: { reads, bytes } })}`)
    return { write, refresh }
  }
  assert.deepEqual(measure(100), measure(10_000))
})
