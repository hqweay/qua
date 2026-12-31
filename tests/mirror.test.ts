/**
 * 自动镜像：只有一枚普通块引用的块由内容派生呈镜像（不落第二份指针）。
 * 判据边界：行内标签/实例提及、日期引用、附文、其他原子、宿主自有子树、身份块都不算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  FOLLOW_VIEW,
  bodyKindOf,
  embedBodyOf,
  hasBody,
  isEmbedBlock,
  embedRefOf,
  resolveEmbed,
  sourceOf,
  type Block,
} from '../src/core/index.ts'
import { writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { mirrorHugBounds } from '../src/ui/block-ui/mirror-hug-ring.ts'

const ref = (to: string, extra: Record<string, unknown> = {}) => ({ id: `r-${to}`, t: 'ref' as const, to, ...extra })
const mk = (id: string, content: Block['content'], children: Block[] = [], props?: Record<string, unknown>): Block => ({
  id,
  content,
  children,
  created: 1000,
  modified: 1000,
  ...(props ? { props } : {}),
})

test('embedRefOf：单枚普通块引用、无附文、无自有子块 ⇒ 镜像指向目标', () => {
  const b = mk('h', [ref('t')])
  assert.deepEqual(embedRefOf(b), { block: 't', view: FOLLOW_VIEW })
  assert.equal(isEmbedBlock(b), true)
  assert.equal(bodyKindOf(b), 'embed')
  assert.equal(hasBody(b), true)
  // 空白文本不算附文（与传递型引用同一条判据）；删掉附文后恢复镜像
  const spaced = mk('h', [...textRuns('  '), ref('t')])
  assert.deepEqual(embedRefOf(spaced), { block: 't', view: FOLLOW_VIEW })
  const converted = mk('h', [ref('t'), ...textRuns(' 123')])
  assert.equal(embedRefOf(converted), null)
})

test('embedRefOf：行内标签/实例提及/日期引用/多枚引用/其他原子都不是镜像', () => {
  for (const flavor of ['tag', 'obj'] as const) {
    assert.equal(embedRefOf(mk('h', [ref('t', { flavor })])), null, `flavor=${flavor} 排除`)
  }
  assert.equal(embedRefOf(mk('h', [ref('t', { date: '2026-12-22' })])), null, '日期引用排除')
  assert.equal(embedRefOf(mk('h', [ref('t'), ref('u')])), null, '两枚引用排除')
  assert.equal(embedRefOf(mk('h', [{ ...ref('t'), to: '' }])), null, '没有目标排除')
  assert.equal(embedRefOf(mk('h', [ref('t'), { id: 'l', t: 'link', v: 'x', url: 'https://e.com' }])), null, '其他原子排除')
  assert.equal(embedRefOf(mk('h', [ref('t'), { id: 'm', t: 'math', tex: 'x' }])), null, '公式原子排除')
})

test('embedRefOf：显示锚文本是用户选定的文字，不把它替换成镜像源标题', () => {
  assert.equal(embedRefOf(mk('h', [ref('t', { anchor: '现在' })])), null)
  assert.deepEqual(embedRefOf(mk('h', [ref('t', { anchor: '' })])), { block: 't', view: FOLLOW_VIEW })
})

test('embedRefOf：宿主自有活子块、身份块、自带视图配置的块都不是引用块', () => {
  const child = mk('c', textRuns('x'))
  assert.equal(embedRefOf(mk('h', [ref('t')], [child])), null, '宿主自有子树受保护')
  // 软删子块不算活子块（子树不算在场）
  assert.deepEqual(embedRefOf(mk('h', [ref('t')], [{ ...child, props: { _deletedAt: 1 } }])), {
    block: 't',
    view: FOLLOW_VIEW,
  })
  assert.equal(embedRefOf(mk('h', [ref('t')], [], { _aliases: ['H'] })), null, '有地址的身份块不镜像')
  assert.equal(embedRefOf(mk('h', [ref('t')], [], { _lists: ['page'] })), null, '页块不镜像')
  assert.equal(embedRefOf(mk('h', [ref('t')], [], { _views: [{ id: 'v', kind: 'table' }] })), null, '引用块不拥有视图配置')
  assert.equal(embedRefOf(mk('h', [ref('t')], [], { _query: { where: { any: [] } } })), null, '查询块不镜像')
})

test('embedRefOf 与 resolveEmbed：ok/dangling/self 三态', () => {
  const target = mk('t', textRuns('目标'))
  const find = (id: string): Block | undefined => (id === 't' ? target : undefined)
  const host = mk('h', [ref('t')])
  assert.deepEqual(embedRefOf(host), { block: 't', view: FOLLOW_VIEW })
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
  assert.equal(embedRefOf(b), null)
  writeBlockContent(b, [ref('t')])
  assert.deepEqual(embedRefOf(b), { block: 't', view: FOLLOW_VIEW })
})

test('自动镜像块标契约：复用普通块标＋外层虚线圈，不覆盖普通块标，仅用语义 token', () => {
  const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')
  assert.match(css, /\.blk\[data-embed='1'\] \.blk-embed-body\[data-embed-body='mirror'\][\s\S]*?\.blk\[data-depth='0'\] > \.left[\s\S]*?::after\s*\{[^}]*border:\s*1px dashed var\(--identity-c, var\(--ui-text-tertiary\)\)/, '镜像块标外层是虚线圆环')
  assert.match(css, /\.blk\[data-embed='1'\] > \.left[\s\S]*?::after\s*\{[^}]*box-sizing:\s*border-box/, '虚线圈不改变普通块标尺寸')
  assert.doesNotMatch(css, /:not\(:has\(> \.marker\.marker-text\)\)::after/, '正圆虚线圈不排除文字块标：所有块标同一形态')
  assert.doesNotMatch(css, /\.blk\[data-mirror='auto'\][^{]*\.marker::before/, '不改写普通块的 ::before 圆点')
  assert.doesNotMatch(css, /\.blk\[data-mirror='auto'\][^{]*\.marker::after/, '不改写普通块的 ::after 折叠底盘')
  assert.doesNotMatch(css, /\.blk\[data-mirror='auto'\][^{]*\.marker-ico[^{]*\{[^}]*display:\s*none/, '不隐藏普通块标图标')
  assert.doesNotMatch(css, /\.blk\[data-mirror='auto'\][^{]*\.grip[^{]*\{[^}]*display:\s*none/, '不隐藏悬停抓手')
  assert.doesNotMatch(css, /\.blk\[data-mirror='auto'\][^}]*var\(--c-/, '不直连颜色变量')
})

test('窄面板和缩放下镜像框不越过行盒，完全在外的字盒不会使选框反转', () => {
  const row = { left: 12.5, right: 212.25 }
  assert.deepEqual(mirrorHugBounds(row, -50, 250), { left: 0, width: 199.75 })
  assert.deepEqual(mirrorHugBounds(row, 40, 55), { left: 24.5, width: 22 })
  assert.deepEqual(mirrorHugBounds(row, 220, 240), { left: 199.75, width: 0 })
  assert.deepEqual(mirrorHugBounds(row, -50, -40), { left: 0, width: 0 })
})

test('镜像框选视觉契约：一份实现；有子块展开时不叠外层框，折回/叶子保留单元素框选', () => {
  const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')
  const ringIdx = css.indexOf('> .mirror-hug-ring {')
  assert.ok(ringIdx > 0, 'blocks.css 包含统一镜像贴合框规则')
  const ringHead = css.slice(Math.max(0, ringIdx - 500), ringIdx)
  assert.match(ringHead, /\[data-mirror='auto'\][\s\S]*\[data-embed-body='mirror'\][\s\S]*\[data-depth='0'\]/, '普通块引用镜像与页镜像共用规则')
  assert.match(ringHead, /\[data-mirror-page-root='1'\]/, '页镜像共用同一份规则')
  const ringBody = css.slice(ringIdx, css.indexOf('}', ringIdx) + 1)
  assert.match(ringBody, /box-sizing:\s*border-box/, '边框对称内距，避免位移跳动')
  assert.match(ringBody, /border:\s*1\.5px solid var\(--ui-accent\)/, '圆角框沿用主题语义 token')
  assert.match(css, /\[data-mirror-state='selected'\]:not\(\[data-has-children='1'\]\)/, '无子块镜像保留单元素框选')
  assert.match(css, /\[data-mirror-state='selected'\]\[data-collapsed='1'\]/, '折叠后恢复单元素框选')
  assert.match(css, /\.blk\[data-mirror-page-root='1'\]\[data-mirror-state='editing'\]::before/, '别名编辑反馈保留')
  assert.match(css, /\.mirror-head:empty\s*\{[^}]*margin-inline-end:\s*-0\.8ch/, '空首格不推正文起点')
  assert.match(css, /data-mirror-page-root='1'\][^{]*\.mirror-head:empty\s*\{[^}]*margin-inline-end:\s*calc\(-0\.8ch - var\(--ui-gap-2\)\)/, '页镜像 flex 列缝一并抵消')
  assert.doesNotMatch(css, /width:\s*calc\(var\(--ui-marker-halo-size\) \+ var\(--ui-gap-1\)\)/, '外层虚线圈不再撑满槽宽')
  assert.match(css, /\)::after\s*\{[^}]*width:\s*var\(--ui-marker-halo-size\);[^}]*border:\s*1px dashed var\(--identity-c/, '外层虚线圈收到底盘直径 18px（旧 20px 偏大），所有块标共用')
})

test('状态圈归一：露面徽章与镜像外圈同一条规则、同一尺寸源，身份位不被状态占用', () => {
  const css = readFileSync(resolve('src/styles/blocks.css'), 'utf8')
  const markerTs = readFileSync(resolve('src/view/editor/marker.ts'), 'utf8')
  const ringIdx = css.indexOf(".blk[data-embed='1'] > .left,")
  assert.ok(ringIdx > 0, '宿主行与镜像根行共用一条虚线圈规则')
  const ruleHead = css.slice(Math.max(0, ringIdx - 80), ringIdx + 360)
  assert.match(ruleHead, /\.blk\[data-embed='1'\] > \.left,/, '投影宿主行走统一虚线圈')
  assert.match(ruleHead, /\.blk\[data-embed='1'\] \.blk-embed-body\[data-embed-body='mirror'\] \.blk\[data-depth='0'\] > \.left,/, '镜像岛首行走统一虚线圈')
  assert.match(ruleHead, /\.blk\[data-mirror-page-root='1'\] > \.left/, '页镜像根行走统一虚线圈')
  assert.doesNotMatch(css, /\.blk\[data-embed='1'\] > \.left \.marker:hover::before/, '不再有独立的露面徽章悬停规则')
  assert.doesNotMatch(css, /\.blk\[data-embed='1'\] > \.left \.marker::before\s*\{[^}]*width:\s*16px/, '露面行不再把身份位 ::before 改成 16px 虚线徽章')
  assert.doesNotMatch(markerTs, /o\.source\)\s*renderIcon\(ico, face, 'circle-help', 'sm'\)/, '露面脸不再为塞进徽章降档 sm')
  assert.match(markerTs, /renderIcon\(ico, face, 'circle-help', 'md'\)/, '脸统一 md，原位与露面同档')
})
