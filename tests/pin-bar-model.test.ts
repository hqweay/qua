import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import type { MemoryKb } from '../src/core/kb/memory.ts'
import type { Prefs } from '../src/core/infra/workspace.ts'
import type { Registry } from '../src/core/commands/index.ts'
import { blockIdentityIconOf, cmdEntryView, shortcutEntryView, trayEntryView } from '../src/app/wiring/pin-bar-model.ts'
import { pinnableEntries } from '../src/app/wiring/pin-catalog.ts'

const block = (id: string, text: string, props: Record<string, unknown> = {}): Block => ({
  id,
  content: [{ t: 'text', v: text }],
  children: [],
  props,
  created: 1,
  modified: 1,
})

const makeDeps = (
  blocks: Block[],
  decls: Record<string, unknown>[],
  extra: { canGoBack?: () => boolean; canGoForward?: () => boolean; aiRecipes?: unknown[] } = {},
) => {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const declMap = new Map(decls.map((d) => [(d as { name: string }).name, d]))
  const kb = {
    get: (id: string) => byId.get(id),
    automations: () => blocks.filter((b) => (b.props as Record<string, unknown>)._automation !== undefined),
  } as unknown as MemoryKb
  const getRegistry = () =>
    ({
      list: () => decls,
      decl: (name: string) => declMap.get(name),
    }) as unknown as Registry
  const prefs = () => ({ aiRecipes: extra.aiRecipes ?? [] }) as unknown as Prefs
  return { kb, getRegistry, prefs, ...extra }
}

test('入口呈现：快捷块有显式图标就不挂短标签；无显式图标才挂两字', () => {
  const withIcon = block('a1', '写作示范', { _icon: 'lucide:pen-line' })
  const plain = block('a2', '写作示范')
  const deps = makeDeps([withIcon, plain], [])
  const a = shortcutEntryView('a1', deps)
  const b = shortcutEntryView('a2', deps)
  assert.equal(a.icon, 'lucide:pen-line')
  assert.equal(a.glyph, undefined, '有显式图标时槽小卡不再用截取文本做区分')
  assert.equal(b.icon, 'lucide:arrow-up-right')
  assert.equal(b.glyph, '写作', '无显式图标保留两字短标签')
  const gone = shortcutEntryView('nope', deps)
  assert.equal(gone.missing, true)
})

test('入口呈现：快捷块无显式图标时回落到身份图标（日记/图书/图片/视频），普通块仍回箭头', () => {
  const journal = block('j1', '今天', { _date: '2026-12-16' })
  const page = block('p1', '页面', { _aliases: ['页面'], _lists: ['page'] })
  const book = block('b1', '样章', {
    _type: 'core/asset',
    _ref: { root: 'root1', path: 'sample.pdf', mime: 'application/pdf', size: 1, mtime: 1 },
  })
  const epub = block('b2', '电子书', {
    _type: 'core/asset',
    _ref: { root: 'root1', path: 'sample.epub', mime: 'application/epub+zip', size: 1, mtime: 1 },
  })
  const image = block('i1', '图片', {
    _type: 'core/asset',
    _ref: { root: 'root1', path: 'a.png', mime: 'image/png', size: 1, mtime: 1 },
  })
  const video = block('v1', '视频', {
    _type: 'core/asset',
    _ref: { root: 'root1', path: 'a.mp4', mime: 'video/mp4', size: 1, mtime: 1 },
  })
  const plain = block('x1', '普通块')
  const deps = makeDeps([journal, page, book, epub, image, video, plain], [])
  assert.equal(shortcutEntryView('j1', deps).icon, 'lucide:calendar')
  assert.ok((shortcutEntryView('j1', deps).glyph ?? '') !== '', '身份图标回落仍保留短标签区分同类块')
  assert.equal(shortcutEntryView('p1', deps).icon, 'lucide:file')
  assert.equal(shortcutEntryView('b1', deps).icon, 'lucide:book-open')
  assert.equal(shortcutEntryView('b2', deps).icon, 'lucide:book-text')
  assert.equal(shortcutEntryView('i1', deps).icon, 'lucide:image')
  assert.equal(shortcutEntryView('v1', deps).icon, 'lucide:video')
  assert.equal(shortcutEntryView('x1', deps).icon, 'lucide:arrow-up-right')
  assert.equal(blockIdentityIconOf(plain), undefined)
})

