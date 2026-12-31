/**
 * 设备状态（`qua.device`）的契约测试：跑**真实现**（`createDeviceStore` ＋ localStorage 适配器 ＋ 内存后端）。
 *
 * 这里钉的是三件上层要依赖的事：
 *   1. 从没存过 ⇒ 默认值（不是 `undefined`，调用方不必到处 `??`）；
 *   2. 存了再读 ⇒ 原样回来（主题／槽宽／钉住的块／折叠表）；
 *   3. 字节坏了 / 是别的后端留下的 ⇒ **回落默认**，不抛、不崩、不进只读态——
 *      设备状态不是内容，没有「打不开」这种状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAssistantSessionRecord, defaultAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import {
  createDeviceStore,
  createLocalStorageAdapter,
  DEFAULT_DOCK,
  DEFAULT_PREFS,
  DEVICE_KEY,
  LIBRARY_STATE_KEY,
  READER_FONT_SCALES,
  codeWrapsOf,
  normalizePrefs,
  normalizeReaderFontScale,
  type LibrarySettingsPort,
  type Prefs,
} from '../src/core/infra/workspace.ts'
import { subjectRelationOrderKey } from '../src/core/storage/prefs.ts'
import { installMemoryLocalStorage, peekMemoryLocalStorage, resetMemoryLocalStorage } from './storage/test-local-storage.ts'

installMemoryLocalStorage()

/** 每个用例换一个键，避免互相看到对方存的偏好 */
let seq = 0
const freshKey = (): string => `${DEVICE_KEY}-test-${++seq}`

const store = (key: string) => createDeviceStore(createLocalStorageAdapter(key))

/** 默认值逐格比（`normalizePrefs` 会带上 `railOpen: undefined`，整对象 deepEqual 会差一个键） */
function assertDefaults(p: Prefs): void {
  assert.equal(p.theme, 'system')
  assert.equal(p.readerFontScale, 1, '阅读字号缺省为标准档')
  assert.equal(p.badgeOpen, false)
  assert.equal(p.enterStyle, 'roam', 'Enter 拆块默认 Roam 风格')
  assert.equal(p.imageAvif, false, '图片 AVIF 转换缺省关闭')
  assert.equal(p.linkTitleOnPaste, false, '粘贴链接自动取标题缺省关闭')
  assert.deepEqual(p.palettePins, [], '面板固定缺省为空')
  assert.deepEqual(p.dock, {
    left: {
      open: true,
      width: null,
      tabs: [{
        id: 'home',
        title: '',
        solo: null,
        cards: [
          { kind: 'cmd', command: 'core.page/new' },
          { kind: 'cmd', command: 'core.journal/prev' },
          { kind: 'derived', card: 'library' },
          { kind: 'derived', card: 'calendar' },
          { kind: 'derived', card: 'belongs' },
        ],
      }],
      activeTab: 'home',
    },
    right: {
      open: true,
      width: null,
      // 右槽默认只剩回收站
      tabs: [{ id: 'home', title: '', solo: null, cards: [{ kind: 'derived', card: 'trash' }] }],
      activeTab: 'home',
    },
    topbar: {
      leftTools: [
        { kind: 'cmd', command: 'core.history/back' },
        { kind: 'cmd', command: 'core.history/forward' },
      ],
      middleTools: [
        { kind: 'cmd', command: 'core.search/open' },
        { kind: 'cmd', command: 'core.journal/today' },
        { kind: 'cmd', command: 'core.card/open' },
        { kind: 'cmd', command: 'core.command-palette/show' },
        { kind: 'cmd', command: 'core.settings/open' },
      ],
      rightTools: [],
    },
    collapsedCards: {},
    pinnedCards: {},
    windowFolds: {},
    seededDefaults: 5,
  })
}

test('device: 从没存过 ⇒ 默认偏好与空折叠表（调用方不必再兜底）', async () => {
  resetMemoryLocalStorage()
  const loaded = await store(freshKey()).load()
  assertDefaults(loaded.prefs)
  assert.deepEqual(loaded.folded, {}, '没有折叠记录 ＝ 全展开')
})

test('device: 更新已读版本只收字符串；缺字段回空串', () => {
  assert.equal(normalizePrefs(undefined).updatesSeenVersion, '')
  assert.equal(normalizePrefs({ updatesSeenVersion: '9.9.9' }).updatesSeenVersion, '9.9.9')
  assert.equal(normalizePrefs({ updatesSeenVersion: 42 as unknown as string }).updatesSeenVersion, '')
})

test('device: Enter 拆块风格只认两档，缺省或坏值回 Roam', () => {
  assert.equal(normalizePrefs(undefined).enterStyle, 'roam')
  assert.equal(normalizePrefs({ enterStyle: 'logseq' }).enterStyle, 'logseq')
  assert.equal(normalizePrefs({ enterStyle: 'roam' }).enterStyle, 'roam')
  assert.equal(normalizePrefs({ enterStyle: 'yes' as unknown as 'roam' }).enterStyle, 'roam')
})

test('device: 图片 AVIF 转换只认布尔值，缺省或坏值回到关闭', () => {
  assert.equal(normalizePrefs(undefined).imageAvif, false)
  assert.equal(normalizePrefs({ imageAvif: true }).imageAvif, true)
  assert.equal(normalizePrefs({ imageAvif: 'yes' as unknown as boolean }).imageAvif, false)
})

test('device: 粘贴链接自动取标题只认布尔值，缺省或坏值回到关闭', () => {
  assert.equal(normalizePrefs(undefined).linkTitleOnPaste, false)
  assert.equal(normalizePrefs({ linkTitleOnPaste: true }).linkTitleOnPaste, true)
  assert.equal(normalizePrefs({ linkTitleOnPaste: 'yes' as unknown as boolean }).linkTitleOnPaste, false)
})

test('device: 阅读字号是三档设备偏好，坏值与越界吸附到最近档', () => {
  assert.equal(normalizePrefs(undefined).readerFontScale, 1, '缺省标准档')
  assert.equal(normalizePrefs({ readerFontScale: 0.85 }).readerFontScale, 0.85)
  assert.equal(normalizePrefs({ readerFontScale: 1.2 }).readerFontScale, 1.2)
  assert.equal(normalizePrefs({ readerFontScale: 0.5 }).readerFontScale, 0.85, '越小越靠最小档')
  assert.equal(normalizePrefs({ readerFontScale: 9 }).readerFontScale, 1.2, '越大越靠最大档')
  assert.equal(normalizePrefs({ readerFontScale: 1.05 }).readerFontScale, 1, '两档之间取最近')
  assert.equal(normalizePrefs({ readerFontScale: 'x' as unknown as number }).readerFontScale, 1)
  assert.equal(normalizeReaderFontScale(Number.NaN), 1)
  assert.deepEqual([...READER_FONT_SCALES], [0.85, 1, 1.2])
})

test('device: 派生栏的看法是设备状态：坏键/坏值丢掉，允许的两档留下', () => {
  const p = normalizePrefs({
    mountViews: {
      'block:b1:refs': 'table',
      'block:b1:mentions': 'table',
      'block:b1:same': 'outline',
      'journal:refs': 'table',
      // 坏值/坏键：丢掉（不是回退成某个值 —— 「没选过」是另一件事）
      'block:b2:refs': 'list',
      'block:b3:refs': 42,
      '': 'table',
    } as unknown as Prefs['mountViews'],
  })
  assert.deepEqual(p.mountViews, {
    'block:b1:refs': 'table',
    'block:b1:mentions': 'table',
    'block:b1:same': 'outline',
    'journal:refs': 'table',
  })
  assert.deepEqual(normalizePrefs({ mountViews: ['nope'] as unknown as Prefs['mountViews'] }).mountViews, {}, '不是对象 ⇒ 空')
  assert.deepEqual(normalizePrefs(undefined).mountViews, {}, '缺字段 ⇒ 空')
})

test('标题关系顺序按库、方向与标题分开，只保留有意义的排序，逐格去重保序', () => {
  assert.deepEqual(normalizePrefs(undefined).subjectRelationOrders, {})
  const prefs = normalizePrefs({
    subjectRelationOrders: {
      'lib:parents:a': ['p2', '', 'p1', 'p2', 3],
      ':children:a': ['c2', 'c1'],
      'lib:parents:': ['p1', 'p2'],
      'lib:other:a': ['p1', 'p2'],
      'lib:children:b': ['c1', 'c1'],
      'lib:parents:b': 'bad',
    } as unknown as Prefs['subjectRelationOrders'],
  })
  assert.deepEqual(prefs.subjectRelationOrders, { 'lib:parents:a': ['p2', 'p1'], ':children:a': ['c2', 'c1'] })
})

