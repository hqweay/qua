/** 插件：包声明的校验、后台脚本的隔离与协议、面板注入、磁盘宿主（装／换／删／数据／联网名单）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPluginPackage, isPluginFile, parsePluginManifest, pluginJsIssues, resolvePlugins, settingValues } from '../src/core/plugin/manifest.ts'
import { buildPluginWorkerSource, parsePluginMessage } from '../src/core/plugin/sandbox.ts'
import { panelUrl, pluginIconRef, PANEL_CSP, withPanelBridge } from '../src/core/plugin/panel.ts'
import { createPluginStore } from '../electron/plugins.ts'
import { Registry } from '../src/core/commands/registry.ts'
import { isBindingRowHidden, resolveBindings, resolveKey, setBindingRowPrefs, setPluginBindings, surfaceRowList } from '../src/core/infra/bindings.ts'
import { emptyRowPrefs, moveRowOrder, normalizeRowPrefs, withRowHidden, withRowOrder } from '../src/core/infra/row-prefs.ts'
import { normalizePrefs } from '../src/core/infra/workspace.ts'

const manifest = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ api: 1, id: 'demo', name: '示例', version: '1.0.0', permissions: ['read'], ...over })
const ok = (over?: Record<string, unknown>) => {
  const r = parsePluginManifest(manifest(over))
  assert.ok(r.ok, JSON.stringify(r))
  return r.manifest
}
const issues = (over: Record<string, unknown>) => {
  const r = parsePluginManifest(manifest(over))
  return r.ok ? [] : r.issues
}

test('声明：缺的、错的逐条说；权限和网址要对得上', () => {
  assert.deepEqual(ok().permissions, ['read'])
  assert.equal(ok().icon, 'lucide:puzzle')
  assert.ok(parsePluginManifest(`\uFEFF${manifest()}`).ok, '记事本存的带 BOM')
  assert.deepEqual(issues({ id: 'Bad Id' }), ['id'])
  assert.deepEqual(issues({ api: 2 }), ['api'])
  assert.deepEqual(issues({ permissions: ['files'] }), ['permissions'])
  assert.deepEqual(issues({ permissions: ['network'] }), ['hosts'], '要联网就得说连哪儿')
  assert.deepEqual(issues({ hosts: ['https://a.com'] }), ['hosts'], '没要联网却写了网址')
  assert.deepEqual(issues({ permissions: ['network'], hosts: ['http://a.com'] }), ['hosts'], '只收 https')
  assert.deepEqual(issues({ permissions: ['network'], hosts: ['https://a.com/path'] }), ['hosts'])
  assert.deepEqual(ok({ permissions: ['network'], hosts: ['https://a.com', 'http://127.0.0.1:8080'] }).hosts, ['https://a.com', 'http://127.0.0.1:8080'])
  assert.deepEqual(issues({ panels: [{ id: 'p', title: 'x', file: '../a.html' }] }), ['panels'])
  assert.equal(parsePluginManifest(undefined).ok, false)
  for (const bad of ['../x', '/x', 'a/../b', '.env', 'a/.git/x', 'a//b', 'a\\b', '']) assert.equal(isPluginFile(bad), false, bad)
  assert.ok(isPluginFile('dist/app-1.min.js'))
})

test('设置项：存过的类型对不上就回缺省', () => {
  const m = ok({ settings: [
    { key: 'n', type: 'number', title: 'n', default: 3 },
    { key: 's', type: 'select', title: 's', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], default: 'b' },
  ] })
  assert.deepEqual(settingValues(m, { n: '7', s: 'zzz' }), { n: 3, s: 'b' })
  assert.deepEqual(settingValues(m, { n: 7, s: 'a' }), { n: 7, s: 'a' })
})

test('坏包单独列出，不影响别的；同 id 只认第一个', () => {
  const r = resolvePlugins([
    { key: 'b-copy', digest: '2', manifestText: manifest(), jsText: '' },
    { key: 'a-demo', digest: '1', manifestText: manifest(), jsText: '' },
    { key: 'c', digest: '3', manifestText: '{', jsText: '' },
    { key: 'd', digest: '4', manifestText: manifest({ id: 'dd' }), jsText: 'import x from "y"' },
  ])
  assert.deepEqual(r.plugins.map((p) => p.key), ['a-demo'])
  assert.deepEqual(r.broken.map((b) => [b.key, b.issues]), [['b-copy', ['duplicate']], ['c', ['manifest-json']], ['d', ['js-import']]])
  assert.deepEqual(pluginJsIssues('function a() {}}'), ['js-syntax'])
})

/** 在 vm 里跑 Worker 源码：只给 Worker 真有的那几样 */
function boot(js: string) {
  const sent: Record<string, unknown>[] = []
  const on: Record<string, ((ev: unknown) => void)[]> = {}
  const self = { postMessage: (m: Record<string, unknown>) => void sent.push(structuredClone(m)) }
  const ctx = vm.createContext({
    self, postMessage: self.postMessage, fetch: () => 'leak', setTimeout, clearTimeout, Promise, console,
    addEventListener: (k: string, f: (ev: unknown) => void) => void (on[k] ??= []).push(f),
  })
  vm.runInContext(buildPluginWorkerSource(js, { id: 'demo', version: '1', locale: 'zh-CN' }), ctx)
  return { sent, post: (data: unknown) => on.message!.forEach((f) => f({ data })) }
}
const tick = () => new Promise((r) => setTimeout(r, 5))

