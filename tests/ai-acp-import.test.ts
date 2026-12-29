import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAcpLaunchJson } from '../src/core/ai/acp-import.ts'

test('ACP launch import preserves command paths with spaces and argument spelling', () => {
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({
    command: 'C:\\Program Files\\Acme Agent\\agent.exe',
    args: ['--acp', 'two words', '--flag=value'],
  })), {
    ok: true,
    name: 'agent.exe',
    command: 'C:\\Program Files\\Acme Agent\\agent.exe',
    args: ['--acp', 'two words', '--flag=value'],
  })
})

test('ACP launch import accepts one Zed custom server and an empty env', () => {
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({
    agent_servers: {
      'My Agent': { type: 'custom', command: 'C:\\Tools\\My Agent\\agent.exe', args: ['acp'], env: {} },
    },
  })), {
    ok: true,
    name: 'My Agent',
    command: 'C:\\Tools\\My Agent\\agent.exe',
    args: ['acp'],
  })
})

test('ACP launch import rejects lossy arguments, trailing injection, oversized and extra data', () => {
  assert.deepEqual(parseAcpLaunchJson('{"command":"agent","args":["acp "]}'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson('{"command":"agent"} trailing'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson('{"command":"agent","name":""}'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson('{"command":"agent","args":null}'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson('{"command":"agent/"}'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson('{"command":"agent","args":["acp","--flag"],"extra":"ignored"}'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson(`${JSON.stringify({ command: 'agent' })} ${' '.repeat(32 * 1024)}`), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: '命', args: ['x'.repeat(20000)] })), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent', env: { EMPTY: '' } })), { ok: false, reason: 'sensitive' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent', apiKey: 'never echo me' })), { ok: false, reason: 'sensitive' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent', args: ['--token', 'secret-value'] })), { ok: false, reason: 'sensitive' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent', args: ['Authorization: Bearer secret-value'] })), { ok: false, reason: 'sensitive' })
})

test('ACP launch import will not copy common secrets nested in paths, headers, flags or query values', () => {
  for (const value of ['--api-key=placeholder', '--token placeholder', 'https://user:pass@example.invalid', 'url?access_token=placeholder', 'Authorization: placeholder']) {
    assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent', args: ['acp', value] })), { ok: false, reason: 'sensitive' })
  }
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent --api-key=placeholder' })), { ok: false, reason: 'sensitive' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ command: 'agent', args: Array(33).fill('arg') })), { ok: false, reason: 'invalid' })
})

test('ACP launch import rejects multiple or malformed Zed entries without echoing content', () => {
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ agent_servers: { One: { command: 'a' }, Two: { command: 'b' } } })), { ok: false, reason: 'multiple' })
  assert.deepEqual(parseAcpLaunchJson(JSON.stringify({ agent_servers: { One: { type: 'shell', command: 'a' } } })), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAcpLaunchJson('{"command":"secret-value"'), { ok: false, reason: 'invalid' })
})
