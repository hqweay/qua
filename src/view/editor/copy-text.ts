/**
 * 复制块时读哪一段文本、引用落在哪个 id 上。
 *
 * 块不只是正文：代码块有身体，露面只是指向源的指针；正文里还有引用／链接／图片这些
 * **行内原子**。复制必须按块的类型说话，不能把「这一行显示的字」当成所有块唯一的真相。
 */
import {
  authoredTextOf,
  blockLabel,
  blockTypeOf,
  CODE_TYPE,
  copyTextOf,
  readEmbed,
  walkForest,
  type Block,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'

/** 露面复制时引用落在源 id 上：拿宿主的 id 当源会指向镜子自己。 */
export function copySourceIdOf(b: Block | undefined): string {
  return readEmbed(b)?.block ?? b?.id ?? ''
}

/**
 * 正文味按块类型分派：代码块带身体，露面只给一句「这是对谁的露面」。
 *
 * 普通块的正文用 `copyTextOf` 而不是 `plainText`：后者只拼文本 run，引用／链接／图片
 * 会被整枚丢掉（`[[同步]]一下` 复制成 `一下`）。复制投影本来就按 run 说话——引用读成
 * 现解析的目标名（改名传播）、`#` 标签带 `#`、图片给文件名快照——与划选复制同一份判据。
 */
export function copyTextOfBlock(b: Block | undefined, find: (id: string) => Block | undefined): string {
  if (!b) return ''
  const ref = readEmbed(b)
  if (ref) {
    const source = find(ref.block)
    return t('ui.embed.copyRef', { name: source ? blockLabel(source, find) : ref.block })
  }
  return blockTypeOf(b) === CODE_TYPE ? authoredTextOf(b) : copyTextOf(b.content, find)
}

/**
 * **多块的大纲文本**：每块带整棵子树、按深度缩进 2 空格。
 *
 * 一份投影喂两个入口：块选区的 ⌘C/右键菜单，与查询视图批量条的「复制选中的块（大纲文本）」
 * ——后者此前只拼各块自己的正文，子块整片丢掉，与菜单上写的「大纲文本」对不上。
 *
 * 目标先按祖先关系归一到最上层根：查询结果可能同时命中父子，逐个展开会把子块抄两遍。
 * `parentOf` 读森林下标（不依赖当前视图装了什么）。
 */
export function outlineTextOf(
  ids: readonly string[],
  find: (id: string) => Block | undefined,
  parentOf: (id: string) => string | null | undefined,
): string {
  const set = new Set(ids)
  const roots = [...set]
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
  if (roots.length === 0) return ''
  const lines: string[] = []
  walkForest(roots, (b, ctx) => {
    lines.push(`${'  '.repeat(ctx.path.length - 1)}${copyTextOfBlock(b, find)}`)
  })
  return lines.join('\n')
}
