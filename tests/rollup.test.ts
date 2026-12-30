/**
 * 汇总（`_rollup`）的纯逻辑测试。
 *
 * 钉这些事：
 *   ① 值从域折叠出来，不落盘（`props[propId]` 不存）；
 *   ② `ratio` 是对称形状（分子／分母都是 `RollupPart`），分子在分母集合内求值
 *      （`n ≤ d`），空域是 `undefined` 不是 0；
 *   ③ 谓词的主语是**候选块**，不是持有属性的宿主块；
 *   ④ 域的两档（直接子块／全部后代）与失败态（太大／成环／坏形状）；
 *   ⑤ `sum/sum` 的形状被接受、求值显式拒绝（v1 只开 count/count）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import {
  createMatcher,
  evaluateRollup,
  fieldTableOf,
  mkBlock,
  mkPropDef,
  parseRollup,
  readField,
  readRollup,
  ROLLUP_PROP,
  rollupEvaluatorOf,
  rollupForestFaceOf,
  rollupHostIdsOf,
  runQuery,
  SELF,
  type Block,
  type QueryEnv,
  type QueryNode,
  type QuerySpec,
} from '../src/core/index.ts'

function forestOf(...blocks: Block[]): Block[] {
  return blocks
}

function envOf(forest: readonly Block[]): QueryEnv {
  return { refSources: () => undefined, tags: new Map(), fields: fieldTableOf(forest) }
}

function ctxOf(forest: readonly Block[], fields = fieldTableOf(forest)) {
  const matcher = createMatcher(forest, envOf(forest))
  const face = rollupForestFaceOf(forest)
  return { matches: matcher.matches, childrenOf: face.childrenOf, referrersOf: face.referrersOf, fields }
}

function doneDef(): Block {
  return mkPropDef('完成', 'checkbox', {}, 'done')
}

/** 比率的度量：分子／分母同一个形状，各自可加条件（缺省＝在分母集合内数全部） */
function ratioOf(numerator?: QueryNode, denominator?: QueryNode): Record<string, unknown> {
  return {
    kind: 'ratio',
    numerator: { kind: 'count', ...(numerator ? { where: numerator } : {}) },
    denominator: { kind: 'count', ...(denominator ? { where: denominator } : {}) },
  }
}

function progressDef(extra: Record<string, unknown> = {}): Block {
  return mkPropDef('进度', 'number', {
    [ROLLUP_PROP]: {
      domain: { kind: 'children' },
      measure: ratioOf({ prop: { id: 'done', eq: true } }),
      ...extra,
    },
  }, 'progress')
}

function task(done: boolean): Block {
  return mkBlock('任务', { props: { done } })
}

test('ratio：子块 3 个、完成 2 个 ⇒ value 2/3，detail {2,3}', () => {
  const host = mkBlock('项目')
  host.children = [task(true), task(true), task(false)]
  const forest = forestOf(doneDef(), progressDef(), host)
  const spec = readRollup(progressDef())
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forest))
  assert.equal(r.value, 2 / 3)
  assert.deepEqual(r.detail, { done: 2, total: 3 })
})

test('ratio：空域 ⇒ value undefined，detail {0,0}（不是 0%）', () => {
  const host = mkBlock('空项目')
  const forest = forestOf(doneDef(), progressDef(), host)
  const spec = readRollup(progressDef())
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forest))
  assert.equal(r.value, undefined)
  assert.deepEqual(r.detail, { done: 0, total: 0 })
})

test('count／sum：空域返回 0', () => {
  const host = mkBlock('空项目')
  const cost = mkPropDef('费用', 'number', {}, 'cost')
  const ctx = ctxOf(forestOf(cost, host))
  const count = parseRollup({ domain: { kind: 'children' }, measure: { kind: 'count' } })
  const sum = parseRollup({ domain: { kind: 'children' }, measure: { kind: 'sum', prop: 'cost' } })
  assert.ok(count && sum)
  assert.equal(evaluateRollup(host, count, ctx).value, 0)
  assert.equal(evaluateRollup(host, sum, ctx).value, 0)
})

test('谓词的主语是候选块：{is: 子块} 只命中那一个，不是宿主', () => {
  const host = mkBlock('项目')
  const a = task(false)
  const b = task(false)
  host.children = [a, b]
  const spec = readRollup(progressDef({
    measure: ratioOf({ is: b.id }),
  }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host)))
  assert.deepEqual(r.detail, { done: 1, total: 2 })
})

