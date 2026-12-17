/**
 * **属性显示开关（_fieldHidden）跨标签同步**。
 *
 * 验收口径：
 *   · 同一 propId 被多个标签声明时，在任一标签点隐藏/显示，所有声明标签在同一笔事务里同步写入；
 *   · 成员块下行与 gutter 随同步状态一起隐/显；一笔撤销整体回滚；
 *   · 只在已声明该 propId 的标签间传播：未声明的标签、其它属性互不影响；
 *   · 块自有槽 `_ownProps` 独立，视图白名单显式要的栏仍盖过隐藏；
 *   · 旧数据的分裂状态（A 藏、B 未藏）读侧仍按「任一未藏声明即展示」兼容，
 *     下一次开关把所有声明标签归一化到目标状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import {
  belowFieldsFor,
  gutterFieldsFor,
  hiddenFieldIds,
  isFieldHidden,
  mkPropDef,
  setFieldHidden,
  UI_POSITION_PROP,
} from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { propsCommands } from '../src/app/commands/props.ts'
import type { PropsDeps } from '../src/app/commands/types.ts'

const blk = (id: string, text = '', props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...(props ? { props } : {}),
})

const tag = (id: string, name: string, fields: string[]): Block =>
  blk(id, name, { _aliases: [name], _lists: ['tag'], _fieldDefs: fields })

/** 甲、乙共享「地区」与「状态」；甲、丙共享「备注」；丙不声明「地区」/「状态」 */
function sharedFixture() {
  const region = mkPropDef('地区', 'text', {}, 'def-region')
  const status = mkPropDef('状态', 'select', { [UI_POSITION_PROP]: 'block-left' }, 'def-status')
  const solo = mkPropDef('备注', 'text', {}, 'def-solo')
  const a = tag('tag-a', '甲', [region.id, status.id, solo.id])
  const b = tag('tag-b', '乙', [region.id, status.id])
  const c = tag('tag-c', '丙', [solo.id])
  const member = blk('member', '甲乙成员', {
    _tags: [a.id, b.id],
    [region.id]: '华东',
    [status.id]: 'choice-1',
    [solo.id]: '甲的备注',
  })
  const otherMember = blk('member-c', '丙成员', { _tags: [c.id], [solo.id]: '丙的备注' })
  const own = blk('own', '自有槽', {
    _tags: [a.id],
    [region.id]: '华北',
    _ownProps: [region.id],
  })
  const forest = [a, b, c, region, status, solo, member, otherMember, own]
  return { forest, region, status, solo, a, b, c, member, otherMember, own }
}

function harness(forest: Block[]) {
  const store = new BlockStore(forest)
  const kb = new MemoryKb(store)
  const toasts: string[] = []
  const repainted: string[] = []
  let runs = 0
  let lastTx: ReturnType<MemoryKb['tx']> | null = null
  const deps: PropsDeps = {
    kb,
    write: (_blockId, mutate) => mutate(),
    run: (fn) => {
      runs++
      const r = kb.tx(fn)
      lastTx = r
      return { ops: r.ops, result: r.result }
    },
    toast: (text) => void toasts.push(text),
    repaintBlocks: (ids) => void repainted.push(...ids),
  }
  return {
    cmds: propsCommands(deps),
    kb,
    store,
    toasts,
    repainted,
    runs: () => runs,
    lastTx: () => lastTx,
  }
}

const belowIds = (kb: MemoryKb, blockId: string): string[] =>
  (belowFieldsFor([kb.get(blockId)!], kb.roots()).get(blockId)?.rows ?? []).map((r) => r.propId)

const gutterIds = (kb: MemoryKb, blockId: string): string[] =>
  (gutterFieldsFor([kb.get(blockId)!], kb.roots()).get(blockId) ?? []).map((g) => g.propId)

