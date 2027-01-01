/**
 * **自动化块：形状、身份、执行与投影。**
 *
 * 这里钉的是四件事：
 *   · **不新增实体**：`_automation` 是派生身份——`isAutomationBlock`／`hasIdentity`／
 *     `identityTags`／`canWriteText`／复制剔除全部跟上（漏一条就会出现
 *     「复制自动化造出第二条同规则」这类静默回归）；
 *   · **真原子**：一笔 tx 包住全部步骤，任一步失败整组回滚（森林逐字节等于进门时）；
 *   · **步骤引用命令**：闭集之外的自然拒绝；参数引用（target／now）按 run 开始定格；
 *   · **投影规则**：停用灰掉并说明、事件-only 不列、不适用灰掉并说明——面板与
 *     runner 共用同一份 guards，两个答案不许分叉。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canWriteText,
  cloneSubtree,
  hasIdentity,
  identityTags,
  isAutomationBlock,
  mkBlock,
  mkPropDef,
  type Block,
} from '../src/core/index.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'
import { forestFingerprint } from '../src/core/kb/diff.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { hasTag } from '../src/core/identity/tags.ts'
import { dateOfMs, mkJournalBlock } from '../src/core/identity/journal.ts'
import {
  calcAvailable,
  canonicalAutomation,
  foldAccepts,
  isAutomationDef,
  mkAutomationBlock,
  opResultKind,
  readAutomation,
  type AutomationDef,
  type AutomationStep,
} from '../src/core/automation/automation.ts'
import {
  batchRunGuards,
  explicitTargetsGuards,
  manualRunGuards,
  runAutomationSteps,
  STEP_COMMANDS,
} from '../src/core/automation/run.ts'
import { projectManualAutomations } from '../src/core/automation/projection.ts'
import { automationCommands } from '../src/app/commands/automation.ts'

/* ------------------------------------------------------------ 夹具 */

const MANUAL_DEF: AutomationDef = {
  enabled: true,
  triggers: ['manual'],
  branches: [{ steps: [{ cmd: 'core.props/set-value', args: {} }] }],
}
const MANUAL_BRANCH = MANUAL_DEF.branches[0]!

function fixture(blocks: Block[] = []): { kb: MemoryKb; store: BlockStore } {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store, { now: () => 1000 })
  return { kb, store }
}

/* ------------------------------------------------------------ 形状与身份 */

test('isAutomationDef：触发器、分支与步骤的形状判据（写侧唯一一份）', () => {
  const empty: AutomationDef = { enabled: false, triggers: ['manual'], branches: [{ steps: [] }] }
  assert.equal(isAutomationDef(MANUAL_DEF), true)
  assert.equal(isAutomationDef(empty), true, '空步骤是合法态（还没写完的规则）')
  assert.equal(isAutomationDef({ ...empty, branches: [] }), false, '没有分支不成定义')
  assert.equal(isAutomationDef({ enabled: false, triggers: [], branches: [{ steps: [] }] }), false, '没有触发器不成定义')
  assert.equal(isAutomationDef({ triggers: ['manual'], branches: [{ steps: [] }] }), false, 'enabled 必须显式')
  assert.equal(isAutomationDef({ enabled: true, triggers: ['timer'], branches: [{ steps: [] }] }), false, '未知触发器拒绝')
  assert.equal(isAutomationDef({ enabled: true, triggers: [{ kind: 'prop' }], branches: [{ steps: [] }] }), false, 'prop 触发器必须带 prop')
  assert.equal(
    isAutomationDef({ enabled: true, triggers: [{ kind: 'tag', tag: 't1' }], branches: [{ steps: [] }] }),
    false,
    'tag 触发器必须带 on',
  )
  assert.equal(isAutomationDef({ ...empty, branches: [{ steps: [{ args: {} }] }] }), false, '步骤必须带 cmd')
  assert.equal(
    isAutomationDef({ ...empty, branches: [{ steps: [{ cmd: 'x', args: { a: { ref: 'step' } } }] }] }),
    false,
    '引用值域只有 target／now（step 留槽不实现）',
  )
  assert.equal(isAutomationDef({ ...empty, branches: [{ when: { nonsense: true }, steps: [] }] }), false, '分支 when 必须是 QueryNode')
  assert.equal(isAutomationDef({ ...empty, branches: [{ steps: [] }, { steps: [] }] }), false, '非末分支不能省 when')
  assert.equal(
    isAutomationDef({ ...empty, branches: [{ when: { is: 'b1' }, steps: [] }, { steps: [] }] }),
    true,
    '末分支无 when 是兜底',
  )
  assert.equal(isAutomationDef({ enabled: true, triggers: ['manual'], steps: [MANUAL_BRANCH.steps[0]!] }), false, '旧扁平形状非法')
  assert.equal(
    isAutomationDef({ enabled: true, triggers: ['manual'], steps: [], shortcut: { slot: 'status', priority: 100 } }),
    false,
    '快捷键槽形状非法',
  )
})

test('isAutomationDef：分支的 recipeId 只收非空字符串', () => {
  const base = (recipeId: unknown): unknown => ({
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [], ...(recipeId === undefined ? {} : { recipeId }) }],
  })
  assert.equal(isAutomationDef(base('recipe-1')), true)
  assert.equal(isAutomationDef(base('')), false, 'empty branch recipe id is illegal')
  assert.equal(isAutomationDef(base(7)), false)
  assert.equal(isAutomationDef(base({ id: 'recipe-1' })), false)
})

test('自动化块是身份块：hasIdentity 认它、外观标记带 automation、名字就是这一行', () => {
  const b = mkAutomationBlock({ name: '收尾归档', def: MANUAL_DEF })
  assert.equal(isAutomationBlock(b), true)
  assert.equal(hasIdentity(b), true)
  assert.ok(identityTags(b).includes('automation'), '外观按身份标记（样式表按 data-role 挑行）')
  assert.equal(canWriteText(b), true, '名字就是这一行，与别的行同一条写路径')
})

test('复制自动化块：定义不带走（副本不能是第二条同规则）', () => {
  const src = mkAutomationBlock({ name: '收尾归档', def: MANUAL_DEF })
  const copy = cloneSubtree(src).block
  assert.equal(copy.props?._automation, undefined, '副本不带定义：定义指向的是「这一个」')
  assert.equal(isAutomationBlock(copy), false)
  assert.equal(hasIdentity(copy), false)
})

test('canonicalAutomation：键序固定（定义变没变的比较不受字面量写法影响）', () => {
  const a = canonicalAutomation({
    branches: [{ steps: [{ cmd: 'c', args: {} }] }],
    triggers: ['manual'],
    enabled: true,
  })
  const b = canonicalAutomation({ enabled: true, triggers: ['manual'], branches: [{ steps: [{ cmd: 'c', args: {} }] }] })
  assert.equal(JSON.stringify(a), JSON.stringify(b), '两个写入顺序不同的同一定义 ⇒ canonical 后逐字节相等')
  assert.equal(
    JSON.stringify(a),
    JSON.stringify({ enabled: true, triggers: ['manual'], branches: [{ steps: [{ cmd: 'c', args: {} }] }] }),
    '定义键序固定为 enabled/triggers/branches',
  )
  assert.equal(JSON.stringify(canonicalAutomation(a)), JSON.stringify(a), 'canonical 幂等')

  const withWhen = canonicalAutomation({
    enabled: true,
    triggers: ['manual'],
    branches: [
      { steps: [{ cmd: 'c', args: {} }], when: { prop: { eq: 'x', id: 'p1' } } },
      { steps: [] },
    ],
  })
  const withWhen2 = canonicalAutomation({
    enabled: true,
    triggers: ['manual'],
    branches: [
      { when: { prop: { id: 'p1', eq: 'x' } }, steps: [{ cmd: 'c', args: {} }] },
      { steps: [] },
    ],
  })
  assert.equal(JSON.stringify(withWhen), JSON.stringify(withWhen2), '分支 when 走 canonicalNode：字面量键序不影响')
  assert.equal(
    JSON.stringify(withWhen),
    JSON.stringify({
      enabled: true,
      triggers: ['manual'],
      branches: [
        { when: { prop: { id: 'p1', eq: 'x' } }, steps: [{ cmd: 'c', args: {} }] },
        { steps: [] },
      ],
    }),
    '分支键序固定为 when/steps',
  )
  assert.equal(JSON.stringify(canonicalAutomation(withWhen)), JSON.stringify(withWhen), '带 when 的 canonical 也幂等')
})

test('canonicalAutomation：分支 recipeId 非空保留，空串/缺省省掉', () => {
  const def: AutomationDef = {
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'c', args: {} }], recipeId: 'recipe-1' }],
  }
  assert.deepEqual(canonicalAutomation(def), def)
  assert.equal(
    JSON.stringify(canonicalAutomation(def)),
    JSON.stringify({
      enabled: true,
      triggers: ['manual'],
      branches: [{ steps: [{ cmd: 'c', args: {} }], recipeId: 'recipe-1' }],
    }),
    'recipe id is appended after the branch steps',
  )
  assert.equal(
    'recipeId' in canonicalAutomation({ ...def, branches: [{ steps: [], recipeId: '' }] }).branches[0]!,
    false,
    'empty recipe id is omitted',
  )

  const block = mkAutomationBlock({
    name: 'AI rule',
    def: { enabled: true, triggers: ['manual'], branches: [{ steps: [], recipeId: 'recipe-2' }] },
  })
  assert.equal(readAutomation(block)?.branches[0]?.recipeId, 'recipe-2', 'recipe id lives on the branch')
  assert.equal(JSON.stringify(canonicalAutomation(readAutomation(block)!)), JSON.stringify(readAutomation(block)), 'stored def is canonical')
})

test('readAutomation：坏形状给 null（降级显示），不猜不修', () => {
  const bad = mkBlock('坏规则')
  bad.props = { _automation: { enabled: 'yes', triggers: ['manual'], branches: [{ steps: [] }] } }
  assert.equal(readAutomation(bad), null)
})

/* ------------------------------------------------------------ 派生列表 */

test('automations()：先序枚举、软删退场、`_automation` 写后立即可见', () => {
  const r1 = mkAutomationBlock({ name: '规则一', def: MANUAL_DEF })
  const r2 = mkAutomationBlock({ name: '规则二', def: { ...MANUAL_DEF, enabled: false } })
  const plain = mkBlock('普通块')
  const { kb, store } = fixture([r1, r2, plain])

  assert.deepEqual(kb.automations().map((b) => b.id), [r1.id, r2.id], '停用的也列（它还在库里）')

  // 写路径经 tx（op 出口会失效缓存）：新建的规则立刻进清单
  const r3 = mkAutomationBlock({ name: '规则三', def: MANUAL_DEF })
  kb.tx((tx) => tx.insert(r3, null, store.blocks.length))
  assert.ok(kb.automations().some((b) => b.id === r3.id), 'tx 出口后派生列表已重建')

  // 软删退场
  kb.tx((tx) => tx.remove(r1.id))
  assert.equal(kb.automations().some((b) => b.id === r1.id), false, '删掉的规则不再列')
})

