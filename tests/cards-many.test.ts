/** 一块多卡：挖空合并与拆开、分点一条一张、换个问法。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asksOf, isAskList, putAsk } from '../src/core/cards/asks.ts'
import { autoTagOf, cardKeyOf, cardsOf } from '../src/core/cards/card.ts'
import { withCardTagCleanup } from '../src/view/editor/card-ops.ts'
import { addTagId, mkTagBlock, tagIdsOf } from '../src/core/identity/tags.ts'
import { clozeIdsOf, mergeClozes, splitCloze } from '../src/core/cards/marker.ts'
import { isQuiz, patchQuiz } from '../src/core/cards/masks.ts'
import { normalizeCardPrefs } from '../src/core/cards/prefs.ts'
import { cardRowsOf } from '../src/core/cards/rows.ts'
import { addReview } from '../src/core/cards/write.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, writeBlockContent, type Block } from '../src/core/model/model.ts'
import { cardRunOf, plainText, setCloze, textRuns } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { cloneSubtree } from '../src/core/model/tree.ts'

const rowsOf = (kb: MemoryKb) => cardRowsOf(kb.store.blocks, 0.9, (id) => kb.get(id), () => '页')
/** 甲乙丙丁戊：甲、丙、戊各挖一处 */
const three = () => setCloze(setCloze(setCloze(textRuns('甲乙丙丁戊'), 0, 1, 'a'), 2, 3, 'b'), 4, 5, 'c')
const list = (each: boolean, ...items: string[]): Block => {
  const b = mkBlock([...textRuns('配料'), cardRunOf()], { props: each ? { _quiz: { each: true } } : {} })
  b.children = items.map((x) => mkBlock(x))
  return b
}

test('挑几处合成一张：没挑的不动，沿用排在最前那处的进度', () => {
  const b = mkBlock(three())
  const kb = new MemoryKb(new BlockStore([b]))
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, 'a', 3, 1000, 0.9))
  kb.tx((tx) => tx.patch(b.id, (x) => { x.content = mergeClozes(x.content, ['c', 'a'])! }))
  const live = kb.get(b.id)!
  assert.equal(plainText(live.content), '甲乙丙丁戊')
  assert.deepEqual(clozeIdsOf(live.content), ['a', 'b'])
  const [first, second] = rowsOf(kb)
  assert.deepEqual([first!.front, first!.back, first!.memory !== undefined], ['［…］乙丙丁［…］', '甲、戊', true])
  assert.deepEqual([second!.back, second!.memory], ['丙', undefined])
})

test('只剩一处、或挑的不在这一行：不合', () => {
  assert.equal(mergeClozes(three(), ['a']), null)
  assert.equal(mergeClozes(three(), ['a', 'x']), null)
})

test('拆开：第一处留着原来的卡，其余是新卡；没合过的不拆', () => {
  const merged = mergeClozes(three(), ['a', 'b', 'c'])!
  assert.deepEqual(clozeIdsOf(merged), ['a'])
  const ids = clozeIdsOf(splitCloze(merged, 'a')!)
  assert.equal(ids.length, 3)
  assert.equal(ids[0], 'a')
  assert.equal(splitCloze(three(), 'a'), null)
})

test('分点一条一张：卡跟着那一条走，换顺序进度不丢；关掉就回到整串一张', () => {
  const b = list(true, '煎肉', '生菜', '')
  const kb = new MemoryKb(new BlockStore([b]))
  assert.deepEqual(rowsOf(kb).map((r) => r.back), ['煎肉', '生菜'])
  const id = cardsOf(kb.get(b.id)!, [])[1]!.id
  assert.equal(cardKeyOf(id), id.split('/')[0])
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, id, 3, 1000, 0.9))
  kb.tx((tx) => tx.move(b.children[1]!.id, b.id, 0))
  assert.deepEqual(rowsOf(kb).map((r) => [r.back, r.memory !== undefined]), [['生菜', true], ['煎肉', false]])
  kb.tx((tx) => tx.clearProp(b.id, '_quiz'))
  assert.deepEqual(rowsOf(kb).map((r) => r.kind), ['forward'])
})

test('只有一条、或答案写在同一行：开了「一条一张」也还是一张', () => {
  assert.deepEqual(cardsOf(list(true, '煎肉'), []).map((c) => c.kind), ['forward'])
  const inline = list(true, '一', '二')
  inline.content = [...textRuns('配料'), cardRunOf(), ...textRuns('肉')]
  assert.deepEqual(cardsOf(inline, []).map((c) => c.kind), ['forward'])
})

test('换个问法：答案是这一块；材料进回收站题也停，恢复就回来；副本从零学起', () => {
  const b = mkBlock('光反应放出氧气', { props: { _asks: putAsk([], null, ' 为什么  冒气泡？ ') } })
  const kb = new MemoryKb(new BlockStore([b]))
  const [row] = rowsOf(kb)
  assert.deepEqual([row!.kind, row!.front, row!.back], ['ask', '为什么 冒气泡？', '光反应放出氧气'])
  kb.tx((tx) => addReview(tx, kb.get(b.id)!, row!.id, 3, 1000, 0.9))
  kb.tx((tx) => tx.remove(b.id))
  assert.equal(rowsOf(kb).length, 0)
  kb.tx((tx) => tx.restore(b.id))
  assert.ok(rowsOf(kb)[0]!.memory)
  const copy = cloneSubtree(kb.get(b.id)!).block
  assert.equal(asksOf(copy)[0]!.q, '为什么 冒气泡？')
  assert.notEqual(asksOf(copy)[0]!.id, row!.id)
})