test('device: 目录排序偏好是面闭集、值两档；default 不落盘', () => {
  const p = normalizePrefs({
    directorySorts: {
      page: 'name',
      automation: 'time',
      tag: 'default', // 坏值（default 不写盘）⇒ 丢掉
      schema: 42, // 坏值 ⇒ 丢掉
      nope: 'name', // 坏键（面闭集之外）⇒ 丢掉
    } as unknown as Prefs['directorySorts'],
  })
  assert.deepEqual(p.directorySorts, { page: 'name', automation: 'time' })
  assert.deepEqual(normalizePrefs({ directorySorts: ['nope'] } as unknown as Partial<Prefs>).directorySorts, {}, '不是对象 ⇒ 空')
  assert.deepEqual(normalizePrefs(undefined).directorySorts, {}, '缺字段 ⇒ 空')
})

test('device: 面板固定是库态 id 列表：非空串才收、去重、保序', () => {
  const p = normalizePrefs({ palettePins: ['a', 'b', 'a', '', 3] as unknown as Prefs['palettePins'] })
  assert.deepEqual(p.palettePins, ['a', 'b'])
  assert.deepEqual(normalizePrefs(undefined).palettePins, [], '缺字段 ⇒ 空')
})

test('device: 不折行的代码块只记「不折」这一档（缺省折行，坏值丢掉）', () => {
  const p = normalizePrefs({
    codeNoWrap: {
      a: true,
      // 坏值/坏键：丢掉 ⇒ 那一块回到折行（折行是缺省，不必显式记 true）
      b: false,
      c: 'yes',
      '': true,
    },
  } as unknown as Partial<Prefs>)
  assert.deepEqual(p.codeNoWrap, { a: true }, '只收 true；false 与「不在表里」同义')
  assert.equal(codeWrapsOf(p, 'a'), false, '记下的这一块横滚')
  assert.equal(codeWrapsOf(p, 'nope'), true, '没记的块缺省折行')
  assert.equal(codeWrapsOf(normalizePrefs(undefined), 'x'), true, '从没存过也折行')
})

test('device: 筛选预设只收名字/条件完整的项，条件 canonical 化', () => {
  const p = normalizePrefs({
    filterPresets: [
      { id: 'a', name: ' 任务 ', where: { tag: 'task' } },
      { id: 'b', name: '', where: { tag: 'task' } },
      { id: 'c', name: '坏条件', where: { nope: true } },
      { id: 'a', name: '重复 id', where: { tag: 'other' } },
    ],
  } as unknown as Partial<Prefs>)
  assert.deepEqual(p.filterPresets, [{ id: 'a', name: '任务', where: { tag: 'task' } }])
  assert.deepEqual(normalizePrefs(undefined).filterPresets, [], '缺字段 ⇒ 空')
})

test('device: 保存的搜索原样保留查询串；id/query 必需，重复查询只留第一条', () => {
  const p = normalizePrefs({
    savedSearches: [
      { id: 'a', query: '  同步  ', name: '  同步旧名  ' },
      { id: 'b', query: '同步' }, // 同一查询：丢掉
      { id: 'a', query: '另一条' }, // 同一 id：丢掉
      { id: 'c', query: '&项目&' }, // 未来的作用域语法：保存层不拆、不改写
      { id: 'd', query: '   ' },
      { id: 42, query: '坏 id' },
    ],
  } as unknown as Partial<Prefs>)
  assert.deepEqual(p.savedSearches, [
    { id: 'a', query: '同步', name: '同步旧名' },
    { id: 'c', query: '&项目&' },
  ])
  assert.deepEqual(normalizePrefs(undefined).savedSearches, [], '缺字段 ⇒ 空')
})


test('device: 新默认卡只补一次——用户移出后，下一次装载不再复活', () => {
  const oldDock = {
    left: {
      open: true,
      width: null,
      tabs: [{ id: 'home', title: '', solo: null, cards: [{ kind: 'derived' as const, card: 'belongs' as const }] }],
      activeTab: 'home',
    },
    right: DEFAULT_DOCK.right,
    collapsedCards: {},
    pinnedCards: {},
  }
  const first = normalizePrefs({ dock: oldDock })
  assert.deepEqual(
    first.dock.left.tabs[0]?.cards.map((e) => (e.kind === 'cmd' ? e.command : e.kind === 'derived' ? e.card : '')),
    ['library', 'belongs'],
    '老布局首次装载只补库卡（设置按钮已住顶栏默认入口条）',
  )
  assert.deepEqual(
    first.dock.topbar.leftTools.map((e) => (e.kind === 'cmd' ? e.command : e.kind)),
    ['core.history/back', 'core.history/forward'],
    '缺 topbar 这一格的旧设备状态只播种一次新默认红区',
  )
  assert.deepEqual(
    first.dock.topbar.middleTools.map((e) => (e.kind === 'cmd' ? e.command : e.kind)),
    [
      'core.search/open',
      'core.journal/today',
      'core.card/open',
      'core.command-palette/show',
      'core.settings/open',
    ],
    '第二行中间命令条默认搜索/今天/复习/命令面板/设置',
  )
  assert.deepEqual(first.dock.topbar.rightTools, [], '顶部右侧入口区默认空（只有 … 添加入口）')
  assert.equal(first.dock.seededDefaults, 5, '播种版本位升到 5；非桌面路径不播种助手')

  const removed = normalizePrefs({
    dock: {
      ...first.dock,
      left: {
        ...first.dock.left,
        tabs: [{
          ...first.dock.left.tabs[0]!,
          cards: first.dock.left.tabs[0]!.cards.filter((e) => e.kind === 'derived' && e.card === 'belongs'),
        }],
      },
    },
  })
  assert.deepEqual(
    removed.dock.left.tabs[0]?.cards.map((e) => (e.kind === 'cmd' ? e.command : e.kind === 'derived' ? e.card : '')),
    ['belongs'],
    '版本位已记 ⇒ 用户移出的默认卡不许自己回来',
  )
})

test('device: 存了再读 ⇒ 主题／槽宽／钉住都原样回来', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const s = store(key)
  const saved = await s.save({
    prefs: {
      ...DEFAULT_PREFS,
      theme: 'dark',
      dock: {
        left: {
          open: false,
          width: 312,
          cards: [{ kind: 'derived', card: 'belongs' }, { kind: 'block', block: 'b1' }, { kind: 'block', block: 'b2' }],
        },
        right: { open: true, width: null, cards: [{ kind: 'derived', card: 'trash' }] },
        collapsedCards: { trash: true },
        solo: { left: 'b1', right: null },
      },
    },
    folded: { b1: true, b2: true },
  })
  assert.equal(saved.ok, true)

  const loaded = await s.load()
  assert.equal(loaded.prefs.theme, 'dark')
  assert.deepEqual(loaded.prefs.dock.left.tabs[0]?.cards, [
    { kind: 'derived', card: 'library' },
    { kind: 'derived', card: 'belongs' }, { kind: 'block', block: 'b1' }, { kind: 'block', block: 'b2' },
  ], '旧布局首次装载补新默认卡；之后版本位会记住，不再补')
  assert.deepEqual(loaded.prefs.dock.topbar, DEFAULT_DOCK.topbar, '缺 topbar 的旧库播种默认入口')
  assert.deepEqual(loaded.prefs.dock.right.tabs[0]?.cards, [{ kind: 'derived', card: 'trash' }])
  assert.deepEqual(loaded.prefs.dock.collapsedCards, { trash: true })
  assert.equal(loaded.prefs.dock.left.tabs[0]?.solo, 'b1')
  assert.equal(loaded.prefs.dock.right.tabs[0]?.solo, null)
  assert.deepEqual(loaded.folded, { b1: true, b2: true })
})

test('device: 用户键位覆盖存了再读原样回来；坏形状（空身份 / 非键位值）丢掉', () => {
  const p = normalizePrefs({
    keys: {
      'core.history/undo|null': 'mod+u',
      'core.history/redo|null': null,
      '': 'mod+x',
      bad: 42,
    },
  })
  assert.deepEqual(p.keys, { 'core.history/undo|null': 'mod+u', 'core.history/redo|null': null }, '空身份与非键位值不进偏好')
  const roundTrip = normalizePrefs({ ...p, railOpen: undefined })
  assert.deepEqual(roundTrip.keys, p.keys)
})

test('device: 缺字段只补默认（与库无关：旧字节里没有的键不崩）', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const port = createLocalStorageAdapter(key)
  await port.commit({
    changes: [],
    payload: JSON.stringify({ prefs: { theme: 'light' } }),
    savedAt: 1,
  })
  const loaded = await store(key).load()
  assert.equal(loaded.prefs.theme, 'light')
  assert.deepEqual(loaded.prefs.dock, DEFAULT_PREFS.dock)
  assert.deepEqual(loaded.folded, {}, '缺这一格 ⇒ 空表，不是 `undefined`')
})

