/**
 * **脸与信号**：图标与身份色的回落链（判据进 core，view 只画）。
 *
 * 图标在一个 `_icon` 里干两份工作，这里把它拆开、各给一条链：
 *
 * | 工作 | 例子 | 数据还是 chrome |
 * |---|---|---|
 * | **脸**（用户给的识别符） | 标签设了 🎯，全库每个点名它的行都显示 🎯 | 数据（`_icon` 显式值） |
 * | **信号**（角色回落） | 入口行里页=file、日记=calendar、标签=hash | chrome（渲染时按派生身份回落，**不落盘**） |
 *
 * **信号回答「这是哪类东西」，脸回答「这是哪一个东西」。**
 * 同一个槽承载两者：显式值＝脸，缺省＝信号回落 ——「入口在，值可以不在」推广到全部图标位。
 *
 * 三条链：
 *   · **`faceOf`**（自位，块标）：显式 `_icon` ?? 结构身份默认（标签→hash／查询→漏斗／
 *     定义→滑杆／代码→尖括号）?? **主标签借形**（归属序第一个带显式 `_icon` 的标签）?? 无（调用方画圆点）。
 *     回落集**比指位小一档**：页/日记的自位身份已由内容形态表达（首行加粗／只读日期行），
 *     file 图标在自位是纯装饰；标签/查询/定义/代码的默认图标是**结构旗**，正文为空也成立。
 *     借形与借色同一资格：归属是身份信息，形与色不该一半借一半不借——
 *     「成员不是标签所以图标不借」的旧口径随任意块自位脸入口一起废止（当时图标唯一
 *     显示位是 chip；现在块标有了自位脸，借入只是回落位，泛滥担忧由色轴同一资格承担）。
 *   · **`iconOf`**（指位，入口行／候选行／菜单行）：显式 `_icon` ?? 全角色默认
 *     （标签→hash／日记→calendar／页→file／查询→漏斗／定义→滑杆）?? 无
 *     （普通块＝空白但占位：页/块的区分由有图标/无图标继续承载）。
 *   · **`colorOf`**（自位色）：显式 `_color` ?? 恰一个有色标签→借色 ??
 *     ≥2 有色标签→色环（调用方按 `_tags` 序画 conic）?? 中性。
 *
 * ⚠️ 三个函数只回答「画什么」，不碰 DOM。返回 `undefined` ＝「这一档没有」，由调用方决定
 *    画圆点还是留白——core 不替 view 拍显示。
 * ⚠️ 默认图标**不落盘**：创建路径不写 `lucide:hash`／`lucide:file`／`lucide:calendar`。
 *    「用户明确选了 file」与「默认 file」不可区分是已登记的代价，真需要区分时加显式哨兵值。
 */
import {
  COLOR_PROP,
  DYE_CHILDREN_PROP,
  DYE_TEXT_PROP,
  ICON_PROP,
  blockTypeOf,
  hasList,
  isColorValue,
  isHexColor,
  isJournalBlock,
  isPropDefBlock,
  isQueryBlock,
  prop,
  type Block,
} from '../model/model.ts'
import { CODE_TYPE, MATH_TYPE } from '../model/types.ts'
import { resolveTagIds, tagIdsOf } from './tags.ts'
import type { FindBlock } from '../relations/ref.ts'

/**
 * 结构旗：自位回落集（比指位小一档——页/日记在自位不借角色图标）。
 *
 * `code`／`math` 是**类型**不是身份，但它和查询/定义同一条判据：正文为空、形制还没长出来时，
 * 「这一行是代码/公式」只有块标能说。引文不在这里：它的左竖线已经是形状，旁边再挂一枚
 * 引号是把同一句话说两遍（页/日记同理，由内容形态承担）。
 */
const STRUCTURAL_FACE: Record<string, string> = {
  tag: 'lucide:hash',
  query: 'lucide:list-filter',
  def: 'lucide:sliders-horizontal',
  code: 'lucide:code',
  math: 'lucide:sigma',
}

/** 全角色默认：指位回落集（页与日记也进集——入口行要靠图标认出「这是哪类东西」） */
const ROLE_ICON: Record<string, string> = {
  tag: 'lucide:hash',
  journal: 'lucide:calendar',
  page: 'lucide:file',
  query: 'lucide:list-filter',
  def: 'lucide:sliders-horizontal',
}

