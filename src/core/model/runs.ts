/**
 * **行内内容 ＝ run 序列**（纯函数层，零 DOM、零持久化）。
 *
 * 一个块的正文不是一根字符串，而是一列 run：文本段（`text`）与行内原子
 * （`ref` 引用／`link` 外链／`asset` 资产）。原子是**不可分节点**——它没有「半格」，
 * 位置由邻居天然携带，所以不需要任何偏移映射机制；格式（粗体等）是 run 上的
 * 属性集合，编辑文本时格式跟着 run 走，天然粘性。
 *
 * ## 两套坐标（本文件所有 `start/end/off` 参数都要先问自己用的是哪套）
 *
 * | 坐标 | 定义 | 谁在用 |
 * |---|---|---|
 * | **plain 偏移** | 文本字符数 ＋ 每个原子算 1 格（与 DOM 展示同一坐标系） | 选区/光标/IME、run 切片、anno.range |
 * | **投影偏移** | `plainText(content)` 里的位置（原子贡献 0） | quote 引文快照（exact 必须是投影的子串） |
 *
 * 两者在有原子的块上不相等——`projectOff`/`projectRange` 负责换算，别手算。
 *
 * ## 归一化（幂等，可测断言）
 *
 * 相邻同形 text run（同 marks）合并、空文本段清除、marks 按固定键序重建、
 * asset run 永不携带 marks（格式对位图/文件没有视觉对应物）。所有写入口的产出
 * 都经过 `normalizeRuns`，于是「库里的内容只有一种等价形状」。
 */
import { uuidv7Hex } from './ids.ts'
import { sameValue } from '../infra/same-value.ts'
import { isRefFlavor, type RefFlavor } from './ref-flavor.ts'

/* ------------------------------------------------------------- marks 形状 */

/**
 * 颜色槽：默认路径只存槽名（槽名 → `--ui-ink-*`／`--ui-bg-*` → `--c-*` 的链住在 CSS）；
 * 自由色存 hex 字面——显式动作，颜色值进正文意味着主题改不动它（登记过的代价）。
 */
export type ColorSlot = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'violet' | 'gray'
export const COLOR_SLOTS: readonly ColorSlot[] = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'gray']

/**
 * 颜色槽的 CSS 值，给 CSS 选择器够不着的地方用。逐个写全、不拼名字：身份色是另一套名字
 * （那边叫 purple、没有 gray），拼出来的变量不存在时画面只会悄悄没颜色。
 */
export const COLOR_SLOT_CSS: Readonly<Record<ColorSlot, { ink: string; bg: string }>> = {
  red: { ink: 'var(--ui-ink-red)', bg: 'var(--ui-bg-red)' },
  orange: { ink: 'var(--ui-ink-orange)', bg: 'var(--ui-bg-orange)' },
  yellow: { ink: 'var(--ui-ink-yellow)', bg: 'var(--ui-bg-yellow)' },
  green: { ink: 'var(--ui-ink-green)', bg: 'var(--ui-bg-green)' },
  blue: { ink: 'var(--ui-ink-blue)', bg: 'var(--ui-bg-blue)' },
  violet: { ink: 'var(--ui-ink-violet)', bg: 'var(--ui-bg-violet)' },
  gray: { ink: 'var(--ui-ink-gray)', bg: 'var(--ui-bg-gray)' },
}

/** 用户自定义色的形状：`#rrggbb`（大小写都收，写侧/选择器统一小写） */
export function isHexColor(v: unknown): boolean {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
}

/**
 * 值轴的合法值：**板槽名 ∪ hex 字面**（与块身份色 `_color` 同口径）。
 * 封闭板是默认路径（预调可读的保证只对它成立）；hex（自由色）是显式动作，
 * 可读性没有预调兜底、主题改不动颜色字面量，是登记过的代价。坏值归一化时剥掉。
 */
export type ColorMarkValue = ColorSlot | string

export function isColorMarkValue(v: unknown): v is ColorMarkValue {
  return isColorSlot(v) || isHexColor(v)
}

/**
 * 颜色**轴**：一块文字同时可以有字色和背景色，两轴各自单值。
 * 放在这里而不是每个 UI 各写一遍 `'ink' | 'bg'`：绑定表的呈现元数据、命令参数、
 * 气泡的展开态、`activeMarks` 的 `轴:槽` 描述符说的是同一件事。
 */
export type ColorAxis = 'ink' | 'bg'

export function isColorSlot(x: unknown): x is ColorSlot {
  return typeof x === 'string' && (COLOR_SLOTS as readonly string[]).includes(x)
}

/**
 * **marks ＝ 映射**：键是可叠加的维度，值是该维度上的位置。
 *
 * 布尔轴（bold/italic/underline/strike/code）只能为 `true`：这些是能同时生效的
 * 独立 CSS 属性，互不排斥。值轴（ink/bg）是**单值**：一段字不能同时是两种字体色，
 * 于是 `{ink:'red', ink:'blue'}` 这个形状写不出来 —— 互斥是结构性的，不需要兜底规则。
 * 旧 `highlight` 退役成 `bg:'yellow'`：映射里表达不了「高亮与背景黄」并存，
 * 也就不会出现两个黄、清一个不清另一个的不报错坏法。
 *
 * 扩展一种格式＝加一个键，不是加一条互斥规则、不是加四处 switch。
 */
export interface Marks {
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  code?: true
  ink?: ColorMarkValue
  bg?: ColorMarkValue
}

export type MarkKind = keyof Marks

/** 值轴：这些键要带一个槽名（不是布尔） */
export const MARK_VALUE_KINDS: readonly MarkKind[] = ['ink', 'bg']

/**
 * **固定键序**：`normMarks` 按它重建对象。
 * ⚠️ 不是可选的：`sameRuns` 靠 `JSON.stringify` 比对，对象 key 序＝插入序 ⇒
 * 不按固定序重建，等价内容会有多种字节形状，DOM 每次同步都会白发一次空写。
 */