/* ------------------------------------------------------------ runner：guards 与真原子 */

test('guards：禁用／事件-only／没有步骤／没有目标／自改／没选中分支，各有各的拒绝理由', () => {
  const aid = 'auto-1'
  const tid = 'target-1'
  const noSteps: AutomationDef = { enabled: true, triggers: ['manual'], branches: [{ steps: [] }] }
  assert.equal(manualRunGuards(null, MANUAL_BRANCH, aid, tid).reason, 'noManual')
  assert.equal(
    manualRunGuards({ ...MANUAL_DEF, enabled: false }, MANUAL_BRANCH, aid, tid).reason,
    'disabled',
    '停用的先于一切（面板灰着列出它，这是运行前的最后闸）',
  )
  assert.equal(
    manualRunGuards(
      { ...MANUAL_DEF, triggers: [{ on: 'entered', query: { prop: { id: 'p1', exists: true } } }] },
      MANUAL_BRANCH,
      aid,
      tid,
    ).reason,
    'noManual',
  )
  assert.equal(manualRunGuards(noSteps, noSteps.branches[0], aid, tid).reason, 'noSteps')
  assert.equal(manualRunGuards(MANUAL_DEF, MANUAL_BRANCH, aid, undefined).reason, 'noTarget')
  assert.equal(manualRunGuards(MANUAL_DEF, MANUAL_BRANCH, aid, aid).reason, 'selfTarget', '规则不能以自己为目标')
  assert.equal(manualRunGuards(MANUAL_DEF, undefined, aid, tid).reason, 'whenFailed', '没有分支命中 ⇒ whenFailed')
  assert.deepEqual(manualRunGuards(MANUAL_DEF, MANUAL_BRANCH, aid, tid), { ok: true })
  // AI 分支的动作是问模型出步骤：没有固定步骤也能运行；它不能落回 steps
  const aiBranch = { steps: [], recipeId: 'builtin/organize' }
  assert.deepEqual(
    manualRunGuards({ enabled: true, triggers: ['manual'], branches: [aiBranch] }, aiBranch, aid, tid),
    { ok: true },
  )
  assert.equal(
    batchRunGuards({ enabled: true, triggers: ['manual'], branches: [{ when: { is: 'b1' }, steps: [], recipeId: 'r' }] })
      .reason,
    'aiNeedsReview',
    '批量会绕过审阅，有 AI 分支就拒跑',
  )

  // 批量守卫：目标集由带 when 的分支圈定，没有条件就是全库 ⇒ 拒
  const step: AutomationStep = { cmd: 'c', args: {} }
  assert.equal(batchRunGuards({ ...MANUAL_DEF, branches: [{ steps: [step] }] }).reason, 'needWhen')
  assert.equal(batchRunGuards({ ...MANUAL_DEF, branches: [{ when: { is: 'b1' }, steps: [] }] }).reason, 'noSteps')
  assert.deepEqual(batchRunGuards({ ...MANUAL_DEF, branches: [{ when: { is: 'b1' }, steps: [step] }] }), { ok: true })
})

test('真原子：第二步失败 ⇒ 森林逐字节等于进门时（第一步的写入也退回）', () => {
  const def = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const { kb, store } = fixture([def, target])

  const steps: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: def.id, value: 42 } },
    { cmd: 'core.props/set-value', args: { propId: def.id, value: '不是数字' } },
  ]
  const before = forestFingerprint(store.blocks)
  assert.throws(
    () => runAutomationSteps(kb, target.id, steps),
    /not valid for kind/,
    '形状校验在原语内部抛——tx 回滚日志接住',
  )
  assert.equal(forestFingerprint(store.blocks), before, '整批回滚：第一步的 42 也不许留下')
})

test('set-value 共用属性基数闸：拒绝单值数组，保留 many 与空数组清除', () => {
  const date = mkPropDef('日期', 'date')
  const many = mkPropDef('备注', 'text', { _cardinality: 'many' })
  const target = mkBlock('目标块', { props: { [date.id]: '2026-12-29' } })
  const { kb } = fixture([date, many, target])

  assert.throws(
    () => runAutomationSteps(kb, target.id, [{ cmd: 'core.props/set-value', args: { propId: date.id, value: ['2026-12-30'] } }]),
    /not valid for kind "date"/,
  )
  assert.equal(kb.get(target.id)?.props?.[date.id], '2026-12-29', '拒写不改原值')

  runAutomationSteps(kb, target.id, [{ cmd: 'core.props/set-value', args: { propId: many.id, value: ['甲', '乙'] } }])
  assert.deepEqual(kb.get(target.id)?.props?.[many.id], ['甲', '乙'], '合法 many 保持数组写入')

  runAutomationSteps(kb, target.id, [{ cmd: 'core.props/set-value', args: { propId: date.id, value: [] } }])
  assert.equal(kb.get(target.id)?.props?.[date.id], undefined, '空数组仍是清值')
})

test('set-value 复用文本格式与 asset 校验，保持合法格式值可写', () => {
  const url = mkPropDef('网址', 'text', { _format: 'url' })
  const email = mkPropDef('邮箱', 'text', { _format: 'email' })
  const asset = mkPropDef('附件', 'asset')
  const manyUrls = mkPropDef('网址集合', 'text', { _format: 'url', _cardinality: 'many' })
  const target = mkBlock('目标块')
  const { kb } = fixture([url, email, asset, manyUrls, target])
  const rejected: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: url.id, value: 'qua.leay.net' } },
    { cmd: 'core.props/set-value', args: { propId: email.id, value: 'a@bad' } },
    { cmd: 'core.props/set-value', args: { propId: asset.id, value: '不是 asset ref' } },
    { cmd: 'core.props/set-value', args: { propId: manyUrls.id, value: ['https://ok.test', 'bad'] } },
  ]
  const accepted: string[] = []
  for (const step of rejected) {
    try {
      runAutomationSteps(kb, target.id, [step])
      accepted.push(String(step.args.propId))
    } catch (error) {
      assert.match(String(error), /not valid for kind/)
    }
  }
  assert.deepEqual(accepted, [], `格式违规的字段不应写入：${accepted.join(', ')}`)
  assert.equal(Object.keys(kb.get(target.id)?.props ?? {}).length, 0, '所有非法格式都在事务前拒绝')

  runAutomationSteps(kb, target.id, [
    { cmd: 'core.props/set-value', args: { propId: url.id, value: 'https://qua.leay.net' } },
    { cmd: 'core.props/set-value', args: { propId: email.id, value: 'a@b.co' } },
    { cmd: 'core.props/set-value', args: { propId: asset.id, value: '0123456789abcdef0123' } },
    { cmd: 'core.props/set-value', args: { propId: manyUrls.id, value: ['https://one.test', 'https://two.test'] } },
  ])
  assert.equal(kb.get(target.id)?.props?.[url.id], 'https://qua.leay.net')
  assert.equal(kb.get(target.id)?.props?.[email.id], 'a@b.co')
  assert.equal(kb.get(target.id)?.props?.[asset.id], '0123456789abcdef0123')
  assert.deepEqual(kb.get(target.id)?.props?.[manyUrls.id], ['https://one.test', 'https://two.test'])
})

test('手动全链路：设值＋打标签一步跑完，撤销捕获返回给调用方', () => {
  const def = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const { kb } = fixture([def, target])

  const steps: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: def.id, value: 7 } },
    { cmd: 'core.tags/add', args: { name: '已复核' } },
  ]
  const r = runAutomationSteps(kb, target.id, steps, { lookup: kb })
  assert.ok(r)
  assert.equal(r.stepsRun, 2)
  const after = kb.get(target.id)
  assert.equal(after?.props?.[def.id], 7)
  assert.equal(hasTag(after!, kb.findTag('已复核')!.id), true, '同名标签找到或创建，归属写上')
})

test('参数引用：{ref:target} 解析成手动链目标；{ref:now} 按 date 格折算成本地 ISO 并整条定格一次', () => {
  const refDef = mkPropDef('指向', 'ref')
  const dateDef = mkPropDef('完成时间', 'date')
  const target = mkBlock('目标块')
  const other = mkBlock('别的块')
  const { kb } = fixture([refDef, dateDef, target, other])

  const NOW = Date.UTC(2026, 10, 20, 12) // 2026-11-20（本地折算由 dateOfMs 定）
  const steps: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: refDef.id, value: { ref: 'target' } } },
    { cmd: 'core.props/set-value', args: { propId: dateDef.id, value: { ref: 'now' } } },
  ]
  runAutomationSteps(kb, target.id, steps, { now: NOW })
  const after = kb.get(target.id)
  assert.equal(after?.props?.[refDef.id], target.id, 'target 引用解析成目标块 id')
  assert.equal(after?.props?.[dateDef.id], dateOfMs(NOW), 'now 定格一次、按值格 kind 折算')
})

test('参数引用：{ref:now} 对 datetime 目标折算成执行时刻；offsetMinutes 先位移再折算', () => {
  const dtDef = mkPropDef('结束时刻', 'date', { _format: 'datetime' })
  const dateDef = mkPropDef('到期日', 'date')
  const target = mkBlock('目标块')
  const { kb } = fixture([dtDef, dateDef, target])
  // 本地 2026-11-20 12:30（裸时刻按本地墙上时间，与折算同一口径）
  const NOW = new Date(2026, 10, 20, 12, 30).getTime()
  const steps: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: dtDef.id, value: { ref: 'now' } } },
    { cmd: 'core.props/set-value', args: { propId: dateDef.id, value: { ref: 'now', offsetMinutes: 1440 } } },
  ]
  runAutomationSteps(kb, target.id, steps, { now: NOW })
  const after = kb.get(target.id)
  assert.equal(after?.props?.[dtDef.id], '2026-11-20T12:30', 'datetime 目标拿到执行时刻而不是日期')
  assert.equal(after?.props?.[dateDef.id], dateOfMs(NOW + 86_400_000), '+1 天位移后再折成日期')
})

