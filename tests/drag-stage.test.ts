import assert from 'node:assert/strict'
import test from 'node:test'
import { besideOf, registerStageEditor, spotBeside, stageOf, stageRows } from '../src/view/editor/drag-stage.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

/** 只造这一屏用得到的那几格 */
function editor(rows: [string, number][], more: Record<string, unknown> = {}): BlockEditor {
  const nested: unknown[] = []
  return {
    container: { querySelectorAll: () => nested, nested },
    rows: () => rows.map(([id, depth]) => ({ block: { id }, depth })),
    rowPosition: (id: string) => { const i = rows.findIndex((r) => r[0] === id); return i === -1 ? undefined : i },
    doc: { roots: [{ id: rows[0]![0] }] },
    mirrorBody: false,
    ...more,
  } as unknown as BlockEditor
}
function withMirror() {
  const page = editor([['页', 0], ['甲', 1], ['镜', 1], ['乙', 1]])
  const inner = editor([['源', 0], ['里一', 1], ['里二', 1]], { mirrorBody: true, embedOwner: page, embedHostId: '镜' })
  registerStageEditor(page)
  registerStageEditor(inner)
  ;(page.container as unknown as { nested: unknown[] }).nested.push(inner.container)
  return { page, inner }
}

test('镜像里的行夹在宿主行的位置上，层级接着宿主往下数', () => {
  const { page } = withMirror()
  const rows = stageRows(page)
  assert.deepEqual(rows.map((r) => [r.id, r.depth]), [['页', 0], ['甲', 1], ['源', 1], ['里一', 2], ['里二', 2], ['乙', 1]])
  assert.ok(rows.every((r, i) => i === 0 || r.pos > rows[i - 1]!.pos))
})

test('镜像挂上或摘下，别的行的次序号不变：拖着滚动时空位不跳', () => {
  const { page } = withMirror()
  const pos = (id: string, m?: Map<string, BlockEditor>) => stageRows(page, m).find((r) => r.id === id)!.pos
  assert.equal(pos('乙'), pos('乙', new Map()))
})

test('镜像首行的前后归正文、里面归源块；镜像里其余的行都归镜像那台', () => {
  const { page, inner } = withMirror()
  assert.deepEqual(besideOf(inner, '源'), { ed: page, id: '镜' })
  assert.deepEqual(besideOf(inner, '里一'), { ed: inner, id: '里一' })
  assert.equal(stageRows(page).find((r) => r.id === '源')!.ed, inner)
})

test('镜像与正文同一屏；宿主行不在正文里时自成一屏', () => {
  const { page, inner } = withMirror()
  assert.equal(stageOf(inner), page)
  assert.equal(stageOf(page), page)
  const lost = editor([['源', 0]], { mirrorBody: true, embedOwner: page, embedHostId: '没有这一行' })
  assert.equal(stageOf(lost), lost)
})

test('缝挨着被拖那一块的另一份：落点改由旁边的行来说，不说「放到自己前面」', () => {
  const { page, inner } = withMirror()
  const rows = stageRows(page)
  const at = (id: string) => rows.findIndex((r) => r.id === id)
  assert.deepEqual(spotBeside(rows, at('里一'), 'before', new Set(['里一'])), { ed: inner, id: '里二', zone: 'before' })
  assert.deepEqual(spotBeside(rows, at('里二'), 'after', new Set(['里二'])), { ed: inner, id: '里一', zone: 'after' })
  assert.deepEqual(spotBeside(rows, at('里一'), 'before', new Set(['里一', '里二'])), { ed: inner, id: '源', zone: 'inside' })
  assert.deepEqual(spotBeside(rows, at('乙'), 'before', new Set(['里一'])), { ed: page, id: '乙', zone: 'before' })
})