test('device: 旧设备状态的 `pins` 只在 `cards` 缺失时并入一次（不复活已删的窗口）', async () => {
  resetMemoryLocalStorage()
  const legacy = freshKey()
  await createLocalStorageAdapter(legacy).commit({
    changes: [],
    payload: JSON.stringify({ prefs: { dock: { left: { open: true, pins: ['a', 'b'] } } } }),
    savedAt: 1,
  })
  assert.deepEqual((await store(legacy).load()).prefs.dock.left.tabs[0]?.cards, [
    ...DEFAULT_DOCK.left.tabs[0]!.cards,
    { kind: 'block', block: 'a' },
    { kind: 'block', block: 'b' },
  ])

  // `cards` 一旦存在就只认它：旧 `pins` 里剩下的 id 不回来
  const next = freshKey()
  await createLocalStorageAdapter(next).commit({
    changes: [],
    payload: JSON.stringify({
      prefs: {
        dock: {
          left: { open: true, pins: ['a', 'b'], cards: ['belongs', 'calendar', 'a'] },
        },
      },
    }),
    savedAt: 1,
  })
  assert.deepEqual((await store(next).load()).prefs.dock.left.tabs[0]?.cards, [
    { kind: 'derived', card: 'library' },
    { kind: 'derived', card: 'belongs' },
    { kind: 'derived', card: 'calendar' },
    { kind: 'block', block: 'a' },
  ])
})

test('device: 旧 `pins` 并进来的块窗口就是已 pin（重启清理不碰它们）；缺字段 ⇒ 空 pin 表', async () => {
  resetMemoryLocalStorage()
  const legacy = freshKey()
  await createLocalStorageAdapter(legacy).commit({
    changes: [],
    payload: JSON.stringify({ prefs: { dock: { left: { open: true, pins: ['a'] } } } }),
    savedAt: 1,
  })
  const loaded = await store(legacy).load()
  assert.deepEqual(loaded.prefs.dock.pinnedCards, { 'left:home:a': true }, '旧 pins 按当前摆放键落盘')

  // 没有 `pins` 也没有 `pinnedCards` 的旧字节 ⇒ 空 pin 表（非 pin 窗口交给启动清理）
  const bare = freshKey()
  await createLocalStorageAdapter(bare).commit({
    changes: [],
    payload: JSON.stringify({ prefs: { theme: 'light' } }),
    savedAt: 1,
  })
  assert.deepEqual((await store(bare).load()).prefs.dock.pinnedCards, {})
})

test('device: 同一块左右两槽各自的块窗口与 pin 独立归一；旧扁平 pin 键迁成摆放键', () => {
  const p = normalizePrefs({
    dock: {
      ...DEFAULT_DOCK,
      left: {
        open: true,
        width: null,
        tabs: [{ id: 'home', title: '', solo: null, cards: [{ kind: 'block', block: 'b1' }, { kind: 'block', block: 'b1' }] }],
        activeTab: 'home',
      },
      right: {
        open: true,
        width: null,
        tabs: [{ id: 'home', title: '', solo: null, cards: [{ kind: 'block', block: 'b1' }] }],
        activeTab: 'home',
      },
      pinnedCards: { b1: true },
    },
  } as unknown as Partial<Prefs>)
  assert.deepEqual(p.dock.left.tabs[0]!.cards, [{ kind: 'block', block: 'b1' }], '同一页签内仍只留一份块窗口')
  assert.deepEqual(p.dock.right.tabs[0]!.cards, [{ kind: 'block', block: 'b1' }], '左右两槽可各有一份同一块窗口')
  assert.deepEqual(p.dock.pinnedCards, { 'left:home:b1': true, 'right:home:b1': true }, '旧扁平 pin 键迁到每份摆放')
})

test('device: `pinnedCards` 存了再读原样回来；坏形状（非 true 值／非对象）丢掉', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const s = store(key)
  const saved = await s.save({
    prefs: { ...DEFAULT_PREFS, dock: { ...DEFAULT_PREFS.dock, pinnedCards: { b1: true } } },
    folded: {},
  })
  assert.equal(saved.ok, true)
  assert.deepEqual((await s.load()).prefs.dock.pinnedCards, { b1: true })

  const bad = freshKey()
  await createLocalStorageAdapter(bad).commit({
    changes: [],
    payload: JSON.stringify({ prefs: { dock: { pinnedCards: { b1: false, b2: 'yes', '': true } } } }),
    savedAt: 1,
  })
  assert.deepEqual((await store(bad).load()).prefs.dock.pinnedCards, {})
})

test('device: `windowFolds` 按摆放存了再读原样回来（库侧 dock 整格与设备字节都带）', async () => {
  resetMemoryLocalStorage()
  const folds = { 'left:home:b1': { folded: { a: true }, bodyFolded: { body: true } } }
  const prefs = { ...DEFAULT_PREFS, dock: { ...DEFAULT_PREFS.dock, windowFolds: folds } }

  const lib = fakeLibrary()
  const desktop = createDeviceStore(createLocalStorageAdapter(freshKey()), lib.port)
  assert.equal((await desktop.save({ prefs, folded: {}, bodyFolded: {} })).ok, true)
  assert.deepEqual((await desktop.load()).prefs.dock.windowFolds, folds)
  const persisted = JSON.parse(lib.map.get(LIBRARY_STATE_KEY)!) as { dock?: { windowFolds?: unknown } }
  assert.deepEqual(persisted.dock?.windowFolds, folds, 'windowFolds 随库侧 dock 整格落盘')

  const web = store(freshKey())
  assert.equal((await web.save({ prefs, folded: {}, bodyFolded: {} })).ok, true)
  assert.deepEqual((await web.load()).prefs.dock.windowFolds, folds, 'Web 无库面时随设备字节落盘')
})

test('device: 块窗口同一块可留在左右两槽（同页签内仍去重）；旧无实例内置卡/快捷仍跨侧去重；solo 指向不在本槽的 id ⇒ 清空', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  await createLocalStorageAdapter(key).commit({
    changes: [],
    payload: JSON.stringify({
      prefs: {
        dock: {
          left: { open: true, cards: ['belongs', 'a'] },
          right: { open: true, cards: ['a', 'trash'] },
          solo: { left: 'zzz', right: 'a' },
        },
      },
    }),
    savedAt: 1,
  })
  const dock = (await store(key).load()).prefs.dock
  assert.deepEqual(dock.left.tabs[0]?.cards, [
    { kind: 'derived', card: 'library' },
    { kind: 'derived', card: 'belongs' },
    { kind: 'block', block: 'a' },
  ])
  assert.deepEqual(
    dock.right.tabs[0]?.cards,
    [{ kind: 'block', block: 'a' }, { kind: 'derived', card: 'trash' }],
    '块窗口左右各有自己的摆放；内置卡仍保留左先到先得',
  )
  assert.deepEqual([dock.left.tabs[0]?.solo, dock.right.tabs[0]?.solo], [null, 'a'], '块窗口在右侧保留后 solo 目标有效；左侧无效目标清空')
})

test('device: 派生/工具卡多实例跨侧/同 tab 并存；旧无实例条目仍按原 key 去重', async () => {
  const leftCards = [
    { kind: 'derived' as const, card: 'calendar' as const, instance: 'l1' },
    { kind: 'derived' as const, card: 'calendar' as const, instance: 'l2' },
    { kind: 'utility' as const, face: 'search' as const, instance: 's1' },
    { kind: 'utility' as const, face: 'search' as const, instance: 's2' },
  ]
  const rightCards = [
    { kind: 'derived' as const, card: 'calendar' as const, instance: 'r1' },
    { kind: 'utility' as const, face: 'search' as const, instance: 'r3' },
    { kind: 'derived' as const, card: 'trash' as const },
  ]
  const p = normalizePrefs({
    dock: {
      ...DEFAULT_DOCK,
      left: { open: true, width: null, tabs: [{ id: 'home', title: '', solo: null, cards: leftCards }], activeTab: 'home' },
      right: { open: true, width: null, tabs: [{ id: 'home', title: '', solo: null, cards: rightCards }], activeTab: 'home' },
      collapsedCards: { 'calendar@l1': true, 'utility:search@s1': true },
    },
  } as unknown as Partial<Prefs>)
  assert.deepEqual(p.dock.left.tabs[0]!.cards, leftCards, '同一 tab 多实例全部保留')
  assert.deepEqual(p.dock.right.tabs[0]!.cards, rightCards, '跨侧同面不同实例并存；旧无实例条目原样')
  assert.equal(p.dock.collapsedCards['calendar@l1'], true)
  assert.equal(p.dock.collapsedCards['utility:search@s1'], true)

  // 旧落盘无 instance：沿用旧语义（同 key 跨侧只留左边先到的那份）
  const legacy = normalizePrefs({
    dock: {
      ...DEFAULT_DOCK,
      left: { open: true, width: null, tabs: [{ id: 'home', title: '', solo: null, cards: [{ kind: 'derived', card: 'calendar' }] }], activeTab: 'home' },
      right: {
        open: true,
        width: null,
        tabs: [{ id: 'home', title: '', solo: null, cards: [{ kind: 'derived', card: 'calendar' }, { kind: 'utility', face: 'search' }] }],
        activeTab: 'home',
      },
    },
  } as unknown as Partial<Prefs>)
  assert.deepEqual(legacy.dock.right.tabs[0]!.cards, [{ kind: 'utility', face: 'search' }], '旧无实例 key 仍跨侧去重')

  // 存盘再读：可选 instance 字段原样回来
  resetMemoryLocalStorage()
  const key = freshKey()
  const s = store(key)
  assert.equal((await s.save({ prefs: p, folded: {} })).ok, true)
  assert.deepEqual((await s.load()).prefs.dock.left.tabs[0]!.cards, leftCards)
  assert.deepEqual((await s.load()).prefs.dock.right.tabs[0]!.cards, rightCards)
})

