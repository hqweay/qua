import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zoomCommands } from '../src/app/commands/zoom.ts'
import { batchEntry } from '../src/app/wiring/ai-batch.ts'
import { setupPages, type PagesDeps, type SplitPort } from '../src/app/wiring/pages.ts'
import { defaultAssistantSessions, type AssistantSessionsState } from '../src/core/ai/assistant-sessions.ts'
import { mkJournalBlock } from '../src/core/identity/journal.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { DEFAULT_PREFS } from '../src/core/infra/workspace.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'

const assistant = { kind: 'utility', face: 'assistant' } as const

function splitPages(root = mkJournalBlock('2026-01-01'), others: Block[] = []) {
  const ws = { activeId: root.id, blocks: [root, ...others] }
  const blocks = new BlockStore(ws.blocks)
  const kb = new MemoryKb(blocks)
  const editor = {
    doc: { roots: [root], folded: {} },
    shellCols: [],
    captureViewState: () => ({ sel: null, scroll: null }),
    suspendMirrorVisuals() {},
    container: { closest: () => null },
  }
  const sides = new Set<string>()
  let focused: string | null = null
  let minimized: string | null = null
  const port = {
    hasTab: id => sides.has(id),
    shown: id => (id === pages.splitTabs.mainId() || sides.has(id)) && minimized !== id,
    focusedTab: () => focused,
    focusMain: () => { port.focusTab(pages.splitTabs.mainId()) },
    focusTab: id => {
      if (!sides.has(id) && id !== pages.splitTabs.mainId()) return false
      if (minimized === id) minimized = null
      focused = sides.has(id) ? id : null
      return true
    },
    capture() {},
    release: id => {
      sides.delete(id)
      if (id === focused) focused = null
    },
  } satisfies Partial<SplitPort>
  const pages = setupPages({
    kb,
    syncSections() {},
    saveNow() {},
    warmDerived: () => null,
    getWs: () => ws,
    getMainEd: () => editor,
    getChrome: () => ({
      centerSurfaceEl: { hidden: true },
      centerTabsEl: { querySelector: () => null },
      centerHeadEl: {},
    }),
    setEd() {},
    syncCrumbs() {},
    renderDocks() {},
    surfacePlace: { capture: () => undefined },
    closedTabs: { read: () => [], write() {}, lib: () => 'test' },
    split: () => port,
  } as unknown as PagesDeps)
  pages.initTabs()
  return {
    pages,
    blocks,
    kb,
    mount: (id = pages.splitTabs.ensureAssistant()) => {
      sides.add(id)
      return id
    },
    minimize: (id: string) => {
      minimized = id
      if (sides.has(id)) focused = null
      else focused ??= sides.values().next().value ?? null
    },
  }
}

test('日记旁重复打开助手和恢复最小化都复用同一张页签，关助手保留日记', () => {
  const { pages, mount, minimize } = splitPages()
  const tabs = pages.splitTabs
  const journal = tabs.mainId()
  const id = mount()
  assert.equal(tabs.capable(id), true)
  assert.equal(tabs.isAssistant(id), true)
  assert.equal(tabs.ensureAssistant(), id)
  assert.equal(pages.openSurfacePlace(assistant), true)
  assert.equal(tabs.info(id)?.current, true)
  minimize(id)
  assert.equal(tabs.info(id)?.shown, false)
  assert.equal(pages.openSurfacePlace(assistant), true)
  assert.equal(tabs.info(id)?.shown, true)
  assert.equal(tabs.info(id)?.current, true)
  assert.deepEqual(tabs.ids(), [journal, id])
  assert.equal(pages.closeTab(), true)
  assert.equal(tabs.assistantId(), null)
  assert.deepEqual(tabs.ids(), [journal])
  assert.equal(tabs.info(journal)?.feed, true)
})

test('主屏已有助手时选择器复用它，历史回放命中副屏助手时不覆盖主屏', () => {
  const { pages, mount } = splitPages()
  const tabs = pages.splitTabs
  const main = tabs.mainId()
  pages.openSurfacePlace(assistant)
  assert.equal(tabs.ensureAssistant(), main)
  const settings = { kind: 'utility', face: 'settings' } as const
  pages.openSurfacePlace(settings)
  assert.equal(tabs.capable(main), false)
  const id = mount()
  assert.equal(pages.historyGo('back'), true)
  assert.equal(tabs.info(id)?.current, true)
  assert.deepEqual(tabs.info(main)?.surface, settings)
  assert.deepEqual(tabs.ids(), [main, id])
  assert.equal(pages.canGoBack(), false)
  assert.equal(pages.historyGo('back'), false)
  assert.deepEqual(tabs.info(main)?.surface, settings)
})

test('助手副屏聚焦时点笔记链接由主屏打开，助手保留原页签', () => {
  const { pages, mount } = splitPages()
  const tabs = pages.splitTabs
  const main = tabs.mainId()
  const id = mount()
  pages.activateTab(id)
  assert.equal(pages.pageDeps.setActiveId('note'), true)
  assert.equal(tabs.info(main)?.current, true)
  assert.equal(tabs.existingBlock('note'), main)
  assert.equal(tabs.assistantId(), id)
  assert.equal(tabs.shown(id), true)
})

test('从助手点回已最小化主屏的同页来源时恢复原屏，不重载页面', () => {
  const source = mkPageBlock('A')
  const { pages, mount, minimize } = splitPages(source)
  const tabs = pages.splitTabs
  const main = tabs.mainId()
  const id = mount()
  minimize(main)
  assert.equal(tabs.shown(main), false)
  assert.equal(tabs.info(id)?.current, true)
  assert.deepEqual(pages.pageDeps.rootIds(), [])
  zoomCommands({ ...pages.pageDeps, loadPage: () => assert.fail('同页只需恢复原屏') }).zoomTo(source.id)
  assert.equal(tabs.shown(main), true)
  assert.equal(tabs.info(main)?.current, true)
  assert.deepEqual(pages.pageDeps.rootIds(), [source.id])
  assert.deepEqual(tabs.ids(), [main, id])
})

test('新对话取可见主屏，切到副屏 B 再回助手仍保留 B 的材料，最小化主屏也不回退', () => {
  const a = mkPageBlock('A')
  const b = mkPageBlock('B')
  a.children.push(mkBlock('A content'))
  b.children.push(mkBlock('B content'))
  const { pages, mount, minimize, blocks, kb } = splitPages(a, [b])
  const tabs = pages.splitTabs
  const side = tabs.restoreSide(b.id)
  assert.ok(side)
  mount(side)
  const id = mount()
  pages.activateTab(id)
  let sessions = defaultAssistantSessions()
  const chat = batchEntry({
    blocks, kb, libraryId: 'split-test',
    currentPage: tabs.assistantPage,
    ai: () => ({ ...DEFAULT_PREFS.ai, startWithPage: true }),
    sessions: () => sessions,
    saveSessions: (next: AssistantSessionsState) => { sessions = next },
    writable: () => true,
    send: () => assert.fail('不得写库'),
    ask: () => assert.fail('不得发送请求'),
    placement: { openDock() {} },
  } as unknown as Parameters<typeof batchEntry>[0])
  const source = () => sessions.sessions[0]?.materials.pageId
  chat()
  assert.equal(source(), a.id)
  pages.activateTab(side)
  chat.refresh()
  assert.equal(source(), b.id)
  pages.activateTab(id)
  chat.refresh()
  assert.equal(source(), b.id)
  minimize(tabs.mainId())
  chat.refresh()
  assert.equal(tabs.assistantPage('start'), undefined)
  assert.equal(source(), b.id)
})
