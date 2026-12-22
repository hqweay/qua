/**
 * 跨来源组合的**全矩阵**：正文／别名／标签／属性／链接／锚文本／文件名／图内文字，
 * 任取两个来源各含一个词，块级检索都必须命中同一块。
 *
 * 这组用真 SQLite：断言的是「搜得到」，不是某个来源行写了什么；来源说明另断言
 * `matchSourcesOf` 报出了哪两格。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { mkBlock, type Block } from '../../src/core/model/model.ts'
import { mkPropDef } from '../../src/core/props/props.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { buildAllFtsWrites, ftsSourceTexts } from '../../src/core/search/rows.ts'
import { matchSourcesOf } from '../../src/core/search/match-source.ts'
import { compilePlan } from '../../src/core/search/query.ts'
import { tokenizeText, type TokenizedText } from '../../src/core/search/tokenizer.ts'
import type { StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import { applyRowWrites, openLibraryDb, searchFtsPlan } from '../../src/kernel/library/sqlite.ts'

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyin as never)

const dirs: string[] = []
function db() {
  const d = mkdtempSync(join(tmpdir(), 'qua-xsrc-matrix-'))
  dirs.push(d)
  const r = openLibraryDb(join(d, 'qua.db'))
  assert.equal(r.status, 'created')
  return r.db!
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('跨来源全矩阵：任意两个来源各含一个词都能命中同一块', () => {
  const database = db()
  const H = 'a'.repeat(64)
  const defA = mkPropDef('字段一', 'text')
  const defB = mkPropDef('字段二', 'text')
  const defC = mkPropDef('字段三', 'text')
  const tag = mkTagBlock('标签丙')
  const tag2 = mkTagBlock('标签癸')
  const target = mkBlock('', { props: { _aliases: ['链接丁'] } })
  const main = mkBlock(
    [
      { t: 'text', v: '正文甲' },
      { t: 'ref', to: target.id, label: '旧名', anchor: '锚点戊' },
      { t: 'asset', asset: H, label: '文件己' },
    ],
    {
      props: {
        _aliases: ['别名庚', '别名壬'],
        _tags: [tag.id, tag2.id],
        [defA.id]: '属性乙',
        [defB.id]: '属性丁',
        [defC.id]: '属性壬',
      },
    },
  )
  const other = mkBlock('正文甲')
  const ws: StoredWorkspace = {
    blocks: [defA, defB, defC, tag, tag2, target, main, other],
    activeId: '',
    savedAt: 1,
  }
  const ocrTextOf = (hash: string): string | undefined => (hash === H ? '图内辛' : undefined)
  const ids = new Set([main.id, other.id])
  const texts = ftsSourceTexts(ws, ids, ocrTextOf)
  const tokens = new Map<string, TokenizedText>(texts.map((x) => [x.key, tokenize(x.text)]))
  applyRowWrites(database, buildAllFtsWrites(ws, tokens, ocrTextOf).writes)

  const byId = new Map<string, Block>(ws.blocks.map((b) => [b.id, b]))
  const find = (id: string): Block | undefined => byId.get(id)

  /**
   * 每个来源一个互不相同的词，生成**全部两两组合**（28 对），
   * 再补「属性＋属性」（同一来源行）与三来源组合。
   */
  const termOf: Record<string, string> = {
    content: '正文甲',
    alias: '别名庚',
    tag: '标签丙',
    prop: '属性乙',
    link: '链接丁',
    anchor: '锚点戊',
    asset: '文件己',
    ocr: '图内辛',
  }
  const sources = Object.keys(termOf)
  const cases: { query: string; sources: string[] }[] = []
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      cases.push({
        query: `${termOf[sources[i]!]} ${termOf[sources[j]!]}`,
        sources: [sources[i]!, sources[j]!],
      })
    }
  }
  cases.push({ query: '属性乙 属性丁', sources: ['prop'] })
  cases.push({ query: '正文甲 属性乙 标签丙', sources: ['content', 'prop', 'tag'] })
  // 8 个来源各一个词，再叠上同来源的第二个标签/属性词：验证「多个组合」不是只到 3 个
  cases.push({
    query: '正文甲 属性乙 标签丙 别名庚 链接丁 锚点戊 文件己 图内辛',
    sources: ['content', 'prop', 'tag', 'alias', 'link', 'anchor', 'asset', 'ocr'],
  })
  cases.push({
    query: '正文甲 属性乙 属性丁 属性壬 标签丙 标签癸 别名庚 别名壬 链接丁 锚点戊 文件己 图内辛',
    sources: ['content', 'prop', 'tag', 'alias', 'link', 'anchor', 'asset', 'ocr'],
  })

  for (const { query, sources } of cases) {
    const plan = compilePlan(query)
    assert.ok(plan, `${query} 应编译出计划`)
    const hits = searchFtsPlan(database, plan!.groups, 20).map((h) => h.blockId)
    assert.ok(hits.includes(main.id), `${query}：同一块跨来源命中`)
    assert.ok(!hits.includes(other.id), `${query}：只含一个词的块不许命中`)

    const found = matchSourcesOf(find, main.id, query, ocrTextOf)
    const got = new Set(found.map((x) => x.source))
    for (const source of sources) assert.ok(got.has(source as never), `${query}：来源应含 ${source}`)
  }

  database.close()
})
