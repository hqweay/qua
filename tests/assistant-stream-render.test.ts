import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { splitMarkdownStreamBlocks } from '../src/core/ai/markdown.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('流式 Markdown 分块：空行切已完成块，最后一块留 tail；代码围栏内空行不切', () => {
  assert.deepEqual(splitMarkdownStreamBlocks(''), { finished: [], tail: '' })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n\n第二段'), {
    finished: ['第一段'],
    tail: '第二段',
  })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\r\n\r\n第二段\r\n\r\n'), {
    finished: ['第一段', '第二段'],
    tail: '',
  })
  const fenced = '说明\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n尾巴'
  assert.deepEqual(splitMarkdownStreamBlocks(fenced), {
    finished: ['说明', '```ts\nconst a = 1\n\nconst b = 2\n```'],
    tail: '尾巴',
  })
  assert.deepEqual(splitMarkdownStreamBlocks('开头\n\n```\n还没闭合\n\n仍在代码块'), {
    finished: ['开头'],
    tail: '```\n还没闭合\n\n仍在代码块',
  })
})

test('助手流式渲染契约：T3 式按已完成块追加 + 只重渲染 tail，不再每 token 重写整段 DOM', () => {
  const work = read('src/ui/overlay/assistant-markdown.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/assistant-chat.css')
  assert.match(work, /export function createMarkdownStreamRenderer\(box: HTMLElement\): MarkdownStreamRenderer/, '导出流式 Markdown 渲染器')
  assert.match(work, /for \(const node of nodesFor\(next\.finished\[index\]!, false\)\) box\.insertBefore\(node, tailStart\)/, '已闭合块只追加一次 DOM')
  assert.match(work, /if \(next\.tail === lastTail\) return[\s\S]*?clearTail\(\)[\s\S]*?tailNodes = nodesFor\(next\.tail, true\)/, '每次增量只替换未闭合 tail')
  assert.match(ui, /answer\.dataset\.streaming = '1'/, '流式回答气泡带 streaming 标记')
  assert.match(ui, /this\.streamMarkdown = createMarkdownStreamRenderer\(answer\)/, '流式气泡持有自己的 Markdown 渲染器')
  assert.match(ui, /this\.streamMarkdown\?\.update\(snapshot\.text\)/, '流式增量只更新渲染器 tail')
  assert.doesNotMatch(ui, /renderMarkdownInto\(answer, snapshot\.text\)/, '不再整段重渲染流式回答')
  assert.match(css, /\.ai-batch \.batch-msg-streaming \.batch-answer-text:empty\s*\{[^}]*display:\s*none;/, '空回答占位不露出空白')
})
