/**
 * 一条命中怎么说：⌘P 浮层与中心搜索面共用 describeHit——
 * 高亮片段、住哪（祖先链兜底）、来路透传，两处各拼一遍迟早分叉。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../../src/core/index.ts'
import { CODE_TYPE, mkBlock } from '../../src/core/index.ts'
import { mkPropDef } from '../../src/core/props/props.ts'
import { describeHit } from '../../src/app/search/hits.ts'
import type { KbClient } from '../../src/core/kb/types.ts'

/** describeHit 只用 KbClient 的两格：按 id 取、问祖先链 */
function client(blocks: Block[]): KbClient {
  const all: Block[] = []
  const collect = (list: readonly Block[]): void => {
    for (const b of list) {
      all.push(b)
      collect(b.children)
    }
  }
  collect(blocks)
  const byId = new Map(all.map((b) => [b.id, b]))
  const pathOf = (id: string): Block[] => {
    const out: Block[] = []
    const walk = (list: Block[], chain: Block[]): boolean => {
      for (const b of list) {
        if (b.id === id) {
          out.push(...chain, b)
          return true
        }
        if (walk(b.children, [...chain, b])) return true
      }
      return false
    }
    walk(blocks, [])
    return out
  }
  return { get: (id) => byId.get(id), pathOf } as unknown as KbClient
}

function seed(): { kb: KbClient; page: Block; child: Block } {
  const page = mkBlock('产品')
  page.props = { ...page.props, _aliases: ['产品'] }
  const child = mkBlock('搜索面探针正文')
  page.children.push(child)
  return { kb: client([page]), page, child }
}

test('命中行：正文命中给高亮片段，祖先链当「住哪」', () => {
  const { kb, child } = seed()
  const view = describeHit(kb, { blockId: child.id, score: 0 }, '探针')
  assert.ok(view)
  assert.equal(view.blockId, child.id)
  const marked = view.parts.filter((p) => p.mark).map((p) => p.text)
  assert.deepEqual(marked, ['探针'], `命中的字要打标：${JSON.stringify(view.parts)}`)
  assert.equal(view.hint, '产品', `子块的「住哪」是祖先链：${view.hint}`)
})

test('搜索路径只标普通块引用，逐段分清同名正文、锚文字及标签，不改命中摘要', () => {
  const root = mkBlock('日期')
  const target = mkBlock('旧名', { props: { _aliases: ['Qua'] } })
  const ref = mkBlock([{ id: 'r', t: 'ref', to: target.id, label: '过时快照' }])
  const same = mkBlock('Qua')
  const mixed = mkBlock([
    { t: 'text', v: '编辑器 ' },
    { id: 'a', t: 'ref', to: target.id, anchor: 'Q&A <摘>' },
    { t: 'text', v: ' / ' },
    { id: 't', t: 'ref', to: target.id, flavor: 'tag' },
  ])
  root.children.push(ref, same)
  ref.children.push(mixed)
  const item = mkBlock('命中')
  const twin = mkBlock('命中')
  mixed.children.push(item)
  same.children.push(twin)
  const kb = client([root, target])
  const hit = (b: Block) => describeHit(kb, { blockId: b.id, score: 0 }, '命中')
  assert.equal(hit(item)?.hint, '日期 › [Qua] › 编辑器 [Q&A <摘>] / Qua')
  assert.equal(hit(twin)?.hint, '日期 › Qua')
  assert.equal(hit(ref)?.parts.map((x) => x.text).join(''), 'Qua')
  target.props!._aliases = ['新名']
  assert.equal(hit(item)?.hint, '日期 › [新名] › 编辑器 [Q&A <摘>] / 新名')
})

test('命中行是呈现投影：引用锚文本/目标名进入片段，不被 plainText 丢掉', () => {
  const page = mkBlock('产品')
  page.props = { ...page.props, _aliases: ['产品'] }
  const target = mkBlock('目标')
  target.props = { ...target.props, _aliases: ['目标'] }
  const child = mkBlock([
    { id: 'r1', t: 'ref', to: target.id, anchor: '同步', label: '旧名' },
    { t: 'text', v: '一下' },
  ])
  page.children.push(child)
  const kb = client([page, target])
  const view = describeHit(kb, { blockId: child.id, score: 0 }, '同步')
  assert.ok(view)
  assert.equal(view.parts.map((p) => p.text).join(''), '同步一下', '锚文本要出现在行内片段里')
  assert.deepEqual(view.parts.filter((p) => p.mark).map((p) => p.text), ['同步'], '命中的锚文本要打标')
  assert.equal(view.source, 'anchor', '来路仍应标出锚文本')
})

