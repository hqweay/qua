/**
 * 粘贴链接自动取标题的选择判据：纯文本 URL（一枚／多枚）才入选；
 * HTML/Markdown 解析出的带字链接一律保留作者文字。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { externalUrlSpans } from '../src/core/relations/link.ts'
import type { LinkRun, Run } from '../src/core/model/runs.ts'
import { parseStructuredHtml } from '../src/view/editor/clipboard-html.ts'
import { pastedUrlLinkIds } from '../src/view/editor/paste-link-title.ts'

const link = (id: string, url: string, v: string = url): LinkRun => ({ id, t: 'link', url, v })

test('纯文本粘贴：一枚／句中多枚 URL 生成的外链都进入自动取标题（含规范化前后的同一地址）', () => {
  const single: Run[] = [link('l1', 'https://example.com/', 'https://example.com')]
  assert.deepEqual(pastedUrlLinkIds(single, 'plain'), ['l1'])

  const text = '看 https://Example.com/a?x=1 和 http://b.c/x。'
  const runs: Run[] = externalUrlSpans(text).map((s, i) => link(`l${i}`, s.url, s.text))
  assert.equal(runs.length, 2, '判据来自 externalUrlSpans')
  assert.deepEqual(pastedUrlLinkIds(runs, 'plain'), ['l0', 'l1'])
})

test('已有显示文字的链接不入选：HTML/Markdown 的链接文字与其它 run 都被排除', () => {
  const explicit = link('l1', 'https://example.com/a', 'Example Domain')
  const text: Run = { t: 'text', v: '见 ' }
  const ref: Run = { t: 'ref', id: 'r1', label: '某块' }
  assert.deepEqual(pastedUrlLinkIds([text, explicit, ref], 'plain'), [])
})

test('markup 来源（HTML/Markdown）一律不自动取标题，即使链接文字恰好就是 URL', () => {
  const r = parseStructuredHtml(
    '<ul><li><a href="https://a.b/x">Browser Title</a></li><li><a href="https://a.b/y">https://a.b/y</a></li></ul>',
  )
  assert.ok(r)
  const links: Run[] = []
  for (const b of r.blocks) {
    for (const it of b.inline) {
      if (it.t === 'link') links.push(link(`h${links.length}`, it.url, it.v))
    }
  }
  assert.deepEqual(links.map((l) => (l.t === 'link' ? l.v : '')), ['Browser Title', 'https://a.b/y'])
  assert.deepEqual(pastedUrlLinkIds(links, 'markup'), [])
})
