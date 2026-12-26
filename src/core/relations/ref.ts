/**
 * **引用解析 ＋ 呈现标签**（`RefResolver` 接缝）：行内原子显示什么、整块读作什么，
 * 都由**目标当前的状态**决定。
 *
 * 为什么它必须存在：引用如果显示插入时的快照，目标一改名，链接上挂的就是过期的字——
 * 双链里「改名要能传播」这件事只能靠**渲染时解析**，不能靠「改名时批量回去改一遍原子」
 * （后者一有第二处写入路径就会漏，而且撤销时还要反向再改一遍）。
 *
 * ⇒ 显示名**一律现算**，上面再叠一层用户覆盖（`RefRun.anchor`）：
 *   有 anchor 就显示 anchor（用户明确指定这一处叫什么），否则才是现算出来的名字。
 * ⇒ `Atom.label` 降级为 **fallback**：只有「目标找不到、且没有 anchor」时才用它
 *   （那时它是插入时刻的字，是用户关于这一指唯一还可能记得的信息）。
 * ⇒ `state` 是**派生**、不落盘：能不能解析到由「此刻森林里有没有这块」决定，
 *    存一份下来只会得到一个可能与事实不符的第二份真相。
 *
 * 块级标签（`blockLabel`）是原子级解析的**顶层**：一行只有一枚引用时，
 * 「这块读作什么」的答案就是那枚引用解析出来的名字——它跟引用 chip 是同一个问题，
 * 所以住在这里，而不是各呈现面（面包屑／卡片头／回收站行）各自再答一遍。
 *
 * ⚠️ 「按 id 找块」由调用方注入（`find`）：本文件零 DOM，也**不持有森林**
 *    —— 编辑器、popover、测试各自把「怎么找块」递进来，解析逻辑只有一份。
 */
import { t, type MsgId } from '../infra/msg.ts'
import { codeFaceOf, type CodeFace } from '../infra/code-lang.ts'
import { aliasLeaf, primaryAliasOf } from '../identity/alias.ts'
import { colorOfByFind, faceOfByFind } from '../identity/faces.ts'
import { isJournal, isJournalDate, journalDate, journalDateLabel } from '../identity/journal.ts'
import { ACTIVE_VIEW_PROP, blockTypeOf, CALLOUT_PROP, codeTextOf, hasIdentity, hasList, isAutomationBlock, isQueryBlock, LANG_PROP, prop, assetSourceOf, remoteUrlOf, VIEWS_PROP, type Block } from '../model/model.ts'
import { ASSET_TYPE, CODE_TYPE, DIVIDER_TYPE, isMathBlock, isQuoteContainer } from '../model/types.ts'
import { isEmbedBlock, resolveEmbed } from '../views/embed.ts'
import { calloutLabel, calloutTypesOf } from '../infra/callout.ts'
import { tagIdsOf } from '../identity/tags.ts'
import { CARD_ARROW, isEmptyContent, visitRuns, type AssetRun, type Content, type RefRun } from '../model/runs.ts'
import { hasRefFlavor, refRunKind, type RefFlavor, type RefTargetKind } from '../model/ref-flavor.ts'
import { mathBodyOf } from '../model/model.ts'
import { assetKindOf, isImageMime, type AssetView } from '../infra/assets.ts'
import { remoteMediaOf } from '../infra/remote-media.ts'

/** 解析结果：**显示名 ＋ 还能不能解析到**（`dangling` 不是错误，是状态；`pending` 是日期天尚未物化） */
export interface RefView {
  label: string
  /**
   * `resolved` ＝ 目标是块；`pending` ＝ 日期引用指向的日期天还没物化（身份由日期确定，
   * 不是坏引用）；`dangling` ＝ 目标确实不在了或从没有过 id。只有 dangling 画警告态。
   */
  state: 'resolved' | 'dangling' | 'pending'
  /**
   * 目标的身份，只给**呈现**用（行内 `#` 的三种样式：类／实例／普通引用）。
   * 省略 ⇒ 按普通引用处理；它不是落盘字段，也不是判定「能不能点开」的依据。
   */
  kind?: RefTargetKind
  /**
   * 目标身份色的 solid 值，只给**替身染色**用：chip 染目标色的同一信号，
   * 行内替身同一资格。取的是**脸的色半**（`colorOfByFind`，与块标点同一份判据
   * ——自己的显式 `_color`，或恰一个有色标签的借色；多色环取第一色，与点同）。
   * 省略 ＝ 目标中性 ⇒ 替身也中性（「无颜色」是合法态，不是错误态）。
   */
  color?: string
  /**
   * 目标块标的图标（脸的形半，与色同一资格）：状态图标缺席时进**替身前置图标**。
   * 结构旗里的 `hash` 不带：行内标签的 `#` 装饰本身就是那个信号，再画一枚是同一句话说两遍。
   * 省略 ＝ 目标无脸 ⇒ 替身不占位（图标是加分项，不是必需件）。
   */
  icon?: string
  /**
   * **块自己的状态图标**（与块行 gutter 同一枚：标签提名覆盖 ?? 块自己第一枚已填
   * 单值 select）：由视图层用字段表合并（`resolveRef` 不持有森林，与 `fields` 同一条路）。
   * 省略 ＝ 没有状态可显。只给呈现层占 idle 槽第一顺位用，不是落盘字段。
   */
  statusIcon?: string
  /**
   * **目标自己的名字**（不含 `anchor` 覆盖）：tooltip 这类「指向谁」的读点用它。
   *
   * `label` 回答「这一处读作什么」（anchor 优先），`targetLabel` 回答「它指向谁」——
   * 两者在用户改了显示名（尤其显示成 `*` 这类符号）之后会分叉，合并就会让悬停失去信息。
   * 只在 resolved 时给；dangling 没有可解析的目标名。
   */
  targetLabel?: string
  /**
   * 目标有没有任何字段（标签声明 ∪ 自有槽）——呈现层据此决定「有没有 body 可披露」。
   * 由视图层用 FieldTable 合并进来（`resolveRef` 只看块，不扫森林）；不是落盘字段。
   */
  fields?: boolean
}