test('命中行是来源摘要：标签/属性命中显示整句＋来源原文（标出），代码命中显示代码文本', () => {
  const page = mkBlock('来源探针页')
  page.props = { ...page.props, _aliases: ['来源探针页'] }
  const tag = mkBlock('标签探针')
  tag.props = { ...tag.props, _aliases: ['标签探针'] }
  const def = mkBlock('属性定义')
  def.props = { ...def.props, _kind: 'text' }
  const tagged = mkBlock('标签归属行')
  tagged.props = { ...tagged.props, _tags: [tag.id] }
  const withProp = mkBlock('属性值行')
  withProp.props = { ...withProp.props, [def.id]: '属性探针' }
  const code = mkBlock('代码块标题', { props: { _type: CODE_TYPE, _code: '代码探针' } })
  page.children.push(tagged, withProp, code)
  const kb = client([page, tag, def])

  const tagView = describeHit(kb, { blockId: tagged.id, score: 0, source: 'tag' }, '标签探针')
  assert.ok(tagView)
  assert.deepEqual(tagView.parts.map((p) => p.text), ['标签归属行 · #', '标签探针'], '标签命中：整句保留，标签名以 #名 附在句尾')
  assert.deepEqual(tagView.parts.filter((p) => p.mark).map((p) => p.text), ['标签探针'])

  const propView = describeHit(kb, { blockId: withProp.id, score: 0, source: 'prop' }, '属性探针')
  assert.ok(propView)
  assert.deepEqual(propView.parts.map((p) => p.text), ['属性值行 · ', '属性探针'], '属性命中：整句保留，属性值附在句尾')
  assert.deepEqual(propView.parts.filter((p) => p.mark).map((p) => p.text), ['属性探针'])

  const codeView = describeHit(kb, { blockId: code.id, score: 0, source: 'content' }, '代码探针')
  assert.ok(codeView)
  assert.ok(codeView.parts.map((p) => p.text).join('').includes('代码探针'), '代码身体命中要显示代码文本')
  assert.deepEqual(codeView.parts.filter((p) => p.mark).map((p) => p.text), ['代码探针'], '代码词要打标')
})

test('顶组页/标签行：名字命中行不给重复自己的「住哪」，group 透传', () => {
  const page = mkBlock('说明', { props: { _aliases: ['项目计划'], _lists: ['page'] } })
  const kb = client([page])
  const view = describeHit(kb, { blockId: page.id, score: 0, source: 'alias', group: 'identity' }, '项目')
  assert.ok(view)
  assert.equal(view.group, 'identity')
  assert.equal(view.hint, '', '顶层页的名字已经由片段给出，hint 不应再回显')
  assert.deepEqual(view.parts, [{ text: '项目', mark: true }, { text: '计划' }])
})

test('经由正文/属性命中的页/标签仍判为身份组；片段含命中词时 hint 仍报身份名，非身份的具名块不入组', () => {
  const page = mkBlock('项目说明', { props: { _aliases: ['说明页'], _lists: ['page'] } })
  const tag = mkBlock('项目分类', { props: { _aliases: ['分类'], _lists: ['tag'] } })
  const both = mkBlock('项目提示', { props: { _aliases: ['提示词'], _lists: ['page', 'tag'] } })
  const ordinary = mkBlock('项目正文', { props: { _aliases: ['项目卡'] } })
  const kb = client([page, tag, both, ordinary])

  for (const [b, label] of [
    [page, '说明页'],
    [tag, '分类'],
    [both, '提示词'],
  ] as const) {
    const view = describeHit(kb, { blockId: b.id, score: 0, source: 'content' }, '项目')
    assert.ok(view)
    assert.equal(view.group, 'identity', `${label} 经正文命中仍是页/标签身份`)
    assert.equal(view.hint, label, '片段显示的是描述不是名字，hint 要报出身份名')
    assert.deepEqual(view.parts.filter((p) => p.mark).map((p) => p.text), ['项目'])
  }

  const plain = describeHit(kb, { blockId: ordinary.id, score: 0, source: 'content' }, '项目')
  assert.ok(plain)
  assert.equal(plain.group, undefined, '带别名的普通块不因来源或被判成页/标签')
  assert.equal(plain.hint, '项目卡')
})

test('正文为空的块整行用块名（顶层块的「住哪」是它自己的名字）', () => {
  const { kb, page } = seed()
  const view = describeHit(kb, { blockId: page.id, score: 0 }, '')
  assert.ok(view)
  assert.deepEqual(view.parts, [{ text: '产品' }])
  assert.equal(view.hint, '产品')
})

