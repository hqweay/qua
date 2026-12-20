/**
 * 代码片段契约测试：模型/校验/归一、JSON 包导入导出、设备偏好边界、
 * 装配层 CSS 注入 + JS Worker 沙箱信任/启停/清理与实时预览。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SNIPPET_COUNT_MAX,
  filterSnippets,
  isSnippetJsTrusted,
  newSnippetId,
  normalizeSnippetCollapsed,
  normalizeSnippetGroups,
  normalizeSnippets,
  parseSnippetsBundle,
  serializeSnippetsBundle,
  snippetCollapsedKey,
  snippetFolderId,
  snippetIssues,
  snippetJsFingerprint,
  snippetSections,
  snippetTitle,
  sortSnippets,
  type Snippet,
} from '../src/core/snippets/snippet.ts'
import { formatSnippetContent } from '../src/core/snippets/format.ts'
import { createSnippetsZip, encodeStoredZip, parseSnippetsZip, SNIPPETS_ZIP_MAX } from '../src/core/snippets/archive.ts'
import { GIST_NEW_URL, gistApiUrl, parseGistId, parseGistResponse } from '../src/core/snippets/gist.ts'
import { fetchGistById } from '../electron/gist.ts'
import { snippetIssueText } from '../src/core/infra/snippets.ts'
import { setupSnippets } from '../src/app/wiring/snippets.ts'
import { createDeviceStore, createLocalStorageAdapter, DEFAULT_PREFS, LIBRARY_STATE_KEY, normalizePrefs, type LibrarySettingsPort } from '../src/core/infra/workspace.ts'
import type { ThemeWorkerLike } from '../src/core/theme/sandbox.ts'
import { installMemoryLocalStorage, resetMemoryLocalStorage } from './storage/test-local-storage.ts'

const cssSnippet = (over: Partial<Snippet> = {}): Snippet => ({
  id: 'snip-css-1',
  name: 'Accent',
  type: 'css',
  content: '.x { color: red; }',
  enabled: true,
  ...over,
})

const jsSnippet = (over: Partial<Snippet> = {}): Snippet => ({
  id: 'snip-js-1',
  name: 'Tweak',
  type: 'js',
  content: "snippet.setToken('--ui-accent', 'red')",
  enabled: true,
  ...over,
})

test('snippet model：标题回退、id 生成、CSS/JS 安全校验与归一', () => {
  assert.equal(snippetTitle({ name: '  My  CSS ', content: 'body{}' }), 'My CSS')
  assert.equal(snippetTitle({ name: '', content: '  .a { color: red; }\n.b{}  ' }), '.a { color: red; }\n.b{}')
  assert.equal(snippetTitle({ name: '', content: 'x'.repeat(300) }).length, 200)

  const ids = new Set<string>()
  for (let i = 0; i < 5; i++) {
    const id = newSnippetId(ids, 1_700_000_000_000 + i, () => 0.42 + i * 0.01)
    assert.match(id, /^[a-z0-9][a-z0-9-]{1,63}$/)
    ids.add(id)
  }
  assert.equal(ids.size, 5)

  assert.deepEqual(snippetIssues({ type: 'css', name: 'ok', content: '.x { color: red; }' }), [])
  assert.deepEqual(snippetIssues({ type: 'js', name: '', content: "snippet.setCss('.x{}')" }), [])
  assert.ok(snippetIssues({ type: 'css', name: 'x', content: '</style><script>' }).some((i) => i.code === 'css-style-close'))
  assert.ok(snippetIssues({ type: 'css', name: 'x', content: '@import url(x.css);' }).some((i) => i.code === 'css-at-import'))
  assert.ok(snippetIssues({ type: 'css', name: 'x', content: '.a { background: url(https://e/x.png); }' }).some((i) => i.code === 'css-external-url'))
  assert.ok(snippetIssues({ type: 'js', name: 'x', content: 'while (true) {' }).some((i) => i.code === 'js-unbalanced'))
  assert.ok(snippetIssues({ type: 'js', name: 'x', content: 'import("x")' }).some((i) => i.code === 'js-import'))
  assert.ok(snippetIssues({ type: 'py' as never, name: 'x', content: '' }).some((i) => i.code === 'snippet-type'))
  assert.ok(snippetIssues({ type: 'css', name: 'x'.repeat(121), content: '' }).some((i) => i.code === 'snippet-name-too-long'))

  const normalized = normalizeSnippets([
    cssSnippet(),
    cssSnippet(), // duplicate id dropped
    { id: 'Bad ID', name: 'x', type: 'css', content: '', enabled: true },
    { id: 'snip-bad-type', name: 'x', type: 'py', content: '', enabled: true },
    { id: 'snip-bad-enabled', name: 'x', type: 'css', content: '', enabled: 'yes' },
    { id: 'snip-default-enabled', type: 'css', content: 'body{}' },
    jsSnippet(),
  ])
  assert.deepEqual(normalized.map((s) => s.id), ['snip-css-1', 'snip-default-enabled', 'snip-js-1'])
  assert.equal(normalized[1]!.enabled, true)
  assert.equal(normalized[1]!.name, '')

  const filtered = filterSnippets(normalized, { type: 'css', query: 'body' })
  assert.deepEqual(filtered.map((s) => s.id), ['snip-default-enabled'])
  assert.equal(filterSnippets(normalized, { query: 'tweak' }).length, 1)
  assert.equal(filterSnippets(normalized, { type: 'js', query: 'zzz' }).length, 0)

  // 排序与分组/折叠归一/分区
  const list = [
    { id: 'snip-1-a', name: 'b10', type: 'css' as const, content: '', enabled: false },
    { id: 'snip-2-b', name: 'a2', type: 'css' as const, content: '', enabled: true },
    { id: 'snip-3-c', name: 'a10', type: 'css' as const, content: '', enabled: false },
  ]
  assert.deepEqual(sortSnippets(list, 'custom').map((s) => s.id), ['snip-1-a', 'snip-2-b', 'snip-3-c'])
  assert.deepEqual(sortSnippets(list, 'enabled').map((s) => s.id), ['snip-2-b', 'snip-1-a', 'snip-3-c'])
  assert.deepEqual(sortSnippets(list, 'nameNaturalAsc').map((s) => s.name), ['a2', 'a10', 'b10'])
  assert.deepEqual(sortSnippets(list, 'nameAsc').map((s) => s.name), ['a10', 'a2', 'b10'])
  assert.deepEqual(sortSnippets(list, 'createdAsc').map((s) => s.id), ['snip-1-a', 'snip-2-b', 'snip-3-c'])
  assert.equal(sortSnippets(list, 'createdDesc')[0]!.id, 'snip-3-c')
  const groups = normalizeSnippetGroups([
    { id: 'grp-1-a', type: 'css', name: '  Group  One ', snippetIds: ['snip-1-a', 'snip-2-b', 'missing'] },
    { id: 'grp-2-b', type: 'css', name: 'Other', snippetIds: ['snip-2-b', 'snip-3-c'] },
    { id: 'grp-3-c', type: 'js', name: 'Wrong type', snippetIds: ['snip-1-a'] },
    { id: 'Bad ID', type: 'css', name: 'Bad', snippetIds: [] },
  ], list)
  assert.deepEqual(groups.map((g) => g.id), ['grp-1-a', 'grp-2-b', 'grp-3-c'])
  assert.equal(groups[0]!.name, 'Group One')
  assert.deepEqual(groups[0]!.snippetIds, ['snip-1-a', 'snip-2-b'])
  assert.deepEqual(groups[1]!.snippetIds, ['snip-3-c'], '跨组重复成员只归第一组，跨类型成员丢弃')
  assert.deepEqual(groups[2]!.snippetIds, [])
  const sections = snippetSections(list, groups, 'css', 'nameAsc')
  assert.deepEqual(sections.map((s) => [s.group?.id ?? null, s.items.map((i) => i.id)]), [
    ['grp-1-a', ['snip-1-a', 'snip-2-b']],
    ['grp-2-b', ['snip-3-c']],
    [null, []],
  ])
  assert.equal(snippetFolderId('css', 'a/b.css'), snippetFolderId('css', 'a/b.css'))
  assert.notEqual(snippetFolderId('css', 'a/b.css'), snippetFolderId('js', 'a/b.css'))
  assert.deepEqual(normalizeSnippetCollapsed({ 'css:grp-1-a': true, 'js:ungrouped': true, 'bad': true, 'css:x': false }), {
    'css:grp-1-a': true,
    'js:ungrouped': true,
  })
  assert.equal(snippetCollapsedKey('css', null), 'css:ungrouped')
})

test('snippet bundle：往返、坏形状/不安全内容/重复 id 拒绝', () => {
  const text = serializeSnippetsBundle([cssSnippet(), jsSnippet()])
  const parsed = parseSnippetsBundle(text)
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.deepEqual(parsed.snippets.map((s) => [s.id, s.type, s.content]), [
      ['snip-css-1', 'css', '.x { color: red; }'],
      ['snip-js-1', 'js', "snippet.setToken('--ui-accent', 'red')"],
    ])
  }
  const bad = (raw: string) => {
    const r = parseSnippetsBundle(raw)
    return r.ok ? [] : r.issues.map((i) => i.code)
  }
  assert.deepEqual(bad(''), ['bundle-parse'])
  assert.deepEqual(bad('not json'), ['bundle-parse'])
  assert.ok(bad(JSON.stringify({ kind: 'other', schema: 1, snippets: [] })).includes('bundle-kind'))
  assert.ok(bad(JSON.stringify({ kind: 'qua-snippets', schema: 2, snippets: [] })).includes('bundle-schema'))
  assert.ok(bad(JSON.stringify({ kind: 'qua-snippets', schema: 1 })).includes('bundle-snippets'))
  assert.ok(bad(JSON.stringify({
    kind: 'qua-snippets',
    schema: 1,
    snippets: [{ id: 'snip-a', name: '', type: 'css', content: '</style>', enabled: true }],
  })).includes('css-style-close'))
  assert.ok(bad(JSON.stringify({
    kind: 'qua-snippets',
    schema: 1,
    snippets: [
      { id: 'snip-a', name: '', type: 'css', content: '', enabled: true },
      { id: 'snip-a', name: '', type: 'css', content: '', enabled: true },
    ],
  })).includes('snippet-duplicate'))
  assert.ok(bad(JSON.stringify({
    kind: 'qua-snippets',
    schema: 1,
    snippets: Array.from({ length: SNIPPET_COUNT_MAX + 1 }, (_, i) => ({ id: `snip-${i}`, name: '', type: 'css', content: '', enabled: true })),
  })).includes('snippet-count'))
  assert.equal(typeof snippetIssueText({ code: 'snippet-type' }), 'string')
})

test('snippet 偏好：缺省/坏值归一；片段与 JS 信任只走设备键，不写进库侧 settings', async () => {
  assert.deepEqual(DEFAULT_PREFS.snippets, [])
  assert.deepEqual(DEFAULT_PREFS.snippetsTypeEnabled, { css: true, js: true })
  assert.deepEqual(DEFAULT_PREFS.snippetJsTrust, {})
  const p = normalizePrefs({
    snippets: [
      cssSnippet(),
      { id: 'snip-bad', name: '', type: 'css', content: 'x'.repeat(200_001), enabled: true },
      jsSnippet(),
    ],
    snippetsTypeEnabled: { css: false, js: 'no' as unknown as boolean },
    snippetJsTrust: { 'snip-js-1': 'fp1', 'Bad ID': 'x', 'snip-empty': '' },
  })
  assert.deepEqual(p.snippets.map((s) => s.id), ['snip-css-1', 'snip-js-1'])
  assert.deepEqual(p.snippetsTypeEnabled, { css: false, js: true })
  assert.deepEqual(p.snippetJsTrust, { 'snip-js-1': 'fp1' })
  assert.deepEqual(p.snippetGroups, [])
  assert.equal(p.snippetSort, 'custom')
  const p2 = normalizePrefs({
    snippets: [cssSnippet(), jsSnippet()],
    snippetGroups: [{ id: 'grp-1-a', type: 'css', name: 'G', snippetIds: ['snip-css-1', 'snip-js-1'] }],
    snippetSort: 'nameNaturalAsc',
    snippetCollapsed: { 'css:grp-1-a': true, broken: true },
  })
  assert.deepEqual(p2.snippetGroups[0]!.snippetIds, ['snip-css-1'])
  assert.equal(p2.snippetSort, 'nameNaturalAsc')
  assert.deepEqual(p2.snippetCollapsed, { 'css:grp-1-a': true })

  installMemoryLocalStorage()
  resetMemoryLocalStorage()
  const map = new Map<string, string>()
  const lib: LibrarySettingsPort = {
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => {
      map.set(k, v)
      return { ok: true }
    },
  }
  const store = createDeviceStore(createLocalStorageAdapter('qua.device-snippets-test'), lib)
  const saved = await store.save({
    prefs: normalizePrefs({
      snippets: [cssSnippet(), jsSnippet()],
      snippetsTypeEnabled: { css: true, js: false },
      snippetJsTrust: { 'snip-js-1': snippetJsFingerprint(jsSnippet().content) },
    }),
    folded: {},
    bodyFolded: {},
  })
  assert.equal(saved.ok, true)
  const libRaw = JSON.parse(map.get(LIBRARY_STATE_KEY)!) as Record<string, unknown>
  assert.equal('snippets' in libRaw, false, '代码片段是设备态，不进库')
  assert.equal('snippetsTypeEnabled' in libRaw, false)
  assert.equal('snippetJsTrust' in libRaw, false, 'JS 本机许可不能随库同步到别的设备')
  const loaded = await store.load()
  assert.deepEqual(loaded.prefs.snippets.map((s) => s.id), ['snip-css-1', 'snip-js-1'])
  assert.deepEqual(loaded.prefs.snippetsTypeEnabled, { css: true, js: false })
  assert.equal(loaded.prefs.snippetJsTrust['snip-js-1'], snippetJsFingerprint(jsSnippet().content))
})

class FakeWorker implements ThemeWorkerLike {
  posted: unknown[] = []
  terminated = 0
  listeners = new Map<string, ((ev: unknown) => void)[]>()
  postMessage(message: unknown): void {
    this.posted.push(message)
  }
  terminate(): void {
    this.terminated++
  }
  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l !== listener))
  }
  emit(type: string, ev: unknown): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) l(ev)
  }
  send(data: unknown): void {
    this.emit('message', { data })
  }
}

test('snippet formatter：CSS/JS 缩进规范化；字符串/模板/块注释原样保留', () => {
  assert.equal(formatSnippetContent('css', '  .a{color:red;\n.x {\n color: blue;\n}\n}\n'), '.a{color:red;\n  .x {\n    color: blue;\n  }\n}')
  assert.equal(
    formatSnippetContent('js', 'function f(){\nif (x) {\nconst t = `a\n  b`;\nreturn t;\n}\n\n}\n'),
    'function f(){\n  if (x) {\n    const t = `a\n  b`;\n    return t;\n  }\n\n}',
  )
  assert.equal(formatSnippetContent('js', 'const a = "}"; // }\n/* {\n } */\n'), 'const a = "}"; // }\n/* {\n } */')
  assert.equal(formatSnippetContent('css', '   \n '), '')
})

