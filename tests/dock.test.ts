/**
 * `DockEntry` 的契约：**种类由 `kind` 说**，扁平 key 只认身份。
 *
 * 这里钉的是「旧字节怎么读」与「坏项怎么丢」——两条都曾经是静默失败：
 * 旧实现靠字符串形状分辨种类，块 id 一旦不合 hex，整张窗口卡不画也不报错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalBarEntries,
  canonicalDockEntries,
  cardStateKey,
  dissolveEmptyTrays,
  dockKey,
  DERIVED_CARDS,
  DOCK_SHORTCUT_PREFIX,
  DOCK_TRAY_PREFIX,
  findDock,
  pinDefaultFor,
  pruneEphemeralWindows,
} from '../src/core/views/dock.ts'
import { tileGlyph } from '../src/ui/dock/dock.ts'

test('dock: 三种条目的扁平 key 各自唯一（身份，不是种类）', () => {
  assert.equal(dockKey({ kind: 'block', block: 'b1' }), 'b1')
  assert.equal(dockKey({ kind: 'derived', card: 'belongs' }), 'belongs')
  assert.equal(dockKey({ kind: 'cmd', command: 'core.page/new' }), 'cmd:core.page/new')
})

test('dock: 带参数的命令调用各有独立 key，参数键序不影响身份；无参数保持旧形状', () => {
  const a = dockKey({ kind: 'cmd', command: 'core.automation/run', args: { automationId: 'x', blockId: 'b1' } })
  const b = dockKey({ kind: 'cmd', command: 'core.automation/run', args: { blockId: 'b1', automationId: 'x' } })
  const c = dockKey({ kind: 'cmd', command: 'core.automation/run', args: { automationId: 'y' } })
  assert.equal(a, b, '同一组参数换个键序仍是同一个入口')
  assert.notEqual(a, c, '不同自动化不能共用一个入口身份')
  assert.ok(a.startsWith('cmd:core.automation/run#'))
  assert.equal(dockKey({ kind: 'cmd', command: 'core.automation/run', args: {} }), 'cmd:core.automation/run')
})

test('dock: 带参数的命令读回原样；坏 args 丢掉这一项而不是静默变成无参命令', () => {
  assert.deepEqual(
    canonicalDockEntries([
      { kind: 'cmd', command: 'core.automation/run', args: { automationId: 'x', blockId: 'b1' } },
      { kind: 'cmd', command: 'core.ai/apply-recipe', args: [] },
      { kind: 'cmd', command: 'core.ai/apply-recipe', args: { recipeId: null } },
      null,
    ]),
    [
      { kind: 'cmd', command: 'core.automation/run', args: { blockId: 'b1', automationId: 'x' } },
      { kind: 'cmd', command: 'core.ai/apply-recipe', args: { recipeId: null } },
    ],
  )
})

test('dock: 顶栏入口只收叶子与组；窗口/派生/工具面卡与空组不进条', () => {
  assert.deepEqual(
    canonicalBarEntries([
      { kind: 'cmd', command: 'core.search/open' },
      { kind: 'shortcut', block: 'b1' },
      { kind: 'tray', id: 't1', title: '常用', icon: 'lucide:star', cards: [{ kind: 'cmd', command: 'x' }] },
      { kind: 'tray', id: 't2', cards: [] },
      { kind: 'block', block: 'b2' },
      { kind: 'derived', card: 'library' },
      { kind: 'utility', face: 'search' },
    ]),
    [
      { kind: 'cmd', command: 'core.search/open' },
      { kind: 'shortcut', block: 'b1' },
      { kind: 'tray', id: 't1', title: '常用', icon: 'lucide:star', cards: [{ kind: 'cmd', command: 'x' }] },
    ],
  )
})

test('dock: 旧字节（扁平字符串）读成显式条目；派生卡目录是闭集', () => {
  assert.deepEqual(canonicalDockEntries(['cmd:core.page/new', 'belongs', 'trash', 'b1']), [
    { kind: 'cmd', command: 'core.page/new' },
    { kind: 'derived', card: 'belongs' },
    { kind: 'derived', card: 'trash' },
    { kind: 'block', block: 'b1' },
  ])
})

test('dock: 旧字节里形状不对的 id 也当块留住（不按 hex 形状丢窗口）', () => {
  // 生成端写坏的 id（带 `-`）曾经让整张窗口卡静默消失；读时不该再按形状判它不是块
  assert.deepEqual(canonicalDockEntries(['000-7fde24687001b6f5e2cbf226a3aa']), [
    { kind: 'block', block: '000-7fde24687001b6f5e2cbf226a3aa' },
  ])
})

test('dock: 新形状逐项校验；坏项丢掉，不连累整槽', () => {
  const raw = [
    { kind: 'block', block: 'b1' },
    { kind: 'derived', card: 'belongs' },
    { kind: 'cmd', command: 'core.page/new' },
    { kind: 'derived', card: 'nope' }, // 目录外的派生卡：没有渲染器
    { kind: 'derived', card: 'mount' }, // 退役的跟随卡：同未知 id 丢弃，不为它留兼容分支
    { kind: 'cmd', command: '' },
    { kind: 'wat' },
    { block: 'b2' }, // 缺 kind
    null,
    42,
  ]
  assert.deepEqual(canonicalDockEntries(raw), [
    { kind: 'block', block: 'b1' },
    { kind: 'derived', card: 'belongs' },
    { kind: 'cmd', command: 'core.page/new' },
  ])
})

test('dock: 同一个 key 只留第一份（块/派生卡不能重复露面）', () => {
  assert.deepEqual(
    canonicalDockEntries([
      { kind: 'block', block: 'b1' },
      { kind: 'block', block: 'b1' },
      { kind: 'derived', card: 'belongs' },
      'belongs',
      'cmd:x',
      { kind: 'cmd', command: 'x' },
    ]),
    [
      { kind: 'block', block: 'b1' },
      { kind: 'derived', card: 'belongs' },
      { kind: 'cmd', command: 'x' },
    ],
  )
})

test('dock: 整格不是数组 ⇒ 空清单（调用方按默认布局兜底）', () => {
  for (const bad of [undefined, null, 'x', 0, {}]) assert.deepEqual(canonicalDockEntries(bad), [])
})

test('dock: 派生/工具卡实例 key 唯一且稳定；旧无实例条目沿用原扁平 key', () => {
  assert.equal(dockKey({ kind: 'derived', card: 'belongs' }), 'belongs')
  assert.equal(dockKey({ kind: 'utility', face: 'search' }), 'utility:search')
  const a = { kind: 'derived' as const, card: 'belongs' as const, instance: 'i1' }
  const b = { kind: 'derived' as const, card: 'belongs' as const, instance: 'i2' }
  assert.equal(dockKey(a), 'belongs@i1')
  assert.equal(dockKey({ kind: 'utility', face: 'search', instance: 'u1' }), 'utility:search@u1')
  assert.notEqual(dockKey(a), dockKey(b), '同一面的两个实例不是同一张卡')
  assert.equal(cardStateKey('home', a), 'belongs@i1', '实例状态键跟随唯一实例')
  assert.equal(cardStateKey('tab-2', a), 'belongs@i1', '跨 tab 状态跟着实例走')
  assert.equal(
    cardStateKey('tab-2', { kind: 'derived', card: 'belongs' }),
    'tab-2:belongs',
    '旧无实例条目仍按 tab 分开收起键（兼容旧落盘）',
  )
})

test('dock: 同一面多个实例并存；旧字节/空实例仍按旧 key 读取与去重', () => {
  assert.deepEqual(
    canonicalDockEntries([
      { kind: 'derived', card: 'belongs', instance: 'a' },
      { kind: 'derived', card: 'belongs', instance: 'b' },
      { kind: 'utility', face: 'search', instance: 'x' },
      { kind: 'utility', face: 'search', instance: 'y' },
      { kind: 'utility', face: 'search', instance: 'x' },
      { kind: 'derived', card: 'belongs' },
      'trash',
      { kind: 'derived', card: 'belongs', instance: '  ' },
    ]),
    [
      { kind: 'derived', card: 'belongs', instance: 'a' },
      { kind: 'derived', card: 'belongs', instance: 'b' },
      { kind: 'utility', face: 'search', instance: 'x' },
      { kind: 'utility', face: 'search', instance: 'y' },
      { kind: 'derived', card: 'belongs' },
      { kind: 'derived', card: 'trash' },
    ],
  )
})

test('dock: 派生卡目录的 id 唯一（画廊与渲染分支共用这一份）', () => {
  const ids = DERIVED_CARDS.map((d) => d.id)
  assert.equal(new Set(ids).size, ids.length)
})

/* ---------------- pin（常驻） ---------------- */