test('参数引用：{ref:prop} 抄目标块自己的属性（run 开始快照），带偏移时先位移', () => {
  const srcDef = mkPropDef('截止时间', 'date', { _format: 'datetime' })
  const remindDef = mkPropDef('提醒时间', 'date', { _format: 'datetime' })
  const plainDef = mkPropDef('截止日', 'date')
  const target = mkBlock('目标块', { props: { [srcDef.id]: '2026-10-05T09:00' } })
  const { kb } = fixture([srcDef, remindDef, plainDef, target])
  const steps: AutomationStep[] = [
    // 先改源属性，再抄——快照纪律下抄到的应是改之前的值
    { cmd: 'core.props/set-value', args: { propId: srcDef.id, value: '2026-12-01T00:00' } },
    { cmd: 'core.props/set-value', args: { propId: remindDef.id, value: { ref: 'prop', prop: srcDef.id, offsetMinutes: -1440 } } },
    { cmd: 'core.props/set-value', args: { propId: plainDef.id, value: { ref: 'prop', prop: srcDef.id } } },
  ]
  runAutomationSteps(kb, target.id, steps)
  const after = kb.get(target.id)
  assert.equal(after?.props?.[remindDef.id], '2026-10-04T09:00', '抄的是快照里的源值再减一天，不吃本轮前一步的改写')
  assert.equal(after?.props?.[plainDef.id], '2026-10-05', '无偏移拷贝也按目标格式折算：datetime 源进日期目标只留日期')
})

test('参数引用：{ref:prop} 源头没值时跳过这一步（不写空、也不拖垮整组）', () => {
  const srcDef = mkPropDef('截止时间', 'date')
  const dstDef = mkPropDef('提醒时间', 'date')
  const markDef = mkPropDef('数量', 'number')
  const target = mkBlock('目标块')
  const { kb } = fixture([srcDef, dstDef, markDef, target])
  const steps: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: dstDef.id, value: { ref: 'prop', prop: srcDef.id, offsetMinutes: -1440 } } },
    { cmd: 'core.props/set-value', args: { propId: markDef.id, value: 3 } },
  ]
  const r = runAutomationSteps(kb, target.id, steps)
  assert.ok(r, '源头缺席是跳过不是失败')
  const after = kb.get(target.id)
  assert.equal(after?.props?.[dstDef.id], undefined, '没抄到值就不写目标格')
  assert.equal(after?.props?.[markDef.id], 3, '同组后续步骤照跑')
})

test('参数引用形状：{ref:prop} 必须带 prop id，offsetMinutes 必须是有限数', () => {
  const mk = (value: unknown): AutomationDef => ({
    enabled: true,
    triggers: ['manual'],
    branches: [{ steps: [{ cmd: 'core.props/set-value', args: { propId: 'p', value } as AutomationStep['args'] }] }],
  })
  assert.equal(isAutomationDef(mk({ ref: 'prop', prop: 'src' })), true)
  assert.equal(isAutomationDef(mk({ ref: 'prop', prop: 'src', offsetMinutes: -1440 })), true)
  assert.equal(isAutomationDef(mk({ ref: 'prop' })), false, '没带 prop 的引用读不出定义')
  assert.equal(isAutomationDef(mk({ ref: 'now', offsetMinutes: '7' })), false, '偏移必须是数字')
})

test('值表达式：数四则（单价×数量）、文本拼接，类型不合在预检抛错', () => {
  const priceDef = mkPropDef('单价', 'number')
  const qtyDef = mkPropDef('数量', 'number')
  const totalDef = mkPropDef('总价', 'number')
  const nameDef = mkPropDef('名称', 'text')
  const greetDef = mkPropDef('招呼', 'text')
  const target = mkBlock('目标块', { props: { [priceDef.id]: 2.5, [qtyDef.id]: 4, [nameDef.id]: '小明' } })
  const { kb } = fixture([priceDef, qtyDef, totalDef, nameDef, greetDef, target])
  const steps: AutomationStep[] = [
    {
      cmd: 'core.props/set-value',
      args: {
        propId: totalDef.id,
        value: { op: '*', left: { from: 'prop', prop: priceDef.id }, right: { from: 'prop', prop: qtyDef.id } },
      },
    },
    {
      cmd: 'core.props/set-value',
      args: {
        propId: greetDef.id,
        value: { op: '+', left: { from: 'prop', prop: nameDef.id }, right: { from: 'lit', value: '！' } },
      },
    },
  ]
  runAutomationSteps(kb, target.id, steps)
  const after = kb.get(target.id)
  assert.equal(after?.props?.[totalDef.id], 10, '属性×属性：两个来源相乘')
  assert.equal(after?.props?.[greetDef.id], '小明！', '文本只能拼接（+），与数值运算同一份表达式形状')

  const bad: AutomationStep[] = [
    {
      cmd: 'core.props/set-value',
      args: {
        propId: totalDef.id,
        value: { op: '*', left: { from: 'prop', prop: nameDef.id }, right: { from: 'lit', value: 2 } },
      },
    },
  ]
  assert.throws(() => runAutomationSteps(kb, target.id, bad), /cannot apply "\*"/, '文本×数字在预检就拦，不写半截')
})

test('值表达式：时刻差=工期（按 unit 出数）、开始+工时属性=新时刻', () => {
  const startDef = mkPropDef('开始时间', 'date', { _format: 'datetime' })
  const endDef = mkPropDef('结束时间', 'date', { _format: 'datetime' })
  const daysDef = mkPropDef('工期', 'number')
  const hoursDef = mkPropDef('工时（天）', 'number')
  const target = mkBlock('目标块', {
    props: {
      [startDef.id]: '2026-10-05T09:00',
      [endDef.id]: '2026-10-08T09:00',
      [hoursDef.id]: 2,
    },
  })
  const { kb } = fixture([startDef, endDef, daysDef, hoursDef, target])
  const steps: AutomationStep[] = [
    {
      cmd: 'core.props/set-value',
      args: {
        propId: daysDef.id,
        value: { op: '-', left: { from: 'prop', prop: endDef.id }, right: { from: 'prop', prop: startDef.id }, unit: 'day' },
      },
    },
    {
      cmd: 'core.props/set-value',
      args: {
        propId: endDef.id,
        value: { op: '+', left: { from: 'prop', prop: startDef.id }, right: { from: 'prop', prop: hoursDef.id }, unit: 'day' },
      },
    },
  ]
  runAutomationSteps(kb, target.id, steps)
  const after = kb.get(target.id)
  assert.equal(after?.props?.[daysDef.id], 3, '时刻−时刻=时长，按 unit=day 输出工期天数')
  assert.equal(after?.props?.[endDef.id], '2026-10-07T09:00', '开始 + 工时属性（2 天）= 新时刻；抄的是快照里的开始时间')
})

test('值表达式形状：canonical 把旧 offset 形状归一成表达式，坏运算与超深嵌套拒绝', () => {
  const def: AutomationDef = {
    enabled: true,
    triggers: ['manual'],
    branches: [{
      steps: [{
        cmd: 'core.props/set-value',
        args: { propId: 'p', value: { ref: 'now', offsetMinutes: -1440 } },
      }],
    }],
  }
  const canon = canonicalAutomation(def)
  assert.deepEqual(
    canon.branches[0]!.steps[0]!.args.value,
    { op: '-', left: { from: 'now' }, right: { from: 'lit', value: 1440 }, unit: 'minute' },
    '写回只留新形状：位移变 op−lit',
  )
  const badOp = { ...def, branches: [{ steps: [{ cmd: 'core.props/set-value', args: { propId: 'p', value: { op: '%', left: { from: 'now' }, right: { from: 'lit', value: 1 } } } }] }] }
  assert.equal(isAutomationDef(badOp), false, '未知运算读不出定义')
  let deep: unknown = { from: 'lit', value: 1 }
  for (let i = 0; i < 10; i++) deep = { op: '+', left: deep, right: { from: 'lit', value: 1 } }
  const tooDeep = { ...def, branches: [{ steps: [{ cmd: 'core.props/set-value', args: { propId: 'p', value: deep } }] }] }
  assert.equal(isAutomationDef(tooDeep), false, '超深嵌套是病态数据，形状闸拒绝')
})

test('类型表：日期不能相加、时刻减时刻是时长、数与时长可互算，文本只有拼接', () => {
  assert.equal(opResultKind('+', 'moment', 'moment'), null, '时刻+时刻没有意义，当场判死')
  assert.equal(opResultKind('-', 'moment', 'moment'), 'duration', '时刻−时刻=时长（工期）')
  assert.equal(opResultKind('+', 'moment', 'num'), 'moment', '时刻+数=时刻（数按 unit 读成时长）')
  assert.equal(opResultKind('+', 'duration', 'num'), 'duration', '时长+数同理，不许漏')
  assert.equal(opResultKind('-', 'num', 'moment'), null, '数−时刻没有读法')
  assert.equal(opResultKind('*', 'moment', 'num'), null, '时刻不能乘')
  assert.equal(opResultKind('+', 'str', 'str'), 'str', '文本只有拼接')
  assert.equal(opResultKind('-', 'str', 'str'), null)
  assert.equal(opResultKind('+', 'bool', 'num'), null, '布尔不参与运算')
  assert.equal(foldAccepts('moment', 'date'), true)
  assert.equal(foldAccepts('duration', 'date'), false, '时长落不进日期目标')
  assert.equal(foldAccepts('num', 'text'), false, '数落不进文本目标（编辑面靠这张表先拦）')
  assert.equal(foldAccepts('str', 'select'), false, '自由文本落不进标识格——拼出来的串不是选项 id')
  assert.equal(foldAccepts('id', 'select'), true, '标识只能整份拷进同类格')
  assert.equal(foldAccepts('id', 'text'), false, '标识不许落进文本格当内容（会显示成一串 hex）')
  assert.equal(opResultKind('+', 'id', 'id'), null, '标识不能拼接')
  assert.equal(calcAvailable('date'), true)
  assert.equal(calcAvailable('number'), true)
  assert.equal(calcAvailable('text'), true)
  assert.equal(calcAvailable('select'), false, '选择格没有能算的东西：只有整体拷贝')
  assert.equal(calcAvailable('ref'), false)
  assert.equal(calcAvailable('asset'), false)
  assert.equal(calcAvailable('checkbox'), false, '布尔不参与运算，计算行不出现')
})

