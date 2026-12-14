/**
 * **正文染色**（`core/identity/dye.ts`）：色源 × 关系 × 范围、本地优先、
 * 以及传递型引用的一跳显示透明策略。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bodyDyeOf,
  makeDyeResolver,
  mkTagBlock,
  walkForest,
  type Block,
} from '../src/core/index.ts'
import { isDyeConfig } from '../src/core/model/model.ts'

let seq = 0
const blk = (props: Block['props'] = {}, content: Block['content'] = [], children: Block[] = []): Block => ({
  id: `b${++seq}`,
  content,
  children,
  created: 0,
  modified: 0,
  props,
})
const refLine = (target: string): Block => blk({}, [{ id: `r${++seq}`, t: 'ref', to: target }])
const tag = (name: string, color: string, member?: 'line' | 'tree'): Block => {
  const t = mkTagBlock(name)
  t.props = { ...(t.props ?? {}), _color: color, ...(member !== undefined ? { _dye: { member } } : {}) }
  return t
}
const lookupOf = (...roots: Block[]) => {
  const byId = new Map<string, Block>()
  const parentOf = new Map<string, string | null>()
  walkForest(roots, (b, ctx) => {
    byId.set(b.id, b)
    parentOf.set(b.id, ctx.parent?.id ?? null)
  })
  return {
    byId,
    get: (id: string) => byId.get(id),
    parentOf: (id: string) => parentOf.get(id) ?? null,
  }
}

test('_dye 形状：只收 self/member 的 line|tree 且非空；坏值读侧按缺席', () => {
  assert.equal(isDyeConfig({ self: 'line' }), true)
  assert.equal(isDyeConfig({ member: 'tree' }), true)
  assert.equal(isDyeConfig({ self: 'tree', member: 'line' }), true)
  assert.equal(isDyeConfig({}), false)
  assert.equal(isDyeConfig({ self: 'all' }), false)
  assert.equal(isDyeConfig({ self: 'line', x: 'tree' }), false)
  assert.equal(isDyeConfig('line'), false)
})

test('默认全关：只有颜色不染正文；非法值不参与', () => {
  const red = blk({ _color: 'red' })
  const child = blk()
  red.children = [child]
  const l = lookupOf(red)
  assert.equal(bodyDyeOf(red, l), undefined)
  assert.equal(bodyDyeOf(child, l), undefined)

  const t = tag('红', 'red') // 没开 member
  const member = blk({ _tags: [t.id] })
  const l2 = lookupOf(t, member)
  assert.equal(bodyDyeOf(member, l2), undefined)

  // 显式给了色但范围非法/空：读侧忽略
  const bad = blk({ _color: 'red', _dye: { self: 'all' } as never })
  assert.equal(bodyDyeOf(bad, lookupOf(bad)), undefined)
})

test('自身关系：line 只染本块，tree 染整棵子树；本地显式色压过祖先级联', () => {
  const parent = blk({ _color: 'red', _dye: { self: 'line' } })
  const child = blk()
  const grandchild = blk()
  parent.children = [child]
  child.children = [grandchild]
  const l = lookupOf(parent)
  const dye = makeDyeResolver(l)
  assert.equal(dye(parent), 'red')
  assert.equal(dye(child), undefined)
  assert.equal(dye(grandchild), undefined)

  parent.props!._dye = { self: 'tree' }
  const dyeTree = makeDyeResolver(l)
  assert.equal(dyeTree(parent), 'red')
  assert.equal(dyeTree(child), 'red')
  assert.equal(dyeTree(grandchild), 'red')

  // 子块自己的色 + 范围压过祖先级联；孙块仍吃父级联
  child.props = { _color: 'blue', _dye: { self: 'line' } }
  const dyeLocal = makeDyeResolver(l)
  assert.equal(dyeLocal(child), 'blue')
  assert.equal(dyeLocal(grandchild), 'red')

  // 子块只设色没开范围 ⇒ 不是本地来源，仍继承祖先
  child.props = { _color: 'blue' }
  assert.equal(makeDyeResolver(l)(child), 'red')
})

test('标签成员关系：归属序取第一个有资格；自身色压过标签；成员 line/tree 分档', () => {
  const red = tag('红', 'red', 'line')
  const blue = tag('蓝', 'blue', 'tree')
  const noColor = mkTagBlock('没色')
  noColor.props = { ...(noColor.props ?? {}), _dye: { member: 'tree' } }
  const member = blk({ _tags: [noColor.id, red.id, blue.id] })
  const child = blk()
  member.children = [child]
  const l = lookupOf(red, blue, noColor, member)
  const dye = makeDyeResolver(l)
  assert.equal(dye(member), 'red') // 第一个有资格的标签（line 也够本块正文）
  assert.equal(dye(child), 'blue') // 成员子树只看 tree 范围 ⇒ 跳过 red，取 blue

  member.props!._tags = [blue.id, red.id]
  const dyeFlip = makeDyeResolver(l)
  assert.equal(dyeFlip(member), 'blue')
  assert.equal(dyeFlip(child), 'blue')

  // 成员自己的显式色 + 范围压过标签
  member.props = { ...(member.props ?? {}), _color: 'green', _dye: { self: 'line' } }
  const dyeOwn = makeDyeResolver(l)
  assert.equal(dyeOwn(member), 'green')
  assert.equal(dyeOwn(child), 'blue') // 自己的 line 不覆盖子树 ⇒ 成员 tag tree 继续供色

  // 自己有色但没开范围 ⇒ 不阻挡标签
  member.props = { ...(member.props ?? {}), _color: 'green' }
  delete member.props._dye
  assert.equal(makeDyeResolver(l)(member), 'blue')
})

test('祖先级联：最近的 tree 来源赢；只开 line 的祖先不阻断更远的 tree', () => {
  const gpTag = tag('祖', 'red', 'tree')
  const pTag = tag('父', 'blue', 'line')
  const gp = blk({ _tags: [gpTag.id] })
  const parent = blk({ _tags: [pTag.id] })
  const child = blk()
  gp.children = [parent]
  parent.children = [child]
  const l = lookupOf(gpTag, pTag, gp)
  const dye = makeDyeResolver(l)
  assert.equal(dye(parent), 'blue') // 父块本地标签 line
  assert.equal(dye(child), 'red') // 父的 blue 没开 tree，不阻断祖父 red tree

  // 更近的 tree 来源赢
  parent.props = { _color: 'green', _dye: { self: 'tree' } }
  assert.equal(makeDyeResolver(l)(child), 'green')
})

test('借色不是染色源：无显式 _color 的块即使开了范围也不供色', () => {
  const red = tag('红', 'red', 'line')
  const block = blk({ _tags: [red.id], _dye: { self: 'line' } })
  const child = blk()
  block.children = [child]
  const l = lookupOf(red, block)
  // 自己的 _color 缺席：self 范围没有色可传；标签 red 只在 member 关系里生效
  // 这里 member 未开，正文应无色；块标借色走的是 colorOf，不进 dye。
  const t = mkTagBlock('借色标签')
  t.props = { ...(t.props ?? {}), _color: 'red' }
  const b2 = blk({ _tags: [t.id], _dye: { self: 'line' } })
  const l2 = lookupOf(t, b2)
  assert.equal(bodyDyeOf(block, l), 'red') // 上面 red 有 member line，故本地取 red
  assert.equal(bodyDyeOf(b2, l2), undefined) // 本块没显式色 ⇒ self 不供色；标签没开 member ⇒ 不染
})

test('透明引用：目标上下文经窗进入子块；关掉这一跳则按结构父链', () => {
  const target = blk({ _color: 'red', _dye: { self: 'tree' } })
  const targetChild = blk()
  target.children = [targetChild]
  const host = blk({ _color: 'blue', _dye: { self: 'tree' } })
  const ref = refLine(target.id)
  const refChild = blk()
  ref.children = [refChild]
  host.children = [ref]
  const l = lookupOf(host, target)
  const dye = makeDyeResolver(l)
  assert.equal(dye(target), 'red')
  assert.equal(dye(targetChild), 'red')
  assert.equal(dye(refChild), 'red') // 窗开：目标的 tree 色进来；宿主祖先的蓝不进来

  // 这一跳强制关：子块回到结构父链（host 的蓝）
  ref.props = { _childPropsFollow: false }
  assert.equal(makeDyeResolver(l)(refChild), 'blue')

  // 源块级默认关：同样关
  ref.props = {}
  target.props = { _color: 'red', _dye: { self: 'tree' }, _childPropsForRefs: false }
  const dyeOff = makeDyeResolver(l)
  assert.equal(dyeOff(refChild), 'blue')
  // 引用级显式开覆盖源默认
  ref.props = { _childPropsFollow: true }
  assert.equal(makeDyeResolver(l)(refChild), 'red')
})

test('透明引用：引用块自己的 tree 来源优先于目标；多跳链与环安全', () => {
  const y = blk({ _color: 'yellow', _dye: { self: 'tree' } })
  const x = refLine(y.id) // 透传到 y
  const host = blk({ _color: 'blue', _dye: { self: 'tree' } })
  const r = refLine(x.id)
  const c = blk()
  r.children = [c]
  host.children = [r]
  const l = lookupOf(host, y, x)
  assert.equal(makeDyeResolver(l)(c), 'yellow') // r→x→y，宿主蓝不进来

  // 引用块自身有 tree 色：更近的本地来源赢
  r.props = { _color: 'green', _dye: { self: 'tree' } }
  assert.equal(makeDyeResolver(l)(c), 'green')

  // 环：a→b→a 不挂死，结果为空（且仍可解析后续）
  const a = refLine('B')
  const b = refLine(a.id)
  a.id = 'A'
  b.id = 'B'
  b.content = [{ id: 'ref-b', t: 'ref', to: a.id }]
  const child = blk()
  a.children = [child]
  const lc = lookupOf(a, b)
  const dyed = makeDyeResolver(lc)(child)
  assert.equal(dyed, undefined)
})

test('顶层块无父链：只认本地来源；resolver 重复问同一块结果稳定', () => {
  const root = blk({ _color: 'red', _dye: { self: 'line' } })
  const plain = blk({ _dye: { self: 'tree' } })
  const l = lookupOf(root, plain)
  const dye = makeDyeResolver(l)
  assert.equal(dye(root), 'red')
  assert.equal(dye(plain), undefined)
  assert.equal(dye(root), 'red')
})