/** 按 id 找块（整片森林；zoom 后引用目标可能在任意深度） */
export type FindBlock = (id: string) => Block | undefined

// ⚠️ 注入方要能解析**所有引用目标的种类**，不只块：引用可以锚在一段文字上
//   （目标 id 在索引里归到宿主块）。只按块 id 走森林的注入形状会把活引用判成
//    悬空——`store.find` 就是完整形状，别另写窄的；新增目标种类时把**全部注入点**
//    一起宽（编辑器 / 浮层 / 诊断 / 测试各注入各的，宽一处漏几处）。

/* ------------------------------------------------------- 呈现摘要与标签 */

/**
 * dangling／预算耗尽共用的兜底名：`anchor` 压过快照（用户显式指定的显示名最高）。
 * 快照是**插入时刻**的字，不是「用户最后见过的名字」——见 `resolveRef` 的取舍。
 */
function refSnapshot(a: { anchor?: string; label?: string }): string {
  const anchor = a.anchor === '' ? undefined : a.anchor
  return anchor ?? a.label ?? ''
}

/**
 * **别名/脚注标记的默认显示文字**：引用显示成 `*`。
 *
 * 它是排版里的脚注惯例：与正文同源（继承字色/字重）、不抢注意力。产品只给这一个
 * 预设符号；想要别的文字（`†`、`※`、自定义）走同一条输入框，不另立类型。
 * 住 `core`（不是 UI 常量）的理由：编辑器把引用换成「文本 + 标记」时用的也是它——
 * 那是内容形状的一部分，与「选择器里给什么预设」是同一句话。
 */
export const REF_MARKER = '*'

/**
 * **改名输入提交时真正要写的 `anchor`**：和「此刻显示的名字」相同 ⇒ 维持原状。
 *
 * 输入框预填的是**此刻显示的名字**（`anchor ?? 目标现算名`），所以「没改就回车」必须
 * 读成「不覆盖」而不是「把现算名冻成快照」——否则打开一次再确认，这一处就再也不
 * 跟随目标改名了。已有 anchor 且原样提交 ⇒ 原值（写入口自己判无变化、不产 op）。
 */
export function anchorWriteOf(anchor: string | undefined, shown: string, typed: string): string {
  const next = typed.trim()
  return next === shown.trim() ? (anchor ?? '') : next
}

/**
 * **这一枚引用能写什么锚文本**。
 *
 * 普通引用：任意文字（用户显式命名这一处）。
 * 行内标签（`flavor:'tag'`）与显式胶囊（`'obj'`）：只允许**清空**。插入时可以读点名的别名——那一处是散文，
 * 用用户熟悉的叫法；但事后不能变成任意字，否则会出现「写着 `#自定义` 却真指 `#咖啡`」。
 * 清空＝回到标签主名（数据面与筛选面一直读这个名字）。
 */
export function canWriteRefAnchor(run: { flavor?: RefFlavor }, text: string): boolean {
  return !hasRefFlavor(run) || text.trim() === ''
}

/**
 * **这一处显示的是目标自己的名字吗**——页引用的括号只在此时成立。
 *
 * 括号是页引用的种类记号，也是「这是目标的名字」的断言。用户写了显示名（alias）之后，
 * 显示的是**这一处的字**，不是目标的名字——尤其 `*`：`[[*]]` 会读成「一个叫 `*` 的页」。
 * 判据与 tooltip 同源：`label` 是这一处读作什么，`targetLabel` 是它指向谁；两者分叉
 * （且 resolved）⇒ 别名，不画括号。
 *
 * dangling 没有目标名：有 anchor 是别名（不画），没有 anchor 是快照（仍画）。
 */
export function showsTargetName(
  run: { anchor?: string },
  view?: Pick<RefView, 'state' | 'label' | 'targetLabel'>,
): boolean {
  if ((run.anchor ?? '') === '') return true
  return view?.state === 'resolved' && view.label === view.targetLabel
}