export const MARK_KINDS: readonly MarkKind[] = ['bold', 'italic', 'underline', 'strike', 'code', 'ink', 'bg']

/** 一次格式操作：恰好一个键（布尔轴为 `true`，值轴为槽名或 hex）。`toggleMark` 取第一个键。 */
export type MarkPatch = Partial<Marks>

type MarkCell = [MarkKind, true | ColorMarkValue]

/** 取出 patch 里那一格（恰好一个键的约定由调用方保证，这里只按固定序取第一个）。 */
function onePatch(patch: MarkPatch): MarkCell | null {
  for (const k of MARK_KINDS) {
    const v = patch[k]
    if (v !== undefined) return [k, v]
  }
  return null
}

/**
 * 一个 marks 映射 → 描述符数组（布尔轴 `'bold'`，值轴 `'ink:red'`）。
 * 按压态、诊断枚举、信息浮层都读这一份投影，别各自拼一遍字符串。
 */
export function markDescriptors(marks: Marks | undefined): string[] {
  if (!marks) return []
  const out: string[] = []
  for (const k of MARK_KINDS) {
    const v = marks[k]
    if (v === undefined) continue
    out.push(v === true ? k : `${k}:${v}`)
  }
  return out
}

/* ------------------------------------------------------------- run 形状 */

export interface TextRun {
  t: 'text'
  v: string
  /** 格式映射；没有格式就不写这个键 */
  marks?: Marks
  cloze?: string
}

/**
 * **挖空**（`cloze`）：这一段是一张填空卡的答案，值是那张卡的 id。
 *
 * 它是 run 的独立一格，不进 `Marks`：公式与资产不许带格式，却可以是答案。
 * 相邻多段（粗体＋公式＋文字）共用同一个 id ＝ 同一张卡。
 * ⚠️ id 是复习记录的钥匙，不许按序号现编：删掉前一处挖空会让后面的卡全部串号。
 */

/** 闪卡箭头的方向：正面→背面／反过来／两个方向各一张 */
export type CardDir = 'forward' | 'back' | 'both'
export const CARD_DIRS: readonly CardDir[] = ['forward', 'back', 'both']

/**
 * 闪卡箭头 run：左边是正面，右边（或下级）是背面。
 *
 * 有这一枚 ＝ 这一行是一张卡，没有第二个「是不是卡片」的标记。
 * 它的 `id` 就是卡的身份：拆行、合并、搬走都跟着这一枚走，复习记录因此不丢。
 */
export interface CardRun {
  id: string
  t: 'card'
  dir: CardDir
}

/**
 * 引用 run：指向另一个块。
 *
 * - `to` 可选：解析不到目标就是没有目标（dangling 是派生态，不造假 id）；
 * - `flavor` 是**这一次露面的显式意图**（`'tag'` 行内标签／`'obj'` 实例胶囊）；
 *   缺省＝普通页/块引用。历史 `'#'` 由升级迁移一次性合并成 `'tag'`/`'obj'`，不再是当前形状。
 * - `label` 与 `anchor` 是**两个文本键，回答两个不同的问题**（别合并、别互相代替）：
 *     · `anchor` —— 「用户想让**这一处**叫什么」（内容，与 `LinkRun.v` 同族）。
 *       有它就覆盖目标现算出来的名字；它属于**这一枚 run**，不属于任何块的正文。
 *     · `label`  —— 「目标删了以后它叫什么」（**插入时刻**的名字快照，
 *       只在 dangling 且没有 anchor 时兜底显示）。
 *
 * ⚠️ 为什么不用 `label` 兼作锚文本：四条插入路径都全量写 `label` 快照，一旦判据
 *    改成「有 label 就显示」，既有引用会**冻在插入那一刻的名字上**，改名不再跟随——
 *    那是一次静默的行为变化。两个键分家之后，改名仍靠解析传播（身份在 `_aliases`），
 *    anchor 不是第二份身份答案，只是这一处的显示内容。
 *
 * ⚠️ 显示名的链只有一条（在 `core/ref.ts` 的 `resolveRef`）：目标在 ⇒ `anchor ?? 现算名`；
 *    目标没了 ⇒ `anchor ?? label`。别在任何读路径上另写一分优先级。
 */
export interface RefRun {
  id: string
  t: 'ref'
  to?: string
  flavor?: RefFlavor
  label?: string
  /** 这一处引用的锚文本（用户显式写的显示名）；写空串 ＝ 不写这个键 */
  anchor?: string
  /**
   * 日期引用的日期（`YYYY-MM-DD`）。
   *
   * 日期天的 id 由日期确定性派生，所以引用可以在那天还没有块时就落库；块将来物化
   * 时用同一个 id 自动接上。`to` 仍写那个派生 id（反链/关系边按 id 走），`date`
   * 只在目标缺席时兜底显示与点击落点——它不参与身份，不是第二份目标答案。
   */
  date?: string
  marks?: Marks
  cloze?: string
}

/**
 * 外链 run：`v` 是显示文本，`url` 是目标。外链不产生块间边。
 *
 * `title` 是**这一处链接的说明**（Markdown 的 `[文本](地址 "说明")`，HTML 的 `title`）：
 * 它是随链接一起带来的作者数据，不是显示文本的一部分（显示文本在 `v`），也不进
 * `plainText` / 搜索正文——复制/导出时原样带回，Qua 里不另造一套编辑面。
 * 同一个地址在不同出现处可以带不同的说明 ⇒ 它住 run，不住 URL。
 */
export interface LinkRun {
  id: string
  t: 'link'
  v: string
  url: string
  title?: string
  marks?: Marks
  cloze?: string
}

