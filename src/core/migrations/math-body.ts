/**
 * **旧数学块的形状迁移**（一次性）：`content` 里的 display MathRun → `_math` 身体。
 *
 * 2026-12-13 之前，数学块的公式住 `content`（一枚 `display:true` 的 MathRun），标题只能
 * 借唯一别名。新范式与代码/图片一致：**行＝标题，身体＝`_math`**。旧块里如果还夹着
 * 作者写的文字（截图里的「一行字＋公式」），这段文字正是新标题；公式搬进身体，一个
 * 字节都不丢。
 *
 * 只搬 `display:true` 的 run：标题里的行内 `$…$`（display 缺省）不是第二份身体。
 * 迁移是幂等的：已有 `_math` 的块不再动。调用方把 before/after 交给 `diff` 落成
 * 一次性 op；这不是永久双读形状。
 */
import { MATH_TEXT_PROP, writeBlockContent, type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { isMathBlock } from '../model/types.ts'

export interface MathMigration {
  before: Block
  after: Block
}

export function migrateMathBlocks(roots: Block[]): MathMigration[] {
  const changed: MathMigration[] = []
  walkForest(
    roots,
    (b) => {
      if (!isMathBlock(b)) return
      if (b.props?.[MATH_TEXT_PROP] !== undefined) return
      const display = b.content.filter((r) => r.t === 'math' && r.display === true)
      if (display.length === 0) return
      const before: Block = { ...b, content: [...b.content], props: b.props ? { ...b.props } : undefined }
      const source = display
        .map((r) => (r.t === 'math' ? r.tex : ''))
        .join('\n')
        .trim()
      const title = b.content.filter((r) => !(r.t === 'math' && r.display === true))
      writeBlockContent(b, title)
      const props = { ...(b.props ?? {}) }
      if (source === '') delete props[MATH_TEXT_PROP]
      else props[MATH_TEXT_PROP] = source
      if (Object.keys(props).length === 0) delete b.props
      else b.props = props
      const after: Block = { ...b, content: [...b.content], props: b.props ? { ...b.props } : undefined }
      changed.push({ before, after })
    },
    { includeDeleted: true },
  )
  return changed
}
