/**
 * **露面（镜像）的模型层**：指针在正文里（一枚普通块引用），看法在引用块上（`_look`）。
 *
 * 接口与边界：引用块形状、源解析三态、链继承、身体分派（镜像 vs 投影）、
 * 源块拥有视图配置而位置只存选择。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_BLOCK_TYPE,
  FOLLOW_VIEW,
  OUTLINE_VIEW,
  bindingOfEmbed,
  bodyKindOf,
  canonicalEmbedRef,
  canonicalEmbedSourceId,
  embedBodyOf,
  hasBody,
  isLookValue,
  isEmbedBlock,
  isViewRoot,
  lookOf,
  mkBlock,
  embedRefOf,
  embedTargetId,
  resolveBoundView,
  resolveEmbed,
  settleEmbedLook,
  sourceOf,
  traceEmbed,
  typeDeclOf,
  type Block,
  writeBlockContent,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, text: string, children: Block[] = [], props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children,
  created: 1000,
  modified: 1000,
  ...(props ? { props } : {}),
})

const run = (to: string, id = `r-${to}`) => ({ id, t: 'ref' as const, to })

const refBlock = (id: string, target: string, look = '', props?: Record<string, unknown>): Block =>
  mk(id, '', [], { ...(look !== '' ? { _look: look } : {}), ...(props ?? {}) })

/** 引用块：正文只有一枚普通块引用 */
const withRef = (id: string, target: string, look = '', props?: Record<string, unknown>): Block => ({
  ...refBlock(id, target, look, props),
  content: [run(target)],
})

/* ------------------------------------------------------------ 指针 */

test('embedRefOf：正文一枚普通块引 ⇒ 引用块；`_look` 是这一处的看法选择', () => {
  assert.deepEqual(embedRefOf(withRef('e', 'a')), { block: 'a', view: FOLLOW_VIEW })
  assert.deepEqual(embedRefOf(withRef('e', 'a', OUTLINE_VIEW)), { block: 'a', view: OUTLINE_VIEW })
  assert.deepEqual(embedRefOf(withRef('e', 'a', 'v-1')), { block: 'a', view: 'v-1' })
  assert.equal(isEmbedBlock(withRef('e', 'a')), true)
  assert.equal(embedTargetId(withRef('e', 'a')), 'a')
  assert.equal(lookOf(withRef('e', 'a', 'v-1')), 'v-1')
  assert.equal(lookOf(mk('x', '')), FOLLOW_VIEW)
})

test('embedRefOf：空白不算附文；有字/多枚/无目标/其他原子就不是引用块', () => {
  const spaced: Block = { ...withRef('e', 'a'), content: [...textRuns('  '), run('a')] }
  assert.deepEqual(embedRefOf(spaced), { block: 'a', view: FOLLOW_VIEW })
  const appended: Block = { ...withRef('e', 'a'), content: [run('a'), ...textRuns(' 123')] }
  assert.equal(embedRefOf(appended), null)
  assert.deepEqual(embedRefOf(withRef('e', 'a', '', {})), embedRefOf(withRef('e', 'a')))
  const two: Block = { ...withRef('e', 'a'), content: [run('a'), run('b')] }
  assert.equal(embedRefOf(two), null)
  const missing: Block = { ...withRef('e', 'a'), content: [{ id: 'r', t: 'ref', to: '' }] }
  assert.equal(embedRefOf(missing), null)
  const link: Block = { ...withRef('e', 'a'), content: [run('a'), { id: 'l', t: 'link', v: 'x', url: 'https://e.com' }] }
  assert.equal(embedRefOf(link), null)
  for (const bad of [undefined, mk('x', '')]) assert.equal(embedRefOf(bad), null)
})