/**
 * 同一列 run 按用途读成文本：摘要、复制，以及搜索路径（在摘要上标出普通块引用）。
 *
 * | 轴 | `display`（摘要） | `copy`（复制） |
 * |---|---|---|
 * | 首尾空白 | **trim**——摘要是呈现层的话，不该带选区的空白 | **保留**——那是用户选中的内容 |
 * | 行内标签的 `#` | **不加**——屏幕上 `#` 是书写标记，摘要读的是名字 | **加**——贴到外部应用时要保住 `#名` |
 *
 * 名字一律现解析：改名传播、锚文字和悬空兜底不随格式变化。
 */
interface InlineTextFormat {
  /** 首尾空白要不要 trim */
  trim: boolean
  /** 行内标签（`flavor` 为 `#`／`tag`）要不要带 `#` */
  tagHash: boolean
  bracketRefs?: boolean
}

/**
 * 行内文本投影的**唯一实现**。`plainText` 刻意不在这一族里（见 `summaryText` 注释）：
 * 它在每一次按键的坐标路径上，热路径不许套注册表查找。
 *
 * 拼接策略（保留哪些空白、加不加 `#`）由 `format` 给；**怎么解析一个原子**只有这一份
 * ——`resolveRef` 的名字优先级不在这里重写，否则两个格式会各自演化出两套改名传播。
 */
function inlineTextOf(
  content: Content,
  find: FindBlock | undefined,
  budget: number,
  format: InlineTextFormat,
): string {
  const parts: string[] = []
  visitRuns(content, {
    text: (v) => parts.push(v),
    link: (r) => parts.push(r.v),
    asset: (r) => parts.push(r.label ?? t('ui.atom.image')),
    // 数学源是作者写的字：复制/摘要必须带上定界符，否则公式在粘贴/面包屑里静默消失。
    // 定界符是投影（`display` 决定 `$` 还是 `$$`），不是内容。
    math: (r) => parts.push(r.display === true ? `$$${r.tex}$$` : `$${r.tex}$`),
    card: (r) => parts.push(` ${CARD_ARROW[r.dir]} `),
    ref: (r) => {
      const view = find && budget > 0 ? resolveRef(find, r, budget - 1) : null
      const name = view?.label ?? refSnapshot(r)
      const withHash = format.tagHash && refRunKind(r) === 'tag'
      const bracket = format.bracketRefs && r.to && !r.date && !hasRefFlavor(r) && name !== ''
      parts.push(bracket ? `[${name}]` : withHash ? `#${name}` : name)
    },
  })
  const joined = parts.join('')
  return format.trim ? joined.trim() : joined
}

const INLINE_DISPLAY: InlineTextFormat = { trim: true, tagHash: false }
const INLINE_SEARCH_PATH: InlineTextFormat = { ...INLINE_DISPLAY, bracketRefs: true }
const INLINE_COPY: InlineTextFormat = { trim: false, tagHash: true }

/**
 * **呈现摘要**：一列 run 读出来是什么（`plainText` 的呈现层兄弟）。
 *
 * 三个投影三分，别混：
 *   · `plainText`（model/runs）—— **文本流投影**，原子不进：查询、匹配、引文、
 *     光标坐标都按它算（引用/chip 显示的字是目标的名字，不算这一块自己的字）；
 *   · `displayTextOf`（identity/alias）—— 查询语义的可读文本（`{text}` 条件），
 *     同样不含原子，空就是空；
 *   · 本函数 —— **呈现摘要**：面包屑、卡片头、引用 chip、回收站行的读者是人，
 *     而引用／图片／链接本身就是内容——读不出来就只剩「无标题」。
 *
 * 逐 run 的读法：text/link → 文本；asset → 文件名快照（缺失 ⇒ 占位「图片」）；
 * ref → **现解析**（改名要传播，理由见文件头）。格式＝`display`（见 `InlineTextFormat`）。
 *
 * ⚠️ 解析带**预算**（`budget`）：每追一层引用扣一格，扣完退回快照。
 *    预算不是「追几层刚好」的精调值，是**环终止的安全阀**：互引（A 引 B、B 引 A）
 *    在有限格内必然落回快照。真实链追到预算尽头仍取快照，是可接受的退化。
 */
export function summaryText(content: Content, find?: FindBlock, budget = 2): string {
  return inlineTextOf(content, find, budget, INLINE_DISPLAY)
}

/** 检索展示用：只标真实普通引用 run，保留普通正文和作者自己写的括号。 */
export function searchRefSummary(content: Content, find?: FindBlock, budget = 2): string {
  return inlineTextOf(content, find, budget, INLINE_SEARCH_PATH)
}

/**
 * **划选复制投影**：一段 run 读成「贴到外部应用该出现的字」。
 *
 * 与 `summaryText` 共用同一份实现，只换格式（`copy`）：**选中的首尾空格原样保留**
 * （那是用户选的内容），`#` 行内标签带 `#`（屏幕上那一格就是 `#名`）；**行内实例不带
 * `#`**（屏幕上它只有名字，空心胶囊是种类标记，`#` 是标签的书写标记）。
 * 名字的优先级仍只有 `resolveRef` 那一份。
 */
