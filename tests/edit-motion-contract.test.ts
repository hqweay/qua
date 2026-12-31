import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/view/editor/structure-ops.ts', import.meta.url), 'utf8')
const selection = readFileSync(new URL('../src/view/editor/block-selection.ts', import.meta.url), 'utf8')

const section = (source: string, start: string, end: string): string =>
  source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start) + start.length))

test('Enter、退格/正向合并与删块不进入行位移动效测量', () => {
  const split = section(src, '  split(', '  private mergeBack(')
  const mergeBack = section(src, '  private mergeBack(', '  /**\n   * `Delete`')
  const forwardDelete = section(src, '  forwardDeleteAtCaret(', '  private applyMerge(')
  const backspace = section(src, '  backspaceAtCaret(', '  private indentMotionOf(')
  const remove = section(src, '  remove(id: string)', '  /**\n   * **可写容器至少留一格**')
  const deleteBlocks = section(selection, '  private deleteBlocks(', '  /**\n   * 删除目标：')

  for (const [name, body] of Object.entries({ split, mergeBack, forwardDelete, backspace, remove, deleteBlocks })) {
    assert.ok(body.length > 0, `${name} method boundary found`)
    assert.doesNotMatch(body, /withEditMotion\(/, `${name} must not measure or animate high-frequency row changes`)
  }
})