test('共享属性显示开关：点 A 隐藏在同一笔事务里同步所有声明标签，成员下行与 gutter 一起隐/显', () => {
  const { forest, region, status, solo, a, b, member } = sharedFixture()
  const h = harness(forest)

  assert.ok(belowIds(h.kb, member.id).includes(region.id), '前置：成员块下默认展示地区')
  assert.ok(gutterIds(h.kb, member.id).includes(status.id), '前置：gutter 默认展示状态')

  h.cmds.setDeclaredPropHidden(a.id, region.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), true, 'B 对同一 propId 的声明同步隐藏')
  assert.equal(h.runs(), 1, '一次点击只开一笔事务')
  const tx = h.lastTx()!
  assert.deepEqual(
    tx.undo.before.map((s) => s.id).sort(),
    ['tag-a', 'tag-b'],
    '一笔撤销捕获同时覆盖两个声明标签',
  )
  assert.ok(tx.ops.length >= 2, '两个声明标签各产生写 op')
  assert.ok(h.repainted.includes(a.id) && h.repainted.includes(b.id), '重画覆盖所有声明标签本身（眼睛图标）')
  assert.ok(h.repainted.includes(member.id), '重画覆盖受影响标签的成员块')
  assert.ok(!belowIds(h.kb, member.id).includes(region.id), '所有声明都藏 ⇒ 成员块下行消失')
  assert.ok(belowIds(h.kb, member.id).includes(solo.id), '其它未隐藏属性照旧')

  h.store.record(tx.undo, null, 'other', 1)
  h.store.undo('test', null)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), false, '一笔撤销同时回滚 A')
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), false, '一笔撤销同时回滚 B')

  h.cmds.setDeclaredPropHidden(b.id, region.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), true, '从 B 点隐藏同样同步到 A')
  h.cmds.setDeclaredPropHidden(a.id, region.id, false)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), false)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), false, '显示同步到所有声明标签')
  assert.ok(belowIds(h.kb, member.id).includes(region.id), '恢复后成员块下行回来')

  h.cmds.setDeclaredPropHidden(a.id, status.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, status.id), true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, status.id), true)
  assert.ok(!gutterIds(h.kb, member.id).includes(status.id), 'gutter 随同步隐藏消失')
  h.cmds.setDeclaredPropHidden(b.id, status.id, false)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, status.id), false)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, status.id), false)
  assert.ok(gutterIds(h.kb, member.id).includes(status.id), 'gutter 随同步显示回来')
})

test('同步只在声明该 propId 的标签间传播：未声明的标签与其它属性的显隐互不影响', () => {
  const { forest, region, solo, a, b, c, member, otherMember } = sharedFixture()
  const h = harness(forest)

  h.cmds.setDeclaredPropHidden(a.id, region.id, true)
  assert.deepEqual(hiddenFieldIds(h.kb.get(a.id)!), [region.id])
  assert.deepEqual(hiddenFieldIds(h.kb.get(b.id)!), [region.id])
  assert.deepEqual(hiddenFieldIds(h.kb.get(c.id)!), [], '不声明地区的丙不被波及')
  assert.equal(isFieldHidden(h.kb.get(a.id)!, solo.id), false, '甲的其它属性仍可见')
  assert.ok(belowIds(h.kb, otherMember.id).includes(solo.id), '丙成员的备注不受地区隐藏影响')

  h.cmds.setDeclaredPropHidden(b.id, solo.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, solo.id), false, '从未声明备注的标签入口不写')
  assert.equal(isFieldHidden(h.kb.get(c.id)!, solo.id), false)

  h.cmds.setDeclaredPropHidden(c.id, solo.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, solo.id), true, '备注在声明它的甲、丙之间同步')
  assert.equal(isFieldHidden(h.kb.get(c.id)!, solo.id), true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, solo.id), false, '没声明备注的乙不出现该隐藏项')
  assert.deepEqual(hiddenFieldIds(h.kb.get(b.id)!), [region.id], '乙的隐藏集合仍只含地区')
  assert.deepEqual(hiddenFieldIds(h.kb.get(a.id)!), [region.id, solo.id])
  assert.ok(!belowIds(h.kb, otherMember.id).includes(solo.id), '丙成员的备注随同步隐藏消失')
  assert.ok(!belowIds(h.kb, member.id).includes(solo.id), '甲乙成员的备注因甲隐藏而消失')
})

