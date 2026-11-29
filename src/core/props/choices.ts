/**
 * **选项（`select` 的值域）＝ 属性定义块上的一条记录，不是块。**
 *
 * 判据（为什么选项不必是块）：封闭枚举的成员用不上块的能力——不写正文、不长子树、
 * 不被单独提及、不成页。用块能力换来的代价是每一项都得进森林（被查询扫到、被导出
 * 带上、删了还要软删保位）。值要成实体时该走的是 `ref`，不是「选项升块籍」。
 *
 * 三个性质，一条都不能少：
 *   · **值侧不透明**：块上的值仍是 `props[propId] = 记录 id`，值层不知道 id 指向记录
 *     还是块 —— 于是「选项改块」「记录改块」在值上零迁移；
 *   · **归属只有一份真相**：定义块的 `_choices` 数组，**数组序＝选项序**。选项记录上
 *     不存任何反向指针（没有 `_choiceOf`），chrome 要「这是选项」的徽标时按定义现算；
 *   · **删除是墓碑**：记录不在森林里，不享受块级软删。删掉的记录留在数组里标
 *     `deleted`，值指向它时照样读得出名字（同类工具的数据库版「删选项连值一起删」是反面样本）。
 *
 * 墓碑与「软删的块」是同一个思路的两种载体：状态跟着身份走，位置不动，恢复是撤掉标记。
 *
 * ⚠️ 本文件零 DOM、零 store —— 记录就是属性袋里的一段纯数据，能直接单测。
 */
import { isColorValue, prop, type Block, type BlockProps } from '../model/model.ts'
import { identityColorCss } from '../identity/faces.ts'
import { uuidv7Hex } from '../model/ids.ts'

/** 定义块上装选项记录的槽（系统属性；空数组 ＝ 没有选项，不落盘留空壳） */
export const CHOICES_PROP = '_choices'

/**
 * **一条选项记录**（住在定义块的 `props._choices` 里）。
 *
 * `id` 是值侧认的那个身份（与块 id 同形但不进森林）；`label` 是显示名 ——
 * 改名**零值迁移**，两个同名选项是两个 id（身份不是名字）。
 */
export interface PropChoice {
  id: string
  label: string
  /** 块左侧／chip 上的图标（`lucide:*` 或 emoji）；空＝没有 */
  icon?: string
  /** 选项自己的颜色（色板 key 或 `#rrggbb`）；空＝借定义块的色 */
  color?: string
  /** 一句话说明（选项编辑器的次要行，不当正文） */
  desc?: string
  /** 墓碑：删过的记录留在原位，值仍读得出名字；恢复＝撤掉这个标记 */
  deleted?: true
}

/** 一条记录的合法形状（写侧 op 发看点与落盘校验共用这一份） */
function isChoiceRecord(v: unknown): v is PropChoice {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const c = v as Record<string, unknown>
  if (typeof c.id !== 'string' || c.id === '') return false
  if (typeof c.label !== 'string' || c.label.trim() === '') return false
  for (const k of ['icon', 'color', 'desc'] as const) {
    if (c[k] !== undefined && typeof c[k] !== 'string') return false
  }
  if (c.deleted !== undefined && c.deleted !== true) return false
  return true
}

/**
 * `_choices` 的形状判据：记录数组，**id 唯一**、数组序即选项序。
 *
 * 为什么把「id 唯一」写进判据：值只存 id，两条同 id 的记录会让「这个值显示哪个名字」
 * 变成一个没有答案的问题。重复 id 不是「宽容数据」的一种，是坏形状。
 * 空数组合法（＝这个属性还没有选项）。
 */
export function isChoicesValue(v: unknown): boolean {
  if (!Array.isArray(v)) return false
  const seen = new Set<string>()
  for (const c of v) {
    if (!isChoiceRecord(c)) return false
    if (seen.has(c.id)) return false
    seen.add(c.id)
  }
  return true
}

/** 严格解析：`null` ＝ 形状不认识（读路径另有宽容版 `choicesOf`） */
export function parseChoices(raw: unknown): PropChoice[] | null {
  return isChoicesValue(raw) ? (raw as PropChoice[]) : null
}

/** **活着的**选项（墓碑不算）：候选清单的唯一来源，数组序＝选项序 */
export function choicesOf(def: Block): PropChoice[] {
  return allChoicesOf(def).filter((c) => c.deleted !== true)
}

/** 全部记录（**含墓碑**）：值指向已删选项时要读得出名字，靠这一份 */
export function allChoicesOf(def: Block): PropChoice[] {
  return parseChoices(prop<unknown>(def, CHOICES_PROP)) ?? []
}

/**
 * 就地把选项数组写回定义块（`tx.patch` 里的写路径唯一入口）。
 *
 * 「空数组」与「没有这一格」是同一个答案：留一个空壳会让快照比较多出一处噪声，
 * 也让「这个属性有没有域」有两种读法。删到零条时连槽一起摘掉。
 */
/** 写回前只保留当前记录形状：旧库里的退役字段不跟着新写入回流。 */
function cleanChoice(c: PropChoice): PropChoice {
  const out: PropChoice = { id: c.id, label: c.label }
  if (c.icon !== undefined) out.icon = c.icon
  if (c.color !== undefined) out.color = c.color
  if (c.desc !== undefined) out.desc = c.desc
  if (c.deleted === true) out.deleted = true
  return out
}

export function setChoices(def: Block, next: readonly PropChoice[]): void {
  const props: BlockProps = { ...(def.props ?? {}) }
  if (next.length === 0) delete props[CHOICES_PROP]
  else props[CHOICES_PROP] = next.map(cleanChoice)
  if (Object.keys(props).length === 0) delete def.props
  else def.props = props
  def.modified = Date.now()
}

/** 单条记录的补丁（纯函数：返回新数组，原数组不动） */
export function patchChoice(
  list: readonly PropChoice[],
  id: string,
  fn: (c: PropChoice) => PropChoice,
): PropChoice[] {
  return list.map((c) => (c.id === id ? fn({ ...c }) : c))
}

/** 新记录的 id：与块 id 同形（32 位十六进制），但**永不进森林** */
export function newChoiceId(): string {
  return uuidv7Hex()
}

/**
 * 选项色 → CSS 值（只给图标描边用，不染文字与方框）。
 *
 * 坏值与空值都缺席：坏值不可能从写路径进来，但要防遗留库里的脏数据；
 * 缺色是合法中性态，不该在这里补一个第二真相（借定义块的脸）。
 */
export function choiceColorCss(choice: PropChoice | undefined): string | undefined {
  const color = choice?.color
  if (color === undefined || !isColorValue(color)) return undefined
  return identityColorCss(color)
}