test('值表达式：多值源头没有标量读法（整步跳过，不拼垃圾串）；标识拷贝不进文本格在预检拦', () => {
  const manyDef = mkPropDef('来源多值', 'text', { _cardinality: 'many' })
  const textDef = mkPropDef('目标文本', 'text')
  const dstDef = mkPropDef('承接文本', 'text')
  const selDef = mkPropDef('目标选择', 'select')
  const target = mkBlock('目标块', { props: { [manyDef.id]: ['a', 'b'], [textDef.id]: '你好' } })
  const { kb } = fixture([manyDef, textDef, dstDef, selDef, target])
  const copyMany: AutomationStep[] = [
    { cmd: 'core.props/set-value', args: { propId: dstDef.id, value: { from: 'prop', prop: manyDef.id } } },
  ]
  runAutomationSteps(kb, target.id, copyMany)
  assert.equal(kb.get(target.id)?.props?.[dstDef.id], undefined, '多值源头整步跳过，目标格不动')

  const textToSelect: AutomationStep[] = [
    {
      cmd: 'core.props/set-value',
      args: {
        propId: selDef.id,
        value: { op: '+', left: { from: 'prop', prop: textDef.id }, right: { from: 'lit', value: '！' } },
      },
    },
  ]
  assert.throws(() => runAutomationSteps(kb, target.id, textToSelect), /does not fold/, '拼出的文本进不了选择格，预检先拦')
})

test('值表达式：时长再加数按 unit 累加（（结束−开始）+2天=5天）', () => {
  const startDef = mkPropDef('开始时间', 'date', { _format: 'datetime' })
  const endDef = mkPropDef('结束时间', 'date', { _format: 'datetime' })
  const totalDef = mkPropDef('总工期', 'number')
  const target = mkBlock('目标块', { props: { [startDef.id]: '2026-10-05T09:00', [endDef.id]: '2026-10-08T09:00' } })
  const { kb } = fixture([startDef, endDef, totalDef, target])
  const steps: AutomationStep[] = [{
    cmd: 'core.props/set-value',
    args: {
      propId: totalDef.id,
      value: {
        op: '+',
        left: { op: '-', left: { from: 'prop', prop: endDef.id }, right: { from: 'prop', prop: startDef.id }, unit: 'day' },
        right: { from: 'lit', value: 2 },
        unit: 'day',
      },
    },
  }]
  runAutomationSteps(kb, target.id, steps)
  assert.equal(kb.get(target.id)?.props?.[totalDef.id], 5, '嵌套表达式：时长+数（按天）再折成数字')
})

test('闭集：投影命令（automation/<id>）与未知命令都不是可引用的步骤', () => {
  assert.ok(STEP_COMMANDS.includes('core.tree/insert-template'))
  assert.ok(!STEP_COMMANDS.includes('core.tree/insert-child'), '插入子块已退场：统一走在目标下插入模板')
  assert.ok(STEP_COMMANDS.includes('core.editor/insert-text'), '文本动作是能力注册表里的步骤')
  assert.ok(!STEP_COMMANDS.some((c) => c.startsWith('automation/')), '投影命令不打准入标记，天然防递归')
  const target = mkBlock('目标块')
  const { kb } = fixture([target])
  const steps: AutomationStep[] = [{ cmd: 'automation/some-rule', args: {} }]
  assert.throws(() => runAutomationSteps(kb, target.id, steps), /not a step-capable command/)
})

test('remove-tag：只摘归属；正文里的 `#名` 是提及，不动（同一笔 tx）', () => {
  const tag = mkBlock('待办')
  tag.props = { _aliases: ['待办'], _lists: ['tag'] }
  const target = mkBlock('被标块的正文')
  target.content = [...textRuns('做完这件事 '), { id: 'ref-1', t: 'ref', to: tag.id, flavor: 'tag' }]
  target.props = { _tags: [tag.id] }
  const { kb } = fixture([tag, target])

  const steps: AutomationStep[] = [{ cmd: 'core.tags/remove', args: { tagId: tag.id } }]
  const r = runAutomationSteps(kb, target.id, steps)
  assert.ok(r)
  const after = kb.get(target.id)!
  assert.equal(after.props?._tags, undefined, '归属摘掉（属性袋不留空壳）')
  assert.equal(after.content.some((x) => 'to' in x && x.to === tag.id), true, '正文里的 `#名` 是提及，留着不动')
})

test('insert-template 与 move：在目标下插模板建子块、移动受「不能进自己子树」约束', () => {
  const parent = mkBlock('收集箱')
  const stray = mkBlock('走失的块')
  const { kb } = fixture([parent, stray])

  const steps: AutomationStep[] = [
    { cmd: 'core.tree/insert-template', args: { text: '按模板建的一行' } },
    { cmd: 'core.tree/move', args: { blockId: stray.id, parentId: parent.id, position: 0 } },
  ]
  const r = runAutomationSteps(kb, parent.id, steps)
  assert.ok(r)
  const after = kb.get(parent.id)!
  assert.equal(after.children.length, 2, '建了一个子块，stray 也搬了进来')
  assert.equal(after.children[0]!.id, stray.id, 'position 0：stray 在最前')
  assert.deepEqual(after.children[1]!.content.map((x) => ('v' in x ? x.v : '')), ['按模板建的一行'], '建子块是模板文本')
})

/* ------------------------------------------------------------ 投影 */

function projFixture(): { kb: MemoryKb; target: Block; rules: Record<string, Block> } {
  const target = mkBlock('目标块')
  const ok = mkAutomationBlock({ name: '可运行', def: MANUAL_DEF })
  const disabled = mkAutomationBlock({
    name: '停用',
    def: { ...MANUAL_DEF, enabled: false },
  })
  const eventOnly = mkAutomationBlock({
    name: '事件规则',
    def: { ...MANUAL_DEF, triggers: [{ on: 'entered', query: { prop: { id: 'p1', eq: 'x' } } }] },
  })
  const noSteps = mkAutomationBlock({ name: '空步骤', def: { ...MANUAL_DEF, branches: [{ steps: [] }] } })
  const broken = mkBlock('坏规则')
  broken.props = { _automation: { enabled: true, triggers: ['manual'], branches: [{ steps: [{ args: {} }] }] } }
  const { kb } = fixture([target, ok, disabled, eventOnly, noSteps, broken])
  return { kb, target, rules: { ok, disabled, eventOnly, noSteps, broken } }
}

test('投影：事件-only 不列；停用灰掉并说明；可运行的标记 runnable；空步骤与坏形状灰掉并给原因', () => {
  const { kb, target } = projFixture()
  const rows = projectManualAutomations(kb, target.id)
  const byTitle = new Map(rows.map((r) => [r.title, r]))
  assert.equal(byTitle.get('停用')?.runnable, false, '停用不隐藏——灰掉并说明（发现性靠它；新建的自动化默认停用）')
  assert.equal(byTitle.get('停用')?.reason, 'disabled')
  assert.equal(rows.some((r) => r.title === '事件规则'), false, '事件-only 不列（面板里没有可做的动作）')
  assert.equal(byTitle.get('可运行')?.runnable, true)
  assert.equal(byTitle.get('空步骤')?.runnable, false)
  assert.equal(byTitle.get('空步骤')?.reason, 'noSteps')
  assert.equal(byTitle.get('坏规则')?.runnable, false, '坏形状不静默消失——灰掉并可跳转')
  assert.equal(byTitle.get('坏规则')?.reason, 'broken')
  assert.ok(rows.every((r) => r.id.startsWith('automation/')), '投影命令 id 统一前缀')
})

test('投影：目标不满足条件 ⇒ 灰掉并说明；目标缺位 ⇒ 灰掉而不是隐藏', () => {
  const target = mkBlock('有正文的块')
  const tagged = mkAutomationBlock({
    name: '只对提到「foo」的块',
    def: { ...MANUAL_DEF, branches: [{ when: { text: 'foo' }, steps: MANUAL_BRANCH.steps }] },
  })
  const { kb } = fixture([target, tagged])
  const noTarget = projectManualAutomations(kb, undefined)
  assert.equal(noTarget[0]?.runnable, false, '没有当前块 ⇒ noTarget（记录面）')
  assert.equal(noTarget[0]?.reason, 'noTarget')
  const greyed = projectManualAutomations(kb, target.id)
  assert.equal(greyed[0]?.runnable, false)
  assert.equal(greyed[0]?.reason, 'whenFailed', '条件不满足：灰掉并说明，不是隐藏')
})

/* ------------------------------------------------------------ 批量运行（补收存量） */

test('批量运行：目标集由「如果」圈定；每块独立失败、互不牵连', () => {
  // 目标两个：U 在页 Pg 之下（搬到 Pg 是合法落点）；T2 是 Pg 的父（把 T2 搬进 Pg＝进自己子树 ⇒ 这块失败）
  const pg = mkBlock('目标页')
  pg.props = { _aliases: ['目标页'], _lists: ['page'] }
  const u = mkBlock('普通子块')
  const t2 = mkBlock('T2 容器')
  t2.children = [pg]
  const numDef = mkPropDef('数量', 'number')
  const rule = mkAutomationBlock({
    name: '批量规则',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [
        {
          when: { any: [{ is: u.id }, { is: t2.id }] },
          steps: [
            { cmd: 'core.props/set-value', args: { propId: numDef.id, value: 42 } },
            { cmd: 'core.tree/move', args: { blockId: { ref: 'target' }, parentId: pg.id } },
          ],
        },
      ],
    },
  })
  const { kb } = fixture([pg, u, t2, numDef, rule])

  const toasts: string[] = []
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text) => toasts.push(text),
    proposeAiRecipe: () => assert.fail('固定步骤不应触发 AI 提案'),
  })
  const r = cmd.runAutomationBatch(rule.id)
  assert.ok(r)
  assert.deepEqual(r, { ok: 1, failed: 1 }, 'U 成功；T2 搬进自己的子树 ⇒ 这块独立失败')
  assert.equal(kb.get(u.id)?.props?.[numDef.id], 42, '成功那块的值落上了')
  assert.equal(kb.parentOf(u.id)?.id, pg.id, '成功那块搬到了 Pg 下')
  assert.equal(kb.parentOf(pg.id)?.id, t2.id, '失败那块的结构一个字节没动')
  assert.ok(toasts.some((x) => x.includes('失败')), '汇总说清几块成功几块失败')
})

test('批量运行：没有「如果」就拒跑（没有选择器就是全库）', () => {
  const rule = mkAutomationBlock({
    name: '无条件规则',
    def: { enabled: true, triggers: ['manual'], branches: [{ steps: [{ cmd: 'core.tree/insert-template', args: { text: 'x' } }] }] },
  })
  const plain = mkBlock('随便一块')
  const { kb } = fixture([rule, plain])
  const toasts: string[] = []
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text) => toasts.push(text),
    proposeAiRecipe: () => assert.fail('无条件拒跑时不应触发 AI 提案'),
  })
  const r = cmd.runAutomationBatch(rule.id)
  assert.equal(r, null, '无条件 ⇒ 拒跑')
  assert.equal(kb.children(plain.id).length, 0, '什么都没写')
  assert.ok(toasts.some((x) => x.includes('条件')), '拒绝说清为什么')
})

