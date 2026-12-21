/**
 * Markdown 源文定位：阅读面的 locator 锚在源文偏移，不是渲染文本。
 * 这里钉住行内转义/实体、CRLF、全角列表、表格转义单元格与围栏缩进，
 * 以及选区→源文的换算不越过源文档边界。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeMarkdownWithSource, type DecodedSource } from '../src/core/markdown/decode.ts'
import { sliceSegments, renderedRangeForSource, sourceEndAt, sourceStartAt } from '../src/core/markdown/source-map.ts'
import { taskMarkerOf } from '../src/core/markdown/task-marker.ts'

interface Collected {
  type: string
  value: string
  slices: string[]
}

function collect(source: string, decoded: DecodedSource): Collected[] {
  const out: Collected[] = []
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    if (!node || typeof node !== 'object') return
    const n = node as { type?: string; value?: unknown }
    if (
      (n.type === 'text' || n.type === 'inlineCode' || n.type === 'html' || n.type === 'code') &&
      typeof n.value === 'string'
    ) {
      const segs = decoded.sourceOf(node) ?? []
      out.push({
        type: n.type,
        value: n.value,
        slices: segs.map((seg) => source.slice(seg.src, seg.srcEnd ?? seg.src + seg.len)),
      })
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value)
    }
  }
  visit(decoded.root)
  return out
}

test('md 源文位置：行内转义/实体/行内代码/链接只映射可见字符', () => {
  const source = '# Hello *world*\n\nA [link](http://x) and `code` and \\*esc\\* &amp; end\n'
  const decoded = decodeMarkdownWithSource(source)
  const items = collect(source, decoded)
  const byValue = (value: string) => items.find((item) => item.value === value)
  assert.deepEqual(byValue('Hello ')?.slices, ['Hello '])
  assert.deepEqual(byValue('world')?.slices, ['world'])
  assert.deepEqual(byValue('link')?.slices, ['link'])
  assert.deepEqual(byValue('code')?.slices, ['code'])
  assert.deepEqual(byValue('*')?.slices, ['*'])
  assert.deepEqual(byValue('esc')?.slices, ['esc'])
  assert.deepEqual(byValue('&')?.slices, ['&amp;'])
  const text = items
    .filter((item) => item.type === 'text')
    .map((item) => item.value)
    .join('')
  assert.equal(text, 'Hello worldA link and  and *esc* & end')
})

test('md 源文位置：CRLF 与全角有序列表插入的空格都回原坐标', () => {
  const source = '第一行\r\n第二行 *强调*\r\n'
  const decoded = decodeMarkdownWithSource(source)
  const items = collect(source, decoded)
  assert.deepEqual(items.find((item) => item.value === '第一行')?.slices, ['第一行'])
  assert.deepEqual(items.find((item) => item.value === '强调')?.slices, ['强调'])
  assert.deepEqual(items.find((item) => item.value === '\n')?.slices, ['\r\n'])

  const list = '１．甲项\n２．乙项\n\n正文'
  const listDecoded = decodeMarkdownWithSource(list)
  const listItems = collect(list, listDecoded)
  assert.deepEqual(listItems.find((item) => item.value === '甲项')?.slices, ['甲项'])
  assert.deepEqual(listItems.find((item) => item.value === '乙项')?.slices, ['乙项'])
  assert.deepEqual(listItems.find((item) => item.value === '正文')?.slices, ['正文'])
})

test('md 源文位置：表格转义竖线与围栏缩进对齐源行', () => {
  const source = '| H1 | H2 |\n| --- | --- |\n| x \\| y | z |\n\n```js\n  const x = 1\n```\n'
  const decoded = decodeMarkdownWithSource(source)
  const items = collect(source, decoded)
  const cell = items.find((item) => item.value === 'x | y')
  assert.deepEqual(cell?.slices, ['x ', '\\|', ' y'])
  assert.deepEqual(items.find((item) => item.value === 'z')?.slices, ['z'])
  const code = items.find((item) => item.type === 'code')
  assert.equal(code?.value, '  const x = 1')
  assert.deepEqual(code?.slices, ['  const x = 1'])
})

test('md 源文位置：渲染区间与源文往返不越界', () => {
  const source = '前文 &amp; *强调* 后文'
  const decoded = decodeMarkdownWithSource(source)
  const block = decoded.root.children[0]
  if (!block || block.type !== 'paragraph') throw new Error('expected paragraph')
  const node = block.children.find((child) => child.type === 'text' && child.value === '&')
  assert.ok(node)
  const segs = decoded.sourceOf(node) ?? []
  const entityAt = source.indexOf('&amp;')
  assert.equal(sourceStartAt(segs, 0, 1), entityAt)
  assert.equal(sourceEndAt(segs, 1, 1), entityAt + '&amp;'.length)
  assert.equal(sourceStartAt(segs, 1, 1), entityAt + '&amp;'.length, '节点末尾起点＝右边界')
  assert.equal(sourceEndAt(segs, 0, 1), entityAt, '节点开头终点＝左边界')
  const range = renderedRangeForSource(segs, 1, source.indexOf('&amp;'), source.indexOf('&amp;') + '&amp;'.length)
  assert.deepEqual(range, { start: 0, end: 1 })
  assert.equal(renderedRangeForSource(segs, 1, 0, source.indexOf('&amp;'))?.start, undefined)
})

test('md 源文位置：任务记号切掉后正文仍指向源文正文', () => {
  const source = '- [ ] 待办任务\n'
  const decoded = decodeMarkdownWithSource(source)
  const block = decoded.root.children[0]
  if (!block || block.type !== 'list') throw new Error('expected list')
  const item = block.children[0]
  const paragraph = item?.children[0]
  if (!paragraph || paragraph.type !== 'paragraph') throw new Error('expected paragraph')
  const text = paragraph.children[0]
  if (!text || text.type !== 'text') throw new Error('expected text')
  const marker = taskMarkerOf(text.value)
  assert.ok(marker)
  assert.equal(marker.checked, false)
  const segs = decoded.sourceOf(text) ?? []
  const rest = sliceSegments(segs, marker.length, text.value.length)
  const slice = rest.map((seg) => source.slice(seg.src, seg.srcEnd ?? seg.src + seg.len)).join('')
  assert.equal(slice, '待办任务')
})
