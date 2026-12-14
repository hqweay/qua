/**
 * **脸与信号的回落闭集**（`core/identity/faces.ts` 的三条链）。
 *
 * 三函数是全部图标位/身份色的唯一判据源：链上每一档在这里钉住，
 * 回落集的「闭」才有人保证——多一个角色、少一档回落，测试先红。
 *
 * 钉的三件事：
 *   · 显式值（脸）永远赢过回落（信号）——用户给的识别符不吃角色默认的亏；
 *   · 自位回落集比指位小一档：页/日记在自位不借角色图标（圆点是「无脸默认」），
 *     普通块在指位是「空白但占位」；
 *   · 色只认色板封闭集内的显式值：借色一层、不递归；未知值按没配色处理（合法态不是错误态）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  colorOf,
  dyeColorOf,
  dyeSourceOf,
  dyeSourceOfByFind,
  faceOf,
  iconOf,
  inheritedDyeColorOf,
  mkTagBlock,
  tagsById,
  type Block,
} from '../src/core/index.ts'
import { CODE_TYPE, MATH_TYPE } from '../src/core/model/types.ts'
import { IDENTITY_COLORS, isColorValue } from '../src/core/model/model.ts'

const block = (props: Block['props'], children: Block[] = []): Block => ({
  id: `b-${Math.random().toString(36).slice(2, 8)}`,
  content: [],
  children,
  created: 0,
  modified: 0,
  ...(props ? { props } : {}),
})

test('faceOf：显式 _icon 是脸，永远赢过结构旗', () => {
  const tag = mkTagBlock('设计')
  tag.props = { ...(tag.props ?? {}), _icon: 'lucide:target' }
  assert.equal(faceOf(tag), 'lucide:target')
})

test('faceOf：结构旗回落——标签→hash／查询→漏斗／定义→滑杆／代码→尖括号', () => {
  assert.equal(faceOf(mkTagBlock('设计')), 'lucide:hash')
  assert.equal(faceOf(block({ _query: { where: { all: [] } } })), 'lucide:list-filter')
  assert.equal(faceOf(block({ _kind: 'select' })), 'lucide:sliders-horizontal')
  assert.equal(faceOf(block({ _type: CODE_TYPE })), 'lucide:code')
  assert.equal(faceOf(block({ _type: MATH_TYPE })), 'lucide:sigma')
})

test('faceOf：自位回落集比指位小一档——页/日记/普通块没有结构旗（圆点兜底）', () => {
  assert.equal(faceOf(block({ _aliases: ['a'], _lists: ['page'] })), undefined)
  assert.equal(faceOf(block({ _date: '2026-11-14' })), undefined)
  assert.equal(faceOf(block(undefined)), undefined)
})

test('faceOf：借形——归属序第一个带显式图标的标签把形借给成员（与借色同一资格）', () => {
  const withIcon = mkTagBlock('目标')
  withIcon.props = { ...(withIcon.props ?? {}), _icon: 'lucide:target' }
  const first = mkTagBlock('甲')
  first.props = { ...(first.props ?? {}), _icon: 'lucide:flag' }
  const plain = mkTagBlock('普通')
  const byId = tagsById([withIcon, first, plain])
  assert.equal(faceOf(block({ _tags: [plain.id, withIcon.id] }), byId), 'lucide:target')
  // 序里前面的带了图标就轮不到后面的——「第一个」按 _tags 序，不是谁显眼用谁
  assert.equal(faceOf(block({ _tags: [first.id, withIcon.id] }), byId), 'lucide:flag')
  // 标签没显式配脸就不借（与借色同一口径）
  assert.equal(faceOf(block({ _tags: [plain.id] }), byId), undefined)
})

test('faceOf：特异性排序——自己显式的 > 结构旗 > 借形 > 圆点', () => {
  const withIcon = mkTagBlock('目标')
  withIcon.props = { ...(withIcon.props ?? {}), _icon: 'lucide:target' }
  const byId = tagsById([withIcon])
  // 结构旗压过借形：查询块挂了带图标的标签，漏斗还是漏斗
  assert.equal(faceOf(block({ _query: { where: { all: [] } }, _tags: [withIcon.id] }), byId), 'lucide:list-filter')
  // 自己显式配的压过一切
  assert.equal(faceOf(block({ _icon: 'lucide:star', _tags: [withIcon.id] }), byId), 'lucide:star')
  // 没给标签表就不走借形档（逐行渲染没建表的调用方回落圆点；要借走 faceOfByFind）
  assert.equal(faceOf(block({ _tags: [withIcon.id] })), undefined)
})

test('iconOf：全角色默认——标签/日记/页/查询/定义各有一档', () => {
  assert.equal(iconOf(mkTagBlock('设计')), 'lucide:hash')
  assert.equal(iconOf(block({ _date: '2026-11-14' })), 'lucide:calendar')
  assert.equal(iconOf(block({ _aliases: ['a'], _lists: ['page'] })), 'lucide:file')
  assert.equal(iconOf(block({ _query: { where: { all: [] } } })), 'lucide:list-filter')
  assert.equal(iconOf(block({ _kind: 'select' })), 'lucide:sliders-horizontal')
})

test('iconOf：显式 _icon 优先；普通块＝无（空白但占位）', () => {
  assert.equal(iconOf(block({ _aliases: ['a'], _lists: ['page'], _icon: 'lucide:book-open' })), 'lucide:book-open')
  assert.equal(iconOf(block(undefined)), undefined)
})

test('iconOf：代码块是类型、没有角色，入口行也给同一枚结构旗', () => {
  assert.equal(iconOf(block({ _type: CODE_TYPE })), 'lucide:code')
  assert.equal(iconOf(block({ _type: MATH_TYPE })), 'lucide:sigma')
})

test('iconOf：兼位按「越本质越靠前」——页＋标签读作标签', () => {
  assert.equal(iconOf(block({ _aliases: ['a'], _lists: ['page', 'tag'] })), 'lucide:hash')
})

test('colorOf：显式 _color 上自己的脸（板 key 与 hex 都算，258.1）；真正的坏值按没配色处理', () => {
  const byId = new Map<string, Block>()
  assert.deepEqual(colorOf(block({ _color: 'red' }), byId), { kind: 'solid', color: 'red' })
  assert.deepEqual(colorOf(block({ _color: '#12ab34' }), byId), { kind: 'solid', color: '#12ab34' })
  // 坏值（非 key 非 hex）渲染中性——「无颜色」是合法态不是错误态
  assert.deepEqual(colorOf(block({ _color: 'mauve' }), byId), { kind: 'none' })
  assert.deepEqual(colorOf(block({ _color: '#ff000' }), byId), { kind: 'none' })
})

test('colorOf：恰一个有色标签→借色；标签自己没配色不借', () => {
  const tag = mkTagBlock('重要')
  tag.props = { ...(tag.props ?? {}), _color: 'red' }
  const plain = mkTagBlock('普通')
  const byId = tagsById([tag, plain])
  const member = block({ _tags: [plain.id] })
  assert.deepEqual(colorOf(member, byId), { kind: 'none' })
  assert.deepEqual(colorOf(block({ _tags: [tag.id] }), byId), { kind: 'solid', color: 'red' })
})

test('colorOf：≥2 个有色标签→色环，顺序＝归属顺序（_tags 序）', () => {
  const t1 = mkTagBlock('甲')
  t1.props = { ...(t1.props ?? {}), _color: 'red' }
  const t2 = mkTagBlock('乙')
  t2.props = { ...(t2.props ?? {}), _color: 'blue' }
  const byId = tagsById([t1, t2])
  assert.deepEqual(colorOf(block({ _tags: [t1.id, t2.id] }), byId), {
    kind: 'ring',
    colors: ['red', 'blue'],
  })
  // 反向归属：环的顺序跟着用户打的先后，不是标签建的名字序
  assert.deepEqual(colorOf(block({ _tags: [t2.id, t1.id] }), byId), {
    kind: 'ring',
    colors: ['blue', 'red'],
  })
})

test('colorOf：显式 _color 赢过借色；借色只一层（有色标签被再归属不外传）', () => {
  const t1 = mkTagBlock('甲')
  t1.props = { ...(t1.props ?? {}), _color: 'red' }
  const t2 = mkTagBlock('乙')
  t2.props = { ...(t2.props ?? {}), _color: 'blue', _tags: [t1.id] }
  const byId = tagsById([t1, t2])
  // 标签乙自己显式配了 blue：它的脸是 blue，不叠加甲的 red
  assert.deepEqual(colorOf(t2, byId), { kind: 'solid', color: 'blue' })
})

test('dyeSourceOf：染色只认「配色＋开染色」的标签，取归属序第一个；默认全关', () => {
  const dyeTag = (name: string, color: string, cascade = false) => {
    const t = mkTagBlock(name)
    t.props = { ...(t.props ?? {}), _color: color, _dyeText: true, ...(cascade ? { _dyeChildren: true } : {}) }
    return t
  }
  const red = dyeTag('红', 'red')
  const blue = dyeTag('蓝', 'blue', true)
  const plainDye = mkTagBlock('开了但没色')
  plainDye.props = { ...(plainDye.props ?? {}), _dyeText: true }
  const offColor = mkTagBlock('有色没开')
  offColor.props = { ...(offColor.props ?? {}), _color: 'orange' }
  const byId = tagsById([red, blue, plainDye, offColor])
  const find = (id: string) => byId.get(id)
  // 开了染色但没配色的不供色；配了色没开染色的跳过
  assert.deepEqual(dyeSourceOf(block({ _tags: [plainDye.id, offColor.id, blue.id] }), byId), {
    color: 'blue',
    tagId: blue.id,
    cascade: true,
  })
  // 两个都开：归属序第一个供色（与拖拽改序联动）
  assert.equal(dyeSourceOf(block({ _tags: [red.id, blue.id] }), byId)?.color, 'red')
  assert.equal(dyeSourceOf(block({ _tags: [blue.id, red.id] }), byId)?.color, 'blue')
  // 默认不启用：什么都不开 ⇒ 没有供色（渲染回落正文色，不是错误态）
  assert.equal(dyeSourceOf(block({ _tags: [offColor.id] }), byId), undefined)
  // 块自己的 _color 不供色（它只染块标）
  assert.equal(dyeSourceOf(block({ _color: 'red', _tags: [offColor.id] }), byId), undefined)
  // 没给 finder ⇒ 无供色
  assert.equal(dyeSourceOfByFind(block({ _tags: [red.id] })), undefined)
  assert.equal(dyeSourceOfByFind(block({ _tags: [red.id] }), find)?.color, 'red')
})

test('inheritedDyeColorOf：最近的 cascade 祖先供色，中间层没开 cascade 不拦截', () => {
  const dyeTag = (name: string, color: string, cascade: boolean) => {
    const t = mkTagBlock(name)
    t.props = { ...(t.props ?? {}), _color: color, _dyeText: true, ...(cascade ? { _dyeChildren: true } : {}) }
    return t
  }
  const gpTag = dyeTag('祖', 'blue', true)
  const midTag = dyeTag('中', 'red', false)
  const nearTag = dyeTag('近', 'green', true)
  const gp = block({ _tags: [gpTag.id] })
  const mid = block({ _tags: [midTag.id] })
  const near = block({ _tags: [nearTag.id] })
  // 父块首个供色标签没开级联、第二个开了：级联不被第一个单独生效（见下面 dyeColorOf）
  const shadow = block({ _tags: [midTag.id, nearTag.id] })
  const all = new Map<string, Block>([
    ...tagsById([gpTag, midTag, nearTag]),
    [gp.id, gp],
    [mid.id, mid],
    [near.id, near],
    [shadow.id, shadow],
  ])
  const find = (id: string) => all.get(id)
  // 祖先链 root→parent：先看最近的——near 开了 cascade 就用 near 的色
  assert.equal(inheritedDyeColorOf([gp.id, near.id], find), 'green')
  // mid 是第一个有供色标签的祖先、但没开 cascade：就停在这里，不再往上找祖父的级联
  assert.equal(inheritedDyeColorOf([gp.id, mid.id], find), undefined)
  // 父块第一个供色标签（红）没开级联时，第二个标签的级联不单独生效，子类无供色
  assert.equal(inheritedDyeColorOf([shadow.id], find), undefined)
  // 链上谁都没开 cascade ⇒ 不继承
  assert.equal(inheritedDyeColorOf([mid.id], find), undefined)
  assert.equal(inheritedDyeColorOf([], find), undefined)
  assert.equal(inheritedDyeColorOf([gp.id]), undefined)
})

test('dyeColorOf：级联祖先压过自己的供色标签；没级联时自己那枚生效；全无则不染', () => {
  const dyeTag = (name: string, color: string, cascade = false) => {
    const t = mkTagBlock(name)
    t.props = { ...(t.props ?? {}), _color: color, _dyeText: true, ...(cascade ? { _dyeChildren: true } : {}) }
    return t
  }
  const casc = dyeTag('级联', 'green', true)
  const plain = dyeTag('自染', 'blue')
  const offTag = mkTagBlock('没开')
  offTag.props = { ...(offTag.props ?? {}), _color: 'orange' }
  const cascParent = block({ _tags: [casc.id] })
  const plainParent = block({ _tags: [plain.id] })
  const self = block({ _tags: [plain.id] })
  const noTag = block({})
  const all = new Map<string, Block>([
    ...tagsById([casc, plain, offTag]),
    [cascParent.id, cascParent],
    [plainParent.id, plainParent],
    [self.id, self],
    [noTag.id, noTag],
  ])
  const find = (id: string) => all.get(id)
  // 级联祖先在先：自己挂了蓝标签，仍染祖先的绿（整棵子树同色）
  assert.equal(dyeColorOf(self, [cascParent.id], find), 'green')
  // 祖先只开了染色没开级联：级联位停在祖先（不继承祖先色），回落自己那枚蓝
  assert.equal(dyeColorOf(self, [plainParent.id], find), 'blue')
  // 自己没有任何供色：级联祖先的色生效；祖先没开级联则不染
  assert.equal(dyeColorOf(noTag, [cascParent.id], find), 'green')
  assert.equal(dyeColorOf(noTag, [plainParent.id], find), undefined)
  // 无祖先链：只有自己的份
  assert.equal(dyeColorOf(self, [], find), 'blue')
  assert.equal(dyeColorOf(noTag, [], find), undefined)
})

test('色板是封闭集：8 色，判据与 model.ts 的 isColorValue 同一份', () => {
  assert.deepEqual([...IDENTITY_COLORS].sort(), ['blue', 'cyan', 'green', 'orange', 'pink', 'purple', 'red', 'yellow'])
  for (const c of IDENTITY_COLORS) assert.ok(isColorValue(c))
  assert.ok(!isColorValue('mauve'))
})

test('色板每个 key 在 tokens.css 都有一对身份 token（solid＋soft）——漏一个就是悬空引用', () => {
  const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  for (const c of IDENTITY_COLORS) {
    assert.ok(css.includes(`--ui-identity-${c}:`), `缺 --ui-identity-${c}`)
    assert.ok(css.includes(`--ui-identity-${c}-soft:`), `缺 --ui-identity-${c}-soft`)
  }
})