test('snippet controller：分组/折叠/拖拽移动/组排序/多排序持久化', () => {
  const prefs = normalizePrefs({})
  let saves = 0
  const ctrl = setupSnippets({
    prefs: () => prefs,
    scheduleDeviceSave: () => {
      saves++
    },
    now: () => 2000,
    writeStyle: () => {},
  })
  const api = ctrl.api
  const a = api.create({ name: 'A', type: 'css', content: '.a{}' })
  const b = api.create({ name: 'B', type: 'css', content: '.b{}' })
  const c = api.create({ name: 'C', type: 'css', content: '.c{}' })
  assert.equal(a.ok && b.ok && c.ok, true)
  if (!a.ok || !b.ok || !c.ok) return
  const ga = api.createGroup('css', 'Group A')
  const gb = api.createGroup('css', 'Group B')
  assert.equal(ga.ok && gb.ok, true)
  if (!ga.ok || !gb.ok) return
  // 拖入组：按给定下标；跨组移动；未分组按全局序
  assert.equal(api.moveSnippet(a.snippet.id, ga.group.id, 0), true)
  assert.equal(api.moveSnippet(c.snippet.id, ga.group.id, 1), true)
  assert.equal(api.moveSnippet(b.snippet.id, ga.group.id, 1), true)
  assert.deepEqual(api.snapshot().groups.find((g) => g.id === ga.group.id)?.snippetIds, [a.snippet.id, b.snippet.id, c.snippet.id])
  assert.equal(api.moveSnippet(b.snippet.id, gb.group.id, 0), true)
  assert.deepEqual(api.snapshot().groups.find((g) => g.id === ga.group.id)?.snippetIds, [a.snippet.id, c.snippet.id])
  assert.equal(api.moveSnippet(a.snippet.id, null, 0), true)
  assert.equal(api.moveSnippet(c.snippet.id, null, 0), true)
  const ungrouped = snippetSections(api.snapshot().snippets, api.snapshot().groups, 'css', 'custom')
    .find((sec) => sec.group === null)?.items.map((s) => s.id)
  assert.deepEqual(ungrouped, [c.snippet.id, a.snippet.id])
  assert.equal(api.moveGroup(gb.group.id, 0), true)
  assert.deepEqual(api.snapshot().groups.map((g) => g.id), [gb.group.id, ga.group.id])
  assert.equal(api.setSort('nameDesc'), true)
  assert.equal(api.snapshot().sort, 'nameDesc')
  assert.equal(api.setGroupCollapsed('css', ga.group.id, true), true)
  assert.equal(api.snapshot().collapsed[snippetCollapsedKey('css', ga.group.id)], true)
  assert.equal(api.setGroupCollapsed('css', null, true), true)
  assert.equal(api.snapshot().collapsed['css:ungrouped'], true)
  const renamed = api.renameGroup(ga.group.id, 'Renamed')
  assert.equal(renamed.ok, true)
  assert.equal(api.snapshot().groups.find((g) => g.id === ga.group.id)?.name, 'Renamed')
  assert.equal(api.remove(b.snippet.id), true)
  assert.deepEqual(api.snapshot().groups.find((g) => g.id === gb.group.id)?.snippetIds, [])
  assert.equal(api.removeGroup(ga.group.id), true)
  assert.equal(api.snapshot().collapsed[snippetCollapsedKey('css', ga.group.id)], undefined)
  assert.ok(saves > 0)
  ctrl.dispose()
})