export function copyTextOf(content: Content, find?: FindBlock, budget = 2): string {
  return inlineTextOf(content, find, budget, INLINE_COPY)
}

/**
 * 资产 run 在行上**看得见的字**：就位的图片是一张图、不占文字；文件 chip / 状态占位
 * 给文件名与状态后缀。绘制（`run-dom.ts`）与页内查找共用这一份，模型串与 DOM 串才对得上。
 */
export function assetRunVisibleText(r: Pick<AssetRun, 'label'>, asset?: AssetView): string {
  const state = asset?.state ?? 'unavailable'
  const label = r.label ?? ''
  if (state === 'ready' && asset?.url && isImageMime(asset.mime)) return ''
  if (state === 'ready') return label
  if (state === 'pending') return t('ui.atom.assetPendingLabel', { label })
  if (state === 'missing') return t('ui.atom.assetMissingLabel', { label })
  return t('ui.atom.assetUnavailableLabel', { label })
}

/**
 * 引用 run 在行上**看得见的字**：页引用带 `[[ ]]`（除非用户显式写了别名）、
 * 行内标签带 `#`、实例只留名字。与 `makeRunEl` 的分支同一口径。
 */
export function refRunVisibleText(r: RefRun, view: RefView): string {
  const label = view.label
  const kind = refRunKind(r)
  if (kind === 'tag') return `#${label}`
  if (kind === 'obj') return label
  return showsTargetName(r, view) ? `[[${label}]]` : label
}

/**
 * 整行**看得见的正文**：文本 run ＋ 行内原子的可见文本按出现顺序拼接。
 *
 * 页内查找用这一串做匹配（而不是 `plainText` 那串不含原子的文本流）：
 * 屏幕上看得见的引用名、标签 `#名`、链接文字、文件 chip 文件名与行内公式源都在里面；
 * 数学源按 TeX 参与（绘制侧遇到公式把它整枚作为一个命中区间）。
 * 渲染面的 `fillBlockText` 与 `run-dom.ts` 吃同一组原子口径，否则高亮会错位。
 */
export function inlineVisibleTextOf(
  content: Content,
  find: FindBlock,
  assetView?: (hash: string) => AssetView | undefined,
): string {
  const parts: string[] = []
  for (const r of content) {
    if (r.t === 'text') parts.push(r.v)
    else if (r.t === 'link') parts.push(r.v)
    else if (r.t === 'ref') parts.push(refRunVisibleText(r, resolveRef(find, r)))
    else if (r.t === 'asset') parts.push(assetRunVisibleText(r, assetView?.(r.asset)))
    else if (r.t === 'math') parts.push(r.tex)
    else parts.push(CARD_ARROW[r.dir])
  }
  return parts.join('')
}

/** 这一行的块标签条目（id ＋ 标签名；与 `makeTagsEl` 的过滤和标签口径同一份）。 */
export function blockTagChipsOf(block: Block, find: FindBlock): Array<{ id: string; label: string }> {
  return [...tagIdsOf(block)]
    .filter((id) => find(id))
    .map((id) => ({ id, label: blockLabel(find(id)!, find) }))
}

/** 这一行实际会画出来的块标签名（与 `makeTagsEl` 的过滤和标签口径同一份）。 */
export function blockTagLabelsOf(block: Block, find: FindBlock): string[] {
  return blockTagChipsOf(block, find).map((tag) => tag.label)
}

/**
 * 这一块**呈现**时的可读摘要：日记日期 > 主名叶子 > 摘要投影。空 ⇒ `''`。
 *
 * 与 `displayTextOf` 的分工：那是「这一块自己的字」（查询拿它去匹配，空就是空），
 * 这是「这一块读起来是什么」（原子按 `summaryText` 的读法进）。链的形状刻意同构
 * （日记 > 名字 > 内容），只在最后一段分叉——日记的正文恒为空、日期是它的可读投影，
 * 这一段两个投影共享同一个答案。
 */
export function blockSummary(b: Block, find?: FindBlock, budget = 2, format = INLINE_DISPLAY): string {
  if (isJournal(b)) {
    const date = journalDate(b)
    if (date !== '') return journalDateLabel(date)
  }
  const leaf = aliasLeaf(primaryAliasOf(b))
  if (leaf !== '') return leaf
  /**
   * **机器名不是名字**：存量图片块的正文可能是旧插入路径灌进去的文件名。
   * 它留在 `content` 里供搜索与编辑，但**不参与呈现名**——
   * 面包屑、引用 chip、卡片头读到的是「未命名图片」，而不是一串
   * `Screenshot 2026-11-28 at 10.31.05.png`。
   */
  if (isMachineAssetName(b)) return ''
  /**
   * **数学块的脸是源，不是带定界符的展示文本**：`$$…$$` 是 Markdown 的写法，
   * 不是这一块的名字。正文里还有字（公式＋标签）时仍走摘要——那句话是作者写的脸。
   */
  const own = inlineTextOf(b.content, find, budget, format)
  return own === '' && isMathBlock(b) ? mathBodyOf(b).trim() : own
}

