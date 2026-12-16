import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileFind, DEFAULT_FIND_FLAGS, findMatchesInRows, type FindRow } from '../src/core/search/in-page-find.ts'

const rows = (...texts: string[]): FindRow[] => texts.map((text, row) => ({ blockId: `b${row}`, text }))

test('字面匹配：默认大小写不敏感、按出现序、同行多处', () => {
  const r = findMatchesInRows(rows('Alpha and alpha'), 'alpha', DEFAULT_FIND_FLAGS)
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches.map((m) => [m.start, m.end]), [[0, 5], [10, 15]])
})

test('区分大小写只留精确那几处', () => {
  const r = findMatchesInRows(rows('Alpha alpha ALPHA'), 'alpha', { ...DEFAULT_FIND_FLAGS, caseSensitive: true })
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches.map((m) => [m.start, m.end]), [[6, 11]])
})

test('字面模式里的正则元字符按普通字符匹配', () => {
  const r = findMatchesInRows(rows('a.b axb a.b'), 'a.b', DEFAULT_FIND_FLAGS)
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches.map((m) => m.start), [0, 8])
})

test('全词匹配：词边界内才命中，标点收尾按相邻字符判', () => {
  const r = findMatchesInRows(rows('cat catalog cat. bobcat cat'), 'cat', { ...DEFAULT_FIND_FLAGS, wholeWord: true })
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches.map((m) => [m.start, m.end]), [[0, 3], [12, 15], [24, 27]])
})

test('全词匹配不把 CJK 连写当成一个词（中文仍能搜到）', () => {
  const r = findMatchesInRows(rows('块级大纲 块 人民币'), '块', { ...DEFAULT_FIND_FLAGS, wholeWord: true })
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches.map((m) => m.start), [0, 5])
})

test('正则：捕获组不改变整段命中；零宽匹配跳过且不死循环', () => {
  const r = findMatchesInRows(rows('a1 b22 a333'), 'a\\d+', { ...DEFAULT_FIND_FLAGS, regex: true })
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches.map((m) => [m.start, m.end]), [[0, 2], [7, 11]])
  const whole = findMatchesInRows(rows('aaa'), 'a*', { ...DEFAULT_FIND_FLAGS, regex: true })
  assert.equal(whole.ok, true)
  assert.deepEqual(whole.matches.map((m) => [m.start, m.end]), [[0, 3]])
  const z = findMatchesInRows(rows('aaa'), 'b*', { ...DEFAULT_FIND_FLAGS, regex: true })
  assert.equal(z.ok, true)
  assert.deepEqual(z.matches, [])
})

test('非法正则返回错误而不是空结果', () => {
  const r = findMatchesInRows(rows('abc'), '(', { ...DEFAULT_FIND_FLAGS, regex: true })
  assert.deepEqual(r, { ok: false, reason: 'invalid-regex', matches: [] })
})

test('空查询 / 空白查询：空查询无命中；空格是字面字符', () => {
  const empty = findMatchesInRows(rows('abc'), '', DEFAULT_FIND_FLAGS)
  assert.deepEqual(empty, { ok: true, matches: [] })
  const space = findMatchesInRows(rows('a b'), ' ', DEFAULT_FIND_FLAGS)
  assert.equal(space.ok, true)
  assert.deepEqual(space.matches.map((m) => m.start), [1])
})

test('跨行不连搜，行号与块 id 跟着行序走', () => {
  const r = findMatchesInRows(rows('foo', 'bar foo'), 'foobar', DEFAULT_FIND_FLAGS)
  assert.equal(r.ok, true)
  assert.deepEqual(r.matches, [])
  const hit = findMatchesInRows(rows('foo', 'bar foo'), 'foo', DEFAULT_FIND_FLAGS)
  assert.equal(hit.ok, true)
  assert.deepEqual(hit.matches.map((m) => [m.row, m.blockId, m.start]), [[0, 'b0', 0], [1, 'b1', 4]])
})

test('编译一次可在多段上复用，lastIndex 不串', () => {
  const compiled = compileFind('a', DEFAULT_FIND_FLAGS)
  assert.equal(compiled.ok, true)
  if (!compiled.ok) return
  assert.deepEqual(compiled.scan('aba'), [{ start: 0, end: 1 }, { start: 2, end: 3 }])
  assert.deepEqual(compiled.scan('aa'), [{ start: 0, end: 1 }, { start: 1, end: 2 }])
})