test('embedRefOf：普通块引的口味限制与身份/子树/源声明边界', () => {
  for (const flavor of ['tag', 'obj'] as const) {
    const b: Block = { ...withRef('h', 't'), content: [run('t')] }
    b.content = [{ ...run('t'), flavor }]
    assert.equal(embedRefOf(b), null, `flavor=${flavor} 排除`)
  }
  const dated: Block = { ...withRef('h', 't'), content: [{ ...run('t'), date: '2026-12-22' }] }
  assert.equal(embedRefOf(dated), null, '日期引用排除')

  const child = mk('c', 'x')
  assert.equal(embedRefOf({ ...withRef('h', 't'), children: [child] }), null, '宿主自有子树受保护')
  assert.deepEqual(
    embedRefOf({ ...withRef('h', 't'), children: [{ ...child, props: { _deletedAt: 1 } }] }),
    { block: 't', view: FOLLOW_VIEW },
  )
  assert.equal(embedRefOf(withRef('h', 't', '', { _aliases: ['H'] })), null, '有地址的身份块不镜像')
  assert.equal(embedRefOf(withRef('h', 't', '', { _lists: ['page'] })), null, '页块不镜像')
  assert.equal(embedRefOf(withRef('h', 't', '', { _query: { where: { any: [] } } })), null, '查询块不镜像')
  assert.equal(embedRefOf(withRef('h', 't', '', { _views: [{ id: 'v', kind: 'table' }] })), null, '引用块不拥有视图配置')
  assert.equal(embedRefOf(withRef('h', 't', '', { _type: 'core/code' })), null, '非默认类型不是引用块')
})

test('isLookValue：空串不是合法选择（缺席＝跟随，两种写法会造出第二份「没有选择」）', () => {
  assert.equal(isLookValue(OUTLINE_VIEW), true)
  assert.equal(isLookValue('v-1'), true)
  assert.equal(isLookValue(''), false)
  assert.equal(isLookValue('   '), false)
  assert.equal(isLookValue(7), false)
})

/* ------------------------------------------------------------ 源 */

test('sourceOf：引用块的源是**内容指向的那一块**，不是它自己', () => {
  const target = mk('a', '源', [mk('k', '子')])
  const find = (id: string): Block | undefined => (id === 'a' ? target : undefined)
  assert.deepEqual(sourceOf(withRef('e', 'a'), find), { kind: 'children', blockId: 'a' })
  assert.deepEqual(sourceOf(mk('p', 'x')), { kind: 'children', blockId: 'p' })
  // 目标不存在 ⇒ children 落回引用块自己（一片空），由渲染层说一句实话
  assert.deepEqual(sourceOf(withRef('e', 'gone'), find), { kind: 'children', blockId: 'e' })
})

test('sourceOf：镜像的镜像是源的镜像——沿引用块链追到第一个非引用块', () => {
  const inner = withRef('i', 'a')
  const outer = withRef('o', 'i')
  const a = mk('a', '源', [mk('k', '子')])
  const find = (id: string): Block | undefined => (id === 'i' ? inner : id === 'a' ? a : undefined)
  assert.deepEqual(sourceOf(outer, find), { kind: 'children', blockId: 'a' })
})

test('resolveEmbed：沿链追到最终源，看法沿链继承（外层显式优先）', () => {
  const a = mk('a', '源', [mk('k', '子')])
  const b = withRef('b', 'a', 'v-1')
  const c = withRef('c', 'b')
  const d = withRef('d', 'b', OUTLINE_VIEW)
  const find = (id: string): Block | undefined =>
    id === 'a' ? a : id === 'b' ? b : id === 'c' ? c : id === 'd' ? d : undefined
  assert.deepEqual(resolveEmbed(c, find), { status: 'ok', target: a, view: 'v-1' })
  assert.deepEqual(resolveEmbed(d, find), { status: 'ok', target: a, view: OUTLINE_VIEW })
  assert.deepEqual(traceEmbed(c, find).chain, ['b', 'a'])
  assert.equal(embedBodyOf(c, find), 'view')
})

test('resolveEmbed：互指/自指不无限追——回到宿主 self，链中环 broken', () => {
  const a = withRef('a', 'b')
  const b = withRef('b', 'a')
  const c = withRef('c', 'a')
  const find = (id: string): Block | undefined => (id === 'a' ? a : id === 'b' ? b : id === 'c' ? c : undefined)
  assert.deepEqual(resolveEmbed(a, find), { status: 'self' })
  assert.deepEqual(resolveEmbed(c, find), { status: 'broken' })
  assert.deepEqual(sourceOf(c, find), { kind: 'children', blockId: 'c' })
})

