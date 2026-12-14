/**
 * Markdown 投影的契约：**单向、不改库、不反解首行**。
 *
 * 只钉会静默出错的那几条：
 *   · 大纲里深度只表示列表缩进，不生成标题；
 *   · 文档模式只有「有子块且有名字」的节点成标题，且不超过 6 层；
 *   · 代码围栏不被代码里的反引号打断；图片保文件名；镜像只给链接不展开；
 *   · 引用显示名走同一条解析链（锚文本优先）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, markdownDocumentOf, markdownOutlineOf, markdownOutlineOfRoots, renderMarkdown } from '../src/core/index.ts'
import { ASSET_TYPE, CODE_TYPE, DIVIDER_TYPE, EMBED_TYPE, QUOTE_TYPE } from '../src/core/model/types.ts'
import type { Block } from '../src/core/index.ts'

const page = (name: string, children: Block[] = []): Block => {
  const b = mkBlock('', { props: { _aliases: [name], _lists: ['page'] } })
  b.children = children
  return b
}

const findOf = (blocks: Block[]) => {
  const byId = new Map<string, Block>()
  const walk = (list: readonly Block[]): void => {
    for (const b of list) {
      byId.set(b.id, b)
      walk(b.children)
    }
  }
  walk(blocks)
  return (id: string) => byId.get(id)
}

test('outline：页标题用别名，内容块是嵌套 bullet，深度不生成标题', () => {
  const child = mkBlock('子行')
  const parent = mkBlock('父行', { props: {} })
  parent.children = [child]
  const root = page('项目', [parent, mkBlock('叶子')])
  const md = markdownOutlineOf(root)
  assert.match(md, /^# 项目$/m)
  assert.match(md, /^- 父行$/m)
  assert.match(md, /^  - 子行$/m)
  assert.doesNotMatch(md, /^#{2,6} /m, '大纲不按深度发标题')
})

test('outline：页没有别名时标题就是正文，不把同一句写两遍', () => {
  const root = mkBlock('只有正文的页', { props: { _lists: ['page'] } })
  const md = markdownOutlineOf(root)
  assert.equal(md, '# 只有正文的页')
})

test('document：标题只由 _style:h 决定，不按「有子块」猜', () => {
  const parent = mkBlock('父节')
  parent.children = [mkBlock('叶子')]
  const heading = mkBlock('真标题', { props: { _style: 'h' } })
  heading.children = [mkBlock('标题下')]
  const root = page('文档', [parent, mkBlock('独行'), heading])
  const md = markdownDocumentOf(root)
  assert.match(md, /^## 真标题$/m, 'h 样式按位置派生级别（页名 H1，内容从 H2 起）')
  assert.match(md, /^- 父节$/m, '普通有子块的块仍是列表')
  assert.match(md, /^  - 叶子$/m)
  assert.match(md, /^- 独行$/m)
  assert.doesNotMatch(md, /^## 父节$/m, '出口不再猜标题')
})

test('document：非页文档根按整篇导出——根 H1，正文从 H2 起', () => {
  const heading = mkBlock('亮点', { props: { _style: 'h' } })
  heading.children = [mkBlock('正文', { props: { _style: 'p' } })]
  const root = mkBlock('发布说明', { props: { _docMode: true } })
  root.children = [heading]
  const md = markdownDocumentOf(root)
  assert.match(md, /^# 发布说明$/m)
  assert.match(md, /^## 亮点$/m)
  assert.match(md, /^正文$/m, '正文段落不带列表标记')
  assert.doesNotMatch(md, /^# 亮点$/m, '正文不应成为 H1')
  const copied = markdownOutlineOfRoots([root])
  assert.match(copied, /^# 发布说明$/m)
  assert.match(copied, /^## 亮点$/m)
})

test('document：标题级别派生且封顶 6 级（不伪造 #######）', () => {
  let leaf: Block = mkBlock('最深处')
  for (let i = 0; i < 7; i++) {
    const p = mkBlock(`第${i + 1}层`, { props: { _style: 'h' } })
    p.children = [leaf]
    leaf = p
  }
  const md = markdownDocumentOf(page('深文档', [leaf]))
  assert.doesNotMatch(md, /^#{7,} /m)
  assert.match(md, /^###### 第1层$/m, '第 7 个标题按位置会到 8 级，封顶 6 级')
  assert.match(md, /最深处/)
})

test('代码块：标题 + 围栏 + 语言；代码里的反引号不会提前收尾', () => {
  const code = mkBlock('示例', { props: { _type: CODE_TYPE, _lang: 'ts', _code: 'const s = "```"' } })
  const md = markdownOutlineOf(page('代码', [code]))
  assert.match(md, /^- 示例$/m)
  assert.match(md, /```ts/)
  assert.match(md, /````/, '围栏要比代码里最长的反引号串更长')
  assert.match(md, /const s = "```"/)
})

test('行内：marks、外链、引用锚文本、图片文件名各按形状读', () => {
  const target = mkBlock('', { props: { _aliases: ['目标'] } })
  const ref = { id: 'r1', t: 'ref' as const, to: target.id, label: '目标', anchor: '合同第三版' }
  const line = mkBlock([
    { t: 'text', v: '粗', marks: { bold: true } },
    { t: 'link', id: 'l1', v: '官网', url: 'https://example.com/a(b)' },
    ref,
    { t: 'asset', id: 'a1', asset: 'hash', label: '封面图.png' },
  ])
  const md = markdownOutlineOf(page('行内', [line]), { find: findOf([target, line]) })
  assert.match(md, /\*\*粗\*\*/)
  assert.match(md, /\[官网\]\(<https:\/\/example\.com\/a\(b\)>\)/)
  assert.match(md, /合同第三版/)
  assert.match(md, /!\[封面图\.png\]\(qua-asset:\/\/hash\)/)
})