test('后台脚本拿不到全局，只能经 qua；登记与调用都走协议', async () => {
  const w = boot(`
    qua.toast([typeof self, typeof fetch, typeof postMessage, typeof indexedDB, typeof importScripts, typeof __send, typeof __host].join())
    qua.command({ id: 'go', title: '走', run: async (c) => { const r = await qua.api('get-block', { block: { id: c.pageId } }); await qua.data.set('last', r) } })
  `)
  assert.equal((w.sent[0]!.call as { text: string }).text, Array(7).fill('undefined').join())
  assert.deepEqual(parsePluginMessage(w.sent[1]), { type: 'contribute', item: { kind: 'command', id: 'go', title: '走' } })
  assert.equal(w.sent[2]!.type, 'ready')
  w.post({ type: 'run', key: 'command:go', run: 'r1', context: { pageId: 'P' } })
  const api = w.sent[3]!
  assert.deepEqual([api.run, api.call], ['r1', { method: 'api', command: 'core.api/get-block', args: { block: { id: 'P' } } }])
  w.post({ type: 'reply', seq: api.seq, ok: true, value: 42 })
  await tick()
  const set = w.sent[4]!
  assert.deepEqual([set.run, set.call], ['r1', { method: 'data.set', key: 'last', value: 42 }], '等过一次回执之后仍算同一次动作')
  w.post({ type: 'reply', seq: set.seq, ok: true })
  await tick()
  assert.deepEqual(w.sent[5], { type: 'done', run: 'r1' })
})

test('当前页：晚订阅的也补收一次，之后照常', async () => {
  const w = boot(`setTimeout(() => qua.on('page', (id) => qua.toast(id)), 1)`)
  w.post({ type: 'event', name: 'page', detail: 'P1' })
  await tick()
  w.post({ type: 'event', name: 'page', detail: 'P2' })
  await tick()
  assert.deepEqual(w.sent.filter((m) => m.type === 'call').map((m) => (m.call as { text: string }).text), ['P1', 'P2'])
})

test('动作里抛错：报出来、照样收尾，别的动作不受影响', async () => {
  const w = boot(`qua.command({ id: 'bad', title: 'x', run: () => { throw new Error('坏了') } })`)
  w.post({ type: 'run', key: 'command:bad', run: 'r1' })
  await tick()
  assert.deepEqual(w.sent.slice(-2), [{ type: 'error', message: '坏了' }, { type: 'done', run: 'r1' }])
})