test('批量运行：显式 targetIds（选择器算好的全库目标集）只跑这一批，不再按内存现查', () => {
  const num = mkPropDef('数', 'number')
  const a = mkBlock('A')
  const b = mkBlock('B')
  const rule = mkAutomationBlock({
    name: '显式目标规则',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [
        { when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: num.id, value: 1 } }] },
        { steps: [{ cmd: 'core.props/set-value', args: { propId: num.id, value: 9 } }] },
      ],
    },
  })
  const { kb } = fixture([num, a, b, rule])
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: () => {},
    proposeAiRecipe: () => assert.fail('显式目标的固定步骤不应触发 AI 提案'),
  })
  // 只点名 A：B 也在内存里且能命中兜底，但不在目标集里就不该被写
  assert.deepEqual(cmd.runAutomationBatch(rule.id, [a.id]), { ok: 1, failed: 0 })
  assert.equal(kb.get(a.id)?.props?.[num.id], 1, 'A 按第一条命中的分支跑')
  assert.equal(kb.get(b.id)?.props?.[num.id], undefined, 'B 不在目标集 ⇒ 不写')
})

/* ------------------------------------------------------------ 事件引擎（执行序④） */

import { createAutomationEngine } from '../src/core/automation/engine.ts'
import { mentionsContentAtoms } from '../src/core/automation/automation.ts'

function engineFixture(blocks: Block[], today = '2026-12-13'): { kb: MemoryKb; store: BlockStore; engine: ReturnType<typeof createAutomationEngine>; events: { ruleId: string; targetId: string; error: unknown }[] } {
  const { kb, store } = fixture(blocks)
  const events: { ruleId: string; targetId: string; error: unknown }[] = []
  const engine = createAutomationEngine({
    kb,
    lookup: kb,
    today: () => today,
    // 固定墙钟：模板里的 {{now}}／{{today}} 也走同一个基准，否则日历一翻就红
    now: () => Date.parse(`${today}T12:00:00`),
    onError: (info) => events.push(info),
  })
  kb.setReactor((ctx) => engine.react(ctx))
  return { kb, store, engine, events }
}

test('事件①：属性触发器——值真变才跑，规则写入并入同一笔事务（一次撤销）', () => {
  const state = mkPropDef('状态', 'select')
  state.props = { ...state.props, _choices: [{ id: 'c-done', label: '完成' }, { id: 'c-doing', label: '进行中' }] }
  const doneTag = mkBlock('已归档')
  doneTag.props = { _aliases: ['已归档'], _lists: ['tag'] }
  const target = mkBlock('一块任务')
  const rule = mkAutomationBlock({
    name: '状态变完成就归档',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: state.id, eq: 'c-done' } } }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: doneTag.id } }] }],
    },
  })
  const { kb } = engineFixture([state, doneTag, target, rule])

  // 写成「进行中」：不是 to ⇒ 不跑
  kb.tx((tx) => tx.setProp(target.id, state.id, 'c-doing'))
  assert.equal(hasTag(kb.get(target.id)!, doneTag.id), false)

  // 写同一个值：值没真变不算变化 ⇒ 不跑
  kb.tx((tx) => tx.setProp(target.id, state.id, 'c-doing'))
  assert.equal(hasTag(kb.get(target.id)!, doneTag.id), false)

  // 写成「完成」：同一笔事务里规则把标签写上（引擎的反应与用户的写同批 op）
  const r = kb.tx((tx) => tx.setProp(target.id, state.id, 'c-done'))
  assert.equal(hasTag(kb.get(target.id)!, doneTag.id), true, '反应并入触发事务')
  const tagOps = r.ops.filter((o) => o.e === 'prop' && (o as { name?: string }).name === '_tags')
  assert.equal(tagOps.length, 1, '规则的写与用户的写在同一批 op 里（同一次撤销）')
})

test('来源轴：机器写入（core.api 直写）不触发规则，用户事务照常', () => {
  const state = mkPropDef('状态', 'select')
  state.props = { ...state.props, _choices: [{ id: 'c-done', label: '完成' }] }
  const doneTag = mkBlock('已归档')
  doneTag.props = { _aliases: ['已归档'], _lists: ['tag'] }
  const machineTarget = mkBlock('机器写入目标')
  const userTarget = mkBlock('用户写入目标')
  const rule = mkAutomationBlock({
    name: '状态变完成就归档',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: state.id, eq: 'c-done' } } }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: doneTag.id } }] }],
    },
  })
  const { kb } = engineFixture([state, doneTag, machineTarget, userTarget, rule])

  const machine = kb.tx((tx) => tx.setProp(machineTarget.id, state.id, 'c-done'), { origin: 'machine' })
  assert.ok(machine.ops.length > 0, '机器写入照常产 op')
  assert.equal(hasTag(kb.get(machineTarget.id)!, doneTag.id), false, '机器写入只落数据，不触发规则')

  kb.tx((tx) => tx.setProp(userTarget.id, state.id, 'c-done'))
  assert.equal(hasTag(kb.get(userTarget.id)!, doneTag.id), true, '缺省来源（用户）照常触发')
})

test('事件 recipe：分支级 AI 与步骤各走各的；AI 分支不跑自己的步骤', () => {
  const state = mkPropDef('状态', 'select')
  state.props = { ...state.props, _choices: [{ id: 'done', label: '完成' }] }
  const flag = mkPropDef('标记', 'select')
  flag.props = { ...flag.props, _choices: [{ id: 'yes', label: '是' }] }
  const recipeTag = mkBlock('RecipeTag')
  recipeTag.props = { _aliases: ['RecipeTag'], _lists: ['tag'] }
  const normalTag = mkBlock('NormalTag')
  normalTag.props = { _aliases: ['NormalTag'], _lists: ['tag'] }

  const targetA = mkBlock('目标A')
  const targetB = mkBlock('目标B')
  const targetC = mkBlock('目标C')
  const recipeRule = mkAutomationBlock({
    name: 'AI recipe rule',
    def: {
      enabled: true,
      triggers: [
        { on: 'entered', query: { prop: { id: state.id, eq: 'done' } } },
        { on: 'entered', query: { prop: { id: flag.id, eq: 'yes' } } },
      ],
      branches: [
        // 条件命中 ⇒ 这一支交给配方；不命中 ⇒ 落到兜底的确定性步骤
        { when: { prop: { id: state.id, eq: 'done' } }, steps: [], recipeId: 'recipe-ai-1' },
        { steps: [{ cmd: 'core.tags/add', args: { tagId: recipeTag.id } }] },
      ],
    },
  })
  const normalRule = mkAutomationBlock({
    name: 'normal rule',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: state.id, eq: 'done' } } }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: normalTag.id } }] }],
    },
  })

  const hits: { ruleId: string; recipeId: string; targetIds: string[] }[] = []
  const { kb } = fixture([state, flag, recipeTag, normalTag, targetA, targetB, targetC, recipeRule, normalRule])
  const engine = createAutomationEngine({ kb, lookup: kb, onAiRecipeHit: (hit) => hits.push(hit) })
  kb.setReactor((ctx) => engine.react(ctx))

  kb.tx((tx) => {
    tx.setProp(targetA.id, state.id, 'done')
    tx.setProp(targetA.id, flag.id, 'yes')
    tx.setProp(targetB.id, state.id, 'done')
    tx.setProp(targetC.id, flag.id, 'yes')
  })

  assert.deepEqual(hits, [
    { ruleId: recipeRule.id, recipeId: 'recipe-ai-1', targetIds: [targetA.id, targetB.id] },
  ], 'AI 分支按配方各发一次通知，目标去重且保持 touched 序')
  assert.equal(hasTag(kb.get(targetA.id)!, recipeTag.id), false, 'AI 分支不跑步骤')
  assert.equal(hasTag(kb.get(targetB.id)!, recipeTag.id), false)
  assert.equal(hasTag(kb.get(targetC.id)!, recipeTag.id), true, '命中兜底分支的目标照跑确定性步骤')
  assert.equal(hasTag(kb.get(targetA.id)!, normalTag.id), true, '普通规则照跑')
  assert.equal(hasTag(kb.get(targetB.id)!, normalTag.id), true)
  assert.equal(hasTag(kb.get(targetC.id)!, normalTag.id), false)
})

test('事件②：child.added——A 之下新建子块自动打标；重放与撤销路径不触发', () => {
  const aiTag = mkBlock('AI')
  aiTag.props = { _aliases: ['AI'], _lists: ['tag'] }
  const parentA = mkBlock('块A')
  const rule = mkAutomationBlock({
    name: 'A 下新建就打 AI',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { up: { is: parentA.id } }, birth: true }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: aiTag.id } }] }],
    },
  })
  const { kb } = engineFixture([aiTag, parentA, rule])

  const fresh = mkBlock('新子块')
  kb.tx((tx) => tx.insert(fresh, parentA.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(kb.get(fresh.id)!, aiTag.id), true, '新块在同一笔事务里被打上标签')
  // genesis 完整：新块的落点账与标签账在同一批 op 里（重放端能重建出同样的块）
  const inserted = kb.tx((tx) => tx.insert(mkBlock('另一个'), parentA.id, Number.MAX_SAFE_INTEGER))
  const genesis = inserted.ops.find((o) => o.e === 'block' && (o as { op?: string }).op === 'upsert')
  assert.ok(genesis, '新子块的 genesis 有账')
  assert.ok(
    inserted.ops.some((o) => o.e === 'prop' && (o as { name?: string }).name === '_tags'),
    '标签的账在同一批 op 里（落库可重放）',
  )

  // 挂到别的父块下：不触发
  const elsewhere = mkBlock('别的页')
  elsewhere.props = { _lists: ['page'] }
  kb.tx((tx) => tx.insert(elsewhere, null, 0))
  const stray = kb.tx((tx) => tx.insert(mkBlock('别处的新块'), elsewhere.id, Number.MAX_SAFE_INTEGER))
  assert.equal(
    stray.ops.some((o) => o.e === 'prop' && (o as { name?: string }).name === '_tags'),
    false,
    '别的父块之下不触发（没有标签账）',
  )
})

