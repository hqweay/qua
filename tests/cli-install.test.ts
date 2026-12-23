import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installCliCommand } from '../electron/cli-install.ts'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'qua-cli-install-test-'))
  const resources = join(root, 'Resources')
  const cli = join(resources, 'cli')
  mkdirSync(cli, { recursive: true })
  const launcher = join(cli, 'qua')
  writeFileSync(launcher, '#!/bin/sh\nexit 0\n')
  chmodSync(launcher, 0o644)
  const bin = join(root, 'bin')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, resources, cli, launcher, bin }
}

test('已打包 CLI 安装：POSIX 建可重入 symlink、源自动补执行位', { skip: process.platform === 'win32' && 'POSIX 执行位与符号链接' }, async (t) => {
  const fx = fixture(t)
  const first = await installCliCommand({
    packaged: true,
    platform: 'darwin',
    resourcesDir: fx.resources,
    targetDir: fx.bin,
  })
  assert.equal(first.ok, true, first.ok ? '' : first.error)
  assert.equal(first.path, join(fx.bin, 'qua'))
  assert.equal(lstatSync(first.path).isSymbolicLink(), true)
  assert.equal(readlinkSync(first.path), fx.launcher)
  assert.equal(readFileSync(fx.launcher, 'utf8').includes('exit 0'), true)
  assert.equal(lstatSync(fx.launcher).mode & 0o111, 0o111)

  const second = await installCliCommand({
    packaged: true,
    platform: 'darwin',
    resourcesDir: fx.resources,
    targetDir: fx.bin,
  })
  assert.equal(second.ok, true, second.ok ? '' : second.error)
})

test('已打包 CLI 安装：不改写普通文件', async (t) => {
  const blocked = fixture(t)
  mkdirSync(blocked.bin, { recursive: true })
  writeFileSync(join(blocked.bin, 'qua'), 'not a symlink')
  const refused = await installCliCommand({
    packaged: true,
    platform: 'darwin',
    resourcesDir: blocked.resources,
    targetDir: blocked.bin,
  })
  assert.equal(refused.ok, false)
  assert.match(refused.ok ? '' : refused.error, /not a symlink/)
  assert.equal(readFileSync(join(blocked.bin, 'qua'), 'utf8'), 'not a symlink')
})

test('已打包 CLI 安装：缺 launcher、开发态、Windows 缺 cmd 都明确失败', async (t) => {
  const fx = fixture(t)
  const dev = await installCliCommand({
    packaged: false,
    platform: 'darwin',
    resourcesDir: fx.resources,
    targetDir: fx.bin,
  })
  assert.equal(dev.ok, false)

  const missing = await installCliCommand({
    packaged: true,
    platform: 'linux',
    resourcesDir: join(fx.root, 'missing'),
    targetDir: fx.bin,
  })
  assert.equal(missing.ok, false)
  assert.match(missing.ok ? '' : missing.error, /missing launcher/)

  const win = await installCliCommand({
    packaged: true,
    platform: 'win32',
    resourcesDir: fx.resources,
  })
  assert.equal(win.ok, false)
  assert.match(win.ok ? '' : win.error, /qua\.cmd/)
  assert.equal(existsSync(join(fx.bin, 'qua')), false)
})
