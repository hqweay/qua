/**
 * 端到端（真 SQLite）：分词 → RowWrite → contentless FTS → 查询编译 → bm25。
 *
 * 这一条钉的是报告里最容易静默失效的两件事：
 *   · `人口` 被 jieba 的更长词条吞掉时，`chars : "人 口"` 仍能召回；
 *   · 拼音前缀查询 `"ren kou"*` 能命中。
 *
 * 不经过 UI、不经过 worker：worker 只是同一个 `tokenizeText` 的运输层。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { mkBlock } from '../../src/core/model/model.ts'
import { mkPropDef } from '../../src/core/props/props.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import type { StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import { applyRowWrites, isSearchPlan, openLibraryDb, searchFts, searchFtsPlan } from '../../src/kernel/library/sqlite.ts'
import { buildAllFtsWrites, ftsSourceTexts } from '../../src/core/search/rows.ts'
import { ftsRowKey } from '../../src/core/search/sources.ts'
import { compileMatch, compilePlan } from '../../src/core/search/query.ts'
import { tokenizeText, type TokenizedText } from '../../src/core/search/tokenizer.ts'

const dirs: string[] = []
function db() {
  const d = mkdtempSync(join(tmpdir(), 'qua-fts-'))
  dirs.push(d)
  const r = openLibraryDb(join(d, 'qua.db'))
  assert.equal(r.status, 'created')
  return r.db!
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyin as never)

test('端到端：词中字（人口）靠 chars phrase 召回，拼音前缀命中，删索引后不残留', () => {
  const database = db()
  const a = mkBlock('人口密度很大的城市', { created: 1, modified: 1 })
  const b = mkBlock('无关的一条', { created: 2, modified: 2 })
  const ws: StoredWorkspace = { blocks: [a, b], activeId: a.id, savedAt: 1 }
  const tokens = new Map<string, TokenizedText>([
    [ftsRowKey(a.id, 'content'), tokenize('人口密度很大的城市')],
    [ftsRowKey(b.id, 'content'), tokenize('无关的一条')],
  ])
  // 分词器把「人口密度」当整词（报告里的召回缺口），chars 列仍是逐字
  assert.equal(tokens.get(ftsRowKey(a.id, 'content'))!.seg, '人口密度 很大 的 城市')
  const built = buildAllFtsWrites(ws, tokens)
  applyRowWrites(database, built.writes)

  const q = (text: string) => {
    const match = compileMatch(text)
    assert.ok(match, `查询 ${text} 应当编译出表达式`)
    return searchFts(database, match!, 20).map((h) => h.blockId)
  }
  assert.deepEqual(q('人口'), [a.id], 'seg 单 token 会漏，chars phrase 必须补上')
  assert.deepEqual(q('人口 城市'), [a.id], '多词 AND')
  assert.deepEqual(q('ren kou'), [a.id], '拼音前缀')
  assert.deepEqual(q('城市'), [a.id], '2 字词')
  assert.deepEqual(q('不存在的词'), [], '真没有就是空，不是错误')

  // 改正文：旧索引按 rowid 删掉，新正文重新插（block id 不变）
  const a2 = { ...a, content: [{ t: 'text' as const, v: '换了一条正文' }], modified: 3 }
  const next = buildAllFtsWrites(
    { blocks: [a2, b], activeId: a.id, savedAt: 2 },
    new Map([
      [ftsRowKey(a.id, 'content'), tokenize('换了一条正文')],
      [ftsRowKey(b.id, 'content'), tokenize('无关的一条')],
    ]),
  )
  applyRowWrites(database, [
    { table: 'BlockFTS', op: 'clear', key: {} },
    { table: 'BlockFTSMap', op: 'clear', key: {} },
    ...next.writes,
  ])
  assert.deepEqual(q('人口'), [], '旧行必须真的从索引里消失')
  assert.deepEqual(q('换了一条'), [a.id])
  database.close()
})

test('端到端：`chars : 笔记` 静默 0 —— 编译器的逐字 phrase 是唯一正确写法', () => {
  const database = db()
  const a = mkBlock('这本笔记本很厚', { created: 1, modified: 1 })
  const ws: StoredWorkspace = { blocks: [a], activeId: a.id, savedAt: 1 }
  const built = buildAllFtsWrites(ws, new Map([[ftsRowKey(a.id, 'content'), tokenize('这本笔记本很厚')]]))
  applyRowWrites(database, built.writes)

  assert.deepEqual(
    searchFts(database, 'chars : "笔记"', 10),
    [],
    '整词写法在 unicode61 下就是 0（不报错）',
  )
  assert.deepEqual(
    searchFts(database, 'chars : "笔 记"', 10).map((h) => h.blockId),
    [a.id],
    '逐字 phrase 才能召回「笔记本」里的「笔记」',
  )
  database.close()
})

test('端到端：拼音全拼/首字母/去空格/整段/词中拼接命中；多音字仍按已知边界', () => {
  const database = db()
  const a = mkBlock('日本旅行', { created: 1, modified: 1 })
  const b = mkBlock('人口密度很大', { created: 2, modified: 2 })
  const c = mkBlock('我喜欢你', { created: 3, modified: 3 })
  const ws: StoredWorkspace = { blocks: [a, b, c], activeId: a.id, savedAt: 1 }
  const tokens = new Map<string, TokenizedText>([
    [ftsRowKey(a.id, 'content'), tokenize('日本旅行')],
    [ftsRowKey(b.id, 'content'), tokenize('人口密度很大')],
    [ftsRowKey(c.id, 'content'), tokenize('我喜欢你')],
  ])
  applyRowWrites(database, buildAllFtsWrites(ws, tokens).writes)

  const q = (text: string) => {
    const match = compileMatch(text)
    assert.ok(match, `查询 ${text} 应当编译出表达式`)
    return searchFts(database, match!, 20).map((h) => h.blockId)
  }
  for (const s of ['riben', 'rb', 'r b', 'ri ben lv xing', 'ribenlvxing', 'riben lvxing', 'rblx', 'ｒｉｂｅｎ']) {
    assert.ok(q(s).includes(a.id), `${s} 应命中「日本旅行」`)
  }
  for (const s of ['renkou', 'renkoumidu', 'renkou midu', 'rkmd']) {
    assert.ok(q(s).includes(b.id), `${s} 应命中「人口密度很大」`)
  }
  for (const s of ['woxihuanni', 'wo xi huan ni', 'wxhn']) {
    assert.ok(q(s).includes(c.id), `${s} 应命中「我喜欢你」`)
  }
  assert.ok(!q('rb').includes(b.id), 'rb 不该命中人口密度（它是 rkmd）')
  assert.ok(q('midu').includes(b.id), '词中多音节拼接现建滑窗 token（midu 从「人口|密度」中间起头）')
  assert.ok(q('koumi').includes(b.id), '跨音节滑窗拼接：kou+mi 从词中起头')
  database.close()
})


test('跨来源 AND：正文与属性/标签各含一个词，同一块也要命中（不能要求同一行）', () => {
  const database = db()
  const def = mkPropDef('类型', 'text')
  const tag = mkTagBlock('游玩')
  const propBlock = mkBlock('今天天气很好的', { props: { [def.id]: '游玩' } })
  const tagBlock = mkBlock('今天天气很好的', { props: { _tags: [tag.id] } })
  const weatherOnly = mkBlock('今天天气很好的')
  const pinyinBlock = mkBlock('日本旅行', { props: { [def.id]: '游玩' } })
  const fjTag = mkTagBlock('番剧')
  const pzBlock = mkBlock('战车椅子', { props: { [def.id]: '日本', _tags: [fjTag.id] } })
  const ws: StoredWorkspace = {
    blocks: [def, tag, fjTag, propBlock, tagBlock, weatherOnly, pinyinBlock, pzBlock],
    activeId: '',
    savedAt: 1,
  }
  const ids = new Set([propBlock.id, tagBlock.id, weatherOnly.id, pinyinBlock.id, pzBlock.id])
  const texts = ftsSourceTexts(ws, ids)
  const tokens = new Map<string, TokenizedText>(texts.map((x) => [x.key, tokenize(x.text)]))
  applyRowWrites(database, buildAllFtsWrites(ws, tokens).writes)

  const plan = compilePlan('天气 游玩')!
  const hits = searchFtsPlan(database, plan.groups, 20)
  assert.ok(hits.some((h) => h.blockId === propBlock.id), '正文 天气 ＋ 属性 游玩：同一块要命中')
  assert.ok(hits.some((h) => h.blockId === tagBlock.id), '正文 天气 ＋ 标签 游玩：同一块要命中')
  assert.ok(!hits.some((h) => h.blockId === weatherOnly.id), '只有 天气 没有 游玩：不许命中')
  assert.equal(hits.find((h) => h.blockId === propBlock.id)?.source, undefined, '跨来源不归因到单一行')

  // 混合查询也能跨来源：拼音/首字母命中正文行，字面命中属性行
  for (const q of ['riben 游玩', 'rb 游玩', 'ri ben 游玩']) {
    const mixed = searchFtsPlan(database, compilePlan(q)!.groups, 20)
    assert.ok(
      mixed.some((h) => h.blockId === pinyinBlock.id),
      `${q}：正文走拼音、属性走字面，块级 AND 应命中`,
    )
  }

  // 纯拼音多词跨来源：每词首字母分属正文/属性/标签，块级 AND 仍要成立（空格按词界读）
  for (const q of ['zc rb', 'zc fj', 'rb zc', 'fj zc', 'ZC RB']) {
    const pz = searchFtsPlan(database, compilePlan(q)!.groups, 20)
    assert.ok(pz.some((h) => h.blockId === pzBlock.id), `${q}：正文/属性/标签各含一词，块级应命中`)
    assert.ok(!pz.some((h) => h.blockId === pinyinBlock.id), `${q}：日本旅行块无 zc，不许凑词命中`)
  }

  const single = searchFtsPlan(database, compilePlan('天气')!.groups, 20)
  assert.equal(single.length, 3, '单词查询仍是三块都命中')
  assert.ok(single.every((h) => h.source !== undefined), '单词查询保留来源')
  database.close()
})

test('计划上限：32 条词级表达式是硬边界，超过即拒绝（不静默截断）', () => {
  const group = (n: number): string[] => Array.from({ length: n }, (_, i) => `term${i}`)
  assert.equal(isSearchPlan([group(32)]), true)
  assert.equal(isSearchPlan([group(33)]), false)
  assert.equal(isSearchPlan([group(8), group(8), group(8), group(8), group(1)]), false, '总量超 32')
  assert.equal(isSearchPlan([]), false)
})
