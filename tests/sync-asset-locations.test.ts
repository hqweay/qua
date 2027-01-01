import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { assetGapMenuRows, setupAssetLocations } from '../src/app/sync/asset-locations.ts'
import { t } from '../src/core/infra/msg.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { ASSET_LOCATION_PAGE_SIZE as size, assetGapNoticesOf } from '../src/core/sync/asset-gaps.ts'

const hash = 'a'.repeat(64)
const other = 'b'.repeat(64)
const location = (id: string) => ({ id, title: `${id}.png`, path: 'Page › Chapter', deleted: false })
const ok = (...rows: unknown[]) => ({ status: 'ok', rows })
const empty = (hash: string) => ({ hash, total: 0, locations: [] })

function activate(row: ReturnType<typeof assetGapMenuRows>[number]): void {
  assert.ok('onActivate' in row, `菜单项缺少操作 ${row.label}`)
  row.onActivate()
}

class NodeStub {
  tag: string
  parent?: NodeStub
  children: NodeStub[] = []
  text = ''
  onclick?: () => void
  attached = false
  constructor(tag: string) { this.tag = tag }
  get isConnected(): boolean { return this.parent?.isConnected ?? this.attached }
  get textContent(): string { return this.text + this.children.map(x => x.textContent).join(' ') }
  set textContent(text: string) { this.text = text; this.replaceChildren() }
  setAttribute(): void {}
  focus(): void {}
  append(...nodes: NodeStub[]): void {
    for (const node of nodes) { node.parent = this; this.children.push(node) }
  }
  replaceChildren(...nodes: NodeStub[]): void {
    for (const node of this.children) node.parent = undefined
    this.children = []
    this.append(...nodes)
  }
  remove(): void {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = undefined
  }
  buttons(): NodeStub[] {
    return this.tag === 'button' ? [this] : this.children.flatMap(child => child.buttons())
  }
  click(text: string): void {
    const button = this.buttons().find(node => node.textContent.includes(text))
    assert.ok(button?.onclick, `missing action ${text}: ${this.textContent}`)
    button.onclick()
  }
}

type Deps = Parameters<typeof setupAssetLocations>[0]
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
function fixture(ctx: TestContext, result: unknown, deps: Pick<Deps, 'read'> & Partial<Deps>, quiet = false) {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (tag: string) => new NodeStub(tag) } })
  ctx.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  let root = new NodeStub('div')
  let close: (() => void) | undefined
  const warnings: { text: string; action?: { label: string; run(): void } }[] = []
  const opened: string[] = []
  const locations = setupAssetLocations({
    libraryKey: () => 'library:1',
    layers: {
      toast(text, kind, action) {
        assert.equal(kind, 'warn')
        warnings.push({ text, action: Array.isArray(action) ? action[0] : action })
      },
      openDrawer(_title, render, opts) {
        root.attached = false
        root = new NodeStub('div')
        close = opts?.onClose
        render(root as unknown as HTMLElement)
        root.attached = true
      },
      closeDrawer() { close?.(); root.attached = false },
    },
    load: async () => {},
    pathOf: () => [],
    isAssetProp: name => name === 'media',
    openParent: id => { opened.push(id); return true },
    ...deps,
  })
  const notices = assetGapNoticesOf(result)
  if (!quiet) locations.toast(notices)
  return {
    warnings, opened, close: () => close?.(), root: () => root,
    menu: (gaps = notices) => assetGapMenuRows(gaps, locations.open),
    show(i = 0) { warnings[i].action!.run(); return root },
  }
}