test('分母条件收窄 total：只把「是任务」的块算进分母', () => {
  const host = mkBlock('项目')
  const isTask = mkPropDef('是任务', 'checkbox', {}, 'isTask')
  host.children = [
    mkBlock('任务', { props: { done: true, isTask: true } }),
    mkBlock('说明', { props: { isTask: false } }),
  ]
  const spec = readRollup(progressDef({
    measure: ratioOf({ prop: { id: 'done', eq: true } }, { prop: { id: 'isTask', eq: true } }),
  }))
  assert.ok(spec)
  const forest = forestOf(doneDef(), isTask, progressDef(), host)
  const r = evaluateRollup(host, spec, ctxOf(forest))
  assert.equal(r.value, 1)
  assert.deepEqual(r.detail, { done: 1, total: 1 })
})

test('统计的条件就是度量自己的 where：只数通过条件的块', () => {
  const host = mkBlock('项目')
  const isTask = mkPropDef('是任务', 'checkbox', {}, 'isTask')
  host.children = [
    mkBlock('任务一', { props: { isTask: true } }),
    mkBlock('任务二', { props: { isTask: true } }),
    mkBlock('说明', { props: { isTask: false } }),
  ]
  const def = mkPropDef('任务数', 'number', {
    [ROLLUP_PROP]: {
      domain: { kind: 'children' },
      measure: { kind: 'count', where: { prop: { id: 'isTask', eq: true } } },
    },
  }, 'taskCount')
  const spec = readRollup(def)
  assert.ok(spec)
  assert.equal(spec.measure.kind, 'count')
  const r = evaluateRollup(host, spec, ctxOf(forestOf(isTask, def, host)))
  assert.equal(r.value, 2, '说明块不通过条件，不进分母')
})

test('$self 在汇总里指候选块：分子条件 {is: $self} 恒真 ⇒ 分母全数', () => {
  const host = mkBlock('项目')
  host.children = [task(false), task(false)]
  const def = mkPropDef('进度', 'number', {
    [ROLLUP_PROP]: {
      domain: { kind: 'children' },
      measure: {
        kind: 'ratio',
        numerator: { kind: 'count', where: { is: SELF } },
        denominator: { kind: 'count' },
      },
    },
  }, 'selfProgress')
  const forest = forestOf(def, host)
  const fields = fieldTableOf(forest)
  fields.evaluateRollup = rollupEvaluatorOf(forest, fields)
  const read = readField(host, 'selfProgress', fields)
  assert.deepEqual(read.detail, { done: 2, total: 2 }, '$self 按每个候选块解析，不是宿主或未解析的空集')
})

test('对称 ratio：分母条件收窄 total，分子条件只在该集合内数（n ≤ d 由构造保证）', () => {
  const host = mkBlock('项目')
  const isTask = mkPropDef('是任务', 'checkbox', {}, 'isTask')
  host.children = [
    mkBlock('做完的任务', { props: { done: true, isTask: true } }),
    mkBlock('没做完的任务', { props: { done: false, isTask: true } }),
    // 不是任务、却勾了完成：分母把它排除，分子也不该把它数进来（否则会出现 2/2）
    mkBlock('勾了完成的说明', { props: { done: true, isTask: false } }),
  ]
  const spec = readRollup(progressDef({
    measure: ratioOf({ prop: { id: 'done', eq: true } }, { prop: { id: 'isTask', eq: true } }),
  }))
  assert.ok(spec)
  const forest = forestOf(doneDef(), isTask, progressDef(), host)
  const r = evaluateRollup(host, spec, ctxOf(forest))
  assert.equal(r.value, 1 / 2)
  assert.deepEqual(r.detail, { done: 1, total: 2 })
})

test('children 域只数直接子块；descendants 域数整棵子树', () => {
  const host = mkBlock('项目')
  const child = mkBlock('子任务', { props: { done: true } })
  const grand = mkBlock('孙任务', { props: { done: false } })
  child.children = [grand]
  host.children = [child]
  const forest = forestOf(doneDef(), progressDef(), host)
  const direct = readRollup(progressDef())
  const deep = readRollup(progressDef({ domain: { kind: 'descendants' } }))
  assert.ok(direct && deep)
  assert.deepEqual(evaluateRollup(host, direct, ctxOf(forest)).detail, { done: 1, total: 1 })
  assert.deepEqual(evaluateRollup(host, deep, ctxOf(forest)).detail, { done: 1, total: 2 })
})

