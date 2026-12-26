/** 插件包检查：纯判据、目录入口与 `qua plugin check` 同源；不启 App、不读库。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPluginPackage, type PluginCheckFile } from '../src/core/plugin/manifest.ts'
import { checkPluginDir } from '../electron/plugin-check.ts'
import { runQuaCli } from '../electron/mcp-cli.ts'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const SAMPLE = join(ROOT, 'examples/plugins/plugin-sample')
const manifest = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ api: 1, id: 'demo', name: '示例', version: '1.0.0', ...over })

test('包检查：清单、脚本、声明文件与文件限制走同一份判据', () => {
  const good: PluginCheckFile[] = [
    { path: 'plugin.json', size: manifest().length, text: manifest({ panels: [{ id: 'p', title: 'P', file: 'p.html' }] }) },
    { path: 'index.js', size: 8, text: 'qua.toast' },
    { path: 'p.html', size: 7 },
  ]
  assert.equal(checkPluginPackage(good).ok, true)

  const missing = checkPluginPackage(good.filter((f) => f.path !== 'p.html'))
  assert.equal(missing.ok, false)
  assert.ok(missing.issues.includes('file-missing'))
  assert.deepEqual(missing.missingFiles, ['p.html'])

  const badName = checkPluginPackage([...good, { path: 'a b.js', size: 1 }])
  assert.ok(badName.issues.includes('file-name'))

  const tooBig = checkPluginPackage([{ path: 'plugin.json', size: 30 * 1024 * 1024 + 1, text: manifest() }])
  assert.ok(tooBig.issues.includes('too-large'))
})

test('目录检查：示例插件通过；坏包报出具体问题且不改动目录', async () => {
  assert.equal((await checkPluginDir(SAMPLE)).ok, true)
  const dir = await mkdtemp(join(tmpdir(), 'qua-plugin-check-'))
  try {
    await mkdir(join(dir, 'demo'), { recursive: true })
    const at = join(dir, 'demo')
    await writeFile(join(at, 'plugin.json'), manifest({ panels: [{ id: 'p', title: 'P', file: 'missing.html' }] }))
    await writeFile(join(at, 'index.js'), 'import x from "y"')
    const r = await checkPluginDir(at)
    assert.equal(r.ok, false)
    assert.ok(r.issues.includes('js-import'))
    assert.deepEqual(r.missingFiles, ['missing.html'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('qua plugin check：人类输出与 --json；退出码按通过/问题分', async () => {
  const run = async (args: string[]): Promise<{ code: number; out: string; err: string }> => {
    let out = ''
    let err = ''
    const code = await runQuaCli(args, { stdout: (t) => { out += t }, stderr: (t) => { err += t } })
    return { code, out, err }
  }
  const ok = await run(['plugin', 'check', SAMPLE])
  assert.equal(ok.code, 0, ok.err)
  assert.match(ok.out, /plugin check: ok \(plugin-sample /)

  const asJson = await run(['plugin', 'check', SAMPLE, '--json'])
  assert.equal(asJson.code, 0)
  const parsed: unknown = JSON.parse(asJson.out)
  assert.ok(parsed && typeof parsed === 'object' && 'ok' in parsed)
  assert.equal(parsed.ok, true)

  const dir = await mkdtemp(join(tmpdir(), 'qua-plugin-cli-'))
  try {
    await writeFile(join(dir, 'plugin.json'), manifest())
    await writeFile(join(dir, 'index.js'), '{')
    const bad = await run(['plugin', 'check', dir])
    assert.equal(bad.code, 1)
    assert.match(bad.out, /js-syntax/)
    const badJson = await run(['plugin', 'check', dir, '--json'])
    assert.equal(badJson.code, 1)
    const badBody: unknown = JSON.parse(badJson.out)
    assert.ok(badBody && typeof badBody === 'object' && 'issues' in badBody && Array.isArray(badBody.issues))
    assert.ok(badBody.issues.includes('js-syntax'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