test('来路透传（经由标注由渲染分支决定）；块不在森林里 ⇒ null', () => {
  const { kb, child } = seed()
  const withSource = describeHit(kb, { blockId: child.id, score: 0, source: 'alias' }, '')
  assert.equal(withSource?.source, 'alias')
  assert.equal(describeHit(kb, { blockId: 'nope', score: 0 }, ''), null)
})

test('正文投影与行说法同源：片段拼回是正文投影的一段（窗口外用省略号裁）', () => {
  const { kb, child } = seed()
  const view = describeHit(kb, { blockId: child.id, score: 0 }, '探针')
  assert.ok(view)
  const joined = view.parts.map((p) => p.text).join('')
  const plain = child.content.filter((r) => r.t === 'text').map((r) => r.v).join('')
  assert.ok(plain.includes(joined.replace('…', '')) || joined.includes('…'))
})

test('拼音命中：名字按发音区间标出且带「拼音」标记；字面命中与扫描降级不标', () => {
  const page = mkBlock('')
  page.props = { ...page.props, _aliases: ['日本'] }
  const kb = client([page])

  const pinyin = describeHit(kb, { blockId: page.id, score: 0, source: 'alias' }, 'rb')
  assert.ok(pinyin)
  assert.equal(pinyin.byPinyin, true, '拼音/首字母命中要能解释自己')
  assert.deepEqual(pinyin.parts, [{ text: '日本', mark: true }], '别名行按发音命中区间标出（整名即命中窗）')
  assert.equal(pinyin.source, 'alias')

  const literal = describeHit(kb, { blockId: page.id, score: 0, source: 'alias' }, '日本')
  assert.ok(literal)
  assert.equal(literal.byPinyin, undefined, '字面命中不是拼音命中')
  assert.deepEqual(literal.parts.filter((p) => p.mark).map((p) => p.text), ['日本'])

  const multi = describeHit(kb, { blockId: page.id, score: 0, fts: true }, 'rb')
  assert.ok(multi)
  assert.equal(multi.byPinyin, true, '多组 FTS 计划没有 source，也仍是索引给的拼音命中')

  const scan = describeHit(kb, { blockId: page.id, score: 0 }, 'rb')
  assert.ok(scan)
  assert.equal(scan.byPinyin, true, '扫描降级走同一套发音谓词，拼音命中同样标出')

  const mixed = describeHit(kb, { blockId: page.id, score: 0, fts: true }, '日本 rb')
  assert.ok(mixed)
  assert.equal(mixed.byPinyin, true, '混合查询里走拼音的那个词也要标出来（rb 无字面来源）')

  const mixedLiteral = describeHit(kb, { blockId: page.id, score: 0, fts: true }, '日本 日')
  assert.ok(mixedLiteral)
  assert.equal(mixedLiteral.byPinyin, undefined, '混合查询里两个词都有字面来源，不标拼音')
})


test('跨来源命中：正文与属性各含一个词，来源清单两个都说，片段仍可高亮', () => {
  const def = mkPropDef('类型', 'text')
  const b = mkBlock('今天天气很好', { props: { [def.id]: '游玩' } })
  const kb = client([def, b])
  const view = describeHit(kb, { blockId: b.id, score: 0 }, '天气 游玩')
  assert.ok(view)
  assert.deepEqual(view.sources, ['content', 'prop'], '两个来源都贡献了这次命中')
  assert.equal(view.source, 'content', '主来源是正文（片段从它取）')
  assert.deepEqual(view.parts.filter((p) => p.mark).map((p) => p.text), ['天气', '游玩'], '跨来源的两个命中词都要在片段里标出')
  assert.equal(view.parts.map((p) => p.text).join(''), '今天天气很好 · 游玩', '来源原文附在句尾解释为什么经由属性')
  assert.equal(view.byPinyin, undefined, '两个词都在字面里找到了，不是拼音命中')
})

test('行内元素命中：按引用目标名搜时整句保留（锚文本在句中），目标名附在句尾标出', () => {
  const target = mkBlock('', { props: { _aliases: ['虎鲸'] } })
  const b = mkBlock('')
  b.content = [
    { t: 'text', v: '看这个' },
    { t: 'ref', id: 'r-anchor-1', to: target.id, anchor: '合同第三版' },
    { t: 'text', v: '和后续安排' },
  ]
  const kb = client([target, b])

  const byTarget = describeHit(kb, { blockId: b.id, score: 0, fts: true }, '虎鲸')
  assert.ok(byTarget)
  const joined = byTarget.parts.map((p) => p.text).join('')
  assert.ok(joined.includes('看这个合同第三版和后续安排'), `整句应在行上：${joined}`)
  assert.ok(byTarget.parts.some((p) => p.mark && p.text === '虎鲸'), '目标名以来源原文身份标出')

  const byAnchor = describeHit(kb, { blockId: b.id, score: 0, fts: true }, '合同')
  assert.ok(byAnchor)
  assert.ok(
    byAnchor.parts.map((p) => p.text).join('').includes('看这个合同第三版和后续安排'),
    '按锚文本命中照旧整句',
  )
})