test('descendants depth:1 等价于 children', () => {
  const host = mkBlock('项目')
  const child = mkBlock('子任务', { props: { done: true } })
  child.children = [mkBlock('孙任务', { props: { done: false } })]
  host.children = [child]
  const spec = readRollup(progressDef({ domain: { kind: 'descendants', depth: 1 } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host)))
  assert.deepEqual(r.detail, { done: 1, total: 1 })
})

test('属性定义块及其子树不进域', () => {
  const host = mkBlock('项目')
  const def = mkPropDef('选项', 'text')
  def.children = [mkBlock('选项值', { props: { done: true } })]
  host.children = [task(true), def]
  const spec = readRollup(progressDef())
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host)))
  assert.deepEqual(r.detail, { done: 1, total: 1 })
})

/* ------------------------------------------------------------ 沿传递型引用展开 */

/** 一扇门：正文只有一枚引用（传递型引用） */
function portalTo(to: string): Block {
  return mkBlock([{ id: `ref-${Math.random().toString(16).slice(2)}`, t: 'ref', to }])
}

test('throughRefs：指向宿主的引用，名下的子块算宿主的子块（用户用例）', () => {
  const host = mkBlock('块A')
  const door = portalTo(host.id)
  door.children = [task(true), task(false)]
  const spec = readRollup(progressDef({ domain: { kind: 'children', throughRefs: true } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, door)))
  assert.deepEqual(r.detail, { done: 1, total: 2 }, '[[块A]] 名下的子块就是块A的子块')
})

test('throughRefs 关闭：指向宿主的门不贡献子块', () => {
  const host = mkBlock('块A')
  const door = portalTo(host.id)
  door.children = [task(true)]
  const spec = readRollup(progressDef())
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, door)))
  assert.deepEqual(r.detail, { done: 0, total: 0 })
})

test('throughRefs：自己的结构子块与门的子块并集', () => {
  const host = mkBlock('项目')
  host.children = [task(true)]
  const door = portalTo(host.id)
  door.children = [task(false)]
  const spec = readRollup(progressDef({ domain: { kind: 'children', throughRefs: true } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, door)))
  assert.deepEqual(r.detail, { done: 1, total: 2 })
})

test('throughRefs：descendants 把门下整棵子树算进来', () => {
  const host = mkBlock('项目')
  const door = portalTo(host.id)
  const group = mkBlock('分组')
  group.children = [task(true)]
  door.children = [group]
  const spec = readRollup(progressDef({ domain: { kind: 'descendants', throughRefs: true } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, door)))
  assert.deepEqual(r.detail, { done: 1, total: 2 }, '分组与门下的任务都在子树里')
})

test('throughRefs：门自身不进候选（正文只有引用的块不是内容）', () => {
  const host = mkBlock('项目')
  const door = portalTo('别处')
  door.children = [task(true)]
  host.children = [door]
  const spec = readRollup(progressDef({ domain: { kind: 'children', throughRefs: true } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, door)))
  assert.deepEqual(r.detail, { done: 0, total: 0 }, '门是门，不是内容行')
})

test('throughRefs：指向别处的门不算（只认指向宿主的门）', () => {
  const host = mkBlock('项目')
  const elsewhere = mkBlock('别处')
  const door = portalTo(elsewhere.id)
  door.children = [task(true)]
  const spec = readRollup(progressDef({ domain: { kind: 'children', throughRefs: true } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, elsewhere, door)))
  assert.deepEqual(r.detail, { done: 0, total: 0 }, '不指向宿主 ⇒ 不进宿主的域')
})

test('throughRefs：宿主自己是门也不跟出去数目标（看的是指向自己的门）', () => {
  const list = mkBlock('清单')
  list.children = [task(true)]
  const host = portalTo(list.id)
  const spec = readRollup(progressDef({ domain: { kind: 'children', throughRefs: true } }))
  assert.ok(spec)
  const r = evaluateRollup(host, spec, ctxOf(forestOf(doneDef(), progressDef(), host, list)))
  assert.deepEqual(r.detail, { done: 0, total: 0 })
})

