/* A local JSONL emitter exercises the real agent process, MCP and preload without a CLI account. */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

async function emitFixture() {
  assert.ok(process.argv.includes('--json') && process.argv.includes('read-only'))
  let prompt = ''
  for await (const part of process.stdin) prompt += part.toString()
  const emit = value => console.log(JSON.stringify(value))
  emit({ type: 'thread.started', thread_id: 'fixture-root' })
  const endpoint = process.argv.find(arg => arg.startsWith('mcp_servers.qua.url='))?.split('=').slice(1).join('=')
  const token = process.env.QUA_API_TOKEN
  let planResult = 'no-local-endpoint'
  if (endpoint && token) {
    const url = new URL(endpoint)
    assert.equal(url.protocol, 'http:')
    assert.equal(url.hostname, '127.0.0.1')
    const endpointPort = Number(url.port)
    assert.ok(Number.isInteger(endpointPort) && endpointPort > 0 && endpointPort <= 65535, 'MCP endpoint must contain a real bound port')
    const rpc = async (method, params) => {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      assert.equal(response.status, 200)
      return (await response.json()).result
    }
    const tools = (await rpc('tools/list', {})).tools
    const available = tools.some(tool => tool.name === 'qua_update_plan')
    if (available && prompt.includes('interactive-parent')) {
      const update = await rpc('tools/call', {
        name: 'qua_update_plan', arguments: { steps: [{ step: '核对引用', status: 'in_progress' }] },
      })
      assert.ok(!update.isError)
      assert.equal(update.structuredContent?.ok, true)
      planResult = `plan-delivered:${endpointPort}`
    } else {
      planResult = available ? 'unexpected-plan-tool' : 'plan-hidden'
    }
  }
  emit({ type: 'item.completed', item: {
    id: 'spawn', type: 'collab_tool_call', tool: 'spawn_agent', status: 'completed',
    receiver_thread_ids: ['fixture-child'], prompt: '核对页码',
  } })
  emit({ type: 'item.updated', thread_id: 'fixture-child', item: {
    id: 'todo', type: 'todo_list', items: [{ text: '逐项校对', completed: true }],
  } })
  emit({ type: 'item.completed', thread_id: 'fixture-child', item: {
    id: 'child-message', type: 'agent_message', text: '出处已核实',
  } })
  emit({ type: 'turn.completed', thread_id: 'fixture-child' })
  emit({ type: 'item.completed', item: { type: 'agent_message', id: 'answer', text: planResult } })
  emit({ type: 'turn.completed', thread_id: 'fixture-root' })
}

async function probe() {
  const { withStreamingAssistant } = await import('./assistant-stream-fixture.mjs')
  await withStreamingAssistant(async ({ page }) => {
    const command = fileURLToPath(import.meta.url)
    const run = options => page.evaluate(async ({ command, options }) => {
      const stream = []
      const stop = window.qua.onAiStream(({ runId, event }) => {
        if (runId === options.runId) stream.push(event)
      })
      try {
        const result = await window.qua.aiChat({
          configId: '7'.padStart(32, '0'), baseUrl: '', model: 'fixture',
          agent: 'codex', command, mcpScope: 'read', user: options.runId,
          stream: true, assistantSessionId: 'a', ...options,
        })
        return { ok: result.ok, reason: result.reason, answer: result.text, stream }
      } finally {
        stop()
      }
    }, { command, options })
    const parent = await run({ runId: 'interactive-parent' })
    assert.ok(parent.ok, parent.reason)
    const api = await page.evaluate(async () => {
      const info = await window.qua.apiInfo()
      return { port: info.port, running: info.running }
    })
    assert.equal(api.running, true, 'fixture API must report its active listener')
    assert.ok(Number.isInteger(api.port) && api.port > 0 && api.port <= 65535, 'fixture API must report its real bound port')
    assert.ok(parent.stream.some(item => item.type === 'subagent' && item.id === 'fixture-child' && item.status === 'completed'))
    assert.ok(parent.stream.some(item => item.type === 'subagent' && item.plan?.steps[0]?.status === 'completed'))
    assert.equal(parent.stream.filter(item => item.type === 'text').map(item => item.delta).join(''), parent.answer)
    console.log('PASS local Codex JSONL through hidden Electron host and preload, child plan and result isolated')
    const deliveredPort = /^plan-delivered:(\d+)$/.exec(parent.answer)?.[1]
    assert.ok(deliveredPort, 'the parent must successfully call qua_update_plan')
    assert.equal(Number(deliveredPort), api.port, 'Codex MCP URL must match the API settings listener port')
    assert.deepEqual(parent.stream.filter(event => event.type === 'plan'), [
      { type: 'plan', plan: { steps: [{ step: '核对引用', status: 'in_progress' }] } },
    ])
    const child = await run({ runId: 'child', assistantSessionId: 'b', parentSessionId: 'a', parentTaskId: 'child' })
    const background = await run({ runId: 'background', stream: false })
    assert.equal(child.answer, 'plan-hidden')
    assert.equal(background.answer, 'plan-hidden')
    assert.ok(!child.stream.some(event => event.type === 'plan'))
    assert.equal(background.stream.length, 0)
    console.log(`PASS active parent MCP plan arrived on bound port ${api.port}; nested and non-streamed callers cannot see it`)
  })
}

if (process.argv[2] === 'exec') await emitFixture()
else await probe()
