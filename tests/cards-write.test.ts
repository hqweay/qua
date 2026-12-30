/** 写卡记号、分组、全库清单的缓存，和标题卡的范围线。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cardMarkerAt, cardMarkerOnEnter, toggleCloze } from '../src/core/cards/marker.ts'
import { groupCards, rowsOfGroup } from '../src/core/cards/groups.ts'
import { normalizeCardPicks, normalizeCardPrefs, DEFAULT_CARD_PREFS } from '../src/core/cards/prefs.ts'
import { cardRowsOf, type CardRow } from '../src/core/cards/rows.ts'
import { addReview } from '../src/core/cards/write.ts'
import { answersBelow, cardArrowOf, contextRunsOf } from '../src/core/cards/card.ts'
import { dayStartMs, mkJournalBlock } from '../src/core/identity/journal.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { cardRunOf, clozeOf, plainLen, plainText, runAtCell, textRuns, type Run } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { visibleRows } from '../src/core/model/tree.ts'
import { createCardsReader } from '../src/kernel/library/cards.ts'
import { cardScopeRows } from '../src/view/editor/row-meta.ts'
import { payloadToComment, inlinePayloadFromHtml, freshInlineLines } from '../src/view/editor/clipboard-flavor.ts'

const at = (text: string) => cardMarkerAt(textRuns(text), text.length)
const shape = (runs: readonly Run[]): string =>
  runs.map((r) => (r.t === 'card' ? '→' : r.t === 'text' ? (clozeOf(r) ? `[${r.v}]` : r.v) : '*')).join('')

test('行尾 >> 收成箭头，中文符号同样认；前面的空格一起收掉', () => {
  for (const mark of ['>>', '》》', '＞＞']) {
    const hit = at(`法国的首都 ${mark}`)!
    assert.equal(shape(hit.content), '法国的首都→')
    assert.equal(hit.caret, 6)
  }
  assert.equal(shape(at('法国的首都 #card ')!.content), '法国的首都→')
  assert.equal(shape(at('法国的首都 #闪卡 ')!.content), '法国的首都→')
})

test('不该转的不转：没有题目、行中间、行内代码、已经是卡、别的标签', () => {
  assert.equal(at('>>'), null)
  assert.equal(at('  >>'), null)
  assert.equal(cardMarkerAt(textRuns('1 >> 2'), 4), null)
  assert.equal(cardMarkerAt([...textRuns('看 '), ...textRuns('a >>', { code: true })], 6), null)
  assert.equal(cardMarkerAt([...textRuns('问'), cardRunOf(), ...textRuns('答 >>')], 6), null)
  assert.equal(at('法国 #cards '), null)
  assert.equal(at('网址#card '), null)
})

test(':: 考两个方向，;; 考一个；空格或回车才算写完，中文符号同样认', () => {
  for (const [mark, dir] of [['::', 'both'], ['：：', 'both'], [';;', 'forward'], ['；；', 'forward']] as const) {
    for (const hit of [at(`汉堡包 ${mark} `)!, cardMarkerOnEnter(textRuns(`汉堡包${mark}`))!]) {
      assert.equal(shape(hit.content), '汉堡包→')
      assert.equal(cardArrowOf(hit.content)!.dir, dir)
      assert.equal(hit.caret, 4)
    }
    assert.equal(at(`汉堡包${mark}`), null, '还没按空格：可能是 std:: 这样的字')
  }
  assert.equal(at('std::vector '), null)
  assert.equal(at(':: '), null)
  assert.equal(cardMarkerOnEnter(textRuns('普通一行')), null)
  assert.equal(cardMarkerOnEnter([...textRuns('问'), cardRunOf(), ...textRuns('答;;')]), null)
})

test('答案整个在下面才朝下指；给别的卡当上下文时不替自己报答案', () => {
  const line = (runs: Run[], kids: Block[] = []): Block => {
    const b = mkBlock('')
    b.content = runs
    b.children = kids
    return b
  }
  const kid = mkBlock('煎肉')
  assert.equal(answersBelow(line([...textRuns('配料'), cardRunOf()], [kid])), true)
  assert.equal(answersBelow(line([...textRuns('配料'), cardRunOf()])), false)
  assert.equal(answersBelow(line([...textRuns('配料'), cardRunOf(), ...textRuns('肉')], [kid])), false)
  assert.equal(answersBelow(line([...textRuns('配料'), cardRunOf('both')], [kid])), false)
  assert.equal(shape(contextRunsOf(line([...textRuns('汉堡包'), cardRunOf('both'), ...textRuns('肉夹馍')]))), '汉堡包')
  assert.equal(shape(contextRunsOf(line(textRuns('普通一行')))), '普通一行')
})

test('{{ }} 收成挖空，花括号不留；空的、没写完的不转', () => {
  const hit = at('首都是{{北京}}')!
  assert.equal(shape(hit.content), '首都是[北京]')
  assert.equal(hit.caret, 5)
  assert.equal(shape(cardMarkerAt(textRuns('｛｛北京｝｝是首都'), 6)!.content), '[北京]是首都')
  assert.equal(at('{{}}'), null)
  assert.equal(at('{{ }}'), null)
  assert.equal(at('没有开头}}'), null)
})

test('划选挖空再划一次取消；只选中答案的一半也整处取消；跨答案内外不动', () => {
  const once = toggleCloze(textRuns('首都是北京'), 3, 5)!
  assert.equal(shape(once), '首都是[北京]')
  assert.equal(shape(toggleCloze(once, 3, 4)!), '首都是北京')
  assert.equal(toggleCloze(once, 2, 4), null)
  assert.equal(toggleCloze([...textRuns('问'), cardRunOf(), ...textRuns('答')], 0, 3), null)
})

test('剪贴板带得走箭头和挖空，贴回来是新卡', () => {
  const line: Run[] = [...toggleCloze(textRuns('首都是北京'), 3, 5)!, cardRunOf('both'), ...textRuns('答')]
  const back = inlinePayloadFromHtml(payloadToComment({ kind: 'inline', lines: [line] }))
  assert.ok(back)
  const lines = freshInlineLines(back.lines)
  assert.equal(shape(lines[0]!), '首都是[北京]→答')
  assert.notEqual(cardArrowOf(lines[0]!)!.id, cardArrowOf(line)!.id)
  assert.notEqual(clozeOf(runAtCell(lines[0]!, 3)!), clozeOf(runAtCell(line, 3)!))
})

/* ---------------------------------------------------------------- 分组 */