test('非正文来源命中：属性值/归属标签命中时整句保留，命中词附在句尾标出', () => {
  const def = mkPropDef('类型', 'text')
  const tag = mkBlock('', { props: { _aliases: ['番剧'], _lists: ['tag'] } })
  const b = mkBlock('今天天气很好', { props: { [def.id]: '游玩', _tags: [tag.id] } })
  const kb = client([def, tag, b])

  const byProp = describeHit(kb, { blockId: b.id, score: 0, source: 'prop' }, '游玩')
  assert.ok(byProp)
  const joinedProp = byProp.parts.map((p) => p.text).join('')
  assert.ok(joinedProp.includes('今天天气很好'), `属性命中也要整句：${joinedProp}`)
  assert.ok(byProp.parts.some((p) => p.mark && p.text === '游玩'), '属性值在句尾标出')

  const byTag = describeHit(kb, { blockId: b.id, score: 0, source: 'tag' }, '番剧')
  assert.ok(byTag)
  const joinedTag = byTag.parts.map((p) => p.text).join('')
  assert.ok(joinedTag.includes('今天天气很好'), `标签命中也要整句：${joinedTag}`)
  assert.ok(byTag.parts.some((p) => p.mark && p.text === '番剧'), '标签名在句尾标出')
})

test('行内元素命中：按链接 URL 搜时整句保留，URL 附在句尾标出', () => {
  const b = mkBlock('')
  b.content = [
    { t: 'text', v: '见' },
    { t: 'link', v: '官网', url: 'https://example.com/docs' },
    { t: 'text', v: '说明' },
  ]
  const kb = client([b])
  const view = describeHit(kb, { blockId: b.id, score: 0, fts: true }, 'example')
  assert.ok(view)
  const joined = view.parts.map((p) => p.text).join('')
  assert.ok(joined.includes('见官网说明'), `整句应在行上：${joined}`)
  assert.ok(view.parts.some((p) => p.mark && p.text === 'example'), 'URL 命中词标出')
})

test('一块多图只标实际贡献查询词的资产，跨正文、属性与拼音，重复引用只读一次', () => {
  const [body, inline, prop, other] = ['a', 'b', 'c', 'd'].map(c => c.repeat(64))
  const field = mkPropDef('附件', 'asset', { _cardinality: 'many' })
  const b = mkBlock([
    { t: 'text', v: '采购' },
    { t: 'asset', id: 'one', asset: inline },
    { t: 'asset', id: 'two', asset: other },
  ], { props: { _asset: body, [field.id]: [inline, prop] } })
  const data = new Map([[body, '收货'], [inline, '发票'], [prop, '编号 Ab123'], [other, '合计']])
  const reads: string[] = []
  const view = describeHit(client([field, b]), { blockId: b.id, score: 0 }, '采购 fapiao ab123', hash => {
    reads.push(hash)
    return data.get(hash)
  })
  assert.deepEqual(view?.ocrHashes, [inline, prop])
  assert.deepEqual(reads, [body, inline, other, prop])
  assert.deepEqual(view?.sources, ['content', 'ocr'])
  assert.equal(view?.byPinyin, true)
})

test('OCR 来路本身不能定位图片，缓存缺失、空词、文件名或跨图拼音都不猜', () => {
  const left = 'a'.repeat(64)
  const right = 'b'.repeat(64)
  const b = mkBlock([{ id: 'left', t: 'asset', asset: left, label: '发票' }, { id: 'right', t: 'asset', asset: right }])
  const kb = client([b])
  const hit = { blockId: b.id, score: 0, source: 'ocr' as const }
  const split = (hash: string) => hash === left ? '发' : '票'
  assert.equal(describeHit(kb, hit, '发票')?.ocrHashes, undefined)
  assert.equal(describeHit(kb, hit, '发票', split)?.ocrHashes, undefined)
  assert.equal(describeHit(kb, hit, 'fapiao', split)?.ocrHashes, undefined)
  assert.equal(describeHit(kb, hit, '', split)?.ocrHashes, undefined)
  assert.deepEqual(describeHit(kb, hit, '票', split)?.ocrHashes, [right])
  const body = mkBlock('发票', { props: { _asset: left } })
  assert.deepEqual(describeHit(client([body]), { ...hit, blockId: body.id }, '发票', () => '发票')?.ocrHashes, [left])
})
