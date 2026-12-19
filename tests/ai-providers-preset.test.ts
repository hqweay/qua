import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('提供商预设：Magpie 本地网关只填地址，中英文案齐全', () => {
  const providers = read('src/ui/settings/ai-providers.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.match(
    providers,
    /\{\s*id: 'magpie',\s*labelId: 'ui\.ai\.preset\.magpie',\s*nameId: 'ui\.ai\.preset\.magpieName',\s*baseUrl: 'http:\/\/127\.0\.0\.1:3425\/v1'\s*\}/,
    'Magpie 预设指向本机 3425 网关的 OpenAI 兼容根地址',
  )
  for (const key of ['ui.ai.preset.magpie', 'ui.ai.preset.magpieName']) {
    assert.ok(zh.includes(`'${key}'`), `中文字典包含 ${key}`)
    assert.ok(en.includes(`'${key}'`), `英文字典包含 ${key}`)
  }
})