const NOW = dayStartMs('2026-03-10') + 9 * 3_600_000
const DAY = 86_400_000
const row = (id: string, over: Partial<CardRow>): CardRow => ({
  id, block: id, kind: 'forward', front: id, back: '', home: 'x', homeTitle: '页', tags: [], inlineTags: [], created: NOW, seq: 0, ...over,
})
const names = (rows: CardRow[], by: Parameters<typeof groupCards>[1]): string[] =>
  groupCards(rows, by, { docs: [{ id: 'f', title: '科学', kids: [{ id: 'd', title: '光合作用', kids: [] }, { id: 'empty', title: '空的', kids: [] }] }], tagName: (id) => (id === 't' ? '考试' : undefined), now: NOW })
    .map((g) => `${g.label}:${rowsOfGroup(g).length}`)

test('按文件夹分：下级算进上级、空的不列、日记按月、不在资料库的归「页面」', () => {
  const rows = [row('a', { home: 'd' }), row('b', { home: 'j', day: '2026-03-01' }), row('c', { home: 'j2', day: '2026-02-01' }), row('p', {})]
  assert.deepEqual(names(rows, 'doc'), ['科学:1', '日记:2', '页面:1'])
})

test('按标签分：行内标签也算；库里没有的标签当没有', () => {
  assert.deepEqual(names([row('a', { tags: ['t'] }), row('b', { inlineTags: ['t'] }), row('c', { tags: ['gone'] })], 'tag'), ['考试:2', '没有标签:1'])
})

test('按标签分：同一标签来自块标签和行内标签时卡片只出现一次', () => {
  const card = row('a', { tags: ['t'], inlineTags: ['t'] })
  const groups = groupCards([card], 'tag', {
    docs: [],
    tagName: (id) => (id === 't' ? '考试' : undefined),
    now: NOW,
  })
  assert.deepEqual(rowsOfGroup(groups[0]!), [card])
})