test('snippet controller：CSS 注入/启停/实时预览/导入导出；JS 未信任不跑、信任后沙箱运行、改内容失效', () => {
  const prefs = normalizePrefs({ theme: 'light' })
  const styles = new Map<string, string>()
  const workers: FakeWorker[] = []
  let saves = 0
  const ctrl = setupSnippets({
    prefs: () => prefs,
    scheduleDeviceSave: () => {
      saves++
    },
    locale: () => 'en',
    now: () => 1000,
    createWorker: () => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    },
    writeStyle: (id, css) => {
      if (css === '') styles.delete(id)
      else styles.set(id, css)
    },
  })
  const api = ctrl.api
  assert.equal(api.snapshot().snippets.length, 0)

  // 新增 CSS：校验通过后落设备偏好并注入独立 style
  const created = api.create({ name: 'Accent', type: 'css', content: '.x { color: red; }' })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const cssId = created.snippet.id
  assert.equal(saves > 0, true)
  assert.equal(styles.get(`qua-snippet-css-${cssId}`), '.x { color: red; }')
  assert.equal(api.snapshot().snippets.find((s) => s.id === cssId)?.issues.length, 0)

  // 不安全 CSS 拒绝保存，不落盘、不注入
  const rejected = api.create({ type: 'css', content: '</style><script>x</script>' })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.ok(rejected.issues.some((i) => i.code === 'css-style-close'))
  assert.equal(prefs.snippets.length, 1)

  // 编辑更新、单条停启、类型总开关
  const updated = api.update(cssId, { content: '.x { color: blue; }' })
  assert.equal(updated.ok, true)
  assert.equal(styles.get(`qua-snippet-css-${cssId}`), '.x { color: blue; }')
  assert.equal(api.setEnabled(cssId, false), true)
  assert.equal(styles.has(`qua-snippet-css-${cssId}`), false)
  assert.equal(api.setEnabled(cssId, true), true)
  assert.equal(styles.get(`qua-snippet-css-${cssId}`), '.x { color: blue; }')
  assert.equal(api.setTypeEnabled('css', false), true)
  assert.equal(styles.has(`qua-snippet-css-${cssId}`), false)
  assert.equal(api.setTypeEnabled('css', true), true)
  assert.equal(styles.get(`qua-snippet-css-${cssId}`), '.x { color: blue; }')

  // CSS 实时预览独立 style，非法内容清除
  api.previewCss('.p { opacity: 0.5; }')
  assert.equal(styles.get('qua-snippet-preview'), '.p { opacity: 0.5; }')
  api.previewCss('@import url(x);')
  assert.equal(styles.has('qua-snippet-preview'), false)
  api.previewCss('.p { opacity: 0.4; }')
  api.previewCss(null)
  assert.equal(styles.has('qua-snippet-preview'), false)

  // 新增 JS：未信任不起 Worker
  const js = api.create({ name: 'Tweak', type: 'js', content: "snippet.setToken('--ui-accent', 'red')" })
  assert.equal(js.ok, true)
  if (!js.ok) return
  const jsId = js.snippet.id
  assert.equal(workers.length, 0)
  assert.equal(api.snapshot().snippets.find((s) => s.id === jsId)?.jsStatus, 'untrusted')
  assert.equal(isSnippetJsTrusted(js.snippet, prefs.snippetJsTrust), false)

  // 显式信任 → 起 Worker，沙箱 ready/tokens/css 走受控协议落到独立 style
  assert.equal(api.setJsTrust(jsId, true), true)
  assert.equal(workers.length, 1)
  assert.equal(api.snapshot().snippets.find((s) => s.id === jsId)?.jsStatus, 'starting')
  assert.equal(prefs.snippetJsTrust[jsId], snippetJsFingerprint(js.snippet.content))
  workers[0]!.send({ type: 'ready' })
  assert.equal(api.snapshot().snippets.find((s) => s.id === jsId)?.jsStatus, 'ready')
  workers[0]!.send({ type: 'tokens', tokens: { '--ui-accent': 'red' } })
  assert.equal(styles.get(`qua-snippet-js-${jsId}`), 'body {\n  --ui-accent: red;\n}')
  workers[0]!.send({ type: 'css', css: '.probe { outline: none; }' })
  assert.equal(styles.get(`qua-snippet-js-${jsId}`), 'body {\n  --ui-accent: red;\n}\n.probe { outline: none; }')

  // 非法沙箱消息终止 Worker 并清空 JS 注入
  workers[0]!.send({ type: 'tokens', tokens: { '--c-private': 'red' } })
  assert.equal(workers[0]!.terminated, 1)
  assert.equal(styles.has(`qua-snippet-js-${jsId}`), false)
  assert.equal(api.snapshot().snippets.find((s) => s.id === jsId)?.jsStatus, 'error')

  // 撤销/重新信任可重试错误沙箱；改 JS 内容：旧信任指纹失效、旧 Worker 终止；重新信任才启动新 Worker
  assert.equal(api.setJsTrust(jsId, false), true)
  assert.equal(api.snapshot().snippets.find((s) => s.id === jsId)?.jsStatus, 'untrusted')
  assert.equal(api.setJsTrust(jsId, true), true)
  assert.equal(workers.length, 2)
  const edited = api.update(jsId, { content: "snippet.setToken('--ui-accent', 'blue')" })
  assert.equal(edited.ok, true)
  assert.equal(workers[1]!.terminated, 1)
  assert.equal(prefs.snippetJsTrust[jsId], undefined)
  assert.equal(api.snapshot().snippets.find((s) => s.id === jsId)?.jsStatus, 'untrusted')
  assert.equal(api.setJsTrust(jsId, true), true)
  assert.equal(workers.length, 3)
  // 类型关闭时终止 Worker 并清空样式
  workers[2]!.send({ type: 'ready' })
  workers[2]!.send({ type: 'css', css: '.k{}' })
  assert.equal(styles.get(`qua-snippet-js-${jsId}`), '.k{}')
  assert.equal(api.setTypeEnabled('js', false), true)
  assert.equal(workers[2]!.terminated, 1)
  assert.equal(styles.has(`qua-snippet-js-${jsId}`), false)
  assert.equal(api.setTypeEnabled('js', true), true)
  assert.equal(workers.length, 4)

  // 复制/删除：副本新 id；删除清理信任、终止 Worker 与样式
  const dup = api.duplicate(jsId)
  assert.equal(dup.ok, true)
  if (dup.ok) assert.notEqual(dup.snippet.id, jsId)
  const jsId2 = dup.ok ? dup.snippet.id : ''
  assert.equal(api.setJsTrust(jsId, true), true)
  assert.equal(api.remove(jsId), true)
  assert.equal(prefs.snippets.some((s) => s.id === jsId), false)
  assert.equal(prefs.snippetJsTrust[jsId], undefined)
  assert.equal(api.remove(jsId2), true)
  assert.equal(api.remove(cssId), true)
  assert.equal(styles.size, 0)
  for (const w of workers) assert.ok(w.terminated >= 1)

  // 导入导出：append 冲突 id 重生成；merge 同 id 更新
  const bundle = serializeSnippetsBundle([cssSnippet({ id: 'snip-import-1', name: 'Imported' })])
  const appended = api.importBundle(bundle, 'append')
  assert.equal(appended.ok, true)
  if (appended.ok) assert.equal(appended.added, 1)
  assert.equal(prefs.snippets.length, 1)
  assert.equal(prefs.snippets[0]!.id, 'snip-import-1')
  const appendedAgain = api.importBundle(bundle, 'append')
  assert.equal(appendedAgain.ok, true)
  if (appendedAgain.ok) assert.equal(appendedAgain.added, 1)
  assert.equal(prefs.snippets.length, 2)
  assert.notEqual(prefs.snippets[1]!.id, 'snip-import-1')
  const merged = api.importBundle(bundle, 'merge')
  assert.equal(merged.ok, true)
  if (merged.ok) {
    assert.equal(merged.added, 0)
    assert.equal(merged.updated, 1)
  }
  assert.equal(prefs.snippets.length, 2)
  assert.equal(JSON.parse(api.exportBundle()).snippets.length, 2)
  const badImport = api.importBundle('{nope')
  assert.equal(badImport.ok, false)

  ctrl.dispose()
  assert.equal(styles.size, 0)
})

