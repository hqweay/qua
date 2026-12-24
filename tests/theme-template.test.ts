/** 主题模板与文档：变量都真实存在，文字看得清，没有拖慢软件的写法。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { themeCssCosts } from '../src/core/theme/css.ts'
import { contrastOf } from '../src/core/theme/palette.ts'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const css = readFileSync(join(ROOT, 'examples/plugins/theme-sample/theme.css'), 'utf8')
const value = (k: string): string => new RegExp(`${k}:\\s*([^;]+);`).exec(css)![1]!

test('模板和文档里写的变量都真实存在', () => {
  const tokens = readFileSync(join(ROOT, 'src/styles/tokens.css'), 'utf8')
  const doc = readFileSync(join(ROOT, 'docs/主题开发.md'), 'utf8')
  const used = new Set([...`${css}\n${doc}`.matchAll(/--ui-[a-z0-9]+(?:-[a-z0-9]+)*(?![\w*-])/g)].map((m) => m[0]))
  assert.ok(used.size > 40)
  for (const k of used) assert.match(tokens, new RegExp(`${k}:`), k)
})

test('模板没有拖慢软件的写法', () => assert.deepEqual(themeCssCosts(css), []))

test('文字、强调色、代码色在底色上看得清', () => {
  for (const on of ['--ui-surface', '--ui-surface-raised']) {
    for (const k of ['--ui-text', '--ui-text-secondary', '--ui-text-tertiary', '--ui-accent', '--ui-danger', '--ui-warn', '--ui-ok']) {
      assert.ok(contrastOf(value(k), value(on)) >= 4.5, `${k} 在 ${on} 上 ${contrastOf(value(k), value(on)).toFixed(2)}`)
    }
  }
  for (const k of ['keyword', 'string', 'comment', 'number', 'function']) assert.ok(contrastOf(value(`--ui-code-${k}`), value('--ui-code-bg')) >= 4.4, k)
})
