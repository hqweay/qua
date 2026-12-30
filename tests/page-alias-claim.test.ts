import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { aliasClaimBlockReason } from '../src/core/kb/alias-gate.ts'
import { pageCommands } from '../src/app/commands/page.ts'
import type { PageDeps } from '../src/app/commands/types.ts'

function namedPage(id: string, name: string): Block {
  const block = mkBlock(name, { props: { _aliases: [name], _lists: ['page'] } })
  block.id = id
  return block
}

function setup() {
  const deleted = namedPage('deleted', 'same-name')
  const live = namedPage('live', 'live-name')
  const store = new BlockStore([deleted, live])
  const kb = new MemoryKb(store)
  kb.tx((tx) => tx.remove(deleted.id))
  const toasts: string[] = []
  let writes = 0
  const commands = pageCommands({
    kb,
    run: (fn) => {
      const result = kb.tx(fn)
      return { ops: result.ops, result: result.result }
    },
    toast: (message) => toasts.push(message),
    caretBlockId: () => live.id,
    activeId: () => live.id,
    refreshTitle: () => undefined,
    refreshList: () => undefined,
    saveNow: () => undefined,
    write: (_id, mutate) => {
      writes++
      mutate()
    },
  } as unknown as PageDeps)
  return { commands, kb, live, deleted, toasts, writes: () => writes }
}

test('createTag and insertTag refuse a soft-deleted alias without creating a second owner', () => {
  const { commands, kb, deleted, toasts } = setup()
  commands.createTag('same-name')
  commands.insertTag('same-name')
  assert.equal(kb.get('deleted'), undefined)
  assert.equal(kb.getIncludingDeleted(deleted.id)?.props._deletedAt !== undefined, true)
  assert.equal(kb.tags().some((tag) => tag.id !== deleted.id && tag.props._aliases?.includes('same-name')), false)
  assert.equal(kb.resolveAlias('same-name'), undefined)
  assert.equal(toasts.length, 2)
  assert.ok(toasts.every((message) => message.includes('回收站中已有这个名字')))
})

test('renamePage refuses a soft-deleted alias before writing or navigating to it', () => {
  const { commands, kb, live, deleted, toasts, writes } = setup()
  commands.renamePage(live.id, 'same-name')
  assert.deepEqual(kb.get(live.id)?.props._aliases, ['live-name'])
  assert.equal(kb.resolveAlias('same-name'), undefined)
  assert.equal(kb.getIncludingDeleted(deleted.id)?.props._deletedAt !== undefined, true)
  assert.equal(writes(), 0)
  assert.equal(toasts.length, 1)
  assert.match(toasts[0]!, /回收站中已有这个名字/)
})

test('a child hidden by its deleted ancestor is reported as a trash claim', () => {
  const root = namedPage('deleted-root', 'root-name')
  const hidden = namedPage('hidden-child', 'same-name')
  root.children.push(hidden)
  const live = namedPage('live', 'live-name')
  const kb = new MemoryKb(new BlockStore([root, live]))
  kb.tx((tx) => tx.remove(root.id))
  assert.equal(kb.getIncludingDeleted(hidden.id)?.props._deletedAt, undefined)
  assert.deepEqual(kb.aliasState('same-name'), { kind: 'absent' })
  assert.deepEqual(kb.aliasClaimState?.('same-name'), { kind: 'owned', id: hidden.id, loaded: true })
  assert.equal(aliasClaimBlockReason(kb, 'same-name'), 'trash')

  const toasts: string[] = []
  const commands = pageCommands({
    kb,
    run: (fn) => {
      const result = kb.tx(fn)
      return { ops: result.ops, result: result.result }
    },
    toast: (message) => toasts.push(message),
    caretBlockId: () => live.id,
    activeId: () => live.id,
  } as unknown as PageDeps)
  commands.insertTag('same-name')
  assert.equal(kb.resolveAlias('same-name'), undefined)
  assert.match(toasts[0]!, /回收站中已有这个名字/)
})

test('extractToPage refuses a name still claimed by a tombstone', () => {
  const deleted = namedPage('deleted', 'same-name')
  const parent = mkBlock('parent')
  const child = mkBlock('same-name')
  parent.children.push(child)
  const kb = new MemoryKb(new BlockStore([deleted, parent]))
  kb.tx((tx) => tx.remove(deleted.id))
  const toasts: string[] = []
  const commands = pageCommands({ kb, toast: (message) => toasts.push(message) } as unknown as PageDeps)
  assert.equal(commands.extractToPage(child.id), false)
  assert.equal(kb.get(child.id)?.props?._aliases, undefined)
  assert.equal(kb.resolveAlias('same-name'), undefined)
  assert.match(toasts[0]!, /回收站中已有这个名字/)
})
