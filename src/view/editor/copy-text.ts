/**
 * 复制块的**身份口径**与**大纲 Markdown 入口**。
 *
 * 块不只是正文：代码块有身体，露面只是指向源的指针；正文里还有引用／链接／图片这些
 * **行内原子**。这些差异全部由 core 的 Markdown 序列化器表达（代码围栏、露面链接、
 * 行内原子），复制不再自己拼文本——自己拼的版本既丢原子、也不是 Markdown。
 */
import { canonicalEmbedRef, presentationEmbedRef, readEmbed, type Block } from '../../core/index.ts'

/**
 * 露面复制时引用落在**源 id** 上：拿宿主的 id 当源会指向镜子自己；
 * 镜像的镜像是源的又一次露面 ⇒ 沿露面链收到最终源（`find` 给了才能追链）。
 */
export function copySourceIdOf(
  b: Block | undefined,
  find?: (id: string) => Block | undefined,
): string {
  if (!b) return ''
  if (find) {
    const ref = presentationEmbedRef(b)
    if (ref) return canonicalEmbedRef(ref, find).block
  }
  return readEmbed(b)?.block ?? b.id
}

/**
 * **多块的大纲文本**：一条块序列读成 Markdown，每根带上自己的子树。
 *
 * 序列化不在这里做：行由 core 的 `markdownOutlineOfRoots` 产生（bullet、代码围栏、
 * 引用、图片、镜像、标签同一份规则），与「复制为 Markdown（大纲）」逐行同源。
 * 这里只回答一个问题——**哪些块是这次复制的最上层根**。
 *
 * 目标先按祖先关系归一到最上层根：查询结果可能同时命中父子，逐个展开会把子块抄两遍。
 * `parentOf` 读森林下标（不依赖当前视图装了什么）。
 */
export function outlineRootsOf(
  ids: readonly string[],
  find: (id: string) => Block | undefined,
  parentOf: (id: string) => string | null | undefined,
): Block[] {
  const set = new Set(ids)
  return [...set]
    .map((id) => find(id))
    .filter((b): b is Block => b !== undefined)
    .filter((block) => {
      const seen = new Set<string>()
      let parentId = parentOf(block.id)
      while (parentId) {
        // 祖先链回到自己（或重复）＝坏数据里的环：当场当根，别把这一块判成自己的后代
        if (parentId === block.id || seen.has(parentId)) return true
        seen.add(parentId)
        if (set.has(parentId)) return false
        parentId = parentOf(parentId)
      }
      return true
    })
}