test('resolveEmbed：链中间断掉是 dangling（传播源已删），不是嵌套占位', () => {
  const b = withRef('b', 'gone')
  const c = withRef('c', 'b')
  const find = (id: string): Block | undefined => (id === 'b' ? b : id === 'c' ? c : undefined)
  assert.deepEqual(resolveEmbed(b, find), { status: 'dangling' })
  assert.deepEqual(resolveEmbed(c, find), { status: 'dangling' })
})

test('canonicalEmbedRef：写入口收成最终源、继承看法；断链落最终缺格、环原样退回', () => {
  const a = mk('a', '源')
  const b = withRef('b', 'a', OUTLINE_VIEW)
  const find = (id: string): Block | undefined => (id === 'a' ? a : id === 'b' ? b : undefined)
  assert.deepEqual(canonicalEmbedRef({ block: 'b', view: FOLLOW_VIEW }, find), { block: 'a', view: OUTLINE_VIEW })
  assert.deepEqual(canonicalEmbedRef({ block: 'b', view: 'v-9' }, find), { block: 'a', view: 'v-9' })
  assert.equal(canonicalEmbedSourceId('b', find), 'a')

  const dangling = withRef('d', 'gone')
  const find2 = (id: string): Block | undefined => (id === 'd' ? dangling : undefined)
  assert.deepEqual(canonicalEmbedRef({ block: 'd', view: FOLLOW_VIEW }, find2), { block: 'gone', view: FOLLOW_VIEW })

  const x = withRef('x', 'y')
  const y = withRef('y', 'x')
  const find3 = (id: string): Block | undefined => (id === 'x' ? x : id === 'y' ? y : undefined)
  assert.deepEqual(canonicalEmbedRef({ block: 'x', view: FOLLOW_VIEW }, find3), { block: 'x', view: FOLLOW_VIEW })
})

/* ------------------------------------------------------------ 身体由谁画 */

test('bindingOfEmbed：沿露面链把拥有者收到最终源并继承看法', () => {
  const a = mk('a', '源')
  const b = withRef('b', 'a', 'v-1')
  const c = withRef('c', 'b')
  const find = (id: string): Block | undefined => (id === 'a' ? a : id === 'b' ? b : id === 'c' ? c : undefined)
  assert.deepEqual(bindingOfEmbed(c, find), { owner: { kind: 'block', blockId: 'a' }, view: 'v-1' })
})

test('embedBodyOf：查询源 ⇒ 投影（结果不是 children，没有树可镜像）', () => {
  const q = mk('q', '', [], { _query: { where: { any: [] } } })
  const find = (id: string): Block | undefined => (id === 'q' ? q : undefined)
  assert.equal(embedBodyOf(withRef('e', 'q'), find), 'view')
  assert.equal(embedBodyOf(withRef('e', 'q', OUTLINE_VIEW), find), 'view')
})

test('embedBodyOf：children 源没选视图 ⇒ 镜像（那棵子树就是身体）', () => {
  const tree = mk('a', '源', [mk('k1', '子'), mk('k2', '子')])
  const find = (id: string): Block | undefined => (id === 'a' ? tree : undefined)
  assert.equal(embedBodyOf(withRef('e', 'a'), find), 'mirror')
  assert.equal(embedBodyOf(withRef('e', 'a', OUTLINE_VIEW), find), 'mirror')
})

test('embedBodyOf：children 源选了一张视图 / 源自己激活了视图 ⇒ 投影', () => {
  const views = [{ id: 'v-1', kind: 'table' as const }]
  const tree = mk('a', '源', [mk('k', '子')], { _views: views })
  const find = (id: string): Block | undefined => (id === 'a' ? tree : undefined)
  assert.equal(embedBodyOf(withRef('e', 'a', 'v-1'), find), 'view')
  const active = mk('a', '源', [mk('k', '子')], { _views: views, _activeView: 'v-1' })
  const find2 = (id: string): Block | undefined => (id === 'a' ? active : undefined)
  assert.equal(embedBodyOf(withRef('e', 'a'), find2), 'view')
  assert.equal(embedBodyOf(withRef('e', 'a'), find), 'mirror')
})

