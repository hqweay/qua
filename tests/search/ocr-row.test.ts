/**
 * **`ocr` 来源行**：它住索引面的同一套来源机制里（一行一块、独立 BM25），
 * 但文本来自**组合投影**（块 × 资产文本），不是块投影。
 *
 * 判据：
 *   · 注入了文本 ⇒ 产一行；没有注入（扫描降级）⇒ 不产行（能力差异，不假装）；
 *   · 文本变空 ⇒ 旧行被摘掉（不是留一行空词）；
 *   · 命中解释（`matchSourcesOf`）与索引共用同一份投影。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../../src/core/model/model.ts'
import { matchSourcesOf } from '../../src/core/search/match-source.ts'
import { bodiesOf, buildFtsWrites, sourceTextsOf } from '../../src/core/search/rows.ts'
import { ftsRowKey } from '../../src/core/search/sources.ts'
import type { TokenizedText } from '../../src/core/search/tokenizer.ts'
import { SearchIndexer, tokenizeManyWith } from '../../src/app/search/indexer.ts'

const H = 'a'.repeat(64)
const texts = new Map([[H, '合同号 123']])
const textOf = (hash: string): string | undefined => texts.get(hash)

function imageBlock() {
  const b = mkBlock('截图')
  b.props = { _asset: H }
  return b
}

const token = (s: string): TokenizedText => ({ seg: s, chars: s, pinyin: '' })

test('注入文本 ⇒ 一行 ocr；不注入 ⇒ 没有这一行', () => {
  const b = imageBlock()
  const get = (id: string) => (id === b.id ? b : undefined)
  const withOcr = sourceTextsOf([b.id], get, textOf)
  assert.deepEqual(
    withOcr.filter((r) => r.key === ftsRowKey(b.id, 'ocr')),
    [{ key: ftsRowKey(b.id, 'ocr'), text: '合同号 123' }],
  )
  assert.equal(sourceTextsOf([b.id], get).some((r) => r.key.endsWith('\u0000ocr')), false)
})

test('命中解释走同一份投影：来路是「ocr」、片段是图内文字', () => {
  const b = imageBlock()
  const get = (id: string) => (id === b.id ? b : undefined)
  const hits = matchSourcesOf(get, b.id, '合同号', textOf)
  assert.deepEqual(hits, [{ source: 'ocr', text: '合同号 123', terms: ['合同号'] }])
  // 没有 OCR 文本时，正文不含词 ⇒ 没有来路
  assert.deepEqual(matchSourcesOf(get, b.id, '合同号'), [])
})

test('文本变空 ⇒ 旧行被摘掉（drop 走同一套 buildFtsWrites）', () => {
  const b = imageBlock()
  const key = ftsRowKey(b.id, 'ocr')
  const insert = buildFtsWrites(
    { index: new Map([['ocr', new Set([b.id])]]), remove: new Map() },
    new Map([[key, token('合同号')]]),
    new Map(),
    0,
    new Map(),
  )
  assert.equal(insert.writes.filter((w) => w.table === 'BlockFTS').length, 1)
  assert.equal(insert.map.get(key), 1)
  assert.deepEqual(bodiesOf([]).size, 0)

  const drop = buildFtsWrites(
    { index: new Map(), remove: new Map([['ocr', new Set([b.id])]]) },
    new Map(),
    new Map([[key, 1]]),
    1,
    new Map(),
  )
  assert.deepEqual(
    drop.writes.map((w) => `${w.table}:${w.op}`),
    ['BlockFTS:delete', 'BlockCand:delete', 'BlockFTSMap:delete'],
  )
  assert.equal(drop.map.has(key), false)
})

test('索引器的 OCR 重铺计划：写 ocr 行与映射、水位；apply 之后内存映射可查', async () => {
  const b = imageBlock()
  const ws = { blocks: [b], activeId: '', savedAt: 1 }
  const indexer = new SearchIndexer(
    { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: 't' },
    tokenizeManyWith((t) => token(t)),
    { ocrTextOf: textOf },
  )
  const plan = await indexer.planOcrTexts(ws, [b.id])
  assert.ok(plan)
  const mapped = plan.writes.find((w) => w.table === 'BlockFTSMap' && w.key.source === 'ocr')
  assert.ok(mapped, '应写一条 ocr 来源的映射行')
  assert.equal(plan.writes.some((w) => w.op === 'upsert' && w.table === 'meta'), true, '水位与映射同批')
  plan.apply()
  assert.equal(indexer.rowidOf(b.id, 'ocr'), mapped!.values!.fts_rowid)
})