test('throughRefs：形状只收 `true`；`false` 与缺席同义', () => {
  assert.equal(
    parseRollup({ domain: { kind: 'children', throughRefs: 'yes' }, measure: { kind: 'count' } }),
    undefined,
  )
  const off = parseRollup({ domain: { kind: 'children', throughRefs: false }, measure: { kind: 'count' } })
  assert.equal(off?.domain.throughRefs, undefined)
  const on = parseRollup({ domain: { kind: 'children', throughRefs: true }, measure: { kind: 'count' } })
  assert.equal(on?.domain.throughRefs, true)
})

test('域太大 ⇒ too-large，不静默算一半', () => {
  const host = mkBlock('项目')
  host.children = [task(true), task(true)]
  const spec = readRollup(progressDef())
  assert.ok(spec)
  const r = evaluateRollup(host, spec, { ...ctxOf(forestOf(doneDef(), progressDef(), host)), maxNodes: 1 })
  assert.equal(r.error, 'too-large')
  assert.equal(r.value, undefined)
})

test('域恰好达到 maxNodes 仍完整计算，只有多出候选时才 too-large', () => {
  const host = mkBlock('项目')
  host.children = [task(true)]
  const spec = readRollup(progressDef())
  assert.ok(spec)
  const ctx = { ...ctxOf(forestOf(doneDef(), progressDef(), host)), maxNodes: 1 }
  assert.equal(evaluateRollup(host, spec, ctx).value, 1, '恰好一个候选应正常汇总')

  host.children.push(task(false))
  const overflow = evaluateRollup(host, spec, { ...ctxOf(forestOf(doneDef(), progressDef(), host)), maxNodes: 1 })
  assert.equal(overflow.error, 'too-large', '确实超过上限仍须拒绝，不能静默算一半')
  assert.equal(overflow.value, undefined)
})

test('成环 ⇒ cycle，不无限递归', () => {
  const host = mkBlock('项目')
  const child = mkBlock('子任务', { props: { done: true } })
  host.children = [child]
  child.children = [host]
  const spec = readRollup(progressDef({ domain: { kind: 'descendants' } }))
  assert.ok(spec)
  // 环不能进 fieldTableOf（它会 walkForest 递归）；这里只给求值核一个手写读面
  const ctx = {
    matches: () => true,
    childrenOf: (id: string) => (id === host.id ? [child] : id === child.id ? [host] : []),
    referrersOf: () => [],
    fields: fieldTableOf([doneDef(), progressDef()]),
  }
  const r = evaluateRollup(host, spec, ctx)
  assert.equal(r.error, 'cycle')
})

test('坏形状 ⇒ parseRollup undefined（读侧降级，不抛）', () => {
  assert.equal(parseRollup(null), undefined)
  assert.equal(parseRollup({}), undefined)
  assert.equal(parseRollup({ domain: { kind: 'bogus' }, measure: { kind: 'count' } }), undefined)
  // 对称 ratio 缺一个 part ⇒ 坏形状
  assert.equal(parseRollup({ domain: { kind: 'children' }, measure: { kind: 'ratio' } }), undefined)
  assert.equal(
    parseRollup({ domain: { kind: 'children' }, measure: { kind: 'ratio', numerator: { kind: 'count' } } }),
    undefined,
  )
  // 数字度量缺源属性 ⇒ 坏形状
  assert.equal(parseRollup({ domain: { kind: 'children' }, measure: { kind: 'sum' } }), undefined)
  assert.equal(
    parseRollup({
      domain: { kind: 'children' },
      measure: { kind: 'ratio', numerator: { kind: 'sum' }, denominator: { kind: 'count' } },
    }),
    undefined,
  )
})

test('sum/sum 形状被接受，但 v1 求值显式拒绝（不把工时进度静默当计数）', () => {
  const host = mkBlock('项目')
  host.children = [mkBlock('甲', { props: { cost: 3 } }), mkBlock('乙', { props: { cost: 5, doneCost: 2 } })]
  const spec = parseRollup({
    domain: { kind: 'children' },
    measure: {
      kind: 'ratio',
      numerator: { kind: 'sum', prop: 'doneCost' },
      denominator: { kind: 'sum', prop: 'cost' },
    },
  })
  assert.ok(spec, '形状合法 ⇒ parse 成功（UI 后置，形状先立住）')
  const r = evaluateRollup(host, spec, ctxOf(forestOf(host)))
  assert.equal(r.error, 'unsupported')
  assert.equal(r.value, undefined)
})

