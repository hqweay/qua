import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// 替换 Playwright 启动器，回归检查本身绝不启动真实窗口。第二次调用即退出，防止跑到独立子探针。
function runSmoke(username: string, message: string) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-mock-launch-'))
  try {
    return spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { _electron } from 'playwright-core'
      import os from 'node:os'
      import { syncBuiltinESMExports } from 'node:module'
      os.userInfo = () => ({ username: ${JSON.stringify(username)} })
      syncBuiltinESMExports()
      let attempts = 0
      _electron.launch = () => {
        if (++attempts > 1) process.exit(77)
        throw new Error(${JSON.stringify(message)})
      }
      await import('./checks/electron-smoke.mjs')
    `], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
      env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, QUA_SMOKE_ONLY: '', CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY: 'test' },
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('受限 Windows 会话在第一次启动前就给出明确提示', { skip: process.platform !== 'win32' }, () => {
  const result = runSmoke('CodexSandboxOffline', 'unexpected launch')
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /已在启动前停止/)
})

test('桌面启动失败保留错误并停止整批，不再拉起第二个实例', () => {
  const result = runSmoke('desktop', 'electron.launch: Process failed to launch! exitCode=2147483651')
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stdout, /exitCode=2147483651/)
  assert.match(result.stdout, /0\/1 通过/)
})

test('普通用例失败仍检查下一项', () => {
  const result = runSmoke('desktop', 'unexpected title')
  assert.equal(result.status, 77, result.stderr)
})
