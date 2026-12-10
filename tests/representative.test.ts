/**
 * **提名代表字段**：标签提名一条单值 select，成员被引用时原子 idle 槽显其当前值图标。
 *
 * 验收口径：
 *   · 提名者胜出：同块另有已填的其它选项字段时，只认提名那一条；
 *   · 未填不认领：提名字段没值 ⇒ 没有代表图标（定义图标不冒充状态、其它字段不递补）；
 *   · 守卫：只有标签能提名；必须是已声明的单值 select；解除声明连带摘提名；
 *   · 读侧宽容：悬空/多值/未声明的指针一律按缺席（不抛、不猜）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  declareField,
  mkPropDef,
  representativeIconOf,
  representativeOf,
  rowDeriveOf,
  setRepresentativeField,
  undeclareField,
} from '../src/core/index.ts'
import { setChoices } from '../src/core/props/choices.ts'
import { textRuns } from '../src/core/model/runs.ts'

const blk = (id: string, text = '', props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...(props ? { props } : {}),
})

function fixture() {
  const statusDef = mkPropDef('状态', 'select', {}, 'def-status')
  setChoices(statusDef, [
    { id: 'c-todo', label: '待办', icon: 'lucide:circle' },
    { id: 'c-doing', label: '进行中', icon: 'lucide:loader-circle' },
  ])
  const prioDef = mkPropDef('优先级', 'select', {}, 'def-prio')
  setChoices(prioDef, [{ id: 'c-high', label: '高', icon: 'lucide:flame' }])
  const manyDef = mkPropDef('标签们', 'select', { _cardinality: 'many' }, 'def-many')
  setChoices(manyDef, [{ id: 'c-x', label: '甲', icon: 'lucide:tag' }])
  const textDef = mkPropDef('作者', 'text', {}, 'def-author')
  const tag = blk('tag-task', '任务', {
    _aliases: ['任务'],
    _lists: ['tag'],
    _fieldDefs: [statusDef.id, prioDef.id, manyDef.id, textDef.id],
  })
  const inst = blk('inst-1', '买牛奶', {
    _tags: [tag.id],
    'def-status': 'c-doing',
    'def-prio': 'c-high',
  })
  const forest = [tag, statusDef, prioDef, manyDef, textDef, inst]
  return { forest, tag, statusDef, prioDef, manyDef, textDef, inst, derive: rowDeriveOf(forest) }
}

test('提名胜出：同块另有已填选项字段时只认提名那一条', () => {
  const f = fixture()
  assert.equal(setRepresentativeField(f.tag, f.statusDef), true)
  assert.equal(representativeOf(f.tag), f.statusDef.id)
  assert.equal(representativeIconOf(f.inst, f.forest, f.derive), 'lucide:loader-circle')
  // 换提名直接替换（单选语义），图标随之换到新字段的当前值
  assert.equal(setRepresentativeField(f.tag, f.prioDef), true)
  assert.equal(representativeIconOf(f.inst, f.forest, f.derive), 'lucide:flame')
  // 取消提名（摘键）后没有代表图标
  assert.equal(setRepresentativeField(f.tag, null), true)
  assert.equal(representativeOf(f.tag), undefined)
  assert.equal(representativeIconOf(f.inst, f.forest, f.derive), undefined)
})

test('未填不认领：提名字段没值时不显定义图标、其它字段不递补', () => {
  const f = fixture()
  const bare = blk('inst-2', '没填状态的', { _tags: [f.tag.id], 'def-prio': 'c-high' })
  const forest = [...f.forest, bare]
  const derive = rowDeriveOf(forest)
  assert.equal(setRepresentativeField(f.tag, f.statusDef), true)
  assert.equal(representativeIconOf(bare, forest, derive), undefined)
})

test('写入口守卫：非标签/未声明/多值/非 select 一律不写，同值再写不是改动', () => {
  const f = fixture()
  const stranger = mkPropDef('外来', 'select', {}, 'def-stranger')
  assert.equal(setRepresentativeField(f.inst, f.statusDef), false, '只有标签能提名')
  assert.equal(setRepresentativeField(f.tag, stranger), false, '未声明的定义不能提名')
  assert.equal(setRepresentativeField(f.tag, f.manyDef), false, '多值 select 没有单数答案')
  assert.equal(setRepresentativeField(f.tag, f.textDef), false, '非 select 没有选项图标')
  assert.equal(representativeOf(f.tag), undefined, '守卫拒绝后指针一字未动')
  assert.equal(setRepresentativeField(f.tag, f.statusDef), true)
  assert.equal(setRepresentativeField(f.tag, f.statusDef), false, '同值再写不是改动')
  assert.equal(setRepresentativeField(f.tag, null), true)
  assert.equal(setRepresentativeField(f.tag, null), false, '已无提名时取消也不是改动')
})

test('解除声明连带摘提名：卸载字段的同一笔不留悬空指针', () => {
  const f = fixture()
  assert.equal(setRepresentativeField(f.tag, f.statusDef), true)
  assert.equal(undeclareField(f.tag, f.statusDef.id), true)
  assert.equal(representativeOf(f.tag), undefined)
  assert.equal(representativeIconOf(f.inst, f.forest, f.derive), undefined)
  // 重新声明回来不自动恢复提名（提名是显式决定，不随声明复活）
  assert.equal(declareField(f.tag, f.statusDef.id), true)
  assert.equal(representativeOf(f.tag), undefined)
})

test('读侧宽容：悬空指针/未声明/多值/值指向已删选项一律按缺席', () => {
  const f = fixture()
  // 悬空指针（手工坏数据）
  f.tag.props = { ...f.tag.props, _representative: 'def-missing' }
  assert.equal(representativeIconOf(f.inst, f.forest, f.derive), undefined)
  // 指针指向未声明的定义
  f.tag.props = { ...f.tag.props, _representative: f.prioDef.id, _fieldDefs: [f.statusDef.id] }
  assert.equal(representativeIconOf(f.inst, f.forest, f.derive), undefined)
  // 指针指向多值定义（手工写坏）
  f.tag.props = { ...f.tag.props, _representative: f.manyDef.id, _fieldDefs: [f.manyDef.id] }
  const manyInst = blk('inst-many', '多值', { _tags: [f.tag.id], 'def-many': ['c-x'] })
  assert.equal(representativeIconOf(manyInst, [...f.forest, manyInst], rowDeriveOf([...f.forest, manyInst])), undefined)
  // 值指向不存在的选项（先把声明恢复完整，指针走正常写入口）
  f.tag.props = { ...f.tag.props, _fieldDefs: [f.statusDef.id, f.prioDef.id, f.manyDef.id, f.textDef.id] }
  assert.equal(setRepresentativeField(f.tag, f.statusDef), true)
  const ghost = blk('inst-ghost', '悬空值', { _tags: [f.tag.id], 'def-status': 'c-gone' })
  assert.equal(representativeIconOf(ghost, [...f.forest, ghost], rowDeriveOf([...f.forest, ghost])), undefined)
})

test('多标签：第一个可解析的提名胜出；选项无图标时退回定义图标', () => {
  const f = fixture()
  const tagB = blk('tag-book', '书', {
    _aliases: ['书'],
    _lists: ['tag'],
    _fieldDefs: [f.prioDef.id],
  })
  assert.equal(setRepresentativeField(f.tag, f.statusDef), true)
  assert.equal(setRepresentativeField(tagB, f.prioDef), true)
  const both = blk('inst-both', '双标签', {
    _tags: [tagB.id, f.tag.id],
    'def-prio': 'c-high',
  })
  const forest = [...f.forest, tagB, both]
  const derive = rowDeriveOf(forest)
  // inst 没填状态（tag 的提名不可解析）→ 跳到第二个标签的提名
  assert.equal(representativeIconOf(both, forest, derive), 'lucide:flame')

  // 选项没有自己的图标、有值时退回定义块图标（与自己行 gutter 同一份解析）
  const plainDef = mkPropDef('阶段', 'select', { _icon: 'lucide:flag' }, 'def-plain')
  setChoices(plainDef, [{ id: 'c-start', label: '开始' }])
  const tag2 = blk('tag-plain', '项目', { _aliases: ['项目'], _lists: ['tag'], _fieldDefs: [plainDef.id] })
  assert.equal(setRepresentativeField(tag2, plainDef), true)
  const inst3 = blk('inst-plain', '项目一', { _tags: [tag2.id], 'def-plain': 'c-start' })
  const forest3 = [...forest, plainDef, tag2, inst3]
  assert.equal(representativeIconOf(inst3, forest3, rowDeriveOf(forest3)), 'lucide:flag')
})