/** 这个块的派生身份对应哪一档角色（兼位按「越本质越靠前」：标签 > 日记 > 页 > 结构） */
function roleOf(b: Block): string | undefined {
  if (hasList(b, 'tag')) return 'tag'
  if (isJournalBlock(b)) return 'journal'
  if (hasList(b, 'page')) return 'page'
  if (isQueryBlock(b)) return 'query'
  if (isPropDefBlock(b)) return 'def'
  return undefined
}

/**
 * **自位的脸**：块标上画什么。显式 `_icon` 优先；缺省回落结构旗；再缺省借主标签的形；
 * 都没有 ⇒ `undefined`（调用方画圆点——「无脸默认」）。
 *
 * 特异性排序（①最具体的发言赢）：自己显式配的 > 自己就是的定义 > 挂上去的归属。
 * 借形只认标签**显式** `_icon`（与借色同一资格）：标签没配脸就不借，一层不递归。
 *
 * @param byId 标签 id → 标签块（给了才走借形档；调用方用 `tagsById` 建一次表，
 *   逐行渲染可用 `faceOfByFind`，别逐行扫森林）
 */
export function faceOf(b: Block, byId?: ReadonlyMap<string, Block>): string | undefined {
  const explicit = prop<string>(b, ICON_PROP)
  if (explicit !== undefined && explicit.trim() !== '') return explicit
  if (hasList(b, 'tag')) return STRUCTURAL_FACE.tag
  if (isQueryBlock(b)) return STRUCTURAL_FACE.query
  if (isPropDefBlock(b)) return STRUCTURAL_FACE.def
  if (blockTypeOf(b) === CODE_TYPE) return STRUCTURAL_FACE.code
  if (blockTypeOf(b) === MATH_TYPE) return STRUCTURAL_FACE.math
  if (byId) {
    for (const t of resolveTagIds(b, byId)) {
      const ico = prop<string>(t, ICON_PROP)
      if (ico !== undefined && ico.trim() !== '') return ico
    }
  }
  return undefined
}

/**
 * `faceOf` 的逐行渲染形状：手里只有 `FindBlock` 时用这个（借形档要查标签块）。
 * （整屏批量渲染仍请先 `tagsById` 建表走 `faceOf`。）
 */
export function faceOfByFind(b: Block, find?: FindBlock): string | undefined {
  if (!find) return faceOf(b)
  const byId = new Map<string, Block>()
  for (const id of tagIdsOf(b)) {
    const t = find(id)
    if (t) byId.set(id, t)
  }
  return faceOf(b, byId)
}

/**
 * **指位的图标**：入口行/候选行/菜单行上画什么。显式 `_icon` 优先；
 * 缺省回落到全角色默认；代码块是**类型**没有角色，给同一枚结构旗；
 * 普通块 ⇒ `undefined`（调用方留白但占位）。
 */
export function iconOf(b: Block): string | undefined {
  const explicit = prop<string>(b, ICON_PROP)
  if (explicit !== undefined && explicit.trim() !== '') return explicit
  const role = roleOf(b)
  if (role) return ROLE_ICON[role]
  if (blockTypeOf(b) === CODE_TYPE) return STRUCTURAL_FACE.code
  if (blockTypeOf(b) === MATH_TYPE) return STRUCTURAL_FACE.math
  return undefined
}

/** 自位色的三种回答：中性 ／ 一个色 ／ 色环（≥2 个有色标签，按归属顺序） */
export type IdentityFaceColor =
  | { kind: 'none' }
  | { kind: 'solid'; color: string }
  | { kind: 'ring'; colors: string[] }

/**
 * **自位的色**：自己的脸自己上色（`_color` 上自己的块标/图标）；
 * **标签的脸借给成员——形与色同一资格**（归属序第一个带显式 `_icon` 的标签借形，
 * 见 `faceOf`；色按下面这条链借）。
 *
 * 借色只认**显式** `_color`（色板封闭集内的值）：有色标签自己没配色就不借，
 * 一层借色不递归——「借来的色再借出去」没有第二份真相。
 * `_color` 带了色板外的值按缺席处理（未知值渲染中性，「无颜色」是合法态不是错误态）。
 *
 * @param byId 标签 id → 标签块（调用方用 `tagsById` 建一次表；逐块扫森林会退化成 O(n²)）
 */
