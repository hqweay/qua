import test from 'node:test'
import assert from 'node:assert/strict'
import { createAskRow, openAskRow, type AskOutcome } from '../src/view/editor/code-projections/ask-row.ts'

class FakeElement {
  className = ''
  type = ''
  rows = 0
  placeholder = ''
  value = ''
  hidden = false
  contentEditable = ''
  disabled = false
  textContent = ''
  readonly dataset: Record<string, string> = {}
  readonly children: FakeElement[] = []
  readonly attrs = new Set<string>()
  readonly listeners = new Map<string, ((event: FakeEvent) => void)[]>()

  append(...nodes: FakeElement[]): void { this.children.push(...nodes) }
  replaceChildren(...nodes: FakeElement[]): void { this.children.splice(0, this.children.length, ...nodes) }
  get childElementCount(): number { return this.children.length }
  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  setAttribute(name: string): void { this.attrs.add(name) }
  toggleAttribute(name: string, on: boolean): void { if (on) this.attrs.add(name); else this.attrs.delete(name) }
  focus(): void {}
  requestSubmit(): void { this.fire('submit') }
  fire(type: string, event: Partial<FakeEvent> = {}): void {
    const e: FakeEvent = { preventDefault() {}, stopPropagation() {}, ...event }
    for (const fn of this.listeners.get(type) ?? []) fn(e)
  }
  hook(name: string): FakeElement {
    const all = [...this.children, ...this.children.flatMap((child) => child.children)]
    return all.find((child) => child.dataset[name] !== undefined)!
  }
}
interface FakeEvent {
  key?: string
  shiftKey?: boolean
  isComposing?: boolean
  keyCode?: number
  preventDefault(): void
  stopPropagation(): void
}
async function withDom(run: () => Promise<void>): Promise<void> {
  const oldDocument = globalThis.document
  const oldRaf = globalThis.requestAnimationFrame
  ;(globalThis as { document?: unknown }).document = { createElement: () => new FakeElement() }
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { cb(0); return 1 }) as typeof requestAnimationFrame
  try { await run() } finally {
    if (oldDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = oldDocument
    globalThis.requestAnimationFrame = oldRaf
  }
}
const draft = (code: string, current: () => boolean = () => true, apply: () => void | boolean = () => {}): AskOutcome => ({
  ok: true,
  draft: { code, current, apply },
})

test('blank UI submit and IME/Shift+Enter do not run; explicit fix permits empty need', async () => withDom(async () => {
  const calls: string[] = []
  let finish: ((outcome: AskOutcome) => void) | undefined
  let preview: ((text: string) => void) | undefined
  let committed = 0
  const row = createAskRow('empty', {
    placeholder: 'Need', note: 'Note',
    run: (need, control) => {
      calls.push(need)
      preview = control.preview
      return new Promise((resolve) => { finish = resolve })
    },
    toggled: () => {},
  })
  row.open()
  const form = row.el.children[0]!
  const input = form.children[0]!
  form.requestSubmit()
  input.value = 'compose'
  input.fire('keydown', { key: 'Enter', isComposing: true })
  input.fire('keydown', { key: 'Enter', shiftKey: true })
  assert.deepEqual(calls, [])
  row.start('')
  assert.deepEqual(calls, [''])
  preview?.('streaming text')
  assert.equal(row.el.dataset.state, 'running')
  assert.equal(row.el.hook('askPreview').textContent, 'streaming text')
  finish?.(draft('validated SQL', () => true, () => { committed++ }))
  await Promise.resolve()
  assert.equal(row.el.dataset.state, 'ready')
  assert.equal(row.el.hook('askPreview').textContent, 'validated SQL')
  assert.equal(committed, 0)
  row.el.hook('askApply').fire('click')
  assert.equal(committed, 1)
  row.dispose()
}))

test('an obsolete source leaves the returned draft inert and ready', async () => withDom(async () => {
  let finish: ((result: AskOutcome) => void) | undefined
  let current = false
  let applied = 0
  const row = createAskRow(null, {
    placeholder: 'Need', note: 'Note',
    run: () => new Promise((resolve) => { finish = resolve }),
    toggled: () => {},
  })
  row.open('make chart')
  row.el.children[0]!.requestSubmit()
  finish?.(draft('validated chart', () => current, () => { applied++ }))
  await Promise.resolve()
  assert.equal(row.el.dataset.state, 'ready')
  row.el.hook('askApply').fire('click')
  assert.equal(applied, 0)
  assert.equal(row.el.dataset.state, 'ready')
  row.dispose()
}))

