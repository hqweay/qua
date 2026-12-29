// node --run build:test && node --run build:electron && node checks/probe-assistant-activities.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checklistCheckedOf, isChecklistBlock } from '../src/core/props/props.ts'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const shots = process.env.QUA_ASSISTANT_SHOTS || mkdtempSync(join(tmpdir(), 'qua-assistant-activities-shots-'))
mkdirSync(shots, { recursive: true })
process.env.QUA_ASSISTANT_SHOTS = shots

const now = Date.now()
const planOne = {
  steps: [
    { step: '按主题整理摘录', status: 'completed' },
    { step: '提炼讨论要点', status: 'in_progress' },
    { step: '核对未决问题', status: 'pending' },
  ],
}
const planTwo = {
  steps: [
    { step: '按主题整理摘录', status: 'completed' },
    { step: '提炼讨论要点', status: 'completed' },
    { step: '核对未决问题', status: 'in_progress' },
  ],
}
const historyTurn = {
  question: '帮我回顾一下上次读书会的讨论。',
  text: '上次读书会主要讨论了如何筛选资料、核对出处和整理分歧。',
  sources: [],
  plan: planOne,
  subagents: [{
    id: 'child-history', name: '提炼要点', status: 'completed', model: 'local-chat',
    task: '从上次的纪要中找出大家达成共识的部分。', text: '保留原文页码，在摘录下方单独写自己的理解。', plan: planOne,
  }],
  askedAt: now - 30_000,
  answeredAt: now - 28_000,
}
const baseSession = (id, title, messages = []) => ({
  id, title, messages, createdAt: now - 60_000, updatedAt: now - 20_000, draft: '',
  materials: { kind: 'explicit', scope: [] }, attachments: [],
})

const waitForRunId = async page => (await page.waitForFunction(() => window.__assistantActivitiesRunId || null)).jsonValue()