export function colorOf(b: Block, byId: ReadonlyMap<string, Block>): IdentityFaceColor {
  const own = prop<string>(b, COLOR_PROP)
  if (own !== undefined && isColorValue(own)) return { kind: 'solid', color: own }
  const colors: string[] = []
  for (const t of resolveTagIds(b, byId)) {
    const c = prop<string>(t, COLOR_PROP)
    if (c !== undefined && isColorValue(c)) colors.push(c)
  }
  if (colors.length === 1) return { kind: 'solid', color: colors[0]! }
  if (colors.length >= 2) return { kind: 'ring', colors }
  return { kind: 'none' }
}

/**
 * `colorOf` 的逐行渲染形状：手里只有 `FindBlock` 时用这个，不必为每行建一张标签表。
 * （整屏批量渲染仍请先 `tagsById` 建表走 `colorOf`，别逐行扫库。）
 */
export function colorOfByFind(b: Block, find?: FindBlock): IdentityFaceColor {
  if (!find) return { kind: 'none' }
  const byId = new Map<string, Block>()
  for (const id of tagIdsOf(b)) {
    const t = find(id)
    if (t) byId.set(id, t)
  }
  return colorOf(b, byId)
}

/**
 * **正文染色的供色标签**：归属序里第一个「配了显式 `_color` 且开了染色」（`_dyeText===true`）的标签。
 *
 * 与块标借色刻意分家：借色是无条件的身份回落（恰一色借、多色成环），染色是标签主人的
 * 选择——默认关，没开任何标签时正文与无染色年代逐字节一致。块自己的 `_color` 不供色：
 * 那只染它自己的块标，染色只认分类来源。
 */
export interface DyeSource {
  /** 供色标签的 `_color` 原值（板 key ∪ hex） */
  color: string
  tagId: string
  /** `_dyeChildren===true`：这一色要不要扩到挂它的块的整棵子树 */
  cascade: boolean
}

export function dyeSourceOf(b: Block, byId: ReadonlyMap<string, Block>): DyeSource | undefined {
  for (const t of resolveTagIds(b, byId)) {
    if (prop<boolean>(t, DYE_TEXT_PROP) !== true) continue
    const c = prop<string>(t, COLOR_PROP)
    if (c !== undefined && isColorValue(c)) {
      return { color: c, tagId: t.id, cascade: prop<boolean>(t, DYE_CHILDREN_PROP) === true }
    }
  }
  return undefined
}

export function dyeSourceOfByFind(b: Block, find?: FindBlock): DyeSource | undefined {
  if (!find) return undefined
  const byId = new Map<string, Block>()
  for (const id of tagIdsOf(b)) {
    const t = find(id)
    if (t) byId.set(id, t)
  }
  return dyeSourceOf(b, byId)
}

/**
 * **子树继承的供色**：从最近祖先往根走，第一个有供色标签的祖先说了算。
 *
 * 只认那一位祖先的第一个供色标签：它开了子块染色，子孙继承它的色；
 * 没开，就到此为止（不再往上找、也不看它第二个标签的级联）——子树不会
 * 出现「父行用第一个标签色、子行用第二个标签色」。
 * 与自己那枚供色标签的优先级在 `dyeColorOf` 收口：级联祖先在先、自己的在后；
 * 第一位有供色标签的祖先没开级联时到此为止，子孙回落自己那枚供色标签。
 */
export function inheritedDyeColorOf(ancestorIds: readonly string[], find?: FindBlock): string | undefined {
  if (!find) return undefined
  for (let i = ancestorIds.length - 1; i >= 0; i--) {
    const a = find(ancestorIds[i]!)
    if (!a) continue
    const src = dyeSourceOfByFind(a, find)
    if (!src) continue
    return src.cascade ? src.color : undefined
  }
  return undefined
}

/**
 * **一块正文的染色色（唯一判据）**：级联祖先在先、自己的供色标签在后。
 *
 * 祖先链上第一个有供色标签的块开了子块染色 ⇒ 整棵子树同它的色（压过自己那枚）；
 * 它没开级联 ⇒ 子孙不继承、回落自己那枚供色标签（还没有 ⇒ 不染）。
 * 渲染层只调用这一份，不在 DOM 层再拼优先级。
 */
export function dyeColorOf(b: Block, ancestorIds: readonly string[], find?: FindBlock): string | undefined {
  return inheritedDyeColorOf(ancestorIds, find) ?? dyeSourceOfByFind(b, find)?.color
}