test('dock: pin 缺省跟着进入动作走——拖入（钉）＝常驻，打开来看＝不常驻', () => {
  assert.equal(pinDefaultFor('drop'), true)
  assert.equal(pinDefaultFor('view'), false)
})

test('dock: 重启清理——非 pin 的块窗口卡清掉，pin 的保留', () => {
  const cards = [
    { kind: 'block', block: 'ephemeral' },
    { kind: 'block', block: 'pinned' },
    { kind: 'derived', card: 'calendar' },
    { kind: 'cmd', command: 'core.page/new' },
  ] as const
  const out = pruneEphemeralWindows(cards, { pinned: true })
  assert.deepEqual(out, [
    { kind: 'block', block: 'pinned' },
    { kind: 'derived', card: 'calendar' },
    { kind: 'cmd', command: 'core.page/new' },
  ])
})

test('dock: 重启清理——全 pin 时原样返回（含派生卡/命令卡）', () => {
  const cards = [
    { kind: 'block', block: 'b1' },
    { kind: 'derived', card: 'calendar' },
    { kind: 'cmd', command: 'x' },
  ] as const
  assert.deepEqual(pruneEphemeralWindows(cards, { b1: true }), [...cards])
})

test('dock: 重启清理——空 pin 表 ⇒ 只剩家具（派生卡/命令卡）', () => {
  const cards = [
    { kind: 'block', block: 'b1' },
    { kind: 'derived', card: 'calendar' },
    { kind: 'cmd', command: 'x' },
  ] as const
  assert.deepEqual(pruneEphemeralWindows(cards, {}), [
    { kind: 'derived', card: 'calendar' },
    { kind: 'cmd', command: 'x' },
  ])
})

