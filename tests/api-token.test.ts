/**
 * token 存储：同文件跨实例稳定（重启不换 token）、轮换立即持久（新实例读到新值）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApiTokenStore } from '../electron/api-token.ts'

test('token：首读生成、跨实例稳定、轮换持久', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-api-token-'))
  try {
    const file = join(dir, 'qua-api.json')
    const a = createApiTokenStore(file)
    const t1 = a.token()
    assert.ok(t1.length >= 32)
    assert.equal(createApiTokenStore(file).token(), t1, '重启不换 token')
    const t2 = a.rotate()
    assert.notEqual(t2, t1)
    assert.equal(createApiTokenStore(file).token(), t2, '轮换后新实例读到新 token')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
