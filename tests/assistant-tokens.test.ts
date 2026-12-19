import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantInlineTokenPresence, assistantMentionName, assistantMentionPlaceholder, assistantMentionToken,
  insertAssistantInlinePlaceholders, removedAssistantInlineTokens,
  removeAssistantInlinePlaceholder, splitAssistantInlineSegments,
} from '../src/core/ai/assistant-tokens.ts'

test('内联 token 切分：多词页名、块名、@ 边界与附件占位按出现顺序分段', () => {
  const text = '看看 @验收助手页 和 @T556 空页，再比对 [图片 1] 与 [文件 notes.md] 后看 @空镜；邮件 a@b.com 不算。'
  const segments = splitAssistantInlineSegments(text, {
    mentions: [
      { id: 'p1', kind: 'page', name: '验收助手页' },
      { id: 'p2', kind: 'page', name: 'T556 空页' },
      { id: 'b1', kind: 'block', name: '空镜' },
    ],
    attachments: [
      { id: 'a1', kind: 'image', name: 'shot.png', placeholder: '[图片 1]' },
      { id: 'a2', kind: 'markdown', name: 'notes.md', placeholder: '[文件 notes.md]' },
    ],
  })
  assert.deepEqual(segments.map(part => part.type === 'text' ? ['text', part.text] : part.type === 'mention'
    ? ['mention', part.text, part.name, part.mentionKind, part.id]
    : ['attachment', part.text, part.placeholder, part.attachmentKind, part.id]), [
    ['text', '看看 '],
    ['mention', '@验收助手页', '验收助手页', 'page', 'p1'],
    ['text', ' 和 '],
    ['mention', '@T556 空页', 'T556 空页', 'page', 'p2'],
    ['text', '，再比对 '],
    ['attachment', '[图片 1]', '[图片 1]', 'image', 'a1'],
    ['text', ' 与 '],
    ['attachment', '[文件 notes.md]', '[文件 notes.md]', 'markdown', 'a2'],
    ['text', ' 后看 '],
    ['mention', '@空镜', '空镜', 'block', 'b1'],
    ['text', '；邮件 a@b.com 不算。'],
  ])
  assert.equal(segments.map(part => part.type === 'text' ? part.text : part.text).join(''), text)
})

test('内联 token 切分：未知 @引用按通用 mention 高亮，不吞标点与换行', () => {
  const segments = splitAssistantInlineSegments('前文 @未知引用，后文\n@第二行', {})
  assert.deepEqual(segments.map(part => part.type === 'text' ? ['text', part.text] : ['mention', part.text, part.mentionKind]), [
    ['text', '前文 '],
    ['mention', '@未知引用', 'mention'],
    ['text', '，后文\n'],
    ['mention', '@第二行', 'mention'],
  ])
})

test('内联 token 切分：/技能名 只在行首或空白后命中已启用技能名，不误伤 URL 与路径', () => {
  const skills = [
    { id: 'codex:review', name: 'review' },
    { id: 'opencode:anime', name: '查番剧' },
  ]
  const text = '/review 看看 https://x.test/review 和 1/review，再 /查番剧。'
  const segments = splitAssistantInlineSegments(text, { skills })
  assert.deepEqual(segments.map(part => part.type === 'text' ? ['text', part.text] : ['skill', part.text, part.name, part.id]), [
    ['skill', '/review', 'review', 'codex:review'],
    ['text', ' 看看 https://x.test/review 和 1/review，再 '],
    ['skill', '/查番剧', '查番剧', 'opencode:anime'],
    ['text', '。'],
  ])
  assert.equal(segments.map(part => part.text).join(''), text)
})

test('在光标处插入附件占位：保留后续文本并消费一个已有空格，替换选区', () => {
  assert.deepEqual(insertAssistantInlinePlaceholders('', { start: 0, end: 0 }, ['[图片 1]']), {
    value: '[图片 1] ', caret: 7, inserted: 1,
  })
  assert.deepEqual(insertAssistantInlinePlaceholders('前文后文', { start: 2, end: 2 }, ['[图片 1]', '[文件 notes.md]']), {
    value: '前文 [图片 1] [文件 notes.md] 后文', caret: '前文 [图片 1] [文件 notes.md] '.length, inserted: 2,
  })
  assert.deepEqual(insertAssistantInlinePlaceholders('A B', { start: 1, end: 1 }, ['[图片 1]']), {
    value: 'A [图片 1] B', caret: 'A [图片 1] '.length, inserted: 1,
  })
  assert.deepEqual(insertAssistantInlinePlaceholders('abcd', { start: 1, end: 3 }, ['[文件 b.txt]']), {
    value: 'a [文件 b.txt] d', caret: 'a [文件 b.txt] '.length, inserted: 1,
  })
  assert.deepEqual(insertAssistantInlinePlaceholders('abc', { start: 99, end: 99 }, []), {
    value: 'abc', caret: 3, inserted: 0,
  })
})

