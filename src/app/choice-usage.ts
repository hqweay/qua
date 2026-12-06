/**
 * **「谁还在用这条选项」的权威判据**。
 *
 * 工作集模式下 `roots()` 只装了当前视图的块；拿它扫一遍就下「零引用、可彻底删除」
 * 的结论，会把没装载的依赖方当不存在。判据分两态：
 *   · 整库模式（内存索引覆盖全库）⇒ 内存扫描就是答案；
 *   · 工作集模式 ⇒ 只有库读面核定过的 id 列表才算答案，未核定返回 `null`。
 *
 * 核定事实带**文档修订号**：这次核定之后任何写入都让它过期。值一改就回到
 * 「未核定」，绝不拿旧名单冒充真相；不必逐个写路径挂失效钩子。
 */
import { valueListOf, walkForest, type Block } from '../core/index.ts'

export type LibraryDependents = (id: string) => Promise<{
  content: readonly string[]
  tag: readonly string[]
  prop: readonly string[]
} | null>

type UsageWorld = {
  roots(): readonly Block[]
  partial: boolean
  /** 属性写入的修订号：值变了才让核定事实失效，纯正文编辑不失效 */
  propsRevision(): number
}

type UsageFact = { ids: readonly string[]; rev: number }

const facts = new Map<string, UsageFact>()

/** 内存扫描：整库模式下是权威；工作集模式下只用于「已核定」之后的兜底显示 */
export function choiceConsumerIds(blocks: readonly Block[], choiceId: string): string[] {
  const out = new Set<string>()
  walkForest(blocks, (b) => {
    for (const value of Object.values(b.props ?? {})) {
      if (valueListOf(value).includes(choiceId)) {
        out.add(b.id)
        break
      }
    }
  })
  return [...out]
}

/** `null` ＝ 还没核定（工作集模式），或核定之后文档又变过 */
export function choiceUsageIds(kb: UsageWorld, choiceId: string): readonly string[] | null {
  if (!kb.partial) return choiceConsumerIds(kb.roots(), choiceId)
  const fact = facts.get(choiceId)
  if (fact === undefined) return null
  if (fact.rev !== kb.propsRevision()) {
    facts.delete(choiceId)
    return null
  }
  return fact.ids
}

/** 点「使用者」时走库读面核定；问不到就不记事实，purge 继续保持拒绝 */
export async function prepareChoiceUsage(
  read: LibraryDependents | undefined,
  kb: UsageWorld,
  choiceId: string,
): Promise<readonly string[] | null> {
  if (!kb.partial) return choiceConsumerIds(kb.roots(), choiceId)
  const cached = choiceUsageIds(kb, choiceId)
  if (cached !== null) return cached
  if (!read) return null
  const rev = kb.propsRevision()
  const found = await read(choiceId)
  if (found === null) return null
  // 读库期间值又变了 ⇒ 这份结果已经不是当下真相，不缓存、保持未核定
  if (kb.propsRevision() !== rev) return null
  const ids = [...new Set([...found.prop, ...found.tag, ...found.content])]
  facts.set(choiceId, { ids, rev })
  return ids
}