test('device: 折叠表只留 `true`（坏键 / false / 空 key 一律丢），整格坏 ⇒ 空表', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const port = createLocalStorageAdapter(key)
  await port.commit({
    changes: [],
    // `false` 与「不在表里」是同一件事；留着它就会出现「表里有这行、但它是展开的」第三态
    payload: JSON.stringify({ prefs: {}, folded: { b1: true, b2: false, '': true, b3: 1, b4: 'true' } }),
    savedAt: 1,
  })
  assert.deepEqual((await store(key).load()).folded, { b1: true }, '一个坏键不该连累整张表')

  // 整格不是对象：设备状态没有「打不开」分支，只是当作全展开
  for (const bad of [[], 'x', 0, null, true]) {
    const k = freshKey()
    await createLocalStorageAdapter(k).commit({
      changes: [],
      payload: JSON.stringify({ prefs: {}, folded: bad }),
      savedAt: 1,
    })
    assert.deepEqual((await store(k).load()).folded, {}, `folded=${JSON.stringify(bad)} 应回空表`)
  }
})

test('device: 偏好与折叠表互不连累：一格坏了只回落那一格', async () => {
  resetMemoryLocalStorage()
  const save = async (payload: unknown): Promise<string> => {
    const k = freshKey()
    await createLocalStorageAdapter(k).commit({ changes: [], payload: JSON.stringify(payload), savedAt: 1 })
    return k
  }

  // 偏好坏、折叠表好 ⇒ 偏好回默认，折叠记录还在
  const a = await store(await save({ prefs: 'x', folded: { b1: true } })).load()
  assertDefaults(a.prefs)
  assert.deepEqual(a.folded, { b1: true })

  // 折叠表坏、偏好好 ⇒ 全展开，主题仍是用户选的那一档
  const b = await store(await save({ prefs: { theme: 'dark' }, folded: { b1: false } })).load()
  assert.equal(b.prefs.theme, 'dark')
  assert.deepEqual(b.folded, {})
})

test('device: 顶栏入口三区读回原样；空区保留（删光不复活默认）；跨区同一条只留先出现的一区', () => {
  const empty = normalizePrefs({ dock: { ...DEFAULT_DOCK, topbar: { left: [], right: [] } as unknown as Prefs['dock']['topbar'] } })
  assert.deepEqual(empty.dock.topbar, { leftTools: [], middleTools: [], rightTools: [] }, '空入口条是用户选择，不能再播种默认')

  const bound = { kind: 'cmd' as const, command: 'core.automation/run', args: { automationId: 'a1' } }
  const dedup = normalizePrefs({
    dock: {
      ...DEFAULT_DOCK,
      topbar: {
        leftTools: [{ kind: 'cmd', command: 'x' }, { kind: 'shortcut', block: 't1' }],
        rightTools: [{ kind: 'cmd', command: 'x' }, { kind: 'cmd', command: 'top' }],
        left: [{ kind: 'cmd', command: 'x' }, { kind: 'shortcut', block: 's1' }],
        right: [
          bound,
          { kind: 'shortcut', block: 't1' },
          { kind: 'cmd', command: 'y' },
          {
            kind: 'tray',
            id: 'tray-dup',
            title: '盘',
            cards: [{ kind: 'cmd', command: 'x' }, { kind: 'cmd', command: 'z' }],
          },
        ],
      } as unknown as Prefs['dock']['topbar'],
    },
  })
  assert.deepEqual(dedup.dock.topbar, {
    leftTools: [{ kind: 'cmd', command: 'x' }, { kind: 'shortcut', block: 't1' }],
    middleTools: [
      { kind: 'shortcut', block: 's1' },
      bound,
      { kind: 'cmd', command: 'y' },
      { kind: 'tray', id: 'tray-dup', title: '盘', cards: [{ kind: 'cmd', command: 'z' }] },
    ],
    rightTools: [{ kind: 'cmd', command: 'top' }],
  }, '顶部左区 → 第二行中间 → 顶部右区依次去重（旧下行左/右段并入中间命令条）；盘内只摘重复成员不连坐，绑定参数保留')

  const legacy = normalizePrefs({ dock: { ...DEFAULT_DOCK, topbar: [{ kind: 'cmd', command: 'z' }] as unknown as Prefs['dock']['topbar'] } })
  assert.deepEqual(legacy.dock.topbar, { leftTools: [], middleTools: [{ kind: 'cmd', command: 'z' }], rightTools: [] }, '旧数组形状读成第二行中间命令条，不再加默认')
})

test('device: 旧默认顶栏六项只迁一次到新默认三区；用户自定义、盘与已迁后改回的布局不动', () => {
  const legacyDefault = {
    seededDefaults: 3,
    left: DEFAULT_DOCK.left,
    right: DEFAULT_DOCK.right,
    collapsedCards: {},
    pinnedCards: {},
    topbar: {
      left: [
        { kind: 'cmd', command: 'core.history/back' },
        { kind: 'cmd', command: 'core.history/forward' },
        { kind: 'cmd', command: 'core.search/open' },
        { kind: 'cmd', command: 'core.journal/today' },
        { kind: 'cmd', command: 'core.command-palette/show' },
        { kind: 'cmd', command: 'core.settings/open' },
      ],
      right: [],
    },
  }
  const migrated = normalizePrefs({ dock: legacyDefault })
  assert.deepEqual(migrated.dock.topbar, DEFAULT_DOCK.topbar, '原默认用户应看到顶部左区=后退/前进、顶部右区=搜索/今天/面板/设置')
  assert.equal(migrated.dock.seededDefaults, 5)

  const migratedAgain = normalizePrefs({ dock: migrated.dock })
  assert.deepEqual(migratedAgain.dock.topbar, DEFAULT_DOCK.topbar, '版本位 5 后再次装载不再迁移')

  // 迁完后用户主动把左区清空、旧六项摆回：版本位已记，不得再悄悄搬回左区；旧下行段并进顶部右区
  const movedBack = normalizePrefs({
    dock: {
      ...migrated.dock,
      topbar: { leftTools: [], left: legacyDefault.topbar.left, right: [] } as unknown as Prefs['dock']['topbar'],
    },
  })
  assert.deepEqual(movedBack.dock.topbar, { leftTools: [], middleTools: legacyDefault.topbar.left, rightTools: [] }, '迁后改回是用户选择，不再二次迁移')

  const tray = {
    kind: 'tray' as const,
    id: 't-ray',
    title: '常用',
    cards: [{ kind: 'shortcut' as const, block: 's1' }],
  }
  const custom = normalizePrefs({
    dock: {
      ...legacyDefault,
      topbar: {
        left: [legacyDefault.topbar.left[2]!, tray, legacyDefault.topbar.left[0]!],
        right: [legacyDefault.topbar.left[5]!],
      } as unknown as Prefs['dock']['topbar'],
    },
  })
  assert.deepEqual(custom.dock.topbar, {
    leftTools: [],
    middleTools: [legacyDefault.topbar.left[2]!, tray, legacyDefault.topbar.left[0]!, legacyDefault.topbar.left[5]!],
    rightTools: [],
  }, '自定义顺序、盘与右端设置原样保留进第二行中间命令条，不被默认迁移覆盖')

  const desktopOld = normalizePrefs({
    dock: {
      ...legacyDefault,
      seededDefaults: 2,
      topbar: {
        left: legacyDefault.topbar.left,
        right: [{ kind: 'cmd', command: 'core.ai/batch' }],
      } as unknown as Prefs['dock']['topbar'],
    },
  }, { desktop: true })
  assert.deepEqual(desktopOld.dock.topbar, DEFAULT_DOCK.topbar, '旧桌面默认（仅播种过助手）摘助手后同样迁到新默认')
  assert.equal(desktopOld.dock.seededDefaults, 5)
})