test('移除附件占位只删除对应 token 及其一个邻接空格，不动其他内容', () => {
  assert.equal(removeAssistantInlinePlaceholder('前文 [图片 1] 后文', '[图片 1]').value, '前文 后文')
  assert.equal(removeAssistantInlinePlaceholder('[图片 1] 后文', '[图片 1]').value, '后文')
  assert.equal(removeAssistantInlinePlaceholder('前文 [图片 1]', '[图片 1]').value, '前文')
  assert.equal(removeAssistantInlinePlaceholder('前文 [图片 1] 后文 [图片 1]', '[图片 1]').value, '前文 后文')
  assert.equal(removeAssistantInlinePlaceholder('无占位', '[图片 1]').value, '无占位')
})

test('@ 引用 token 与块拖入共用一套命名/插入/移除：多词名归一、边界匹配与光标映射', () => {
  assert.equal(assistantMentionName('  #验收   助手页  '), '验收 助手页')
  assert.equal(assistantMentionPlaceholder('验收 助手页'), '@验收 助手页')
  assert.equal(assistantMentionToken('验收 助手页'), '@验收 助手页 ')
  assert.equal(assistantMentionToken(''), '')

  assert.deepEqual(insertAssistantInlinePlaceholders('前文后文', { start: 2, end: 2 }, ['@验收 助手页', '@空镜']), {
    value: '前文 @验收 助手页 @空镜 后文', caret: '前文 @验收 助手页 @空镜 '.length, inserted: 2,
  })
  assert.deepEqual(insertAssistantInlinePlaceholders('A B', { start: 1, end: 1 }, ['@块']), {
    value: 'A @块 B', caret: 'A @块 '.length, inserted: 1,
  })

  const before = '前文 @验收 助手页 后文'
  const removed = removeAssistantInlinePlaceholder(before, '@验收 助手页', before.length)
  assert.equal(removed.value, '前文 后文')
  assert.equal(removed.caret, '前文 后文'.length)
  assert.equal(removed.removed, 1)
  // 光标在 token 之前/之内时保持在原处（不被后面删除的 token 拖走）。
  assert.equal(removeAssistantInlinePlaceholder(before, '@验收 助手页', 1).caret, 1)
  assert.equal(removeAssistantInlinePlaceholder(before, '@验收 助手页', 5).caret, 3)
  // 前缀相同的两个引用：删 @A 不能吃掉 @AB。
  assert.equal(removeAssistantInlinePlaceholder('@AB 和 @A 结束', '@A').value, '@AB 和 结束')
  // 相同占位重复出现时全部清除，只留一个邻接空格。
  assert.equal(removeAssistantInlinePlaceholder('前 [文件 a.md] 中 [文件 a.md] 后', '[文件 a.md]').value, '前 中 后')
})

test('token 存在性与编辑前后差集：用于文本与材料/附件 chip 双向同步', () => {
  const context = {
    mentions: [{ id: 'p1', kind: 'page' as const, name: 'T556 空页' }, { id: 'b1', kind: 'block' as const, name: '空镜' }],
    attachments: [{ id: 'a1', kind: 'markdown' as const, name: 'notes.md', placeholder: '[文件 notes.md]' }],
  }
  const beforeSegments = splitAssistantInlineSegments('@T556 空页 @空镜 [文件 notes.md] 后', context)
  const before = assistantInlineTokenPresence(beforeSegments)
  assert.deepEqual([...before.mentions], ['p1', 'b1'])
  assert.deepEqual([...before.attachments], ['a1'])

  const afterSegments = splitAssistantInlineSegments('@T556 空页 后', context)
  const after = assistantInlineTokenPresence(afterSegments)
  assert.deepEqual(removedAssistantInlineTokens(before, after), { mentions: ['b1'], attachments: ['a1'] })
  assert.deepEqual(removedAssistantInlineTokens(after, before), { mentions: [], attachments: [] })
})