test('共享隐藏不影响块自有槽 _ownProps，也不盖过视图白名单', () => {
  const { forest, region, a, b, member, own } = sharedFixture()
  const h = harness(forest)

  h.cmds.setDeclaredPropHidden(a.id, region.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), true)
  assert.ok(belowIds(h.kb, own.id).includes(region.id), '自有槽是独立来源，隐藏声明不能吃掉它')
  assert.ok(!belowIds(h.kb, member.id).includes(region.id), '无自有槽的成员行被隐藏')

  const wanted = belowFieldsFor([h.kb.get(member.id)!], h.kb.roots(), undefined, undefined, {
    wanted: [region.id],
  }).get(member.id)
  assert.ok(wanted?.rows.some((r) => r.propId === region.id), '视图白名单显式要它 ⇒ 藏不住')
})

test('旧数据分裂状态（A 藏、B 未藏）：读侧兼容仍展示；下一次开关归一化所有声明标签', () => {
  const { forest, region, status, a, b, member } = sharedFixture()
  const h = harness(forest)

  // 只用单 owner 原语改 A，模拟旧的声明级各一份数据留下的分裂
  assert.equal(setFieldHidden(h.kb.get(a.id)!, region.id, true), true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), false)
  assert.ok(belowIds(h.kb, member.id).includes(region.id), '旧分裂状态：B 未藏 ⇒ 行仍展示（读侧兼容）')

  assert.equal(setFieldHidden(h.kb.get(a.id)!, status.id, true), true)
  assert.ok(gutterIds(h.kb, member.id).includes(status.id), 'gutter 同样兼容旧分裂状态')

  h.cmds.setDeclaredPropHidden(b.id, region.id, true)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), true, '下一次开关把所有声明标签归一化为隐藏')
  assert.ok(!belowIds(h.kb, member.id).includes(region.id), '归一化隐藏后成员行消失')

  h.cmds.setDeclaredPropHidden(a.id, region.id, false)
  assert.equal(isFieldHidden(h.kb.get(a.id)!, region.id), false)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), false, '归一化显示同步到所有声明标签')
  assert.ok(belowIds(h.kb, member.id).includes(region.id), '归一化显示后成员行回来')
})

test('同步开关幂等：所有声明标签已是目标状态时不产事务、不重画', () => {
  const { forest, region, a, b } = sharedFixture()
  const h = harness(forest)

  h.cmds.setDeclaredPropHidden(a.id, region.id, true)
  assert.equal(h.runs(), 1)
  const repainted = h.repainted.length
  h.cmds.setDeclaredPropHidden(b.id, region.id, true)
  assert.equal(h.runs(), 1, '同状态再写不开事务')
  assert.equal(h.repainted.length, repainted, '也不触发重画')
  assert.deepEqual(hiddenFieldIds(h.kb.get(a.id)!), [region.id])
  assert.deepEqual(hiddenFieldIds(h.kb.get(b.id)!), [region.id])
})

test('新声明继承共享隐藏态：既有声明全藏时新标签也藏；解除再声明仍继承；有可见声明则保持可见', () => {
  const { forest, region, a, b, c, member } = sharedFixture()
  const h = harness(forest)

  h.cmds.setDeclaredPropHidden(a.id, region.id, true)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), true)
  h.cmds.addProp(c.id, region.id, 'declared')
  assert.equal(isFieldHidden(h.kb.get(c.id)!, region.id), true, '既有声明全藏 ⇒ 新声明继承隐藏')
  assert.ok(!belowIds(h.kb, member.id).includes(region.id), '成员下行仍保持隐藏')

  h.cmds.undeclareProp(c.id, region.id)
  assert.equal(isFieldHidden(h.kb.get(c.id)!, region.id), false, '不声明就没有隐藏状态')
  h.cmds.addProp(c.id, region.id, 'declared')
  assert.equal(isFieldHidden(h.kb.get(c.id)!, region.id), true, '解除再声明仍继承既有共享隐藏')

  h.cmds.setDeclaredPropHidden(a.id, region.id, false)
  assert.equal(isFieldHidden(h.kb.get(b.id)!, region.id), false)
  assert.equal(isFieldHidden(h.kb.get(c.id)!, region.id), false)
  h.cmds.undeclareProp(c.id, region.id)
  h.cmds.addProp(c.id, region.id, 'declared')
  assert.equal(isFieldHidden(h.kb.get(c.id)!, region.id), false, '既有声明有可见 ⇒ 新声明保持可见')
})