test('snippets ZIP：往返、路径穿越/坏 zip/超限/无 JSON 拒绝；编码也拒不安全路径', async () => {
  const list = [cssSnippet(), jsSnippet()]
  const zip = createSnippetsZip(list)
  const parsed = await parseSnippetsZip(zip)
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.source, 'qua-snippets.json')
    assert.deepEqual(parsed.snippets.map((s) => [s.id, s.name, s.type, s.content]), [
      ['snip-css-1', 'Accent', 'css', '.x { color: red; }'],
      ['snip-js-1', 'Tweak', 'js', "snippet.setToken('--ui-accent', 'red')"],
    ])
  }
  assert.throws(() => encodeStoredZip([{ path: '../evil.json', text: '{}' }]))
  assert.throws(() => encodeStoredZip([{ path: '/abs.json', text: '{}' }]))
  const failCodes = async (bytes: Uint8Array) => {
    const r = await parseSnippetsZip(bytes)
    return r.ok ? [] : r.issues.map((i) => i.code)
  }
  assert.ok((await failCodes(new Uint8Array([1, 2, 3]))).includes('zip-size') || (await failCodes(new Uint8Array([1, 2, 3]))).includes('zip-parse'))
  assert.ok((await failCodes(new Uint8Array(SNIPPETS_ZIP_MAX + 1))).includes('zip-size'))
  assert.ok((await failCodes(encodeStoredZip([{ path: 'readme.txt', text: 'hi' }]))).includes('zip-no-json'))
  // 手工构造带 ../ 路径的 stored ZIP：解析器必须拒绝（不只是导出端拦）
  const enc = new TextEncoder()
  const name = enc.encode('../evil.json')
  const data = enc.encode('{"kind":"qua-snippets","schema":1,"snippets":[]}')
  const local = new Uint8Array(30 + name.length)
  const lv = new DataView(local.buffer)
  lv.setUint32(0, 0x04034b50, true)
  lv.setUint16(4, 20, true)
  lv.setUint16(26, name.length, true)
  local.set(name, 30)
  const central = new Uint8Array(46 + name.length)
  const cv = new DataView(central.buffer)
  cv.setUint32(0, 0x02014b50, true)
  cv.setUint16(4, 20, true)
  cv.setUint16(6, 20, true)
  cv.setUint16(28, name.length, true)
  cv.setUint32(20, data.length, true)
  cv.setUint32(24, data.length, true)
  cv.setUint32(42, 0, true)
  central.set(name, 46)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, 1, true)
  ev.setUint16(10, 1, true)
  ev.setUint32(12, central.length, true)
  ev.setUint32(16, local.length + data.length, true)
  const badZip = new Uint8Array(local.length + data.length + central.length + eocd.length)
  badZip.set(local, 0)
  badZip.set(data, local.length)
  badZip.set(central, local.length + data.length)
  badZip.set(eocd, local.length + data.length + central.length)
  assert.ok((await failCodes(badZip)).includes('zip-path'))
})

