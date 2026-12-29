import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  markdownStreamHasBlankSeparator,
  markdownStreamTableChange,
  markdownStreamTableOf,
  splitMarkdownStreamBlocks,
} from '../src/core/ai/markdown.ts'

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
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n'), { finished: [], tail: '第一段' })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n\n'), { finished: ['第一段'], tail: '' })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n  '), { finished: [], tail: '第一段\n  ' })
  const partialIndent = splitMarkdownStreamBlocks('第一段\n  ')
  assert.deepEqual(splitMarkdownStreamBlocks(partialIndent.tail + 'b'), { finished: [], tail: '第一段\n  b' })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n  第二行'), { finished: [], tail: '第一段\n  第二行' })
  assert.deepEqual(splitMarkdownStreamBlocks('    '), { finished: [], tail: '    ' })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n  b'), { finished: [], tail: '第一段\n  b' })
  assert.deepEqual(splitMarkdownStreamBlocks('第一段\n  \n'), { finished: ['第一段'], tail: '' })
  assert.deepEqual(splitMarkdownStreamBlocks('表头 | 值\r\n--- | ---\r\n行 | 正在写'), {
    finished: [], tail: '表头 | 值\n--- | ---\n行 | 正在写',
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
  assert.deepEqual(splitMarkdownStreamBlocks('开头\n\n```js\nconst value = `not a fence`\n\n仍在围栏\n````\n\n正文'), {
    finished: ['开头', '```js\nconst value = `not a fence`\n\n仍在围栏\n````'],
    tail: '正文',
  })
  assert.deepEqual(splitMarkdownStreamBlocks('不是围栏：```js\n正文\n'), {
    finished: [], tail: '不是围栏：```js\n正文',
  })
})

test('开放表格增量：识别短分隔符与无外侧管道，稳定前缀只替换尾行并追加新行', () => {
  const original = markdownStreamTableOf('字段 | 值\n-|-\n状态 | 草')
  assert.deepEqual(original, { header: '字段 | 值', divider: '-|-' })
  const head = '字段 | 值\n-|-'
  const before = head + '\n状态 | 草'
  assert.deepEqual(markdownStreamTableChange(before, before + '稿\n耗时 | 3 秒', head), {
    kind: 'replace-tail', markdown: head + '\n状态 | 草稿\n耗时 | 3 秒',
  })
  const long = head + Array.from({ length: 1000 }, (_, i) => `\n第${i + 1}行 | 内容`).join('')
  assert.equal(long.split('\n').length, 1002, '长表输入包含 1000 个真实数据行')
  assert.deepEqual(markdownStreamTableChange(long, long + '\n新行 | 内容', head), {
    kind: 'append', markdown: head + '\n新行 | 内容',
  })
  let frame = head + '\n行一 | 值'
  assert.deepEqual(markdownStreamTableChange(head, frame, head), {
    kind: 'append', markdown: head + '\n行一 | 值',
  })
  const frameTwo = frame + '\n行二 | 值'
  assert.deepEqual(markdownStreamTableChange(frame + '\n', frame + '\n行二 | 值', head), {
    kind: 'append', markdown: head + '\n行二 | 值',
  }, '行尾换行已闭合旧行，下一行即使分片到达也不能替换旧行')
  assert.deepEqual(markdownStreamTableChange(frame + '\n  ', frame + '\n  行二 | 值', head), {
    kind: 'append', markdown: head + '\n  行二 | 值',
  })
  assert.deepEqual(markdownStreamTableChange(frame + '\n\t', frame, head), { kind: 'append', markdown: head })
  assert.deepEqual(markdownStreamTableChange(frame, frameTwo, head), {
    kind: 'append', markdown: head + '\n行二 | 值',
  })
  frame = frameTwo
  const frameThree = frame + '\n行三 | 值'
  assert.deepEqual(markdownStreamTableChange(frame, frameThree, head), {
    kind: 'append', markdown: head + '\n行三 | 值',
  })
  const lineTerminator = frameThree + '\n'
  assert.equal(markdownStreamHasBlankSeparator(frameThree, '\n'), false)
  assert.deepEqual(splitMarkdownStreamBlocks(lineTerminator), { finished: [], tail: frameThree })
  assert.equal(markdownStreamHasBlankSeparator(lineTerminator, '\n'), true)
  assert.deepEqual(splitMarkdownStreamBlocks(lineTerminator + '\n'), { finished: [frameThree], tail: '' })
  assert.deepEqual(markdownStreamTableOf('字段 | 值\n-|-\n状态 | 草稿\n耗时'), {
    header: '字段 | 值', divider: '-|-',
  })
  assert.deepEqual(markdownStreamTableChange(before, head + '\n改写 | 1', head), { kind: 'reset' })
  assert.deepEqual(markdownStreamTableChange(head, head + ':', head), { kind: 'reset' })
  assert.equal(markdownStreamTableOf('普通正文\n下一行'), null)
  assert.equal(markdownStreamHasBlankSeparator('A | B\n- | -\nrow', '\n  '), false)
  assert.equal(markdownStreamHasBlankSeparator('A | B\n- | -\nrow\n  ', '\n'), true)
  assert.equal(markdownStreamHasBlankSeparator('A | B\n- | -\nrow', '\n\n正文'), true)
  assert.equal(markdownStreamTableOf('> A | B\n> - | -\n> x | y'), null)
  assert.equal(markdownStreamTableOf('# 标题\nA | B\n-|-\nx | y\n# 后续'), null)
  assert.deepEqual(markdownStreamTableOf('```ts\nconst value = 1\n```\nA | B\n-|-\nx | y'), {
    header: 'A | B', divider: '-|-',
  })
  assert.equal(markdownStreamTableOf('A | B\n-|-\nx | y\n- next'), null)
  assert.equal(markdownStreamTableOf('A | B\n-|-\nx | y\n\nordinary paragraph'), null)
  assert.equal(markdownStreamTableOf('```md\nA | B\n-|-\nx | y\n```'), null)
})

test('空行与最后一行同批到达时，提交块包含最后数据行', () => {
  assert.deepEqual(splitMarkdownStreamBlocks('A | B\n- | -\n第一行\n第二行\n\n正文'), {
    finished: ['A | B\n- | -\n第一行\n第二行'],
    tail: '正文',
  })
})

test('助手流式渲染契约：T3 式按已完成块追加 + 只重渲染 tail，不再每 token 重写整段 DOM', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const css = read('src/styles/assistant-chat.css')
  assert.match(ui, /answer\.dataset\.streaming = '1'/, '流式回答气泡带 streaming 标记')
  assert.match(ui, /this\.streamMarkdown = createMarkdownStreamRenderer\(answer\)/, '流式气泡持有自己的 Markdown 渲染器')
  assert.match(ui, /this\.streamMarkdown\?\.update\(snapshot\.text\)/, '流式增量只更新渲染器 tail')
  assert.doesNotMatch(ui, /renderMarkdownInto\(answer, snapshot\.text\)/, '不再整段重渲染流式回答')
  assert.match(css, /\.ai-batch \.batch-msg-streaming \.batch-answer-text:empty\s*\{[^}]*display:\s*none;/, '空回答占位不露出空白')
})