test('device: `cmd:` 与块窗口可以同时出现在两槽（块按摆放共存，不再全局唯一）', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  await store(key).save({
    prefs: {
      ...DEFAULT_PREFS,
      dock: {
        left: { open: true, width: null, cards: [{ kind: 'cmd', command: 'core.journal/today' }, { kind: 'derived', card: 'belongs' }] },
        right: { open: true, width: null, cards: [{ kind: 'cmd', command: 'core.journal/today' }, { kind: 'derived', card: 'trash' }] },
        collapsedCards: {},
        solo: { left: null, right: null },
      },
    },
    folded: {},
  })
  const dock = (await store(key).load()).prefs.dock
  assert.deepEqual(dock.left.tabs[0]?.cards, [
    { kind: 'cmd', command: 'core.journal/today' },
    { kind: 'derived', card: 'library' },
    { kind: 'derived', card: 'belongs' },
  ])
  assert.deepEqual(
    dock.right.tabs[0]?.cards,
    [{ kind: 'cmd', command: 'core.journal/today' }, { kind: 'derived', card: 'trash' }],
    '命令不是块，不参与去重；块窗口每份摆放各自保留',
  )
})

test('device: 左右槽去重摊平一层：同一颗快捷卡不该同时躺在两槽的盘里；盘空了解散', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  await store(key).save({
    prefs: {
      ...DEFAULT_PREFS,
      dock: {
        left: {
          open: true,
          width: null,
          cards: [{ kind: 'shortcut', block: 's1' }, { kind: 'shortcut', block: 's2' }, { kind: 'derived', card: 'belongs' }],
        },
        right: {
          open: true,
          width: null,
          cards: [
            {
              kind: 'tray',
              id: 't1',
              title: '收着',
              cards: [{ kind: 'shortcut', block: 's1' }, { kind: 'cmd', command: 'core.page/new' }],
            },
            { kind: 'tray', id: 't2', cards: [{ kind: 'shortcut', block: 's2' }] },
          ],
        },
        collapsedCards: {},
        solo: { left: null, right: null },
      },
    },
    folded: {},
  })
  const dock = (await store(key).load()).prefs.dock
  // s1/s2 都在左槽已有：右槽盘里那几份被摘走；t1 还剩 cmd、t2 全被摘走 ⇒ 空盘解散
  assert.deepEqual(dock.right.tabs[0]?.cards, [
    {
      kind: 'tray',
      id: 't1',
      title: '收着',
      cards: [{ kind: 'cmd', command: 'core.page/new' }],
    },
  ])
})

test('device: 坏字节 / 别的后端的字节 ⇒ 回默认，不抛也不改写原字节', async () => {
  resetMemoryLocalStorage()
  const brokenKey = freshKey()
  globalThis.localStorage.setItem(brokenKey, '{oops')
  assertDefaults((await store(brokenKey).load()).prefs)
  assert.equal(peekMemoryLocalStorage(brokenKey), '{oops', '读坏时不许顺手覆盖（留给用户自己救）')

  const foreignKey = freshKey()
  globalThis.localStorage.setItem(foreignKey, JSON.stringify({ some: 'other-backend' }))
  const foreign = await store(foreignKey).load()
  assertDefaults(foreign.prefs)
  assert.deepEqual(foreign.folded, {})
})

/* ------------------------------------------------------------ 库侧状态（库的 settings 表） */

/** 判据：引用块 id 或指涉某个库布局的状态跟着库走（dock／折叠／露面视图／日记栏）；纯外观与设备能力留设备。 */

const fakeLibrary = (): { map: Map<string, string>; port: LibrarySettingsPort } => {
  const map = new Map<string, string>()
  return {
    map,
    port: {
      get: async (k) => map.get(k) ?? null,
      set: async (k, v) => {
        map.set(k, v)
        return { ok: true as const }
      },
    },
  }
}

const assistantEntriesOf = (dock: Prefs['dock']): Array<{ kind: 'cmd'; command: string }> =>
  [...dock.topbar.leftTools, ...dock.topbar.middleTools, ...dock.topbar.rightTools].filter(
    (e): e is { kind: 'cmd'; command: string } => e.kind === 'cmd' && e.command === 'core.ai/batch',
  )

/** 版本 1 的库侧布局：库卡已被用户删掉，顶栏可替换成用户已有入口 */
const versionOneDock = (topbar: unknown = DEFAULT_DOCK.topbar): Prefs['dock'] => ({
  ...DEFAULT_DOCK,
  seededDefaults: 1,
  left: {
    ...DEFAULT_DOCK.left,
    tabs: [{
      ...DEFAULT_DOCK.left.tabs[0]!,
      cards: DEFAULT_DOCK.left.tabs[0]!.cards.filter((e) => !(e.kind === 'derived' && e.card === 'library')),
    }],
  },
  topbar: topbar as Prefs['dock']['topbar'],
})

test('device: Web 路径布局不变（缺省不播种、旧设备状态与旧助手入口原样）', async () => {
  resetMemoryLocalStorage()
  const fresh = await store(freshKey()).load()
  assert.deepEqual(fresh.prefs.dock.topbar, DEFAULT_DOCK.topbar, 'Web 缺省顶栏为新默认两区，不带桌面助手')
  assert.equal(assistantEntriesOf(fresh.prefs.dock).length, 0, 'Web 不得播种助手')
  assert.equal(fresh.prefs.dock.seededDefaults, 5)

  resetMemoryLocalStorage()
  const key = freshKey()
  await createLocalStorageAdapter(key).commit({
    changes: [],
    payload: JSON.stringify({
      prefs: {
        dock: versionOneDock({ left: [], right: [] }),
      },
    }),
    savedAt: 1,
  })
  const legacy = await store(key).load()
  assert.deepEqual(legacy.prefs.dock.topbar, { leftTools: [], middleTools: [], rightTools: [] }, '用户空顶栏保留为空')
  assert.equal(assistantEntriesOf(legacy.prefs.dock).length, 0, 'Web 从版本 1 读起也不补助手')
  assert.equal(legacy.prefs.dock.seededDefaults, 5, '形状归一记录当前播种版本，但不做桌面播种')

  const webOld = normalizePrefs({
    dock: {
      ...DEFAULT_DOCK,
      seededDefaults: 2,
      topbar: { left: [], right: [{ kind: 'cmd', command: 'core.ai/batch' }] } as unknown as Prefs['dock']['topbar'],
    },
  })
  assert.deepEqual(
    webOld.dock.topbar,
    { leftTools: [], middleTools: [{ kind: 'cmd', command: 'core.ai/batch' }], rightTools: [] },
    'Web 不清理旧顶栏助手入口（旧下行右段并入第二行中间命令条）',
  )
})

test('device: 桌面首次加载不再播种助手；保存后再开仍为空', async () => {
  resetMemoryLocalStorage()
  const lib = fakeLibrary()
  const s = createDeviceStore(createLocalStorageAdapter(freshKey()), lib.port)
  const first = await s.load()
  assert.deepEqual(first.prefs.dock.topbar, DEFAULT_DOCK.topbar, '桌面缺省顶栏为新默认两区且不播种助手')
  assert.equal(assistantEntriesOf(first.prefs.dock).length, 0)
  assert.equal(first.prefs.dock.seededDefaults, 5)

  assert.equal((await s.save(first)).ok, true)
  const persisted = JSON.parse(lib.map.get(LIBRARY_STATE_KEY)!) as { dock?: { seededDefaults?: unknown } }
  assert.equal(persisted.dock?.seededDefaults, 5, '播种版本随库侧布局落盘')
  const second = await s.load()
  assert.equal(assistantEntriesOf(second.prefs.dock).length, 0, '再次打开不得出现助手入口')
  assert.deepEqual(second.prefs.dock.topbar, DEFAULT_DOCK.topbar)
})

