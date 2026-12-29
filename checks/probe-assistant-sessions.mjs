// node checks/probe-assistant-sessions.mjs (uses existing dist; no build)
import assert from 'node:assert/strict'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

await withStreamingAssistant(async ({ page, card, ask, nextChat, send, finish, live, model, shot }) => {
  const rail = '.ai-batch[data-view="tab"] .batch-sessions[data-placement="rail"]'
  const switchTo = async name => {
    await page.locator(rail + ' .batch-session', { hasText: name }).locator('.batch-session-pick').click()
    await page.waitForFunction(title => document.querySelector('.ai-batch[data-view="tab"] .batch-title-text')?.textContent?.includes(title), name)
  }
  const savedSessions = () => page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).assistantSessions?.sessions ?? []
  })

  const first = await ask('请解释一个简单事实。')
  send(first, '切换前已经到达的回答。')
  await page.locator(live).getByText('切换前已经到达的回答。').waitFor()
  await card.locator('[aria-label="展开助手"]').click()
  await page.locator(rail).waitFor()
  await switchTo('会话 B')
  const tab = page.locator('.ai-batch[data-view="tab"]')
  const tabLive = '.ai-batch[data-view="tab"] .batch-msg-streaming .batch-answer-text'
  await shot('wide-empty', tab)
  const draft = '切换时仍在编辑的草稿'
  const tabInput = page.locator('.ai-batch[data-view="tab"] textarea.batch-question')
  const pendingB = nextChat()
  await tabInput.fill('会话 B 的独立问题')
  await tabInput.press('Enter')
  const [second] = await pendingB
  send(second, 'B 的独立回答')
  await page.locator(tabLive).getByText('B 的独立回答').waitFor()
  await tabInput.fill(draft)
  send(first, '这是原会话的后续内容。')
  finish(first)
  await page.waitForFunction(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    const sessions = (raw.data?.prefs ?? raw).assistantSessions?.sessions ?? []
    return sessions.some(s => s.id === 'a' && s.messages?.some(m => m.text.includes('原会话的后续内容。')))
  })
  const sessions = await savedSessions()
  assert.equal(sessions.find(s => s.id === 'a')?.messages?.at(-1)?.text, '切换前已经到达的回答。这是原会话的后续内容。')
  assert.equal(sessions.find(s => s.id === 'b')?.draft, draft)
  assert.equal(await page.locator(tabLive).innerText(), 'B 的独立回答')
  send(second, '只属于 B。')
  finish(second)
  await tab.locator('.batch-msg-answer').getByText('B 的独立回答只属于 B。').waitFor()
  assert.equal(await tabInput.inputValue(), draft)
  assert.doesNotMatch(await tab.locator('.batch-body').innerText(), /原会话的后续内容/)
  console.log('PASS simultaneous sessions: late A response stayed in A; B answer and draft survived')

  await switchTo('会话 A')
  const materialId = await page.evaluate(() => {
    const q = window.__qua
    const id = crypto.randomUUID().replaceAll('-', '')
    const block = { id, content: [{ t: 'text', v: '材料原文：本地证据句只读核验。' }], props: {}, created: Date.now(), modified: Date.now(), children: [] }
    q.__editor.write(tx => tx.insert(block, null, 0))
    q.__editor.renderAll()
    return id
  })
  const addMaterial = () => page.evaluate(id => {
    const input = document.querySelector('.ai-batch[data-view="tab"] textarea.batch-question')
    input.dispatchEvent(new CustomEvent('qua-assistant-add', {
      bubbles: true, cancelable: true, detail: { kind: 'blocks', ids: [id], inline: false },
    }))
  }, materialId)
  await addMaterial()
  await page.locator('.ai-batch[data-view="tab"] .batch-materials .batch-chip-name').waitFor()
  const blocksBefore = await page.evaluate(() => JSON.stringify(window.__qua.allBlocks()))
  const undoBefore = await page.evaluate(() => window.__qua.snapshot().undoDepth)
  const pendingMaterial = nextChat()
  await tabInput.fill('根据材料回答这句证据是什么。')
  await tabInput.press('Enter')
  const [materialResponse, materialRequest] = await pendingMaterial
  assert.equal(materialRequest.stream, true)
  assert.equal(materialRequest.model, model)
  const materialAnswer = '材料回答：本地证据句。\n\n| 来源 | 证据 |\n| --- | --- |\n| 1 | 本地证据句 |\n| 2 | 只读核验 |'
  const raw = JSON.stringify({ answer: materialAnswer, citations: [{ ref: '1', quote: '本地证据句' }] })
  const split = raw.indexOf('citations')
  const secondRow = raw.indexOf('| 2 |')
  send(materialResponse, raw.slice(0, secondRow))
  await page.locator(tabLive + ' tbody tr').first().waitFor()
  const row = await page.locator(tabLive + ' tbody tr').first().elementHandle()
  assert.equal(await page.locator(tabLive + ' tbody tr').count(), 1)
  send(materialResponse, raw.slice(secondRow, split + 4))
  await page.locator(tabLive + ' tbody tr').nth(1).waitFor()
  assert.equal(await row.evaluate(node => node.isConnected), true)
  await shot('material-live', tab)
  await page.waitForFunction(sel => {
    const text = document.querySelector(sel)?.textContent ?? ''
    return text.includes('材料回答：') && !text.includes('citations') && !text.includes('本地证据句"')
  }, tabLive)
  const preview = await page.locator(tabLive).innerText()
  assert.match(preview, /材料回答：本地证据句/)
  assert.doesNotMatch(preview, /citations|"ref"|"quote"|材料原文/)
  send(materialResponse, raw.slice(split + 4))
  finish(materialResponse)
  await page.waitForFunction(expected => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    const sessions = (raw.data?.prefs ?? raw).assistantSessions?.sessions ?? []
    return sessions.find(s => s.id === 'a')?.messages?.some(m => m.text === expected)
  }, materialAnswer)
  await tab.locator('.batch-msg-answer').last().waitFor()
  await tab.locator('.batch-cite').last().waitFor()
  const citeText = await tab.locator('.batch-cite').last().innerText()
  assert.match(citeText, /本地证据句/)
  assert.doesNotMatch(citeText, /citations|"ref"|"quote"/)
  const saved = await savedSessions()
  const answer = saved.find(s => s.id === 'a')?.messages?.at(-1)
  assert.equal(answer?.text, materialAnswer)
  assert.equal(await row.evaluate(node => node.isConnected), true)
  assert.equal(answer?.sources?.length, 1)
  assert.equal(answer?.sources?.[0]?.id, materialId)
  assert.equal(answer?.sources?.[0]?.text, '本地证据句')
  assert.equal(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())), blocksBefore, '材料问答不能写笔记')
  assert.equal(await page.evaluate(() => window.__qua.snapshot().undoDepth), undoBefore, '材料问答不能产生撤销')
  await shot('material-cited', tab)
  console.log('PASS material SSE: 1 → 2 rows, preview exposed answer only; final citation matched source; note and undo state unchanged')
  await tab.locator('.batch-head-actions [aria-label="新对话"]').click()
  await tab.locator('.batch-empty').waitFor()
  await addMaterial()
  await tab.locator('.batch-empty-context').waitFor()
  assert.match(await tab.locator('.batch-empty-title').innerText(), /材料/)
  assert.match(await tab.locator('.batch-suggestions').innerText(), /出处/)
  assert.equal(await tab.locator('.batch-empty').evaluate(el => el.scrollWidth <= el.clientWidth), true)
  await shot('wide-material', tab)
  console.log('PASS empty session suggestions follow attached material')
}, [{ id: 'a', title: '会话 A' }, { id: 'b', title: '会话 B', draft: '初始草稿' }])
