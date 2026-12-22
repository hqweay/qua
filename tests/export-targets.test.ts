/**
 * 导出目标集：多选块复制为图片时，导出的必须是**整组选中的根**，不是被右键的那一块。
 *
 * 判据来自 `targetsOfThisCall`（显式目标 → 块选区 → 单块）；这里钉的是导出 handler
 * 的接线——导出面本身早就按根序列叠多棵子树，缺的只是入口把选区读进来。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EXPORT_HANDLERS } from '../src/app/handlers/export.ts'
import type { App } from '../src/core/infra/ports.ts'

function fakeApp(opts: {
  selected?: string[]
  roots?: string[]
  caret?: string
  page?: string
  doc?: { folded?: Record<string, true>; bodyFolded?: Record<string, true> }
  filterSpec?: { verdict: (block: unknown, path: unknown) => 'keep' } | null
  protect?: ReadonlySet<string>
}) {
  const images: string[][] = []
  const folds: Array<
    | { folded?: Record<string, true>; bodyFolded?: Record<string, true>; filter?: { verdict: unknown; protect?: ReadonlySet<string> } }
    | undefined
  > = []
  const copied: string[][] = []
  const toasts: string[] = []
  const selected = opts.selected ?? []
  const roots = opts.roots ?? selected
  const app = {
    ed: {
      bsel: {
        hasBlockSelection: () => selected.length > 0,
        inBlockSelection: (id: string) => selected.includes(id),
        selectedRootIds: () => [...roots],
      },
      caretBlock: () => opts.caret ?? null,
      focusBlockId: () => opts.caret ?? null,
      rows: () => [],
      ...(opts.doc ? { doc: opts.doc } : {}),
      rowsProjection: {
        filterSpec: () => opts.filterSpec ?? null,
        protectNow: () => opts.protect ?? new Set<string>(),
      },
    },
    copyImage: (
      ids: readonly string[],
      fold?: {
        folded?: Record<string, true>
        bodyFolded?: Record<string, true>
        filter?: { verdict: unknown; protect?: ReadonlySet<string> }
      },
    ) => {
      images.push([...ids])
      folds.push(fold)
    },
    copyBlocks: (ids: readonly string[]) => void copied.push([...ids]),
    activePageId: () => opts.page ?? '',
    toast: (text: string) => void toasts.push(text),
  } as unknown as App
  return { app, images, folds, copied, toasts }
}

test('多选两块复制为图片：导出全部选中的根，不退回被右键的那一块', () => {
  const { app, images } = fakeApp({ selected: ['a', 'b'] })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'a' }, app), true)
  assert.deepEqual(images, [['a', 'b']])
})

test('父子同选：按最上层根导出，子树不会在图上出现两遍', () => {
  const { app, images } = fakeApp({ selected: ['a', 'b'], roots: ['a'] })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'b' }, app), true)
  assert.deepEqual(images, [['a']])
})

test('显式目标集（记录面批量菜单）照旧优先', () => {
  const { app, images } = fakeApp({ selected: ['a'], roots: ['a'] })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ targetIds: ['x', 'y'] }, app), true)
  assert.deepEqual(images, [['x', 'y']])
})

test('命令面板不带目标：导出当前页，不退光标那一块', () => {
  const { app, images } = fakeApp({ caret: 'caret-block', page: 'page-1' })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({}, app), true)
  assert.deepEqual(images, [['page-1']])
})

test('正文复制为图片：带上活动编辑器此刻的折叠快照（子树折叠原样进图）', () => {
  const { app, images, folds } = fakeApp({ doc: { folded: { a: true } } })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'a' }, app), true)
  assert.deepEqual(images, [['a']])
  assert.deepEqual(folds, [{ folded: { a: true } }])
})

test('只折身体不折子树：快照只带 bodyFolded，不带空 folded', () => {
  const { app, folds } = fakeApp({ doc: { bodyFolded: { a: true } } })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'a' }, app), true)
  assert.deepEqual(folds, [{ bodyFolded: { a: true } }])
})

test('一格都没折：快照为 undefined（回落全展开，与改口径前一致）', () => {
  const { app, folds } = fakeApp({ doc: { folded: {} } })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'a' }, app), true)
  assert.deepEqual(folds, [undefined])
})

test('记录面显式目标集：不拍折叠快照（折叠住宿主实例，不在活动编辑器 Doc 上）', () => {
  const { app, images, folds } = fakeApp({ doc: { folded: { x: true } } })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ targetIds: ['x', 'y'] }, app), true)
  assert.deepEqual(images, [['x', 'y']])
  assert.deepEqual(folds, [undefined])
})

test('记录面单块（surface=record）：同样不拍折叠快照', () => {
  const { app, folds } = fakeApp({ doc: { folded: { x: true } } })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'x', surface: 'record' }, app), true)
  assert.deepEqual(folds, [undefined])
})

test('筛选开着时复制为图片：快照带筛选规格与保护集（图只留命中行与上下文）', () => {
  const verdict = () => 'keep' as const
  const protect = new Set(['caret-1'])
  const { app, folds } = fakeApp({ filterSpec: { verdict }, protect })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ blockId: 'a' }, app), true)
  assert.equal(folds[0]?.filter?.verdict, verdict)
  assert.equal(folds[0]?.filter?.protect, protect)
  assert.equal(folds[0]?.folded, undefined)
})

test('记录面目标集即便正文开着筛选：快照仍为空（不把正文筛选误用到记录行上）', () => {
  const { app, folds } = fakeApp({ doc: { folded: { x: true } }, filterSpec: { verdict: () => 'keep' as const } })
  assert.equal(EXPORT_HANDLERS['core.export/image']!({ targetIds: ['x', 'y'] }, app), true)
  assert.deepEqual(folds, [undefined])
})

test('多选块复制为 Markdown 大纲：同样导出整组，而不是一块', () => {
  const { app, copied } = fakeApp({ selected: ['a', 'b'] })
  assert.equal(EXPORT_HANDLERS['core.export/markdown-outline']!({ blockId: 'a' }, app), true)
  assert.deepEqual(copied, [['a', 'b']])
})