test('device: 桌面版本 1 升级不补助手、不复活库卡，用户其它入口保持', async () => {
  resetMemoryLocalStorage()
  const lib = fakeLibrary()
  lib.map.set(LIBRARY_STATE_KEY, JSON.stringify({ dock: versionOneDock(), folded: {} }))
  const s = createDeviceStore(createLocalStorageAdapter(freshKey()), lib.port)
  const upgraded = await s.load()
  assert.equal(
    upgraded.prefs.dock.left.tabs.some((t) => t.cards.some((e) => e.kind === 'derived' && e.card === 'library')),
    false,
    '版本 1 用户删掉的库卡不得被版本 3 播种复活',
  )
  assert.deepEqual(upgraded.prefs.dock.topbar, DEFAULT_DOCK.topbar, '版本 1 默认顶栏升级为新默认两区且不补助手')
  assert.equal(upgraded.prefs.dock.seededDefaults, 5)
  assert.equal((await s.save(upgraded)).ok, true)
  assert.equal(assistantEntriesOf((await s.load()).prefs.dock).length, 0, '升级保存后再开仍不播种')

  resetMemoryLocalStorage()
  const withEntry = fakeLibrary()
  withEntry.map.set(LIBRARY_STATE_KEY, JSON.stringify({
    dock: versionOneDock({
      left: [
        { kind: 'cmd', command: 'core.ai/batch' },
        { kind: 'cmd', command: 'core.settings/open' },
        { kind: 'cmd', command: 'core.search/open' },
      ],
      right: [],
    }),
    folded: {},
  }))
  const existing = await createDeviceStore(createLocalStorageAdapter(freshKey()), withEntry.port).load()
  assert.deepEqual(
    existing.prefs.dock.topbar.middleTools,
    [{ kind: 'cmd', command: 'core.settings/open' }, { kind: 'cmd', command: 'core.search/open' }],
    '旧顶栏助手入口一并摘除，用户其它入口保持原顺序并并入第二行中间命令条',
  )
  assert.deepEqual(existing.prefs.dock.topbar.leftTools, [], '旧自定义顶栏左区为空，不被默认迁移搬动')
  assert.equal(assistantEntriesOf(existing.prefs.dock).length, 0)
})

test('device: 桌面旧版本已播种助手只摘一次，盘内与其它布局保留；版本 3 后再固定不被清理', async () => {
  resetMemoryLocalStorage()
  const lib = fakeLibrary()
  const assistant = { kind: 'cmd' as const, command: 'core.ai/batch' }
  const settings = { kind: 'cmd' as const, command: 'core.settings/open' }
  const today = { kind: 'cmd' as const, command: 'core.journal/today' }
  const shortcut = { kind: 'shortcut' as const, block: 'blk1' }
  lib.map.set(LIBRARY_STATE_KEY, JSON.stringify({
    dock: {
      ...DEFAULT_DOCK,
      seededDefaults: 2,
      topbar: {
        left: [shortcut, settings],
        right: [
          today,
          assistant,
          { kind: 'tray', id: 't1', title: '组', cards: [assistant, { kind: 'cmd', command: 'core.search/open' }] },
          { kind: 'tray', id: 't2', cards: [assistant] },
        ],
      },
    },
    folded: {},
  }))
  const s = createDeviceStore(createLocalStorageAdapter(freshKey()), lib.port)
  const upgraded = await s.load()
  assert.deepEqual(
    upgraded.prefs.dock.topbar.leftTools,
    [],
    '旧自定义顶栏左区为空',
  )
  assert.deepEqual(
    upgraded.prefs.dock.topbar.middleTools,
    [
      shortcut,
      settings,
      today,
      { kind: 'tray', id: 't1', title: '组', cards: [{ kind: 'cmd', command: 'core.search/open' }] },
    ],
    '旧下行左/右段并入第二行中间命令条；只摘助手条目：其它入口与非空盘保留，空盘一并收走',
  )
  assert.equal(assistantEntriesOf(upgraded.prefs.dock).length, 0)
  assert.equal(upgraded.prefs.dock.seededDefaults, 5)

  const readded = normalizePrefs({
    dock: {
      ...upgraded.prefs.dock,
      topbar: { ...upgraded.prefs.dock.topbar, rightTools: [...upgraded.prefs.dock.topbar.rightTools, assistant] },
    },
  }, { desktop: true })
  assert.deepEqual(
    readded.dock.topbar.rightTools,
    [assistant],
    '版本 3 之后用户自行固定助手不再被清理',
  )
  assert.equal((await s.save(upgraded)).ok, true)
  const reopened = await s.load()
  assert.equal(assistantEntriesOf(reopened.prefs.dock).length, 0, '清理结果保存后不会复活')
})

test('库侧状态：dock/折叠/露面视图/日记栏**只**从库侧读；qua.device 里的旧值不再被读（孤儿化）', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  // 设备键里留着一份「别库的孤儿」：换库前的旧 dock 与折叠表
  await createLocalStorageAdapter(key).commit({
    changes: [],
    payload: JSON.stringify({
      prefs: { dock: { left: { open: false, width: 99, cards: [{ kind: 'derived', card: 'belongs' }] } } },
      folded: { stale: true },
    }),
    savedAt: 1,
  })
  const lib = fakeLibrary()
  const loaded = await createDeviceStore(createLocalStorageAdapter(key), lib.port).load()
  assert.deepEqual(loaded.folded, {}, '折叠表跟库走：库侧没有 ⇒ 空（不捡设备键里的孤儿）')
  assert.equal(loaded.prefs.dock.left.open, true, 'dock 跟库走：库侧没有 ⇒ 默认（不是孤儿值）')
  assert.equal(loaded.prefs.dock.left.width, null)
})

test('库侧状态：存了再读，库格从库侧回来；主题等设备格仍从设备键回来', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const lib = fakeLibrary()
  const s = createDeviceStore(createLocalStorageAdapter(key), lib.port)
  const saved = await s.save({
    prefs: {
      ...DEFAULT_PREFS,
      theme: 'dark',
      dock: { ...DEFAULT_DOCK, left: { open: false, width: 260, tabs: [{ ...DEFAULT_DOCK.left.tabs[0]!, cards: [...DEFAULT_DOCK.left.tabs[0]!.cards] }] } },
      mountViews: { 'journal:refs': 'table' },
      mountGroups: { 'journal:refs': 'tag' },
      directorySorts: { page: 'name' },
      journalMounts: [{ id: 'j1', kind: 'derived', source: 'refs' }],
      palettePins: ['a1'],
      savedSearches: [{ id: 's1', query: '&任务&' }],
    },
    folded: { b1: true },
  })
  assert.equal(saved.ok, true)

  // 库侧字节确实落在库的 settings（这份键的第一个消费者）
  const raw = lib.map.get(LIBRARY_STATE_KEY)
  assert(typeof raw === 'string', '库侧状态应当写进库的 settings')
  const parsed = JSON.parse(raw!) as { dock?: unknown; folded?: unknown; mountViews?: unknown; mountGroups?: unknown; directorySorts?: unknown; journalMounts?: unknown; palettePins?: unknown; savedSearches?: unknown }
  assert.deepEqual(parsed.folded, { b1: true })
  assert.deepEqual(parsed.mountViews, { 'journal:refs': 'table' })
  assert.deepEqual(parsed.mountGroups, { 'journal:refs': 'tag' }, '派生栏分组是库主语：写进库面')
  assert.deepEqual(parsed.directorySorts, { page: 'name' })
  assert.deepEqual(parsed.journalMounts, [{ id: 'j1', kind: 'derived', source: 'refs' }])
  assert.deepEqual(parsed.palettePins, ['a1'])
  assert.deepEqual(parsed.savedSearches, [{ id: 's1', query: '&任务&' }])
  assert.ok((parsed.dock as { left?: { width?: unknown } }).left?.width === 260, 'dock 整格一起走（不拆形状）')

  // 设备字节只装本机主语字段：库主语字段不再双写（即使它们仍留在 state 对象里）
  const deviceEnvelope = JSON.parse(peekMemoryLocalStorage(key)!) as {
    data?: { prefs?: Record<string, unknown>; folded?: unknown; bodyFolded?: unknown }
  }
  const deviceRaw = deviceEnvelope.data!
  assert.equal(typeof deviceRaw.prefs, 'object')
  for (const field of ['dock', 'mountViews', 'mountGroups', 'directorySorts', 'journalMounts', 'palettePins', 'savedSearches', 'libraryKeys', 'aiRecipes']) {
    assert.equal(field in deviceRaw.prefs!, false, `设备字节不应写库主语字段 ${field}`)
  }
  assert.equal(deviceRaw.prefs!.theme, 'dark', '本机主语字段仍在设备字节')
  assert.equal('folded' in deviceRaw, false, '折叠表是库主语：不进设备字节')
  assert.equal('bodyFolded' in deviceRaw, false)

  // 把设备键换成一份**没有**这些库格的字节：库格仍从库侧回来，主题跟着设备键走
  await createLocalStorageAdapter(key).commit({
    changes: [],
    payload: JSON.stringify({ prefs: { theme: 'light' } }),
    savedAt: 2,
  })
  const loaded = await s.load()
  assert.equal(loaded.prefs.theme, 'light', '主题是设备格：从设备键回来')
  assert.equal(loaded.prefs.dock.left.open, false, 'dock 是库格：从库侧回来')
  assert.equal(loaded.prefs.dock.left.width, 260)
  assert.deepEqual(loaded.folded, { b1: true })
  assert.deepEqual(loaded.prefs.mountViews, { 'journal:refs': 'table' })
  assert.deepEqual(loaded.prefs.mountGroups, { 'journal:refs': 'tag' }, '派生栏分组是库格：从库侧回来')
  assert.deepEqual(loaded.prefs.directorySorts, { page: 'name' }, '目录排序偏好是库格：从库侧回来')
  assert.deepEqual(loaded.prefs.journalMounts, [{ id: 'j1', kind: 'derived', source: 'refs' }])
  assert.deepEqual(loaded.prefs.palettePins, ['a1'], '面板固定是库格：从库侧回来')
  assert.deepEqual(loaded.prefs.savedSearches, [{ id: 's1', query: '&任务&' }], '保存的搜索是库格：从库侧回来')
})

