/**
 * Markdown 解析结果的**描述树**：块构造（`build.ts`）与解析前端（`map.ts`）之间的契约。
 *
 * 它不是 `Block`：没有 id、没有时刻、没有身份与属性——那些是构造时的事。
 * 它只回答「这一行有什么字、带什么样式和特殊身体、下面挂着哪些同级描述」。
 */
import type { Marks } from '../model/runs.ts'
import type { BlockStyle } from '../model/model.ts'

export type ParsedInline =
  | { t: 'text'; v: string; marks?: Marks }
  | { t: 'link'; url: string; v: string; title?: string; marks?: Marks }
  | { t: 'ref'; id: string }
  | { t: 'math'; tex: string }
  | { t: 'asset'; asset: string; label?: string }

export interface ParsedBlock {
  inline: ParsedInline[]
  /** `quote` 与 `divider` 落到类型；`fence` 在编辑器面才决定怎么落 */
  kind?: 'quote' | 'divider' | 'fence' | 'math'
  /** 行样式（正文块才有意义）；缺省由构造侧按 `ul` 落 */
  style?: BlockStyle
  /** 有序列表起始数（只有一组 ol 的第一项有） */
  start?: number
  /** GFM 任务列表项：true＝已勾选，false＝未勾选；存在即表示清单项 */
  checklist?: boolean
  /** 围栏内的代码（不含围栏行）——有编辑面时直接落成代码块 */
  code?: string
  lang?: string
  /** 数学块的 TeX 源（`kind:'math'`） */
  math?: string
  /**
   * 表格容器：构造侧给它挂上并激活这一种看法（表头＝直接子块、格＝表头的孩子）。
   * 看法是容器形状的一部分，不是贴完再补的命令——写进描述树才能与内容同笔事务落盘。
   */
  view?: 'list-table'
  /** 围栏整段原文（含围栏行），未支持时的降级载荷 */
  raw?: string
  children: ParsedBlock[]
}

export interface MarkdownParse {
  blocks: ParsedBlock[]
  /** 降级成字面（B 档）或原样透传（C 档）的构造种类，只作一次提示用 */
  unsupported: string[]
}

/** 这棵解析描述树里有没有清单项（决定调用方是否同笔物化内置勾选定义）。 */
export function parsedHasChecklist(blocks: readonly ParsedBlock[]): boolean {
  const stack = [...blocks]
  while (stack.length > 0) {
    const b = stack.pop()!
    if (b.checklist !== undefined) return true
    stack.push(...b.children)
  }
  return false
}
