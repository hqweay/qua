import type { Block } from '../../core/model/model.ts'
import type { AgentSkill } from '../../core/ai/skills.ts'
import { assistantCandidateRows } from '../retrieval/assistant-rows.ts'
import { installAssistantCompletion } from '../../ui/overlay/assistant-completion.ts'

export interface AssistantCompletionDeps {
  /** Current forest getter supplied by the renderer wiring layer. */
  forest: () => readonly Block[]
  recentIds?: () => readonly string[]
  refCount?: (blockId: string) => number
  /** 已启用技能 getter（斜杠 `/` 技能菜单） */
  skills?: () => readonly AgentSkill[]
}

/** Wire assistant textarea `@`/`#`/`/` candidates to the existing retrieval rows. */
export function setupAssistantCompletion(deps: AssistantCompletionDeps): () => void {
  return installAssistantCompletion({
    source: (ch, query) => assistantCandidateRows(ch, query, deps),
  })
}