/** 读态画的不是源码的那几种语言：没起标题时叫它是什么，不拿首行源码当名字 */
function projectedCodeName(b: Block): string | null {
  const names: Record<CodeFace, string | null> = { text: null, mermaid: t('ui.code.diagram.name'), sql: t('ui.sql.name'), widget: t('ui.widget.name') }
  return names[codeFaceOf(prop<string>(b, LANG_PROP))]
}

/** 代码块的脸：文档里的首个非空行（作者写下的稳定把手）。空 ⇒ `''` */
function firstCodeLine(b: Block): string {
  for (const line of codeTextOf(b).split(/\r?\n/)) {
    const text = line.trim()
    if (text !== '') return text
  }
  return ''
}

/** 有身体块的“行”回答哪个字段：代码＝标题、图片＝说明、查询/自动化＝名字。 */
export type NameField = 'caption' | 'title' | 'name'

/** 书与图共用 `core/asset` 骨架，名字字段/显隐由资产能力分家（MIME 由视图层给）。 */
export type AssetNameKind = 'image' | 'book' | 'video' | 'audio'

/**
 * **这一行有没有名字字段**：code / asset / query / automation 与预置看法容器有。
 *
 * 别的块（页、标签、定义、日记）的行是**身份**，不是“可省略的题注”——
 * 它们不在这个清单里，因此永远不会被 `nameRowHidden` 藏掉。
 */
export function nameFieldOf(b: Block, assetKind?: AssetNameKind): NameField | null {
  if (blockTypeOf(b) === CODE_TYPE) return 'title'
  if (isMathBlock(b)) return 'title'
  if (blockTypeOf(b) === ASSET_TYPE) {
    return assetKind === 'book' || assetKind === 'video' || assetKind === 'audio' ? 'title' : 'caption'
  }
  if (isAutomationBlock(b)) return 'name'
  if (isQueryBlock(b)) return 'name'
  // 预置看法容器（大纲表格/平表/卡片…）：行下挂着一具看法身体，content 只是它的题注，
  // 与 query 的名字同类。身份块（页/标签/日记）的行是地址本身，永远不进这张表。
  if (!hasIdentity(b) && !isJournal(b) && activeStoredViewKind(b)) return 'name'
  return null
}

/**
 * 激活的落盘看法种类（只读解析，与 `readViewSet` 的「按 id 找激活项」同口径）。
 * 不从 `views/view.ts` import：那条边会成环（view → query-fields → fields → 本文件），
 * 初始化期即 TDZ 崩（2026-12-13 实测）。种类名必须能在字典里找到（`ui.view.kind.*`），
 * 找不到按没有激活看法——坏配置不配冒充一种看法。
 */
function activeStoredViewKind(b: Block): string | null {
  const activeId = prop<string>(b, ACTIVE_VIEW_PROP)
  if (!activeId) return null
  const views = prop<unknown>(b, VIEWS_PROP)
  if (!Array.isArray(views)) return null
  for (const v of views) {
    if (typeof v !== 'object' || v === null) continue
    const rec = v as { id?: unknown; kind?: unknown }
    if (rec.id === activeId && typeof rec.kind === 'string') {
      const key = `ui.view.kind.${rec.kind}`
      return t(key as MsgId) !== key ? rec.kind : null
    }
  }
  return null
}

/** 预置看法容器的脸：看法种类名（折起态占位与无名引用面共用这一份） */
function viewKindLabelOf(b: Block): string {
  const kind = activeStoredViewKind(b)
  return kind ? t(`ui.view.kind.${kind}` as MsgId) : t('ui.view.kind.list-table')
}

/**
 * **存量图片块里的机器名**：旧插入路径把源文件名写进了 `content`。
 *
 * 这不是“名字”，是来源文件的一串元数据。判据只服务**呈现**：行/面包屑/引用不拿它
 * 当作者的字；`content` 原样留着（搜索仍命中、聚焦仍可编辑），不删用户数据。
 * 新插入不再产生机器名（行留空）。
 *
 * 刻意窄：单一纯文本 run、非空、无路径分隔符、以常见媒体后缀结尾。
 * 宁可漏判（把机器名当题注显示），也不误伤一整句作者的话。
 */
const MACHINE_ASSET_NAME_RE = /\.(?:png|jpe?g|webp|gif|avif|pdf|epub)$/i

export function isMachineAssetName(b: Block): boolean {
  if (blockTypeOf(b) !== ASSET_TYPE) return false
  if (b.content.length !== 1) return false
  const run = b.content[0]!
  if (run.t !== 'text') return false
  const text = run.v.trim()
  return text !== '' && text.length <= 200 && !/[\n\r/\\]/.test(text) && MACHINE_ASSET_NAME_RE.test(text)
}

/** 作者真的写了这一行（且不是存量机器名）⇒ 它是内容，永远该显示。 */
export function hasAuthoredName(b: Block): boolean {
  return !isEmptyContent(b.content) && !isMachineAssetName(b)
}

