/**
 * 行底板：整行的底色只有一份画法。
 * 每种状态各写一条 `background`，就各自决定从哪开始、盖几行——引述只亮抬头、底色从最左留白铺起都是这么来的。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { joinPlates, plateRows } from '../src/view/editor/row-plate.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

const dir = new URL('../src/styles/', import.meta.url)

/** 逗号切选择器，但不切 `:is(a, b)` 里面的 */
function splitSelectors(raw: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of raw) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  return [...out, cur].map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '')
}

const rules = readdirSync(dir)
  .filter((f) => f.endsWith('.css'))
  .flatMap((file) => {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) =>
      splitSelectors(m[1] ?? '').map((sel) => ({ file, sel, body: m[2] ?? '' })),
    )
  })

/** 选择器最后一段落在行本身（不是它的子元素，也不是伪元素） */
const onRowItself = (sel: string): boolean => /^\.blk(?![\w-])/.test(lastCompound(sel)) && !lastCompound(sel).includes('::')

function lastCompound(sel: string): string {
  let depth = 0
  let from = 0
  for (let i = 0; i < sel.length; i++) {
    if (sel[i] === '(' || sel[i] === '[') depth++
    if (sel[i] === ')' || sel[i] === ']') depth--
    if (depth === 0 && /[\s>+~]/.test(sel[i]!)) from = i + 1
  }
  return sel.slice(from)
}

/** 清掉底色不算画底色 */
const paints = (body: string): boolean =>
  [...body.matchAll(/(?:^|[;\s])background(?:-color|-image)?:\s*([^;]+)/g)].some((m) => !/^(none|transparent)\b/.test(m[1]!.trim()))

test('整行底色只画在行底板上：没有规则直接给 .blk 写 background', () => {
  const bad = rules.filter((r) => onRowItself(r.sel) && paints(r.body)).map((r) => `${r.file}  ${r.sel}`)
  assert.deepEqual(bad, [], '改成写在行底板 `.blk:is(…)::after` 上，状态只给颜色')
})

test('判据本身会红：直接写底色能被认出来，子元素和伪元素不误报', () => {
  assert.ok(onRowItself(`.blk[data-blocksel='1']`) && paints(' background: var(--ui-accent-soft); '))
  assert.ok(onRowItself(`.dock-window .blk:is([data-a], [data-b] .x)`))
  assert.ok(!onRowItself('.blk[data-blocksel]::after'))
  assert.ok(!onRowItself('.blk .tx'))
  assert.ok(!onRowItself('.blk-context'))
  assert.ok(!paints('background: none'))
})

interface FakeRow {
  id: string
  depth: number
  head?: boolean
  on?: boolean
}

/** 只装 row-plate 用到的那几样 */
function fake(list: FakeRow[]) {
  const els = list.map((r) => {
    const vars = new Map<string, string>()
    return {
      dataset: { depth: String(r.depth), ...(r.head ? { quoteHead: '1' } : {}) } as Record<string, string | undefined>,
      style: {
        getPropertyValue: (k: string) => vars.get(k) ?? '',
        setProperty: (k: string, v: string) => void vars.set(k, v),
        removeProperty: (k: string) => void vars.delete(k),
      },
      matches: () => r.on === true,
    } as unknown as HTMLElement
  })
  const at = (id: string): number => list.findIndex((r) => r.id === id)
  const ed = {
    blockEl: (id: string) => els[at(id)],
    rows: () => list.map((r) => ({ block: { id: r.id }, depth: r.depth })),
    rowPosition: (id: string) => (at(id) < 0 ? undefined : at(id)),
  } as unknown as BlockEditor
  return { els, ed }
}

test('引述按一整组算：抬头加全部正文，不带后面的行；普通行只算自己', () => {
  const { els, ed } = fake([
    { id: 'q', depth: 0, head: true },
    { id: 'b1', depth: 1 },
    { id: 'b2', depth: 2 },
    { id: 'next', depth: 0 },
  ])
  assert.deepEqual(plateRows(ed, 'q'), els.slice(0, 3))
  assert.deepEqual(plateRows(ed, 'next'), [els[3]])
  assert.deepEqual(plateRows(ed, '没有这一块'), [])
})

test('连着的底板左缘对齐到最浅一层并接成一块；取消选中后不留痕迹', () => {
  const list: FakeRow[] = [
    { id: 'a', depth: 2, on: true },
    { id: 'b', depth: 1, on: true },
    { id: 'c', depth: 0 },
    { id: 'd', depth: 3, on: true },
  ]
  const { els } = fake(list)
  joinPlates(els)
  const level = (i: number): string => els[i]!.style.getPropertyValue('--plate-level')
  assert.deepEqual([level(0), level(1), level(2), level(3)], ['1', '1', '', '3'])
  assert.deepEqual(els.map((e) => e.dataset.plateJoin), ['down', 'up', undefined, undefined])
  for (const r of list) r.on = false
  joinPlates(els)
  assert.deepEqual([0, 1, 2, 3].map(level), ['', '', '', ''])
  assert.deepEqual(els.map((e) => e.dataset.plateJoin), [undefined, undefined, undefined, undefined])
})
