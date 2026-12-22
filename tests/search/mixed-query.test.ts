/**
 * 中英数字混合查询的端到端判据（真 SQLite ＋ scanSearch ＋ 命中行说法）。
 *
 * 用户场景：正文「酷冷至尊 MM712」，标签 #个人 #鼠标（行内提及与 `_tags` 两种真实表示）。
 *   ① `鼠标 712`：必须命中（MM712 里的 712 是独立 token，不再被 alnum 整词吞掉）；
 *   ② `鼠标712`：两个成分都要满足（有 712 命中；999 不因只有鼠标而命中）；
 *   ③ `sb 712`：拼音首字母 sb ＋ 数字 712 必须同时成立，按相关结果稳定排序，不把 sb 放宽成
 *      只匹配鼠标的 OR 组；片段要显示正文 712 与 `#鼠标`，拼音徽标与来源一致；
 *   ④ `鼠标 酷冷`：跨来源命中片段同时展示正文与 `#鼠标`，来源清单与「经由」一致。
 *
 * FTS 与扫描必须给出同一命中集：同一份 fixture 逐查询对照，避免只修一个入口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin as pinyinPro } from 'pinyin-pro'
import { mkBlock, type Block } from '../../src/core/model/model.ts'
import { uuidv7Hex } from '../../src/core/model/ids.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { ftsSourceTexts, buildAllFtsWrites } from '../../src/core/search/rows.ts'
import { matchSourcesOf } from '../../src/core/search/match-source.ts'
import { charsOf, FTS_TOKENIZER_VERSION, tokenizeText, type TokenizedText } from '../../src/core/search/tokenizer.ts'
import { compilePlan, highlightSnippet, markTerms, scanSearch } from '../../src/core/search/query.ts'
import { createSearchService, type SearchBridge } from '../../src/app/search/service.ts'
import { describeHit } from '../../src/app/search/hits.ts'
import type { KbClient } from '../../src/core/kb/types.ts'
import type { StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import { applyRowWrites, openLibraryDb, searchFtsPlan } from '../../src/kernel/library/sqlite.ts'

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyinPro as never)

interface Fixture {
  tagPersonal: Block
  tagMouse: Block
  inlineBlock: Block
  tagsBlock: Block
  mouseOnly: Block
  numOnly: Block
  mouse999: Block
  coolOnly: Block
  page: Block
  all: Block[]
}

/**
 * 同一块内容的两种真实表示：
 *   · inlineBlock —— 正文里一枚 `flavor:'tag'` 的行内标签（不写 `_tags`），另带 `_tags` 个人；
 *   · tagsBlock   —— `_tags` 里两个标签（正文不含 `#鼠标`）。
 * 干扰项分别只含鼠标、只含数字、只含酷冷，验证成分必须同时满足。
 */
function fixture(): Fixture {
  const tagPersonal = mkTagBlock('个人')
  const tagMouse = mkTagBlock('鼠标')
  const inlineBlock = mkBlock(
    [
      { t: 'text', v: '酷冷至尊 MM712 ' },
      { id: uuidv7Hex(), t: 'ref', to: tagMouse.id, flavor: 'tag', label: '鼠标' },
    ],
    { props: { _tags: [tagPersonal.id] } },
  )
  const tagsBlock = mkBlock('酷冷至尊 MM712', { props: { _tags: [tagPersonal.id, tagMouse.id] } })
  const mouseOnly = mkBlock('鼠标垫推荐 罗技')
  const numOnly = mkBlock('散热支架 712')
  const mouse999 = mkBlock('鼠标 999 便宜')
  const coolOnly = mkBlock('酷冷至尊 散热器')
  const page = mkBlock('酷冷至尊 MM712', { props: { _aliases: ['说明页'], _lists: ['page'], _tags: [tagMouse.id] } })
  const all = [tagPersonal, tagMouse, inlineBlock, tagsBlock, mouseOnly, numOnly, mouse999, coolOnly, page]
  return { tagPersonal, tagMouse, inlineBlock, tagsBlock, mouseOnly, numOnly, mouse999, coolOnly, page, all }
}