test('入口呈现：绑定自动化/AI 配方从目标现算；显式图标同样压掉短标签；目标没了置灰', () => {
  const autoIcon = block('auto1', '每日整理', {
    _automation: { enabled: true, triggers: ['manual'], branches: [{ steps: [] }] },
    _icon: 'lucide:star',
  })
  const autoPlain = block('auto2', '每日整理', {
    _automation: { enabled: true, triggers: ['manual'], branches: [{ steps: [] }] },
  })
  const recipe = {
    id: 'custom/r1',
    name: '我的配方',
    icon: 'lucide:wand',
    output: 'text',
    instruction: 'x',
    context: { blocks: true, children: false, candidates: false, properties: [] },
    budget: { maxBlocks: 1, maxChildren: 1, maxChars: 100 },
  }
  const decls = [
    { name: 'core.automation/run', title: '运行', tile: { icon: 'lucide:bot' }, category: 'c' },
    { name: 'core.ai/summarize', title: '总结', tile: { icon: 'lucide:sparkles' }, category: 'c' },
  ]
  const r2 = { ...recipe, id: 'custom/r2', name: '普通配方', icon: undefined }
  const deps = makeDeps([autoIcon, autoPlain], decls, { aiRecipes: [recipe, r2] })
  const a = cmdEntryView('core.automation/run', { automationId: 'auto1' }, deps)
  assert.equal(a.title, '每日整理')
  assert.equal(a.icon, 'lucide:star')
  assert.equal(a.glyph, undefined)
  assert.equal(a.missing, false)
  const b = cmdEntryView('core.automation/run', { automationId: 'auto2' }, deps)
  assert.equal(b.icon, 'lucide:bot', '无显式目标图标时读命令声明的默认图标，不在视图层写死')
  assert.equal(b.glyph, '每日')
  const r = cmdEntryView('core.ai/summarize', { recipeId: 'custom/r1' }, deps)
  assert.equal(r.title, '我的配方')
  assert.equal(r.icon, 'lucide:wand')
  assert.equal(r.glyph, undefined)
  const rPlain = cmdEntryView('core.ai/summarize', { recipeId: 'custom/r2' }, deps)
  assert.equal(rPlain.icon, 'lucide:sparkles', '配方无图标时读命令声明的默认图标')
  assert.equal(cmdEntryView('core.automation/run', { automationId: 'gone' }, deps).missing, true)
  assert.equal(cmdEntryView('core.ai/summarize', { recipeId: 'gone' }, deps).missing, true)
})

test('入口呈现：前进/后退的置灰跟着导航历史；普通命令按 tile 声明判定', () => {
  const decls = [
    { name: 'core.history/back', title: '后退', tile: { icon: 'lucide:chevron-left' }, category: 'c' },
    { name: 'core.history/forward', title: '前进', tile: { icon: 'lucide:chevron-right' }, category: 'c' },
    { name: 'core.plain', title: '普通', tile: { icon: 'lucide:x' }, category: 'c' },
    { name: 'core.hidden', title: '隐藏', hidden: true, category: 'c' },
  ]
  const noHistory = makeDeps([], decls, { canGoBack: () => false, canGoForward: () => false })
  assert.equal(cmdEntryView('core.history/back', undefined, noHistory).disabled, true)
  assert.equal(cmdEntryView('core.history/forward', undefined, noHistory).disabled, true)
  assert.equal(cmdEntryView('core.plain', undefined, noHistory).disabled, false)
  const hasHistory = makeDeps([], decls, { canGoBack: () => true, canGoForward: () => true })
  assert.equal(cmdEntryView('core.history/back', undefined, hasHistory).disabled, false)
})

