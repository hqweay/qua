/**
 * **场景清单**（封闭集）。
 *
 * ## 为什么是封闭集，且从命令表来
 *
 * 「按场景选模型」需要一个稳定的键。键若由用户输入，它就成了第二个自由字符串：
 * 拼错一次就多一个永远不命中的场景，而且看不出来。所以场景是**代码词汇**：
 * 声明了 `expose.ai.scene` 的命令各带一个，这里只是那份声明的收口表。
 *
 * 加一个 AI 功能 = 加一条命令（带 `expose.ai.scene`）= 设置面自动多一行。
 * 不需要另一份会漂的候选表——本文件这张表是**结果**，不是源。
 * `tests/ai-scenes.test.ts` 双向钉住：声明了的必须在表里，表里的必须有命令在用。
 *
 * ## 为什么场景键与命令名分开
 *
 * 同一个场景可能有多条命令（比如「改写」的短版与长版）；场景回答的是
 * 「这件事该用哪个模型」，不是「按哪个按钮」。按命令名当键，换个命令就丢配置。
 */
import type { MsgId } from '../infra/msg.ts'

/**
 * 场景 id（封闭集；`expose.ai.scene` 只许取这里的值）。
 *
 * 现在只有 `icon`：**表跟着命令长**，不是先摆一排候选场景再去凑命令——
 * 那样设置面会有一堆永远不生效的下拉行。
 */
export const AI_SCENES = ['icon', 'organize'] as const

export type AiScene = (typeof AI_SCENES)[number]

/** 每个场景的显示名与一句话说明（设置面按它画行） */
export const AI_SCENE_DECLS: readonly { scene: AiScene; label: MsgId; hint: MsgId }[] = [
  { scene: 'icon', label: 'ui.ai.scene.icon', hint: 'ui.ai.scene.iconHint' },
  { scene: 'organize', label: 'ui.ai.scene.organize', hint: 'ui.ai.scene.organizeHint' },
]

export function isAiScene(v: unknown): v is AiScene {
  return typeof v === 'string' && (AI_SCENES as readonly string[]).includes(v)
}