test('面板打开方式：默认槽、显式浮窗；面板按 Esc 只请宿主收浮窗', async () => {
  const w = boot(`qua.command({ id: 'open', title: 'open', run: async () => { await qua.openPanel('p', { surface: 'floating' }) } })`)
  w.post({ type: 'run', key: 'command:open', run: 'r1', context: {} })
  await tick()
  const call = w.sent.find((m) => m.type === 'call')!
  assert.deepEqual(call.call, { method: 'panel', id: 'p', surface: 'floating' })
  assert.deepEqual(parsePluginMessage({ type: 'call', seq: 1, call: { method: 'panel', id: 'p' } }), {
    type: 'call', seq: 1, run: '', call: { method: 'panel', id: 'p', surface: 'slot' },
  })
  assert.deepEqual(parsePluginMessage({ type: 'dismiss' }), { type: 'dismiss' })
  assert.deepEqual(parsePluginMessage({ type: 'shown' }), { type: 'shown' })
})

test('不合协议的消息不认', () => {
  for (const bad of [null, 1, {}, { type: 'x' }, { type: 'contribute', item: { kind: 'command', id: 'A B', title: 'x' } }, { type: 'call', seq: 1, call: { method: 'eval' } }]) {
    assert.equal(parsePluginMessage(bad), null)
  }
})

test('日志：Worker 的 console 变成协议消息，级别归一，长文本截断', () => {
  const w = boot('console.log("hi", { a: 1 }); console.error("boom")')
  const logs = w.sent.map(parsePluginMessage).filter((m) => m?.type === 'log')
  assert.deepEqual(logs, [
    { type: 'log', level: 'log', text: 'hi {"a":1}' },
    { type: 'log', level: 'error', text: 'boom' },
  ])
  const bad = parsePluginMessage({ type: 'log', level: 'nope', text: 'x'.repeat(1500) })
  assert.ok(bad && bad.type === 'log')
  assert.equal(bad.level, 'log')
  assert.equal(bad.text.length, 1000)
})

test('面板：桥排在页面自己的脚本之前；页面不许联网', () => {
  const at = (html: string) => { const x = withPanelBridge(html); return x.indexOf('__qua.js') < x.indexOf('mine') && x.includes('__qua.js') }
  for (const h of ['<!doctype html><html><head><script>mine</script></head></html>', '<html><body>mine</body></html>', 'mine']) assert.ok(at(h), h)
  assert.match(PANEL_CSP, /connect-src 'none'/)
  assert.equal(new URL(panelUrl('demo', 'a/p.html', 'abcdef0123456789', { id: 'demo', version: '1', locale: 'zh' })).hostname, 'demo')
})

