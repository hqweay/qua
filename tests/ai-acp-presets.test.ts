import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACP_NATIVE_PRESETS,
  ACP_REGISTRY_MAX_ARGS,
  ACP_REGISTRY_MAX_INSTANCES,
} from '../src/core/ai/acp-registry.ts'

test('ACP native presets have unique keys and executable argv without shell parsing', () => {
  const keys = ACP_NATIVE_PRESETS.map((preset) => preset.key)
  assert.equal(new Set(keys).size, keys.length)
  assert.ok(keys.length <= ACP_REGISTRY_MAX_INSTANCES)
  for (const preset of ACP_NATIVE_PRESETS) {
    assert.match(preset.key, /^[A-Za-z0-9_-]+$/)
    assert.ok(preset.name.trim())
    assert.ok(preset.command.trim())
    assert.ok(preset.args.length <= ACP_REGISTRY_MAX_ARGS)
    assert.ok(preset.args.every((arg) => arg.length > 0 && !/[\u0000-\u001f\u007f]/.test(arg)))
  }
})

test('ACP native presets use the verified executable and argument tokens', () => {
  const byKey = Object.fromEntries(ACP_NATIVE_PRESETS.map((preset) => [preset.key, preset]))
  const expected: Record<string, { command: string; args: readonly string[] }> = {
    opencode: { command: 'opencode', args: ['acp'] },
    gemini: { command: 'gemini', args: ['--acp'] },
    qwen: { command: 'qwen', args: ['--acp'] },
    copilot: { command: 'copilot', args: ['--acp', '--stdio'] },
    kimi: { command: 'kimi', args: ['acp'] },
    kiro: { command: 'kiro-cli', args: ['acp', '--agent-engine', 'v3'] },
    antigravity: { command: 'agy', args: ['acp'] },
    fx: { command: 'fx', args: ['acp'] },
    cursor: { command: 'cursor-agent', args: ['acp'] },
    goose: { command: 'goose', args: ['acp'] },
    hermes: { command: 'hermes', args: ['acp'] },
    augment: { command: 'auggie', args: ['--acp'] },
    droid: { command: 'droid', args: ['exec', '--output-format', 'acp'] },
    kilo: { command: 'kilo', args: ['acp'] },
    mimo: { command: 'mimo', args: ['acp'] },
    minimax: { command: 'mcode', args: ['acp'] },
    muse: { command: 'muse', args: ['acp'] },
    'grok-cli': { command: 'grok', args: ['agent', 'stdio'] },
    prime: { command: 'prime-agent', args: ['--mode', 'acp'] },
    ante: { command: 'ante', args: ['acp'] },
    autohand: { command: 'autohand', args: ['--acp'] },
    cline: { command: 'cline', args: ['--acp'] },
    codebuddy: { command: 'codebuddy', args: ['--acp'] },
    devin: { command: 'devin', args: ['acp'] },
    'mistral-vibe': { command: 'vibe-acp', args: [] },
    qoder: { command: 'qoder', args: ['--acp'] },
    'trae-cli': { command: 'traecli', args: ['acp', 'serve'] },
    crush: { command: 'crush', args: ['acp'] },
    reasonix: { command: 'reasonix', args: ['acp'] },
    'command-code': { command: 'command-code', args: ['acp'] },
    'zcode-bridge': { command: 'zcode-acp-server', args: [] },
    rovo: { command: 'rovo', args: ['acp'] },
    openclaw: { command: 'openclaw', args: ['acp'] },
    'amp-bridge': { command: 'amp-acp', args: [] },
  }
  assert.deepEqual(Object.keys(byKey).sort(), Object.keys(expected).sort())
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(byKey[key]?.command, value.command, key)
    assert.deepEqual(byKey[key]?.args, value.args, key)
  }
  assert.equal(byKey.openclaw?.tools, 'none')
  assert.equal(byKey['zcode-bridge']?.name, 'ZCode')
  assert.equal(byKey['zcode-bridge']?.tools, 'none')
  assert.equal(byKey.rovo?.tools, 'none')
  assert.equal(byKey['amp-bridge']?.name, 'Amp')
  assert.equal(byKey['amp-bridge']?.tools, 'none')
  assert.deepEqual(
    ACP_NATIVE_PRESETS.filter((preset) => preset.bridgeSource).map((preset) => [preset.key, preset.bridgeSource]).sort(),
    [
      ['amp-bridge', 'https://github.com/tao12345666333/amp-acp'],
      ['zcode-bridge', 'https://github.com/william0wang/zcode-acp'],
    ],
  )
})

test('preview and unverified ACP entry points are labeled experimental', () => {
  const experimental = ACP_NATIVE_PRESETS.filter((preset) => preset.experimental).map((preset) => preset.key).sort()
  assert.deepEqual(experimental, ['copilot', 'muse', 'rovo', 'zcode-bridge'])
  assert.ok(ACP_NATIVE_PRESETS.every((preset) => preset.desc === undefined || typeof preset.desc === 'string'))
})