test('Continue keeps prior code out of need; failure and stop retain the validated draft', async () => withDom(async () => {
  const runs: { need: string; previous?: string; resolve(result: AskOutcome): void; signal?: AbortSignal }[] = []
  let valid = true
  const row = createAskRow('continue', {
    placeholder: 'Need', note: 'Note',
    run: (need, control, previous) => new Promise((resolve) => runs.push({ need, previous, resolve, signal: control.signal })),
    toggled: () => {},
  })
  row.open('Initial')
  const form = row.el.children[0]!
  const input = form.children[0]!
  form.requestSubmit()
  runs[0]!.resolve(draft('SELECT old', () => valid))
  await Promise.resolve()
  row.el.hook('askContinue').fire('click')
  assert.equal(input.value, '')
  assert.equal(row.el.hook('askPreview').textContent, 'SELECT old')
  input.value = 'Add order'
  form.requestSubmit()
  assert.equal(runs[1]!.need, 'Add order')
  assert.equal(runs[1]!.previous, 'SELECT old')
  runs[1]!.resolve({ ok: false, text: 'retry' })
  await Promise.resolve()
  assert.equal(row.el.dataset.state, 'failed')
  assert.equal(input.value, 'Add order')
  assert.equal(row.el.hook('askPreview').textContent, 'SELECT old')
  form.requestSubmit()
  const active = runs[2]!
  form.requestSubmit()
  assert.equal(active.signal?.aborted, true)
  active.resolve(draft('late'))
  await Promise.resolve()
  assert.equal(row.el.dataset.state, 'editing')
  assert.equal(row.el.hook('askPreview').textContent, 'SELECT old')
  row.el.hook('askRestore').fire('click')
  assert.equal(row.el.dataset.state, 'ready')
  assert.equal(row.el.hook('askPreview').textContent, 'SELECT old')
  row.el.hook('askContinue').fire('click')
  valid = false
  input.value = 'Retry against current source'
  form.requestSubmit()
  assert.equal(runs.length, 3)
  assert.equal(row.el.dataset.state, 'editing')
  assert.equal(row.el.hook('askPreview').textContent, 'SELECT old')
  row.el.hook('askDiscard').fire('click')
  input.value = 'Fresh request'
  form.requestSubmit()
  assert.equal(runs.length, 4)
  assert.equal(runs[3]!.previous, undefined)
  row.dispose()
}))

test('restoring a note preview also restores the matching request after a failed revision', async () => withDom(async () => {
  const row = createAskRow(null, {
    placeholder: 'Need', note: 'Note',
    async run(need) {
      if (need === 'Fail') return { ok: false, text: 'retry' }
      return draft(need + ' result')
    },
    toggled: () => {},
  })
  row.open('First')
  const request = row.el.children.find(child => child.className === 'blk-ask-request')!
  const form = row.el.hook('askForm')
  form.requestSubmit()
  await Promise.resolve()
  assert.equal(request.textContent, 'First')
  for (const need of ['Second', 'Fail']) {
    row.el.hook('askContinue').fire('click')
    row.el.hook('askNeed').value = need
    form.requestSubmit()
    await Promise.resolve()
  }
  assert.equal(row.el.dataset.state, 'failed')
  assert.equal(request.hidden, true)
  row.el.hook('askRestore').fire('click')
  assert.equal(row.el.hook('askPreview').textContent, 'Second result')
  assert.equal(request.textContent, 'Second')
  assert.equal(request.hidden, false)
  row.dispose()
}))

test('close aborts active work, reopening focuses a prefilled need, disposed queued opens stay closed', async () => withDom(async () => {
  openAskRow('queued', 'Queued need')
  const queued = createAskRow('queued', {
    placeholder: 'Need', note: 'Note', run: async () => ({ ok: false, text: 'unused' }), toggled: () => {},
  })
  queued.dispose()
  await Promise.resolve()
  assert.equal(queued.el.hidden, true)

  let finish: ((result: AskOutcome) => void) | undefined
  let signal: AbortSignal | undefined
  const row = createAskRow('reopen', {
    placeholder: 'Need', note: 'Note',
    run: (_need, control) => {
      signal = control.signal
      return new Promise((resolve) => { finish = resolve })
    },
    toggled: () => {},
  })
  row.open()
  row.start('')
  row.close()
  assert.equal(signal?.aborted, true)
  assert.equal(row.el.hidden, true)
  finish?.(draft('late result'))
  await Promise.resolve()
  assert.equal(row.el.dataset.state, 'editing')
  row.open('Prefilled')
  assert.equal(row.el.hidden, false)
  assert.equal(row.el.children[0]!.children[0]!.value, 'Prefilled')
  row.dispose()
}))

test('validated local results toggle to source, release on close and return without another request', async () => withDom(async () => {
  let requests = 0
  let disposed = 0
  const row = createAskRow(null, {
    placeholder: 'Need', note: 'Note',
    async run() {
      requests++
      return { ok: true, draft: {
        code: 'SELECT 1',
        current: () => true,
        apply: () => {},
        preview(host) {
          host.append(document.createElement('table'))
          return () => { disposed++ }
        },
      } }
    },
    toggled: () => {},
  })
  row.start('counts')
  await Promise.resolve()
  const source = row.el.hook('askPreview')
  const result = row.el.hook('askResult')
  const toggle = row.el.hook('askSource')
  assert.equal(result.childElementCount, 1)
  assert.equal(result.hidden, false)
  assert.equal(source.hidden, true)
  toggle.fire('click')
  assert.equal(result.hidden, true)
  assert.equal(source.hidden, false)
  assert.equal(source.textContent, 'SELECT 1')
  toggle.fire('click')
  assert.equal(disposed, 0)
  row.close()
  assert.equal(disposed, 1)
  assert.equal(result.childElementCount, 0)
  row.open()
  assert.equal(requests, 1)
  assert.equal(result.hidden, false)
  assert.equal(result.childElementCount, 1)
  row.dispose()
  assert.equal(disposed, 2)
}))
