/**
 * 机器接口的保真行内内容（runs 级读写）：get-block.content ↔ update-block.content。
 * 核心判据：读出的 content 原样写回逐字节不变；只改 text run 时原子 run 原样保留；
 * 坏值整笔拒收并带精确路径；预算裁到 text 的块不给半截 runs；未知种类原样透传。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { mkBlock } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { apiCommands } from '../src/app/commands/api.ts'
import { parseApiContent } from '../src/core/api/runs.ts'

const page = (id: string, name: string): Block => {
  const b = mkBlock(name, { props: { _aliases: [name], _lists: ['page'], _display: 'alias' } })
  b.id = id
  return b
}

function setup(extra: Block[] = []) {
  const inbox = page('page-inbox', '收件箱')
  const target = page('page-target', '关联页')
  const store = new BlockStore([inbox, target, ...extra])
  const kb = new MemoryKb(store)
  const cmds = apiCommands({
    kb,
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
  } as never)
  return { cmds, kb, inbox, target }
}

const RICH_ID = 'blk-rich'
function richBlock(): Block {
  const b = mkBlock(
    [
      { t: 'text', v: '见 ', marks: { bold: true } },
      { t: 'ref', id: 'run-ref', to: 'page-target', flavor: 'tag', anchor: '这一处显示名', label: '快照名', marks: { ink: 'red' } },
      { t: 'text', v: ' 和 ' },
      { t: 'link', id: 'run-link', v: '示例', url: 'https://example.com/a', title: '说明', marks: { italic: true } },
      { t: 'text', v: '见', marks: { code: true } },
      { t: 'asset', id: 'run-asset', asset: 'a'.repeat(64), label: 'pic.png' },
      { t: 'math', id: 'run-math', tex: 'x^2', display: true },
      { t: 'card', id: 'run-card', dir: 'forward' },
    ],
    { props: {} },
  )
  b.id = RICH_ID
  return b
}

test('get-block 返回 content（全 run 形状，含 marks/颜色/挖空 id/原子 id），text 仍是纯文本投影', () => {
  const { cmds, kb } = setup([richBlock()])
  const g = cmds.apiGetBlock({ block: { id: RICH_ID } })
  assert.equal(g.ok, true)
  if (!g.ok) return
  const block = g.block!
  const stored = kb.get(RICH_ID)!.content
  assert.deepEqual(block.content, JSON.parse(JSON.stringify(stored)), 'content 与存储同形')
  assert.equal(block.content!.length, stored.length)
  const kinds = block.content!.map((r) => r.t)
  assert.deepEqual(kinds, ['text', 'ref', 'text', 'link', 'text', 'asset', 'math', 'card'])
  const ref = block.content![1] as { anchor?: string; label?: string; marks?: { ink?: string } }
  assert.equal(ref.anchor, '这一处显示名')
  assert.equal(ref.label, '快照名')
  assert.equal(ref.marks?.ink, 'red')
  assert.equal(typeof block.text, 'string')
  assert.ok(!block.text.includes('**'))
})

test('读出的 content 原样写回：逐字节不变，changed 记 content，摘要带回新 content', () => {
  const { cmds, kb } = setup([richBlock()])
  const g = cmds.apiGetBlock({ block: { id: RICH_ID } })
  assert.equal(g.ok, true)
  if (!g.ok) return
  const before = JSON.stringify(kb.get(RICH_ID)!.content)
  const u = cmds.apiUpdateBlock({ block: { id: RICH_ID }, content: g.block!.content })
  assert.equal(u.ok, true)
  if (!u.ok) return
  assert.equal(u.updated, true)
  assert.deepEqual(u.changed, ['content'])
  assert.equal(JSON.stringify(kb.get(RICH_ID)!.content), before, '原样写回逐字节不变')
  assert.deepEqual(u.block?.content, g.block!.content)
})

test('只改 text run：marks、原子 run 的 id/字段原样保留；行内代码也能跳过', () => {
  const { cmds, kb } = setup([richBlock()])
  const g = cmds.apiGetBlock({ block: { id: RICH_ID } })
  assert.equal(g.ok, true)
  if (!g.ok) return
  const before = kb.get(RICH_ID)!.content
  const next = g.block!.content!.map((r) =>
    r.t === 'text' && !r.marks?.code ? { ...r, v: r.v.replaceAll('见', '看') } : r,
  )
  const u = cmds.apiUpdateBlock({ block: { id: RICH_ID }, content: next })
  assert.equal(u.ok, true)
  if (!u.ok) return
  const after = kb.get(RICH_ID)!.content
  assert.equal(after.length, before.length)
  for (let i = 0; i < before.length; i++) {
    const a = before[i]!
    const b = after[i]!
    if (a.t === 'text' && !a.marks?.code) {
      assert.equal((b as { v: string }).v, (a as { v: string }).v.replaceAll('见', '看'))
      assert.deepEqual((b as { marks?: unknown }).marks, (a as { marks?: unknown }).marks, 'marks 保留')
    } else {
      assert.deepEqual(b, a, '非文本 run 原样保留')
    }
  }
})

test('text 与 content 二选一；validateOnly 走同一套校验且零写入', () => {
  const { cmds, kb } = setup([richBlock()])
  const before = JSON.stringify(kb.get(RICH_ID)!.content)
  const both = cmds.apiUpdateBlock({ block: { id: RICH_ID }, text: '新', content: [{ t: 'text', v: '新' }] })
  assert.equal(both.ok, false)
  if (!both.ok) {
    assert.equal(both.error.code, 'bad-args')
    assert.match(both.error.message, /use either text or content/)
  }
  const dry = cmds.apiUpdateBlock({
    block: { id: RICH_ID },
    content: [{ t: 'text', v: '预览' }],
    validateOnly: true,
  })
  assert.equal(dry.ok, true)
  if (dry.ok) {
    assert.equal(dry.updated, false)
    assert.equal(dry.validatedOnly, true)
    assert.deepEqual(dry.changed, ['content'])
    assert.equal(dry.block, undefined)
  }
  assert.equal(JSON.stringify(kb.get(RICH_ID)!.content), before, 'validateOnly 零写入')

  const bad = cmds.apiUpdateBlock({ block: { id: RICH_ID }, content: [{ t: 'text', v: 1 }], validateOnly: true })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.match(bad.error.message, /content\[0\]\.v must be a string/)
})

test('校验失败：错误带精确路径、整笔拒收、旧内容不动', () => {
  const { cmds, kb } = setup([richBlock()])
  const before = JSON.stringify(kb.get(RICH_ID)!.content)
  const cases: [unknown, RegExp][] = [
    ['not-array', /content must be an array of runs/],
    [[null], /content\[0\] must be an object/],
    [[{ v: 'x' }], /content\[0\]\.t must be a non-empty string/],
    [[{ t: 'text' }], /content\[0\]\.v must be a string/],
    [[{ t: 'text', v: 'x', id: 'x' }], /content\[0\]\.id: unknown key for run kind "text"/],
    [[{ t: 'text', v: 'x', marks: { bold: false } }], /content\[0\]\.marks\.bold must be true/],
    [[{ t: 'text', v: 'x', marks: { ink: 'pink' } }], /content\[0\]\.marks\.ink must be a color slot/],
    [[{ t: 'text', v: 'x', marks: { size: 3 } }], /content\[0\]\.marks\.size: unknown mark/],
    [[{ t: 'text', v: 'x', marks: 'bold' }], /content\[0\]\.marks must be an object/],
    [[{ t: 'text', v: 'x', cloze: '' }], /content\[0\]\.cloze must be a non-empty string/],
    [[{ t: 'link', v: 'a', url: 'javascript:alert(1)' }], /content\[0\]\.url must be an absolute http\(s\) URL/],
    [[{ t: 'link', v: 'a', url: 'example.com' }], /content\[0\]\.url must be an absolute http\(s\) URL/],
    [[{ t: 'link', v: 1, url: 'https://a.b' }], /content\[0\]\.v must be a string/],
    [[{ t: 'asset', asset: 'A'.repeat(64) }], /content\[0\]\.asset must be a 64-character lowercase SHA-256 hex hash/],
    [[{ t: 'asset', asset: 'a'.repeat(64), marks: { bold: true } }], /content\[0\]\.marks: unknown key for run kind "asset"/],
    [[{ t: 'math', tex: 'x', display: false }], /content\[0\]\.display must be true when present/],
    [[{ t: 'card', dir: 'sideways' }], /content\[0\]\.dir must be one of forward, back, both/],
    [[{ t: 'ref', id: ' ' }], /content\[0\]\.id must be a non-empty string/],
    [[{ t: 'ref', date: '2026/01/02' }], /content\[0\]\.date must be YYYY-MM-DD/],
    [[{ t: 'ref', date: '2026-02-31' }], /content\[0\]\.date must be YYYY-MM-DD/],
    [[{ t: 'ref', flavor: 'old' }], /content\[0\]\.flavor must be "tag" or "obj"/],
    [
      [{ t: 'ref', id: 'dup' }, { t: 'link', id: 'dup', v: 'a', url: 'https://a.b' }],
      /content\[1\]\.id duplicates content\[0\]\.id: dup/,
    ],
    [[{ t: 'spark', payload: 1 }], /content\[0\]\.id must be a non-empty string \(required for unknown run kind "spark"\)/],
  ]
  for (const [content, message] of cases) {
    const r = cmds.apiUpdateBlock({ block: { id: RICH_ID }, content })
    assert.equal(r.ok, false, JSON.stringify(content))
    if (!r.ok) {
      assert.equal(r.error.code, 'bad-args')
      assert.match(r.error.message, message, JSON.stringify(content))
    }
  }
  assert.equal(JSON.stringify(kb.get(RICH_ID)!.content), before, '失败整笔零写入')
})

test('新建原子 run 可省 id（宿主补发且唯一）；未知种类原样透传', () => {
  const { cmds, kb, target } = setup()
  const ins = cmds.apiInsertMarkdown({ markdown: '待改', parent: { alias: '收件箱' } })
  assert.equal(ins.ok, true)
  if (!ins.ok) return
  const id = ins.rootIds[0]!
  const u = cmds.apiUpdateBlock({
    block: { id },
    content: [
      { t: 'text', v: '看 ' },
      { t: 'ref', to: target.id, anchor: '关联' },
      { t: 'card', dir: 'both' },
      { t: 'spark', id: 'spark-1', payload: { nested: [1, 2] } },
      { t: 'text', v: ' 尾巴' },
    ],
  })
  assert.equal(u.ok, true)
  if (!u.ok) return
  const after = kb.get(id)!.content
  assert.equal(after.length, 5)
  const ref = after[1] as { id: string; t: string; to?: string; anchor?: string }
  assert.equal(ref.t, 'ref')
  assert.equal(ref.to, target.id)
  assert.match(ref.id, /^[0-9a-f]{32}$/)
  const card = after[2] as { id: string; dir: string }
  assert.match(card.id, /^[0-9a-f]{32}$/)
  assert.notEqual(ref.id, card.id)
  assert.deepEqual(after[3], { t: 'spark', id: 'spark-1', payload: { nested: [1, 2] } }, '未知种类原样透传')
  const g = cmds.apiGetBlock({ block: { id } })
  assert.equal(g.ok, true)
  if (g.ok) {
    assert.deepEqual(g.block!.content, JSON.parse(JSON.stringify(after)), '未知种类读回不变')
    assert.equal(JSON.stringify(kb.get(id)!.content), JSON.stringify(g.block!.content), '透传 run 写回字节不变')
  }

  const empty = cmds.apiUpdateBlock({ block: { id }, content: [] })
  assert.equal(empty.ok, true, 'content: [] 清空正文')
  assert.deepEqual(kb.get(id)!.content, [])
  assert.equal(kb.get(id)!.content.length, 0)
})

test('只读目标拒写内容；预算裁到 text 的块不给 content（不给半截 runs）', () => {
  const { cmds, kb } = setup()
  const date = '2026-12-09'
  assert.equal(cmds.apiInsertMarkdown({ markdown: '日记项', parent: { date } }).ok, true)
  const jr = cmds.apiUpdateBlock({ block: { date }, content: [{ t: 'text', v: '不能写' }] })
  assert.equal(jr.ok, false)
  if (!jr.ok) assert.equal(jr.error.code, 'bad-args')

  const parent = cmds.apiInsertMarkdown({ markdown: 'abc', parent: { alias: '收件箱' } })
  assert.equal(parent.ok, true)
  if (!parent.ok) return
  const parentId = parent.rootIds[0]!
  const child = cmds.apiInsertMarkdown({ markdown: 'defgh', parent: { id: parentId } })
  assert.equal(child.ok, true)
  const cut = cmds.apiGetBlock({ block: { id: parentId }, includeChildren: true, depth: 1, budget: { maxChars: 4 } })
  assert.equal(cut.ok, true)
  if (!cut.ok) return
  assert.equal(cut.block!.text, 'abc')
  assert.ok(cut.block!.content, '未截断的块照常带 content')
  assert.equal(cut.block!.truncated, undefined, '没被裁的块不标 truncated')
  const childBlock = cut.block!.children![0]!
  assert.equal(childBlock.text, 'd')
  assert.equal('content' in childBlock, false, '被预算裁到 text 的块不给 content')
  assert.equal(childBlock.truncated?.reason, 'chars')

  const whole = cmds.apiGetBlock({ block: { id: parentId }, includeChildren: true, depth: 1, budget: { maxChars: 100 } })
  assert.equal(whole.ok, true)
  if (whole.ok) {
    assert.ok(whole.block!.content)
    assert.ok(whole.block!.children![0]!.content, '没截断就完整返回')
  }
  assert.deepEqual(kb.get(parentId)!.content, [{ t: 'text', v: 'abc' }])
})

test('parseApiContent：link url 规范化、marks 键序归一、相邻同形 text 合并', () => {
  const parsed = parseApiContent([
    { t: 'text', v: '甲', marks: { bg: 'yellow', bold: true } },
    { t: 'text', v: '乙', marks: { bold: true, bg: 'yellow' } },
    { t: 'link', id: 'l1', v: '示例', url: 'HTTP://EXAMPLE.com' },
  ])
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.runs.length, 2, '相邻同形 text 合并')
  const text = parsed.runs[0] as { v: string; marks?: { bold?: true; bg?: string } }
  assert.equal(text.v, '甲乙')
  assert.deepEqual(Object.keys(text.marks ?? {}), ['bold', 'bg'], 'marks 固定键序')
  const link = parsed.runs[1] as { url: string; v: string }
  assert.equal(link.url, 'http://example.com/')
  assert.equal(link.v, '示例')
})

test('parseApiContent 日期：合法闰日接受，不存在的月日按原错误协议拒绝', () => {
  const leap = parseApiContent([{ t: 'ref', to: 'target', date: '2024-02-29' }])
  assert.equal(leap.ok, true)
  if (leap.ok) assert.equal(leap.runs[0]?.t === 'ref' ? leap.runs[0].date : undefined, '2024-02-29')

  const invalid = parseApiContent([{ t: 'ref', to: 'target', date: '2026-02-31' }])
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.message, 'content[0].date must be YYYY-MM-DD')
})