/** 身份 token 的名字前缀（`tokens.css` 的 `--ui-identity-<key>[-soft]`；封闭集测试钉两表一一对应） */
const IDENTITY_VAR_PREFIX = '--ui-identity-'

/*
  暗色形式的提亮规则（OKLCH）。**内置色与用户自定义色同一条**——两套手调值会让
  「同一个红」在暗色下有两种答案（实测旧口径里自定义色走 `in srgb` 掺白：明度 ×1.26–1.39，
  彩度被砍去一半，所以标签在暗底上发灰）。

  三个数各管一段，缺一段就有洞：
    · `1.3` 中段等比提亮：保留色与色之间的相对明暗（一个平摊的下限会把所有深色拍平）；
    · `0.66` 下限：乘法对纯黑是固定点（#000 乘完还是 #000，暗底上直接消失）；该明度下
      任意色相对 surface 仍 ≥4.5:1（最坏是紫红，实测 4.60）；
    · `0.94` 上限：近白再乘会被推成纯白，身份色与正文抢同一个亮度。

  `tokens.css` 的 `--p-*-dark` 用同一组数值，`scripts/check-visual-invariants.mjs` 比对两处。
*/
export const INK_L_SCALE = 1.3
export const INK_L_FLOOR = 0.66
export const INK_L_CEILING = 0.94

const darkInkOf = (color: string): string =>
  `oklch(from ${color} clamp(${INK_L_FLOOR}, calc(l * ${INK_L_SCALE}), ${INK_L_CEILING}) c h)`

/** 一个色 →（亮色原值，暗色提亮值）这一对：给 `light-dark()` 两臂用 */
const inkPairOf = (color: string): string => `light-dark(${color}, ${darkInkOf(color)})`

/**
 * 身份色的一个 CSS 值（solid＝描边/圆点/字，soft＝chip 底）。
 * **板 key 走预调 token 对；hex（用户色）走同一套推导**——soft 是 solid 的 15% 底，
 * 所以自定义色的 chip 底与内置色同一观感档，而不是「另一条规则」。
 * 登记过的代价：自定义色的可读性没有预调兜底（近白／近黑的极端色由下限与上限接住一半）。
 */
/**
 * **正文染色的身份色占比**（其余与正文色混）：实测（亮色板压白面）100% 时最坏的青只有
 * 3.83:1、进不了小字 4.5:1 的门；70% 时最坏 ≈5.97:1，八色两两的色差仍 ≥10.7
 * （最紧的橙/黄），分野不丢。混正文色还有一层免费的兜底——自定义近白色被
 * 拉回可读区（身份色只管「哪一个」，可读性归正文色管）。
 */
export const TEXT_TINT_IDENTITY_PCT = 70

export function identityColorCss(value: string, variant: 'solid' | 'soft' | 'text' = 'solid'): string {
  const solid = isHexColor(value) ? inkPairOf(value) : `var(${IDENTITY_VAR_PREFIX}${value})`
  if (variant === 'text') return `color-mix(in oklab, ${solid} ${TEXT_TINT_IDENTITY_PCT}%, var(--ui-text))`
  if (variant === 'soft') {
    return isHexColor(value)
      ? `color-mix(in srgb, ${solid} 15%, transparent)`
      : `var(${IDENTITY_VAR_PREFIX}${value}-soft)`
  }
  return solid
}

/**
 * 块标**内点**的色：solid ＝ 自己的色；ring ＝ 第一个有色标签（`_tags` 序）；
 * 中性 ＝ `undefined`（回落默认，交互语言不吃身份色）。
 */
export function identityDotColor(c: IdentityFaceColor): string | undefined {
  if (c.kind === 'solid') return identityColorCss(c.color)
  if (c.kind === 'ring') return identityColorCss(c.colors[0]!)
  return undefined
}

/**
 * 块标**外环**的渐变：≥2 个有色标签时按 `_tags` 序的 conic——
 * 点保持可读（主标签的身份），环说「不止一个」。恰 2 个时读作双色环。
 */
export function identityRingGradient(c: IdentityFaceColor): string | undefined {
  if (c.kind !== 'ring') return undefined
  const stops = c.colors.map((k) => identityColorCss(k)).join(', ')
  return `conic-gradient(from 0deg, ${stops})`
}
