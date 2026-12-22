/**
 * **关系层**：正文引用／属性引用／行内标签／露面／摘录／标签归属是不同的事实。
 *
 * 这组测试钉住四件事：
 *   ① `{ref}` 默认收 `REFERENCE_KINDS`（含摘录），**不收**标签归属；
 *   ② `#名` 按**目标身份**分两半：指向标签类是分类提及，指向记录（行内实例）是引用；
 *   ③ `{ref:{kind}}` 能把三种引用收窄；
 *   ④ 派生栏的「成员」「提及」与关系索引是同一份口径（不另扫一遍正文）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyOps,
  canonicalSpec,
  derivedRecordsOf,
  fingerprint,
  BlockStore,
  rebuild,
  runQuery,
  writeBlockContent,
  type Block,
  type QueryNode,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { textRuns, type RefRun } from '../src/core/model/runs.ts'
import { derivedSpecOf } from '../src/core/views/mount.ts'
import { queryByIndex } from '../src/core/infra/index-port.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

const ref = (id: string, to: string, extra: Partial<RefRun> = {}): RefRun => ({ id, t: 'ref', to, ...extra })

function forest() {
  const tag = b('tag', '人物', { props: { _aliases: ['人物'], _lists: ['tag'] } })
  const prop = b('prop', '作者', { props: { _kind: 'ref' } })
  const target = b('target', '目标')
  const src = b('src', '源块', {
    props: { prop: 'target', _tags: [tag.id] },
    content: [...textRuns('正文'), ref('r1', 'target'), ref('r2', 'target')],
  })
  const mention = b('mention', '写 #人物', { content: [...textRuns('写 '), ref('m1', 'tag', { flavor: '#' })] })
  return [tag, prop, target, src, mention]
}

test('{ref} 默认收 inline／property／embed／tagMention，不收标签归属', () => {
  const blocks = forest()
  const hits = runQuery({ where: { ref: 'target' } }, { blocks }).map((h) => h.blockId)
  assert.deepEqual(hits, ['src'], '正文引用与属性引用都指向 target')

  const tagHits = runQuery({ where: { ref: 'tag' } }, { blocks }).map((h) => h.blockId)
  assert.deepEqual(tagHits, ['mention'], '#名 指向标签类算 tagMention 引用；标签归属不是引用')
})

test('{ref:{kind}} 能收窄到某一类引用', () => {
  const blocks = forest()
  const inline = runQuery({ where: { ref: { to: 'target', kind: 'inline' } } }, { blocks })
  assert.deepEqual(inline.map((h) => h.blockId), ['src'], '只有正文引用时仍命中 src')
  const property = runQuery({ where: { ref: { to: 'target', kind: 'property' } } }, { blocks })
  assert.deepEqual(property.map((h) => h.blockId), ['src'], '属性引用也命中 src')
  const none = runQuery({ where: { ref: { to: 'target', kind: 'embed' } } }, { blocks })
  assert.deepEqual(none, [], '没有 embed 边')
})

test('embed 边沿露面链追到最终源：镜像的镜像不被当成第二个源（含增量等式）', () => {
  const forest = () => [
    b('a', '源', { children: [b('a1', '子')] }),
    b('a2', '另一个源'),
    b('m1', '', { props: { _embed: { block: 'a', view: '' } } }),
    b('m2', '', { props: { _embed: { block: 'm1', view: '' } } }),
  ]
  const blocks = forest()
  const hits = (target: string) => runQuery({ where: { ref: target } }, { blocks }).map((h) => h.blockId)
  assert.ok(hits('a').includes('m2'), `外层镜像的 embed 边落到源 a：${JSON.stringify(hits('a'))}`)
  assert.ok(!hits('m1').includes('m2'), 'm2 不再指 m1（桥块不是源）')

  const store = new BlockStore(forest())
  const kb = new MemoryKb(store)
  const idx = rebuild(store.blocks)
  const r = kb.tx((tx) => tx.setProp('m1', '_embed', { block: 'a2', view: 'outline' }), {})
  const next = applyOps(idx, r.ops, store.blocks)
  assert.equal(fingerprint(next), fingerprint(rebuild(store.blocks)), '改桥块的指向 ⇒ 增量与全量逐字节一致')
  const m2 = next.outgoing.get('m2')?.find((e) => e.kind === 'embed')
  assert.deepEqual({ to: m2?.to, view: m2?.view }, { to: 'a2', view: 'outline' }, '外层跟着收到新源与继承的看法')
})

test('增量：桥块是自动镜像（单枚引用）时改它的引用 ⇒ 外层 embed 边也跟着换', () => {
  const bridge = b('bridge', '', { content: [ref('r1', 'a')] })
  const host = b('host', '', { props: { _embed: { block: 'bridge', view: '' } } })
  const store = new BlockStore([b('a', '源'), b('a2', '另一个源'), bridge, host])
  const kb = new MemoryKb(store)
  const idx = rebuild(store.blocks)
  assert.equal(idx.outgoing.get('host')?.find((e) => e.kind === 'embed')?.to, 'a')
  const r = kb.tx((tx) => tx.patch('bridge', (x) => writeBlockContent(x, [ref('r2', 'a2')])), {})
  const next = applyOps(idx, r.ops, store.blocks)
  assert.equal(next.outgoing.get('host')?.find((e) => e.kind === 'embed')?.to, 'a2')
  assert.equal(fingerprint(next), fingerprint(rebuild(store.blocks)), '增量与全量逐字节一致')
})

test('行内实例与行内标签都是引用：#名 按目标身份分 inline／tagMention', () => {
  const tag = b('tag', '人物', { props: { _aliases: ['人物'], _lists: ['tag'] } })
  const record = b('rec', '张三', { props: { _tags: ['tag'] } })
  const note = b('note', '写了 #张三 和 #人物', {
    content: [
      ...textRuns('写了 '),
      ref('r1', 'rec', { flavor: '#' }),
      ...textRuns(' 和 '),
      ref('r2', 'tag', { flavor: '#' }),
    ],
  })
  const blocks = [tag, record, note]
  const ids = (where: QueryNode) => runQuery({ where }, { blocks }).map((h) => h.blockId)
  assert.deepEqual(ids({ ref: 'rec' }), ['note'], '胶囊指向记录＝指向具体目标的引用')
  assert.deepEqual(ids({ ref: 'tag' }), ['note'], '行内标签也算引用；分类语义另由 {tag} 答')

  // 显式 flavor:tag 不看目标身份，总是 tagMention；历史 # 指向实例仍是 inline
  const explicitNote = b('note2', '显式 #张三', {
    content: [ref('r3', 'rec', { flavor: 'tag' })],
  })
  const capsuleNote = b('note3', '显式胶囊', {
    content: [ref('r4', 'rec', { flavor: 'obj' })],
  })
  const withExplicit = [...blocks, explicitNote, capsuleNote]
  assert.deepEqual(
    runQuery({ where: { ref: { to: 'rec', kind: 'tagMention' } } }, { blocks: withExplicit }).map((h) => h.blockId),
    ['note2'],
    '显式行内标签指向实例也是 tagMention；显式 obj 胶囊不是 tagMention',
  )
  assert.deepEqual(
    runQuery({ where: { ref: { to: 'rec', kind: 'inline' } } }, { blocks: withExplicit }).map((h) => h.blockId),
    ['note', 'note3'],
    '历史 # 与显式 obj 指向实例都仍是 inline（不重分类）',
  )
  const idxExplicit = rebuild(withExplicit)
  assert.deepEqual(
    queryByIndex(idxExplicit, withExplicit, { where: { ref: { to: 'rec', kind: 'tagMention' } } }).map((h) => h.blockId),
    ['note2'],
    '索引路径同口径',
  )

  // 索引路径与纯函数路径同口径（tagClass 集合由 rebuild 自收）
  const idx = rebuild(blocks)
  assert.deepEqual(
    queryByIndex(idx, blocks, { where: { ref: 'rec' } }).map((h) => h.blockId),
    ['note'],
  )

  // 引用栏收胶囊与行内标签；提及栏只剩无指向的文本命中（原子不进正文投影）
  const kb = new MemoryKb(new BlockStore(blocks))
  const rec = blocks.find((x) => x.id === 'rec')!
  const refs = derivedRecordsOf(rec, kb, 'refs')
  assert.deepEqual(refs.map((r) => r.block.id), ['note'], '记录的引用栏收行内实例')
  const mentions = derivedRecordsOf(rec, kb, 'mentions')
  assert.deepEqual(mentions.map((r) => r.block.id), [], '原子不进提及栏')
  const tagRows = derivedRecordsOf(tag, kb, 'refs')
  assert.deepEqual(tagRows.map((r) => r.block.id), ['note'], '标签的引用栏收行内标签')
})

test('摘录：_cite 派生 cites 边，进引用口径与反链栏', () => {
  const book = b('book', '一本书')
  const quote = b('quote', '一句引文', {
    props: { _cite: { block: 'book', locator: { kind: 'epub', cfi: 'epubcfi(/6/2)' } } },
  })
  const blocks = [book, quote]
  const ids = (where: QueryNode) => runQuery({ where }, { blocks }).map((h) => h.blockId)
  assert.deepEqual(ids({ ref: 'book' }), ['quote'], '摘录也算引用')
  assert.deepEqual(ids({ ref: { to: 'book', kind: 'cites' } }), ['quote'], '可按 cites 收窄')
  assert.deepEqual(ids({ ref: { to: 'book', kind: 'inline' } }), [], '摘录不是正文引用')

  const idx = rebuild(blocks)
  assert.deepEqual(
    queryByIndex(idx, blocks, { where: { ref: 'book' } }).map((h) => h.blockId),
    ['quote'],
    '索引路径与纯函数路径同口径',
  )

  const kb = new MemoryKb(new BlockStore(blocks))
  const refs = derivedRecordsOf(book, kb, 'refs')
  assert.deepEqual(refs.map((r) => r.block.id), ['quote'], '反链栏列得出摘录')
  assert.deepEqual(refs[0].derived?.relKindKeys, ['cites'])
  assert.deepEqual(refs[0].derived?.relKinds, ['摘录'])
})

test('坏 _cite 不产生边：摘录退化成普通块，不静默指错', () => {
  const book = b('book', '一本书')
  const quote = b('quote', '一句引文', {
    props: { _cite: { block: 'book', locator: { kind: 'pdf', spans: [] } } },
  })
  assert.deepEqual(runQuery({ where: { ref: 'book' } }, { blocks: [book, quote] }), [])
})

test('canonicalSpec：ref 的对象形式能存活，kind 规范成数组', () => {
  assert.deepEqual(canonicalSpec({ where: { ref: { to: 'x', kind: 'property' } } }), {
    where: { ref: { to: 'x', kind: ['property'] } },
  })
  assert.deepEqual(canonicalSpec({ where: { ref: 'x' } }), { where: { ref: 'x' } })
})

test('索引路径与纯函数路径：ref 的 kind 口径一致', () => {
  const blocks = forest()
  const idx = rebuild(blocks)
  const spec = { where: { ref: { to: 'target', kind: ['property'] as const } } }
  assert.deepEqual(
    queryByIndex(idx, blocks, spec).map((h) => h.blockId),
    runQuery(spec, { blocks }).map((h) => h.blockId),
  )
})

test('成员：标签块自己的成员不含正文 #名 提及', () => {
  const blocks = forest()
  const tag = blocks.find((b) => b.id === 'tag')!
  const spec = derivedSpecOf(tag, blocks, 'members')
  // 成员条件按**标签块 id**存（改名不影响语义）；显示名由 chips 现解析
  assert.deepEqual(spec, { where: { tag: tag.id } })
  const kb = new MemoryKb(new BlockStore(blocks))
  const rows = derivedRecordsOf(tag, kb, 'members')
  assert.deepEqual(rows.map((r) => r.block.id), ['src'], '只有 _tags 归属算成员')
})

test('提及：只剩纯文本命中，#名 行内标签归反链栏', () => {
  const blocks = forest()
  const tag = blocks.find((b) => b.id === 'tag')!
  const kb = new MemoryKb(new BlockStore(blocks))
  const mentions = derivedRecordsOf(tag, kb, 'mentions')
  assert.deepEqual(mentions.map((r) => r.block.id), [], '#名 是 tagMention 引用，不进提及栏')
  const refs = derivedRecordsOf(tag, kb, 'refs')
  assert.deepEqual(refs.map((r) => r.block.id), ['mention'], '行内标签进反链栏')
})

test('增量：改属性 ref 值 ⇒ 关系边跟着换，且与全量重建一致', () => {
  const blocks = forest()
  const store = new BlockStore(JSON.parse(JSON.stringify(blocks)))
  const kb = new MemoryKb(store)
  const idx = rebuild(store.blocks)
  const r = kb.tx((tx) => {
    tx.patch('src', (x) => {
      x.props = { ...(x.props ?? {}), prop: 'mention' }
    })
  })
  const next = applyOps(idx, r.ops, store.blocks)
  assert.equal(fingerprint(next), fingerprint(rebuild(store.blocks)))
  assert.deepEqual(
    runQuery({ where: { ref: { to: 'target', kind: 'property' } } }, { blocks: store.blocks }),
    [],
    '旧属性边摘掉',
  )
})
