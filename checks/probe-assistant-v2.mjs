// Requires fresh build:test and build:electron. Only this Node file is run as a local ACP agent.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const sessionId = 'qua-notes-v2'
const draft = '整理出的行动项如下。\n\n| 事项 | 负责人 |\n| --- | --- |\n| 邀约访谈 | 待定 |\n'
const revised = draft.replace('待定', '小林') + '| 汇总问卷 | 小夏 |\n'
const checkTitle = '核对两项任务的负责人'
const followUp = '继续上一轮，一共有几位负责人？'
const nativePlan = { type: 'command', name: 'plan', description: '按负责人整理后续安排', input: { type: 'text', hint: '会议主题' } }
const plan = done => ({
  sessionUpdate: 'plan_update',
  plan: {
    type: 'items', planId: 'research',
    entries: [
      { content: '提取会议行动项', priority: 'high', status: 'completed' },
      { content: '核对负责人', priority: 'medium', status: done ? 'completed' : 'in_progress' },
    ],
  },
})

async function agent() {
  const send = body => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
  const update = update => send({ method: 'session/update', params: { sessionId, update } })
  let resumed = false
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params, result } = JSON.parse(line)
    const reply = result => send({ id, result })
    if (method === 'initialize') {
      assert.equal(params.protocolVersion, 2)
      assert.ok(params.capabilities && params.info && !params.clientInfo)
      reply({ protocolVersion: 2, info: { name: 'Notes fixture', version: '2.0' }, capabilities: { session: {} } })
    } else if (method === 'session/new' || method === 'session/resume') {
      assert.deepEqual(params.mcpServers ?? [], [])
      resumed = method === 'session/resume'
      if (resumed) assert.equal(params.sessionId, sessionId)
      reply({ sessionId, configOptions: [], availableCommands: resumed ? [nativePlan] : [] })
      update({ sessionUpdate: 'state_update', state: 'idle' })
    } else if (method === 'session/prompt') {
      const user = resumed ? 'user-2' : 'user-1'
      reply({ messageId: user })
      update({ sessionUpdate: 'user_message', messageId: user, content: [{ type: 'text', text: 'not an assistant reply' }] })
      update({ sessionUpdate: 'state_update', state: 'running' })
      if (resumed) {
        assert.equal(params.prompt[0].text, '/plan ' + followUp)
        assert.ok(params.prompt.length > 1, 'the fallback system instruction must follow the command in a separate block')
        update({ sessionUpdate: 'available_commands_update', availableCommands: [] })
        update({ sessionUpdate: 'agent_message', messageId: 'second', content: [{ type: 'text', text: '已接着上轮继续，负责人共两位。' }] })
        update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
        continue
      }
      update({ sessionUpdate: 'available_commands_update', availableCommands: [nativePlan] })
      update(plan(false))
      update({ sessionUpdate: 'agent_message_chunk', messageId: 'first', content: { type: 'text', text: draft } })
      update({ sessionUpdate: 'state_update', state: 'requires_action' })
      send({ id: 'approve-names', method: 'session/request_permission', params: {
        sessionId, title: checkTitle, options: [
          { optionId: 'permanent', kind: 'allow_always', name: 'Always' },
          { optionId: 'deny', kind: 'reject_once', name: 'No' },
          { optionId: 'approve-once', kind: 'allow_once', name: 'Yes' },
        ],
      } })
    } else if (id === 'approve-names') {
      assert.deepEqual(result?.outcome, { outcome: 'selected', optionId: 'approve-once' })
      update({ sessionUpdate: 'state_update', state: 'running' })
      update({ sessionUpdate: 'agent_message', messageId: 'first', content: [{ type: 'text', text: revised }] })
      update(plan(true))
      update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    } else if (id !== undefined) {
      send({ id, error: { code: -32601, message: 'Method not found' } })
    }
  }
}

