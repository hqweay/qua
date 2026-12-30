import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { fingerprint, rebuild } from '../src/core/infra/index-port.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import type { Op } from '../src/core/kb/types.ts'

function block(id: string, aliases: string[], children: Block[] = []): Block {
  const b = mkBlock(id, { props: { _aliases: aliases }, children })
  b.id = id
  return b
}

const aliasSet = (id: string, names: string[]): Op => ({
  e: 'prop', op: 'set', block: id, name: '_aliases', value: names, at: 1,
})

test('soft-deleted names remain claimed while active lookup stays hidden', () => {
  const root = block('root', ['Root Name'], [block('child', ['Child Name'])])
  const store = new BlockStore([root, block('other', ['Other'])])
  const kb = new MemoryKb(store)
  kb.tx((tx) => tx.remove(root.id))

  assert.equal(store.aliasState('root name').kind, 'absent')
  assert.deepEqual(store.aliasClaimState('ROOT NAME'), { kind: 'owned', id: root.id, loaded: true })
  assert.deepEqual(store.aliasClaimState('child name'), { kind: 'owned', id: 'child', loaded: true })
  assert.equal(store.canApplyAliases([aliasSet('other', ['root name'])]), false)
  assert.equal(store.canApplyAliases([aliasSet('other', ['child name'])]), false)
  assert.equal(store.canApplyAliases([{ e: 'block', id: root.id, op: 'exist', state: 'present', at: 2 }]), true)

  const reversed = new BlockStore([block('deleted-first', ['same']), block('active-second', ['same'])])
  const reversedKb = new MemoryKb(reversed)
  reversedKb.tx((tx) => tx.remove('deleted-first'))
  assert.equal(reversed.aliasClaimState('same').id, 'deleted-first')
  assert.equal(reversed.canApplyAliases([{ e: 'block', id: 'deleted-first', op: 'exist', state: 'present', at: 3 }]), false,
    'restoring a deleted first claimant cannot duplicate an active later claimant')
  reversedKb.purgeTrash(['deleted-first'])
  assert.equal(reversed.index.aliasClaims.get('same'), 'active-second', 'purge promotes the remaining known owner')
  assert.equal(fingerprint(reversed.index), fingerprint(rebuild(reversed.blocks)), 'purge increment matches a full rebuild')
})

test('same-batch release and exchange are allowed; purge releases a deleted subtree claim', () => {
  const a = block('a', ['old'])
  const b = block('b', ['other'])
  const store = new BlockStore([a, b])
  assert.equal(store.canApplyAliases([aliasSet('b', ['OLD'])]), false, 'case-folded live owner blocks a direct claim')
  assert.equal(store.canApplyAliases([aliasSet('a', ['new']), aliasSet('b', ['OLD'])]), true)
  const swapKb = new MemoryKb(store)
  swapKb.tx((tx) => {
    tx.setAliases(a.id, ['new'])
    tx.setAliases(b.id, ['OLD'])
  })
  assert.equal(store.index.aliasClaims.get('old'), b.id)
  assert.equal(store.index.aliasClaims.get('new'), a.id)

  const root = block('trash', ['old'], [block('trash-child', ['child-old'])])
  const deleted = new BlockStore([root, block('claimant', ['claimant'])])
  const kb = new MemoryKb(deleted)
  kb.tx((tx) => tx.remove(root.id))
  const purgeThenClaim: Op[] = [
    { e: 'block', id: root.id, op: 'exist', state: 'purged', at: 3 },
    aliasSet('claimant', ['child-old']),
  ]
  assert.equal(deleted.canApplyAliases(purgeThenClaim), true)
})

test('prepared unloaded trash owner is an occupied address in a partial workset', async () => {
  const local = block('local', ['local-name'])
  const store = new BlockStore([local])
  store.setWorkset([local], new Set([local.id]))
  store.setAliasResolver(async (names) => new Map(names.filter((name) => name === 'buried').map((name) => [name, 'remote-trash'])))
  await store.prepareAlias(['buried'])
  assert.deepEqual(store.aliasClaimState('Buried'), { kind: 'owned', id: 'remote-trash', loaded: false })
  assert.equal(store.canApplyAliases([aliasSet(local.id, ['buried'])]), false)
})

test('restoring a parent does not reactivate a deleted child or release its address', () => {
  const root = block('root', ['root-name'], [block('child', ['child-name'])])
  const other = block('other', ['other-name'])
  const store = new BlockStore([root, other])
  const kb = new MemoryKb(store)
  kb.tx((tx) => tx.remove('child'))
  kb.tx((tx) => tx.remove('root'))

  assert.equal(store.canApplyAliases([
    { e: 'block', id: 'root', op: 'exist', state: 'present', at: 4 },
    aliasSet('other', ['child-name']),
  ]), false)
  kb.tx((tx) => tx.restore('root'))
  assert.equal(store.aliasState('root-name').kind, 'owned')
  assert.equal(store.aliasState('child-name').kind, 'absent')
  assert.deepEqual(store.aliasClaimState('child-name'), { kind: 'owned', id: 'child', loaded: true })
})