test('事件②补：directOnly——孙块上不开火，直接子位照常；缺省仍含孙块', () => {
  const aiTag = mkBlock('AI')
  aiTag.props = { _aliases: ['AI'], _lists: ['tag'] }
  const parentA = mkBlock('块A')
  const childB = mkBlock('子块B')
  parentA.children.push(childB)
  const steps = [{ cmd: 'core.tags/add', args: { tagId: aiTag.id } }]
  const wideRule = mkAutomationBlock({
    name: 'A 之下打标',
    def: { enabled: true, triggers: [{ on: 'entered', query: { up: { is: parentA.id } }, birth: true }], branches: [{ steps }] },
  })
  const narrowRule = mkAutomationBlock({
    name: 'A 的直接子块打标',
    def: { enabled: true, triggers: [{ on: 'entered', query: { up: { is: parentA.id } }, birth: true, directOnly: true }], branches: [{ steps }] },
  })

  const { kb: wide } = engineFixture([aiTag, parentA, wideRule])
  const noteWide = mkBlock('备注C')
  wide.tx((tx) => tx.insert(noteWide, childB.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(wide.get(noteWide.id)!, aiTag.id), true, '缺省含孙块：容纳链上 A 命中（现有行为不翻）')

  const { kb: narrow } = engineFixture([aiTag, parentA, narrowRule])
  const noteNarrow = mkBlock('备注C')
  narrow.tx((tx) => tx.insert(noteNarrow, childB.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(narrow.get(noteNarrow.id)!, aiTag.id), false, 'directOnly：链首是 B 不是 A ⇒ 不开火')
  const task = mkBlock('任务D')
  narrow.tx((tx) => tx.insert(task, parentA.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(narrow.get(task.id)!, aiTag.id), true, '直接子位照常开火')
})

test('事件③：规则失败不牵连用户的写（reactor 不许抛）', () => {
  const numDef = mkPropDef('数量', 'number')
  const target = mkBlock('目标')
  // 步骤的值形状非法：预检拦住 ⇒ 这条反应跳过，用户的写照常提交
  const rule = mkAutomationBlock({
    name: '会失败的规则',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: numDef.id, exists: true } } }],
      branches: [{ steps: [{ cmd: 'core.props/set-value', args: { propId: numDef.id, value: '不是数字' } }] }],
    },
  })
  const { kb, events } = engineFixture([numDef, target, rule])

  const r = kb.tx((tx) => tx.setProp(target.id, numDef.id, 7))
  assert.equal(kb.get(target.id)?.props?.[numDef.id], 7, '用户的写提交了')
  assert.ok(r.ops.length > 0, '事务成功出口')
  assert.equal(events.length, 1, '失败落到 onError（落日志）')
})

test('事件保存点：失败规则整条回滚，后续规则仍运行且正常移动可撤销', () => {
  const trigger = mkPropDef('触发', 'number')
  const amount = mkPropDef('金额', 'number')
  const target = mkBlock('触发目标')
  const a = mkBlock('A')
  const b = mkBlock('B')
  b.content = textRuns('B 原文')
  b.props = { [amount.id]: 7 }
  const stableChild = mkBlock('B 原有子块')
  b.children.push(stableChild)
  const moved = mkBlock('正常移动块')
  const parent = mkBlock('正常目标父块')
  const broken = mkAutomationBlock({
    name: '两步移动后失败',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: trigger.id, exists: true } } }],
      branches: [{ steps: [
        { cmd: 'core.tree/move', args: { blockId: a.id, parentId: b.id } },
        { cmd: 'core.props/set-value', args: { blockId: b.id, propId: amount.id, value: 42 } },
        { cmd: 'core.tree/move', args: { blockId: b.id, parentId: a.id } },
      ] }],
    },
  })
  const healthy = mkAutomationBlock({
    name: '后续正常移动',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: trigger.id, exists: true } } }],
      branches: [{ steps: [{ cmd: 'core.tree/move', args: { blockId: moved.id, parentId: parent.id } }] }],
    },
  })
  const { kb, store, events } = engineFixture([trigger, amount, target, a, b, moved, parent, broken, healthy])
  const oldOrd = new Map([a, b, stableChild].map((block) => [block.id, block.ord]))

  const r = kb.tx((tx) => tx.setProp(target.id, trigger.id, 1))
  assert.equal(kb.get(target.id)?.props?.[trigger.id], 1, '用户属性写入照常提交')
  assert.ok(store.blocks.includes(a) && store.blocks.includes(b), '失败规则的首步移动回滚，A/B 都仍为根')
  assert.equal(b.children.length, 1)
  assert.equal(b.children[0], stableChild, '失败规则不会把已脱离的 A 复挂进 B，原有子块身份不变')
  assert.equal(b.props?.[amount.id], 7, '失败规则恢复父块属性')
  assert.equal(plainText(b.content), 'B 原文', '失败规则恢复父块正文')
  for (const block of [a, b, stableChild]) assert.equal(block.ord, oldOrd.get(block.id), `${block.content} 的 ord 恢复`)
  assert.ok(parent.children.includes(moved), '失败规则之后的独立规则仍执行成功')
  assert.equal(store.index.parentOfAll.get(a.id) ?? null, null, '索引不保留失败规则的 A 落点')
  assert.equal(store.index.parentOfAll.get(b.id) ?? null, null, '索引不保留失败规则的 B 落点')
  assert.equal(store.index.parentOfAll.get(moved.id), parent.id, '后续规则的有效落点进入索引')
  assert.equal(events.length, 1, '坏规则只记录一次失败')
  assert.equal(events[0]?.ruleId, broken.id)
  assert.equal(r.ops.some((op) => op.e === 'block' && op.id === a.id), false, '失败规则不产生 A 的位置 op')
  assert.equal(r.ops.some((op) => op.e === 'block' && op.id === b.id), false, '失败规则不产生 B 的位置 op')
  assert.equal(r.ops.some((op) => op.e === 'block' && op.id === moved.id), true, '健康规则的移动进入同一批 op')

  store.record(r.undo, null, 'other', 2000)
  assert.ok(store.undo('test', null))
  assert.equal(kb.get(target.id)?.props?.[trigger.id], undefined, '一次撤销退回用户属性写')
  assert.ok(store.blocks.includes(moved), '一次撤销退回健康规则的移动')
  assert.equal(parent.children.includes(moved), false)
  assert.ok(store.blocks.includes(a) && store.blocks.includes(b), '撤销期间失败规则仍没有留下移动')
  assert.equal(b.children.length, 1)
  assert.equal(b.children[0], stableChild, '撤销保留 B 原有子块对象身份')
  assert.equal(b.props?.[amount.id], 7)
  assert.equal(plainText(b.content), 'B 原文')
  for (const block of [a, b, stableChild]) assert.equal(block.ord, oldOrd.get(block.id))
  assert.equal(store.index.parentOfAll.get(moved.id) ?? null, null, '撤销同步恢复健康规则移动的索引')
})

test('事件保存点：多目标保存点只快照各自触及块，不重拷累计 touched 集', (t) => {
  const trigger = mkPropDef('批量触发', 'number')
  const parent = mkBlock('批量目标父块')
  let serializedProps = 0
  const targets = Array.from({ length: 48 }, (_, i) => {
    return mkBlock(`批量目标${i}`)
  })
  const values = targets.map(() => ({ toJSON: () => { serializedProps++; return 1 } }))
  const rule = mkAutomationBlock({
    name: '每个命中目标移入父块',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: trigger.id, exists: true } } }],
      branches: [{ steps: [{ cmd: 'core.tree/move', args: { blockId: { ref: 'target' }, parentId: parent.id } }] }],
    },
  })
  const { kb } = engineFixture([trigger, parent, ...targets, rule])

  kb.tx((tx) => {
    targets.forEach((target, i) => tx.setProp(target.id, trigger.id, values[i]))
  })

  assert.equal(parent.children.length, targets.length, '每个命中目标都由它自己的规则步骤移动')
  assert.ok(serializedProps <= targets.length * 8, `按修改块线性快照（实际 ${serializedProps} 次，目标 ${targets.length}）`)
  t.diagnostic(`序列化探针 ${serializedProps} 次 / ${targets.length} 目标；线性上限 ${targets.length * 8}`)
})

test('事件保存点：同块重复写后失败只回滚规则；一次撤销重做往返不重触发', () => {
  const trigger = mkPropDef('触发', 'number')
  const amount = mkPropDef('金额', 'number')
  const target = mkBlock('B', { props: { [amount.id]: 7 } })
  const a = mkBlock('A')
  const broken = mkAutomationBlock({
    name: '同块重复写后自环失败',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: trigger.id, exists: true } } }],
      branches: [{ steps: [
        { cmd: 'core.props/set-value', args: { blockId: target.id, propId: amount.id, value: 10 } },
        { cmd: 'core.props/set-value', args: { blockId: target.id, propId: amount.id, value: 20 } },
        { cmd: 'core.tree/move', args: { blockId: a.id, parentId: target.id } },
        { cmd: 'core.tree/move', args: { blockId: target.id, parentId: a.id } },
      ] }],
    },
  })
  const healthy = mkAutomationBlock({
    name: '失败后续规则插入一次',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: trigger.id, exists: true } } }],
      branches: [{ steps: [{ cmd: 'core.tree/insert-template', args: { text: '后续规则' } }] }],
    },
  })
  const { kb, store, events } = engineFixture([trigger, amount, target, a, broken, healthy])

  const r = kb.tx((tx) => tx.setProp(target.id, trigger.id, 1))
  assert.equal(kb.get(target.id)?.props?.[trigger.id], 1, '唯一用户事务的触发写保留')
  assert.equal(kb.get(target.id)?.props?.[amount.id], 7, '同块两次中间写均随失败规则回滚')
  assert.equal(target.children.length, 1, '后续健康规则只插入一次')
  const childId = target.children[0]!.id
  assert.equal(plainText(target.children[0]!.content), '后续规则')
  assert.ok(store.blocks.includes(a), '失败规则未留下 A→B')
  assert.equal(events.length, 1, '坏规则只报告一次')
  assert.equal(r.ops.filter((op) => op.e === 'prop' && op.block === target.id && op.name === amount.id).length, 0)
  assert.equal(r.ops.some((op) => op.e === 'block' && op.id === a.id), false)
  assert.equal(r.ops.filter((op) => op.e === 'prop' && op.block === target.id && op.name === trigger.id).length, 1)

  store.record(r.undo, null, 'other', 2000)
  assert.ok(store.undo('test', null))
  assert.equal(kb.get(target.id)?.props?.[trigger.id], undefined)
  assert.equal(target.children.length, 0)
  assert.ok(store.redo('test', null))
  assert.equal(kb.get(target.id)?.props?.[trigger.id], 1)
  assert.equal(target.children.length, 1)
  assert.equal(target.children[0]!.id, childId, 'redo 重放原子账，不再运行插入规则')
  assert.ok(store.undo('test', null))
  assert.equal(kb.get(target.id)?.props?.[trigger.id], undefined)
  assert.equal(target.children.length, 0)
  assert.equal(events.length, 1, 'undo→redo→undo 不再次运行事件规则')
})

