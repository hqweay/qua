import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as core from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { createDerivedRowStream } from '../src/app/boot/derived-stream.ts'

class Element {
  isConnected = true
  children: Element[] = []
  classList = { add() {} }
  dataset: Record<string, string> = {}
  textContent = ''
  click?: () => void
  addEventListener(name: string, fn: () => void) { if (name === 'click') this.click = fn }
  appendChild(child: Element) { this.children.push(child) }
  append(child: Element) { this.appendChild(child) }
  replaceChildren() { this.children = [] }
}

// 只替换渲染依赖。真实宿主的方法、窗口、求值器和分页流在 Node 内跑，不挂编辑器。
function loadSurface(path: string, name: string) {
  const source = readFileSync(new URL('../src/ui/' + path, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports: Record<string, { prototype: object }> = {}
  const imports: Record<string, unknown> = {
    '../../core/index.ts': core,
    '../../core/infra/msg.ts': { t: (id: string) => id },
    '../views/view-axes.ts': { ViewAxesPanel: class { root = new Element(); render() {} } },
  }
  compileFunction(js, ['exports', 'require', 'document'])(
    exports, (id: string) => imports[id] ?? {}, { createElement: () => new Element() },
  )
  return exports[name]!.prototype
}

const queryPrototype = loadSurface('query/query-view.ts', 'ViewHost')

function delayedQuery(fail = false) {
  const gate = Promise.withResolvers<void>()
  const calls: string[] = []
  const warnings: string[] = []
  const view = Object.create(queryPrototype, {
    effective: { value: { where: { is: 'A' } }, writable: true },
    source: { value: { kind: 'query' } },
    viewKey: { value: '' },
  })
  Object.assign(view, {
    deps: {
      store: { revision: 0 }, host: () => undefined, queryEvaluated: true,
      toast: (id: string) => warnings.push(id),
      async loadCandidateWindow(spec: { where: { is: string } }) {
        const id = spec.where.is
        calls.push(id)
        if (id === 'A') await gate.promise
        if (fail && calls.length === 2) throw new Error('read failed')
        return { ids: [id], hits: [{ blockId: id, path: [] }], next: null }
      },
    },
    frozen: null, pendingRefresh: null, evalHitIds: new Set(),
    queryCacheable: () => false, evalContext: () => ({}), loadsChildren: () => false,
    sync: () => view.ensureFrozen(),
  })
  view.resetQueryWindow(view.effective, {})
  const running = view.fillPages()
  for (const is of ['B', 'C']) {
    view.effective = { where: { is } }
    view.ensureFrozen()
  }
  return { view, calls, warnings, running, release: () => gate.resolve() }
}

test('候选首屏在途连续换条件：旧页返回后自动取最新窗口一次，不等滚动', async () => {
  const { view, calls, running, release } = delayedQuery()
  assert.deepEqual(calls, ['A'])
  release()
  await running
  assert.deepEqual(calls, ['A', 'C'])
  assert.equal(view.panelPending(), false)
  assert.deepEqual(view.frozen.hits, [{ blockId: 'C', path: [] }])
})

test('换窗后新页失败只报一次；用户重试才再请求', async () => {
  const { view, calls, warnings, running, release } = delayedQuery(true)
  release()
  await running
  assert.deepEqual(calls, ['A', 'C'])
  assert.deepEqual(warnings, ['ui.query.refreshFailed'])
  await view.fillPages()
  assert.deepEqual(calls, ['A', 'C', 'C'])
  assert.equal(view.frozen.hits[0].blockId, 'C')
})

test('旧页在途时销毁窗口，不再拉取排队的条件或发布刷新结果', async () => {
  const { view, calls, running, release } = delayedQuery()
  let published = 0
  view.pendingRefresh = view.frozen
  view.finishRefresh = () => { published++ }
  view.queryWindow.dispose()
  view.queryWindow = null
  release()
  await running
  assert.deepEqual(calls, ['A'])
  assert.equal(published, 0)
})

const mountPrototype = loadSurface('chrome/mount-area.ts', 'MountArea')

function refButtons() {
  const host = { id: 'h', content: [], children: [], created: 0, modified: 0 }
  const sources = Array.from({ length: 3 }, (_, i) => ({
    ...host, id: 's' + i, content: [{ t: 'ref' as const, to: host.id, id: 'r' + i }],
  }))
  const store = new BlockStore([host, ...sources])
  const kb = new MemoryKb(store)
  const stream = (refKind: 'all' | core.RefKind) =>
    createDerivedRowStream({ client: null, workset: null, store, kb }, host, 'refs', { refKind })
  const win = new core.DerivedRowWindow(stream('all'), 2)
  let swapped: Promise<unknown> | undefined
  const lens = Object.create(mountPrototype)
  Object.assign(lens, {
    deps: { kb }, lensPart: 'view', refKind: 'all', derivedWindow: win, derivedWindowHost: host.id,
    kindOf: () => 'outline', groupOf: () => '', filterMaterial: () => ({}), lensOf: () => ({}),
    lensSection: (root: Element) => root, renderDerivedLens() {},
    render() { swapped = win.swap(stream(lens.refKind)) },
  })
  function buttons() {
    const root: Element = lens.paintDerivedLens(new Element(), host, { source: 'refs' })
    return new Map(root.children[0]?.children.map(b => [b.dataset.kind, b]))
  }
  return { buttons, win, swapped: () => swapped }
}

test('反链类型只展示完整、未按类型收窄的计数', async () => {
  const { buttons, win, swapped } = refButtons()
  await win.open()
  assert.equal(buttons().get('all')?.textContent, 'ui.mount.kind.all')
  await win.more()
  const complete = buttons()
  // 桌面端可异步从完整反链流取总数，等当前轮的计数 Promise 结清。
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(complete.get('inline')?.textContent, 'ui.mount.kind.inline 3')
  buttons().get('inline')!.click!()
  await swapped()
  assert.equal(buttons().get('all')?.textContent, 'ui.mount.kind.all')
  win.dispose()
})

test('反链切到空类型后重开面板仍能选全部', async () => {
  const { buttons, win, swapped } = refButtons()
  await win.open()
  buttons().get('property')!.click!()
  await swapped()
  assert.equal(win.snapshot().rows.length, 0)
  const all = buttons().get('all')
  assert.ok(all?.click)
  all.click()
  await swapped()
  assert.equal(win.snapshot().rows.length, 2)
  win.dispose()
})
