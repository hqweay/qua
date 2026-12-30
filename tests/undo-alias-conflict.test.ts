import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { apiCommands } from '../src/app/commands/api.ts'

function page(id: string, alias: string): Block {
  const block = mkBlock(alias, { props: { _aliases: [alias], _lists: ['page'] } })
  block.id = id
  return block
}

function setup() {
  const a = page('a', 'old')
  const b = page('b', 'other')
  const store = new BlockStore([a, b])
  const kb = new MemoryKb(store)
  const api = apiCommands({
    kb,
    run: (fn) => {
      const result = kb.tx(fn)
      return { ops: result.ops, result: result.result }
    },
  })
  return { a, b, store, kb, api }
}

function renameUi(store: BlockStore, kb: MemoryKb, id: string, alias: string) {
  const result = kb.tx((tx) => tx.setAliases(id, [alias]))
  store.record(result.undo, null, 'other', Date.now(), { standalone: true })
}

test('API alias takeover rejects undo without consuming history; released alias permits retry and redo', () => {
  const { a, b, store, kb, api } = setup()
  renameUi(store, kb, a.id, 'new')
  assert.equal(store.undoStack.depth(), 1)
  assert.equal(api.apiUpdateBlock({ block: { id: b.id }, aliases: ['OLD'] }).ok, true)

  const before = store.find(a.id)!.props._aliases
  assert.equal(store.undo(null, null), null)
  assert.equal(store.undoStack.depth(), 1)
  assert.equal(store.undoStack.redoDepth(), 0)
  assert.deepEqual(store.find(a.id)!.props._aliases, before)
  assert.equal(store.aliasState('old').kind, 'owned')
  assert.equal(store.aliasState('old').kind === 'owned' && store.aliasState('old').id, b.id)

  assert.equal(api.apiUpdateBlock({ block: { id: b.id }, aliases: ['other'] }).ok, true)
  assert.ok(store.undo(null, null))
  assert.deepEqual(store.find(a.id)!.props._aliases, ['old'])
  assert.equal(store.undoStack.depth(), 0)
  assert.equal(store.undoStack.redoDepth(), 1)

  assert.equal(api.apiUpdateBlock({ block: { id: b.id }, aliases: ['NEW'] }).ok, true)
  assert.equal(store.redo(null, null), null)
  assert.equal(store.undoStack.depth(), 0)
  assert.equal(store.undoStack.redoDepth(), 1)
  assert.deepEqual(store.find(a.id)!.props._aliases, ['old'])

  assert.equal(api.apiUpdateBlock({ block: { id: b.id }, aliases: ['other'] }).ok, true)
  assert.ok(store.redo(null, null))
  assert.deepEqual(store.find(a.id)!.props._aliases, ['new'])
  assert.equal(store.aliasState('new').kind === 'owned' && store.aliasState('new').id, a.id)
})

test('same-transaction alias exchange is replayable as a whole', () => {
  const { a, b, store, kb } = setup()
  const change = kb.tx((tx) => {
    tx.setAliases(a.id, ['new'])
    tx.setAliases(b.id, ['old'])
  })
  store.record(change.undo, null, 'other', Date.now(), { standalone: true })
  assert.ok(store.undo(null, null))
  assert.deepEqual(store.find(a.id)!.props._aliases, ['old'])
  assert.deepEqual(store.find(b.id)!.props._aliases, ['other'])
  assert.ok(store.redo(null, null))
  assert.deepEqual(store.find(a.id)!.props._aliases, ['new'])
  assert.deepEqual(store.find(b.id)!.props._aliases, ['old'])
})

test('undo restores an alias set while undeleting the same block; deleted aliases stay occupied', async () => {
  const a = page('a', 'old')
  a.props._aliases = ['old', 'keep']
  const b = page('b', 'other')
  const store = new BlockStore([a, b])
  const kb = new MemoryKb(store)
  const change = kb.tx((tx) => {
    tx.setAliases(a.id, ['fresh'])
    tx.remove(a.id)
  })
  store.record(change.undo, null, 'other', Date.now(), { standalone: true })
  assert.ok(store.undo(null, null), 'overlapping current/target alias cells are compared as one target set')
  assert.deepEqual(store.undoLookup().get(a.id)!.props._aliases, ['old', 'keep'])
  assert.equal(store.undoLookup().get(a.id)!.props._deletedAt, undefined)
  assert.ok(store.redo(null, null))
  assert.deepEqual(store.undoLookup().get(a.id)!.props._aliases, ['fresh'])
  assert.notEqual(store.undoLookup().get(a.id)!.props._deletedAt, undefined)

  const partial = new BlockStore([store.undoLookup().get(a.id)!, b])
  partial.setWorkset(partial.blocks, new Set(['a', 'b']))
  partial.setAliasResolver(async (names) => new Map(names.filter((name) => name === 'fresh').map((name) => [name, 'a'])))
  await partial.prepareAlias(['fresh'])
  assert.equal(partial.canReplayAliases([{ e: 'prop', op: 'set', block: 'b', name: '_aliases', value: ['fresh'] }]), false,
    'a soft-deleted block still owns its alias according to BlockAlias lookup')
})

test('partial workset rejects a prepared remote owner but permits its own historical alias', async () => {
  const a = page('a', 'new')
  const store = new BlockStore([a])
  store.setWorkset([a], new Set([a.id]))
  store.setAliasResolver(async () => new Map())
  const kb = new MemoryKb(store)
  await store.prepareAlias(['old'])
  const before = kb.tx((tx) => tx.setAliases(a.id, ['old']))
  store.record(before.undo, null, 'other', Date.now(), { standalone: true })
  await store.prepareAlias(['new'])
  assert.equal(store.aliasState('new').kind, 'absent')
  assert.ok(store.undo(null, null))

  const other = page('local', 'new')
  const gated = new BlockStore([other])
  gated.setWorkset([other], new Set([other.id]))
  gated.setAliasResolver(async (names) => {
    const facts = new Map<string, string>()
    for (const name of names) if (name === 'new') facts.set(name, 'remote-owner')
    return facts
  })
  await gated.prepareAlias(['old'])
  const gatedKb = new MemoryKb(gated)
  const change = gatedKb.tx((tx) => tx.setAliases(other.id, ['old']))
  gated.record(change.undo, null, 'other', Date.now(), { standalone: true })
  await gated.prepareAlias(['new'])
  assert.equal(gated.undo(null, null), null)
  assert.equal(gated.undoStack.depth(), 1)
})