test('avg：分母是**有数值**的块（没填源值的块不进分母）', () => {
  const host = mkBlock('项目')
  host.children = [mkBlock('甲', { props: { cost: 3 } }), mkBlock('乙', { props: { cost: 5 } }), mkBlock('丙')]
  const avgSpec = parseRollup({ domain: { kind: 'children' }, measure: { kind: 'avg', prop: 'cost' } })
  assert.ok(avgSpec)
  assert.equal(
    evaluateRollup(host, avgSpec, ctxOf(forestOf(host))).value,
    4,
    '两个有数值的块平均 4——不是按通过条件的块数除（那会得到 8/3 把「没填」压低平均）',
  )
  const empty = mkBlock('空项目')
  empty.children = [mkBlock('没填的块')]
  assert.equal(
    evaluateRollup(empty, avgSpec, ctxOf(forestOf(empty))).value,
    undefined,
    '一个有数值的都没有 ⇒ undefined（没有平均）',
  )
})

test('min／max：对域内数值属性折叠，没有数值 ⇒ undefined', () => {
  const host = mkBlock('项目')
  host.children = [mkBlock('甲', { props: { cost: 3 } }), mkBlock('乙', { props: { cost: 5 } }), mkBlock('丙')]
  const forest = forestOf(host)
  const minSpec = parseRollup({ domain: { kind: 'children' }, measure: { kind: 'min', prop: 'cost' } })
  const maxSpec = parseRollup({ domain: { kind: 'children' }, measure: { kind: 'max', prop: 'cost' } })
  assert.ok(minSpec && maxSpec)
  assert.equal(evaluateRollup(host, minSpec, ctxOf(forest)).value, 3)
  assert.equal(evaluateRollup(host, maxSpec, ctxOf(forest)).value, 5)
  const empty = mkBlock('空项目')
  assert.equal(evaluateRollup(empty, minSpec, ctxOf(forestOf(empty))).value, undefined)
})

test('readField：派生优先，带 detail；值不落盘', () => {
  const host = mkBlock('项目')
  host.children = [task(true), task(false)]
  const def = progressDef()
  const forest = forestOf(doneDef(), def, host)
  const fields = fieldTableOf(forest)
  const spec = readRollup(def)
  assert.ok(spec)
  fields.evaluateRollup = (h, raw) => {
    const s = parseRollup(raw)
    return s ? evaluateRollup(h, s, ctxOf(forest, fields)) : { value: undefined, error: 'unsupported' }
  }
  const read = readField(host, 'progress', fields)
  assert.equal(read.declared, true)
  assert.equal(read.value, 1 / 2)
  assert.deepEqual(read.detail, { done: 1, total: 2 })
  assert.equal(host.props?.['progress'], undefined)
})

test('readField：没注入求值器 ⇒ 有这一栏、值不可用（不猜 0）', () => {
  const host = mkBlock('项目')
  host.children = [task(true)]
  const forest = forestOf(doneDef(), progressDef(), host)
  const read = readField(host, 'progress', fieldTableOf(forest))
  assert.equal(read.declared, true)
  assert.equal(read.value, undefined)
  assert.equal(read.detail, undefined)
})

test('MemoryKb.fieldsOf + throughRefs：指向宿主的门的子块进抽屉读面', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  const door = portalTo(host.id)
  door.children = [task(true), task(false)]
  const def = progressDef({ domain: { kind: 'children', throughRefs: true } })
  const store = new BlockStore([doneDef(), def, host, door])
  const kb = new MemoryKb(store)
  const row = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.ok(row)
  assert.deepEqual(row.detail, { done: 1, total: 2 }, '抽屉读面也认指向宿主的门')
})

test('MemoryKb.fieldsOf + throughRefs：后装载的子块也当场生效（装载不推修订号）', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  const door = portalTo(host.id)
  const def = progressDef({ domain: { kind: 'children', throughRefs: true } })
  const store = new BlockStore([doneDef(), def, host, door])
  const kb = new MemoryKb(store)
  const first = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.deepEqual(first?.detail, { done: 0, total: 0 }, '门还没有子块')
  // 工作集装载：原地挂进门 children ＋ 补索引，**不推结构/属性修订号、也不通知**
  const late = task(true)
  door.children.push(late)
  store.indexLoaded([{ block: late, parent: door.id }])
  const second = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.deepEqual(second?.detail, { done: 1, total: 1 }, '活索引的子块读面看得见后装载的片段')
})