/**
 * 资产 run：**行内指向一份资产**（图片是 v1 唯一的入口，形状不锁死图片）。
 *
 * `asset` 是内容 hash，不是载荷：字节住在资产库，行内内容只留地址——
 * 否则同一次粘贴会在正文里留两份二进制，改一处就与另一处分叉。
 * `label` 是插入时的文件名快照（同 `RefRun.label`）。
 *
 * 为什么 `state` / `w` / `h` 都不在这里：它们是**同一份字节的属性**，由资产库的索引
 * 回答（`AssetView`）。在 run 上再存一份，就是同一件事的第二个答案 —— 两份能不一致，
 * 而不一致时没有任何一层会报错（比如「图实际是 96×60，正文里写着 800×600」）。
 *
 * ⚠️ 唯一不许携带 marks 的 run：格式对位图/文件都没有对应物，
 *    「技术上能盖上」不构成开禁的理由。
 */
export interface AssetRun {
  id: string
  t: 'asset'
  /** 资产的内容 hash（SHA-256 小写 hex）；字节不在这里 */
  asset: string
  /** 插入时的文件名快照；只在资产缺失时兜底显示 */
  label?: string
  cloze?: string
}

/**
 * 数学式 run：TeX 源就是内容，渲染只是投影。
 *
 * `display` 是**布局**，不是第二种数学：行内 `$x$` 与块级 `$$x$$` 是同一枚 run
 * 的两种排法。数学块的典型形状是 content 恰好一枚 `display:true` 的 MathRun——
 * 类型只声明骨架，源仍住 run 里，复制、搜索、撤销都只有一份。
 *
 * ⚠️ 与 AssetRun 同一条：数学式不携带 marks。公式内部是 TeX 的作用域，
 *    正文的粗体/颜色没有对应物；把 marks 挂上去只会在渲染时被静默丢掉。
 */
export interface MathRun {
  id: string
  t: 'math'
  /** TeX 源（不含定界符；定界符是投影，不是内容） */
  tex: string
  /** 块级排法；缺省＝行内 */
  display?: true
  cloze?: string
}

/** 一个 run。判别键 `t` 开放扩展（插件自定义种类从这型往外长）。 */
export type Run = TextRun | RefRun | LinkRun | AssetRun | MathRun | CardRun

/** 带身份的 run（原子节点：编辑器按不可分元素对待）。 */
export type RunWithId = RefRun | LinkRun | AssetRun | MathRun | CardRun

/** 这一段属于哪张填空卡；箭头不能被挖空 */
export function clozeOf(r: Run): string | undefined {
  return r.t === 'card' ? undefined : r.cloze
}

/** 给一段换挖空 id（`undefined` ＝ 取消挖空）；箭头原样返回 */
export function withCloze(r: Run, cloze: string | undefined): Run {
  if (r.t === 'card' || r.cloze === cloze) return r
  const { cloze: _old, ...rest } = r
  return (cloze === undefined ? rest : { ...rest, cloze }) as Run
}

/** 一块的行内内容。空块 ＝ `[]`。 */
export type Content = readonly Run[]

export function isAtomicRun(r: Run): r is RunWithId {
  return r.t !== 'text'
}

/* ------------------------------------------------------------- anno 形状 */

/**
 * **可引用区间**（按需物化）：只有「被别处引用」时才存在，住所在块上。
 *
 * 抗失效三层：
 * ① `range` 位置锚（plain 偏移对，**缓存**——文本变了它可以漂，漂了靠②找回）；
 * ② `quote` 引文快照（`exact` 是 `plainText` 投影的子串，`prefix/suffix` 是上下文）；
 * ③ `version`（并发下的版本状态；本地单写者阶段用不到，留给协作）。
 *
 * `id` 全局唯一且**不许换**：它是别人引用的地址，换 id ＝ 静默杀死那些引用。
 */
export interface Anno {
  id: string
  range: { start: number; end: number }
  quote?: { exact: string; prefix: string; suffix: string }
  version?: number
}

/* ------------------------------------------------------------- 投影 */

/**
 * `plainText`＝text run 的 `v` 依序 join。ref/link/asset/math **不进投影**——
 * 它们不是文本流的一部分。
 *
 * ⚠️ **math 是例外中的例外**：它的源是作者写的字，但它的长度不等于 1 格，
 *    塞进 `plainText` 会让 `plainText.length !== plainLen`（引文/选区偏移全坏）。
 *    所以它只在**呈现/复制/搜索**投影里出现（`summaryText`／`copyTextOf`／
 *    `authoredTextOf`），不在这里。别把「不在这里」误读成「不是内容」。
 */
export function plainText(content: Content): string {
  let out = ''
  for (const r of content) if (r.t === 'text') out += r.v
  return out
}

/**
 * **数学源投影**：这一行里所有 `MathRun` 的 TeX 源（`\n` 连接）。
 *
 * 给「这块里有没有这段公式」的读者用（搜索、`{text}`、块脸兜底）。它不是
 * `plainText` 的一部分——那个是坐标投影，见上；这是内容投影。
 */
export function mathTextOf(content: Content): string {
  let out = ''
  for (const r of content) {
    if (r.t !== 'math' || r.tex === '') continue
    out = out === '' ? r.tex : `${out}\n${r.tex}`
  }
  return out
}

/**
 * 逐 run 的**只读访问器**：给呈现摘要、复制、序列化这类冷路径用。
 *
 * 为什么不拿它重写 `plainText`：后者在每一次按键的坐标路径上，热路径保持紧循环；
 * 而「新增一种 run 类型时，每个 reader 各补一格」的重复只发生在冷路径。
 * 访问器只回答「按序遇到什么」，拼接策略仍归每个读者自己（摘要保留空格、复制加 `#`）。
 *
 * 字段可选是刻意的：读者可以只关心其中几类（摘要不关心 `anchor`）。但**「不关心」
 * 必须是一次显式的省略**，不能是「忘了补」——所以 `visitRuns` 的 switch 以
 * `never` 收尾：新增一种 run 类型时这里先红，逼迫实现者回答「这一类读者要不要它」。
 */
export interface RunVisitor {
  text?: (v: string, marks: Marks | undefined) => void
  ref?: (r: RefRun) => void
  link?: (r: LinkRun) => void
  asset?: (r: AssetRun) => void
  math?: (r: MathRun) => void
  card?: (r: CardRun) => void
}

