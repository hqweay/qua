import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/ui/overlay/assistant-note-writer.ts', import.meta.url), 'utf8')

test('writer releases the session owner on close and refreshes invalid targets', () => {
  assert.match(source, /const target = active\?\.target[\s\S]*?row\?\.dispose\(\)[\s\S]*?target\?\.release\?\.\(\)/,
    'closing the panel disposes its request and releases the session lease')
  assert.match(source, /else if \(!active\.target\.current\(\)\) \{\s*close\(\)\s*show\(false\)\s*\}/,
    'a stale running or ready draft is invalidated, released, and replaced with current choices or an error')
  assert.match(source, /hint\.dataset\.noteWriterError = ''/,
    'unavailable target states have a stable probe hook and can refresh in place')
})

test('create entry keeps its accessible action name and adds a visible short label', () => {
  assert.match(source, /button\.dataset\.tip = t\('ui\.ai\.noteWriter\.tools'\)/)
  assert.match(source, /button\.setAttribute\('aria-label', button\.dataset\.tip\)/)
  assert.match(source, /createLabel\.className = 'batch-note-create-label'/)
  assert.match(source, /createLabel\.textContent = t\('ui\.ai\.noteWriter\.create'\)/)
  assert.match(source, /button\.append\(createLabel\)/)
})