async function run() {
  const { withStreamingAssistant } = await import('./assistant-stream-fixture.mjs')
  const { acpConfigId } = await import('../src/core/ai/acp-route.ts')
  const instance = {
    id: 'notes-fixture', name: '调研助手', command: process.execPath,
    args: [fileURLToPath(import.meta.url), '--local-v2'], enabled: true, tools: 'none',
  }
  const selection = { id: 'notes-session', selectedAgent: 'acp:' + instance.id, selectedModel: acpConfigId(instance.id) + ':default' }
  await withStreamingAssistant(async ({ page, card, selector, input, live, shot }) => {
    const ready = page.locator(selector + '[data-state="input"]')
    const submitted = async text => {
      await input.fill(text)
      await input.press('Enter')
    }
    const expectVisible = async locator => {
      try { await locator.waitFor() }
      catch (error) {
        console.error((await card.innerText()).slice(-580))
        throw error
      }
    }
    await page.evaluate(selector => {
      globalThis.__commandEvents = []
      globalThis.__eventOrder = []
      globalThis.__stopCommandProbe = window.qua.onAiStream(({ event }) => {
        globalThis.__eventOrder.push([event.type, document.querySelector(selector)?.dataset.state])
        if (event.type === 'acp-commands') globalThis.__commandEvents.push([event.type, event.commands.map(item => item.name)])
        if (event.type === 'plan') globalThis.__commandEvents.push([event.type, event.plan?.steps.map(step => step.status)])
      })
    }, selector)
    await submitted('将访谈安排整理成表格，核对负责人。')
    const allow = card.locator('.batch-question-panel .batch-question-option-label').getByText('仅允许这一次', { exact: true })
    await expectVisible(page.locator(live + ' tbody tr').getByText('待定'))
    await expectVisible(allow)
    assert.equal(await page.locator(live + ' tbody tr').count(), 1)
    assert.match(await card.locator('.batch-question-panel').innerText(), new RegExp(checkTitle))
    const progress = card.locator('.batch-plan-progress')
    const toggle = card.locator('.batch-plan-toggle')
    await expectVisible(progress)
    await expectVisible(card.locator('.batch-work[data-phase="question"]'))
    assert.equal(await card.getByText('等待你的回答…', { exact: true }).count(), 1)
    assert.equal(await progress.innerText(), '1/2 已完成')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.match(await card.locator('.batch-plan-summary').innerText(), /核对负责人/)
    assert.equal(await card.locator('.batch-model-name').innerText(), '默认模型')
    const bounds = await progress.boundingBox()
    assert.ok(bounds && bounds.y + bounds.height < (await allow.boundingBox()).y)
    await shot('v2-plan-and-permission')
    console.log('PASS ACP v2 accepted prompt kept generating; plan, first table row and inline single-use approval visible')
    await toggle.click()
    await expectVisible(card.locator('.batch-plan-step').last())
    assert.equal(await allow.isVisible(), true)
    await toggle.click()
    await allow.click()
    const answer = ready.locator('.batch-msg-answer').last()
    await expectVisible(answer.locator('tbody tr').getByText('小夏'))
    assert.equal(await answer.locator('table').count(), 1)
    assert.equal(await answer.locator('tbody tr').count(), 2)
    assert.match(await answer.innerText(), /小林/)
    assert.doesNotMatch(await answer.innerText(), /待定|not an assistant reply/)
    const snapshots = await page.evaluate(() => globalThis.__commandEvents)
    console.log('Plan and command IPC', JSON.stringify(snapshots))
    const order = await page.evaluate(() => globalThis.__eventOrder)
    console.log('IPC event order', JSON.stringify(order))
    assert.ok(order.every(([, state]) => state === 'generating'), 'all deltas must arrive before the renderer finalizes the run')
    assert.deepEqual(snapshots, [
      ['acp-commands', ['plan']],
      ['plan', ['completed', 'in_progress']],
      ['plan', ['completed', 'completed']],
    ])
    assert.equal(await answer.locator('.batch-plan-progress').innerText(), '2/2 已完成')
    await shot('v2-completed-table')
    console.log('PASS ACP v2 upsert replaced the first cell and added the second row without a duplicate answer')
    await input.fill('/plan')
    const items = page.locator('.assistant-completion-item--skill')
    const native = items.filter({ hasText: '当前助手' }).filter({ hasText: '按负责人整理后续安排' })
    await expectVisible(native)
    assert.ok(await items.count() >= 2, 'native and notebook plan commands must both be available')
    const firstRows = await items.evaluateAll(elements => elements.slice(0, 2).map(item => item.querySelector('.assistant-completion-label')?.textContent))
    assert.deepEqual(firstRows, ['plan', '/plan'])
    await shot('v2-native-commands', page.locator('.assistant-completion'))
    await native.click()
    assert.equal(await input.inputValue(), '/acp:plan ')
    assert.equal(await ready.isVisible(), true, 'choosing a command must not submit the prompt')
    await input.press('End')
    await page.keyboard.insertText(followUp)
    await input.press('Enter')
    await expectVisible(ready.locator('.batch-msg-answer').last().getByText('已接着上轮继续，负责人共两位。'))
    assert.equal(await ready.locator('.batch-msg-answer table').count(), 1)
    await shot('v2-resumed-session')
    console.log('PASS ACP v2 resumed the original native session in the note assistant; no replay duplicated')
    await input.fill('/pla')
    await expectVisible(items.first())
    assert.equal(await native.count(), 0, 'an empty snapshot must clear the provider command without removing the built-in skill')
    await input.press('Escape')
    await submitted('/acp:plan 保留草稿')
    await expectVisible(card.getByText('当前会话没有这条助手命令。', { exact: false }))
    assert.equal(await input.inputValue(), '/acp:plan 保留草稿')
    await shot('v2-command-withdrawn')
    const last = await page.evaluate(() => {
      globalThis.__stopCommandProbe()
      return globalThis.__commandEvents.at(-1)
    })
    assert.deepEqual(last, ['acp-commands', []])
    console.log('PASS native and notebook /plan coexisted, selected wire command came first, removal blocked sending and preserved the draft')
  }, [selection], { enabled: false }, { acpInstances: [instance], acpSelectedId: instance.id })
}

if (process.argv.includes('--local-v2')) await agent()
else await run()