export function visitRuns(content: Content, visitor: RunVisitor): void {
  for (const r of content) {
    switch (r.t) {
      case 'text':
        visitor.text?.(r.v, r.marks)
        break
      case 'ref':
        visitor.ref?.(r)
        break
      case 'link':
        visitor.link?.(r)
        break
      case 'asset':
        visitor.asset?.(r)
        break
      case 'math':
        visitor.math?.(r)
        break
      case 'card':
        visitor.card?.(r)
        break
      default: {
        // 漏补一种 run 时**编译报错**，而不是静默跳过它。
        // 静默跳过读起来和「这一类读者本来就不关心」一模一样，但前者是 bug。
        const unhandled: never = r
        void unhandled
      }
    }
  }
}

/** plain 偏移总量（文本字符数 ＋ 原子各 1 格）。选区/光标/切片都以它为长度。 */
export function plainLen(content: Content): number {
  let n = 0
  for (const r of content) n += r.t === 'text' ? r.v.length : 1
  return n
}

/** 空内容判定（空块）。等价 `plainLen(content) === 0`，但不用数长度。 */
export function isEmptyContent(content: Content): boolean {
  return content.length === 0
}

/** 视觉空白：空白字符与零宽站位字符（空格行在用户眼里仍是空行） */
const BLANK_TEXT_RE = /^[\s\u200B-\u200D\u2060\uFEFF]*$/u

/**
 * **视觉上看不见内容**：没有原子，文字只有空白／零宽字符。
 *
 * 与 `isEmptyContent` 分开：后者是模型结构空（空格仍是内容，关系/占位仍按它判），
 * 这条只服务「一眼看过去是不是空行」的呈现判据（块标静息隐藏）。
 */
export function isBlankContent(content: Content): boolean {
  for (const r of content) {
    if (r.t !== 'text' || !BLANK_TEXT_RE.test(r.v)) return false
  }
  return true
}

/**
 * **这一行只放着一张图**时返回它的 hash，否则 `null`。
 *
 * 两处读者，都是**动作的准入**，不是块的形状：
 *   · 「行内图 → 图片块」的转换准入（这一行没有别的字，才谈得上「把它提成一块」）；
 *   · 转换时把 hash 搬到 `_asset`。
 *
 * ⚠️ **不许用它推断块级形状**：块级图永远有自己的类型（`core/asset`）——
 *    「正文恰好一枚图片原子」只是**可以转换**的意思，不是「这一块已经是图片块」。
 *    空文本段（打字留下的空格）不算「别的字」，否则尾巴上一个空格就把入口变灰。
 */
export function assetOnlyHashOf(content: Content): string | null {
  let hash: string | null = null
  for (const r of content) {
    if (r.t === 'text') {
      if (r.v.trim() === '') continue
      return null
    }
    if (r.t !== 'asset' || hash !== null) return null
    hash = r.asset
  }
  return hash
}

/* ------------------------------------------------------------- 归一化 */

/**
 * marks 归一化：非法键剥掉、值轴验「槽名 ∪ hex」、按固定键序重建。
 * **查询条件复用它**（`{mark}` 原子的 canonical 形状）——条件里的 marks 与
 * run 上的 marks 是同一份词汇，归一化口径只能有一份，否则 `specKey` 会分叉。
 */
export function normMarks(marks: Marks | undefined): Marks | undefined {
  if (!marks) return undefined
  const out: Record<string, true | ColorMarkValue> = {}
  for (const k of MARK_KINDS) {
    const v = marks[k]
    if (v === undefined) continue
    if (MARK_VALUE_KINDS.includes(k)) {
      if (!isColorMarkValue(v)) continue
      // hex 统一小写：同一份自由色不许有两种字节形状（读回/选择器两条来路）
      out[k] = isHexColor(v) ? v.toLowerCase() : v
    } else {
      if (v !== true) continue
      out[k] = true
    }
  }
  return Object.keys(out).length === 0 ? undefined : (out as Marks)
}

/** 两个 marks 映射等价（归一化后结构比较）。 */
function sameMarks(a: Marks | undefined, b: Marks | undefined): boolean {
  return sameValue(normMarks(a), normMarks(b))
}

function withoutMarks<T extends object>(r: T): T {
  if (!('marks' in r) || (r as { marks?: Marks }).marks === undefined) return r
  const copy = { ...r } as T & { marks?: Marks }
  delete copy.marks
  return copy
}

/**
 * 归一化：相邻同形 text run 合并、空文本段清除、marks 按固定键序重建、
 * asset 的 marks 剥掉。**幂等**（`normalizeRuns(normalizeRuns(x))` 逐字节相等）——
 * 这条是写入口的纪律：库里永远只存规范形态，「碰过但没改」才可能被识别出来。
 */
export function normalizeRuns(content: Content): Run[] {
  const out: Run[] = []
  for (const r of content) {
    if (r.t === 'text') {
      if (r.v === '') continue
      const marks = normMarks(r.marks)
      const last = out[out.length - 1]
      if (last?.t === 'text' && last.cloze === r.cloze && sameMarks(last.marks, marks)) {
        last.v += r.v
        continue
      }
      out.push(textRunOf(r.v, marks, r.cloze))
      continue
    }
    if (r.t === 'asset') {
      // 红线：格式不上资产 run。写入时剥掉，不靠每个调用方自觉。
      out.push(withoutMarks(r))
      continue
    }
    if (r.t === 'link') {
      // 链接的形状固定键序：`sameRuns` 靠 `JSON.stringify` 比字节，键序不同＝假写。
      // 空说明不落键（缺席与空串是同一件事）。
      const marks = normMarks(r.marks)
      const link: LinkRun = { id: r.id, t: 'link', v: r.v, url: r.url }
      if (r.title !== undefined && r.title !== '') link.title = r.title
      if (marks !== undefined) link.marks = marks
      if (r.cloze !== undefined) link.cloze = r.cloze
      out.push(link)
      continue
    }
    if (r.t === 'math') {
      // 与资产同一条红线：数学式没有正文格式；写入时剥掉，不靠调用方自觉。
      out.push(withoutMarks(r))
      continue
    }
    if (r.t === 'card') {
      out.push({ id: r.id, t: 'card', dir: r.dir })
      continue
    }
    if ((r as { t: string }).t !== 'ref') {
      // 未知种类不归本版理解：原样透传（前向兼容；别拿本版的 marks 词表去剥未来 run 的字段）
      out.push(r)
      continue
    }
    const marks = normMarks(r.marks)
    out.push(marks === undefined ? withoutMarks(r) : ({ ...r, marks } as RunWithId))
  }
  return out
}

