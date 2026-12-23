import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toolCallDetail, toolLabelId } from '../src/core/ai/tool-label.ts'
import { API_OPS, mcpToolNameOf } from '../src/core/api/contract.ts'

test('相自己的每个工具都有人话名字：新增工具忘了配说法时在这里红', () => {
  const missing = API_OPS.map(mcpToolNameOf).filter((name) => toolLabelId(name) === null)
  assert.deepEqual(missing, [])
})

test('工具名认得出命名空间前缀与大小写，认不出的不猜', () => {
  assert.equal(toolLabelId('mcp__qua__qua_get_block'), 'ui.ai.tool.readNote')
  assert.equal(toolLabelId('qua/qua_find_blocks'), 'ui.ai.tool.findNotes')
  assert.equal(toolLabelId('Bash'), 'ui.ai.tool.command')
  assert.equal(toolLabelId('Read'), 'ui.ai.tool.readFile')
  assert.equal(toolLabelId('qua_read'), null, '带 qua_ 的 read 不是读文件')
  assert.equal(toolLabelId('constructor'), null)
  assert.equal(toolLabelId('mystery_tool'), null)
  assert.equal(toolLabelId(''), null)
})

test('参数只取最能说明对象的一格；id、半截 JSON 与空参数不上屏', () => {
  assert.equal(toolCallDetail('{"query":"分屏","limit":20}'), '分屏')
  assert.equal(toolCallDetail('{"id":"0123456789abcdef"}'), '')
  assert.equal(toolCallDetail('{"query":"还没'), '')
  assert.equal(toolCallDetail('{}'), '')
  assert.equal(toolCallDetail(''), '')
  assert.equal(toolCallDetail('ls -la\n  src'), 'ls -la src')
  const long = toolCallDetail(JSON.stringify({ query: '😀'.repeat(200) }))
  assert.equal([...long].length, 81, '按 code point 截断，不切开代理对')
})