/* ---------------- 快捷小卡（指向一个块的常驻入口） ---------------- */

test('dock: 快捷卡与窗口卡是两条独立露面——同一块的 key 不同，才能并存', () => {
  assert.equal(dockKey({ kind: 'shortcut', block: 'b1' }), `${DOCK_SHORTCUT_PREFIX}b1`)
  assert.notEqual(dockKey({ kind: 'shortcut', block: 'b1' }), dockKey({ kind: 'block', block: 'b1' }))
  assert.deepEqual(
    canonicalDockEntries([
      { kind: 'shortcut', block: 'b1' },
      { kind: 'block', block: 'b1' },
    ]),
    [
      { kind: 'shortcut', block: 'b1' },
      { kind: 'block', block: 'b1' },
    ],
  )
})

test('dock: 快捷卡逐项校验；目标块删了也留住这一格，空 block 才丢', () => {
  assert.deepEqual(canonicalDockEntries([
    { kind: 'shortcut', block: 'gone-but-kept' },
    { kind: 'shortcut', block: '' },
    { kind: 'shortcut' },
    { kind: 'shortcut', block: 'dup' },
    { kind: 'shortcut', block: 'dup' },
  ]), [
    { kind: 'shortcut', block: 'gone-but-kept' },
    { kind: 'shortcut', block: 'dup' },
  ])
})

test('dock: 重启清理不碰快捷卡（它是槽的家具，不是打开来看的窗口）', () => {
  const cards = [
    { kind: 'block', block: 'b1' },
    { kind: 'shortcut', block: 'b1' },
    { kind: 'shortcut', block: 'b2' },
    { kind: 'cmd', command: 'x' },
  ] as const
  assert.deepEqual(pruneEphemeralWindows(cards, {}), [
    { kind: 'shortcut', block: 'b1' },
    { kind: 'shortcut', block: 'b2' },
    { kind: 'cmd', command: 'x' },
  ])
})

/* ---------------- 收纳盘（§3） ---------------- */

const tray = (id: string, cards: unknown[], title?: string) =>
  ({ kind: 'tray', id, ...(title ? { title } : {}), cards }) as never

test('dock: 盘是一张卡——key 是 tray:<id>，收起表按它存；盘不参与重启清理', () => {
  assert.equal(dockKey(tray('t1', [])), `${DOCK_TRAY_PREFIX}t1`)
  const cards: never[] = [
    tray('t1', [{ kind: 'cmd', command: 'x' }]),
    { kind: 'cmd', command: 'y' },
  ] as never
  // 盘是家具：重启清理原样保留（它装的都是小卡，里面没有「打开来看的窗口」）
  assert.deepEqual(pruneEphemeralWindows(cards, {}), cards)
})

test('dock: 盘内读到嵌套盘 ⇒ 成员摊平到原位，一张不丢', () => {
  const out = canonicalDockEntries([
    {
      kind: 'tray',
      id: 'outer',
      cards: [
        { kind: 'cmd', command: 'a' },
        { kind: 'tray', id: 'inner', cards: [{ kind: 'cmd', command: 'b' }, { kind: 'shortcut', block: 's1' }] },
        { kind: 'shortcut', block: 's2' },
      ],
    },
  ])
  assert.deepEqual(out, [
    {
      kind: 'tray',
      id: 'outer',
      cards: [
        { kind: 'cmd', command: 'a' },
        { kind: 'cmd', command: 'b' },
        { kind: 'shortcut', block: 's1' },
        { kind: 'shortcut', block: 's2' },
      ],
    },
  ])
})

