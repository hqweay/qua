import assert from 'node:assert/strict'
import test from 'node:test'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import { mkBlock, textRuns } from '../src/core/index.ts'
import { t } from '../src/core/infra/msg.ts'
import type { App } from '../src/core/infra/ports.ts'
import { buildCopyHtml } from '../src/view/editor/clipboard-flavor.ts'
import { ClipboardOps } from '../src/view/editor/clipboard-ops.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

const tag = buildCopyHtml('tag', { kind: 'tag', ids: ['0123456789abcdef0123456789abcdef'] })
const files = [new File(['image'], 'photo.png', { type: 'image/png' })]

function setup() {
  const a = mkBlock('first')
  const b = mkBlock('second')
  const roots = [a, b]
  const writes: string[] = []
  const notices: string[] = []
  const selection = { roots: [a.id], rows: [a.id, b.id] }
  const editor = {
    viewEpoch: 0,
    sel: { aBlock: a.id, hBlock: a.id, aOff: 1, hOff: 3 },
    doc: { roots },
    store: { blocks: roots, find: (id: string) => roots.find(block => block.id === id) },
    bsel: {
      hasBlockSelection: () => selection.roots.length > 0,
      selectedRootIds: () => [...selection.roots],
      selectedRowIds: () => [...selection.rows],
    },
    selectionTargetIds: () => [...selection.rows],
  }
  const clip = new ClipboardOps(editor as unknown as BlockEditor)
  clip.pasteIntoSelection = () => { writes.push('blocks'); return 'moved' }
  clip.pasteParsed = () => {
    writes.push('markdown')
    return { applied: true, refused: false, unsupported: [] }
  }
  const data = { text: 'hi', html: '', files: [] as File[], refs: { ids: [b.id], move: true } }
  const app = {
    ed: Object.assign(editor, { clip }),
    readFlavors: async () => data,
    readText: async () => '# heading',
    pasteTag: (ids: string[]) => writes.push('tag ' + ids.join(' ')),
    insertDroppedFiles: (_files: File[], _unused: unknown, target: { afterBlock: string }) => writes.push('file ' + target.afterBlock),
    toast: (msg: string) => notices.push(msg),
  }
  const start = (kind: 'into-selection' | 'markdown' | 'plain') =>
    STRUCT_HANDLERS[`core.editor/paste-${kind}`]!({}, app as unknown as App)
  return { a, b, app, start, selection, data, writes, notices }
}

test('读取剪贴板期间切换编辑器、换页、改选或取消选区，均不能搬块', async () => {
  for (const change of ['editor', 'page', 'selection', 'clear']) {
    const { app, b, selection, start, writes, notices } = setup()
    assert.equal(start('into-selection'), true)
    if (change === 'editor') app.ed = { ...app.ed }
    if (change === 'page') app.ed.viewEpoch++
    if (change === 'selection') selection.roots = [b.id]
    if (change === 'clear') selection.roots = []
    await Promise.resolve()
    assert.deepEqual(writes, [], change)
    assert.deepEqual(notices, [], change)
  }
})

test('粘贴标签要核对每一行，父块未变也不能贴给后来选中的子块', async () => {
  const { a, selection, start, writes, data } = setup()
  data.html = tag
  start('into-selection')
  selection.rows = [a.id]
  await Promise.resolve()
  assert.deepEqual(writes, [])
  start('into-selection')
  await Promise.resolve()
  assert.deepEqual(writes, ['tag ' + a.id])
})

test('文件和剪切块均只在发起粘贴的选区生效', async () => {
  const { b, selection, start, writes, data } = setup()
  data.files = files
  start('into-selection')
  selection.roots = [b.id]
  await Promise.resolve()
  assert.deepEqual(writes, [])
  start('into-selection')
  await Promise.resolve()
  data.files = []
  start('into-selection')
  await Promise.resolve()
  assert.deepEqual(writes, ['file ' + b.id, 'blocks'])
})

test('粘贴 Markdown 在换页、改选块、移动光标或选区内容变化后放弃，原落点不变时写入', async () => {
  for (const change of ['page', 'selection', 'caret', 'content', 'none']) {
    const { a, b, app, selection, start, writes, notices } = setup()
    if (change !== 'selection') selection.roots = []
    start('markdown')
    if (change === 'page') app.ed.viewEpoch++
    if (change === 'selection') selection.roots = [b.id]
    if (change === 'caret') app.ed.sel.hOff++
    if (change === 'content') a.content = textRuns('other')
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(writes, change === 'none' ? ['markdown'] : [], change)
    assert.deepEqual(notices, [], change)
  }
})

test('读剪贴板失败给出读取提示，三条命令都不写入', async () => {
  for (const kind of ['into-selection', 'markdown', 'plain'] as const) {
    const { app, start, writes, notices } = setup()
    app.readFlavors = app.readText = async () => { throw new Error('unavailable') }
    start(kind)
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(notices, [t('err.clipboardReadFailed')])
    assert.deepEqual(writes, [])
  }
})