test('改题、删题、空题不收；落盘形状挡坏数据', () => {
  const one = putAsk([], null, '甲')
  assert.deepEqual(putAsk(one, one[0]!.id, '乙').map((a) => a.q), ['乙'])
  assert.deepEqual(putAsk(one, one[0]!.id, '  '), [])
  assert.deepEqual(putAsk(one, null, ''), one)
  assert.deepEqual([isAskList(one), isAskList([]), isAskList([{ id: 'a', q: ' ' }]), isAskList([...one, ...one])], [true, false, false, false])
})

test('自动标签只看箭头方向和挂在谁下面', () => {
  const names = { both: '概念', under: '描述' }
  const line = (dir?: 'forward' | 'back' | 'both'): Block => mkBlock(dir ? [...textRuns('问'), cardRunOf(dir), ...textRuns('答')] : '普通')
  assert.equal(autoTagOf(line('both'), null, names), '概念')
  assert.equal(autoTagOf(line('forward'), line('both'), names), '描述')
  assert.equal(autoTagOf(line('both'), line('both'), names), '概念')
  assert.equal(autoTagOf(line('forward'), line('forward'), names), '')
  assert.equal(autoTagOf(line('forward'), null, names), '')
  assert.equal(autoTagOf(line(), line('both'), names), '')
  assert.equal(normalizeCardPrefs({ autoTag: 1, tagBoth: ' 甲 ', tagUnder: 3 }).autoTag, false)
  assert.deepEqual(((p) => [p.tagBoth, p.tagUnder])(normalizeCardPrefs({ tagBoth: ' 甲 ', tagUnder: 3 })), ['甲', ''])
})

test('删双向箭头只摘双向自动标签，保留另一类标签和用户标签；撤销恢复', () => {
  const bothTag = mkTagBlock('概念')
  const underTag = mkTagBlock('描述')
  const userTag = mkTagBlock('手工')
  const b = mkBlock([...textRuns('问'), cardRunOf('both'), ...textRuns('答')])
  for (const tag of [bothTag, underTag, userTag]) addTagId(b, tag.id)
  const store = new BlockStore([bothTag, underTag, userTag, b])
  const kb = new MemoryKb(store)
  const ed = { store, events: { cardTags: () => ({ both: '概念', under: '描述' }) } }
  const changed = kb.tx((tx) => withCardTagCleanup(ed, tx).patch(b.id, (live) => {
    writeBlockContent(live, live.content.filter((r) => r.t !== 'card'))
  }))
  assert.deepEqual(tagIdsOf(kb.get(b.id)!), [underTag.id, userTag.id])
  store.record(changed.undo, null, 'other', 1)
  assert.ok(store.undo('test', null))
  assert.deepEqual(tagIdsOf(kb.get(b.id)!), [bothTag.id, underTag.id, userTag.id])
  assert.ok(kb.get(b.id)!.content.some((r) => r.t === 'card' && r.dir === 'both'))
})

test('划选覆盖双向卡下的子单向卡，只摘子卡自动标签', () => {
  const bothTag = mkTagBlock('概念')
  const underTag = mkTagBlock('描述')
  const userTag = mkTagBlock('手工')
  const parent = mkBlock([...textRuns('总题'), cardRunOf('both'), ...textRuns('总答')])
  const child = mkBlock([...textRuns('子题'), cardRunOf('forward'), ...textRuns('子答')])
  addTagId(parent, bothTag.id)
  for (const tag of [underTag, bothTag, userTag]) addTagId(child, tag.id)
  parent.children = [child]
  const store = new BlockStore([bothTag, underTag, userTag, parent])
  const kb = new MemoryKb(store)
  const ed = { store, events: { cardTags: () => ({ both: '概念', under: '描述' }) } }
  kb.tx((tx) => withCardTagCleanup(ed, tx).patch(child.id, (live) => {
    writeBlockContent(live, textRuns('被选区覆盖'))
  }))
  assert.deepEqual(tagIdsOf(kb.get(child.id)!), [bothTag.id, userTag.id])
  assert.deepEqual(tagIdsOf(kb.get(parent.id)!), [bothTag.id])
})

test('自动标签关闭时正文移除箭头不动任何标签', () => {
  const autoTag = mkTagBlock('概念')
  const userTag = mkTagBlock('手工')
  const b = mkBlock([...textRuns('问'), cardRunOf('both'), ...textRuns('答')])
  addTagId(b, autoTag.id)
  addTagId(b, userTag.id)
  const store = new BlockStore([autoTag, userTag, b])
  const kb = new MemoryKb(store)
  const ed = { store, events: { cardTags: () => null } }
  kb.tx((tx) => withCardTagCleanup(ed, tx).patch(b.id, (live) => {
    writeBlockContent(live, live.content.filter((r) => r.t !== 'card'))
  }))
  assert.deepEqual(tagIdsOf(kb.get(b.id)!), [autoTag.id, userTag.id])
})

test('抽法两格各改各的；都没了整条不留', () => {
  const b = mkBlock('', { props: { _quiz: { rest: 'show' } } })
  assert.deepEqual(patchQuiz(b, { each: true }), { rest: 'show', each: true })
  assert.equal(patchQuiz(b, { rest: undefined }), null)
  assert.deepEqual([isQuiz({ each: true }), isQuiz({ each: false }), isQuiz({})], [true, false, false])
})
