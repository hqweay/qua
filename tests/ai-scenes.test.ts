/**
 * **场景轴对账**：命令表里声明的 `expose.ai.scene` 与封闭集 `AI_SCENES` 必须一致。
 *
 * 为什么这条要机检：场景是「按场景选模型」的键，设置面按 `AI_SCENE_DECLS` 画行。
 * 两边各写一份就会漂——加一条 AI 命令忘了加场景 ⇒ 那条命令永远用默认模型，
 * 而用户在设置面里看不到能调它的那一行；反过来，声明了一个没人用的场景
 * ⇒ 设置面多一行永远不生效的下拉。两种都不报错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { COMMANDS } from '../src/core/commands/decls.ts'
import { AI_SCENES, AI_SCENE_DECLS, isAiScene } from '../src/core/ai/scenes.ts'

test('每条声明了 AI 场景的命令，场景都在封闭集里', () => {
  const declared = COMMANDS.filter((c) => c.expose?.ai !== undefined)
  assert.ok(declared.length > 0, '至少有一条 AI 命令；否则场景轴没有消费者')
  for (const c of declared) {
    assert.ok(isAiScene(c.expose!.ai!.scene), `${c.name} 的场景 ${String(c.expose!.ai!.scene)} 不在封闭集里`)
  }
})

test('封闭集里的每个场景都有命令在用（不留永远不生效的下拉行）', () => {
  const used = new Set(COMMANDS.flatMap((c) => (c.expose?.ai ? [c.expose.ai.scene] : [])))
  for (const scene of AI_SCENES) {
    assert.ok(used.has(scene), `场景 ${scene} 没有命令声明，设置面那一行永远不会生效`)
  }
})

test('场景的显示名表覆盖封闭集，且不重复', () => {
  const declared = AI_SCENE_DECLS.map((d) => d.scene)
  assert.deepEqual([...declared].sort(), [...AI_SCENES].sort())
  assert.equal(new Set(declared).size, declared.length)
})
