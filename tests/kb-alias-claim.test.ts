import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { DELETED_AT_PROP, mkBlock, type Block } from '../src/core/model/model.ts'
import { mkTagBlock } from '../src/core/identity/tags.ts'
import { ensureTagInTx } from '../src/core/kb/ensure-tag.ts'
import { ensurePageInTx } from '../src/core/identity/pages.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { AliasClaimError } from '../src/core/kb/unsupported.ts'

const page = (id: string, alias: string): Block => {
  const block = mkBlock(alias)
  block.id = id
  block.props = { _aliases: [alias], _lists: ['page'] }
  return block
}

test('tx rejects a new owner for a trash alias without publishing partial state', () => {
  const deleted = page('deleted', 'held-name')
  deleted.props = { ...deleted.props, [DELETED_AT_PROP]: 1 }
  const other = page('other', 'other-name')
  const store = new BlockStore([deleted, other])
  const kb = new MemoryKb(store)
  const revision = kb.revision()
  const notifications = store.probe.notifyCount
  const undoDepth = store.undoStack.depth()
  assert.deepEqual(kb.aliasState('held-name'), { kind: 'absent' })
  assert.deepEqual(kb.aliasClaimState('held-name'), { kind: 'owned', id: 'deleted', loaded: true })
  assert.throws(() => kb.tx((tx) => tx.setAliases('other', ['held-name'])), AliasClaimError)
  assert.equal(kb.revision(), revision)
  assert.equal(store.probe.notifyCount, notifications, 'rejection publishes no change event')
  assert.equal(store.undoStack.depth(), undoDepth, 'rejection creates no undo entry')
  assert.deepEqual(other.props?._aliases, ['other-name'])
  assert.equal(kb.get('deleted'), undefined)
  assert.equal(kb.resolveAlias('held-name'), undefined)
})

test('tx permits complete same-transaction alias exchange', () => {
  const a = page('a', 'name-a')
  const b = page('b', 'name-b')
  const kb = new MemoryKb(new BlockStore([a, b]))
  kb.tx((tx) => {
    tx.setAliases('a', ['name-b'])
    tx.setAliases('b', ['name-a'])
  })
  assert.equal(kb.resolveAlias('name-a')?.id, 'b')
  assert.equal(kb.resolveAlias('name-b')?.id, 'a')
})

test('restore and restoreAt reject a conflicting pre-existing tree atomically', () => {
  const owner = page('owner', 'reused-name')
  const deleted = page('deleted', 'reused-name')
  deleted.props = { ...deleted.props, [DELETED_AT_PROP]: 1 }
  const store = new BlockStore([owner, deleted])
  const kb = new MemoryKb(store)
  const revision = kb.revision()
  const notifications = store.probe.notifyCount
  const undoDepth = store.undoStack.depth()
  assert.throws(() => kb.tx((tx) => tx.restore('deleted')), AliasClaimError)
  assert.throws(() => kb.tx((tx) => tx.restoreAt('deleted', null, 1)), AliasClaimError)
  assert.equal(kb.revision(), revision)
  assert.equal(store.probe.notifyCount, notifications)
  assert.equal(store.undoStack.depth(), undoDepth)
  assert.equal(kb.get('deleted'), undefined)
  assert.equal(kb.getIncludingDeleted('deleted')?.props?.[DELETED_AT_PROP] !== undefined, true)
  assert.equal(kb.resolveAlias('reused-name')?.id, 'owner')
  assert.equal(store.index.blocks.has('deleted'), false, 'cached active index stays at the pre-tx baseline')
  assert.equal(store.index.all.has('deleted'), true, 'all-block index retains the original trash object')
  assert.deepEqual(kb.aliasClaimState('reused-name'), { kind: 'owned', id: 'owner', loaded: true })
})

test('ensureTagInTx refuses a trash alias while keeping active lookup empty', () => {
  const deletedTag = mkTagBlock('reserved-tag')
  deletedTag.id = 'deleted-tag'
  deletedTag.props = { ...deletedTag.props, [DELETED_AT_PROP]: 1 }
  const kb = new MemoryKb(new BlockStore([deletedTag]))
  assert.equal(kb.resolveAlias('reserved-tag'), undefined)
  assert.equal(kb.findTag('reserved-tag'), undefined)
  assert.equal(kb.aliasClaimState('reserved-tag').kind, 'owned')
  assert.throws(() => kb.tx((tx) => ensureTagInTx(kb, 'reserved-tag', tx)), AliasClaimError)
  assert.equal(kb.roots().length, 1)
  assert.equal(kb.get('deleted-tag'), undefined)
})




test('ensurePageInTx refuses a trash alias but reuses visible aliases', () => {
  const deleted = page('deleted-page', 'reserved-page')
  deleted.props = { ...deleted.props, [DELETED_AT_PROP]: 1 }
  const visible = page('visible-page', 'visible-page')
  const kb = new MemoryKb(new BlockStore([deleted, visible]))

  assert.throws(() => kb.tx((tx) => ensurePageInTx(kb, 'reserved-page', tx)), AliasClaimError)
  const reused = kb.tx((tx) => ensurePageInTx(kb, 'visible-page', tx)).result
  assert.equal(reused?.id, 'visible-page')
  assert.equal(kb.roots().length, 2, 'refusal does not create another page')
})