test('Gist 解析与主进程固定 API 读取（mock，无凭据/无网络）', async () => {
  assert.equal(parseGistId('https://gist.github.com/user/abcdef0123456789abcdef0123456789'), 'abcdef0123456789abcdef0123456789')
  assert.equal(parseGistId('abcdef0123456789abcdef0123456789'), 'abcdef0123456789abcdef0123456789')
  assert.equal(parseGistId('https://gist.github.com/abcdef0123456789abcdef0123456789?x=1'), 'abcdef0123456789abcdef0123456789')
  assert.equal(parseGistId('https://evil.example/gist/abcdef0123456789abcdef0123456789'), null)
  assert.equal(parseGistId(''), null)
  assert.equal(gistApiUrl('abcdef0123456789abcdef0123456789'), 'https://api.github.com/gists/abcdef0123456789abcdef0123456789')
  assert.equal(GIST_NEW_URL, 'https://gist.github.com/new')

  const gistId = 'abcdef0123456789abcdef0123456789'
  const body = JSON.stringify({
    description: 'My snippets',
    public: true,
    updated_at: '2026-01-01T00:00:00Z',
    files: {
      'Accent 20250813161014-se1mend.css': { content: '.a { color: red; }' },
      'broken.css': { content: '.b { color: blue; }' },
      'truncated.js': { truncated: true, content: 'ignored' },
      'readme.txt': { content: 'ignored' },
      'bundle.json': { content: serializeSnippetsBundle([cssSnippet({ id: 'snip-bundle-1', name: 'Bundle' })]) },
    },
  })
  const preview = parseGistResponse(body, gistId, [cssSnippet({ id: '20250813161014-se1mend', name: 'Old' })])
  assert.equal(preview.ok, true)
  if (!preview.ok) return
  assert.equal(preview.preview.description, 'My snippets')
  assert.equal(preview.preview.public, true)
  assert.deepEqual(preview.preview.items.map((i) => [i.filename, i.action, i.type]), [
    ['Accent 20250813161014-se1mend.css', 'update', 'css'],
    ['broken.css', 'new', 'css'],
    ['bundle.json#snip-bundle-1', 'new', 'css'],
  ])
  assert.equal(preview.preview.items[0]!.id, '20250813161014-se1mend')
  assert.match(preview.preview.items[1]!.id, /^gist-[0-9a-f]{8}$/)
  assert.equal(preview.preview.items[2]!.id, 'snip-bundle-1')
  assert.deepEqual(preview.preview.skipped.map((s) => [s.filename, s.reason]), [
    ['readme.txt', 'unsupported'],
    ['truncated.js', 'truncated'],
  ])
  const bad = parseGistResponse('{nope', gistId)
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.issues[0]!.code, 'gist-parse')

  const calls: { url: string; init: RequestInit }[] = []
  const http = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    calls.push({ url, init: init ?? {} })
    if (url.includes('abcdef0123456789abcdef0123456789')) {
      return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
    }
    return new Response('not found', { status: 404 })
  }
  const ok = await fetchGistById(http, gistId)
  assert.equal(ok.ok, true)
  assert.equal(calls[0]!.url, gistApiUrl(gistId))
  assert.equal(calls[0]!.init.method, 'GET')
  assert.equal(calls[0]!.init.redirect, 'error')
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, undefined)
  assert.equal(await fetchGistById(http, 'bad id').then((r) => !r.ok && r.code), 'bad-id')
  assert.equal(await fetchGistById(http, 'aaaaaaaabbbbbbbb').then((r) => !r.ok && r.code), 'not-found')
  const rate = await fetchGistById(async () => new Response('', { status: 403 }), 'aaaaaaaabbbbbbbb')
  assert.equal(!rate.ok && rate.code, 'rate-limit')
  const tooLarge = await fetchGistById(async () => new Response('x', { status: 200, headers: { 'content-length': '9999999' } }), 'aaaaaaaabbbbbbbb')
  assert.equal(!tooLarge.ok && tooLarge.code, 'too-large')
  const timedOut = await fetchGistById(
    async (_u, init) => new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    'aaaaaaaabbbbbbbb',
    { timeoutMs: 5 },
  )
  assert.equal(!timedOut.ok && timedOut.code, 'timeout')
  const net = await fetchGistById(async () => { throw new Error('offline') }, 'aaaaaaaabbbbbbbb')
  assert.equal(!net.ok && net.code, 'network')
})