test('事件④：停用的规则不跑；条件不满足不跑；条件按刚写完的状态算', () => {
  const flag = mkPropDef('开关', 'checkbox')
  const tag = mkBlock('有标记')
  tag.props = { _aliases: ['有标记'], _lists: ['tag'] }
  const disabled = mkAutomationBlock({
    name: '停用规则',
    def: { enabled: false, triggers: [{ on: 'entered', query: { prop: { id: flag.id, exists: true } } }], branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: tag.id } }] }] },
  })
  const withWhen = mkAutomationBlock({
    name: '只对有正文的',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { prop: { id: flag.id, exists: true } } }],
      branches: [{ when: { text: '有正文' }, steps: [{ cmd: 'core.tags/add', args: { tagId: tag.id } }] }],
    },
  })
  // 两套独立夹具（块对象不可共享：内存库原地改，共享会让两个库互相同步）
  // ⚠️ 目标正文里不能出现「有正文」这个子串——text 条件是子串匹配
  const noWhenTarget = mkBlock('普通块')
  const { kb } = engineFixture([flag, tag, noWhenTarget, disabled, withWhen])
  kb.tx((tx) => tx.setProp(noWhenTarget.id, flag.id, true))
  assert.equal(hasTag(kb.get(noWhenTarget.id)!, tag.id), false, '停用与条件不满足都不跑')

  const withWhenTarget = mkBlock('有正文的任务')
  withWhenTarget.content = [{ t: 'text', v: '这是一块有正文的块' }] as typeof withWhenTarget.content
  const { kb: kb2 } = engineFixture([flag, tag, withWhenTarget, disabled, withWhen])
  kb2.tx((tx) => tx.setProp(withWhenTarget.id, flag.id, true))
  assert.equal(hasTag(kb2.get(withWhenTarget.id)!, tag.id), true, '条件满足 ⇒ 打标')
})

test('事件⑤：容纳链——引用行默认透明**不穿**，触发器打开 followRefs 才穿', () => {
  const aiTag = mkBlock('AI')
  aiTag.props = { _aliases: ['AI'], _lists: ['tag'] }
  const realParent = mkBlock('真父块')
  const passThrough = mkBlock('')
  // 传递型＝正文只有一枚指向目标块的引用 run
  passThrough.content = [{ id: 'ref-1', t: 'ref', to: realParent.id }] as typeof passThrough.content
  const ruleOff = mkAutomationBlock({
    name: '只看直接父块',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { up: { is: realParent.id } }, birth: true }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: aiTag.id } }] }],
    },
  })
  const { kb } = engineFixture([aiTag, realParent, passThrough, ruleOff])

  const fresh = mkBlock('透过引用进来的子块')
  kb.tx((tx) => tx.insert(fresh, passThrough.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(kb.get(fresh.id)!, aiTag.id), false, '缺省不穿：父块是引用行时，规则不按它指向的目标开火（写路径保守）')

  // 同一个父块条件、另一种走法：链上多一艘引用行 ⇒ 命中
  const { kb: kb2 } = engineFixture([
    aiTag,
    realParent,
    passThrough,
    mkAutomationBlock({
      name: '穿过引用行',
      def: {
        enabled: true,
        triggers: [{ on: 'entered', query: { up: { is: realParent.id } }, birth: true, followRefs: true }],
        branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: aiTag.id } }] }],
      },
    }),
  ])
  const fresh2 = mkBlock('透传进来的子块')
  kb2.tx((tx) => tx.insert(fresh2, passThrough.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(kb2.get(fresh2.id)!, aiTag.id), true, 'followRefs 打开 ⇒ 容纳链穿过引用行命中目标')
})

test('事件⑦：今天及以后的日记出现时——今天与未来提前建的天开火，历史天不回填', () => {
  const tag = mkBlock('日记')
  tag.props = { _aliases: ['日记'], _lists: ['tag'] }
  const rule = mkAutomationBlock({
    name: '今天起出现就打标',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', birth: true, query: { prop: { id: '_date', gte: { rel: { days: 0 } } } } }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: tag.id } }] }],
    },
  })
  const { kb } = engineFixture([tag, rule], '2026-12-13')

  const today = mkJournalBlock('2026-12-13')
  kb.tx((tx) => tx.insert(today, null, kb.roots().length))
  assert.equal(hasTag(kb.get(today.id)!, tag.id), true, '今天的日记诞生 ⇒ 开火')

  const future = mkJournalBlock('2026-12-20')
  kb.tx((tx) => tx.insert(future, null, kb.roots().length))
  assert.equal(hasTag(kb.get(future.id)!, tag.id), true, '未来提前建的日记 ⇒ 开火')

  const past = mkJournalBlock('2026-12-01')
  kb.tx((tx) => tx.insert(past, null, kb.roots().length))
  assert.equal(hasTag(kb.get(past.id)!, tag.id), false, '历史天不回填')
})

test('事件⑦补：今天的日记出现时，把 Markdown 模板插到它之下（无光标步骤）', () => {
  const rule = mkAutomationBlock({
    name: '每日模板',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', birth: true, query: { prop: { id: '_date', eq: { rel: { days: 0 } } } } }],
      branches: [{ steps: [{ cmd: 'core.tree/insert-template', args: { text: '## {{today}} 日记\n- 三件小事' } }] }],
    },
  })
  // 事件触发器＋无光标步骤是合法定义（要光标的步骤才会被形状校验拒）
  assert.equal(isAutomationDef(readAutomation(rule)!), true)
  const { kb, events } = engineFixture([rule], '2026-12-13')
  const day = mkJournalBlock('2026-12-13')
  kb.tx((tx) => tx.insert(day, null, 0))
  assert.deepEqual(events, [], '模板步骤在预检与执行里都不失败')
  const d = kb.get(day.id)!
  assert.equal(plainText(d.content), '', '日期行是只读投影，字不动')
  assert.equal(d.children.length, 1)
  const head = d.children[0]!
  assert.equal(plainText(head.content), '2026-12-13 日记')
  assert.equal(head.props?._style, 'h', '模板里的标题样式跟着块走')
  assert.deepEqual(head.children.map((b) => plainText(b.content)), ['三件小事'])
})

test('在目标下插入模板：手动运行要落 {{cursor}}，不把光标留在原处', () => {
  const day = mkJournalBlock('2026-12-13')
  const { kb } = fixture([day])
  const r = runAutomationSteps(kb, day.id, [
    { cmd: 'core.tree/insert-template', args: { text: '## 议程\n- {{cursor}}待补' } },
  ], { now: TEXT_NOW })
  assert.equal(plainText(kb.get(day.id)!.content), '', '日期行不动')
  const head = kb.get(day.id)!.children[0]!
  const fill = head.children[0]!
  assert.equal(plainText(fill.content), '待补')
  assert.equal(r?.caret?.blockId, fill.id, '光标落在 {{cursor}} 那一块')
  assert.equal(r?.caret?.from, 0)
  assert.equal(plainText(fill.content).includes('cursor'), false, '记号不留在正文里')
})

test('mentionsContentAtoms：内容原子才算错配；{up} 子树说的是祖先，不算', () => {
  assert.equal(mentionsContentAtoms({ text: '呵呵' }), true)
  assert.equal(mentionsContentAtoms({ all: [{ tag: 't1' }, { text: '呵呵' }] }), true)
  assert.equal(mentionsContentAtoms({ up: { all: [{ is: 'a' }, { text: '呵呵' }] } }), false, '祖先有正文，出生即可命中')
  assert.equal(mentionsContentAtoms({ tag: 't1' }), false)
  assert.equal(mentionsContentAtoms({ not: { text: '呵呵' } }), true, 'not 下语义会翻转——仍提示（措辞用「多半」）')
})

test('事件⑥：父块筛选是条件——{tag} 按标签、{is} 按块', () => {
  const aiTag = mkBlock('AI')
  aiTag.props = { _aliases: ['AI'], _lists: ['tag'] }
  const inboxTag = mkBlock('收件箱')
  inboxTag.props = { _aliases: ['收件箱'], _lists: ['tag'] }
  const taggedParent = mkBlock('带收件箱的父块')
  taggedParent.props = { _tags: [inboxTag.id] }
  const plainParent = mkBlock('普通父块')
  const rule = mkAutomationBlock({
    name: '收件箱之子打 AI',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { up: { tag: inboxTag.id } }, birth: true }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: aiTag.id } }] }],
    },
  })
  const { kb } = engineFixture([aiTag, inboxTag, taggedParent, plainParent, rule])

  const hit = mkBlock('命中父块的子块')
  kb.tx((tx) => tx.insert(hit, taggedParent.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(kb.get(hit.id)!, aiTag.id), true, '父块带收件箱标签 ⇒ 触发')

  const miss = mkBlock('普通父块的子块')
  kb.tx((tx) => tx.insert(miss, plainParent.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(kb.get(miss.id)!, aiTag.id), false, '父块不满足条件 ⇒ 不触发')

  // {is} 精确到某块：与 {tag} 同一求值器
  const named = mkBlock('点名父块')
  const rule2 = mkAutomationBlock({
    name: '点名规则',
    def: {
      enabled: true,
      triggers: [{ on: 'entered', query: { up: { is: named.id } }, birth: true }],
      branches: [{ steps: [{ cmd: 'core.tags/add', args: { tagId: aiTag.id } }] }],
    },
  })
  const { kb: kb2 } = engineFixture([aiTag, named, rule2])
  const fresh = mkBlock('点名父块的子块')
  kb2.tx((tx) => tx.insert(fresh, named.id, Number.MAX_SAFE_INTEGER))
  assert.equal(hasTag(kb2.get(fresh.id)!, aiTag.id), true, '{is} 父块照常触发')
})

/* ------------------------------------------------------------ 文本动作 */

const TEXT_STEP: AutomationStep = {
  cmd: 'core.editor/insert-text',
  // 行首 `>` 在 Markdown 里是引文记号：字面大于号要转义——与编辑器里「行首记号」同一门语法
  args: { text: '\\> {{now}} {{selection}} {{clipboard}}' },
}
const TEXT_DEF: AutomationDef = {
  enabled: true,
  triggers: ['manual'],
  branches: [{ steps: [TEXT_STEP] }],
}
const TEXT_NOW = new Date(2026, 11, 13, 9, 5, 7).getTime()

