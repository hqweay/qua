/**
 * 搜索门面：**只有 ready 才相信索引**，其余一律扫描降级。
 *
 * 三个真问题：
 *   ① 索引还没建好时，搜索必须还能用（扫描），而不是空结果；
 *   ② 索引里有、模型里已经没有的块（刚软删）不能出现在结果里；
 *   ③ 分词器版本变了 ⇒ 旧索引作废（不能拿旧口径的索引回答新查询）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { mkBlock, type Block } from '../../src/core/model/model.ts'
import { tokenizeText, FTS_TOKENIZER_VERSION, type TokenizedText } from '../../src/core/search/tokenizer.ts'
import { tokenizeManyWith } from '../../src/app/search/indexer.ts'
import { createSearchService, type SearchBridge } from '../../src/app/search/service.ts'

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyin as never)

function forest(): Block[] {
  const a = mkBlock('虎鲸笔记是本地优先的', { created: 1, modified: 1 })
  const b = mkBlock('另一条笔记', { created: 2, modified: 2 })
  const gone = mkBlock('已经软删的笔记', { created: 3, modified: 3 })
  gone.props = { _deletedAt: 9 }
  return [a, b, gone]
}

function bridgeOf(
  search?: (match: string | readonly (readonly string[])[], limit: number) => Promise<unknown>,
  saves: unknown[][] = [],
): SearchBridge {
  return {
    save: async (writes) => {
      saves.push(writes)
      return { ok: true }
    },
    ...(search ? { search } : {}),
  }
}

test('没有库面（web）⇒ 扫描；命中与查询口径一致', async () => {
  const blocks = forest()
  const svc = createSearchService({ bridge: null, forest: () => blocks, tokenizer: tokenizeManyWith(tokenize) })
  const r = await svc.query('笔记')
  assert.equal(r.mode, 'scan')
  assert.deepEqual(r.hits.map((h) => h.blockId), blocks.slice(0, 2).map((b) => b.id), '软删的块不出现')
  assert.equal(svc.status(), 'pending')
})

test('索引 ready ⇒ 走 FTS；结果按模型过滤（索引里还有刚软删的块也不给）', async () => {
  const blocks = forest()
  const calls: (string | readonly (readonly string[])[])[] = []
  const bridge = bridgeOf(async (match) => {
    calls.push(match)
    return { status: 'ok', hits: [{ blockId: blocks[2]!.id, score: 0.1 }, { blockId: blocks[0]!.id, score: 0.2 }] }
  })
  const svc = createSearchService({
    bridge,
    forest: () => blocks,
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  assert.equal(svc.mode(), 'fts')
  const r = await svc.query('笔记')
  assert.equal(r.mode, 'fts')
  assert.deepEqual(r.hits.map((h) => h.blockId), [blocks[0]!.id], '软删块被过滤')
  assert.match((calls[0] as string[][])[0]![0]!, /chars : "笔 记"/)
})

test('FTS 查询失败/主进程报错 ⇒ 当场扫描，不把空结果冒充成功', async () => {
  const blocks = forest()
  const svc = createSearchService({
    bridge: bridgeOf(async () => ({ status: 'error', error: 'boom' })),
    forest: () => blocks,
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('笔记')
  assert.equal(r.mode, 'scan')
  assert.equal(r.hits.length, 2)
})

test('分词器版本不匹配 ⇒ 旧索引作废：查询扫描，且要重建', async () => {
  const blocks = forest()
  let rebuilt = 0
  const bridge = bridgeOf(
    async () => {
      throw new Error('should not query stale index')
    },
    [],
  )
  bridge.save = async (writes) => {
    rebuilt += 1
    void writes
    return { ok: true }
  }
  const svc = createSearchService({
    bridge,
    forest: () => blocks,
    snapshot: { map: new Map([['x', 1]]), state: 'ready', rowidSeq: 1, tokenizer: 'old-tokenizer' },
    tokenizer: tokenizeManyWith(tokenize),
  })
  assert.equal(svc.status(), 'pending')
  const r = await svc.query('笔记')
  assert.equal(r.mode, 'scan')
  await svc.rebuild()
  assert.ok(rebuilt > 0, '不匹配的索引必须重建')
  assert.equal(svc.status(), 'ready')
})

test('重建后查询开始走 FTS（状态推进是查询路径的唯一开关）', async () => {
  const blocks = forest()
  let searched = 0
  const bridge = bridgeOf(async () => {
    searched += 1
    return { status: 'ok', hits: [{ blockId: blocks[0]!.id, score: 0 }] }
  })
  const svc = createSearchService({
    bridge,
    forest: () => blocks,
    tokenizer: tokenizeManyWith(tokenize),
  })
  assert.equal(svc.mode(), 'scan')
  await svc.rebuild()
  assert.equal(svc.status(), 'ready')
  const r = await svc.query('笔记')
  assert.equal(r.mode, 'fts')
  assert.equal(searched, 1)
})

test('命中带来源：一块多来源命中去重成一行，留分数最好的来路；扫描降级没有来路', async () => {
  const blocks = forest()
  const bridge = bridgeOf(async () => ({
    status: 'ok',
    hits: [
      { blockId: blocks[0]!.id, source: 'alias', score: 3 },
      { blockId: blocks[0]!.id, source: 'content', score: 1 },
      { blockId: blocks[1]!.id, source: 'tag', score: 2 },
    ],
  }))
  const svc = createSearchService({
    bridge,
    forest: () => blocks,
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('笔记')
  assert.equal(r.mode, 'fts')
  assert.deepEqual(
    r.hits.map((h) => `${h.blockId}|${h.source}`),
    [`${blocks[0]!.id}|content`, `${blocks[1]!.id}|tag`],
    '同一块只留一行，来路是分数最好的那一行',
  )

  const scanSvc = createSearchService({ bridge: null, forest: () => blocks, tokenizer: tokenizeManyWith(tokenize) })
  const scanned = await scanSvc.query('笔记')
  assert.equal(scanned.mode, 'scan')
  assert.equal(scanned.hits[0]!.source, undefined, '扫描只搜正文，没有「经由」可言')
})

test('多词查询走块级计划：bridge 收到每组表达式，来源不归因到单一行', async () => {
  const blocks = forest()
  let seen: unknown
  const svc = createSearchService({
    bridge: bridgeOf(async (match) => {
      seen = match
      return { status: 'ok', hits: [{ blockId: blocks[0]!.id, source: 'content', score: 0.1 }] }
    }),
    forest: () => blocks,
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('虎鲸 笔记')
  assert.ok(Array.isArray(seen), 'bridge 收到的是块级计划，不是一条 AND 字符串')
  assert.equal((seen as string[][])[0]!.length, 2, '两个词各是一条行级表达式')
  assert.equal(r.hits[0]!.source, undefined, '多词可跨来源，服务不把来源归到单一行')
})

function identityBlock(alias: string, lists: readonly ('page' | 'tag')[], content = ''): Block {
  return mkBlock(content, { props: { _aliases: [alias], _lists: [...lists] } })
}

test('顶组「标签与页面」：名字命中的页/标签在引擎结果前，普通具名块留块组', async () => {
  const page = identityBlock('项目计划', ['page'], '说明')
  const tag = identityBlock('项目', ['tag'])
  const ordinary = identityBlock('项目笔记', [])
  const content = mkBlock('项目正文')
  const blocks = [ordinary, content]
  const svc = createSearchService({
    bridge: bridgeOf(async () => ({
      status: 'ok',
      hits: [
        { blockId: content.id, source: 'content', score: 1 },
        { blockId: ordinary.id, source: 'alias', score: 2 },
        { blockId: page.id, source: 'alias', score: 3 },
      ],
    })),
    forest: () => blocks,
    identityBlocks: () => [page, tag, ordinary, page],
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('项目', 5)
  assert.deepEqual(
    r.hits.map((h) => `${h.blockId}|${h.group ?? 'block'}|${h.source ?? ''}`),
    [
      `${tag.id}|identity|alias`,
      `${page.id}|identity|alias`,
      `${ordinary.id}|block|alias`,
      `${content.id}|block|content`,
    ],
    '顶组不经过 FTS 排名且在去重后排在块组前；普通具名块的名字命中排在纯正文命中前',
  )

  const limited = await svc.query('项目', 2)
  assert.deepEqual(limited.hits.map((h) => h.blockId), [tag.id, page.id], '顶组占用总量配额，不额外扩大结果数')
})

test('顶组不依赖 FTS 名额：引擎只返回正文命中，页/标签仍从目录进入结果', async () => {
  const page = identityBlock('项目计划', ['page'])
  const content = mkBlock('正文没有查询词')
  const svc = createSearchService({
    bridge: bridgeOf(async () => ({ status: 'ok', hits: [{ blockId: content.id, score: 0.5, source: 'content' }] })),
    forest: () => [content],
    identityBlocks: () => [page],
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('项目')
  assert.deepEqual(r.hits.map((h) => h.blockId), [page.id, content.id])
  assert.equal(r.hits[0]!.group, 'identity')
  assert.equal(r.hits[0]!.source, 'alias')
})

test('扫描降级与工作集模式也带顶组（目录来自模型身份，不受扫描范围限制）', async () => {
  const page = identityBlock('项目计划', ['page'])
  const content = mkBlock('项目正文')
  const scanSvc = createSearchService({
    bridge: null,
    forest: () => [content],
    identityBlocks: () => [page],
    tokenizer: tokenizeManyWith(tokenize),
  })
  const scanned = await scanSvc.query('项目')
  assert.equal(scanned.mode, 'scan')
  assert.deepEqual(scanned.hits.map((h) => `${h.blockId}|${h.group ?? 'block'}`), [
    `${page.id}|identity`,
    `${content.id}|block`,
  ])

  const partialSvc = createSearchService({
    bridge: null,
    forest: () => [],
    identityBlocks: () => [page],
    isPartial: () => true,
    tokenizer: tokenizeManyWith(tokenize),
  })
  const partial = await partialSvc.query('项目')
  assert.equal(partial.mode, 'scan')
  assert.deepEqual(partial.hits.map((h) => h.blockId), [page.id], '工作集模式只扫部分森林，但顶组目录仍完整')
})

test('经由正文/属性/标签命中的页与标签归身份组并排在普通块前；普通具名块/字段定义/实例不被误判', async () => {
  const tag = identityBlock('项目', ['tag'])
  const tag2 = identityBlock('分类', ['tag'], '项目分类说明')
  const page = identityBlock('说明页', ['page'], '项目说明')
  const both = identityBlock('提示词', ['page', 'tag'], '项目提示')
  const ordinary = identityBlock('项目笔记', [])
  const field = mkBlock('', { props: { _aliases: ['项目字段'], _kind: 'text' } })
  const obj = mkBlock('项目记录', { props: { _tags: [tag.id] } })
  const plain = mkBlock('项目正文')
  const blocks = [tag, tag2, page, both, ordinary, field, obj, plain]
  const svc = createSearchService({
    bridge: bridgeOf(async () => ({
      status: 'ok',
      hits: [
        { blockId: plain.id, source: 'content', score: 0.1 },
        { blockId: ordinary.id, source: 'alias', score: 0.2 },
        { blockId: field.id, source: 'alias', score: 0.3 },
        { blockId: obj.id, source: 'tag', score: 0.4 },
        { blockId: page.id, source: 'content', score: 0.5 },
        { blockId: tag2.id, source: 'prop', score: 0.6 },
        { blockId: both.id, source: 'content', score: 0.7 },
        { blockId: tag.id, source: 'alias', score: 0.8 },
      ],
    })),
    forest: () => blocks,
    identityBlocks: () => [tag, tag2, page, both, ordinary, field],
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('项目', 10)
  assert.deepEqual(
    r.hits.map((h) => `${h.blockId}|${h.group ?? 'block'}|${h.source ?? ''}`),
    [
      `${tag.id}|identity|alias`,
      `${page.id}|identity|content`,
      `${tag2.id}|identity|prop`,
      `${both.id}|identity|content`,
      `${ordinary.id}|block|alias`,
      `${field.id}|block|alias`,
      `${plain.id}|block|content`,
      `${obj.id}|block|tag`,
    ],
    '页/标签不论经由哪一路来源都归身份组排在块前；兼位按页；普通具名块/字段定义/实例记录留块组',
  )
  const limited = await svc.query('项目', 4)
  assert.deepEqual(
    limited.hits.map((h) => h.blockId),
    [tag.id, page.id, tag2.id, both.id],
    '身份组占用配额，块组里更高的 BM25 不能把身份命中挤掉',
  )
})

test('扫描降级同样按块身份归组：正文命中的页/标签在普通块前，别名不是页/标签判据', async () => {
  const page = identityBlock('说明页', ['page'], '项目说明')
  const tag = identityBlock('分类', ['tag'], '项目分类')
  const ordinary = identityBlock('项目卡', [])
  const plain = mkBlock('项目正文')
  const blocks = [ordinary, plain, tag, page]
  const svc = createSearchService({ bridge: null, forest: () => blocks, tokenizer: tokenizeManyWith(tokenize) })
  const r = await svc.query('项目', 10)
  assert.equal(r.mode, 'scan')
  assert.deepEqual(
    r.hits.map((h) => `${h.blockId}|${h.group ?? 'block'}`),
    [
      `${page.id}|identity`,
      `${tag.id}|identity`,
      `${ordinary.id}|block`,
      `${plain.id}|block`,
    ],
    '扫描没有来路可依，页/标签仍按露面身份归组；普通具名块仍在块组',
  )
})

test('多词跨来源（FTS 不保留来源）时页/标签命中仍按身份归组并排在普通块前', async () => {
  const page = identityBlock('项目计划', ['page'], '完成说明')
  const plain = mkBlock('项目 说明 都在这')
  const svc = createSearchService({
    bridge: bridgeOf(async () => ({
      status: 'ok',
      hits: [
        { blockId: plain.id, score: 0.1 },
        { blockId: page.id, score: 0.5 },
      ],
    })),
    forest: () => [page, plain],
    identityBlocks: () => [page],
    snapshot: { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    tokenizer: tokenizeManyWith(tokenize),
  })
  const r = await svc.query('项目 说明', 10)
  assert.deepEqual(
    r.hits.map((h) => `${h.blockId}|${h.group ?? 'block'}|${h.source ?? ''}`),
    [`${page.id}|identity|`, `${plain.id}|block|`],
    '来源不可靠时仍凭块身份识别页/标签，不被当成普通块',
  )
})
