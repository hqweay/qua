import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test, type TestContext } from 'node:test'
import type { SearchHit, SearchResult } from '../../src/app/search/service.ts'
import type { SearchFaceDeps } from '../../src/ui/search/search-face.ts'

// 仅替换图标和预览 DOM。输入、防抖、查询、选中和打开都经 SearchFace 的真实入口。
const stub = 'data:text/javascript,' + encodeURIComponent(`
  export function renderIcon() {}
  export function emptyState() {}
  export class PreviewPane { sync() {} unmount() {} dispose() {} }
`)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/search-face.ts') &&
      ['./preview-pane.ts', '../../view/icons.ts', '../chrome/empty-state.ts'].includes(specifier)) {
      return { url: stub, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { SearchFace } = await import('../../src/ui/search/search-face.ts')
hooks.deregister()

class ElementStub extends EventTarget {
  value = ''
  dataset = {}
  append() {}
  appendChild() {}
  replaceChildren() {}
  setAttribute() {}
  querySelectorAll() { return [] }
}

function fixture(t: TestContext, compact = true) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => new ElementStub() } })
  const requests: ReturnType<typeof Promise.withResolvers<SearchResult>>[] = []
  const actions: string[] = []
  const recents: { blockId: string }[] = []
  const face = new SearchFace({
    compact,
    store: { subscribe: () => () => {} },
    kb: { resolveAlias: () => null },
    savedSearches: () => [],
    recents: () => recents,
    describe: (hit: SearchHit) => hit,
    query: () => {
      const request = Promise.withResolvers<SearchResult>()
      requests.push(request)
      return request.promise
    },
    openBlock: (id: string, place: string) => actions.push(place + '/' + id),
  } as unknown as SearchFaceDeps)
  t.after(() => {
    face.dispose()
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  face['paint'] = (...args) => face['setRows'](...args)
  face['pane'].focus = () => { actions.push('focus/' + face['selectedId']) }
  const input = face['input']
  const type = (value: string) => {
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  const enter = (mods: Partial<KeyboardEvent> = {}) =>
    input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter', ...mods }))
  const finish = async (i: number, ...ids: string[]) => {
    requests[i]!.resolve({ mode: 'fts', hits: ids.map((blockId) => ({ blockId, score: 0 })) })
    await requests[i]!.promise
  }
  return { face, input, type, enter, finish, actions, requests, recents }
}

test('快速 Ctrl / Shift 回车只打开新查询选中项一次，已到的结果可直接打开', async (t) => {
  const { face, type, enter, finish, actions, requests } = fixture(t)
  face.setTerm('first')
  await finish(0, 'old')
  enter({ ctrlKey: true })
  assert.deepEqual(actions, ['tab/old'])
  type('second')
  enter({ shiftKey: true })
  enter({ shiftKey: true })
  assert.equal(requests.length, 2)
  assert.deepEqual(actions, ['tab/old'])
  await finish(1, 'new', 'old')
  enter({ metaKey: true, shiftKey: true })
  assert.deepEqual(actions, ['tab/old', 'dock/new', 'tabWide/new'])
})

test('A → B → A 乱序只聚焦最后一批，空结果和拒绝不触发旧块', async (t) => {
  const { type, enter, finish, actions, requests } = fixture(t, false)
  for (const q of ['a', 'b', 'a']) {
    type(q)
    enter()
  }
  await finish(2, 'current')
  await finish(0, 'obsolete')
  await finish(1, 'late')
  assert.deepEqual(actions, ['focus/current'])
  type('none')
  enter({ ctrlKey: true })
  await finish(3)
  type('failure')
  enter({ shiftKey: true })
  requests[4]!.reject(new Error('query failed'))
  await assert.rejects(requests[4]!.promise)
  assert.deepEqual(actions, ['focus/current'])
})

test('组合期候选晚到不盖过提交结果，回车只打开确认后的词', async (t) => {
  const { face, input, enter, finish, actions, requests } = fixture(t)
  input.dispatchEvent(new Event('compositionstart'))
  input.dispatchEvent(Object.assign(new Event('compositionupdate'), { data: 'zhong' }))
  face['previewDebounce'].flush()
  assert.equal(enter({ isComposing: true }), true)
  assert.equal(enter({ keyCode: 229 }), true)
  assert.equal(requests.length, 1)
  input.value = '中'
  input.dispatchEvent(new Event('compositionend'))
  enter({ ctrlKey: true })
  await finish(1, 'confirmed')
  await finish(0, 'pinyin')
  assert.deepEqual(actions, ['tab/confirmed'])
  assert.equal(face['selectedId'], 'confirmed')
})

test('失焦、卸载和销毁不会补开在途结果，卸载保留可重挂的列表', async (t) => {
  const { face, input, type, enter, finish, actions, requests } = fixture(t)
  type('a')
  enter({ ctrlKey: true })
  input.dispatchEvent(new Event('blur'))
  await finish(0, 'a')
  type('b')
  enter({ ctrlKey: true })
  face.unmount()
  await finish(1, 'b')
  assert.equal(face['selectedId'], 'b')
  type('c')
  enter({ ctrlKey: true })
  face.dispose()
  await finish(2, 'c')
  assert.equal(requests.length, 3)
  assert.deepEqual(actions, [])
})

test('回放历史按块恢复非首条，重排跟随原块，已删时回首条，换词不沿用', async (t) => {
  const { face, enter, finish, actions } = fixture(t, false)
  face.setTerm('B')
  await finish(0, 'b1', 'b2')
  face.setTerm('A', 'a2')
  await finish(1, 'a3', 'a1', 'a2')
  enter()
  assert.deepEqual(actions, ['focus/a2'])
  face.setTerm('A', 'a1')
  await finish(2, 'a2', 'a1')
  enter()
  face.setTerm('A', 'gone')
  await finish(3, 'a3', 'a1')
  enter()
  face.setTerm('B')
  await finish(4, 'b1', 'a3')
  enter()
  assert.deepEqual(actions, ['focus/a2', 'focus/a1', 'focus/a3', 'focus/b1'])
})

test('搜索位置只带当前词的选中，快速回放时只认最后一个历史点', async (t) => {
  const { face, input, type, finish } = fixture(t, false)
  face.setTerm('A')
  await finish(0, 'a1', 'a2')
  input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowDown' }))
  const a = face.placeState()
  assert.deepEqual(a, { term: 'A', selectedId: 'a2' })
  type('B')
  assert.deepEqual(face.placeState(), { term: 'B', selectedId: '' })
  face.setTerm('B', 'b2')
  assert.deepEqual(face.placeState(), { term: 'B', selectedId: 'b2' })
  face.setTerm(a.term, a.selectedId)
  await finish(2, 'a1', 'a2')
  await finish(1, 'b1', 'b2')
  assert.deepEqual(face.placeState(), a)
  face.setTerm('B', 'b2')
  await finish(3)
  assert.deepEqual(face.placeState(), { term: 'B', selectedId: '' })
})

test('历史目标只应用一次，普通刷新保留后续选中，最近更新也能按块恢复', async (t) => {
  const { face, input, finish, recents } = fixture(t, false)
  face.setTerm('A', 'a2')
  await finish(0, 'a1', 'a2', 'a3')
  input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowDown' }))
  face.refresh()
  await finish(1, 'a1', 'a3', 'a2')
  assert.deepEqual(face.placeState(), { term: 'A', selectedId: 'a3' })
  recents.push({ blockId: 'r1' }, { blockId: 'r2' })
  face.setTerm('', 'r2')
  assert.deepEqual(face.placeState(), { term: '', selectedId: 'r2' })
  recents.pop()
  face.setTerm('', 'r2')
  assert.deepEqual(face.placeState(), { term: '', selectedId: 'r1' })
})