const dirs: string[] = []
function indexed(all: Block[]): { db: ReturnType<typeof openLibraryDb>['db']; closes: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-mixed-query-'))
  dirs.push(dir)
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.equal(opened.status, 'created')
  const db = opened.db!
  const ws: StoredWorkspace = { blocks: all, activeId: '', savedAt: 1 }
  const texts = ftsSourceTexts(
    ws,
    new Set(all.map((b) => b.id)),
  )
  const tokens = new Map(texts.map((x) => [x.key, tokenize(x.text)]))
  applyRowWrites(db, buildAllFtsWrites(ws, tokens).writes)
  return { db, closes: () => db.close() }
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function kbOf(all: Block[]): KbClient {
  const byId = new Map(all.map((b) => [b.id, b]))
  return {
    get: (id: string) => byId.get(id),
    pathOf: (id: string) => {
      const b = byId.get(id)
      return b ? [b] : []
    },
  } as unknown as KbClient
}

test('分词与编译：MM712 落 MM／712 子 token；鼠标712 拆成 AND 成分；sb 712 不产宽松拼音组', () => {
  assert.match(charsOf('酷冷至尊 MM712'), /MM712 MM 712/)
  const mixed = compilePlan('鼠标712')!
  assert.equal(mixed.groups.length, 1)
  assert.equal(mixed.groups[0]!.length, 2, '鼠标与 712 是两个必须同时成立的成分')
  assert.ok(mixed.groups[0]!.some((g) => g.includes('鼠标')))
  assert.ok(mixed.groups[0]!.some((g) => g.includes('"712"*')))

  const pyNum = compilePlan('sb 712')!
  assert.equal(pyNum.groups.length, 1, '不能多出一组只含 pinyin sb 的 OR 放宽组')
  assert.equal(pyNum.groups[0]!.length, 2, 'sb 与 712 必须同时成立')

  const pyNumNoSpace = compilePlan('sb712')!
  assert.equal(pyNumNoSpace.groups.length, 1, '字母数字混合词同样不能放宽成只查 sb 的 OR 组')
  assert.ok(!JSON.stringify(pyNumNoSpace).includes('pinyin : \\"sb\\"*'), '不能丢掉数字只留 sb 的拼音支')
})

test('FTS 与扫描同判据：场景 1–4 在两种标签表示上都命中，干扰项不混入', () => {
  const f = fixture()
  const { db, closes } = indexed(f.all)
  const kb = kbOf(f.all)
  const relevant = new Set([f.inlineBlock.id, f.tagsBlock.id, f.page.id])
  const ftsIds = (q: string): string[] =>
    searchFtsPlan(db, compilePlan(q)!.groups, 50).map((h) => h.blockId)
  const scanIds = (q: string): string[] => scanSearch(f.all, q, 50)

  for (const q of ['鼠标 712', '鼠标712']) {
    const fts = new Set(ftsIds(q))
    const scan = new Set(scanIds(q))
    assert.ok(fts.has(f.inlineBlock.id), `${q}：FTS 命中行内标签块`)
    assert.ok(fts.has(f.tagsBlock.id), `${q}：FTS 命中 _tags 块`)
    assert.ok(scan.has(f.inlineBlock.id) && scan.has(f.tagsBlock.id), `${q}：扫描命中两种表示`)
    assert.ok(!fts.has(f.mouseOnly.id) && !fts.has(f.numOnly.id), `${q}：只含一个成分不命中`)
    assert.deepEqual(fts, relevant, `${q}：命中集含页身份块在内的三个相关块`)
    assert.deepEqual([...scan].sort(), [...fts].sort(), `${q}：FTS 与扫描命中集一致`)
  }

  const q999 = new Set(ftsIds('鼠标999'))
  assert.ok(q999.has(f.mouse999.id), '999 只命中真正含 999 的块')
  assert.ok(!q999.has(f.inlineBlock.id) && !q999.has(f.tagsBlock.id), '鼠标块不含 999 ⇒ 不命中')
  assert.deepEqual([...scanIds('鼠标999')].sort(), [...q999].sort(), '鼠标999：FTS 与扫描同判据')

  const sbFts = ftsIds('sb 712')
  assert.deepEqual(new Set(sbFts), relevant, 'sb 712 只命中三个相关块，不含只匹配鼠标的干扰项')
  assert.deepEqual(new Set(scanIds('sb 712')), new Set(sbFts), 'sb 712：FTS 与扫描同判据')
  assert.ok(!sbFts.includes(f.mouseOnly.id) && !sbFts.includes(f.mouse999.id), 'sb 712 不被放宽成只查 sb')
  assert.ok(!sbFts.includes(f.numOnly.id) && !sbFts.includes(f.coolOnly.id), '缺拼音那一半不命中')

  const coolFts = new Set(ftsIds('鼠标 酷冷'))
  assert.deepEqual(coolFts, relevant, '鼠标 酷冷：跨来源正文＋标签命中')
  assert.deepEqual(new Set(scanIds('鼠标 酷冷')), coolFts, '鼠标 酷冷：FTS 与扫描同判据')

  // 来源解释与命中一致：正文贡献 712，标签贡献鼠标（tagsBlock 的标签走拼音 sb）
  for (const id of [f.inlineBlock.id, f.tagsBlock.id]) {
    const literal = matchSourcesOf((x) => kb.get(x), id, '鼠标712')
    assert.deepEqual(
      literal.map((m) => [m.source, m.terms]),
      [
        ['content', ['712']],
        ['tag', ['鼠标']],
      ],
      '鼠标712：跨来源各自报出字面命中词',
    )
    const pinyin = matchSourcesOf((x) => kb.get(x), id, 'sb 712')
    assert.deepEqual(
      pinyin.map((m) => [m.source, m.terms, m.pinyinTerms ?? []]),
      [
        ['content', ['712'], []],
        ['tag', [], ['sb']],
      ],
      'sb 712：标签来源的拼音命中词单独报出，不与字面词混',
    )
  }
  closes()
})

test('命中行片段与来源：多来源展示 #鼠标 并高亮全部命中词，拼音徽标/经由与实际来源一致', () => {
  const f = fixture()
  const kb = kbOf(f.all)

  for (const q of ['鼠标 712', '鼠标712', 'sb 712', '鼠标 酷冷']) {
    for (const block of [f.inlineBlock, f.tagsBlock]) {
      for (const hit of [
        { blockId: block.id, score: 0, fts: true as const },
        { blockId: block.id, score: 0 },
      ]) {
        const view = describeHit(kb, hit, q)
        assert.ok(view, `${q}：有命中视图`)
        const joined = view.parts.map((p) => p.text).join('')
        assert.ok(joined.includes('酷冷至尊 MM712'), `${q}：片段含正文 ${joined}`)
        assert.ok(joined.includes('#鼠标'), `${q}：片段含可读 #鼠标 ${joined}`)
        const marks = view.parts.filter((p) => p.mark === true).map((p) => p.text)
        assert.ok(marks.includes('鼠标'), `${q}：鼠标要高亮 ${JSON.stringify(view.parts)}`)
        if (q.includes('712')) assert.ok(marks.includes('712'), `${q}：712 要高亮 ${JSON.stringify(view.parts)}`)
        if (q.includes('酷冷')) assert.ok(marks.includes('酷冷'), `${q}：酷冷要高亮 ${JSON.stringify(view.parts)}`)
        assert.deepEqual(view.sources, ['content', 'tag'], `${q}：来源清单与正文·标签一致`)
        assert.equal(view.source, 'content', `${q}：默认主来源正文`)
      }
    }
  }

  const pinyin = describeHit(kb, { blockId: f.tagsBlock.id, score: 0, fts: true }, 'sb 712')
  assert.equal(pinyin?.byPinyin, true, 'sb 只走发音 ⇒ 标拼音')
  const literal = describeHit(kb, { blockId: f.tagsBlock.id, score: 0, fts: true }, '鼠标 712')
  assert.equal(literal?.byPinyin, undefined, '鼠标与 712 都有字面来源 ⇒ 不标拼音')

  // 行内标签版本不要把 #鼠标 重复附在句尾
  const inline = describeHit(kb, { blockId: f.inlineBlock.id, score: 0, fts: true }, '鼠标 酷冷')
  assert.equal(
    (inline?.parts.map((p) => p.text).join('').match(/#鼠标/g) ?? []).length,
    1,
    `行内标签只显示一次 #鼠标：${JSON.stringify(inline?.parts)}`,
  )

  // 单词标签命中同样显示 #名，而不是裸标签行原文
  const tagOnly = describeHit(kb, { blockId: f.tagsBlock.id, score: 0, source: 'tag' }, '鼠标')
  assert.equal(tagOnly?.parts.map((p) => p.text).join(''), '酷冷至尊 MM712 · #鼠标')
  assert.deepEqual(tagOnly?.parts.filter((p) => p.mark === true).map((p) => p.text), ['鼠标'])
})

test('片段与高亮纯函数：highlightSnippet 拼音首字母标出标签汉字，markTerms 不丢 #', () => {
  const tag = highlightSnippet('#鼠标', 'sb')
  assert.equal(tag.map((p) => p.text).join(''), '#鼠标')
  assert.deepEqual(tag.filter((p) => p.mark === true).map((p) => p.text), ['鼠标'])

  const content = highlightSnippet('酷冷至尊 MM712', '鼠标 712')
  assert.deepEqual(content.filter((p) => p.mark === true).map((p) => p.text), ['712'])

  const marked = markTerms('酷冷至尊 MM712 #鼠标', '鼠标712')
  assert.equal(marked.map((p) => p.text).join(''), '酷冷至尊 MM712 #鼠标')
  assert.deepEqual(marked.filter((p) => p.mark === true).map((p) => p.text).sort(), ['712', '鼠标'].sort())
})

test('搜索服务排序与身份分组：sb 712 相关块稳定在前，页身份命中仍排普通块前', async () => {
  const f = fixture()
  const { db, closes } = indexed(f.all)
  const bridge: SearchBridge = {
    save: async () => ({ ok: true }),
    search: async (match, limit) => ({
      status: 'ok',
      hits: searchFtsPlan(db, match as readonly (readonly string[])[], limit),
    }),
  }
  const svc = createSearchService({
    bridge,
    forest: () => f.all,
    identityBlocks: () => [f.page, f.tagMouse, f.tagPersonal],
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: async (items) => {
      const out = new Map<string, TokenizedText>()
      for (const item of items) out.set(item.id, tokenize(item.text))
      return out
    },
  })

  const sb = await svc.query('sb 712', 20)
  assert.equal(sb.mode, 'fts')
  assert.deepEqual(
    new Set(sb.hits.map((h) => h.blockId)),
    new Set([f.page.id, f.inlineBlock.id, f.tagsBlock.id]),
    'sb 712：只命中正文＋标签都成立的块',
  )
  assert.equal(sb.hits[0]?.blockId, f.page.id, '身份（页）命中排普通块之前')
  assert.equal(sb.hits[0]?.group, 'identity')
  assert.ok(
    sb.hits.slice(1).every((h) => h.blockId === f.inlineBlock.id || h.blockId === f.tagsBlock.id),
    '剩下的是两个普通块',
  )
  assert.ok(!sb.hits.some((h) => h.blockId === f.mouseOnly.id || h.blockId === f.mouse999.id), '只匹配 sb 的干扰项不出现')

  const today = await svc.query('鼠标712', 20)
  assert.deepEqual(
    new Set(today.hits.map((h) => h.blockId)),
    new Set([f.page.id, f.inlineBlock.id, f.tagsBlock.id]),
    '鼠标712 与手输空格同命中集',
  )
  closes()
})
