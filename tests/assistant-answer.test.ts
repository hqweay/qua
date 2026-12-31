import assert from 'node:assert/strict'
import test from 'node:test'
import { liveSnapshotText } from '../src/app/wiring/ai-live.ts'
import { assistantChatInput, assistantInput, parseAssistant, parseAssistantChat } from '../src/core/ai/assistant.ts'
import { deriveAssistantMinimapItems } from '../src/core/ai/assistant-minimap.ts'
import { createAssistantQuoteFromText } from '../src/core/ai/assistant-quotes.ts'
import { assistantSessionPreview, normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import { renderAssistantMarkdown } from '../src/core/ai/markdown.ts'
import { extractStreamingJsonAnswer } from '../src/core/ai/stream.ts'

const question = '什么是 Houdini？'
const answer = '## Houdini\n\n| 功能 | 场景 |\n|---|---|\n| 模拟 | 烟雾 |\n\n- "引用"\n- C:\\notes\\new'
const raw = JSON.stringify({ answer, citations: [] })
const live = (text: string, prompt = question) => liveSnapshotText({ text }, false, extractStreamingJsonAnswer, prompt)()

test('自由聊天沿用材料协议时，所有分片只展示根层正文，转义、引号和表格仅解码一次', () => {
  for (const packet of [
    raw,
    JSON.stringify({ citations: [{ ref: '2', quote: '伪造' }], answer }, null, 2),
    JSON.stringify({ answer, citations: [{ ref: '2', quote: '伪造' }] }),
  ]) {
    let previous = ''
    for (let end = 1; end <= packet.length; end++) {
      const current = live(packet.slice(0, end))
      assert.ok(answer.startsWith(current), '未完整的协议和引用不得混入预览')
      assert.ok(current.startsWith(previous), '预览中已解码的正文不应消失')
      previous = current
    }
    assert.equal(previous, answer)
    assert.equal(parseAssistantChat(packet, { question }), answer)
  }
  assert.equal(live('{"answer":"\\u4f60\\u597d\\n\\uD83D'), '你好\n')
  assert.equal(live('{"answer":"\\u4f60\\u597d\\n\\uD83D\\uDE00'), '你好\n😀')
  const html = renderAssistantMarkdown(parseAssistantChat(raw))
  assert.match(html, /<h2>Houdini<\/h2>/)
  assert.match(html, /<table>/)
  assert.match(html, /<ul>/)
  assert.doesNotMatch(html, /citations|\\n\\n/)
})

test('历史回放、缩略图、引用、回复和下一轮共享正文，不污染来源或用户输入', () => {
  const sources = [{ id: 'real', text: '核验过的来源' }]
  const text = JSON.stringify({ answer, citations: [{ ref: 'evil', quote: '伪造' }] })
  const state = normalizeAssistantSessions({ sessions: [{ id: 's', messages: [{ question, text, sources }] }] })
  const session = state.sessions[0]!
  const message = session.messages[0]!
  assert.deepEqual(message, { question, text: answer, sources })
  assert.deepEqual(normalizeAssistantSessions(state), state)
  assert.match(assistantSessionPreview(session), /^## Houdini/)
  assert.match(deriveAssistantMinimapItems([message])[0]!.assistantText!, /^Houdini/)
  assert.equal(createAssistantQuoteFromText('quote', message.text)?.text, answer)
  assert.equal(createAssistantQuoteFromText('reply', message.text, 'reply')?.text, answer)
  assert.equal(assistantChatInput('继续', [message]).history[0]?.text, answer)
  const input = assistantInput([{ id: 'real', ref: '1', text: '核验过的来源' }], question)
  assert.deepEqual(parseAssistant(input, text).sources, [])
  assert.deepEqual(parseAssistant(input, JSON.stringify({ answer, citations: [{ ref: '1', quote: '来源' }] })).sources,
    [{ id: 'real', text: '来源' }])
})

test('显式 JSON 请求和引导保留原文，谈论 JSON 本身仍可展示正文', () => {
  for (const prompt of ['请用 JSON 格式返回', 'Return only valid JSON.', '输出包含 answer 和 citations 的对象']) {
    assert.equal(parseAssistantChat(raw, { question: prompt }), raw)
    assert.equal(live(raw.slice(0, 24), prompt), raw.slice(0, 24))
    const steers = [{ text: prompt }]
    const state = normalizeAssistantSessions({ sessions: [{ id: 's', messages: [{ question, text: raw, steers }] }] })
    assert.equal(state.sessions[0]?.messages[0]?.text, raw)
  }
  assert.equal(parseAssistantChat(raw, { question: '什么是 JSON？' }), answer)
  assert.equal(live(raw, 'What is JSON?'), answer)
  assert.equal(parseAssistantChat(raw, { question: '请用表格回答，不要输出 JSON。' }), answer)
  assert.equal(live(raw, 'Do not respond in JSON.'), answer)
})

test('普通 Markdown、围栏、协议示例、其他 JSON、坏包和不可信 HTML 保持原有语义', () => {
  for (const text of [
    answer, '正文里的 \\n 和 \\t', '示例\n' + raw, raw + '\n后文', '~~~json\n' + raw + '\n~~~',
    '{"answer":"仅一个字段"}', '{"answer":42,"citations":[]}', '{"answer":"a","citations":"x"}',
    '{"answer":"","citations":[]}', '{"answer":"a","citations":[],"meta":true}', '{"data":' + raw + '}',
  ]) {
    assert.equal(parseAssistantChat(text), text)
    assert.equal(live(text), text)
  }
  assert.equal(parseAssistantChat(raw.slice(0, -2)), raw.slice(0, -2))
  const unsafe = JSON.stringify({ answer: '<script>alert(1)</script>\n\n[x](javascript:alert(2))', citations: [] })
  assert.doesNotMatch(renderAssistantMarkdown(parseAssistantChat(unsafe)), /<script|href="javascript:/i)
})