test('可固定目录：左右槽与顶栏共用；带 tile 的无参命令、手动自动化、AI 配方；必填参数命令不进裸命令表', () => {
  const auto = block('auto1', '每日整理', {
    _automation: { enabled: true, triggers: ['manual'], branches: [{ steps: [] }] },
  })
  const eventOnly = block('auto2', '打开时整理', {
    _automation: { enabled: true, triggers: [{ on: 'entered', query: { is: 'x' } }], branches: [{ steps: [] }] },
  })
  const decls = [
    { name: 'core.ok', title: '可用', tile: { icon: 'lucide:x' }, category: 'cat' },
    { name: 'core.hidden', title: '隐藏', tile: { icon: 'lucide:x' }, hidden: true, category: 'cat' },
    { name: 'core.need', title: '要参数', tile: { icon: 'lucide:x' }, category: 'cat', args: { required: ['x'] } },
    { name: 'core.automation/run', title: '运行', tile: { icon: 'lucide:bot' }, hidden: true, category: 'cat' },
    { name: 'core.ai/apply-recipe', title: '应用', tile: { icon: 'lucide:magic' }, hidden: true, category: 'cat' },
  ]
  const recipe = {
    id: 'custom/r1',
    name: '我的配方',
    output: 'steps',
    instruction: 'x',
    context: { blocks: true, children: false, candidates: false, properties: [] },
    budget: { maxBlocks: 1, maxChildren: 1, maxChars: 100 },
  }
  const items = pinnableEntries(makeDeps([auto, eventOnly], decls, { aiRecipes: [recipe] }))
  const ids = items.map((i) => i.id)
  assert.ok(ids.includes('cmd/core.ok'))
  assert.ok(!ids.includes('cmd/core.hidden'), '隐藏命令不因带 tile 就进选择器')
  assert.ok(!ids.includes('cmd/core.need'), '必填参数命令不可作为裸入口，绑定调用单独生成')
  const autoItem = items.find((i) => i.id === 'automation/auto1')
  assert.ok(autoItem, '手动自动化应作为绑定调用进目录')
  assert.deepEqual(autoItem!.entry, {
    kind: 'cmd',
    command: 'core.automation/run',
    args: { automationId: 'auto1' },
  })
  assert.equal(autoItem!.icon, 'lucide:bot', '自动化入口默认图标读命令声明')
  assert.ok(!ids.includes('automation/auto2'), '只有事件触发、无手动触发的不进')
  const recipeItem = items.find((i) => i.id === 'recipe/custom/r1')
  assert.ok(recipeItem, 'AI 配方应进目录')
  assert.deepEqual(recipeItem!.entry, {
    kind: 'cmd',
    command: 'core.ai/apply-recipe',
    args: { recipeId: 'custom/r1' },
  })
  assert.equal(recipeItem!.icon, 'lucide:magic', 'AI 配方入口默认图标读命令声明')
})

test('托盘视图：命名用名字、未命名报数量；不再带文字短标签；无显式图标跟首成员，显式优先', () => {
  const tray = { kind: 'tray' as const, id: 't1', title: '常用', cards: [{ kind: 'cmd' as const, command: 'x' }] }
  assert.deepEqual(trayEntryView(tray), { title: '常用', icon: 'lucide:boxes', missing: false, disabled: false })
  assert.equal(trayEntryView({ ...tray, title: undefined }).title, '1 项')
  const deps = makeDeps([], [{ name: 'core.ok', title: '可用', tile: { icon: 'lucide:star' }, category: 'cat' }])
  const autoTray = { ...tray, cards: [{ kind: 'cmd' as const, command: 'core.ok' }] }
  assert.equal(trayEntryView(autoTray, deps).icon, 'lucide:star', '组图标缺省读首成员图标')
  assert.equal(trayEntryView({ ...autoTray, icon: 'lucide:flag' }, deps).icon, 'lucide:flag', '显式组图标压过自动')
})