await withStreamingAssistant(async ({ app, page, card, nextChat, send, finish, shot, setZoom, countRequests }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => window.__qua.quiet?.(true))
  await card.locator('[aria-label="展开助手"]').click()
  const tab = page.locator('.ai-batch[data-view="tab"]:not([hidden])')
  await tab.waitFor()
  const title = tab.locator('.batch-title-text')
  const switchTo = async name => {
    if (!(await tab.locator('.batch-sessions').isVisible())) await tab.locator('.batch-sessions-toggle').click()
    await tab.locator('.batch-session', { hasText: name }).locator('.batch-session-pick').click()
    await page.waitForFunction(expected =>
      document.querySelector('.ai-batch[data-view="tab"] .batch-title-text')?.textContent?.includes(expected), name)
  }
  const askInTab = async question => {
    const pending = nextChat()
    const tabInput = tab.locator('textarea.batch-question')
    await tabInput.fill(question)
    await tabInput.press('Enter')
    const [response, body] = await pending
    assert.equal(body.stream, true)
    assert.equal(body.model, 'local-chat')
    return response
  }
  const inject = async (runId, event) => {
    const win = await app.browserWindow(page)
    await win.evaluate((browserWindow, payload) => {
      browserWindow.webContents.send('qua:ai/stream', payload)
    }, { runId, event })
  }
  const savedSessions = () => page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).assistantSessions?.sessions ?? []
  })

  const historic = tab.locator('.batch-msg-answer').filter({ hasText: '上次读书会主要讨论了如何筛选资料、核对出处和整理分歧。' })
  await historic.locator('.batch-plan').waitFor()
  assert.equal(await historic.locator('.batch-plan').getAttribute('data-active'), 'false')
  assert.equal(await historic.locator('.batch-plan-step').count(), 3)
  assert.equal(await historic.locator('.batch-plan-progress').innerText(), '1/3 已完成')
  await historic.locator('.batch-plan-toggle').click()
  assert.equal(await historic.locator('.batch-plan-step[data-current="true"] .batch-plan-step-text').innerText(), '提炼讨论要点')
  await shot('wide-history', tab)
  console.log('PASS historical plan: compact snapshot, current step, and completed count rendered')

  await switchTo('读书会复盘')
  await tab.locator('.batch-subagents-toggle').click()
  const panel = tab.locator('.batch-subagents')
  await panel.waitFor({ state: 'visible' })
  await panel.locator('.batch-subagent-row', { hasText: '提炼要点' }).click()
  await panel.locator('.batch-subagents-detail').waitFor({ state: 'visible' })
  assert.equal(await panel.locator('.batch-subagents-detail-title').innerText(), '提炼要点')
  assert.equal(await panel.locator('.batch-subagents-plan .batch-plan-progress').innerText(), '1/3 已完成')
  assert.match(await title.innerText(), /读书会复盘/)
  await shot('wide-child-detail', tab)
  console.log('PASS child selection opened details and left the parent conversation selected')
  await panel.locator('.batch-subagents-back').click()
  await panel.locator('.batch-subagents-close').click()

  await page.evaluate(() => {
    window.__assistantActivitiesRunId = null
    window.qua.onAiStream(payload => {
      if (payload && typeof payload.runId === 'string') window.__assistantActivitiesRunId = payload.runId
    })
  })
  const response = await askInTab('帮我把本周的摘录整理成一份分享提纲，标出引用来源和还没解决的问题。')
  send(response, '我已把六条摘录按主题分组，正在对照上周的笔记核对出处。')
  const runId = await waitForRunId(page)
  assert.equal(typeof runId, 'string')
  assert.ok(runId.length > 0)

  await inject(runId, { type: 'plan', plan: planOne })
  const livePlan = tab.locator('.batch-main > .batch-plan')
  await livePlan.waitFor()
  assert.equal(await livePlan.evaluate(el => el.parentElement?.classList.contains('batch-main')), true)
  assert.equal(await livePlan.locator('.batch-plan-step').count(), 3)
  assert.equal(await livePlan.locator('.batch-plan-progress').innerText(), '1/3 已完成')
  assert.equal(await livePlan.locator('.batch-plan-step[data-current="true"] .batch-plan-step-text').innerText(), '提炼讨论要点')
  const noPlanOverflow = () => livePlan.evaluate(el => [el, el.querySelector('.batch-plan-body')].every(node => node.scrollHeight <= node.clientHeight + 1))
  assert.ok(await noPlanOverflow(), 'three short steps and the insert action must fit without a scrollbar')
  const markerOffsets = await livePlan.locator('.batch-plan-step[data-current="true"]').evaluate(row => {
    const measure = () => {
      const marker = row.querySelector('.batch-plan-step-marker').getBoundingClientRect()
      const text = row.querySelector('.batch-plan-step-text').getBoundingClientRect()
      return Math.abs(marker.top + marker.height / 2 - text.top - text.height / 2)
    }
    const original = row.style.lineHeight
    const normal = measure()
    row.style.lineHeight = '2.2'
    const enlarged = measure()
    row.style.lineHeight = original
    return [normal, enlarged]
  })
  assert.ok(markerOffsets.every(offset => offset < 1), 'status icon must stay centered at either line height')
  console.log('PASS plan marker offsets in pixels at normal and enlarged line heights', markerOffsets)
  await shot('wide-live-plan', tab)

  await inject(runId, { type: 'plan', plan: planTwo })
  await page.waitForFunction(() => {
    const plan = document.querySelector('.ai-batch[data-view="tab"] .batch-main > .batch-plan')
    return plan?.querySelector('.batch-plan-progress')?.textContent === '2/3 已完成'
      && plan.querySelectorAll('.batch-plan-step').length === 3
  })
  assert.equal(await livePlan.locator('.batch-plan-step[data-status="in_progress"] .batch-plan-step-text').innerText(), '核对未决问题')
  console.log('PASS plan revisions replaced one snapshot and kept one row per step')

  await switchTo('下周分享')
  const draft = tab.locator('textarea.batch-question')
  const planShortcut = tab.locator('.batch-skill-shortcut[data-skill-id="builtin/plan"]')
  const recap = tab.locator('.batch-skill-shortcut[data-skill-id="builtin/recap"]')
  await planShortcut.waitFor()
  await shot('wide-starters', tab)
  await draft.fill('周五之前准备分享提纲')
  await planShortcut.click()
  await planShortcut.click()
  assert.equal(await draft.inputValue(), '/plan 周五之前准备分享提纲')
  await draft.fill('保留纪要里的原话')
  await recap.click()
  assert.equal(await draft.inputValue(), '/recap 保留纪要里的原话')
  await draft.fill('a'.repeat(20_000))
  await recap.click()
  assert.equal(await draft.inputValue(), 'a'.repeat(20_000), 'overlong drafts stay intact')
  await draft.fill('')
  console.log('PASS skill shortcuts preserved the existing draft, prevented duplication and respected the limit')
  assert.equal(await tab.locator('.batch-main .batch-plan').count(), 0, 'another session does not render the active run plan')
  await inject(runId, { type: 'plan', plan: planOne })
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await tab.locator('.batch-main .batch-plan').count(), 0, 'late activity stays out of the selected session')
  await switchTo('读书会复盘')
  await page.waitForFunction(() =>
    document.querySelector('.ai-batch[data-view="tab"] .batch-main > .batch-plan .batch-plan-progress')?.textContent === '1/3 已完成')
  console.log('PASS session isolation: A plan stayed attached to A while B was selected')

  await inject(runId, {
    type: 'subagent', id: 'child-a', name: '核对引用', model: 'local-chat',
    task: '逐条检查摘录是否保留了原书和页码。', status: 'running', plan: planOne,
  })
  await inject(runId, { type: 'subagent', id: 'child-a', status: 'completed', text: '六条摘录都有对应的书名和页码。' })
  await inject(runId, {
    type: 'subagent', id: 'child-b', name: '查找原文', model: 'local-chat',
    task: '找到引文在原书中的上下文。', status: 'failed', error: '材料里没有附上原书。',
  })
  await inject(runId, {
    type: 'subagent', id: 'child-c', name: '整理书单',
    task: '核对下次分享的书名与版本。', status: 'running',
  })
  const running = tab.locator('.batch-msg-streaming')
  const workHead = running.locator('.batch-work-head')
  await running.locator('.batch-subagent').first().waitFor({ state: 'attached' })
  if (await workHead.getAttribute('aria-expanded') === 'true') await workHead.click()
  await running.locator('.batch-work-agents-overview').click()
  await panel.locator(`.batch-subagent-row[data-subagent-key="native:${runId}:child-a"]`).waitFor()
  const ids = await panel.locator('.batch-subagent-row').evaluateAll(rows => rows.map(row => row.dataset.subagentKey))
  assert.equal(new Set(ids).size, ids.length, 'repeated events update a child instead of appending a duplicate')
  assert.ok(ids.includes(`native:${runId}:child-a`))
  assert.ok(ids.includes(`native:${runId}:child-b`))
  const completed = panel.locator('.batch-subagent-row').filter({ hasText: '核对引用' })
  const failed = panel.locator('.batch-subagent-row').filter({ hasText: '查找原文' })
  assert.equal(await completed.getAttribute('data-status'), 'completed')
  assert.equal(await failed.getAttribute('data-status'), 'failed')
  await panel.locator('[data-filter="running"]').click()
  assert.equal(await panel.locator('.batch-subagent-row').count(), 1)
  assert.equal(await panel.locator('.batch-subagent-row').getAttribute('data-status'), 'running')
  await panel.locator('.batch-subagent-row').click()
  await panel.locator('.batch-subagents-detail').waitFor({ state: 'visible' })
  assert.equal(await panel.locator('.batch-subagents-draft[data-draft="result"]').isVisible(), false, 'running work cannot be carried into the draft')
  assert.equal(await panel.locator('.batch-subagents-insert-result').isVisible(), false, 'running work cannot be inserted as a finished result')
  await panel.locator('.batch-subagents-back').click()
  await panel.locator('[data-filter="failed"]').click()
  assert.equal(await panel.locator('.batch-subagent-row').count(), 1)
  assert.equal(await failed.isVisible(), true)
  await failed.click()
  await panel.locator('.batch-subagents-detail').waitFor({ state: 'visible' })
  assert.equal(await panel.locator('.batch-subagents-draft[data-draft="result"]').isVisible(), false, 'failed work cannot be carried into the draft')
  assert.equal(await panel.locator('.batch-subagents-insert-result').isVisible(), false, 'failed work cannot be inserted as a finished result')
  const retry = panel.locator('.batch-subagents-draft[data-draft="task"]')
  const requestsBeforeRetry = countRequests()
  await draft.fill('我会补上书名。')
  await retry.click()
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await draft.inputValue(), '我会补上书名。\n\n找到引文在原书中的上下文。', '失败只取回任务原文，不带回报错')
  assert.equal(countRequests(), requestsBeforeRetry, '恢复任务不能自动发送、排队或启用委派')
  assert.equal(await draft.evaluate(el => document.activeElement === el && el.selectionStart === el.value.length), true)
  await draft.fill('')
  await tab.locator('.batch-subagents-toggle').click()
  await panel.locator('[data-filter="all"]').click()
  console.log('PASS failed task recovered into a running conversation draft without sending')
  assert.ok(await noPlanOverflow(), 'opening the side panel must not cut off plan actions')
  assert.equal(await panel.locator('.batch-subagents-notice').isVisible(), false, 'real activity is available')
  assert.equal(await completed.locator('.batch-subagent-status').innerText(), '已完成')
  await shot('wide-workers', tab)
  await completed.click()
  await panel.locator('.batch-subagents-detail').waitFor({ state: 'visible' })
  assert.equal(await panel.locator('.batch-subagents-detail-title').innerText(), '核对引用')
  assert.equal(await panel.locator('.batch-subagents-detail').getByText('六条摘录都有对应的书名和页码。', { exact: true }).count(), 1)
  assert.equal(await panel.locator('.batch-subagents-plan .batch-plan-progress').innerText(), '1/3 已完成')
  assert.match(await title.innerText(), /读书会复盘/)
  await shot('wide-live-child-detail', tab)
  assert.equal(await panel.locator('.batch-subagents-draft[data-draft="result"]').isVisible(), true, 'completed result can be carried to the existing draft')
  await panel.locator('.batch-subagents-insert-result').click()
  await page.waitForFunction(() => window.__qua.allBlocks().some(block => block.text === '六条摘录都有对应的书名和页码。'))
  console.log('PASS child filters and explicit result insertion')
  console.log('PASS child lifecycle: running → completed, failed, unique rows, click opened detail')

  await panel.locator('.batch-subagents-back').click()
  const fullDraft = '留'.repeat(20_000)
  await draft.fill(fullDraft)
  await page.setViewportSize({ width: 340, height: 620 })
  await page.waitForFunction(() =>
    document.querySelector('.ai-batch[data-view="tab"]')?.getAttribute('data-subagents-layout') === 'drawer')
  assert.equal(await panel.evaluate(el => getComputedStyle(el).position), 'absolute')
  for (const zoom of [1.5, 0.8, 1]) {
    await setZoom(zoom)
    const bounds = await tab.evaluate(root => {
      const bottom = root.querySelector('.batch-head').getBoundingClientRect().bottom
      const sides = Array.from(document.querySelectorAll('#app > .dock:not(#dock-center)'))
        .filter(side => getComputedStyle(side).visibility === 'visible' && side.getBoundingClientRect().width)
        .map(side => side.getBoundingClientRect().top)
      return { bottom, sides }
    })
    assert.ok(bounds.sides.length > 0, 'at least one regular side dock must be open')
    assert.ok(bounds.sides.every(top => Math.abs(top - bounds.bottom) < 1), 'floating docks must start below the assistant header')
    console.log('PASS narrow assistant header clears floating side docks', zoom, bounds)
  }
  await shot('narrow-drawer', tab)
  console.log('PASS narrow panel switches to an in-card drawer')
  await panel.locator('.batch-subagent-row', { hasText: '整理书单' }).click()
  const bookRows = panel.locator('.batch-subagents-detail .batch-markdown tbody tr')
  assert.equal(await panel.locator('.batch-subagents-detail-title').innerText(), '整理书单')
  assert.doesNotMatch(await panel.innerText(), /六条摘录都有对应的书名和页码/)
  assert.equal(await panel.locator('.batch-subagents-detail').getByText('六条摘录都有对应的书名和页码。', { exact: true }).count(), 0)
  const head = '| 书名 | 阅读范围 |\n| --- | --- |\n| 写作课 | 第一章 |\n'
  const next = '| 观察手册 | 第三章 |\n'
  await inject(runId, { type: 'subagent', id: 'child-c', delta: head })
  await bookRows.first().waitFor()
  const original = await bookRows.first().elementHandle()
  assert.equal(await bookRows.count(), 1)
  await inject(runId, { type: 'subagent', id: 'child-c', delta: next })
  await bookRows.nth(1).waitFor()
  assert.equal(await original.evaluate(row => row.isConnected), true)
  await shot('narrow-child-stream', tab)
  await inject(runId, { type: 'subagent', id: 'child-c', status: 'completed', text: head + next })
  await panel.locator('.batch-subagents-detail-status[data-status="completed"]').waitFor()
  assert.equal(await bookRows.count(), 2)
  assert.equal(await original.evaluate(row => row.isConnected), true)
  const carry = panel.locator('.batch-subagents-draft[data-draft="result"]')
  const fullHint = panel.locator('.batch-subagents-draft-limit')
  assert.equal(await carry.isDisabled(), true, 'a full draft must disable carry even after streamed completion')
  assert.equal(await fullHint.isVisible(), true, 'capacity guidance stays in the drawer')
  assert.match(await fullHint.innerText(), /草稿/)
  assert.equal(await panel.locator('.batch-subagents-insert-result').isEnabled(), true)
  assert.equal(await draft.inputValue(), fullDraft)
  await shot('narrow-child-limit', tab)
  await inject(runId, { type: 'subagent', id: 'child-d', name: '补充出处', status: 'running' })
  console.log('PASS child table in a 340px drawer: first row survived the second row and final snapshot')

  await panel.locator('.batch-subagents-close').click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await inject(runId, { type: 'plan', plan: null })
  await livePlan.waitFor({ state: 'detached' })
  assert.equal(await tab.locator('.batch-msg-answer .batch-plan').count(), 1, 'explicit clear removes only the live plan')
  await inject(runId, { type: 'plan', plan: planTwo })
  await livePlan.waitFor()
  const before = await page.evaluate(() => window.__qua.allBlocks().map(block => block.id))
  await livePlan.locator('.batch-plan-insert').click()
  await page.waitForFunction(ids => {
    const old = new Set(ids)
    return window.__qua.allBlocks().filter(block => !old.has(block.id)).length >= 3
  }, before)
  const added = await page.evaluate(ids => {
    const old = new Set(ids)
    return window.__qua.allBlocks().filter(block => !old.has(block.id)).map(block => ({ id: block.id, text: block.text, props: block.props }))
  }, before)
  assert.ok(added.some(block => block.text.includes('按主题整理摘录')), JSON.stringify(added))
  assert.ok(added.some(block => block.text.includes('提炼讨论要点')), JSON.stringify(added))
  assert.ok(added.some(block => block.text.includes('核对未决问题')), JSON.stringify(added))
  assert.equal(new Set(added.map(block => block.id)).size, added.length)
  const tasks = added.filter(block => isChecklistBlock(block))
  assert.equal(tasks.length, 3)
  for (const { step, status } of planTwo.steps) {
    const block = tasks.find(item => item.text === step)
    assert.ok(block)
    assert.equal(checklistCheckedOf(block), status === 'completed', step)
  }
  console.log('PASS inserted three real checklist blocks', tasks.map(block => [block.text, checklistCheckedOf(block)]))

  finish(response)
  await tab.locator('.batch-msg-streaming').waitFor({ state: 'detached' })
  await page.waitForFunction(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).assistantSessions?.sessions.find(s => s.id === 'a')?.messages?.length >= 2
  })
  const persisted = await savedSessions()
  const savedA = persisted.find(session => session.id === 'a')
  assert.equal(savedA?.messages?.at(-1)?.plan?.steps?.[1]?.step, '提炼讨论要点')
  assert.equal(savedA?.messages?.at(-1)?.subagents?.find(item => item.id === 'child-a')?.status, 'completed')
  assert.equal(savedA?.messages?.at(-1)?.subagents?.find(item => item.id === 'child-b')?.status, 'failed')
  assert.equal(savedA?.messages?.at(-1)?.subagents?.find(item => item.id === 'child-c')?.status, 'completed')
  assert.equal(savedA?.messages?.at(-1)?.subagents?.find(item => item.id === 'child-d')?.status, 'unreported')
  await tab.locator('.batch-subagents-toggle').click()
  await panel.locator('[data-filter="all"]').click()
  await panel.locator('.batch-subagent-row[data-subagent-key="native:' + runId + ':child-a"]').click()
  await panel.locator('.batch-subagents-detail').waitFor({ state: 'visible' })
  assert.equal(await panel.locator('.batch-subagents-draft[data-draft="result"]').isVisible(), true)
  assert.equal(await carry.isDisabled(), true)
  const remaining = 20_000 - 2 - '六条摘录都有对应的书名和页码。'.length
  await draft.fill('留'.repeat(remaining + 1))
  assert.equal(await carry.isDisabled(), true, 'the two separating newlines consume draft space')
  await draft.fill('留'.repeat(remaining))
  assert.equal(await carry.isEnabled(), true, 'exactly fitting content becomes available immediately')
  assert.equal(await fullHint.isVisible(), false)
  console.log('PASS full draft guarded in the drawer, existing text preserved, exact capacity re-enabled carry')
  await draft.fill('请保留我已经写好的主持人开场白。')
  const requestsBeforeCarry = countRequests()
  await panel.locator('.batch-subagents-draft[data-draft="result"]').click()
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await draft.inputValue(), '请保留我已经写好的主持人开场白。\n\n六条摘录都有对应的书名和页码。')
  assert.equal(await draft.evaluate(el => document.activeElement === el), true, 'focus returns to the existing draft')
  assert.equal(countRequests(), requestsBeforeCarry, 'carrying a result does not submit another request')
  assert.equal(await tab.locator('.batch-msg-streaming').count(), 0, 'carrying a result does not start another answer')
  console.log('PASS completed child result appended to existing draft, closed the panel, restored focus, and did not send')
  await tab.locator('.batch-subagents-toggle').click()
  await panel.locator('[data-filter="unreported"]').click()
  assert.equal(await panel.locator('.batch-subagent-row').count(), 1)
  assert.equal(await panel.locator('.batch-subagent-row').getAttribute('data-status'), 'unreported')
  await panel.locator('.batch-subagents-close').click()
  console.log('PASS final stream snapshots persisted with distinct success, failure and unreported outcomes')

  await page.evaluate(() => { window.__assistantActivitiesRunId = null })
  const cancelledResponse = await askInTab('再帮我整理一份给主持人的提问清单。')
  send(cancelledResponse, '我已按主题分好组，接下来会合并重复问题。')
  await tab.locator('.batch-msg-streaming .batch-answer-text').getByText('我已按主题分好组，接下来会合并重复问题。').waitFor()
  const cancelledRunId = await waitForRunId(page)
  await inject(cancelledRunId, { type: 'plan', plan: planOne })
  const cancelledPlan = tab.locator('.batch-main > .batch-plan')
  await cancelledPlan.waitFor()
  await tab.locator('.batch-stop').click()
  await page.locator('.ai-batch[data-view="tab"][data-state="input"]').waitFor()
  const cancelledTurn = tab.locator('.batch-msg-answer').last()
  await cancelledTurn.locator('.batch-plan').waitFor()
  assert.equal(await cancelledTurn.locator('.batch-plan').getAttribute('data-active'), 'false')
  assert.equal(await cancelledTurn.locator('.batch-plan-progress').innerText(), '1/3 已完成')
  await cancelledTurn.locator('.batch-plan-toggle').click()
  await draft.fill('请保留我写的前言。')
  await cancelledTurn.locator('.batch-plan-resume').click()
  const continuation = await draft.inputValue()
  assert.ok(continuation.startsWith('请保留我写的前言。'))
  assert.match(continuation, /提炼讨论要点[\s\S]*核对未决问题/)
  assert.doesNotMatch(continuation, /按主题整理摘录/)
  assert.equal(await tab.locator('.batch-msg-streaming').count(), 0)
  await shot('wide-continue', tab)
  console.log('PASS stopped plan retains its snapshot and prepares only unfinished steps without submitting')

  await page.evaluate(() => { window.__assistantActivitiesRunId = null })
  const freshResponse = await askInTab('单独整理参考书目。')
  send(freshResponse, '先确认分享时使用的版本。')
  const freshRunId = await waitForRunId(page)
  assert.equal(await tab.locator('.batch-main > .batch-plan').count(), 0)
  await inject(freshRunId, { type: 'plan', plan: { steps: [{ step: '核对版本', status: 'in_progress' }] } })
  await tab.locator('.batch-main > .batch-plan').waitFor()
  assert.equal(await tab.locator('.batch-main > .batch-plan .batch-plan-step').count(), 1)
  const longPlan = { steps: Array.from({ length: 100 }, (_, index) => ({
    step: '核对第 ' + (index + 1) + ' 条笔记', status: index < 99 ? 'completed' : 'in_progress',
  })) }
  await inject(freshRunId, { type: 'plan', plan: longPlan })
  await livePlan.locator('.batch-plan-summary-text', { hasText: '核对第 100 条笔记' }).waitFor()
  assert.equal(await livePlan.locator('.batch-plan-step').count(), 100)
  assert.equal(await livePlan.evaluate(el => {
    const body = el.querySelector('.batch-plan-body')
    const action = el.querySelector('.batch-plan-insert')
    return body.scrollHeight > body.clientHeight && action.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1
  }), true)
  await livePlan.locator('.batch-plan-toggle').click()
  assert.equal(await livePlan.locator('.batch-plan-list').isVisible(), false)
  await inject(freshRunId, { type: 'plan', plan: planOne })
  await livePlan.locator('.batch-plan-summary-text', { hasText: '提炼讨论要点' }).waitFor()
  assert.equal(await livePlan.locator('.batch-plan-list').isVisible(), false, 'collapse survives a plan refresh')
  console.log('PASS 100-step plan keeps the current step and insert action accessible, preserves collapse across revisions')
  finish(freshResponse)
  await tab.locator('.batch-msg-streaming').waitFor({ state: 'detached' })
  console.log('PASS new run starts without prior plan state')
}, [
  baseSession('a', '读书会复盘', [historyTurn]),
  baseSession('b', '下周分享'),
])

console.log(`Screenshots: ${shots}`)
