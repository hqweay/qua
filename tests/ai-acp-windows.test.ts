import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  buildAgentSpawnSpec,
  hiddenSpawnOptions,
  resolveAcpExecutable,
} from '../electron/ai/agents.ts'

test('ACP Windows npx.cmd resolves Node CLI script and keeps configured args in order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua acp npx '))
  try {
    const shim = join(root, 'npx.cmd')
    const cli = join(root, 'node_modules', 'npm', 'bin', 'npx-cli.js')
    await mkdir(dirname(cli), { recursive: true })
    await writeFile(join(root, 'node.exe'), '')
    await writeFile(cli, '')
    await writeFile(shim, [
      'SET "NODE_EXE=%~dp0\\node.exe"',
      'SET "NPX_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npx-cli.js"',
      '"%NODE_EXE%" "%NPX_CLI_JS%" %*',
    ].join('\r\n'))

    const resolved = resolveAcpExecutable(shim, { PATH: '' }, 'win32')
    assert.equal(resolved, cli)
    const args = ['--offline', '@acme/agent-acp@latest', '--acp']
    const spec = buildAgentSpawnSpec(resolved!, args, {}, 'win32')
    assert.ok(!('error' in spec))
    assert.equal(spec.exe, process.execPath)
    assert.deepEqual(spec.argv, [cli, ...args])
    assert.equal(spec.argv.includes('--yes'), false)
    assert.equal(hiddenSpawnOptions({}, true).shell, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ACP Windows $basedir package shim resolves script under a path containing spaces', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua acp package '))
  try {
    const shim = join(root, 'agent.cmd')
    const script = join(root, 'node_modules', '@acme', 'agent-acp', 'bin', 'agent.js')
    await mkdir(dirname(script), { recursive: true })
    await writeFile(script, '')
    await writeFile(shim, '"$basedir\\node_modules\\@acme\\agent-acp\\bin\\agent.js" %*')

    const resolved = resolveAcpExecutable(shim, { PATH: '' }, 'win32')
    assert.equal(resolved, script)
    const spec = buildAgentSpawnSpec(resolved!, ['--acp', '--stdio'], {}, 'win32')
    assert.ok(!('error' in spec))
    assert.deepEqual(spec.argv, [script, '--acp', '--stdio'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ACP Windows PSScriptRoot wrapper unwraps scripts, unresolved command wrappers fail closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua acp powershell '))
  try {
    const shim = join(root, 'agent.ps1')
    const script = join(root, 'bin', 'agent.cjs')
    const unresolved = join(root, 'unknown.cmd')
    await mkdir(dirname(script), { recursive: true })
    await writeFile(script, '')
    await writeFile(shim, '& "$PSScriptRoot/bin/agent.cjs" $args')
    await writeFile(unresolved, 'echo wrapper with no direct executable')

    const resolved = resolveAcpExecutable(shim, { PATH: '' }, 'win32')
    assert.equal(resolved, script)
    const spec = buildAgentSpawnSpec(resolved!, ['--transport', 'stdio', 'acp'], {}, 'win32')
    assert.ok(!('error' in spec))
    assert.deepEqual(spec.argv, [script, '--transport', 'stdio', 'acp'])
    assert.equal(resolveAcpExecutable(unresolved, { PATH: '' }, 'win32'), undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