/**
 * **展开态要不要藏掉名字行**：只有「有名字字段 ＋ 没作者字」才藏。
 *
 * 身体收起时永远显示——身体没了，这一行是这一块唯一的脸；
 * 身份块没有名字字段 ⇒ 永远显示。焦点临时叫出行由视图层叠加，不写进这条判据。
 */
export function nameRowHidden(b: Block, bodyHidden: boolean, assetKind?: AssetNameKind): boolean {
  if (bodyHidden) return false
  /**
   * **书不是图片**：图可以没有说明（图本身就是脸）；书的名字是它的脸，空着也要占位，
   * 给「未命名图书／添加书名」——把行藏掉会让书卡下面没有可命名的东西。
   */
  if (blockTypeOf(b) === ASSET_TYPE && assetKind === 'book') return false
  return nameFieldOf(b, assetKind) !== null && !hasAuthoredName(b)
}


/**
 * **空行的默认展示**（只喂可编辑行的 `data-ph`；非可编辑面的同一张脸走 `blockLabel`）。
 *
 * 两问两答，不能合成一句：
 *   · 身体可见 ⇒ 这一格能写什么：字段提示（标题／说明／名字）；行本身由
 *     `nameRowHidden` 决定要不要占位——空的展开态不画，点进 title 时由焦点叫出；
 *   · 身体不可见（收起）⇒ 这一块是谁：身体里稳定的作者文本（代码首行），
 *     没有就退回类型级「未命名 X」——有身体的块永远不落「无标题」。
 *
 * 图片/查询不拿文件名或条件摘要回填：文件名是机器名（见 `isMachineAssetName`），
 * 条件摘要是行为、会随编辑漂移。代码首行是唯一例外——作者写的、稳定的、能自我识别。
 */
export function linePlaceholderOf(b: Block, bodyHidden: boolean, assetKind?: AssetNameKind): string | null {
  // 书的名字字段是 title，但它的「添加/未命名」措辞与代码不同：书名不是代码标题
  if (blockTypeOf(b) === ASSET_TYPE && assetKind === 'book') {
    return bodyHidden ? t('ui.asset.bookUntitled') : t('ui.block.bookTitleAdd')
  }
  if (blockTypeOf(b) === ASSET_TYPE && assetKind === 'video') {
    return bodyHidden ? t('ui.asset.videoUntitled') : t('ui.block.videoTitleAdd')
  }
  if (blockTypeOf(b) === ASSET_TYPE && assetKind === 'audio') {
    return bodyHidden ? t('ui.asset.audioUntitled') : t('ui.block.audioTitleAdd')
  }
  if (isMathBlock(b)) {
    return bodyHidden ? (mathBodyOf(b).trim() || t('ui.math.untitled')) : t('ui.block.captionAdd')
  }
  // 分割线的说明：说的是这条线、以及后面那一段是什么——与图片说明同族，不借「标题」
  // （类型是线，不是标题；借「标题」会让人先期待一个层级）。
  if (blockTypeOf(b) === DIVIDER_TYPE) return t('ui.block.captionAddDivider')
  const field = nameFieldOf(b, assetKind)
  if (field === null) return null
  if (bodyHidden) {
    if (field === 'title') {
      const kind = projectedCodeName(b)
      if (kind !== null) return kind
      const line = firstCodeLine(b)
      return line !== '' ? line : t('ui.code.untitled')
    }
    if (field === 'caption') return t('ui.asset.unnamed')
    return isAutomationBlock(b)
      ? t('ui.automation.untitled')
      : isQueryBlock(b)
        ? t('ui.query.untitled')
        : viewKindLabelOf(b)
  }
  if (field === 'title') return t('ui.block.captionAdd')
  if (field === 'caption') return t('ui.block.captionAddImage')
  return t('ui.block.nameAdd')
}

/** 搜索路径只给真正的行内块引用加单方括号，日期、标签、实例和祖先自己的名字不变。 */
export function searchPathLabel(b: Block, find: FindBlock): string {
  return blockLabel(b, find, 2, INLINE_SEARCH_PATH)
}

/**
 * 呈现层「这一块叫什么」：`blockSummary` ＋ **身体块的脸**——全应用唯一的兜底定义点。
 *
 * 与 `blockSummary` 的分工：那个说「读起来是什么，空就是空」（回收站拿空串去画
 * 「（空块）」占位），这里说「界面上必须有个名字」。面包屑、行上下文格、卡片头、
 * 引用 chip、搜索行兜底都是同一个问题，只在这里回答一次；调用面不再各自发明兜底
 * （裸 id 尤其不许露——用户没有可以从 4 位 hex 里认出哪块是哪块的能力）。
 *
 * 有身体的块（代码/图片/查询/自动化）空标题时给各自的脸，不落「无标题」——
 * 「无标题」只表示**真的没有任何可读的东西**（走这一格的普通块才配得上）。
 */