test('磁盘宿主：装、换、改文件后指纹变、数据跟着卸载删掉；路径出不了插件文件夹', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-plugin-'))
  try {
    const store = createPluginStore(root, async () => new Response(''))
    const files = (js: string) => [{ path: 'plugin.json', data: Buffer.from(manifest()) }, { path: 'index.js', data: Buffer.from(js) }, { path: 'p.html', data: Buffer.from('<p>x</p>') }]
    assert.deepEqual(await store.install(files('1'), false), { ok: true, id: 'demo' })
    const first = (await store.list())[0]!
    assert.equal(first.jsText, '1')
    assert.deepEqual(await store.install(files('2'), false), { ok: false, reason: 'exists' })
    assert.ok((await store.dataSet('库一', 'demo', 'k', { a: 1 })).ok)
    await Promise.all([1, 2, 3].map((n) => store.dataSet('库一', 'demo', `n${n}`, n)))
    await store.dataSet('库二', 'demo', 'k', '别的库')
    assert.equal((await store.install(files('2'), true)).ok, true)
    assert.deepEqual(await store.dataGet('库一', 'demo'), { k: { a: 1 }, n1: 1, n2: 2, n3: 3 }, '换包不丢数据，并发写也不互相盖')
    assert.deepEqual(await store.dataGet('库二', 'demo'), { k: '别的库' }, '每个库各存一份')
    assert.notEqual((await store.list())[0]!.digest, first.digest)
    const before = (await store.list())[0]!.digest
    await writeFile(join(root, 'plugins/demo/p.html'), '<p>y</p>')
    assert.notEqual((await store.list())[0]!.digest, before, '面板文件变了也要重新确认')
    assert.deepEqual(await store.install([{ path: '../evil.js', data: Buffer.from('') }, ...files('1')], true), { ok: false, reason: 'files' })
    await writeFile(join(root, 'secret.txt'), 'S')
    assert.equal((await store.serve(new URL('qua-plugin://demo/%2e%2e/%2e%2e/secret.txt'))).status, 404)
    const page = await store.serve(new URL('qua-plugin://demo/p.html'))
    assert.match(await page.text(), /__qua\.js/)
    assert.equal((await store.remove('../demo')).ok, false)
    assert.ok((await store.remove('demo')).ok)
    assert.deepEqual([await store.list(), await store.dataGet('库一', 'demo'), await store.dataGet('库二', 'demo')], [[], {}, {}])
    // 「自己在改的」只能由应用里新建得来，包里带不进来
    assert.equal((await store.install([...files('1'), { path: '.dev', data: Buffer.from('') }], false)).ok, false)
    assert.ok((await store.install(files('1'), false, true)).ok)
    assert.equal((await store.list())[0]!.dev, true)
    assert.ok((await store.install(files('1'), true)).ok)
    assert.equal((await store.list())[0]!.dev, undefined, '装别人的包盖上去就不再是自己的')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('联网：只能去声明过的网址，跳转到别处也拦', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-plugin-'))
  try {
    const seen: string[] = []
    const store = createPluginStore(root, async (url) => {
      seen.push(url)
      if (url.endsWith('/away')) return new Response(null, { status: 302, headers: { location: 'https://evil.com/x' } })
      if (url.endsWith('/hop')) return new Response(null, { status: 302, headers: { location: '/ok' } })
      return new Response('hi')
    })
    await mkdir(join(root, 'plugins/net'), { recursive: true })
    await writeFile(join(root, 'plugins/net/plugin.json'), manifest({ id: 'net', permissions: ['network'], hosts: ['https://api.com'] }))
    assert.equal(((await store.fetch('net', 'https://api.com/hop', {})) as { text: string }).text, 'hi')
    assert.deepEqual(await store.fetch('net', 'https://evil.com/', {}), { error: 'not allowed: https://evil.com' })
    assert.deepEqual(await store.fetch('net', 'https://api.com/away', {}), { error: 'not allowed: https://evil.com' })
    assert.ok(seen.every((u) => u.startsWith('https://api.com/')), '不在名单里的一次都没发出去')
    assert.ok('error' in (await store.fetch('none', 'https://api.com/', {})))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('命令与菜单：登记、撤销；内置命令顶不掉；默认键位能触发，停用后消失', () => {
  const app = { toast: () => {}, ed: { probe: { compositionSeq: [] } } } as never
  const reg = new Registry(app, { 'core.a': () => 'core' }, [{ name: 'core.a', title: 'a', capability: 'read', undoable: false, version: '1', category: 'x' }])
  const decl = { name: 'plugin.demo/go', title: '走', capability: 'plugin' as const, undoable: false, version: '1', category: '插件' }
  const off = reg.register(decl, () => 'plugin')
  reg.register({ ...decl, name: 'core.a' }, () => 'evil')
  assert.equal(reg.invoke('plugin.demo/go').result, 'plugin')
  assert.equal(reg.invoke('core.a').result, 'core')
  setPluginBindings([
    { command: decl.name, kind: 'menu', when: 'blockMenuTarget', group: 'blockPlugin/demo', layer: 'plugin', label: '走' },
    { command: decl.name, kind: 'keymap', key: 'mod+alt+9', layer: 'plugin' },
  ])
  const key = { key: '9', code: 'Digit9', ctrlKey: true, altKey: true, metaKey: false, shiftKey: false } as KeyboardEvent
  assert.equal(resolveKey(key, {}, false).hit?.command, decl.name)
  assert.equal(resolveBindings('menu', { blockMenuTarget: true }, { prefix: 'blockPlugin/' }).length, 1)
  off()
  setPluginBindings([])
  assert.equal(reg.invoke('plugin.demo/go').ok, false)
  assert.equal(resolveBindings('menu', { blockMenuTarget: true }, { prefix: 'blockPlugin/' }).length, 0)
})

test('插件行：用户可隐藏与调序，核心行不受影响，失效 id 忽略', () => {
  const ctx = { editorTextFocus: true, blockMenuTarget: true }
  const slashOf = () => resolveBindings('slash', ctx, { prefix: 'slash/9-plugin' }).map((b) => b.command)
  const menuOf = () => resolveBindings('menu', ctx, { prefix: 'blockPlugin/' }).map((b) => b.command)
  setBindingRowPrefs(emptyRowPrefs())
  setPluginBindings([
    { command: 'plugin.demo/menu-a', kind: 'menu', when: 'blockMenuTarget', group: 'blockPlugin/demo', layer: 'plugin', label: 'A' },
    { command: 'plugin.demo/menu-b', kind: 'menu', when: 'blockMenuTarget', group: 'blockPlugin/demo', layer: 'plugin', label: 'B' },
    { command: 'plugin.demo/slash-a', kind: 'slash', when: 'editorTextFocus', group: 'slash/9-plugin', layer: 'plugin', label: 'A' },
    { command: 'plugin.demo/slash-b', kind: 'slash', when: 'editorTextFocus', group: 'slash/9-plugin', layer: 'plugin', label: 'B' },
  ])
  try {
    assert.deepEqual(slashOf(), ['plugin.demo/slash-a', 'plugin.demo/slash-b'])
    assert.deepEqual(menuOf(), ['plugin.demo/menu-a', 'plugin.demo/menu-b'])

    setBindingRowPrefs(withRowHidden(emptyRowPrefs(), 'slash', 'plugin.demo/slash-a|null', true))
    assert.deepEqual(slashOf(), ['plugin.demo/slash-b'])
    assert.ok(isBindingRowHidden('slash', 'plugin.demo/slash-a|null'))
    assert.deepEqual(
      surfaceRowList('slash').filter((r) => r.binding.layer === 'plugin').map((r) => [r.binding.command, r.hidden]),
      [['plugin.demo/slash-a', true], ['plugin.demo/slash-b', false]],
      '管理面还要看得到隐藏行，才能把开关画回来',
    )

    setBindingRowPrefs(withRowOrder(emptyRowPrefs(), 'slash', ['plugin.demo/slash-b|null', 'plugin.demo/slash-a|null']))
    assert.deepEqual(slashOf(), ['plugin.demo/slash-b', 'plugin.demo/slash-a'])

    setBindingRowPrefs(normalizeRowPrefs({
      slash: { hidden: ['stale', 'plugin.demo/slash-a|null'], order: ['stale', 'plugin.demo/slash-b|null'] },
      menu: { hidden: ['gone', 'plugin.demo/menu-b|null'], order: [] },
    }))
    assert.deepEqual(slashOf(), ['plugin.demo/slash-b'])
    assert.deepEqual(menuOf(), ['plugin.demo/menu-a'])
    assert.ok(
      resolveBindings('menu', ctx).some((b) => b.layer === 'core' && (b.group ?? '').startsWith('block/')),
      '插件行偏好不能筛掉本体菜单行',
    )
  } finally {
    setBindingRowPrefs(emptyRowPrefs())
    setPluginBindings([])
  }
})

test('行偏好：移动只在同组内换位，越界或跨组返回 null', () => {
  const rows = [
    { id: 'a', group: 'g1' },
    { id: 'b', group: 'g1' },
    { id: 'c', group: 'g2' },
    { id: 'd', group: 'g2' },
  ]
  assert.deepEqual(moveRowOrder(rows, 'b', -1), ['b', 'a', 'c', 'd'])
  assert.deepEqual(moveRowOrder(rows, 'a', 1), ['b', 'a', 'c', 'd'])
  assert.deepEqual(moveRowOrder(rows, 'c', 1), ['a', 'b', 'd', 'c'])
  assert.equal(moveRowOrder(rows, 'a', -1), null, '同组没有上一行')
  assert.equal(moveRowOrder(rows, 'b', 1), null, '同组没有下一行，不能跨到别的组')
  assert.equal(moveRowOrder(rows, 'gone', 1), null, '失效 id 不动')
})

test('行偏好：坏形状归一为空，未知面丢弃', () => {
  const prefs = normalizePrefs({
    bindingRowPrefs: {
      slash: { hidden: ['a', '', 'a', 3], order: ['x', 'x'] },
      menu: 'bad',
      other: { hidden: ['x'], order: [] },
    },
  } as never)
  assert.deepEqual(prefs.bindingRowPrefs, {
    slash: { hidden: ['a'], order: ['x'] },
    menu: { hidden: [], order: [] },
  })
})


test('图标：lucide 名，或包里的一张图片（文件必须在包里，按面板协议提供）', async () => {
  assert.equal(ok({ icon: 'lucide:star' }).icon, 'lucide:star')
  assert.equal(ok({ icon: 'icon.png' }).icon, 'icon.png')
  assert.equal(ok({ icon: 'assets/icon.svg' }).icon, 'assets/icon.svg')
  assert.equal(ok({ icon: 'bad icon' }).icon, 'lucide:puzzle', '不合法的图标退回默认')
  assert.equal(ok({ icon: '../icon.svg' }).icon, 'lucide:puzzle', '出包路径不认')
  assert.equal(ok({}).icon, 'lucide:puzzle')
  const panel = ok({ panels: [{ id: 'p', title: 'x', icon: 'assets/ui.webp', file: 'p.html' }] }).panels[0]!
  assert.equal(panel.icon, 'assets/ui.webp', '面板图标同一套写法')
  assert.equal(ok({ panels: [{ id: 'p', title: 'x', file: 'p.html' }] }).panels[0]!.icon, 'lucide:puzzle')

  // 插件图标与面板图标里的图片文件都算「声明的文件」：不在包里就报缺文件
  const text = manifest({ icon: 'icon.svg' })
  const missing = checkPluginPackage([{ path: 'plugin.json', size: 10, text }, { path: 'index.js', size: 1, text: '1' }])
  assert.ok(missing.issues.includes('file-missing'))
  assert.deepEqual(missing.missingFiles, ['icon.svg'])
  const missingPanel = checkPluginPackage([
    { path: 'plugin.json', size: 10, text: manifest({ panels: [{ id: 'p', title: 'x', icon: 'ui.png', file: 'p.html' }] }) },
    { path: 'index.js', size: 1, text: '1' },
    { path: 'p.html', size: 1, text: '<p>x</p>' },
  ])
  assert.deepEqual(missingPanel.missingFiles, ['ui.png'])
  const good = checkPluginPackage([{ path: 'plugin.json', size: 10, text }, { path: 'index.js', size: 1, text: '1' }, { path: 'icon.svg', size: 4 }])
  assert.equal(good.ok, true)

  // 图标引用解析：图片进面板协议；lucide 名与 emoji 原样
  assert.equal(pluginIconRef('demo', 'icon.svg'), 'qua-plugin://demo/icon.svg')
  assert.equal(pluginIconRef('demo', 'assets/icon.png'), 'qua-plugin://demo/assets/icon.png')
  assert.equal(pluginIconRef('demo', 'lucide:star'), 'lucide:star')
  assert.equal(pluginIconRef('demo', 'x'), 'x')

  // 后台脚本登记的图标也认包内图片路径
  assert.deepEqual(parsePluginMessage({ type: 'contribute', item: { kind: 'command', id: 'go', title: '走', icon: 'icon.svg' } }), {
    type: 'contribute',
    item: { kind: 'command', id: 'go', title: '走', icon: 'icon.svg' },
  })

  // 磁盘宿主按面板协议提供图标文件（image/*），且不出插件目录
  const root = await mkdtemp(join(tmpdir(), 'qua-plugin-'))
  try {
    const store = createPluginStore(root, async () => new Response(''))
    const files = [
      { path: 'plugin.json', data: Buffer.from(manifest({ icon: 'icon.svg' })) },
      { path: 'index.js', data: Buffer.from('1') },
      { path: 'icon.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>') },
    ]
    assert.ok((await store.install(files, false)).ok)
    assert.equal((await store.list())[0]!.manifestText?.includes('icon.svg'), true)
    const res = await store.serve(new URL('qua-plugin://demo/icon.svg'))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/svg+xml')
    assert.match(await res.text(), /<svg/)
    assert.equal((await store.serve(new URL('qua-plugin://demo/missing.svg'))).status, 404)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