test('库侧状态：AI 配方与默认配方跟库；旧库缺字段回空（内置配方由代码兜底）', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const lib = fakeLibrary()
  const s = createDeviceStore(createLocalStorageAdapter(key), lib.port)
  const recipe = {
    id: 'custom/tidy',
    name: 'Tidy',
    system: 'You tidy blocks.',
    instruction: 'Tidy these blocks.',
    context: { blocks: true, children: true, candidates: false, properties: [] },
    budget: { maxBlocks: 20, maxChildren: 6, maxChars: 80 },
  }
  const saved = await s.save({
    prefs: { ...DEFAULT_PREFS, aiRecipes: [recipe], aiMenuRecipes: ['builtin/icon', recipe.id] },
    folded: {},
  })
  assert.equal(saved.ok, true)
  const raw = lib.map.get(LIBRARY_STATE_KEY)
  assert(typeof raw === 'string')
  const parsed = JSON.parse(raw!) as { aiRecipes?: unknown; aiMenuRecipes?: unknown }
  assert.deepEqual(parsed.aiRecipes, [recipe])
  assert.deepEqual(parsed.aiMenuRecipes, ['builtin/icon', recipe.id])

  const loaded = await s.load()
  assert.deepEqual(loaded.prefs.aiRecipes, [recipe])
  assert.deepEqual(loaded.prefs.aiMenuRecipes, ['builtin/icon', recipe.id])

  // 旧库 settings 没有这两格：空数组/空表，内置配方由 recipe.ts 的 builtins 兜底
  const legacy = fakeLibrary()
  legacy.map.set(LIBRARY_STATE_KEY, JSON.stringify({ dock: DEFAULT_DOCK }))
  const old = await createDeviceStore(createLocalStorageAdapter(freshKey()), legacy.port).load()
  assert.deepEqual(old.prefs.aiRecipes, [])
  assert.equal(old.prefs.aiMenuRecipes, undefined)
})

test('库侧状态：库编排冲突记录跟库走（不写设备字节）；缺字段回空', async () => {
  resetMemoryLocalStorage()
  const key = freshKey()
  const lib = fakeLibrary()
  const s = createDeviceStore(createLocalStorageAdapter(key), lib.port)
  const conflict = {
    id: 'c1',
    cellKey: 'l:pageMode',
    value: 'document',
    hlc: { wall: 10, counter: 0, dev: 'dev-a' },
    carrier: { dev: 'dev-a', seq: 2 },
  }
  const saved = await s.save({ prefs: DEFAULT_PREFS, folded: {}, conflicts: [conflict] })
  assert.equal(saved.ok, true)
  const raw = JSON.parse(lib.map.get(LIBRARY_STATE_KEY)!) as { conflicts?: unknown }
  assert.deepEqual(raw.conflicts, [conflict], '冲突记录是库主语：进库面')
  const envelope = JSON.parse(peekMemoryLocalStorage(key)!) as { data?: { conflicts?: unknown } }
  assert.equal(envelope.data!.conflicts, undefined, '设备字节不写库编排冲突')
  const loaded = await s.load()
  assert.deepEqual(loaded.conflicts, [conflict], '从库面读回冲突')

  const legacy = fakeLibrary()
  legacy.map.set(LIBRARY_STATE_KEY, JSON.stringify({ dock: DEFAULT_DOCK, folded: {} }))
  const old = await createDeviceStore(createLocalStorageAdapter(freshKey()), legacy.port).load()
  assert.deepEqual(old.conflicts, [], '旧库缺字段 ⇒ 空数组')
})

test('device: AI 配方坏项与旧形状丢掉；菜单配方只收非空串', () => {
  const recipe = {
    id: 'custom/ok',
    name: 'Ok',
    system: 'Pick icons.',
    instruction: 'Pick an icon.',
    context: { blocks: true, children: true, candidates: false, properties: [] },
    budget: { maxBlocks: 20, maxChildren: 6, maxChars: 80 },
  }
  const p = normalizePrefs({
    aiRecipes: [recipe, { ...recipe, id: '' }, { ...recipe, id: 'builtin/icon' }, { ...recipe, id: 'custom/legacy', scene: 'icon', kind: 'icon' }],
    aiMenuRecipes: ['builtin/organize', 'custom/ok', 'custom/ok', '', 7],
  })
  assert.deepEqual(p.aiRecipes, [recipe], '旧形状（scene/kind）整条作废，不让图标配方按步骤跑')
  assert.deepEqual(p.aiMenuRecipes, ['builtin/organize', 'custom/ok'], '去重并丢掉空/非字符串')
  assert.equal(normalizePrefs({}).aiMenuRecipes, undefined, '缺省＝交给消费方用两条内置')
})

test('标题关系排序只存本机，跨库同名块、同块两侧和不同标题在并发保存后均能恢复', async () => {
  const key = freshKey()
  const lib = fakeLibrary()
  const open = () => createDeviceStore(createLocalStorageAdapter(key), lib.port)
  const a = open()
  const b = open()
  const [left, right] = await Promise.all([a.load(), b.load()])
  const upper = subjectRelationOrderKey('lib', 'a', 'parents')
  const lower = subjectRelationOrderKey('lib', 'a', 'children')
  const other = subjectRelationOrderKey('lib', 'b', 'parents')
  const anotherLibrary = subjectRelationOrderKey('lib2', 'a', 'parents')
  left.prefs.subjectRelationOrders[upper] = ['p2', 'p1']
  left.prefs.subjectRelationOrders[other] = ['p1', 'p2']
  right.prefs.subjectRelationOrders[lower] = ['c2', 'c1']
  right.prefs.subjectRelationOrders[anotherLibrary] = ['p1', 'p2']
  const saved = await Promise.all([a.save(left), b.save(right)])
  assert.ok(saved.every(result => result.ok))
  assert.equal('subjectRelationOrders' in JSON.parse(lib.map.get(LIBRARY_STATE_KEY)!), false)
  const reopened = await open().load()
  assert.deepEqual(reopened.prefs.subjectRelationOrders, {
    'lib:parents:a': ['p2', 'p1'], 'lib:parents:b': ['p1', 'p2'],
    'lib:children:a': ['c2', 'c1'], 'lib2:parents:a': ['p1', 'p2'],
  })
  delete left.prefs.subjectRelationOrders[upper]
  assert.equal((await a.save(left)).ok, true)
  delete reopened.prefs.subjectRelationOrders[upper]
  assert.deepEqual((await open().load()).prefs.subjectRelationOrders, reopened.prefs.subjectRelationOrders)
})

test('设备跨窗：改语言和退出不抹掉另一窗的会话或模型设置，明确清空后也不复活', async () => {
  const key = freshKey()
  const open = () => createDeviceStore(createLocalStorageAdapter(key), fakeLibrary().port)
  const a = open()
  const b = open()
  const left = await a.load()
  const right = await b.load()
  const chat = createAssistantSessionRecord({ id: 'one', now: 1, materials: { kind: 'explicit', scope: [] } })
  chat.draft = 'unsent'
  chat.selectedModel = 'cfg:test'
  chat.messages = [{ question: 'Q', text: 'A', sources: [] }]
  left.prefs.assistantSessions = { activeId: chat.id, sessions: [chat] }
  left.prefs.ai = { ...left.prefs.ai, globalSystemPrompt: 'demo' }
  assert.equal((await a.save(left)).ok, true)
  right.prefs.locale = 'en'
  assert.equal((await b.save(right)).ok, true)
  assert.equal((await b.save(right)).ok, true)
  const stale = open()
  const before = await stale.load()
  assert.deepEqual(before.prefs.assistantSessions, left.prefs.assistantSessions)
  assert.equal(before.prefs.ai.globalSystemPrompt, 'demo')
  left.prefs.assistantSessions = defaultAssistantSessions()
  delete left.prefs.ai.globalSystemPrompt
  assert.equal((await a.save(left)).ok, true)
  before.prefs.theme = 'dark'
  assert.equal((await stale.save(before)).ok, true)
  const after = await open().load()
  assert.deepEqual(after.prefs.assistantSessions, defaultAssistantSessions())
  assert.equal(after.prefs.ai.globalSystemPrompt, undefined)
  assert.equal(after.prefs.locale, 'en')
  assert.equal(after.prefs.theme, 'dark')
})