test('embedBodyOf：指针坏了／源没了 ⇒ 不是视图（身体是一句实话，按一行算高）', () => {
  const find = (): Block | undefined => undefined
  assert.equal(embedBodyOf(withRef('e', 'gone'), find), 'mirror')
  assert.equal(embedBodyOf(mk('p', '普通块'), find), 'mirror')
})

/* ------------------------------------------------------------ 解析 */

test('resolveEmbed：ok／dangling／self／broken 四态分开（每种都要能说一句人话）', () => {
  const target = mk('a', '源')
  const find = (id: string): Block | undefined => (id === 'a' ? target : undefined)

  assert.deepEqual(resolveEmbed(withRef('e', 'a'), find), { status: 'ok', target, view: FOLLOW_VIEW })
  assert.deepEqual(resolveEmbed(withRef('e', 'a', 'v-9'), find), { status: 'ok', target, view: 'v-9' })
  assert.deepEqual(resolveEmbed(withRef('e', 'gone'), find), { status: 'dangling' })
  assert.deepEqual(resolveEmbed(withRef('e', 'e'), find), { status: 'self' })
  assert.deepEqual(resolveEmbed(mk('x', ''), find), { status: 'broken' })
})

test('resolveEmbed：软删的源仍算「找得到」（回收站里能恢复；不是悬空）', () => {
  const target = mk('a', '源', [], { _deletedAt: 900 })
  const r = resolveEmbed(withRef('e', 'a'), () => target)
  assert.equal(r.status, 'ok')
})

/* ------------------------------------------------------------ 看法 */

test('引用块自己**不存**视图配置：`_look` 只选，定义住在源块', () => {
  const b = withRef('e', 'a', 'v-1')
  const binding = bindingOfEmbed(b)
  assert.deepEqual(binding, { owner: { kind: 'block', blockId: 'a' }, view: 'v-1' })
})

test('resolveBoundView：`outline` 强制大纲／`""` 跟随源／id 解析不到 ⇒ 退回默认并报降级', () => {
  const data = { views: [{ id: 'v-2', kind: 'table' as const }], activeView: 'v-2' }
  assert.deepEqual(resolveBoundView({ owner: { kind: 'block', blockId: 'a' }, view: OUTLINE_VIEW }, data), {
    view: null,
    degraded: false,
  })
  assert.equal(resolveBoundView({ owner: { kind: 'block', blockId: 'a' }, view: FOLLOW_VIEW }, data).view?.id, 'v-2')
  assert.equal(resolveBoundView({ owner: { kind: 'block', blockId: 'a' }, view: 'v-2' }, data).view?.id, 'v-2')
  const gone = resolveBoundView({ owner: { kind: 'block', blockId: 'a' }, view: 'v-gone' }, data)
  assert.equal(gone.degraded, true, '视图没了要报降级（不猜、也不偷偷改指针）')
  assert.equal(gone.view?.id, 'v-2', '退回源块自己的默认看法')
})

/* ------------------------------------------------------------ 形状与来源 */

test('引用块不是一种块类型：它是普通块的内容形状，有身体但不拥有视图', () => {
  const b = withRef('e', 'a', 'v-1')
  assert.equal(typeDeclOf(b).id, DEFAULT_BLOCK_TYPE)
  assert.equal(bodyKindOf(b), 'embed')
  assert.equal(hasBody(b), true)
  assert.equal(isViewRoot(b), false)
})

test('mkBlock 造一块：默认没有指针（引用块是显式内容，不是默认形状）', () => {
  assert.equal(embedRefOf(mkBlock('普通')), null)
})