test('按日期分：拖了几天的算今天；今天、明天、本月、上个月各归各的', () => {
  const memory = (due: number): CardRow['memory'] => ({ due, stability: 1, difficulty: 5, phase: 'review', step: 0, days: 3, reps: 1, lapses: 0 })
  const due = [row('late', { memory: memory(NOW - 5 * DAY) }), row('t', { memory: memory(NOW + DAY) }), row('m', { memory: memory(NOW + 9 * DAY) }), row('n', {})]
  assert.deepEqual(names(due, 'due'), ['今天:1', '明天:1', '本月晚些时候:1', '还没学:1'])
  const made = [row('a', {}), row('b', { created: NOW - DAY }), row('c', { created: NOW - 5 * DAY }), row('d', { created: NOW - 20 * DAY }), row('e', { created: NOW - 60 * DAY })]
  assert.deepEqual(names(made, 'created'), ['今天:1', '昨天:1', '本月早些时候:1', '上个月:1', '2026年1月:1'])
})

/* ---------------------------------------------------------------- 全库清单 */

const forest = (): Block[] => {
  const page = mkBlock('', { props: { _lists: ['page'], _aliases: ['生物'], _tags: ['t'] } })
  const card = mkBlock([...textRuns('光合作用在哪'), cardRunOf(), ...textRuns('叶绿体')])
  page.children = [card]
  const day = mkJournalBlock('2026-03-01')
  day.children = [mkBlock([...textRuns('单词'), cardRunOf(), ...textRuns('意思')])]
  return [page, day]
}

test('清单认得出所在页面、日记日期、页面上的标签', () => {
  const kb = new MemoryKb(new BlockStore(forest()))
  const rows = cardRowsOf(kb.store.blocks, 0.9, (id) => kb.get(id), (b) => plainText(b.content))
  assert.deepEqual(rows.map((r) => [r.front, r.back, r.day, r.tags]), [['光合作用在哪', '叶绿体', undefined, ['t']], ['单词', '意思', '2026-03-01', []]])
})

test('宿主按版本缓存：没变化只回记号，评过分才重发', () => {
  const store = new BlockStore(forest())
  const kb = new MemoryKb(store)
  const model = { store, kb, ws: null as never, rev: 0 }
  const read = createCardsReader(() => model)
  const first = read(0.9, null)
  assert.equal(first.rows!.length, 2)
  model.rev++
  assert.equal(read(0.9, first.tag).rows, undefined, '改了别的东西，卡没变')
  const { block, id } = first.rows![0]!
  kb.tx((tx) => addReview(tx, kb.get(block)!, id, 4, NOW, 0.9))
  model.rev++
  const next = read(0.9, first.tag)
  assert.notEqual(next.tag, first.tag)
  assert.ok(next.rows![0]!.memory)
})

test('标题卡的范围线只画到下一个标题；答案写在同一行就不画', () => {
  const h = (text: string, arrow: boolean, back = ''): Block =>
    mkBlock([...textRuns(text), ...(arrow ? [cardRunOf()] : []), ...textRuns(back)], { props: { _style: 'h' } })
  const [a, b, c, d, e] = [mkBlock('一'), mkBlock('二'), mkBlock('三'), mkBlock('四'), mkBlock('五')]
  b!.children = [c!]
  const roots = [h('卡', true), a!, b!, h('别的', false), d!, h('同一行', true, '答'), e!]
  const rows = visibleRows({ roots, folded: {} } as never)
  assert.deepEqual([...cardScopeRows(rows)], [a!.id, b!.id, c!.id])
})

test('偏好坏一格只回落那一格；坏的常用范围丢掉', () => {
  assert.equal(normalizeCardPrefs({ notes: 'ask' }).notes, 'ask')
  assert.equal(normalizeCardPrefs({ notes: 1 }).notes, 'answer')
  assert.deepEqual(normalizeCardPrefs({ newPerDay: -3, retention: 2, mode: 'order' }), { ...DEFAULT_CARD_PREFS, mode: 'order' })
  assert.equal(normalizeCardPicks([{ id: 'a', name: '考前', scopes: [{ k: 'tag', id: 't' }] }, { id: 'b', name: '坏的', scopes: [{ k: 'doc' }] }, 3]).length, 1)
  assert.equal(plainLen([]), 0)
})