test('两类缺口按点击分别查，待检查无动作；定位时只补读选中的块，按多值资产属性复核后关抽屉', async ctx => {
  const block = mkBlock('', { props: { media: [other, hash.toUpperCase()] } })
  const calls: string[][] = []
  const loaded: string[][] = []
  const f = fixture(ctx, { missing: [hash], unreadable: [other], deferredCount: 4 }, {
    read: async hashes => {
      calls.push([...hashes])
      return ok({ hash: hashes[0], total: 2, locations: [location(block.id), { ...location('old'), deleted: true }] })
    },
    load: async ids => { loaded.push([...ids]) },
    pathOf: () => [block],
  })
  assert.deepEqual(calls, [])
  assert.equal(f.warnings.length, 3)
  assert.equal(f.warnings[2].action, undefined)
  const first = f.show()
  assert.equal(f.show(), first)
  await settle()
  assert.ok(first.textContent.includes(f.warnings[0].text))
  const root = f.show(1)
  await settle()
  assert.deepEqual(calls, [[hash], [other]])
  assert.ok(root.textContent.includes(f.warnings[1].text))
  assert.ok(root.textContent.includes(t('ui.sync.assetReferenceCount', { n: 2 })))
  assert.ok(root.textContent.includes(t('ui.dock.trash')))
  assert.equal(root.buttons().length, 1)
  assert.match(root.textContent, /Page › Chapter/)
  root.click(block.id)
  root.click(block.id)
  await settle()
  assert.deepEqual(loaded, [[block.id]])
  assert.deepEqual(f.opened, [block.id])
  assert.equal(root.isConnected, false)
})

test('静默同步不弹提示也能按分类从菜单找回位置；待检查只有数字，补齐后菜单不残留', async ctx => {
  const calls: string[][] = []
  const f = fixture(ctx, { missing: [hash], unreadable: [other], deferredCount: 6 }, {
    read: async hashes => { calls.push([...hashes]); return ok(...hashes.map(empty)) },
  }, true)
  const rows = f.menu()
  assert.deepEqual(f.warnings, [])
  assert.deepEqual(calls, [])
  assert.deepEqual(rows.map(row => row.label), [
    t('ui.sync.menu.assetsMissing', { n: 1 }), t('ui.sync.menu.assetsUnreadable', { n: 1 }),
    t('ui.sync.menu.assetsDeferred', { n: 6 }),
  ])
  assert.ok('disabled' in rows[2] && rows[2].disabled === true)
  assert.equal('onActivate' in rows[2], false)
  activate(rows[1])
  await settle()
  assert.ok(f.root().textContent.includes(t('ui.sync.assetsUnreadable', { n: 1 })))
  activate(rows[0])
  await settle()
  assert.deepEqual(calls, [[other], [hash]])
  assert.ok(f.root().textContent.includes(t('ui.sync.assetsMissing', { n: 1 })))
  assert.deepEqual(f.menu(assetGapNoticesOf({ ok: true, missing: [], unreadable: [] })), [])
})

test('同库旧提示仍对应当时那份附件，换库后旧提示、菜单、在途反查及补读不能抢占新库', async ctx => {
  const block = mkBlock('', { props: { _asset: hash } })
  let key = 'lib-a:1'
  const calls: string[][] = []
  const f = fixture(ctx, { missing: [hash] }, {
    libraryKey: () => key,
    read: async hashes => {
      calls.push([...hashes])
      return ok({ hash: hashes[0], total: 1, locations: [location(block.id)] })
    },
    pathOf: () => [block],
  })
  const oldMenu = f.menu()
  const current = assetGapNoticesOf({ missing: [other] })
  activate(f.menu(current)[0])
  await settle()
  block.modified++
  const first = f.show()
  await settle()
  assert.deepEqual(calls, [[other], [hash]])
  first.click(block.id)
  key = 'lib-a:2'
  await settle()
  assert.deepEqual(f.opened, [])
  f.close()
  f.show()
  activate(oldMenu[0])
  assert.equal(calls.length, 2)
  activate(f.menu(current)[0])
  key = 'lib-b:2'
  await settle()
  assert.equal(calls.length, 3)
  assert.equal(f.root().buttons().some(button => button.textContent.includes(block.id)), false)
})

