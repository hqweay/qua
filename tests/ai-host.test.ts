import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAgentSpawnSpec, hiddenSpawnOptions } from '../electron/ai/agents.ts'

test('CLI 非登录子进程：原生 exe/js 可启动，Windows 包装脚本不进 cmd/PowerShell、不分离、隐藏窗口', () => {
  const env: Record<string, string | undefined> = { ComSpec: 'C:/Windows/System32/cmd.exe' }
  for (const file of ['C:/tools/codex.exe', 'C:/tools/dsh.js']) {
    const spec = buildAgentSpawnSpec(file, ['--version'], env, 'win32')
    assert.equal('error' in spec, false, file)
    if ('error' in spec) continue
    assert.ok(spec.argv.length > 0, file)
  }
  for (const file of ['C:/tools/opencode.cmd', 'C:/tools/opencode.bat', 'C:/tools/claude.ps1']) {
    assert.deepEqual(buildAgentSpawnSpec(file, ['--version'], env, 'win32'), { error: 'spawn' }, `${file} 必须由 resolveExecutable 解包后再启动`)
  }

  const noInput = hiddenSpawnOptions({ PATH: 'C:/bin' }, false)
  assert.equal(noInput.windowsHide, true)
  assert.equal(noInput.detached, false)
  assert.equal(noInput.shell, false)
  assert.deepEqual(noInput.stdio, ['ignore', 'pipe', 'pipe'])
  const withInput = hiddenSpawnOptions({ PATH: 'C:/bin' }, true)
  assert.deepEqual(withInput.stdio, ['pipe', 'pipe', 'pipe'])
})