export function blockLabel(b: Block, find?: FindBlock, budget = 2, format = INLINE_DISPLAY): string {
  const summary = blockSummary(b, find, budget, format)
  if (summary !== '') return summary
  // 露面块没有自己的标题行：它的名字就是源的脸（与身体里那一行读同一个答案）。
  // 预算防互引；耗尽/断链才退回「无标题」。
  if (isEmbedBlock(b)) {
    const res = resolveEmbed(b, find ?? (() => undefined))
    return res.status === 'ok' && budget > 0
      ? blockLabel(res.target, find, budget - 1)
      : t('ui.embed.untitled')
  }
  // 引述容器正文为空（行在子块里）：它的名字就是类型名（信息/警告…或用户自定义），
  // 不是「无标题」——面包屑、引用 chip 读同一份答案（类型表由同一个查找器给）。
  if (isQuoteContainer(b)) return calloutLabel(prop<string>(b, CALLOUT_PROP), calloutTypesOf(find))
  if (blockTypeOf(b) === CODE_TYPE) {
    const kind = projectedCodeName(b)
    if (kind !== null) return kind
    const line = firstCodeLine(b)
    return line !== '' ? line : t('ui.code.untitled')
  }
  if (isMathBlock(b)) {
    // 人脸是标题；没有标题时才退回公式源。渲染后的公式给眼睛，TeX 给读屏/搜索。
    const tex = mathBodyOf(b).trim()
    return tex !== '' ? tex : t('ui.math.untitled')
  }
  if (blockTypeOf(b) === ASSET_TYPE) {
    const remote = remoteUrlOf(b)
    if (remote !== '') {
      return t(remoteMediaOf(remote)?.media === 'audio' ? 'ui.asset.audioUntitled' : 'ui.video.untitled')
    }
    const source = assetSourceOf(b)
    const kind = source?.kind === 'external' ? assetKindOf(source.ref.mime) : null
    if (kind === 'video') return t('ui.asset.videoUntitled')
    if (kind === 'audio') return t('ui.asset.audioUntitled')
    if (kind === 'book') return t('ui.asset.bookUntitled')
    return t('ui.asset.unnamed')
  }
  if (isQueryBlock(b)) return t('ui.query.untitled')
  if (isAutomationBlock(b)) return t('ui.automation.untitled')
  // 预置看法容器无名时以看法种类为脸（与查询/代码同族），不落「无标题」
  if (!hasIdentity(b) && !isJournal(b) && activeStoredViewKind(b)) return viewKindLabelOf(b)
  // 空正文、只有块标签的块（如一段以标签归类的记录）：标签名是它唯一可读的脸——
  // 落「无标题」会把成员/面包屑/引用里唯一能认出它的信息丢掉。显示名不是地址（不写 `_aliases`）。
  // 身份块（页/标签/日记/定义等）不借标签名：它们的名字各有判据。
  if (!hasIdentity(b) && find) {
    for (const tagId of tagIdsOf(b)) {
      const tag = find(tagId)
      if (!tag) continue
      const name = aliasLeaf(primaryAliasOf(tag))
      if (name !== '') return name
    }
  }
  return t('ui.page.untitled')
}

/**
 * 解析一个行内引用。
 *
 * `a` 只取 `label`／`anchor`／`to`／`flavor`／`date` ⇒ popover 与测试可以不造完整 run。
 * `budget` 是**目标标签**的追层预算（详见 `summaryText`）——chip 呈现目标的标签，
 * 目标自己还是一行引用时，这一格的预算决定要不要继续往下读。
 *
 * ## 显示名的唯一一条链（改这里之前先看一眼）
 *
 * | 目标状态 | 显示什么 |
 * |---|---|
 * | resolved | `anchor ?? blockLabel(target, find, budget)` |
 * | dangling  | `anchor ?? label ?? ''` |
 *
 * anchor 是「用户想让这一处叫什么」，所以它**压过一切派生出来的名字**；
 * `label` 只在「目标没了、用户又没指定显示名」时才露面——它是插入时刻的快照。
 *
 * ⚠️ `anchor` **不是第二份身份答案**：它不参与 `_aliases`、不进 `plainText`
 *    投影、不改反链计数、也不被 `{text}` 条件读到（那些地方只认 target 与投影）。
 *    把这条看成「一处显示内容」，就不会诱惑任何人去同步它。
 *
 * ⚠️ 没有 `to` 的引用（seed 的悬空样本、落盘前就指不到东西的老数据）
 *    一律 `dangling` ＋ 沿用 `label`：指不到就是指不到，不假装解析成功。
 *
 * ⚠️ **fallback 是「插入时的快照」，不是「用户最后见过的名字」——这是刻意的取舍**：
 *    要让兜底名跟着改名走，就得在**渲染时回写 `atom.label`**，而那会让一次纯渲染产生副作用
 *    （弄脏快照、连带触发落盘）。「改名靠解析传播、不回头改原子」是本文件的前提，二者不可兼得。
 *    ⇒ dangling 是**少数派状态**（目标被删），给它一个稳定的旧名字，好过让渲染变得不纯。
 */