test('settleEmbedLook：离开引用块形状就摘 `_look`；老旧值在变回引用块时不复活', () => {
  const ref = withRef('e', 'a', OUTLINE_VIEW)
  assert.equal(settleEmbedLook(ref), false, '仍是引用块 ⇒ 保留这一处看法选择')

  const plain = { ...withRef('e', 'a', OUTLINE_VIEW), content: textRuns('普通文字') }
  assert.equal(settleEmbedLook(plain), true)
  assert.equal(plain.props?._look, undefined)
  assert.equal('props' in plain, false, '空属性袋不留壳')

  const beforePlain = { ...withRef('p', 'a', OUTLINE_VIEW), content: textRuns('普通文字') }
  const backToRef = withRef('p', 'a', OUTLINE_VIEW)
  assert.equal(settleEmbedLook(backToRef, beforePlain), true, '非引用块上的旧值不跟着复活')
  assert.equal(backToRef.props?._look, undefined)

  const explicit = withRef('q', 'a', 'v-2')
  assert.equal(settleEmbedLook(explicit, beforePlain), false, '同一次写入显式改了看法值 ⇒ 保留')
  assert.equal(explicit.props?._look, 'v-2')

  assert.equal(settleEmbedLook(withRef('n', 'a', 'v-1'), null), false, '新建引用块原样保留')
})

test('MemoryKb：写正文 / 加子块离开引用块形状时清掉 `_look`', () => {
  const target = mk('a', '源')
  const host = withRef('e', 'a', OUTLINE_VIEW)
  const kb = new MemoryKb(new BlockStore([target, host]))
  const r = kb.tx((tx) => tx.patch('e', (b) => writeBlockContent(b, textRuns('改成文字'))))
  assert.equal(kb.get('e')?.props?._look, undefined)
  assert.ok(
    r.ops.some((o) => o.e === 'prop' && o.block === 'e' && o.name === '_look' && o.op === 'delete'),
    `摘 _look 要走账（否则重开后又回来）：${JSON.stringify(r.ops)}`,
  )

  const target2 = mk('a2', '源二')
  const host2 = withRef('e2', 'a2', OUTLINE_VIEW)
  const kb2 = new MemoryKb(new BlockStore([target2, host2]))
  const r2 = kb2.tx((tx) => tx.insert(mkBlock('子'), 'e2', 0))
  assert.equal(kb2.get('e2')?.props?._look, undefined)
  assert.ok(
    r2.ops.some((o) => o.e === 'prop' && o.block === 'e2' && o.name === '_look' && o.op === 'delete'),
    `加子块让父块离开引用块形状，同样要落 _look 删除账：${JSON.stringify(r2.ops)}`,
  )

  const target3 = mk('a3', '源三')
  const stale = { ...withRef('e3', 'a3', OUTLINE_VIEW), content: textRuns('先当普通块') }
  const kb3 = new MemoryKb(new BlockStore([target3, stale]))
  const r3 = kb3.tx((tx) => tx.patch('e3', (b) => writeBlockContent(b, [run('a3')])))
  assert.equal(kb3.get('e3')?.props?._look, undefined, '旧 `_look` 在变回引用块时被清掉')
  assert.ok(
    r3.ops.some((o) => o.e === 'prop' && o.block === 'e3' && o.name === '_look' && o.op === 'delete'),
    `陈旧值清除同样落账：${JSON.stringify(r3.ops)}`,
  )

  const target4 = mk('a4', '源四')
  const host4 = withRef('e4', 'a4', OUTLINE_VIEW)
  const child = mkBlock('子')
  const kb4 = new MemoryKb(new BlockStore([target4, host4, child]))
  const r4 = kb4.tx((tx) => tx.move(child.id, 'e4', 0))
  assert.equal(kb4.get('e4')?.props?._look, undefined, '搬进子块也让父块离开引用块形状')
  assert.ok(
    r4.ops.some((o) => o.e === 'prop' && o.block === 'e4' && o.name === '_look' && o.op === 'delete'),
    `搬入子块同样要落 _look 删除账：${JSON.stringify(r4.ops)}`,
  )
})