/** 内容等价（按归一化形态比）。DOM 同步用：「碰过但没改」不值得发一次写。 */
export function sameRuns(a: Content, b: Content): boolean {
  return sameValue(normalizeRuns(a), normalizeRuns(b))
}

/**
 * 来源文本 → **块的一行**：空白段（换行、制表、连续空格）折成一个空格，去首尾。
 *
 * 块的行是一行（`content` 恒等于大纲里那一行）；跨行划选、区域 OCR 这类来源
 * 在**面这一侧**过这一步，写入口才不必替来源猜「哪些换行是段落」。
 * 只压空白、不改字序——行结构由块来给，来源只负责字。
 */
export function singleLineOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 一段纯文本 → text run（空串 → 空内容）。新块/粘贴/程序化写入的入口。 */
export function textRuns(v: string, marks?: Marks, cloze?: string): Run[] {
  return v === '' ? [] : [textRunOf(v, normMarks(marks), cloze)]
}

/** 文本 run 的唯一构造点（键序固定：`sameRuns` 按字节比） */
function textRunOf(v: string, marks: Marks | undefined, cloze: string | undefined): TextRun {
  return { t: 'text', v, ...(marks ? { marks } : {}), ...(cloze !== undefined ? { cloze } : {}) }
}

/** 一枚数学式 run（新块/插入命令的唯一构造点；`display` 只表示布局）。 */
export function mathRunOf(tex: string, display = false): MathRun {
  return { id: uuidv7Hex(), t: 'math', tex, ...(display ? { display: true as const } : {}) }
}

/** 箭头的字面（屏幕、摘要、复制、导出同一份） */
export const CARD_ARROW: Readonly<Record<CardDir, string>> = { forward: '→', back: '←', both: '↔' }

/** 点一下箭头换到的下一个方向 */
export function nextCardDir(dir: CardDir): CardDir {
  return CARD_DIRS[(CARD_DIRS.indexOf(dir) + 1) % CARD_DIRS.length]!
}

/** 一枚闪卡箭头（写卡入口的唯一构造点） */
export function cardRunOf(dir: CardDir = 'forward'): CardRun {
  return { id: uuidv7Hex(), t: 'card', dir }
}

/** 把区间 `[start, end)` 标成一处挖空（`cloze` 为 `undefined` ＝ 取消）。箭头不参与。 */
export function setCloze(content: Content, start: number, end: number, cloze: string | undefined): Run[] {
  return normalizeRuns([
    ...sliceRuns(content, 0, start),
    ...sliceRuns(content, start, end).map((r) => withCloze(r, cloze)),
    ...sliceRuns(content, end, plainLen(content)),
  ])
}

/** 一处挖空的几段：合并过的挖空在一行里不连着 */
export function clozePartsOf(content: Content, id: string): Run[][] {
  const out: Run[][] = []
  let open = false
  for (const r of content) {
    const mine = clozeOf(r) === id
    if (mine && open) out.at(-1)!.push(r)
    else if (mine) out.push([r])
    open = mine
  }
  return out
}

/* ------------------------------------------------------- run 定位 */

export interface RunCursor {
  /** run 下标（`content[cursor.index]`） */
  index: number
  /** run 内偏移：text ＝ 字符数；原子 ＝ 0（前缘）或 1（后缘） */
  inner: number
}

/**
 * plain 偏移 → run 游标。**派生量**：算出来就用、不持久化——
 * 真正存着的只有 content 本身，任何「当前光标在哪个 run」都是现算的。
 *
 * 边界约定：偏移落在原子**前缘**（`inner: 0`）算命中该原子，
 * 落在**后缘**（`inner: 1`）移到下一个 run。
 */
export function locateCursor(content: Content, off: number): RunCursor {
  const len = plainLen(content)
  const o = Math.max(0, Math.min(off, len))
  let acc = 0
  for (let i = 0; i < content.length; i++) {
    const r = content[i]!
    const w = r.t === 'text' ? r.v.length : 1
    if (o < acc + w) return { index: i, inner: o - acc }
    acc += w
  }
  if (content.length === 0) return { index: 0, inner: 0 }
  const last = content[content.length - 1]!
  return { index: content.length - 1, inner: last.t === 'text' ? last.v.length : 1 }
}

/**
 * plain **格位** → 占着这一格的 run（文本格 ＝ 它所在的 text run；原子格 ＝ 那枚原子）。
 *
 * 与 `locateCursor` 的差别：游标回答「光标在这个 run 的哪个位置」（偏移落在原子
 * 后缘会钳到末 run），这里回答「第 `cell` 格本身是什么」——删除键的接管判据要的
 * 是后者：⌫ 删的是光标**前一格**、Delete 删的是光标**这一格**，格上是不是原子
 * 一眼可判，不经过「后缘算不算命中」的边界约定。
 *
 * 格位越界（`cell < 0` 或落在总长之后）⇒ `null`。
 */
export function runAtCell(content: Content, cell: number): Run | null {
  if (cell < 0) return null
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      if (cell < acc + r.v.length) return r
      acc += r.v.length
      continue
    }
    if (acc === cell) return r
    acc += 1
  }
  return null
}