test('没有桥、未就绪、异常、漏回、错序、截断与损坏不能显示没有引用，重试收到完整空结果才显示', async ctx => {
  const responses = [
    undefined, { status: 'not-ready' }, new Error('busy'), ok(), ok(empty(other)),
    ok({ hash, total: 1, locations: [] }), ok({ hash, total: 1, locations: [{}] }),
    ok({ hash, total: 2, locations: [location('dup'), location('dup')] }), ok(empty(hash)),
  ]
  const f = fixture(ctx, { missing: [hash] }, { read: async () => {
    const reply = responses.shift()
    if (reply instanceof Error) throw reply
    return reply
  } })
  const root = f.show()
  await settle()
  for (let remaining = responses.length; remaining > 0; remaining--) {
    assert.equal(responses.length, remaining)
    assert.ok(root.textContent.includes(t('ui.sync.assetLocationsFailed')))
    assert.ok(!root.textContent.includes(t('ui.sync.assetNoLocations')))
    root.click(t('ui.asset.retry'))
    await settle()
  }
  assert.ok(root.textContent.includes(t('ui.sync.assetNoLocations')))
  assert.ok(root.textContent.includes(hash))
})

test('按点击续取附件与位置，双击不重复请求；跨页重号提示刷新，不重复拼接', async ctx => {
  const hashes = Array.from({ length: size + 1 }, (_, i) => i.toString(16).padStart(64, '0'))
  const calls: [number, number][] = []
  const f = fixture(ctx, { missing: hashes }, { read: async (batch, offset) => {
    calls.push([batch.length, offset])
    return ok(...batch.map(h => h !== hashes[0] ? empty(h) : {
      hash: h, total: size + 1, locations: offset ? [location('0')] : Array.from({ length: size }, (_, i) => location(String(i))),
    }))
  } })
  const root = f.show()
  await settle()
  const amounts = { shown: size, total: size + 1 }
  const more = t('ui.sync.assetMoreFiles', amounts)
  root.click(more)
  root.click(more)
  await settle()
  root.click(t('ui.refFilter.showMore', amounts))
  await settle()
  assert.deepEqual(calls, [[size, 0], [1, 0], [1, size]])
  assert.ok(root.textContent.includes(t('ui.sync.assetLocationGone')))
  root.click(t('menu.item.reload'))
  await settle()
  assert.deepEqual(calls.at(-1), [size, 0])
})

test('同一附件翻至最后一页始终保留首批，下一次刷新前总量缩小时提示变化', async ctx => {
  for (const changed of [false, true]) {
    const locations = Array.from({ length: size + 1 }, (_, i) => location(`item-${i}`))
    const f = fixture(ctx, { missing: [hash] }, {
      read: async (_batch, offset) => ok(changed && offset ? empty(hash) : {
        hash, total: locations.length, locations: locations.slice(offset, offset + size),
      }),
    })
    const root = f.show()
    await settle()
    const more = t('ui.refFilter.showMore', { shown: size, total: size + 1 })
    root.click(more)
    await settle()
    assert.ok(root.textContent.includes('item-0.png'))
    assert.equal(root.textContent.includes(`item-${size}.png`), !changed)
    assert.equal(root.textContent.includes(t('ui.sync.assetLocationGone')), changed)
    assert.ok(!root.textContent.includes(more))
  }
})

test('加载不全明确提示，已删除祖先或只剩子块引用时不误跳，关闭或替换抽屉后迟到的定位也不能抢焦点', async ctx => {
  const parent = mkBlock()
  const block = mkBlock()
  block.children.push(mkBlock('', { props: { _asset: hash } }))
  let path = [parent, block]
  const f = fixture(ctx, { missing: [hash], unreadable: [other] }, {
    read: async hashes => ok({ hash: hashes[0], total: 1, locations: [location(block.id)] }),
    pathOf: () => path,
  })
  async function click() {
    f.close()
    const root = f.show()
    await settle()
    root.click(block.id)
    return root
  }
  const moved = await click()
  await settle()
  assert.ok(moved.textContent.includes(t('ui.sync.assetLocationGone')))
  block.props = { _poster: hash }
  parent.props = { _deletedAt: 1 }
  const deleted = await click()
  await settle()
  assert.ok(deleted.textContent.includes(t('ui.sync.assetLocationGone')))
  path = []
  const unloaded = await click()
  await settle()
  assert.ok(unloaded.textContent.includes(t('ui.toast.openIncomplete')))
  path = [block]
  unloaded.click(block.id)
  f.close()
  await settle()
  const replaced = f.show()
  await settle()
  replaced.click(block.id)
  f.show(1)
  await settle()
  assert.deepEqual(f.opened, [])
})
