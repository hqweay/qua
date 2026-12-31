/**
 * 03 菜单 / 05 焦点与空状态 / 06 动效 验收契约（设计稿 C 已认可方向）。
 *
 * 钉住会静默退化的点：首屏斜杠常用 6 项＋完整旧菜单入口、旧全量一条不少；
 * 键帽样式、26 行高/8 圆角、指针离开全不亮；灰环 2px 外扩、空态四件套；
 * 100/150/400/120 时长、克制默认、丰富只给树行/卡片、减弱动态直接到位。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createTriggers, type TriggerDeps } from '../src/app/retrieval/triggers.ts'
import { mkBlock, type CtxKeys } from '../src/core/index.ts'
import { getLocale, setLocale } from '../src/core/infra/msg.ts'
import { registerHooks } from 'node:module'
import { transformSync } from 'esbuild'
import type { BlockEditor } from '../src/view/editor/editor.ts'
import type { AtomPopoverDeps } from '../src/app/wiring/atom-popovers.ts'
import type { Row } from '../src/ui/overlay/layers.ts'
import { GROUP_TITLE_KEYS, groupTitle } from '../src/ui/overlay/group-titles.ts'

// Node 的 strip-only 不支持编辑器使用的构造器参数属性。
const hooks = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context)
    if (!url.endsWith('.ts') || loaded.source === undefined) return loaded
    return { format: 'module', shortCircuit: true, source: transformSync(String(loaded.source), { loader: 'ts' }).code }
  },
})
const { TriggerOps } = await import('../src/view/editor/trigger-ops.ts')
const { setupAtomPopovers } = await import('../src/app/wiring/atom-popovers.ts')
hooks.deregister()

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const zhAll = read('src/core/infra/msg.ts')
const enAll = ['1', '2', '3', '4'].map((n) => read(`src/core/infra/msg-en-${n}.ts`)).join('\n')
const zhMsg = (k: string): boolean => zhAll.includes(`'${k}':`)
const enMsg = (k: string): boolean => enAll.includes(`'${k}':`)

const tokens = read('src/styles/tokens.css')
const primitives = read('src/styles/primitives.css')
const overlays = read('src/styles/overlays.css')
const layers = read('src/ui/overlay/layers.ts')
const retrieval = read('src/app/wiring/retrieval.ts')
const triggersSrc = read('src/app/retrieval/triggers.ts')
const emptySrc = read('src/ui/chrome/empty-state.ts')

function slashSource(extra: Partial<TriggerDeps> = {}): (q: string, opts?: { full?: boolean }) => Row[] {
  const deps: TriggerDeps = {
    forest: () => [],
    ctx: () => ({ editorTextFocus: true }) as unknown as CtxKeys,
    keyHints: () => new Map([['core.editor/insert-page-ref', '⌘⇧K']]),
    shortcutHint: '↵ ⌥↵ ⇧↵',
    newPageAltHint: '',
    selfBlockId: () => null,
    refCount: () => 0,
    recentIds: () => [],
    slashAutomations: () => [],
    ...extra,
  }
  const trigger = createTriggers(deps).get('/')
  assert.ok(trigger, '触发表有 /')
  return trigger.source
}

test('斜杠待办按抹掉触发词后的占位判定，常用、完整与搜索菜单同一落点且不改命令', () => {
  for (const [text, offset, child, label] of [
    ['/', 1, false, '将本行设为待办项'],
    ['/待办', 3, false, '将本行设为待办项'],
    ['正文 /待办', 6, false, '在下方插入待办项'],
    ['/待办后文', 3, false, '在下方插入待办项'],
    ['/', 1, true, '在下方插入待办项'],
  ] as const) {
    const b = mkBlock(text)
    if (child) b.children.push(mkBlock('子'))
    const ops = new TriggerOps({
      caretBlock: () => b.id, store: { find: () => b }, doc: { roots: [b] },
      sel: { aBlock: b.id, aOff: offset }, probe: { isComposing: false },
    } as unknown as BlockEditor)
    const source = slashSource({ blankAfterTrigger: () => ops.blankAfterTrigger() })
    for (const rows of [source(''), source('', { full: true }), source('待办')]) {
      const todo = rows.find((r) => (r.args as { type?: string } | undefined)?.type === 'todo')
      assert.equal(todo?.label, label, text)
      assert.equal(todo?.keyHint, undefined, '插入勾选项不借用任务状态自动化的键帽')
      assert.deepEqual(todo?.pick, { kind: 'command', command: 'core.editor/insert-block', args: { type: 'todo' } })
      if (todo?.parts) assert.equal(todo.parts.map((p) => p.text).join(''), label)
    }
  }
})

test('标签提及用本处别名，取消归属用主名，两条命令分别只指向原子或本行标签', () => {
  const tag = mkBlock('', { props: { _aliases: ['项目', '简称'], _lists: ['tag'] } })
  const host = mkBlock('', { props: { _tags: [tag.id] } })
  const run = { id: 'mention', t: 'ref', to: tag.id, flavor: 'tag', anchor: '简称' } as const
  host.content = [run]
  const blocks = new Map([[host.id, host], [tag.id, tag]])
  let rows: Row[] = []
  const menu = setupAtomPopovers({
    getEd: () => ({ findRun: () => ({ run }) }),
    getMainEd: () => ({ store: { index: { blocks } } }),
    getWs: () => ({ blocks: [host, tag] }),
    showMenu: (req: { extraRows: Row[] }) => { rows = req.extraRows },
  } as unknown as AtomPopoverDeps)
  menu.handleAtomMenu({ blockId: host.id, runId: run.id, to: tag.id }, {} as HTMLElement, {} as DOMRect)
  const inline = rows.find((r) => r.command === 'core.editor/remove-atom')
  const membership = rows.find((r) => r.command === 'core.tags/remove')
  assert.equal(inline?.label, '移除正文中的 #简称')
  assert.deepEqual(inline?.args, { atomId: run.id })
  assert.equal(membership?.label, '取消本行的「项目」标签')
  assert.deepEqual(membership?.args, { blockId: host.id, tagId: tag.id })
  const locale = getLocale()
  try {
    setLocale('en')
    Object.assign(run, { anchor: '#Project' })
    menu.handleAtomMenu({ blockId: host.id, runId: run.id, to: tag.id }, {} as HTMLElement, {} as DOMRect)
    assert.equal(rows.find((r) => r.command === 'core.editor/remove-atom')?.label, 'Remove #Project from the text')
    assert.equal(rows.find((r) => r.command === 'core.tags/remove')?.label, 'Remove the “项目” tag from this line')
  } finally {
    setLocale(locale)
  }
})

test('03 菜单：首屏常用六项 + 清晰键帽，分组「常用 / 结构」，末尾保留完整旧菜单入口', () => {
  const src = slashSource()
  const rows = src('')
  const full = rows.find((r) => r.id === 'slash/full-menu')
  assert.ok(full, '末尾有「完整菜单（旧版，命令全保留）」入口')
  assert.equal(full.label, '完整菜单（旧版，命令全保留）')
  assert.equal(full.chevron, true, '入口画行尾箭头')
  assert.equal(full.keepOpen, true, '点入口不关菜单，原地换成全量')
  const common = rows.filter((r) => r !== full)
  assert.equal(common.length, 6, '常用 6 项（不加不减）')
  assert.deepEqual(
    common.map((r) => r.group),
    ['slash/0-common', 'slash/0-common', 'slash/0-common', 'slash/1-structure', 'slash/1-structure', 'slash/1-structure'],
  )
  assert.equal(groupTitle('slash/0-common'), '常用')
  assert.equal(groupTitle('slash/1-structure'), '结构')
  assert.ok(GROUP_TITLE_KEYS.includes('slash/0-common'), '新分组已登记标题')
  const ref = common.find((r) => r.command === 'core.editor/insert-page-ref')
  assert.equal(ref?.keyHint, '⌘⇧K', '行内引用显示键位键帽')
  const todo = common.find((r) => (r.args as { type?: string } | undefined)?.type === 'todo')
  assert.equal(todo?.keyHint, undefined, '插入待办没有默认键位')
  assert.equal(todo?.hint, undefined, '常用项不堆关键词灰字')
  const code = common.find((r) => (r.args as { type?: string } | undefined)?.type === 'code')
  assert.equal(code?.hint, 'code', '结构项只留短别名')
  const div = common.find((r) => (r.args as { type?: string } | undefined)?.type === 'divider')
  assert.equal(div?.hint, 'hr')
  const query = common.find((r) => r.command === 'core.query/insert')
  assert.equal(query?.hint, 'query')
})

test('03 菜单：完整菜单（旧版）全量命令一条不少；继续打字搜全量不丢能力', () => {
  const src = slashSource()
  const compact = src('')
  const legacy = src('', { full: true })
  assert.ok(legacy.length > compact.length + 10, `旧全量 ${legacy.length} 行远多于首屏 ${compact.length} 行`)
  for (const cmd of [
    'core.editor/insert-block',
    'core.editor/insert-page-ref',
    'core.editor/insert-date-ref',
    'core.editor/insert-image',
    'core.editor/insert-math',
    'core.editor/insert-media',
    'core.editor/insert-link',
    'core.editor/pick-tag',
    'core.query/insert',
    'core.automation/create',
    'core.view/insert',
    'core.embed/insert',
    'core.editor/duplicate-block',
  ]) {
    assert.ok(legacy.some((r) => r.command === cmd), `旧全量保留命令 ${cmd}`)
  }
  assert.ok(!compact.some((r) => r.id === 'slash/full-menu' && src('', { full: true }).some((x) => x.id === r.id)), '全量里不再重复放完整菜单入口')
  // 打字查询走全量过滤：旧菜单里较深的命令仍能被搜到
  const typed = src('查询')
  assert.ok(typed.some((r) => r.command === 'core.query/insert'), '输入「查询」命中插入查询块')
  const link = src('外链')
  assert.ok(link.some((r) => r.command === 'core.editor/insert-link'), '输入「外链」命中旧命令')
})

test('03 菜单：26 行高 / 8 圆角 / 键帽是等宽可读小键帽并贴右；一次只亮一行，指针离开全不亮', () => {
  assert.match(tokens, /--ui-menu-row-h:\s*26px;/)
  assert.match(tokens, /--ui-radius-menu-row:\s*8px;/)
  assert.match(overlays, /\.layer-item\s*\{[^}]*height:\s*var\(--ui-menu-row-h\);[^}]*border-radius:\s*var\(--ui-radius-menu-row\);/s)
  assert.match(overlays, /\.layer-compact \.layer-item\s*\{[^}]*height:\s*var\(--ui-menu-row-h\);/s)
  assert.match(overlays, /\.layer-key\s*\{[^}]*display:\s*inline-flex;[^}]*border:\s*1px solid var\(--ui-border\);[^}]*background:\s*var\(--ui-surface-sunken\);[^}]*color:\s*var\(--ui-text-secondary\);[^}]*font-family:\s*var\(--ui-font-mono\);/s, '键帽：等宽、细边、可读文字色')
  assert.match(overlays, /\.layer-key\s*\{[^}]*margin-inline-start:\s*auto;/s, '键帽右对齐')
  assert.match(layers, /pointerActive:\s*boolean/)
  assert.match(layers, /level\.pointerActive = true/, '指针进入行记来源')
  assert.match(layers, /if \(level\.pointerActive\) \{\s*level\.pointerActive = false\s*level\.active = -1\s*this\.renderActive\(level\)/, '指针离开→高亮清空')
  assert.match(layers, /private pickActive[\s\S]*?if \(level\.active < 0 && level\.rows\.length > 0\) level\.active = firstEnabledIndex\(level\.rows\)/, '无高亮时 ↵ 从第一项开始')
  assert.match(layers, /private renderActive\(level: MenuLevel\): void \{\s*for \(const el of[\s\S]*?if \(Number\(el\.dataset\.index\) === level\.active\) el\.dataset\.active = '1'\s*else delete el\.dataset\.active/, '同一时刻最多一个 data-active')
})

test('03 菜单：「完整菜单（旧版）」原地切换全量；关菜单复位；键位走真实绑定', () => {
  assert.match(triggersSrc, /onActivate: \(\) => deps\.slashFull\?\.\(\)/)
  assert.match(retrieval, /function showSlashFull\(\): void \{[\s\S]*?slashFull = true[\s\S]*?layers\.setTitle\(t\('menu\.title\.slash'\)\)[\s\S]*?layers\.setRows\(trigger\.source\('', \{ full: true \}\), undefined, true\)/)
  assert.match(retrieval, /slashFull: showSlashFull/)
  assert.match(retrieval, /if \(ch === '\/'\) slashFull = false/, '每次开新斜杠菜单回到常用首屏')
  assert.match(retrieval, /triggerCh = null\s+slashFull = false/, '关菜单复位')
  assert.match(retrieval, /trigger\.source\(query, ch === '\/' \? \{ full: slashFull \} : undefined\)/, '刷新沿用当前口径')
  assert.doesNotMatch(retrieval, /todoKeyHint:/)
})

test('05 焦点：统一为向外扩 2px 的灰色空心环（贴边的窄条里往内画），只在 :focus-visible 出现，不涂底', () => {
  assert.match(tokens, /--ui-focus-ring-color:\s*light-dark\(#8e9196, #9a9da3\);/)
  assert.match(tokens, /--ui-focus-offset:\s*2px;/)
  assert.match(tokens, /--ui-focus-ring:\s*0 0 0 2px var\(--ui-focus-ring-color\);/)
  assert.match(primitives, /:where\(button, \[tabindex\], select\.ui-pick, a\[href\], summary\):focus-visible \{\s*outline: 2px solid var\(--ui-focus-ring-color\);\s*outline-offset: var\(--ui-focus-offset\);\s*\}/)
  assert.match(primitives, /\.ui-switch:focus-visible \{\s*outline: 2px solid var\(--ui-focus-ring-color\);\s*outline-offset: var\(--ui-focus-offset\);\s*\}/)
  assert.match(primitives, /\.topbar-right-pins[^{}]*\{\s*--ui-focus-offset: -2px;/, '贴边又裁切的窄条要往内画，否则环被切掉')
  // 其余 :focus-visible 规则不再画主题色描边
  for (const f of ['src/styles/overlays.css', 'src/styles/slots.css', 'src/styles/center.css', 'src/styles/blocks.css', 'src/styles/assistant-chat.css']) {
    const css = read(f)
    assert.doesNotMatch(css, /:focus-visible[^{}]*\{[^}]*outline:\s*2px solid var\(--ui-accent\)/, `${f} 的 :focus-visible 不应再用主题色描边`)
  }
})

test('05 空态：公共原语「标题 + 一句解释 + 紫主按钮 + 次入口」，且落到资料库/回收站/搜索/菜单空结果', () => {
  assert.match(emptySrc, /export function emptyState\(o: EmptyStateOpts\): HTMLElement/)
  assert.match(emptySrc, /'ui-empty-primary'/)
  assert.match(emptySrc, /'ui-empty-secondary'/)
  assert.match(emptySrc, /title\.className = 'ui-empty-title'/)
  assert.match(primitives, /\.ui-empty-title\s*\{/)
  assert.match(primitives, /\.ui-empty-primary\s*\{[^}]*background:\s*var\(--ui-accent\);[^}]*color:\s*var\(--ui-paper\);/s, '主按钮紫色')
  assert.match(primitives, /\.ui-empty-secondary\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--ui-text-secondary\);/s, '次入口不抢主按钮')
  const doctree = read('src/ui/doctree/doc-tree-face.ts')
  // 旧「资料库目录」已退役。实际资料库走同一共享空态，主操作是直接新建文档。
  const library = read('src/app/wiring/library.ts')
  assert.match(doctree, /this\.emptyEl\.replaceChildren\(emptyState\(this\.skin\.empty\(this\)\)\)/)
  assert.match(library, /empty: \(\) => \(\{[\s\S]*?title: t\('ui\.lib\.sideEmptyTitle'\)[\s\S]*?hint: t\('ui\.lib\.sideEmptyHint'\)[\s\S]*?primary: \{ label: t\('ui\.lib\.newDoc'\), onClick: \(\) => open\(create\('', ''\)\) \}/)
  assert.match(doctree, /title: t\('ui\.doctree\.noMatchTitle'\)[\s\S]*?primary: \{ label: t\('ui\.doctree\.clearSearch'\)/)
  const trash = read('src/ui/dock/dock-content.ts')
  assert.match(trash, /emptyState\(\{[\s\S]*?title: t\('ui\.dock\.trashEmpty'\)[\s\S]*?hint: t\('ui\.dock\.trashHint'\)[\s\S]*?primary: \{ label: t\('ui\.dock\.trashGoJournal'\)[\s\S]*?secondary: \{ label: t\('ui\.dock\.trashGoLibrary'\)/)
  const search = read('src/ui/search/search-face.ts')
  assert.match(search, /private emptyNote\(text: string, primary\?: EmptyAction\): HTMLElement \{\s*return emptyState\(\{[\s\S]*?title: text,[\s\S]*?hint: t\('ui\.search\.emptyHint'\)/)
  assert.match(layers, /title\.className = 'layer-empty-title'/, '菜单无结果：标题')
  assert.match(layers, /const hintText = query === '' && tab\?\.emptyHint !== undefined \? tab\.emptyHint : t\('ui\.empty\.tryAnother'\)/, '菜单无结果提示回落默认文案')
  assert.match(layers, /hint\.className = 'layer-empty-hint'[\s\S]*?hint\.textContent = hintText/, '菜单无结果：一句提示')
  // 表格/查询树/列表空态同样只说一句话＋次要说明，空表主动作改用紫按钮
  assert.match(read('src/styles/view-table.css'), /\.tv-empty-action\s*\{[^}]*background:\s*var\(--ui-accent\);[^}]*color:\s*var\(--ui-paper\);/s)
  // 文案中英齐全
  for (const k of [
    'ui.lib.sideEmptyTitle', 'ui.lib.sideEmptyHint', 'ui.lib.newDoc', 'ui.doctree.noMatchTitle', 'ui.doctree.noMatchHint', 'ui.doctree.clearSearch',
    'ui.dock.trashGoJournal', 'ui.dock.trashGoLibrary', 'ui.search.emptyHint', 'ui.empty.tryAnother',
    'ui.slash.fullMenu', 'ui.slash.footer', 'ui.slash.fullFooter', 'menu.group.common',
  ] as const) {
    assert.ok(zhMsg(k), `中文有 ${k}`)
    assert.ok(enMsg(k), `英文有 ${k}`)
  }
})

test('06 动效：菜单/浮层 100ms + 8px、Tooltip 150ms、Toast 400ms 底部滑入、状态 120ms；默认克制、丰富只给树行/卡片、减弱动态直接到位', () => {
  assert.match(tokens, /--ui-dur-overlay:\s*100ms;/)
  assert.match(tokens, /--ui-dur-tip:\s*150ms;/)
  assert.match(tokens, /--ui-dur-toast:\s*400ms;/)
  assert.match(tokens, /--ui-dur-state:\s*120ms;/)
  assert.match(tokens, /--ui-overlay-shift:\s*8px;/)
  assert.match(tokens, /--ui-dur-1:\s*var\(--ui-dur-state\);/)
  assert.match(overlays, /@keyframes float-in \{\s*from \{\s*opacity: 0;\s*transform: translateY\(var\(--ui-overlay-shift\)\);\s*\}\s*\}/)
  assert.match(overlays, /\.layer \{[^}]*animation:\s*float-in var\(--ui-dur-overlay\) var\(--ui-ease-out\);/s)
  assert.match(overlays, /\.layer\.layer-panel \{\s*animation:\s*float-in var\(--ui-dur-overlay\) var\(--ui-ease-out\);/)
  assert.match(overlays, /\.popover \{[^}]*animation:\s*float-in var\(--ui-dur-overlay\) var\(--ui-ease-out\);/s)
  assert.match(tokens, /--ui-toast-shift:\s*24px;/)
  assert.match(overlays, /@keyframes toast-in \{\s*from \{\s*opacity: 0;\s*transform: translateY\(var\(--ui-toast-shift\)\);\s*\}\s*\}/)
  assert.match(overlays, /\.toast \{[^}]*animation:\s*toast-in var\(--ui-dur-toast\) var\(--ui-ease-out\);/s)
  assert.match(primitives, /\.ui-tip \{[^}]*transition:\s*opacity var\(--ui-dur-tip\) ease;/s)
  assert.match(primitives, /body\[data-motion='high'\] \.doctree-row,\s*\nbody\[data-motion='high'\] \.doctree-card \{[^}]*var\(--ui-ease-spring\)/s)
  assert.match(primitives, /body\[data-motion='high'\] \.doctree-row:hover \{[^}]*translate:\s*0 -1px;[^}]*scale:\s*1\.01;/s)
  assert.match(primitives, /body\[data-motion='high'\] \.doctree-card:hover \{[^}]*translate:\s*0 -2px;[^}]*scale:\s*1\.005;/s)
  assert.doesNotMatch(primitives, /body\[data-motion='low'\] \*/, '默认克制档不压成即时')
  assert.match(primitives, /@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{\s*transition-duration: 1ms !important;\s*animation-duration: 1ms !important;\s*animation-iteration-count: 1 !important;/)
  assert.match(read('src/core/infra/msg.ts'), /'ui\.settings\.motionHint': '克制：浮层与状态按轻快基准时长到位/)
})