test('MemoryKb.fieldsOf + throughRefs：后敲的引用也当场生效（引用边不进缓存键）', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  const door = mkBlock('引用块')
  door.children = [task(true)]
  const def = progressDef({ domain: { kind: 'children', throughRefs: true } })
  const store = new BlockStore([doneDef(), def, host, door])
  const kb = new MemoryKb(store)
  const first = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.deepEqual(first?.detail, { done: 0, total: 0 }, '起初还没有引用')
  // 只改正文：不推结构/属性修订号——按快照建的入向边表会停在旧状态
  kb.tx((tx) =>
    tx.patch(door.id, (b) => {
      b.content = [{ id: 'r-late', t: 'ref', to: host.id }] as typeof b.content
    }),
  )
  const second = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.deepEqual(second?.detail, { done: 1, total: 1 }, '活索引的 referrers 当场看得见新引用')
})

/**
 * 门本身后装载（引用栏在打开宿主之后才把门连子块装进来）：装载不推结构/属性修订号，
 * 靠装载代次（`deriveStamp`）让缓存的求值器整份重建——旧版只换了域读面，
 * 条件里的标签成员表与方向树还是建表那一刻的快照，后装载的子块被判不命中。
 */
test('MemoryKb.fieldsOf + throughRefs：门后装载 + {tag} 条件也当场生效', () => {
  const tag = mkBlock('待办', { props: { _aliases: ['待办'], _lists: ['tag'] } })
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  host.children = [mkBlock('任务', { props: { _tags: [tag.id] } })]
  const def = mkPropDef('进度', 'number', {
    [ROLLUP_PROP]: {
      domain: { kind: 'children', throughRefs: true },
      measure: { kind: 'count', where: { tag: tag.id } },
    },
  }, 'progress')
  const store = new BlockStore([tag, def, host])
  const kb = new MemoryKb(store)
  const first = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.equal(first?.value, 1, '门还没装进来：只有自己的子块算数')
  // 工作集装载：门连子块原地进树＋补索引，不推结构/属性修订号
  const door = portalTo(host.id)
  door.children = [mkBlock('任务', { props: { _tags: [tag.id] } })]
  store.blocks.push(door)
  store.indexLoaded([{ block: door, parent: null }])
  const second = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.equal(second?.value, 2, '装载代次让求值器重建：后装载的门子块也被数进标签条件')
})

test('MemoryKb.fieldsOf + throughRefs：门后装载 + {up} 条件也当场生效', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  const anchor = mkBlock('锚')
  anchor.children = [task(false)]
  host.children = [anchor]
  const door = portalTo(host.id)
  door.children = [task(false)]
  const def = mkPropDef('进度', 'number', {
    [ROLLUP_PROP]: {
      domain: { kind: 'descendants', throughRefs: true },
      measure: { kind: 'count', where: { up: { any: [{ is: anchor.id }, { is: door.id }] } } },
    },
  }, 'progress')
  const store = new BlockStore([def, host, anchor])
  const kb = new MemoryKb(store)
  const first = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.equal(first?.value, 1, '门还没装进来：只有锚下那一块算数')
  store.blocks.push(door)
  store.indexLoaded([{ block: door, parent: null }])
  const second = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.equal(second?.value, 2, '方向树的快照随装载代次重建：门下子块的上级链看得见')
})

/* ------------------------------------------------------------ 失效范围收集（rollupHostIdsOf） */

function hostDepsOf(kb: MemoryKb) {
  return { get: (id: string) => kb.get(id), parentOf: (id: string) => kb.parentOf(id), propDefs: () => kb.propDefs() }
}

test('rollupHostIdsOf：门下 100 个子块装载，宿主只出现一次（唤醒不逐块重画）', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  const door = portalTo(host.id)
  door.children = Array.from({ length: 100 }, () => task(true))
  const def = progressDef({ domain: { kind: 'children', throughRefs: true } })
  const store = new BlockStore([doneDef(), def, host, door])
  const kb = new MemoryKb(store)
  const loadedIds = [door.id, ...door.children.map((c) => c.id)]
  assert.deepEqual(rollupHostIdsOf(loadedIds, hostDepsOf(kb)), [host.id], '同一宿主被命中 101 次也只重画一次')
})

