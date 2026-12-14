/**
 * **按名字找块**的同一类场景收口：地址是全部别名，显示名只是主名——
 * 目录过滤、字段目录、快速筛选候选、⌘O 扫描共用同一条原则：
 *   · 多词 AND 只在**同一个名字**里全含（不跨别名凑词，`matchingNameOf`）；
 *   · 目标块的副别名是可搜文本（标签名/引用目标名/属性引用值）——
 *     只投影主名 ⇒ 用副别名搜带这个标签的块永远落空（与目录过滤同一个病）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, mkPropDef, type Block } from '../src/core/index.ts'
import { matchingNameOf } from '../src/core/search/name-match.ts'
import { scanSearch } from '../src/core/search/query.ts'
import { dirMatchedName } from '../src/ui/chrome/dir-pick.ts'

test('matchingNameOf：多词只在同一个名字里全含，不跨名字凑词', () => {
  assert.equal(matchingNameOf(['项目', '计划表'], '项目 计'), null)
  assert.equal(matchingNameOf(['项目', '计划表'], '计划'), '计划表')
  assert.equal(matchingNameOf(['Project Plan', 'ai-notes'], 'notes ai'), 'ai-notes')
  assert.equal(matchingNameOf(['Alpha'], 'ＡＬＰ'), 'Alpha', '全角经 NFKC 折叠')
  assert.equal(matchingNameOf(['Alpha'], ''), null, '空查询没有命中名')
  assert.equal(matchingNameOf([], 'alp'), null)
})

test('dirMatchedName：显示名命中不冒充搜索名命中（行尾只需在副名命中时露面）', () => {
  const op = { id: 'p1', label: '截止日期', names: ['截止日期', 'due date'] }
  assert.equal(dirMatchedName(op, 'due'), 'due date')
  assert.equal(dirMatchedName(op, '截止'), null, '显示名已在行上，不重复露')
  assert.equal(dirMatchedName(op, 'due 截止'), null, '跨名字凑词不算命中（与过滤同一判据）')
})

test('⌘O 扫描：按标签的副别名搜得到带标签的块（标签名投影是全部地址）', () => {
  const tag: Block = mkBlock('', { id: 'tag-1', props: { _aliases: ['人物', '角色'], _lists: ['tag'] } })
  const member: Block = mkBlock('成员一', { id: 'm-1', props: { _tags: ['tag-1'] } })
  const hits = scanSearch([tag, member], '角色', 10)
  assert.ok(hits.includes('m-1'), `副别名应命中成员块，得到 ${hits.join(',')}`)
  assert.ok(scanSearch([tag, member], '人物', 10).includes('m-1'), '主名仍命中')
})

test('⌘O 扫描：按引用目标的副别名搜得到引用它的块', () => {
  const target: Block = mkBlock('', { id: 't-1', props: { _aliases: ['报告', 'Report'] } })
  const host: Block = {
    ...mkBlock('', { id: 'h-1' }),
    content: [{ id: 'run-1', t: 'ref', to: 't-1', label: '报告' }],
  }
  assert.ok(scanSearch([target, host], 'report', 10).includes('h-1'))
})

test('⌘O 扫描：按属性引用值的副别名搜得到宿主块', () => {
  const def = mkPropDef('相关对象', 'ref', {}, 'p-ref')
  const target: Block = mkBlock('', { id: 't-1', props: { _aliases: ['报告', 'Report'] } })
  const host: Block = mkBlock('宿主块', { id: 'h-2', props: { 'p-ref': 't-1' } })
  assert.ok(scanSearch([def, target, host], 'report', 10).includes('h-2'))
})