test('snippet overwrite 备份与导入 JS 默认不信任（恢复备份清空信任）', () => {
  const prefs = normalizePrefs({})
  const ctrl = setupSnippets({ prefs: () => prefs, scheduleDeviceSave: () => {}, now: () => 3000, writeStyle: () => {} })
  const api = ctrl.api
  const css = api.create({ name: 'OldCss', type: 'css', content: '.old{}' })
  const js = api.create({ name: 'OldJs', type: 'js', content: "snippet.setCss('.old{}')" })
  assert.equal(css.ok && js.ok, true)
  if (!css.ok || !js.ok) return
  assert.equal(api.setJsTrust(js.snippet.id, true), true)
  assert.equal(prefs.snippetJsTrust[js.snippet.id] !== undefined, true)
  const imp = api.importBundle(serializeSnippetsBundle([jsSnippet({ id: 'snip-imp-1', content: "snippet.setCss('.new{}')" })]), 'overwrite', { revokeTrust: true })
  assert.equal(imp.ok, true)
  if (!imp.ok) return
  assert.equal(imp.backup, true)
  assert.equal(prefs.snippets.length, 1)
  assert.equal(prefs.snippets[0]!.id, 'snip-imp-1')
  assert.deepEqual(prefs.snippetJsTrust, {})
  const backups = api.listBackups()
  assert.equal(backups.length, 1)
  assert.equal(backups[0]!.count, 2)
  assert.equal(api.restoreBackup(0), true)
  assert.deepEqual(prefs.snippets.map((s) => s.name), ['OldCss', 'OldJs'])
  assert.deepEqual(prefs.snippetJsTrust, {})
  // merge 导入同 id 时 revokeTrust 也清掉旧信任
  assert.equal(api.setJsTrust(js.snippet.id, true), true)
  const merged = api.importBundle(serializeSnippetsBundle([js.snippet]), 'merge', { revokeTrust: true })
  assert.equal(merged.ok, true)
  assert.deepEqual(prefs.snippetJsTrust, {})
  ctrl.dispose()
})
