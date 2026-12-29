import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acpReasoningConfigOption } from '../src/core/ai/acp.ts'
import { acpReasoningConfig, applyAcpSessionCapabilities, emptyAcpCapabilities, sanitizeAcpCapabilities } from '../src/core/ai/acp-registry.ts'
import { runAcpConversation, type AcpChatRunOptions } from '../src/core/ai/acp-chat.ts'
import type { AcpConversationInput } from '../src/core/ai/acp-chat.ts'

const reasoningOptions = [
  { id: 'model', type: 'select', options: [{ value: 'high' }] },
  { id: 'reasoning_effort', type: 'select', options: [{ value: 'low' }, { groupId: 'advanced', options: [{ value: 'xhigh' }, { value: 'made-up' }] }] },
]

test('ACP effort only matches declared semantic selects and keeps original supported value', () => {
  assert.deepEqual(acpReasoningConfigOption(reasoningOptions, 'xhigh'), { configId: 'reasoning_effort', value: 'xhigh' })
  assert.equal(acpReasoningConfigOption([{ id: 'model', type: 'select', options: [{ value: 'high' }] }], 'high'), null)
  assert.deepEqual(acpReasoningConfigOption([{ id: 'effort', type: 'select', options: [{ value: 'custom' }] }], 'custom'), { configId: 'effort', value: 'custom' })
  assert.equal(acpReasoningConfigOption([{ id: 'reason-to-exit', type: 'select', options: [{ value: 'high' }] }], 'high'), null)
  assert.equal(acpReasoningConfigOption([{ id: 'reasoningEffort', category: 'mode', type: 'select', options: [{ value: 'high' }] }], 'high'), null)
  assert.deepEqual(acpReasoningConfig([{ id: 'thoughtLevel', type: 'select', options: [{ value: 'medium' }] }]), {
    configId: 'thoughtLevel', values: ['medium'],
  })
})

test('ACP capabilities expose only supported levels from semantic grouped selects and sanitize them', () => {
  const caps = applyAcpSessionCapabilities(emptyAcpCapabilities(), {
    configOptions: [
      { id: 'model', type: 'select', options: [{ value: 'high' }] },
      { id: 'thought_level', type: 'select', options: [{ value: 'off' }, { groupId: 'more', options: [{ value: 'max' }, { value: 'custom' }] }] },
    ],
  })
  assert.deepEqual(caps.reasoningLevels, ['off', 'max'])
  assert.deepEqual(acpReasoningConfig([
    { id: 'effort', type: 'select', options: [{ value: 'custom' }] },
    { id: 'reasoning_effort', type: 'select', options: [{ value: 'high' }] },
  ]), { configId: 'effort', values: ['custom'] })
  assert.deepEqual(sanitizeAcpCapabilities({ reasoningLevels: ['low', 'bogus', 'high', 'low'] }).reasoningLevels, ['low', 'high'])
  assert.equal(sanitizeAcpCapabilities({ reasoningLevels: ['bogus'] }).reasoningLevels, undefined)
})

function chat(options: unknown[], rejectEffort = false): { input: AcpConversationInput; requests: Record<string, unknown>[] } {
  const requests: Record<string, unknown>[] = []
  const input: AcpConversationInput = {
    runAcp: (_file: string, _args: readonly string[], runOptions: AcpChatRunOptions) => {
      let resolveResult!: (value: { ok: boolean; code: number | null; stdout: string; stderr: string }) => void
      const result = new Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string }>((resolve) => { resolveResult = resolve })
      return {
        result,
        close: () => resolveResult({ ok: true, code: 0, stdout: '', stderr: '' }),
        write: (line: string) => {
          const request = JSON.parse(line) as Record<string, unknown>
          requests.push(request)
          const method = request.method
          let reply: Record<string, unknown>
          if (method === 'session/set_config_option' && rejectEffort) reply = { error: { code: -32602, message: 'unsupported effort' } }
          else if (method === 'initialize') reply = { result: { protocolVersion: 1 } }
          else if (method === 'session/new') reply = { result: { sessionId: 's', configOptions: options } }
          else if (method === 'session/prompt') reply = { result: { stopReason: 'end_turn' } }
          else reply = { result: {} }
          runOptions.onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply })}\n`)
        },
      }
    },
    file: 'fake-acp', args: [], provider: 'acp', home: '/tmp', prompt: 'hello', modelValue: null,
    reasoningVariant: 'high', mcpServers: [], timeoutMs: 1000, classifyFailure: () => 'network',
  }
  return { input, requests }
}

test('generic ACP fails before prompt when selected effort was not declared', async () => {
  const h = chat([{ id: 'model', type: 'select', options: [{ value: 'high' }] }])
  const result = await runAcpConversation(h.input)
  assert.equal(result.result.ok, false)
  assert.equal(result.failure, 'reasoning-rejected')
  assert.equal(h.requests.some((request) => request.method === 'session/prompt'), false)
})

test('generic ACP reports a rejected declared effort instead of sending prompt', async () => {
  const h = chat([{ id: 'effort', type: 'select', options: [{ value: 'high' }] }], true)
  const result = await runAcpConversation(h.input)
  assert.equal(result.failure, 'reasoning-rejected')
  assert.equal(h.requests.filter((request) => request.method === 'session/set_config_option').length, 1)
  assert.equal(h.requests.some((request) => request.method === 'session/prompt'), false)
})
