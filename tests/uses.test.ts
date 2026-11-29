/**
 * **用途是开放命名空间，不是封闭枚举**：`_use` 收得下 `priority`、`priority:ticket`
 * 这类新用途；登记只声明语义，不要求数据先登记。
 *
 * 这条单测盯的是「隔离」：一个用途只改变它自己的读数，不替别的用途发言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  DEFAULT_PROP,
  OWN_PROPS_PROP,
  UI_POSITION_PROP,
  USE_PROP,
  consumersOf,
  fieldTableOf,
  gutterFieldsOf,
  hasConsumer,
  isUseId,
  isUseValue,
  mkBlock,
  mkPropDef,
  registerConsumer,
  registerUse,
  useSpecOf,
  useTakenBy,
  useValue,
  setChoices,
  slotUseOf,
  useOf,
  TASK_STATUS_TODO_ID,
} from '../src/core/index.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { taskStatusVocabulary } from '../src/core/fixtures/task-vocabulary.ts'

registerUse({ id: 'priority' })
registerUse({ id: 'primary', unique: true })

/** 一条「优先级」定义：普通 select ＋ 用途 */
function priorityDef(id?: string): Block {
  const def = mkPropDef(
    '优先级',
    'select',
    {
      [UI_POSITION_PROP]: 'block-left',
      [USE_PROP]: 'priority',
    },
    id,
  )
  setChoices(def, [
    { id: 'p-low', label: '低' },
    { id: 'p-high', label: '高' },
  ])
  return def
}

test('用途 id 是命名空间：合法语法收下，写/读都不要求先登记', () => {
  assert.equal(isUseId('priority'), true)
  assert.equal(isUseId('priority:ticket'), true, '命名空间分段是语法的一部分')
  assert.equal(isUseId(''), false)
  assert.equal(isUseId('Priority'), false, '不收大小写变体')
  assert.equal(isUseId('priority:'), false, '空段不算语法')
  assert.equal(isUseId('priority::ticket'), false)

  // 未登记的用途照样是数据：形状闸放行、`useOf` 读得出。
  assert.equal(isUseValue('reading'), true)
  assert.equal(systemPropViolation(USE_PROP, 'reading'), null, '写入口认这个用途')
  assert.equal(systemPropViolation(USE_PROP, 'Reading'), 'invalid value for system prop "_use"')
  const unregistered = mkPropDef('评分', 'select', { [USE_PROP]: 'rating' })
  assert.equal(useOf(unregistered), 'rating', '读路径不为「谁登记过」分叉')
})

test('useValue 与 readField 同一份：值、缺省、没有这一栏三态不漂移', () => {
  const def = mkPropDef('优先级', 'select', {
    [USE_PROP]: 'priority',
    [DEFAULT_PROP]: 'p-low',
  })
  setChoices(def, [
    { id: 'p-low', label: '低' },
    { id: 'p-high', label: '高' },
  ])
  const filled = mkBlock('有值')
  filled.props = { [def.id]: 'p-high' }
  const fresh = mkBlock('声明了没填')
  fresh.props = { [OWN_PROPS_PROP]: [def.id] }
  const none = mkBlock('没有这一栏')
  const table = fieldTableOf([def, filled, fresh, none])

  assert.equal(useValue(filled, 'priority', table), 'p-high')
  assert.equal(useValue(fresh, 'priority', table), 'p-low', '未填读定义缺省（与 readField 同一答案）')
  assert.equal(useValue(none, 'priority', table), undefined)
  assert.equal(useValue(filled, 'rating', table), undefined, '没有这个用途的定义 ⇒ 缺席')
})

test('任务状态是普通 select：没有用途，不会落进任何用途表', () => {
  const status = taskStatusVocabulary()
  const host = mkBlock('一条')
  host.props = { [status.id]: TASK_STATUS_TODO_ID }
  const table = fieldTableOf([status, host])
  assert.equal(useOf(status), undefined)
  assert.equal(useValue(host, 'priority', table), undefined)
  const fields = gutterFieldsOf(host, [status, host])
  assert.equal(fields[0]?.propId, status.id, '任务状态照常出现在 gutter 上（普通 select）')
})

test('命名空间前缀不继承语义：priority:ticket 是另一个用途', () => {
  const def = mkPropDef('票优先级', 'select', { [USE_PROP]: 'priority:ticket' })
  setChoices(def, [{ id: 't-high', label: '高' }])
  const host = mkBlock('一个工单')
  host.props = { [def.id]: 't-high' }
  const table = fieldTableOf([def, host])

  assert.equal(useValue(host, 'priority', table), undefined, '前缀只表达同族')
  assert.equal(useValue(host, 'priority:ticket', table), 't-high')
})

test('注册表：唯一性只对登记成 unique 的用途生效；先登记的 keymap 消费者不被顶掉', () => {
  assert.equal(useSpecOf('priority')?.unique, undefined, '优先级不是库级唯一')
  assert.equal(useTakenBy([priorityDef()], 'priority', 'another-def'), undefined)

  const primary = mkPropDef('主属性', 'select', { [USE_PROP]: 'primary' }, 'p-primary')
  assert.equal(useTakenBy([primary], 'primary', 'another-def')?.id, primary.id)
  assert.equal(useTakenBy([primary], 'primary', primary.id), undefined, '自己不算占用')

  registerConsumer({ useId: 'priority', slot: 'keymap' })
  assert.equal(hasConsumer('priority', 'keymap'), true)
  const before = slotUseOf('keymap')
  registerConsumer({ useId: 'reading', slot: 'keymap' })
  assert.equal(slotUseOf('keymap'), before, '后来者不抢第一个')
  assert.deepEqual(consumersOf('keymap').slice(0, 2), ['priority', 'reading'])
})
