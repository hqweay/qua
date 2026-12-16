import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOcrTextCache } from '../src/app/ocr/text-cache.ts'

test('OCR 文本缓存：合并/清空通知订阅者，空结果与未问过可区分', () => {
  const cache = createOcrTextCache()
  const seen: string[][] = []
  const off = cache.subscribe((hashes) => seen.push([...hashes]))
  assert.equal(cache.get('h1'), undefined)
  cache.merge(new Map([['h1', '图内文字']]), ['h1', 'h2'])
  assert.equal(cache.get('h1'), '图内文字')
  assert.equal(cache.get('h2'), '')
  assert.deepEqual(seen, [['h1', 'h2']])
  cache.clear()
  assert.equal(cache.get('h1'), undefined)
  assert.deepEqual(seen[1], ['h1', 'h2'])
  off()
  cache.merge(new Map([['h3', 'x']]), ['h3'])
  assert.equal(seen.length, 2)
})