test('图片块/分割线/镜像：图片保说明，镜像只给源链接不展开', () => {
  const source = page('源页', [mkBlock('源里的字')])
  const asset = mkBlock('图说', { props: { _type: ASSET_TYPE, _asset: 'abc' } })
  const divider = mkBlock('', { props: { _type: DIVIDER_TYPE } })
  const mirror = mkBlock('', { props: { _type: EMBED_TYPE, _embed: { block: source.id } } })
  const md = markdownOutlineOf(page('混合', [asset, divider, mirror]), { find: findOf([source, asset, divider, mirror]) })
  assert.match(md, /!\[图说\]\(qua-asset:\/\/abc\)/)
  assert.match(md, /^---$/m)
  assert.match(md, new RegExp(`\\[源页\\]\\(qua://block/${source.id}\\)`), '没给逻辑库 id 时保持旧形状，不假造跨库地址')
  assert.doesNotMatch(md, /源里的字/, '镜像不把源内容复制进导出')

  const lib = '01a240a7282e7001a5f23fcfa35225e9'
  const linked = markdownOutlineOf(page('混合', [mirror]), {
    find: findOf([source, mirror]),
    logicalLibraryId: lib,
  })
  assert.match(linked, new RegExp(`\\[源页\\]\\(qua://${lib}/${source.id}\\)`))
})

test('分割线带说明：线照写，说明另起一行正文（字不丢；回读成线＋段落两块）', () => {
  const line = mkBlock('第二部分', { props: { _type: DIVIDER_TYPE } })
  const md = markdownOutlineOf(page('分隔', [line]))
  assert.match(md, /^---$/m, `线还在：${JSON.stringify(md)}`)
  assert.match(md, /第二部分/, '说明不能静默丢掉')
  assert.ok(md.indexOf('第二部分') > md.indexOf('---'), '说明排在线后，读作「线 ＋ 一行正文」')

  // 空的分割线不凭空补段落（空块不制造内容）：线之后不许再跟一行
  const empty = mkBlock('', { props: { _type: DIVIDER_TYPE } })
  const bare = markdownOutlineOf(page('分隔', [empty]))
  assert.equal((bare.match(/^---$/gm) ?? []).length, 1)
  assert.equal(bare.slice(bare.lastIndexOf('---') + 3).trim(), '', `空线不该多出正文：${JSON.stringify(bare)}`)
})

test('格式注册表：两个 id 都可用，未知 id 不硬塞', () => {
  const root = page('格式', [mkBlock('一行')])
  assert.equal(renderMarkdown('markdown-outline', root), markdownOutlineOf(root))
  assert.equal(renderMarkdown('markdown-document', root), markdownDocumentOf(root))
  assert.equal(renderMarkdown('markdown-outline', root).includes('- 一行'), true)
})

test('文档模式同样不吞子块：页/标签/镜像/引号/分割线', () => {
  const nestedPage = page('页名', [mkBlock('页里的一行')])
  const tag = mkBlock('标签名', { props: { _aliases: ['标签名'], _lists: ['tag'] } })
  tag.children = [mkBlock('标签下的一行')]
  const mirror = mkBlock('', { props: { _type: EMBED_TYPE, _embed: { block: nestedPage.id } } })
  mirror.children = [mkBlock('镜像下的一行')]
  const quote = mkBlock('引用', { props: { _type: QUOTE_TYPE } })
  quote.children = [mkBlock('引用里的一行')]
  const divider = mkBlock('', { props: { _type: DIVIDER_TYPE } })
  divider.children = [mkBlock('分割线后的一行')]

  const root = page('根', [tag, mirror, quote, divider])

  const md = markdownOutlineOf(root, {
    find: findOf([nestedPage, tag, mirror, quote, divider]),
  })
  // 镜像只读成源链接，不把源的子块搬进来——钉的是「镜像自己的子块不丢」。
  for (const text of ['标签下的一行', '镜像下的一行', '引用里的一行', '分割线后的一行']) {
    assert.match(md, new RegExp(text), `大纲模式漏了「${text}」：${JSON.stringify(md)}`)
  }
  assert.doesNotMatch(md, /页里的一行/, `镜像不该复制源的子块：${JSON.stringify(md)}`)

  const doc = markdownDocumentOf(root, {
    find: findOf([nestedPage, tag, mirror, quote, divider]),
  })
  for (const text of ['标签下的一行', '镜像下的一行', '引用里的一行', '分割线后的一行']) {
    assert.match(doc, new RegExp(text), `文档模式漏了「${text}」：${JSON.stringify(doc)}`)
  }
})
