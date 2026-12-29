import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runAgentChat, runAcpAgentChat, type AgentAcpHandle, type AgentHostOps, type AgentRunResult } from '../src/core/ai/agents.ts'
import type { AcpRegistryInstance } from '../src/core/ai/acp-registry.ts'
import { acpNativeProviderInstance } from '../src/core/ai/acp-route.ts'
import type { AiChatImage } from '../src/core/ai/provider.ts'

const INSTANCE: AcpRegistryInstance = {
  id: 'image-agent', name: 'Image Agent', command: '/bin/image-agent', args: ['acp'], enabled: true,
}
const IMAGE: AiChatImage = { mime: 'image/png', dataUrl: 'data:image/png;base64,aGVsbG8=' }

function harness(image: boolean) {
  const requests: Record<string, unknown>[] = []
  const closed: number[] = []
  let spawn = 0
  const ops: AgentHostOps = {
    platform: 'win32', home: '/home/test', env: {}, join: (...parts) => parts.join('/'), exists: () => false,
    readText: () => undefined, resolveExecutable: () => undefined,
    run: async (): Promise<AgentRunResult> => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }),
    openTerminal: async () => ({ ok: false, reason: 'spawn-failed' }),
    createTempDir: () => '/tmp/qua-image-work', removeTempDir: () => {},
    resolveAcpExecutable: () => '/bin/image-agent',
    runAcp: () => { throw new Error('custom ACP must use isolated process') },
    runAcpIsolated: (_file, _args, options): AgentAcpHandle => {
      const index = spawn++
      let finish!: (result: AgentRunResult) => void
      const result = new Promise<AgentRunResult>((resolve) => { finish = resolve })
      return {
        write: (chunk: string) => {
          for (const line of chunk.split('\n')) {
            if (!line.trim()) continue
            const msg = JSON.parse(line) as Record<string, unknown>
            requests.push(msg)
            const id = msg.id
            const respond = (value: unknown): void => options.onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', id, result: value })}\n`)
            if (msg.method === 'initialize') respond({
              protocolVersion: 1,
              agentCapabilities: {
                promptCapabilities: { image },
                sessionCapabilities: { resume: {} },
              },
            })
            else if (msg.method === 'session/new') respond({ sessionId: `session-${index}`, configOptions: [] })
            else if (msg.method === 'session/resume') respond({ sessionId: 'session-0' })
            else if (msg.method === 'session/prompt') {
              options.onStdout?.(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
                sessionId: 'session-0', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
              } })}\n`)
              respond({ stopReason: 'end_turn' })
            }
          }
        },
        close: () => { closed.push(index); finish({ ok: true, code: 0, stdout: '', stderr: '' }) },
        result,
      }
    },
    ensureSessionDir: () => '/tmp/qua-native-image',
  }
  return { ops, requests, closed }
}

test('ACP images: first prompt and native continuation carry text plus raw base64 image blocks', async () => {
  const h = harness(true)
  const first = await runAcpAgentChat({
    instance: INSTANCE, model: 'default', user: 'first text', system: 'system text', context: 'context text',
    images: [IMAGE], nativeSession: { libraryId: 'lib-image' },
  }, h.ops)
  assert.equal(first.ok, true)
  assert.equal(first.ok && first.session?.status, 'created')
  const binding = first.ok ? first.session : undefined
  assert.ok(binding?.nativeId)
  const second = await runAcpAgentChat({
    instance: INSTANCE, model: 'default', user: 'ignored full prompt', images: [IMAGE],
    nativeSession: {
      libraryId: 'lib-image',
      previous: {
        provider: 'acp', providerInstance: acpNativeProviderInstance(INSTANCE)!, libraryId: 'lib-image',
        cwd: '/tmp/qua-native-image', nativeId: binding!.nativeId!, updatedAt: 1,
      },
      resumePrompt: { user: 'follow-up text' },
    },
  }, h.ops)
  assert.equal(second.ok, true)
  const prompts = h.requests.filter((request) => request.method === 'session/prompt')
    .map((request) => (request.params as { prompt: Record<string, unknown>[] }).prompt)
  assert.equal(prompts.length, 2)
  assert.match(String(prompts[0]![0]!.text), /system text[\s\S]*first text[\s\S]*context text/)
  assert.equal(prompts[1]![0]!.text, 'follow-up text')
  assert.deepEqual(prompts.map((prompt) => prompt[1]), [
    { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' },
    { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' },
  ])
  assert.equal(JSON.stringify(h.requests).includes(IMAGE.dataUrl), false)
  assert.equal(h.closed.length, 2)
})

test('ACP images: undeclared image support rejects after initialize without creating or prompting a session', async () => {
  const h = harness(false)
  const result = await runAcpAgentChat({ instance: INSTANCE, model: 'default', user: 'with image', images: [IMAGE] }, h.ops)
  assert.deepEqual(result, { ok: false, reason: 'images-unsupported' })
  assert.deepEqual(h.requests.map((request) => request.method), ['initialize'])
  assert.equal(JSON.stringify(h.requests).includes(IMAGE.dataUrl), false)
  assert.deepEqual(h.closed, [0])
})

test('non-ACP built-in CLI rejects images explicitly before running a process', async () => {
  const h = harness(true)
  let cliRuns = 0
  const ops: AgentHostOps = { ...h.ops, resolveExecutable: () => '/bin/codex', run: async () => {
    cliRuns += 1
    return { ok: true, code: 0, stdout: 'ignored', stderr: '' }
  } }
  const result = await runAgentChat({ agent: 'codex', model: 'default', user: 'with image', images: [IMAGE] }, ops)
  assert.deepEqual(result, { ok: false, reason: 'images-unsupported' })
  assert.equal(cliRuns, 0)
})
