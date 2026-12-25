/** 点在哪条结果上：大纲的子块是结果行的后续兄弟，表格与卡片是一层包一层 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { pickedIdAt } from '../src/ui/query/row-pick.ts'

interface Node {
  id?: string
  blk?: boolean
  kids?: Node[]
}

/** 只装 pickedIdAt 用到的那几样 DOM */
class El {
  parentElement: El | null = null
  previousElementSibling: El | null = null
  readonly kids: El[]
  readonly node: Node
  readonly classList: { contains: (c: string) => boolean }
  constructor(node: Node) {
    this.node = node
    this.classList = { contains: (c) => c === 'blk' && node.blk === true }
    this.kids = (node.kids ?? []).map((k) => new El(k))
    this.kids.forEach((k, i) => {
      k.parentElement = this
      k.previousElementSibling = this.kids[i - 1] ?? null
    })
  }
  getAttribute(): string | null {
    return this.node.id ?? null
  }
  closest(): El | null {
    return this.node.id !== undefined ? this : (this.parentElement?.closest() ?? null)
  }
}

const at = (el: El, hits: string[]): string | null => pickedIdAt(el as unknown as Element, (id) => hits.includes(id))

test('大纲：点展开出来的子块，算选中它上面那条结果', () => {
  const sec = new El({ kids: [{ id: 'hit', blk: true, kids: [{}] }, { id: 'child', blk: true, kids: [{}] }] })
  assert.equal(at(sec.kids[0]!.kids[0]!, ['hit']), 'hit')
  assert.equal(at(sec.kids[1]!.kids[0]!, ['hit']), 'hit')
})

test('大纲：上一段的结果不串到这一段', () => {
  const root = new El({ kids: [{ kids: [{ id: 'a', blk: true }] }, { kids: [{ id: 'x', blk: true }] }] })
  assert.equal(at(root.kids[1]!.kids[0]!, ['a']), null)
})

test('卡片：点卡里的一行，算选中这张卡；旁边那张不受牵连', () => {
  const grid = new El({ kids: [{ id: 'a', kids: [{}] }, { id: 'b', kids: [{ id: 'inner', blk: true, kids: [{}] }] }] })
  assert.equal(at(grid.kids[1]!.kids[0]!.kids[0]!, ['a', 'b']), 'b')
  assert.equal(at(grid.kids[0]!.kids[0]!, ['b']), null)
})
