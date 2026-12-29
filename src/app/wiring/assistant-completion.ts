import type { Block } from '../../core/model/model.ts'
import type { AgentSkill } from '../../core/ai/skills.ts'
import type { AcpCommand } from '../../core/ai/acp-commands.ts'
import { assistantCandidateRows } from '../retrieval/assistant-rows.ts'
import { installAssistantCompletion } from '../../ui/overlay/assistant-completion.ts'

export interface AssistantCompletionDeps {
  /** Current forest getter supplied by the renderer wiring layer. */
  forest: () => readonly Block[]
  recentIds?: () => readonly string[]
  refCount?: (blockId: string) => number
  /** 已启用技能 getter（斜杠 `/` 技能菜单） */
  skills?: () => readonly AgentSkill[]
  /** 当前输入框所属 ACP 会话的命令快照；只由行首 `/` 补全查询。 */
  acpCommands?: (input: HTMLTextAreaElement) => readonly AcpCommand[]
}

/** Wire assistant textarea `@`/`#`/`/` candidates to the existing retrieval rows. */
export function setupAssistantCompletion(deps: AssistantCompletionDeps): () => void {
  return installAssistantCompletion({
    source: (ch, query, input) => assistantCandidateRows(
      ch,
      query,
      deps,
      input ? deps.acpCommands?.(input) : undefined,
    ),
  })
}
