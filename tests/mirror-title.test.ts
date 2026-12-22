/**
 * 自动镜像页根行：纯判据、层级保留改名、真实同步计数（未知不伪造）、样式与字典契约。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  isAutoMirrorAliasRoot,
  mirrorRenamedPrimaryAlias,
  mirrorSyncEditCount,
  mirrorTitleLeaf,
  writeRename,
  type Block,
  type RelationEdge,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, content: Block['content'], props?: Record<string, unknown>): Block => ({
  id,
  content,
  children: [],
  created: 1000,
  modified: 1000,
  ...(props ? { props } : {}),
})

test('isAutoMirrorAliasRoot：只认非日记、带 page/tag 露面、有别名且非 _display=text 的源块', () => {
  assert.equal(isAutoMirrorAliasRoot(mk('p', textRuns('描述'), { _lists: ['page'], _aliases: ['死亡笔记'] })), true)
  assert.equal(
    isAutoMirrorAliasRoot(mk('p2', [], { _lists: ['page', 'tag'], _aliases: ['动画/番剧'] })),
    true,
    '兼位页仍算页根行',
  )
  assert.equal(
    isAutoMirrorAliasRoot(mk('p3', textRuns('描述'), { _lists: ['page'], _aliases: ['页名'], _display: 'text' })),
    false,
    '显示文本的页不换标题槽',
  )
  assert.equal(isAutoMirrorAliasRoot(mk('t', [], { _lists: ['tag'], _aliases: ['标签'] })), true, '仅 tag 块也按别名模式')
  assert.equal(
    isAutoMirrorAliasRoot(mk('pt', [], { _lists: ['page', 'tag'], _aliases: ['页兼标签'] })),
    true,
    '页+标签双身份同样按别名模式',
  )
  assert.equal(isAutoMirrorAliasRoot(mk('n', textRuns('普通块'))), false, '普通块不改')
  assert.equal(isAutoMirrorAliasRoot(mk('no-alias', [], { _lists: ['page'] })), false, '无别名不改')
  assert.equal(
    isAutoMirrorAliasRoot(mk('j', [], { _lists: ['page'], _aliases: ['2026-12-22'], _date: '2026-12-22' })),
    false,
    '日记只读不改',
  )
  assert.equal(isAutoMirrorAliasRoot(undefined), false)
})

test('mirrorTitleLeaf 与 mirrorRenamedPrimaryAlias：保留层级前缀，空名拒绝，不碰源描述', () => {
  const flat = mk('p1', textRuns('原描述'), { _lists: ['page'], _aliases: ['死亡笔记'] })
  assert.equal(mirrorTitleLeaf(flat), '死亡笔记')
  assert.equal(mirrorRenamedPrimaryAlias('死亡笔记', '死亡笔记123'), '死亡笔记123')
  assert.equal(mirrorRenamedPrimaryAlias('死亡笔记', '   '), '')

  const nested = mk('p2', textRuns('保留描述'), { _lists: ['page'], _aliases: ['番剧/2026/冰剑'] })
  assert.equal(mirrorTitleLeaf(nested), '冰剑')
  const renamed = mirrorRenamedPrimaryAlias('番剧/2026/冰剑', '冰剑 第二季')
  assert.equal(renamed, '番剧/2026/冰剑 第二季')
  writeRename(nested, '番剧/2026/冰剑', renamed)
  assert.deepEqual(nested.props?._aliases, ['番剧/2026/冰剑 第二季'])
  assert.deepEqual(nested.content, textRuns('保留描述'), '改主别名不改源描述')
})

test('mirrorSyncEditCount：真实计数（含原页+引用/露面），未知或缓存缺失宿主返回 null', () => {
  const edgeInline = (from: string, count = 1): RelationEdge => ({ from, to: 't', kind: 'inline', count })
  const edgeEmbed = (from: string): RelationEdge => ({ from, to: 't', kind: 'embed', view: '' })

  assert.equal(
    mirrorSyncEditCount({ known: false, edges: [edgeInline('h')], hostId: 'h', targetId: 't' }),
    null,
    '部分工作集未缓存时不伪造数字',
  )
  assert.equal(
    mirrorSyncEditCount({ known: true, edges: [edgeInline('other')], hostId: 'h', targetId: 't' }),
    null,
    '缓存尚未包含当前宿主时不给偏小旧数',
  )
  assert.equal(
    mirrorSyncEditCount({ known: true, edges: [edgeInline('h')], hostId: 'h', targetId: 't' }),
    2,
    '原页 + 1 处镜像 = 2',
  )
  assert.equal(
    mirrorSyncEditCount({
      known: true,
      edges: [edgeInline('h'), edgeEmbed('e1'), edgeInline('m1', 2)],
      hostId: 'h',
      targetId: 't',
    }),
    5,
    '原页 + 1 镜像 + 1 显式露面 + 2 处引用 = 5',
  )
  assert.equal(
    mirrorSyncEditCount({ known: true, edges: [edgeInline('t')], hostId: 't', targetId: 't' }),
    null,
    '自指不算同步编辑',
  )
})

test('镜像原子态交互选择器放行标题槽，点击标题可进入改名', () => {
  const src = readFileSync(resolve('src/ui/block-ui/embed-body.ts'), 'utf8')
  const start = src.indexOf('const MIRROR_INTERACTIVE_SELECTOR = [')
  const block = src.slice(start, src.indexOf('.join(', start))
  assert.match(block, /'\.mirror-title'/, '标题本体不被原子态点击拦截')
  assert.match(block, /'\.mirror-title-slot'/, '标题槽不被原子态点击拦截')
})

test('自动镜像页根行样式契约：仅用语义 token，不改动侧栏焦点复位', () => {
  const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')
  assert.match(css, /border:\s*1\.5px solid var\(--ui-identity-blue\)/, '细蓝圆角框走语义 token')
  const start = css.indexOf(".blk[data-mirror-page-root='1'] {")
  assert.ok(start > 0, 'blocks.css 包含自动镜像页根行样式')
  const slice = css.slice(start, start + 5000)
  assert.match(slice, /var\(--ui-identity-yellow\)/, '黄色同步编辑胶囊走语义 token')
  assert.match(slice, /align-self:\s*center/, '标签芯片容器在单行流中垂直居中，与块标和标题共中线')
  assert.match(slice, /\.mirror-tail-slot > \.mirror-tail/, '尾部落点规则穿透 mirror-tail-slot')
  assert.match(slice, /font-size:\s*var\(--ui-fs-2xs\)/, '同步编辑胶囊使用紧凑字阶减少遮挡')
  assert.doesNotMatch(slice, /tag-chip::before/, '块标签芯片不前置默认 #')
  assert.doesNotMatch(slice, /var\(--c-/, '不直连基础颜色变量')
  assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/, '不写死色值')

  const slotsCss = readFileSync(resolve('src/styles/slots.css'), 'utf8')
  assert.match(slotsCss, /\.dock-window-editor:focus\s*\{\s*outline:\s*none;/, '不加回普通侧栏焦点框')
})