/* ------------------------------------------------------- 切片与拼接 */

/**
 * 取 plain 偏移区间 `[start, end)` 的内容为新的 run 序列。
 *
 * 原子不可分 ⇒ 它要么整枚在区间里（`cellStart >= start && cellEnd <= end`），
 * 要么整枚不在——不存在「半个原子」。文本在边界处截断。
 */
export function sliceRuns(content: Content, start: number, end: number): Run[] {
  const s = Math.max(0, start)
  const e = Math.min(end, plainLen(content))
  if (s >= e) return []
  const out: Run[] = []
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      const rs = acc
      const re = acc + r.v.length
      if (re > s && rs < e) {
        const seg = r.v.slice(Math.max(0, s - rs), Math.min(r.v.length, e - rs))
        out.push(...textRuns(seg, r.marks, r.cloze))
      }
      acc = re
      continue
    }
    const cell = acc
    if (cell >= s && cell + 1 <= e) out.push(r)
    acc = cell + 1
  }
  return out
}

/**
 * 在 plain 偏移处切成两半（拆块用）。切点落在原子上 ⇒ 原子归右半。
 *
 * 切在挖空中间 ⇒ 右半发新 id：两块共用一个 id 就是两张卡抢同一份复习记录。
 */
export function splitRuns(content: Content, off: number): [Run[], Run[]] {
  const o = Math.max(0, Math.min(off, plainLen(content)))
  const left = sliceRuns(content, 0, o)
  const right = sliceRuns(content, o, plainLen(content))
  const taken = new Set(left.map(clozeOf))
  const fresh = new Map<string, string>()
  return [left, right.map((r) => {
    const id = clozeOf(r)
    if (id === undefined || !taken.has(id)) return r
    if (!fresh.has(id)) fresh.set(id, uuidv7Hex())
    return withCloze(r, fresh.get(id))
  })]
}

/** 拼接两段内容（合并块用）：边界两侧同形的 text run 会并成一个。 */
export function joinRuns(left: Content, right: Content): Run[] {
  return normalizeRuns([...left, ...right])
}

/**
 * 替换 plain 偏移区间 `[from, to)`：插入一段纯文本（继承**左邻** text run 的
 * 格式——打字是延续，不是新起一段）或一列现成的 run。
 *
 * 被区间**完整覆盖**的原子整枚消失（区间盖住它就是一次显式删除），
 * 区间外的原子一个字节不动——「删旁边的字顺手吃掉引用框」在结构上不可能。
 */
export function spliceRuns(content: Content, from: number, to: number, insert: string | readonly Run[]): Run[] {
  const len = plainLen(content)
  const f = Math.max(0, Math.min(from, len))
  const t = Math.max(f, Math.min(to, len))
  const cloze = clozeAround(content, f, t)
  const ins: Run[] = (typeof insert === 'string' ? textRuns(insert, insertFrom(content, f)) : [...insert]).map((r) =>
    cloze !== undefined && clozeOf(r) === undefined ? withCloze(r, cloze) : r,
  )
  return normalizeRuns([...sliceRuns(content, 0, f), ...ins, ...sliceRuns(content, t, len)])
}

/**
 * 改动落在哪一处挖空**里面**：被替换的字全在同一处，或插入点两侧是同一处。
 *
 * 整段选中答案重打也算里面，否则改一次答案卡片就没了。紧贴挖空外沿的插入不算：
 * 挖完空接着写下一句话，不该被一起吞进答案。
 */
function clozeAround(content: Content, from: number, to: number): string | undefined {
  const at = (cell: number): string | undefined => {
    const r = runAtCell(content, cell)
    return r ? clozeOf(r) : undefined
  }
  if (from === to) {
    const left = at(from - 1)
    return left !== undefined && left === at(from) ? left : undefined
  }
  const first = at(from)
  if (first === undefined) return undefined
  for (let i = from + 1; i < to; i++) if (at(i) !== first) return undefined
  return first
}

/** 插入点左邻 text run 的格式（插入纯文本时继承它）。 */
function insertFrom(content: Content, off: number): Marks | undefined {
  const cur = locateCursor(content, off)
  // 光标在 text run 内部/后缘 ⇒ 延续它自己的格式（原子后缘不继承原子的格式）
  const r = content[cur.index]
  if (r && r.t === 'text' && cur.inner > 0) return r.marks
  // 前一个 run 是 text ⇒ 延续它（在原子前缘打字跟随上一段的格式）
  const prev = content[cur.index - 1]
  if (prev?.t === 'text') return prev.marks
  return undefined
}

/** 在 plain 偏移处插入一枚原子 run（插引用/图片的落点）。 */
export function insertRunAt(content: Content, off: number, run: RunWithId): Run[] {
  return spliceRuns(content, off, off, [run])
}

/** 按 run id 找原子。 */
export function runById(content: Content, runId: string): RunWithId | undefined {
  for (const r of content) if (isAtomicRun(r) && r.id === runId) return r
  return undefined
}

/** 按 run id 删掉一枚原子（popover 的「删除」入口）。文本不受影响；两侧同形段照常合并。 */
export function removeRunById(content: Content, runId: string): Run[] {
  return normalizeRuns(content.filter((r) => !isAtomicRun(r) || r.id !== runId))
}

/* ------------------------------------------------------- 格式运算 */

/** 能不能带格式：位图、公式、闪卡箭头都没有格式的对应物 */
export function isMarkable(r: Run): r is TextRun | RefRun | LinkRun {
  return r.t === 'text' || r.t === 'ref' || r.t === 'link'
}