export function resolveRef(
  find: FindBlock,
  a: { label?: string; to?: string; flavor?: RefFlavor; anchor?: string; date?: string },
  budget = 2,
): RefView {
  const target = a.to
  // 空串 ＝ 没写（写入侧「写空即删键」⇒ 库里没有「有但是空的」这种形状），
  // 读侧把两者合成一个值，判据才不会在某一处漏成「显示一片空白」
  const anchor = a.anchor === '' ? undefined : a.anchor
  const fallback = refRunKind(a)
  const date = a.date !== undefined && isJournalDate(a.date) ? a.date : undefined
  const b = target ? find(target) : undefined
  if (!b) {
    if (date) {
      const targetLabel = journalDateLabel(date)
      return {
        label: anchor ?? targetLabel,
        targetLabel,
        state: 'pending',
        kind: 'page',
      }
    }
    return { label: refSnapshot(a), state: 'dangling', kind: fallback }
  }
  // 标签的显示名＝**不带 `#` 的正文**；`#` 是呈现时加的装饰（`makeAtomEl`），不进正文，
  // 否则「标签块的正文」与「它在引用里显示的字」就成了两个需要同步的东西。
  // 色存**原始值**（板 key ∪ hex，与 `_color` 同一值域）：CSS 化是渲染层的事
  // （`identityColorCss` 过一次），core 存 CSS 串会让渲染层没法再判「这是槽名还是 hex」。
  const c = colorOfByFind(b, find)
  const icon = faceOfByFind(b, find)
  const targetLabel = blockLabel(b, find, budget)
  return {
    label: anchor ?? targetLabel,
    targetLabel,
    state: 'resolved',
    kind: refKindOf(b),
    color: c.kind === 'solid' ? c.color : c.kind === 'ring' ? c.colors[0] : undefined,
    icon: icon === 'lucide:hash' ? undefined : icon,
  }
}

/**
 * 引用目标的身份（**只给呈现用**）：标签类／带归属的实例／其它。
 *
 * 判据与「它是不是标签」「它有没有归属」是同一份模型读法——不在渲染层另认一遍。
 * `props._tags` 非空的块就是一条实例记录（记录不是新种类，见 `core/obj.ts`）。
 * ⚠️ 判据**只看归属**，不看露面、不看正文、不看身份：一个页只要打了块标签，
 *    它同时也是那个标签的一条实例；普通引用仍按页引用，见 `refRunKind`。
 */
export function refKindOf(b: Block): RefTargetKind {
  if (hasList(b, 'tag')) return 'tag'
  if (tagIdsOf(b).length > 0) return 'obj'
  return 'page'
}

/**
 * 一次解析多个（`fillBlockText` 用）：省掉「逐格调 `find`」的重复查找。
 *
 * 返回的是 `runId → RefView`，按 id 取而不是按位置取 —— run 与 DOM 元素的对应关系
 * 由 run id 钉死，不会因为顺序变化而张冠李戴。
 */
export function resolveRefs(
  find: FindBlock,
  runs: readonly { id: string; label?: string; to?: string; flavor?: RefFlavor; anchor?: string; date?: string }[],
  budget = 2,
): Map<string, RefView> {
  const out = new Map<string, RefView>()
  for (const a of runs) out.set(a.id, resolveRef(find, a, budget))
  return out
}

/** 找不到目标时的兜底视图（那一格还在、目标块没了 ⇒ 看得见的 dangling） */
export function danglingView(label: string, kind: RefTargetKind = 'page'): RefView {
  return { label, state: 'dangling', kind }
}

/**
 * 文本里的块引用记号 `((block-id))`。
 *
 * 为什么用文本记号而不是自定义剪贴板 MIME：粘贴要跨窗、跨应用、跨浏览器，
 * 而 `text/plain` 是唯一到处都在的格式。自定义 MIME 只在同一个应用里活，
 * 一旦用户在别处中转一次就丢了；`((id))` 至少在文本里看得见、可手写。
 *
 * 只认「括号里没有空白」的形状：正文里的普通括号不会因此被误认成引用。
 */
const REF_TOKEN = /\(\(([^()\s]{1,128})\)\)/g

export function refTokensIn(text: string): { id: string; start: number; end: number }[] {
  const out: { id: string; start: number; end: number }[] = []
  for (const m of text.matchAll(REF_TOKEN)) {
    const start = m.index ?? 0
    out.push({ id: m[1]!, start, end: start + m[0].length })
  }
  return out
}

/**
 * 回收站条目是「空块」吗：**根的呈现摘要为空 ∧ 没有子块**。
 *
 * 这是清空口径的判据（回收站卡按它筛、也按它计「清空 N」）。两条都取**窄**的：
 *   · 摘要用 `blockSummary`（与回收站行的「（空块）」占位同一份投影）——
 *     引用原子读得出目标名、图片读得出文件名，都不算空；宁可少清。
 *     （住在解析接缝这边而不是 model：判据要吃「呈现摘要」，而那是本文件的投影。）
 *   · 无子块：正文空但带子树的条目，子树里可能有要保留的东西，不进「空块」口径。
 */
export function isBlankTrashEntry(b: Block, find?: FindBlock): boolean {
  return blockSummary(b, find) === '' && b.children.length === 0
}