test('设备跨窗：并发写不同偏好互不覆盖，重复保存只比较本窗基线', async () => {
  const key = freshKey()
  const open = () => createDeviceStore(createLocalStorageAdapter(key), fakeLibrary().port)
  const a = open()
  const b = open()
  const [left, right] = await Promise.all([a.load(), b.load()])
  left.prefs.theme = 'dark'
  right.prefs.locale = 'en'
  const results = await Promise.all([a.save(left), b.save(right)])
  assert.ok(results.every(result => result.ok))
  const first = await open().load()
  assert.equal(first.prefs.theme, 'dark')
  assert.equal(first.prefs.locale, 'en')
  left.prefs.badgeOpen = true
  right.prefs.imageAvif = true
  await a.save(left)
  await b.save(right)
  const second = await open().load()
  assert.equal(second.prefs.theme, 'dark')
  assert.equal(second.prefs.locale, 'en')
  assert.equal(second.prefs.badgeOpen, true)
  assert.equal(second.prefs.imageAvif, true)
})

test('设备跨窗：设备写失败不推进本窗基线，重试保留另一窗期间写入的值', async () => {
  const key = freshKey()
  const bytes = createLocalStorageAdapter(key)
  let fail = true
  const a = createDeviceStore({
    ...bytes,
    commit: async batch => fail ? { ok: false, error: 'failed' } : bytes.commit(batch),
  }, fakeLibrary().port)
  const b = createDeviceStore(createLocalStorageAdapter(key), fakeLibrary().port)
  const left = await a.load()
  const right = await b.load()
  left.prefs.theme = 'dark'
  assert.equal((await a.save(left)).ok, false)
  right.prefs.locale = 'en'
  assert.equal((await b.save(right)).ok, true)
  fail = false
  assert.equal((await a.save(left)).ok, true)
  const saved = await b.load()
  assert.equal(saved.prefs.theme, 'dark')
  assert.equal(saved.prefs.locale, 'en')
})

test('设备跨窗：等锁也计入 settle，在途编辑跟下一批提交', async () => {
  const key = freshKey()
  const bytes = createLocalStorageAdapter(key)
  const lock = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const s = createDeviceStore({
    ...bytes,
    withWriteLock: async write => {
      entered.resolve()
      await lock.promise
      return write()
    },
  }, fakeLibrary().port)
  const state = await s.load()
  state.prefs.theme = 'dark'
  const saving = s.save(state)
  let settled = false
  const waiting = s.settle().then(() => { settled = true })
  await entered.promise
  state.prefs.locale = 'en'
  const follow = s.save(state)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(peekMemoryLocalStorage(key), null)
  lock.resolve()
  await waiting
  assert.equal((await saving).ok, true)
  assert.equal((await follow).ok, true)
  const saved = await s.load()
  assert.equal(saved.prefs.theme, 'dark')
  assert.equal(saved.prefs.locale, 'en')
})

test('设备跨窗：读取最新设备值失败时不能拿旧快照覆盖，重试再合并', async () => {
  const key = freshKey()
  const bytes = createLocalStorageAdapter(key)
  let fail = false
  const a = createDeviceStore({
    ...bytes,
    load: async () => fail ? { status: 'storage-error', error: 'unavailable' } : bytes.load!(),
  }, fakeLibrary().port)
  const b = createDeviceStore(createLocalStorageAdapter(key), fakeLibrary().port)
  const left = await a.load()
  const right = await b.load()
  right.prefs.locale = 'en'
  assert.equal((await b.save(right)).ok, true)
  const before = peekMemoryLocalStorage(key)
  left.prefs.theme = 'dark'
  fail = true
  assert.equal((await a.save(left)).ok, false)
  assert.equal(peekMemoryLocalStorage(key), before)
  fail = false
  assert.equal((await a.save(left)).ok, true)
  const saved = await b.load()
  assert.equal(saved.prefs.theme, 'dark')
  assert.equal(saved.prefs.locale, 'en')
})

test('库侧状态：库侧写失败 ⇒ save 如实报失败（不许假装存上了）', async () => {
  resetMemoryLocalStorage()
  const failing: LibrarySettingsPort = {
    get: async () => null,
    set: async () => ({ ok: false as const, error: new Error('settings write failed') }),
  }
  const s = createDeviceStore(createLocalStorageAdapter(freshKey()), failing)
  const r = await s.save({ prefs: DEFAULT_PREFS, folded: {} })
  assert.equal(r.ok, false, '库侧写不进去必须如实报')
})

test('库侧状态：库写失败不推进增量基线', async () => {
  resetMemoryLocalStorage()
  let raw = JSON.stringify({ quickNoteLast: { journal: 'note-before' } })
  let fail = true
  const changes: string[] = []
  const library: LibrarySettingsPort = {
    get: async () => raw,
    set: async (_key, value, delta) => {
      changes.push(delta ?? '')
      if (fail) {
        fail = false
        return { ok: false as const, error: 'settings write failed' }
      }
      raw = value
      return { ok: true as const }
    },
  }
  const s = createDeviceStore(createLocalStorageAdapter(freshKey()), library)
  const state = await s.load()
  state.prefs.quickNoteLast = { journal: 'note-a' }
  assert.equal((await s.save(state)).ok, false)
  state.prefs.quickNoteLast = { journal: 'note-before' }
  assert.equal((await s.save(state)).ok, true)
  assert.ok(JSON.parse(changes[0]!).some((cell: { key: string }) => cell.key === 'l:quickNoteLast:journal'))
  assert.deepEqual(JSON.parse(changes[1]!), [], '失败前的基线不前移，撤回原值不产生误更新')
})

test('老板键偏好：缺字段/坏形状回默认，合法值归一并保留', () => {
  assert.equal(DEFAULT_PREFS.bossKey, 'mod+alt+b')
  assert.equal(normalizePrefs(undefined).bossKey, 'mod+alt+b')
  assert.equal(normalizePrefs({ bossKey: 42 as unknown as string }).bossKey, 'mod+alt+b')
  assert.equal(normalizePrefs({ bossKey: 'mod+q' }).bossKey, 'mod+alt+b', '保留键不进偏好')
  assert.equal(normalizePrefs({ bossKey: 'Shift + Alt + Mod + J' }).bossKey, 'mod+alt+shift+j')
})

test('日记日期写法：缺省空串、只收字符串并削外层空白', () => {
  assert.equal(normalizePrefs(undefined).journalDateFormat, '')
  assert.equal(normalizePrefs({ journalDateFormat: '  yyyy-MM-dd ' }).journalDateFormat, 'yyyy-MM-dd')
  assert.equal(normalizePrefs({ journalDateFormat: 42 as unknown as string }).journalDateFormat, '')
  assert.equal(
    normalizePrefs({ journalDateFormat: 'yyyy HH' }).journalDateFormat,
    'yyyy HH',
    '语法不合法不在形状层判死：回显要保留，渲染侧回落默认',
  )
})

test('`@` 最近选中：坏项丢掉、去重、封顶 50；缺字段 ⇒ 空', () => {
  assert.deepEqual(normalizePrefs(undefined).recentMentions, [], '缺字段 ⇒ 空')
  const p = normalizePrefs({
    recentMentions: ['a', 'a', '', 42 as unknown as string, 'b', null as unknown as string],
  } as unknown as Partial<Prefs>)
  assert.deepEqual(p.recentMentions, ['a', 'b'], '非空串才收，保持首次出现的顺序')
  const many = normalizePrefs({
    recentMentions: Array.from({ length: 80 }, (_, i) => `id-${i}`),
  } as unknown as Partial<Prefs>)
  assert.equal(many.recentMentions.length, 50, '封顶 50（与 noteRecentMention 一致）')
  assert.deepEqual(
    normalizePrefs({ recentMentions: 'nope' } as unknown as Partial<Prefs>).recentMentions,
    [],
    '不是数组 ⇒ 空',
  )
})
