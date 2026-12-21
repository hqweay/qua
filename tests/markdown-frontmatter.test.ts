/**
 * Markdown frontmatter 的唯一切分判据：标题从 metadata 取，正文从 body 起。
 * 它同时挡住两件真实会坏的事：阅读面把 YAML 画成 `<hr>`＋setext 标题；未闭合的
 * 分隔线把正文整段吞掉。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { splitFrontmatter } from '../src/core/markdown/frontmatter.ts'
import { markdownTitleFromText } from '../src/core/infra/book-title.ts'

test('frontmatter：开头 --- 闭合后正文原样保留，只收顶层标量', () => {
  const source = '---\ntitle: "阅读的技艺"\ntags:\n  - a\n  - b\n---\n# Heading\n\nbody\n'
  const split = splitFrontmatter(source)
  assert.equal(split.present, true)
  assert.equal(split.data.title, '阅读的技艺')
  assert.equal(split.data.tags, undefined, '嵌套/列表不猜成标量')
  assert.equal(split.body, '# Heading\n\nbody\n')
  assert.equal(split.bodyOffset, source.indexOf('# Heading'))
  assert.equal(markdownTitleFromText(source), '阅读的技艺')
})

test('frontmatter：CRLF、单引号、省略号闭合都认', () => {
  const crlf = splitFrontmatter("---\r\ntitle: '单引号'\r\n---\r\n正文")
  assert.equal(crlf.present, true)
  assert.equal(crlf.data.title, '单引号')
  assert.equal(crlf.body, '正文')
  assert.equal(crlf.bodyOffset, "---\r\ntitle: '单引号'\r\n---\r\n".length)

  const dots = splitFrontmatter('---\ntitle: X\n...\nbody')
  assert.equal(dots.present, true)
  assert.equal(dots.body, 'body')
})

test('frontmatter：未闭合/不在开头不算，整份都是正文，不吞字', () => {
  const unclosed = '---\ntitle: X\n# H\n\nbody'
  const a = splitFrontmatter(unclosed)
  assert.equal(a.present, false)
  assert.equal(a.body, unclosed)
  assert.equal(a.bodyOffset, 0)

  const later = 'intro\n---\ntitle: X\n---\nbody'
  const b = splitFrontmatter(later)
  assert.equal(b.present, false)
  assert.equal(b.body, later)
  assert.equal(markdownTitleFromText(later), '', '后面出现的不是标题位')
})

test('frontmatter：没有 title 时回落到正文首个 H1；空 frontmatter 仍剥掉', () => {
  const source = '---\ntags: [a]\n---\n# 真正标题\n'
  assert.equal(markdownTitleFromText(source), '真正标题')
  const empty = splitFrontmatter('---\n---\n只剩正文')
  assert.equal(empty.present, true)
  assert.equal(empty.body, '只剩正文')
})
