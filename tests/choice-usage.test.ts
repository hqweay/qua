/**
 * **零引用判据不能只看内存**：工作集模式下没装载的依赖方不算不存在。
 * 整库模式仍走同步内存扫描；工作集模式未核定返回 null，库读面核定后才给名单；
 * 核定之后任何写入都让事实过期，不拿旧名单冒充真相。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/index.ts'
import { choiceUsageIds, prepareChoiceUsage } from '../src/app/choice-usage.ts'

const choiceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const loadedUser = mkBlock('loaded', { props: { status: choiceId } })

function partialKb() {
  let rev = 0
  return {
    roots: () => [loadedUser],
    partial: true,
    propsRevision: () => rev,
    bump: () => {
      rev++
    },
  }
}

test('整库模式：内存扫描就是权威，不需要库读面', async () => {
  const kb = { roots: () => [loadedUser], partial: false, propsRevision: () => 0 }
  assert.deepEqual(choiceUsageIds(kb, choiceId), [loadedUser.id])
  assert.deepEqual(await prepareChoiceUsage(undefined, kb, choiceId), [loadedUser.id])
})

test('工作集模式：未核定不给零，库读面查到未装载用户后给完整名单', async () => {
  const kb = partialKb()
  const hiddenId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  let asked = 0
  const read = async () => {
    asked++
    return { content: [], tag: [], prop: [hiddenId] }
  }
  assert.equal(choiceUsageIds(kb, choiceId), null, '没问库时不能当零引用')
  assert.deepEqual(await prepareChoiceUsage(read, kb, choiceId), [hiddenId])
  assert.equal(asked, 1)
  assert.deepEqual(choiceUsageIds(kb, choiceId), [hiddenId], '核定事实替代不完整的内存扫描')
})

test('工作集模式：库读失败不记事实，继续保持未核定', async () => {
  const other = 'cccccccccccccccccccccccccccccccc'
  const kb = partialKb()
  assert.equal(await prepareChoiceUsage(async () => null, kb, other), null)
  assert.equal(choiceUsageIds(kb, other), null)
})

test('工作集模式：核定之后的任何属性写入都让事实过期', async () => {
  const kb = partialKb()
  const other = 'dddddddddddddddddddddddddddddddd'
  await prepareChoiceUsage(async () => ({ content: [], tag: [], prop: [] }), kb, other)
  assert.deepEqual(choiceUsageIds(kb, other), [], '刚核定为零')
  kb.bump()
  assert.equal(choiceUsageIds(kb, other), null, '写入后回到未核定，绝不拿旧零当真')
})

test('工作集模式：读库期间发生属性写入，不缓存这份结果', async () => {
  const kb = partialKb()
  const other = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
  const result = await prepareChoiceUsage(async () => {
    kb.bump()
    return { content: [], tag: [], prop: [] }
  }, kb, other)
  assert.equal(result, null, '读到的是写入前的库，不能当当前')
  assert.equal(choiceUsageIds(kb, other), null, '不缓存，下次重新核定')
})
