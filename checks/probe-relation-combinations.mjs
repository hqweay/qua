/** Run separately from the unit suite. Each nonempty subset must survive editing and equal the sample union. */
import assert from 'node:assert/strict'
import { evaluate } from '../docs/relation-filter/model.ts'
import { sample, sampleIndex, tagId } from '../docs/relation-filter/sample.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { specOfTree, tagPathRow, treeNodeOfRow, treeOfSpec } from '../src/core/query/query-tree.ts'
import { TAG_PATHS } from '../src/core/query/tag-paths.ts'
import { relationChoice, tagPathOrder } from '../src/ui/query/relation-menu.ts'

const ids = Object.keys(TAG_PATHS)
assert.equal(ids.length, 17)
assert.deepEqual([...tagPathOrder].sort(), ids.toSorted())
const kb = new MemoryKb(new BlockStore(sample))
const endpoints = tagPathOrder.map((path) => evaluate(sampleIndex, tagId, ids.indexOf(path) + 1).map((hit) => hit.id))
const bySelectionSize = Array.from({ length: ids.length + 1 }, () => 0)
const watch = ['record-watch-galaxy', 'record-watch-moon']
let combinations = 0
let combinedWithWatch = 0

for (let mask = 1; mask < 2 ** ids.length; mask++) {
  const paths = []
  const expected = new Set()
  for (const [i, path] of tagPathOrder.entries()) {
    if (!(mask & (1 << i))) continue
    paths.push(path)
    for (const id of endpoints[i]) expected.add(id)
  }
  const where = treeNodeOfRow(tagPathRow(tagId, paths))
  const draft = treeOfSpec(JSON.parse(JSON.stringify({ where })))
  assert.equal(draft.root.items.length, 1)
  const leaf = draft.root.items[0]
  assert.equal(leaf.kind, 'leaf')
  const choice = paths.length === 1 ? paths[0] : paths.length === ids.length ? 'allPaths' : 'multiPaths'
  assert.equal(relationChoice(leaf.row).current, choice)
  const saved = specOfTree(draft)
  const refs = paths.map((path) => ({ related: { to: tagId, path } }))
  assert.deepEqual(saved.where, paths.length === 1 ? refs[0] : { any: refs })
  const actual = kb.query(saved).map((hit) => hit.blockId)
  assert.deepEqual(actual.sort(), [...expected].sort(), paths.join(', '))
  bySelectionSize[paths.length]++
  combinations++
  if (paths.length === 10 || paths.length === ids.length) {
    const extra = treeOfSpec({ where: { all: [where, { tag: 'tag-watch' }] } })
    const filtered = kb.query(specOfTree(extra)).map((hit) => hit.blockId)
    assert.deepEqual(filtered.sort(), watch.filter((id) => expected.has(id)))
    combinedWithWatch++
  }
}
assert.equal(combinations, 131071)
assert.equal(combinedWithWatch, 19449)
console.log(JSON.stringify({ node: process.version, combinations, bySelectionSize, combinedWithWatch }))