test('rollupHostIdsOf：结构子块 → 祖先宿主；标签声明的汇总也认', () => {
  const def = progressDef({ domain: { kind: 'children', throughRefs: true } })
  const tag = mkBlock('项目', {
    props: { _aliases: ['项目'], _lists: ['tag'], _fieldDefs: [def.id] },
  })
  const taggedHost = mkBlock('带标签的块', { props: { _tags: [tag.id] } })
  taggedHost.children = [task(false)]
  const plainHost = mkBlock('自有槽的块', { props: { _ownProps: ['progress'] } })
  plainHost.children = [task(false)]
  const store = new BlockStore([doneDef(), def, tag, taggedHost, plainHost])
  const kb = new MemoryKb(store)
  assert.deepEqual(
    rollupHostIdsOf([...taggedHost.children.map((c) => c.id), ...plainHost.children.map((c) => c.id)], hostDepsOf(kb)).sort(),
    [plainHost.id, taggedHost.id].sort(),
    '自有槽与标签声明两条路都收集得到',
  )
})

test('MemoryKb.fieldsOf + throughRefs：引用未穷尽时待定，穷尽登记后出真值', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  host.children = [task(true)]
  const def = progressDef({ domain: { kind: 'children', throughRefs: true } })
  const door = portalTo(host.id)
  door.children = [task(true)]
  const store = new BlockStore([doneDef(), def, host])
  // 切进工作集模式：门在库里、还没装进来
  store.adoptLoaded([])
  const kb = new MemoryKb(store)
  const first = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.equal(first?.pending, true, '引用未穷尽：待定（画「—」），不画半截数')
  assert.equal(first?.value, undefined)
  assert.equal(first?.detail, undefined, '待定时没有 provenance，不拿着半截数画进度条')
  // 装载穷尽：门连子块进树 + 登记（装配层只补透传门，不把整栏反链装齐）
  store.blocks.push(door)
  store.indexLoaded([{ block: door, parent: null }])
  store.markThroughRefsSettled(host.id)
  const second = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.equal(second?.pending, undefined, '登记后不再待定')
  assert.deepEqual(second?.detail, { done: 2, total: 2 }, '真值含门下子块')
})

test('rollupHostIdsOf：没有汇总定义时恒空', () => {
  const host = mkBlock('块A', { props: { _ownProps: ['progress'] } })
  host.children = [task(true)]
  const store = new BlockStore([doneDef(), host])
  const kb = new MemoryKb(store)
  assert.deepEqual(rollupHostIdsOf(host.children.map((c) => c.id), hostDepsOf(kb)), [])
})

test('MemoryKb.fieldsOf：属性面板的读面也注入求值器（不再显示「—」）', () => {
  const host = mkBlock('项目', { props: { _ownProps: ['progress'] } })
  host.children = [task(true), task(false)]
  const store = new BlockStore([doneDef(), progressDef(), host])
  const kb = new MemoryKb(store)
  const row = kb.fieldsOf(host.id).find((r) => r.propId === 'progress')
  assert.ok(row, '面板行在')
  assert.equal(row.rollup, true)
  assert.equal(row.value, 1 / 2, '抽屉与块下行同一个答案')
  assert.deepEqual(row.detail, { done: 1, total: 2 })
})

test('查询条件读汇总值：{prop: 进度, lte: 0.5} 全库可筛', () => {
  const p1 = mkBlock('项目一')
  p1.children = [task(true), task(false)]
  const p2 = mkBlock('项目二')
  p2.children = [task(false), task(false)]
  const forest = forestOf(doneDef(), progressDef(), p1, p2)
  const spec: QuerySpec = { where: { prop: { id: 'progress', lte: 0.5 } } }
  const hits = runQuery(spec, { blocks: forest })
  assert.deepEqual(
    hits.map((h) => h.blockId).sort(),
    [p1.id, p2.id].sort(),
  )
})

test('排序读汇总值：by: progress desc ⇒ 完成率高的在前', () => {
  const p1 = mkBlock('项目一')
  p1.children = [task(true), task(false)]
  const p2 = mkBlock('项目二')
  p2.children = [task(false), task(false)]
  const forest = forestOf(doneDef(), progressDef(), p1, p2)
  const spec: QuerySpec = {
    where: { any: [{ is: p1.id }, { is: p2.id }] },
    sort: [{ by: 'progress', dir: 'desc' }],
  }
  const hits = runQuery(spec, { blocks: forest })
  assert.equal(hits[0]?.blockId, p1.id)
  assert.equal(hits[1]?.blockId, p2.id)
})