test('文本动作：替换选区，输入包冻结，最终光标随插入推进', () => {
  const target = mkBlock('hello')
  const { kb } = fixture([target])
  const r = runAutomationSteps(kb, target.id, [TEXT_STEP], {
    now: TEXT_NOW,
    caret: { blockId: target.id, from: 0, to: 5 },
    selectionText: 'hello',
    clipboard: { text: 'cb' },
  })
  assert.equal(plainText(kb.get(target.id)!.content), '> 09:05 hello cb')
  assert.deepEqual(r?.caret, { blockId: target.id, from: 16, to: 16 })
})

test('文本动作：没有光标 / 只读目标 / 空模板都在写之前拒绝', () => {
  const target = mkBlock('目标')
  const { kb } = fixture([target])
  assert.throws(() => runAutomationSteps(kb, target.id, [TEXT_STEP], { now: TEXT_NOW }), /needs a caret/)
  assert.equal(plainText(kb.get(target.id)!.content), '目标', '拒绝发生在写之前')

  const def = mkPropDef('数量', 'number')
  const { kb: kb2 } = fixture([def])
  assert.throws(
    () =>
      runAutomationSteps(kb2, def.id, [{ cmd: 'core.editor/insert-text', args: { text: 'x' } }], {
        now: TEXT_NOW,
        caret: { blockId: def.id, from: 0, to: 0 },
      }),
    /read-only/,
  )

  const { kb: kb3 } = fixture([target])
  assert.throws(
    () =>
      runAutomationSteps(kb3, target.id, [{ cmd: 'core.editor/insert-text', args: { text: '{{clipboard}}' } }], {
        now: TEXT_NOW,
        caret: { blockId: target.id, from: 0, to: 0 },
        clipboard: { text: '' },
      }),
    /text template: empty/,
  )
})

test('文本动作：模板体是 Markdown——标题带行样式、列表成块、{{cursor}} 定落点', () => {
  const parent = mkBlock('父')
  const target = mkBlock('原文')
  parent.children = [target]
  const { kb } = fixture([parent])
  const text: AutomationStep = {
    cmd: 'core.editor/insert-text',
    args: { text: '## {{today}} 站会\n- 议题一\n- {{cursor}}待补' },
  }
  const r = runAutomationSteps(kb, target.id, [text], {
    now: TEXT_NOW,
    caret: { blockId: target.id, from: 0, to: 2 },
    selectionText: '原文',
  })
  // 标题在 qua 的 Markdown 映射里是**节容器**：整片作为一棵子树插在光标行之后，
  // 光标行一字不动（结构模板不吃掉当前行；只有空行才会被接管）
  assert.equal(plainText(kb.get(target.id)!.content), '原文', '目标行不动')
  const section = parent.children[1]!
  assert.equal(plainText(section.content), '2026-12-13 站会')
  assert.equal(section.props?._style, 'h', 'Markdown 标题的行样式跟着块走')
  assert.deepEqual(section.children.map((b) => plainText(b.content)), ['议题一', '待补'])
  // 最终光标落在 {{cursor}}（第二个列表项开头），记号已从正文抹掉
  assert.equal(r?.caret?.blockId, section.children[1]!.id)
  assert.equal(r?.caret?.from, 0)
  assert.equal(plainText(section.children[1]!.content).includes('cursor'), false, '记号已从正文抹掉')
})

test('文本动作：渲染结果参与结构（剪贴板里的 Markdown 列表就是块）', () => {
  const parent = mkBlock('父')
  const target = mkBlock('原文')
  parent.children = [target]
  const { kb } = fixture([parent])
  const r = runAutomationSteps(
    kb,
    target.id,
    [{ cmd: 'core.editor/insert-text', args: { text: '{{clipboard}}' } }],
    { now: TEXT_NOW, caret: { blockId: target.id, from: 0, to: 2 }, clipboard: { text: '- 甲\n- 乙' } },
  )
  assert.equal(plainText(kb.get(target.id)!.content), '甲')
  assert.deepEqual(parent.children.slice(1).map((b) => plainText(b.content)), ['乙'])
  assert.equal(r?.caret?.blockId, parent.children[1]!.id, '没有光标记号 ⇒ 落末块末尾')
})

test('文本动作：多行之后的下一步仍在目标块里串联（不会去 patch 本笔新块）', () => {
  const parent = mkBlock('父')
  const target = mkBlock('原文')
  parent.children = [target]
  const { kb } = fixture([parent])
  const r = runAutomationSteps(kb, target.id, [
    { cmd: 'core.editor/insert-text', args: { text: '一\n\n二' } },
    { cmd: 'core.editor/insert-text', args: { text: '!' } },
  ], {
    now: TEXT_NOW,
    caret: { blockId: target.id, from: 0, to: 2 },
  })
  assert.equal(plainText(kb.get(target.id)!.content), '一!', '第二步仍写目标块、接在第一步的字后面')
  // 最后一步的落点决定最终光标：第二步是单行 ⇒ 落在目标块末尾
  assert.equal(r?.caret?.blockId, target.id)
  assert.equal(r?.caret?.from, 2)
})

test('文本动作：空行接管后再写一步仍能 patch 目标块（结构 op 之后 patch 合法）', () => {
  const parent = mkBlock('父')
  const blank = mkBlock('')
  parent.children = [blank]
  const { kb } = fixture([parent])
  const r = runAutomationSteps(kb, blank.id, [
    { cmd: 'core.editor/insert-text', args: { text: '## 站会\n- 议题一' } },
    { cmd: 'core.editor/insert-text', args: { text: '!' } },
  ], {
    now: TEXT_NOW,
    caret: { blockId: blank.id, from: 0, to: 0 },
  })
  const head = kb.get(blank.id)!
  assert.equal(plainText(head.content), '站会!', '接管后本笔再 patch 同一块不应被结构校验打红')
  assert.equal(head.props?._style, 'h')
  assert.deepEqual(head.children.map((b) => plainText(b.content)), ['议题一'])
  assert.equal(r?.caret?.blockId, blank.id)
})

test('文本动作只能手动触发：事件触发器 + insert-text 定义判非法', () => {
  const eventDef: AutomationDef = {
    enabled: true,
    triggers: [{ on: 'changed', query: { prop: { id: 'p1', exists: true } } }],
    branches: [{ steps: [TEXT_STEP] }],
  }
  assert.equal(isAutomationDef({ ...eventDef, branches: [{ steps: [] }] }), true, '事件触发器本身合法')
  assert.equal(isAutomationDef(eventDef), false)
  assert.equal(isAutomationDef({ ...eventDef, triggers: ['manual'] }), true)
})

test('文本动作的准入：手动要有同一块的光标；批量/多选没有单一光标', () => {
  const target = mkBlock('目标')
  const rule = mkAutomationBlock({ name: '文本动作', def: TEXT_DEF })
  const def = readAutomation(rule)!
  const branch = def.branches[0]!
  assert.equal(manualRunGuards(def, branch, rule.id, target.id, null).reason, 'noCaret')
  assert.equal(manualRunGuards(def, branch, rule.id, target.id, { blockId: target.id }).ok, true)
  const withWhen: AutomationDef = {
    ...TEXT_DEF,
    branches: [{ when: { is: target.id }, steps: [TEXT_STEP] }],
  }
  assert.equal(batchRunGuards(withWhen).reason, 'needsCaret')
  assert.equal(
    explicitTargetsGuards(withWhen, rule.id, [target.id], (id) => (id === target.id ? target : undefined), () => true).reason,
    'needsCaret',
  )
})

test('文本动作的投影：光标在目标块里才可跑，否则灰成 noCaret', () => {
  const target = mkBlock('目标')
  const rule = mkAutomationBlock({ name: '文本动作', def: TEXT_DEF })
  const { kb } = fixture([rule, target])
  const withCaret = projectManualAutomations(kb, target.id, undefined, target.id)
  assert.equal(withCaret[0]?.runnable, true)
  const withoutCaret = projectManualAutomations(kb, target.id, undefined, undefined)
  assert.equal(withoutCaret[0]?.reason, 'noCaret')
})

test('光标入口：{{cursor}} 的落点真的交给 placeCaret（面板/菜单运行后光标就在那）', () => {
  const parent = mkBlock('父')
  const target = mkBlock('原文')
  parent.children = [target]
  const rule = mkAutomationBlock({
    name: '带落点的模板',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [{ steps: [{ cmd: 'core.editor/insert-text', args: { text: '## 议程\n- 议题一\n- {{cursor}}待补' } }] }],
    },
  })
  const store = new BlockStore([parent, rule])
  const kb = new MemoryKb(store, { now: () => 1000 })
  let placed: { id: string; off: number } | null = null
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: () => {},
    proposeAiRecipe: () => {},
    snapshot: () => ({
      caret: { blockId: target.id, from: 0, to: 2, selectionText: '原文' },
      revision: store.revision,
      nowMs: 123,
      document: false,
    }),
    placeCaret: (id, off) => {
      placed = { id, off }
    },
  })
  assert.equal(cmd.runAutomationAtCaret(rule.id, target.id), true)
  const head = parent.children[1]!
  assert.equal(plainText(head.content), '议程', '结构模板插在目标行之后（标题是节容器，不并入）')
  assert.deepEqual(head.children.map((b) => plainText(b.content)), ['议题一', '待补'])
  assert.ok(placed !== null, 'placeCaret 被调用')
  const placedCaret = placed as { id: string; off: number } | null
  assert.equal(placedCaret!.id, head.children[1]!.id, '光标落在 {{cursor}} 那一块')
  assert.equal(placedCaret!.off, 0)
})

test('光标入口：剪贴板只在模板需要时读，读完同步跑事务并落最终光标', async () => {
  const target = mkBlock('目标')
  const rule = mkAutomationBlock({
    name: '剪贴板动作',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [{ steps: [{ cmd: 'core.editor/insert-text', args: { text: '[{{clipboard}}]' } }] }],
    },
  })
  const store = new BlockStore([rule, target])
  const kb = new MemoryKb(store, { now: () => 1000 })
  let reads = 0
  let placed: { id: string; off: number } | null = null
  const gate = Promise.withResolvers<{ text: string }>()
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: () => {},
    proposeAiRecipe: () => {},
    snapshot: () => ({
      caret: { blockId: target.id, from: 0, to: 0, selectionText: '' },
      revision: store.revision,
      nowMs: 123,
      document: false,
    }),
    readClipboardText: () => {
      reads++
      return gate.promise
    },
    placeCaret: (id, off) => {
      placed = { id, off }
    },
  })
  assert.equal(cmd.runAutomationAtCaret(rule.id, target.id), true)
  gate.resolve({ text: 'cb' })
  await gate.promise
  await Promise.resolve()
  assert.equal(reads, 1)
  assert.equal(plainText(kb.get(target.id)!.content), '[cb]目标')
  assert.deepEqual(placed, { id: target.id, off: 4 })
})