/** 区间 `[start, end)` 是否已被 `patch` 那一格完全覆盖（决定 ⌘B 是加还是取消）。 */
export function isCovered(content: Content, patch: MarkPatch, start: number, end: number): boolean {
  const p = onePatch(patch)
  if (!p || start >= end) return false
  const [k, v] = p
  let acc = 0
  let sawRange = false
  let coveredAll = true
  for (const r of content) {
    if (r.t === 'text') {
      const rs = acc
      const re = acc + r.v.length
      if (Math.max(rs, start) < Math.min(re, end)) {
        sawRange = true
        if (r.marks?.[k] !== v) coveredAll = false
      }
      acc = re
      continue
    }
    const cell = acc
    if (cell >= start && cell + 1 <= end) {
      sawRange = true
      // 资产拿不了格式：区间里有它就永远「未全覆盖」⇒ toggle 走加的一支（它自己仍不动）
      if (!isMarkable(r) || r.marks?.[k] !== v) coveredAll = false
    }
    acc = cell + 1
  }
  return sawRange && coveredAll
}

/**
 * ⌘B 手感：那一格全覆盖 ⇒ 取消；否则 ⇒ 设成该值（值轴上就是换色）。按 run 序列运算：
 * 文本在边界拆 run、覆盖段改 marks；ref/link 整枚改（不可分 ⇒ 零拆分成本）；资产永远不动。
 */
export function toggleMark(content: Content, patch: MarkPatch, start: number, end: number): Run[] {
  const p = onePatch(patch)
  if (!p || start >= end) return normalizeRuns(content)
  const [k, v] = p
  const removing = isCovered(content, patch, start, end)
  const out: Run[] = []
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      const rs = acc
      const re = acc + r.v.length
      const os = Math.max(rs, start)
      const oe = Math.min(re, end)
      if (os >= oe) {
        out.push(r)
        acc = re
        continue
      }
      // 至多三段：左（不动）/ 中（覆盖，改格式）/ 右（不动）
      if (os > rs) out.push(...textRuns(r.v.slice(0, os - rs), r.marks, r.cloze))
      out.push(...textRuns(r.v.slice(os - rs, oe - rs), flipMarks(r.marks, k, v, removing), r.cloze))
      if (oe < re) out.push(...textRuns(r.v.slice(oe - rs), r.marks, r.cloze))
      acc = re
      continue
    }
    const cell = acc
    if (cell >= start && cell + 1 <= end && isMarkable(r)) {
      out.push({ ...r, marks: flipMarks(r.marks, k, v, removing) } as RunWithId)
    } else {
      out.push(r)
    }
    acc = cell + 1
  }
  return normalizeRuns(out)
}

/** 清掉区间上的**全部**格式（七个维度一起）。资产无格式可清，天然不动。 */
export function clearMarks(content: Content, start: number, end: number): Run[] {
  if (start >= end) return normalizeRuns(content)
  const out: Run[] = []
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      const rs = acc
      const re = acc + r.v.length
      const os = Math.max(rs, start)
      const oe = Math.min(re, end)
      if (os >= oe) {
        out.push(r)
        acc = re
        continue
      }
      if (os > rs) out.push(...textRuns(r.v.slice(0, os - rs), r.marks, r.cloze))
      out.push(...textRuns(r.v.slice(os - rs, oe - rs), undefined, r.cloze))
      if (oe < re) out.push(...textRuns(r.v.slice(oe - rs), r.marks, r.cloze))
      acc = re
      continue
    }
    const cell = acc
    if (cell >= start && cell + 1 <= end && r.t !== 'asset') {
      out.push(withoutMarks(r))
    } else {
      out.push(r)
    }
    acc = cell + 1
  }
  return normalizeRuns(out)
}

function flipMarks(marks: Marks | undefined, k: MarkKind, v: true | ColorMarkValue, removing: boolean): Marks | undefined {
  const next: Record<string, true | ColorMarkValue> = { ...(marks ?? {}) }
  if (removing) delete next[k]
  else next[k] = v
  return normMarks(next as Marks)
}

/**
 * 区间上**出现过**哪些格式（划选气泡的按压态：亮着的不一定是全覆盖）。
 * 描述符：布尔轴是键名（`'bold'`），值轴是 `键:槽`（`'ink:red'`）。
 */
export function marksInRange(content: Content, start: number, end: number): string[] {
  const out = new Set<string>()
  const add = (marks: Marks | undefined): void => {
    for (const d of markDescriptors(marks)) out.add(d)
  }
  let acc = 0
  for (const r of content) {
    if (r.t === 'text') {
      const re = acc + r.v.length
      if (Math.max(acc, start) < Math.min(re, end)) add(r.marks)
      acc = re
      continue
    }
    const cell = acc
    // 资产没有格式可报；写在这里只是让类型收窄，语义等价（它永远没有 marks）
    if (cell >= start && cell + 1 <= end && isMarkable(r)) add(r.marks)
    acc = cell + 1
  }
  return [...out].sort()
}

/* ------------------------------------------------------- 原子与边 */

/** 内容里的引用 run（按出现序）。指向边、行内标签露面都从这提取。 */
export function refRunsOf(content: Content): RefRun[] {
  const out: RefRun[] = []
  for (const r of content) if (r.t === 'ref') out.push(r)
  return out
}

/**
 * 复制内容并给所有原子发**新 id**。
 *
 * 复制的是内容不是身份：两枚同名引用是两个独立的行内原子，
 * 各自有自己的「诞生时刻」；共用水久 id 会让「按 run id 删这一枚」
 * 变成「删掉两枚」。挖空 id 同理：副本是一张新卡，从零学起。
 */
export function cloneRunsNewIds(content: Content): Run[] {
  const clozes = new Map<string, string>()
  return content.map((r) => {
    const copy = isAtomicRun(r) ? ({ ...r, id: uuidv7Hex() } as RunWithId) : { ...r }
    const old = clozeOf(copy)
    if (old === undefined) return copy
    if (!clozes.has(old)) clozes.set(old, uuidv7Hex())
    return withCloze(copy, clozes.get(old))
  })
}

/* --------------------------------------------------- 投影坐标换算 */