test('dock: 盘里读到窗口类条目 ⇒ 上提到盘后一位，相遇顺序不变', () => {
  const out = canonicalDockEntries([
    tray('t1', [
      { kind: 'cmd', command: 'a' },
      { kind: 'derived', card: 'calendar' },
      { kind: 'block', block: 'b1' },
      { kind: 'cmd', command: 'b' },
    ]),
    { kind: 'cmd', command: 'after' },
  ])
  assert.deepEqual(out, [
    tray('t1', [
      { kind: 'cmd', command: 'a' },
      { kind: 'cmd', command: 'b' },
    ]),
    { kind: 'derived', card: 'calendar' },
    { kind: 'block', block: 'b1' },
    { kind: 'cmd', command: 'after' },
  ])
})

test('dock: id 立不住的盘 ⇒ 原地摊平成普通条目（降级，不丢卡）', () => {
  const out = canonicalDockEntries([
    { kind: 'tray', cards: [{ kind: 'cmd', command: 'a' }, { kind: 'block', block: 'b1' }] },
    { kind: 'cmd', command: 'b' },
  ])
  assert.deepEqual(out, [{ kind: 'cmd', command: 'a' }, { kind: 'block', block: 'b1' }, { kind: 'cmd', command: 'b' }])
})

test('dock: 同一个 key 只留第一份——顶层与盘内互相去重', () => {
  // 盘里已有这颗快捷 ⇒ 后来的顶层同名卡不收（口径是「这份露面」，不管住哪层）
  assert.deepEqual(
    canonicalDockEntries([
      tray('t1', [{ kind: 'shortcut', block: 's1' }]),
      { kind: 'shortcut', block: 's1' },
      { kind: 'cmd', command: 'x' },
      tray('t2', [{ kind: 'cmd', command: 'x' }]),
    ]),
    [
      tray('t1', [{ kind: 'shortcut', block: 's1' }]),
      { kind: 'cmd', command: 'x' },
      tray('t2', []),
    ],
  )
})

test('dock: 空盘在读路径**保留**（解散是写出侧的规则，读不悄悄删）', () => {
  assert.deepEqual(canonicalDockEntries([tray('t1', []), { kind: 'cmd', command: 'x' }]), [
    tray('t1', []),
    { kind: 'cmd', command: 'x' },
  ])
})

test('dock: 写出侧解散空盘——返回被摘盘的 key，非空盘不动', () => {
  const cards: never[] = [
    tray('empty1', []),
    tray('full', [{ kind: 'cmd', command: 'x' }]),
    tray('empty2', []),
  ] as never
  const removed = dissolveEmptyTrays(cards)
  assert.deepEqual(removed, [`${DOCK_TRAY_PREFIX}empty2`, `${DOCK_TRAY_PREFIX}empty1`])
  assert.deepEqual(cards, [tray('full', [{ kind: 'cmd', command: 'x' }])])
})

test('dock: findDock 是「按 key 找条目」的唯一一份——顶层与盘内都找得到，返回装着它的列表', () => {
  const cards = [
    { kind: 'cmd', command: 'top' },
    tray('t1', [{ kind: 'shortcut', block: 's1' }]),
  ] as never[]
  const top = findDock(cards, 'cmd:top')
  assert.ok(top)
  assert.equal(top.index, 0)
  assert.equal(top.list, cards, '顶层条目返回槽自己的列表')
  const inner = findDock(cards, `${DOCK_SHORTCUT_PREFIX}s1`)
  assert.ok(inner)
  assert.equal(inner.index, 0)
  assert.notEqual(inner.list, cards, '盘内条目返回盘的成员列表——调用方直接在它上面 splice')
  assert.equal(findDock(cards, 'gone'), null)
})

/* --------------------------------------------------------- 小卡短标签（glyph） */

test('小卡短标签：中文取两字，拉丁词取词首字母（不能把「Feature Board」切成「Fe」）', () => {
  assert.equal(tileGlyph('功能看板'), '功能')
  assert.equal(tileGlyph('写作示范'), '写作')
  assert.equal(tileGlyph('Feature Board'), 'FB')
  assert.equal(tileGlyph('Writing Samples'), 'WS')
  assert.equal(tileGlyph('Weekly Review'), 'WR')
  assert.equal(tileGlyph('Automation'), 'A')
  assert.equal(tileGlyph('  '), '')
})

