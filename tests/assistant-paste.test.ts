import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantLocalPathOf, assistantLocalPathsFromPaste } from '../src/core/ai/assistant-paste.ts'

test('本地路径粘贴识别：Windows/POSIX 绝对路径、成对引号与多行列表', () => {
  assert.equal(assistantLocalPathOf('C:\\Users\\me\\notes.md'), 'C:\\Users\\me\\notes.md')
  assert.equal(assistantLocalPathOf('F:/Git/qua/a.png'), 'F:/Git/qua/a.png')
  assert.equal(assistantLocalPathOf('"/home/me/a b.txt"'), '/home/me/a b.txt')
  assert.equal(assistantLocalPathOf("'\\\\server\\share\\a.json'"), '\\\\server\\share\\a.json')
  assert.deepEqual(assistantLocalPathsFromPaste('C:\\a.txt\n/home/me/b.png'), ['C:\\a.txt', '/home/me/b.png'])
  assert.deepEqual(assistantLocalPathsFromPaste('  "C:\\a b.txt"  \n\n'), ['C:\\a b.txt'])
})

test('普通提问文本不当作本地路径', () => {
  for (const text of [
    '', '   ', '看看这个文件', 'relative/file.txt', './notes.md', '../a.txt',
    '文字 C:\\a.txt', 'https://example.test/a.txt', 'C:\\bad\u0000.txt',
  ]) {
    assert.equal(assistantLocalPathsFromPaste(text), null, JSON.stringify(text))
    assert.equal(assistantLocalPathOf(text), null, JSON.stringify(text))
  }
  assert.equal(assistantLocalPathsFromPaste(Array.from({ length: 20 }, (_, i) => `/tmp/f${i}.txt`).join('\n'))?.length, 16)
})