/** plain 偏移 → 投影偏移（原子贡献 0）。引文快照的坐标是投影，不是 plain。 */
export function projectOff(content: Content, off: number): number {
  const o = Math.max(0, Math.min(off, plainLen(content)))
  let plain = 0
  let proj = 0
  for (const r of content) {
    if (r.t === 'text') {
      const re = plain + r.v.length
      if (o <= re) return proj + (o - plain)
      proj += r.v.length
      plain = re
      continue
    }
    plain += 1
  }
  return proj
}

/**
 * 投影偏移 → plain 偏移（`projectOff` 的逆；`fromProjection(projectOff(x)) = x`
 * 对所有落在文本上的点成立）。「在纯文本里找到的位置」要拿回 run 序列上操作时用它。
 */
export function fromProjection(content: Content, projOff: number): number {
  let plain = 0
  let proj = 0
  for (const r of content) {
    if (r.t === 'text') {
      const re = plain + r.v.length
      const pe = proj + r.v.length
      if (projOff < pe || (projOff === pe && re === plainLen(content))) return plain + (projOff - proj)
      proj = pe
      plain = re
      continue
    }
    plain += 1
  }
  return plain
}

/**
 * 取 plain 区间的**引文快照**：`exact` 是 `plainText` 的子串、
 * `prefix/suffix` 各取 20 字上下文。选区里没有文本（纯原子）⇒ `null`：
 * 引文是文本的属性，没有文本就没有引文，不造空快照。
 */
export function projectRange(
  content: Content,
  start: number,
  end: number,
): { exact: string; prefix: string; suffix: string } | null {
  const plain = plainText(content)
  const ps = projectOff(content, Math.min(start, end))
  const pe = projectOff(content, Math.max(start, end))
  const exact = plain.slice(ps, pe)
  if (exact === '') return null
  return {
    exact,
    prefix: plain.slice(Math.max(0, ps - 20), ps),
    suffix: plain.slice(pe, pe + 20),
  }
}

/**
 * 从一个 plain 选区**物化一条 anno**（「引用这段」的落点）。
 *
 * `range` 用 plain 坐标（与选区同系，可直接缓存）；`quote` 用投影坐标换算出来
 * （`exact` 恒为投影子串，永不与投影各说一套）。没有文本 ⇒ `null`——
 * 引用一段纯原子没有可定位的东西，走整块引用。
 */
export function mkAnno(content: Content, start: number, end: number): Anno | null {
  const quote = projectRange(content, start, end)
  if (!quote) return null
  return { id: uuidv7Hex(), range: { start: Math.min(start, end), end: Math.max(start, end) }, quote }
}

/* ------------------------------------------------------- 形状校验 */

/** 落盘形状校验：marks 是「key 表 × 每 key 一个值判据」，不是扁平字符串白名单。 */
function isMarks(x: unknown): x is Marks {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const o = x as Record<string, unknown>
  for (const k of Object.keys(o)) {
    if (!(MARK_KINDS as readonly string[]).includes(k)) return false
    const v = o[k]
    if (MARK_VALUE_KINDS.includes(k as MarkKind)) {
      if (!isColorSlot(v)) return false
    } else if (v !== true) {
      return false
    }
  }
  return true
}

/** 落盘形状校验用：这真的是一个合法 run 吗（资产带 marks 一律判非法）。 */
export function isRun(x: unknown): x is Run {
  if (!x || typeof x !== 'object') return false
  const r = x as Record<string, unknown>
  if (r.marks !== undefined && !isMarks(r.marks)) return false
  if (r.cloze !== undefined && (typeof r.cloze !== 'string' || r.cloze === '')) return false
  switch (r.t) {
    case 'text':
      return typeof r.v === 'string'
    case 'ref':
      return (
        typeof r.id === 'string' &&
        (r.to === undefined || typeof r.to === 'string') &&
        (r.label === undefined || typeof r.label === 'string') &&
        (r.anchor === undefined || typeof r.anchor === 'string') &&
        (r.date === undefined || (typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date))) &&
        (r.flavor === undefined || isRefFlavor(r.flavor))
      )
    case 'link':
      return (
        typeof r.id === 'string' &&
        typeof r.v === 'string' &&
        typeof r.url === 'string' &&
        (r.title === undefined || typeof r.title === 'string')
      )
    case 'asset': {
      /**
       * 资产 run 只存地址与名字快照：带 marks、带 bytes、把 state 落盘都判非法。
       * `w`/`h` 同理 —— 那是**这份字节的属性**，由资产索引回答；写在 run 上就是第二份答案。
       */
      if (r.marks !== undefined || r.bytes !== undefined || r.state !== undefined) return false
      if (r.w !== undefined || r.h !== undefined) return false
      return typeof r.id === 'string' && typeof r.asset === 'string' && (r.label === undefined || typeof r.label === 'string')
    }
    case 'math':
      // 数学式也没有 marks：格式属于 TeX 作用域；`display` 只有 true/缺席两态。
      return (
        r.marks === undefined &&
        typeof r.id === 'string' &&
        typeof r.tex === 'string' &&
        (r.display === undefined || r.display === true)
      )
    case 'card':
      return (
        r.marks === undefined &&
        r.cloze === undefined &&
        typeof r.id === 'string' &&
        (CARD_DIRS as readonly unknown[]).includes(r.dir)
      )
    default:
      return false
  }
}

/** 落盘形状校验用：这是一条合法 anno 吗。 */
export function isAnno(x: unknown): x is Anno {
  if (!x || typeof x !== 'object') return false
  const a = x as Record<string, unknown>
  if (typeof a.id !== 'string' || !a.range || typeof a.range !== 'object') return false
  const rg = a.range as Record<string, unknown>
  if (typeof rg.start !== 'number' || typeof rg.end !== 'number') return false
  if (a.quote !== undefined) {
    const q = a.quote as Record<string, unknown>
    if (!q || typeof q !== 'object') return false
    if (typeof q.exact !== 'string' || typeof q.prefix !== 'string' || typeof q.suffix !== 'string') return false
  }
  return a.version === undefined || typeof a.version === 'number'
}
