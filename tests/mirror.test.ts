/**
 * 自动镜像：只有一枚普通块引用的块由内容派生呈镜像（不落第二份指针）。
 * 判据边界：行内标签/实例提及、日期引用、附文、其他原子、宿主自有子树、身份块都不算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  EMBED_PROP,
  FOLLOW_VIEW,
  autoMirrorRef,
  bodyKindOf,
  embedBodyOf,
  hasBody,
  isAutoMirrorBlock,
  presentationEmbedRef,
  resolveEmbed,
  sourceOf,
  type Block,
} from '../src/core/index.ts'
import { writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'

const ref = (to: string, extra: Record<string, unknown> = {}) => ({ id: `r-${to}`, t: 'ref' as const, to, ...extra })
const mk = (id: string, content: Block['content'], children: Block[] = [], props?: Record<string, unknown>): Block => ({
  id,
  content,
  children,
  created: 1000,
  modified: 1000,
  ...(props ? { props } : {}),
})

test('autoMirrorRef：单枚普通块引用、无附文、无自有子块 ⇒ 镜像指向目标', () => {
  const b = mk('h', [ref('t')])
  assert.deepEqual(autoMirrorRef(b), { block: 't', view: FOLLOW_VIEW })
  assert.equal(isAutoMirrorBlock(b), true)
  assert.equal(bodyKindOf(b), 'embed')
  assert.equal(hasBody(b), true)
  // 空白文本不算附文（与传递型引用同一条判据）；删掉附文后恢复镜像
  const spaced = mk('h', [...textRuns('  '), ref('t')])
  assert.deepEqual(autoMirrorRef(spaced), { block: 't', view: FOLLOW_VIEW })
  const converted = mk('h', [ref('t'), ...textRuns(' 123')])
  assert.equal(autoMirrorRef(converted), null)
})

test('autoMirrorRef：行内标签/实例提及/日期引用/多枚引用/其他原子都不是镜像', () => {
  for (const flavor of ['#', 'tag', 'obj'] as const) {
    assert.equal(autoMirrorRef(mk('h', [ref('t', { flavor })])), null, `flavor=${flavor} 排除`)
  }
  assert.equal(autoMirrorRef(mk('h', [ref('t', { date: '2026-12-22' })])), null, '日期引用排除')
  assert.equal(autoMirrorRef(mk('h', [ref('t'), ref('u')])), null, '两枚引用排除')
  assert.equal(autoMirrorRef(mk('h', [{ ...ref('t'), to: '' }])), null, '没有目标排除')
  assert.equal(autoMirrorRef(mk('h', [ref('t'), { id: 'l', t: 'link', v: 'x', url: 'https://e.com' }])), null, '其他原子排除')
  assert.equal(autoMirrorRef(mk('h', [ref('t'), { id: 'm', t: 'math', tex: 'x' }])), null, '公式原子排除')
})

test('autoMirrorRef：宿主自有活子块、身份块、显式露面都不自动镜像', () => {
  const child = mk('c', textRuns('x'))
  assert.equal(autoMirrorRef(mk('h', [ref('t')], [child])), null, '宿主自有子树受保护')
  // 软删子块不算活子块（子树不算在场）
  assert.deepEqual(autoMirrorRef(mk('h', [ref('t')], [{ ...child, props: { _deletedAt: 1 } }])), {
    block: 't',
    view: FOLLOW_VIEW,
  })
  assert.equal(autoMirrorRef(mk('h', [ref('t')], [], { _aliases: ['H'] })), null, '有地址的身份块不镜像')
  assert.equal(autoMirrorRef(mk('h', [ref('t')], [], { _lists: ['page'] })), null, '页块不镜像')
  assert.equal(autoMirrorRef(mk('h', [ref('t')], [], { _embed: { block: 'x', view: '' } })), null, '显式露面不叠派生')
  assert.equal(autoMirrorRef(mk('h', [ref('t')], [], { _query: { where: { any: [] } } })), null, '查询块不镜像')
})

test('presentationEmbedRef：显式指针优先；resolveEmbed 对自动镜像给 ok/dangling/self', () => {
  const target = mk('t', textRuns('目标'))
  const find = (id: string): Block | undefined => (id === 't' ? target : undefined)
  const host = mk('h', [ref('t')])
  assert.deepEqual(presentationEmbedRef(host), { block: 't', view: FOLLOW_VIEW })
  assert.deepEqual(presentationEmbedRef(mk('e', [], [], { [EMBED_PROP]: { block: 'x', view: '' } })), {
    block: 'x',
    view: FOLLOW_VIEW,
  })
  assert.equal(resolveEmbed(host, find).status, 'ok')
  assert.equal(resolveEmbed(mk('h', [ref('gone')]), find).status, 'dangling')
  assert.equal(resolveEmbed(mk('h', [ref('h')]), find).status, 'self')
})

test('embedBodyOf：自动镜像按源种类分派镜像/投影（深度 1 截断不追穿环）', () => {
  const target = mk('t', textRuns('目标'), [mk('c', textRuns('子'))])
  const find = (id: string): Block | undefined => (id === 't' ? target : undefined)
  const host = mk('h', [ref('t')])
  assert.equal(embedBodyOf(host, find), 'mirror')
  const viewTarget = mk('t', [], [], { _views: [{ id: 'v1', kind: 'table' }], _activeView: 'v1' })
  assert.equal(
    embedBodyOf(host, (id) => (id === 't' ? viewTarget : undefined)),
    'view',
  )
  // A ↔ B 互相指向：sourceOf 只钻一层就停，不会无限展开
  const a = mk('a', [ref('b')])
  const b2 = mk('b', [ref('a')])
  const cycleFind = (id: string): Block | undefined => (id === 'a' ? a : id === 'b' ? b2 : undefined)
  assert.deepEqual(sourceOf(a, cycleFind), { kind: 'children', blockId: 'a' })
  assert.deepEqual(sourceOf(b2, cycleFind), { kind: 'children', blockId: 'b' })
})

test('附文转换可逆：追加文本丢掉镜像资格，删回单枚引用恢复', () => {
  const b = mk('h', [ref('t')])
  writeBlockContent(b, [...b.content, { t: 'text', v: ' 123' }])
  assert.equal(autoMirrorRef(b), null)
  writeBlockContent(b, [ref('t')])
  assert.deepEqual(autoMirrorRef(b), { block: 't', view: FOLLOW_VIEW })
})

test('自动镜像块标契约：虚线圆环＋中心点，悬停放大中心点，仅用语义 token', () => {
  const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')
  assert.match(css, /\.blk\[data-mirror='auto'\][\s\S]*?\.marker::before\s*\{[^}]*border:\s*1px dashed var\(--identity-c, var\(--ui-text-tertiary\)\)/, '镜像块标是虚线圆')
  assert.match(css, /\.blk\[data-mirror='auto'\][\s\S]*?\.marker::after\s*\{[^}]*border-radius:\s*var\(--ui-radius-pill\)/, '镜像块标有中心圆点')
  assert.match(css, /\.blk\[data-mirror='auto'\][\s\S]*?\.marker:hover::after\s*\{[^}]*transform:\s*scale\(1\.4\)/, '悬停放大中心点')
  assert.doesNotMatch(css, /\.blk\[data-mirror='auto'\][^}]*var\(--c-/, '不直连颜色变量')
})
