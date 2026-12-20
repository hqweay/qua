/**
 * 能力注册表的两条判据：可提案 ⊆ 可执行；可提案的候选面两半都非空。
 *
 * 这两条能失败：删掉一条能力的输入或输出来源、或把一条不可执行的命令标成可提案，
 * 这里都会红——不需要真的调模型或跑自动化。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CAPABILITIES, PROPOSABLE, STEP_COMMANDS } from '../src/core/commands/capabilities.ts'
import { DECL_BY_NAME } from '../src/core/commands/decls.ts'

test('注册表就是执行面的闭集：每条能力都可被自动化执行，反之亦然', () => {
  for (const c of CAPABILITIES) {
    const decl = DECL_BY_NAME.get(c.cmd)
    assert.ok(decl, `missing command decl: ${c.cmd}`)
    assert.equal(decl.automation, true, `${c.cmd} must be declared as an automation step`)
  }
  const declared = [...DECL_BY_NAME.values()]
    .filter((d) => d.automation === true)
    .map((d) => d.name)
    .sort()
  assert.deepEqual([...STEP_COMMANDS].sort(), declared, 'STEP_COMMANDS 与 decls 的 automation 闭集必须一致')
})

test('可提案 ⊆ 可执行，且候选面两半都非空', () => {
  assert.ok(PROPOSABLE.length > 0, 'at least one capability must be proposable')
  for (const c of PROPOSABLE) {
    assert.ok(STEP_COMMANDS.includes(c.cmd), `${c.cmd} must be executable`)
    assert.ok(c.propose.inputs.length > 0, `${c.cmd} needs an input surface`)
    assert.ok(c.propose.outputs.length > 0, `${c.cmd} needs a legal output domain`)
    assert.ok(c.propose.form.includes(c.cmd), `${c.cmd} needs its prompt form`)
  }
})

test('候选面不齐的能力只可执行：循环/树类不可提案', () => {
  for (const cmd of ['core.props/cycle', 'core.tree/insert-template', 'core.tree/move']) {
    assert.ok(STEP_COMMANDS.includes(cmd), `${cmd} must stay executable`)
    assert.ok(!PROPOSABLE.some((c) => c.cmd === cmd), `${cmd} must not be proposable yet`)
  }
})

test('摘标签的合法输出域是每块现有标签，不是全库标签表', () => {
  const remove = PROPOSABLE.find((c) => c.cmd === 'core.tags/remove')
  assert.ok(remove, 'tags/remove must be proposable')
  assert.ok(remove.propose.outputs.includes('blockTags'))
  assert.ok(!remove.propose.outputs.includes('tags'), 'the global catalog is not a legal removal target')
})

test('清值是提案：指得到字段定义，删掉的后果由审阅面按现值显示', () => {
  const clear = PROPOSABLE.find((c) => c.cmd === 'core.props/clear-value')
  assert.ok(clear, 'clear-value must be proposable')
  assert.ok(clear.propose.inputs.includes('propDefs'))
  assert.ok(clear.propose.outputs.includes('propDefs'))
})
