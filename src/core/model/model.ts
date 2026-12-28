/**
 * 模型最小面：块、文档、属性、列表（露面）与地址。
 * **零依赖叶子** — 其它 core 模块只从这里取类型与构造器，反向不允许。
 */

import { uuidv7Hex } from './ids.ts'
import { remoteMediaOf } from '../infra/remote-media.ts'
import { isHexColor, mathTextOf, normalizeRuns, plainText, textRuns, type Anno, type Run } from './runs.ts'
import { mapAnnos } from './annos.ts'
import { isSafeAssetRelPath } from '../infra/safe-path.ts'

/**
 * **列表**：这一块以哪个身份**露面**（页列表 / 标签列表），与「有什么数据」是两套语义。
 *
 * 判据：**地址回答「它是谁」，列表回答「它在哪个列表里出现」。**
 *   · 名字住在 `_aliases`（0..N，首个是主名，全局唯一）；
 *   · 页／标签是**露面**（`_lists`），一个块可以同时进两个列表（兼位），也可以一个都不进。
 *   ⇒ 「有名字」与「是页／标签」因此是两件独立的事：可以有名却不出现在任何列表里，
 *     而页列表与标签列表按 `hasList` 过滤 —— 不再读一个叫 `_roles` 的第二份声明。
 *
 * 为什么「日记／字段定义／查询视图」没有对应的列表值：它们的身份**完全由数据决定**
 * （有 `_date`／有 `_kind`／`_query` 是合法条件）。再存一个标记就是同一件事的第二份答案，
 * 而两份答案可以不一致 —— 派生之后那种状态**结构上不存在**。
 *
 * 「这一行有没有身份」用 `hasIdentity`（名字 ∪ 列表 ∪ 由数据派生的身份），
 * 别拿「列表非空」当判据 —— 日记／定义／查询块的列表集合是空的。
 */
export const BLOCK_LISTS = ['page', 'tag', 'doc'] as const
/**
 * `page`／`tag` 是大纲世界的露面；`doc` 是**资料库**的露面（`core/library`），下面装没装东西都是它。
 * 两边互不包含：资料库的文档不戴 `page`，所以大纲的页清单、候选、目录天生看不见它。
 */
export type BlockList = (typeof BLOCK_LISTS)[number]

export const isBlockList = (v: unknown): v is BlockList => (BLOCK_LISTS as readonly unknown[]).includes(v)

/** 这一块以哪些身份露面（`props._lists`）。无序集合；重复不承载语义。 */
export const LISTS_PROP = '_lists' as const

/** 这一块的地址（`props._aliases`）。有序：**首个是主名**，全局唯一，允许 `/` 分段。 */
export const ALIASES_PROP = '_aliases' as const

/**
 * 这一行自己的头显示什么：主别名叶子（`alias`）还是正文（`text`）。
 *
 * ⚠️ 它**只影响这一行自己的头**：引用／反链永远叫主名叶子，不跟这个开关走
 *    （否则同一块在别处会有两个名字，而地址只有一个）。
 */
export const DISPLAY_PROP = '_display' as const

/**
 * 图标（`lucide:<name>` 或字面文本）。写侧不认识的名字**不拒绝**：
 * 图标值域只放宽不收紧（别的版本或插件写的名字，读侧画不出来就退回默认）。
 */
export const ICON_PROP = '_icon' as const

/** `_lists` 的形状判据（读路径与落盘校验共用同一份）：值 ∈ `BLOCK_LISTS`、无重复 */
export function isListsValue(v: unknown): boolean {
  if (!Array.isArray(v)) return false
  if (!v.every(isBlockList)) return false
  return new Set(v).size === v.length
}

/** `_display` 的形状判据（读路径与落盘校验共用同一份） */
export function isDisplayValue(v: unknown): boolean {
  return v === 'alias' || v === 'text'
}

/** `_icon` 的形状判据：非空字符串。值域刻意宽松（名字集会长大，格式不承载身份） */
export function isIconValue(v: unknown): boolean {
  return typeof v === 'string' && v.trim() !== ''
}

/** `_code` 的形状判据：字符串（空串＝没有代码；落盘不留空壳） */
export function isCodeTextValue(v: unknown): boolean {
  return typeof v === 'string'
}

/**
 * **数学块的身体**（`_math`）：TeX 源。与 `_code` 同族——**行是标题，身体是公式**。
 *
 * 为什么不是 `content` 里的 `MathRun`：行内 `$x$` 是 1 格原子，块级 `$$x$$` 是这一块的
 * 身体；两者和 inline code / code block 一样是两种露面。把块级源塞进行里，标题就没有
 * 位置（只能用唯一别名冒充），行内与块级也会争「谁是源」。
 *
 * 空串＝还没写；落盘不留空键（读侧 `mathBodyOf` 归空串）。
 */
export const MATH_TEXT_PROP = '_math' as const

/**
 * **远程媒体来源**（`_remote`）：B 站／YouTube 等站点的播放页地址，或直接可播的音频 URL。
 *
 * 与 `_asset`／`_ref` 同属「这块身体从哪来」的三种 scheme，但字节不在库里：
 * 它只是一条引用，不建资产行、不随库同步字节、不参与 GC。站点与播放器能力从地址现推。
 */
export const REMOTE_PROP = '_remote' as const

/**
 * **媒体块的封面图**（`_poster`）：一条图片资产引用，只在媒体卡上覆盖解析/站点封面。
 * 与根行横幅的 `_cover` 分家：那条是「按某格图片属性取封面 + 高度/位置」的配置，
 * 这条是媒体本身的一张海报；同一条录音在别的块被引用时不影响它的封面。
 */
export const POSTER_PROP = '_poster' as const

export function posterOf(b: Block): string {
  const v = prop<string>(b, POSTER_PROP)
  return typeof v === 'string' ? v.trim() : ''
}

export function isRemoteMediaUrlValue(v: unknown): boolean {
  return typeof v === 'string' && remoteMediaOf(v) !== null
}

export function remoteUrlOf(b: Block): string {
  const v = prop<string>(b, REMOTE_PROP)
  return typeof v === 'string' ? v : ''
}

export function isMathTextValue(v: unknown): boolean {
  return typeof v === 'string'
}

export function mathBodyOf(b: Block): string {
  const v = prop<string>(b, MATH_TEXT_PROP)
  return typeof v === 'string' ? v : ''
}

/** 代码正文的读口径：缺键＝空文档（调用点不再各自判 undefined） */
export function codeTextOf(b: Block): string {
  const v = prop<string>(b, CODE_TEXT_PROP)
  return typeof v === 'string' ? v : ''
}

/**
 * **这一块里由用户写下的全部文本**：行文本（标题/描述）＋ 作者写的身体文本（代码文档）。
 *
 * 给「按文本找块」的三位读者用：索引、扫描降级、`{text}` 条件。它们问的是
 * 「这块里有没有这句话」，不是「这一行写着什么」——后者是 `displayTextOf`/`blockLabel`。
 * ⚠️ 派生的身体文本（查询结果）不在其中：那不是用户写的字。
 */
export function authoredTextOf(b: Block): string {
  return [plainText(b.content), mathTextOf(b.content), mathBodyOf(b), codeTextOf(b)].filter((x) => x !== '').join('\n')
}

/**
 * 身份色（色板 key，**封闭集**）。「无颜色」是合法态不是错误态：缺席＝中性。
 *
 * 为什么是封闭集而不是自由取色：token 经济（组件只许引用 `--ui-*`）——
 * 色板的每个 key 在样式层各有一对预调对比度的 token（solid/soft），
 * 「任何位置可读」由预调保证。不够用＝扩色板，不是开自由色。
 */
export const COLOR_PROP = '_color' as const

/**
 * **正文染色范围配置**（住有色块上；缺席＝关，默认不启用）。
 *
 * 色值是 `_color`，这里只回答「这份色往哪些正文传播」：
 *   · `self`：本块正文 / 本块与子块；
 *   · `member`：被打上这个标签的块正文 / 以及它们的子块。
 * 引用替身与块标等身份面永远跟目标色，不在配置里；传递型引用的子块由跳的
 * 显示透明策略决定（`_refDisplayFollow` / `_refDisplayInherit`）。
 * 只存非默认值：关＝删键，空对象不留盘。
 */
export const DYE_PROP = '_dye' as const

export type DyeScope = 'line' | 'tree'
export interface DyeConfig {
  self?: DyeScope
  member?: DyeScope
}
export type DyePatch = {
  self?: DyeScope | null
  member?: DyeScope | null
}

export function isDyeScope(v: unknown): v is DyeScope {
  return v === 'line' || v === 'tree'
}

/** `_dye` 的写侧/落盘形状判据：只许 self/member 两键，值域 line|tree，至少一键。 */
export function isDyeConfig(v: unknown): v is DyeConfig {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const rec = v as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.length === 0) return false
  for (const k of keys) {
    if (k !== 'self' && k !== 'member') return false
    if (!isDyeScope(rec[k])) return false
  }
  return true
}

/** 读侧的宽容取法：坏值/未知键按缺席处理（「无染色」是合法态，不是错误态）。 */
export function dyeConfigOf(b: Block | null | undefined): DyeConfig {
  if (!b) return {}
  const raw = prop<unknown>(b, DYE_PROP)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const out: DyeConfig = {}
  if (isDyeScope(rec.self)) out.self = rec.self
  if (isDyeScope(rec.member)) out.member = rec.member
  return out
}

/** 色板 key：红橙黄绿青蓝紫粉。样式层按同一组名字给 `--ui-identity-<name>` 对 */
export const IDENTITY_COLORS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const

/** 用户自定义色的形状：`#rrggbb`（大小写都收，写侧/选择器统一小写）。定义在 runs.ts（块色与文字色共用），这里转发给既有调用方 */
export { isHexColor } from './runs.ts'

/**
 * `_color` 的形状判据（读路径与落盘校验共用同一份）：**板 key ∪ hex 字面**。
 * 封闭板是默认路径（预调可读的保证只对它成立）；hex 是显式动作（258：原生色盘），
 * 可读性没有预调兜底是登记过的代价。坏值渲染中性照旧。
 */
export function isColorValue(v: unknown): boolean {
  if (typeof v !== 'string') return false
  return (IDENTITY_COLORS as readonly string[]).includes(v) || isHexColor(v)
}

/**
 * 删除时间戳（毫秒）。有它 ＝ 这个块被删了（**原位软删**）。
 *
 * 删除**不摘树**：块带着整棵子树留在原位，只是遍历（`walkForest`）默认不进被删子树，
 * 于是所有读路径一致地看不见它。「回收站」是这个标记的**派生视图**（带标记的块清单），
 * 不是第二个存放处 —— 恢复 ＝ 摘掉标记，块回到原位，内容与祖先链原样接上。
 * 属性而不是独立记录，为的是「一块连同子树」只有一份真相：不存在「树里一份、回收站一份」
 * 的两处状态。
 */
export const DELETED_AT_PROP = '_deletedAt' as const

/**
 * **真并发的输家**：这一块的哪些格同时存在两个版本（`ConflictEntry[]`，形状见
 * `sync/conflicts.ts`）。
 *
 * 为什么它必须住在模型里、而不是只留在同步层的返回值与本机队列：
 * 输家只留在本机的话，**赢的那台永远不知道**，那台设备一坏就真丢了。
 * 落成模型里的一格 ⇒ 它随普通格同步 ⇒ 所有设备都看得见「这一格有两版」。
 *
 * 为什么数组里每一项还要再展开成 `b:<id>#conflict:<tag>` 格：冲突是**可独立解决**的
 * （保留这一版、保留那一版），每条都要有自己的格地址，否则「解决一条」会连坐整组。
 * 数组只是这一格在模型里的存储形状，元素格才是同步的粒度（与 `_tags` 同一条判据）。
 */
export const CONFLICTS_PROP = '_conflicts' as const

/**
 * 代码块的语言提示（`_lang`）。缺键＝未指定语言，读侧按纯文本处理。
 * 它是渲染提示不是内容：换语言不改写正文，撤销一步全回。
 */
export const LANG_PROP = '_lang'

/**
 * **行样式**（`_style`）：这一行在兄弟里读作段落／项目符号／编号／标题。
 *
 * 只对正文块有意义——代码／引文／图片的抬头不是「兄弟里的一行」。
 * 缺键＝`ul`（今天的大纲外观）⇒ 存量数据零迁移；`p`／`h`／`ol` 是显式样式。
 * 标题级别与有序编号**不在这里**：它们由位置派生（级别＝标题祖先数，编号＝同级序号），
 * 存下来就是同一件事的第二份答案。
 */
export const STYLE_PROP = '_style' as const

/** 整块底色：值是色板槽名，换主题跟着换。只管这一行，不影响下级，也不是身份色 `_color` */
export const FILL_PROP = '_fill' as const

/** 行样式的封闭四值；缺省 `ul` */
export type BlockStyle = 'p' | 'ul' | 'ol' | 'h'
export const BLOCK_STYLES: readonly BlockStyle[] = ['p', 'ul', 'ol', 'h']

export function isBlockStyle(v: unknown): v is BlockStyle {
  return typeof v === 'string' && (BLOCK_STYLES as readonly string[]).includes(v)
}

/**
 * **有序列表的起始数**（`_start`，可选）：只有 `ol` 且起始数 ≠ 1 时写。
 *
 * 序号本身是位置（同级连续 `ol` 现算），但「从几开始」推不出来——它是内容带来的位。
 * 只写在**一组有序列表的第一项**上：一组一个起始数，写在每一项上就会彼此打架。
 */
export const START_PROP = '_start' as const

/** 这一行的行样式（缺键＝`ul`；未知值读侧按缺省，不静默改盘） */
export function styleOf(b: Block): BlockStyle {
  const v = b.props?.[STYLE_PROP]
  return isBlockStyle(v) ? v : 'ul'
}

/**
 * **文档模式**（`_docMode`，布尔，缺省关）：这一块聚焦成整屏时按文档排版，
 * 且这一屏里新块默认段落。
 *
 * 它只回答「聚焦这一块时怎么呈现」：不重写 `_style`，不是视图，不改子块。
 * 只在中心聚焦面（`ViewOpts.focusSurface` ＋ 单根）由 `focusRootOf` 派生，
 * 父级大纲／侧槽／镜像／查询结果里仍是普通一行。
 */
export const DOC_MODE_PROP = '_docMode' as const

/** 新建页的两种模式（页是文档的特例）；缺省＝大纲 */
export type PageMode = 'outline' | 'document'

export function docModeOf(b: Block): boolean {
  return b.props?.[DOC_MODE_PROP] === true
}

/** 有序列表起始数（缺课时 `undefined`，由调用方决定是否写） */
export function startOf(b: Block): number | undefined {
  const v = b.props?.[START_PROP]
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined
}

/**
 * 引述块的类型（`_callout`）：值是**类型记录的 id**，不是封闭的七个字面量。
 * 缺键＝缺省类型（`quote`，与 `_lang` 缺键＝纯文本同款读法）。
 * 表（名字／图标／颜色／顺序／墓碑）住在 `core/infra/callout.ts`。
 */
export const CALLOUT_PROP = '_callout'

/**
 * **引述类型表**（记录数组）：挂在固定 id 的隐藏单例块上，记录**不进森林**。
 *
 * 为什么不是七种块类型、也不是字段定义：类型只是**一个分类值**（不写正文、不长子树、
 * 不被单独提及、不成页），值与记录的形状与 `select` 的选项一模一样——
 * 于是旧值、旧查询、旧种子零迁移，加一种类型零代码。
 */
export const CALLOUT_TYPES_PROP = '_calloutTypes'

/**
 * **代码正文**（`_code`）：`core/code` 块的文档。
 *
 * 为什么不是 `content`：`content` 是**这一块在大纲里那一行**说的话（标题/描述），
 * 而代码是它的**身体**——与查询的条件（`_query`）、露面的目标同族。
 * 两者挤在一格会得到一条自相矛盾的判据：`plainText(content)` 到底投影哪一个？
 * 复制块文本、搜索、`{text}` 条件、空白行判据都得各猜一次。
 * 分家之后：**行＝标题，身体＝代码**，代码块与查询块由同一条规则解释。
 *
 * ⚠️ 它不是地址也不是名字：标题（`content`）才是这一行读出来的东西。
 */
export const CODE_TEXT_PROP = '_code' as const

/**
 * **HTML 块的外部来源覆盖**（`_html`）：缺省＝代码（`_code`）；
 * 有这一格＝本地 HTML 文件或网址。形状判据在 `core/widget/widget.ts`。
 */
export const HTML_SOURCE_PROP = '_html' as const

/**
 * **HTML 块的固定高度**（`_htmlH`，像素）：缺省＝自动（内容高度，外站给默认高度）；
 * 用户拖过才落这一格，随库同步/撤销。形状判据在 `core/widget/widget.ts`。
 */
export const HTML_HEIGHT_PROP = '_htmlH' as const

/**
 * **图片块指向的那份资产**（`core/asset` 块的身体）：值是内容 hash（SHA-256 小写 hex）。
 *
 * 与 `_code` 同族——**行是字，身体是值**：
 *   · 行（`content`）是这一块的说明／标题，走普通正文写路径；
 *   · 身体由资产库按 hash 取地址（`qua-asset://<hash>`），字节不进库、不进正文。
 *
 * 为什么不是把 hash 放进正文当一枚 `asset` run：**块级图与行内图是两种露面**。
 * 行内那枚占 1 格、跟着文字流走；块级这一块自己有尺寸/对齐/折叠，正文里再放一枚
 * 就等于同一件事有两个答案（且「正文恰好一枚图片原子」不能当判据——那会让
 * 「一行里只贴了一张图」的普通块静默变成另一种东西）。
 *
 * ⚠️ 尺寸与对齐**不在资产上**：同一张图两处露面可以不同大小，资产只说「字节是什么」。
 */
export const ASSET_PROP = '_asset' as const

/** `_asset` 的形状判据：非空字符串（哈希）；读路径查不到这份字节时按 `missing` 画 */
export function isAssetSlotValue(v: unknown): boolean {
  return typeof v === 'string' && v.trim() !== ''
}

/** 图片块指向的资产 hash：缺键＝空串（调用点不再各自判 undefined） */
export function assetOf(b: Block): string {
  const v = prop<string>(b, ASSET_PROP)
  return typeof v === 'string' ? v : ''
}

/**
 * **外部文件引用**（`_ref`）：来源在库外，字节不随库走。
 *
 * 这是 `_asset` 的另一种 scheme，不是第二份身体：
 *   · `root` 是**设备上已授权根的 id**，不是路径；路径只在本机；
 *   · `path` 是根内相对路径（POSIX 分隔）；库可以同步，但离开这台机器必须重新映射根；
 *   · `mime/size/mtime` 是引用那一刻的**版本快照**，用于在文件缺失/换机时仍知道
 *     「这是哪一类来源、期望哪一版」；它不是当前真相。
 *
 * 不变量：`_asset` 与 `_ref` 至多一个（见 `assetSourceOf` 与 `shape.ts`）。
 */
export const REF_PROP = '_ref' as const

export interface AssetRef {
  root: string
  path: string
  mime: string
  size: number
  mtime: number
}

const ROOT_ID_RE = /^[a-z0-9_-]{4,64}$/i

/** `_ref` 的形状判据（写侧 op 发看点、收端 validate、落盘 shape 共用这一份）。 */
export function isAssetRefValue(v: unknown): v is AssetRef {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const r = v as Record<string, unknown>
  return (
    typeof r.root === 'string' &&
    ROOT_ID_RE.test(r.root) &&
    isSafeAssetRelPath(r.path) &&
    typeof r.mime === 'string' &&
    r.mime.trim() !== '' &&
    typeof r.size === 'number' &&
    Number.isFinite(r.size) &&
    r.size >= 0 &&
    typeof r.mtime === 'number' &&
    Number.isFinite(r.mtime) &&
    r.mtime >= 0
  )
}

/** 块级资产来源：库内内容 hash，或设备上的外部文件引用。 */
export type AssetSource =
  | { kind: 'owned'; hash: string }
  | { kind: 'external'; ref: AssetRef }

/**
 * **媒体/文件块的来源**：库内资产、外部文件引用、远程媒体页；三者互斥。
 *
 * 存储承诺由 kind 决定：owned 随库同步/备份/GC；external 只登记设备路径；
 * remote 只是一条网页引用。资产子系统只看 `assetSourceOf` 的前两支。
 */
export type BlockSource = AssetSource | { kind: 'remote'; url: string }

/** 资产来源（owned/external）：`_ref` 赢，否则 `_asset`，否则没有。 */
export function assetSourceOf(b: Block): AssetSource | null {
  const ref = prop<unknown>(b, REF_PROP)
  if (isAssetRefValue(ref)) return { kind: 'external', ref }
  const hash = assetOf(b)
  return hash !== '' ? { kind: 'owned', hash } : null
}

/** 这一块身体的来源：远程 URL，或本地资产 owned/external；没有 ⇒ `null`。 */
export function blockSourceOf(b: Block): BlockSource | null {
  const url = remoteUrlOf(b)
  if (url !== '') return { kind: 'remote', url }
  return assetSourceOf(b)
}

/** 把来源写进块（另外两个 scheme 的槽清掉）；写路径只经这里，避免两份并存。 */
export function writeBlockSource(b: Block, source: BlockSource): void {
  const props = { ...(b.props ?? {}) }
  delete props[ASSET_PROP]
  delete props[REF_PROP]
  delete props[REMOTE_PROP]
  if (source.kind === 'owned') props[ASSET_PROP] = source.hash
  else if (source.kind === 'external') props[REF_PROP] = source.ref
  else props[REMOTE_PROP] = source.url
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
}

/**
 * 来源的**通知键**：同一份外部文件在多个块里出现时，一次缺失事件能指向同一格。
 * 前缀避免与内容 hash 撞车（hash 是 64 位 hex）。
 */
export function sourceKeyOf(source: AssetSource): string {
  return source.kind === 'owned'
    ? source.hash
    : `x:${source.ref.root}:${source.ref.path}`
}
/**
 * **图片块的显示宽度**（`_w`）：占文本列宽的比例，`0 < w ≤ 1`；缺键＝铺满。
 *
 * 为什么是比例不是像素：列宽随窗口与槽宽变，存像素在换屏之后要么太小要么溢出；
 * 比例是「占多宽」这件事唯一稳定的说法（与 `--ui-*` 的长度 token 同一个思路）。
 * ⚠️ 它只影响**这一块**：同一张图两处露面可以不同宽度（资产的 w/h 说的是字节本身）。
 */
export const ASSET_W_PROP = '_w' as const

/** `_w` 的形状判据：`(0, 1]` 的有限数；`1` 与缺键等价（写侧不落它） */
export function isAssetWidthValue(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1
}

/**
 * 图片块宽度比例的**下限**（拖拽与写侧共用这一份）：
 * 再窄下去图就读不出内容了——不是随手拍的 UI 数，是「还看得见」的下限。
 */
export const MIN_ASSET_WIDTH = 0.1

/** 图片块的显示宽度比例：缺键＝1（铺满文本列） */
export function assetWidthOf(b: Block): number {
  const v = prop<number>(b, ASSET_W_PROP)
  return isAssetWidthValue(v) ? v : 1
}

/**
 * **图片块的对齐**（`_align`）：`l`／`c`／`r`，缺键＝左。
 *
 * 只在宽度小于铺满时看得出来——铺满时三种对齐画出来是同一张图，
 * 所以它是「窄了以后往哪靠」，不是「这块的对齐属性」。
 */
export const ASSET_ALIGN_PROP = '_align' as const

export type AssetAlign = 'l' | 'c' | 'r'

export function isAssetAlignValue(v: unknown): boolean {
  return v === 'l' || v === 'c' || v === 'r'
}

/** 图片块的对齐：缺键＝左 */
export function assetAlignOf(b: Block): AssetAlign {
  const v = prop<string>(b, ASSET_ALIGN_PROP)
  return v === 'c' || v === 'r' ? v : 'l'
}

/**
 * **视图配置**（`ViewConfig[]`，见 `core/view.ts`）：
 * 「这一块怎么看」——列、序、行高、分组、封面。
 *
 * 为什么住在块的系统属性里，而不是节点/视图块：
 *   · 视图不是实体，它是对**同一批块**的一次渲染（与「页/日记/标签都是块」同一条判据）；
 *   · 换设备打开要看到同一张表 ⇒ 它是内容，必须入 KB（滚动/选中/折叠才是外挂状态）。
 * 为什么是数组：一个块可以存多个命名视图，切换只是换个 `_activeView`；
 *   从第一天就是数组，以后加第二个视图不需要迁移。
 */
export const VIEWS_PROP = '_views' as const

/**
 * **当前激活的视图 id**（必须指向 `_views` 里的一项）。
 *
 * `缺失 ＝ 大纲`：大纲不是一种「视图配置」，它是「没有任何激活视图」这一状态 ——
 * 把它也存成一个 kind，切换视图就要写两份事实（存了 kind=outline、又存了激活 id），
 * 而两份能不一致。缺失是**唯一**的「没有」。
 */
export const ACTIVE_VIEW_PROP = '_activeView' as const

/**
 * **这一次露面的看法选择**：`'outline'` 或源块 `_views` 里一张命名视图的 id。
 * 缺席＝跟随源块的默认看法；定义仍住在源块上，这里只存选择。
 */
export const LOOK_PROP = '_look' as const

/**
 * **默认看法（大纲）的切片**：没有激活视图时，这一份查询/容器还要再叠一层条件。
 *
 * 为什么需要单独一格：切片住在**视图配置**上（`_views[].filter`），而「没有激活视图」
 * 恰恰是没有视图配置的那一刻——新建查询块正是这个状态。没有这一格，快速筛选在
 * 最常见的那张面上无处可写（要么逼用户先建一张命名视图，要么把条件并进 `_query`
 * 的基础条件里，后者会让「清除筛选」分不清哪几条是筛出来的）。
 *
 * 语义与视图切片**逐字相同**：生效条件 ＝ `{all:[基础条件, 这一格]}`（`slicedSpec`），
 * 换到一张命名视图就换成那张视图自己的镜头，切回大纲它还在。
 */
export const DEFAULT_FILTER_PROP = '_defaultFilter' as const

/**
 * **默认看法（大纲）的显示覆写**：没有激活视图时，这一张看法的全局显示白名单。
 *
 * 为什么需要单独一格：显示的缺省是「自己的属性 ∪ `_childProps` 声明链」，而声明
 * 逐记录生效——「默认看法整体只要这几格」没有落点（要么改每个声明、要么没地方写）。
 * 在场＝白名单覆写（空数组＝只标题）；缺失＝rich 默认。与 `_defaultFilter` 同一层：
 * 都是**默认看法的位**，不是「所有命名视图的继承默认」——命名视图的显示各自独立
 * （唯一继承是记录自己的 `_childProps` 声明链）。
 */
export const DEFAULT_DISPLAY_PROPS_PROP = '_defaultDisplayProps' as const

/**
 * **默认看法（大纲）的行首路径开关**：没有激活视图时，查询结果的行首面包屑显隐。
 *
 * 只写 `false`（关掉才落笔），开回默认＝摘掉这一格——「恒真的 true」没有信息量，
 * 落了盘只会让条目形状变脏。与 `_defaultFilter` 同层：都是**默认看法的位**；
 * 大纲不落盘（没有「激活的命名大纲视图」），所以不存在视图层的同名格。
 */
export const DEFAULT_SHOW_PATHS_PROP = '_defaultShowPaths' as const

/**
 * **默认看法（大纲）的分组键**：没有激活视图时，查询结果按什么分大段。
 *
 * 现阶段唯一有意义的值是 `'hostPage'`（所在页，`PAGE_COLUMN`）；缺失＝不分组。
 * 与 `_defaultFilter`／`_defaultShowPaths` 同层：都是**默认看法的位**——大纲不落盘，
 * 所以不存在视图层的同名格。
 */
export const DEFAULT_GROUP_PROP = '_defaultGroup' as const

/**
 * **分段的组头 chrome**（分段大纲的装载描述；派生、视图私有、不入库）。
 *
 * 组头不是块——它是「这一段的隔断＋名字」，插在每组第一行的前面；行的编辑语义
 * 一个字不变（行还是真块、写回原位、全局一份撤销）。`beforeRootId` 对齐到组内
 * 第一行的块 id（折叠的组没有自己的行可锚，锚到**下一组**的头一行；排在最后的
 * 折叠组用空串哨兵＝落在文档末尾）；`collapsed` 只管 ▼/▶ 的画法（扣行发生在
 * 装载，不在这里）。
 */
export interface GroupHead {
  beforeRootId: string
  /**
   * **组键**（组页 id；无页归属的组是空串）——折叠路由的身份。
   * ⚠️ 不能拿 `beforeRootId` 顶这一格：锚是「插在哪一行前」，折叠组的锚还是
   * **下一组**的头一行——锚与组键只在「命中行恰好是页自己」时重合，拿锚当键
   * 就是「有时能折、有时不能」（真机抓到的正是这个）。
   */
  key: string
  /** 组名（页的显示名；根身份组有自己的兜底名） */
  label: string
  icon?: string
  /** 只有头一组带：全部折叠／全部展开那颗住在它的行尾 */
  foldAll?: 'fold' | 'unfold'
  /** 组内行数（只数这一装载里的根行，不含展开的祖先行） */
  count: number
  collapsed?: boolean
  /** 组页的块 id（点组名去那一页；无页归属的根身份组没有，组名不可点） */
  openId?: string
}

/** 这一块被删了吗（只看它自己；整棵子树不可见由遍历的跳过规则保证） */
/**
 * 「第 n 个」→ `children` 里的下标。删除是原位软删，已删块还占着格子；外面给的位置
 * （机器接口、插件）只数看得见的，直接当下标用就会插到错的地方。超出就是末尾。
 */
export function childSlotOf(parent: Block, n: number, moving?: string): number {
  let seen = 0
  for (let i = 0; i < parent.children.length; i++) {
    const c = parent.children[i]!
    if (isDeleted(c) || c.id === moving) continue
    if (seen === n) return i
    seen++
  }
  return parent.children.length
}

export function isDeleted(b: Block): boolean {
  return b.props !== undefined && DELETED_AT_PROP in b.props
}

/**
 * **活着的子块**：直接子块里没有被软删的那些。
 *
 * 为什么「有没有子块」不能读 `children.length`：删除是**原位软删**——块带着子树留在
 * `children` 里，只写一格 `_deletedAt`。于是「模型说有一个孩子」与「屏幕上一行都没有」
 * 可以同时成立，而拿 `children.length` 当判据的每一处都会在那一刻答错，并且不报错：
 *   · 空容器不补落笔格 ⇒ 那一天再也打不了字（删掉最后一个子块之后就是它）；
 *   · 「复用边缘空块」抓到一个看不见的块 ⇒ 点＋建块静默无操作（落光标找不到节点）；
 *   · 折叠标记说「这里有子块」⇒ 点下去什么也不发生。
 * ⇒ 问「有没有子块」一律走这里，判据只有一份。
 */
export function liveChildren(b: Block): Block[] {
  return b.children.filter((c) => !isDeleted(c))
}

export function hasLiveChildren(b: Block): boolean {
  return b.children.some((c) => !isDeleted(c))
}

/**
 * 系统属性 id。
 * ⚠️ **`_` 前缀 ＝ 保留区**：用户与插件不得定义，core 定义且不随插件卸载消失。
 * 这里只列当前用到的。
 */
export type SystemPropId =
  | '_type'
  | typeof LANG_PROP
  // 行样式与有序列表起始数（正文块才有意义；缺省 ul）
  | typeof STYLE_PROP
  | typeof START_PROP
  // 文档模式（任意内容块；缺省关，只在聚焦面读）
  | typeof DOC_MODE_PROP
  | typeof CALLOUT_PROP
  // 引述类型表（隐藏单例块上的记录域；读路径回退内置表）
  | typeof CALLOUT_TYPES_PROP
  // 资料库目录的入口表（隐藏单例块上的记录域；判据住 `doctree/doc-tree.ts`）
  | '_docTree'
  // 闪卡：复习记录（只增）与每张卡的标记（见 `cards/record.ts`）
  | '_reviews'
  | '_cards'
  // 图上的遮挡框，和「考其中一处时另外几处怎么办」（见 `cards/masks.ts`）
  | '_masks'
  | '_quiz'
  // 同一块换个问法再出的题（见 `cards/asks.ts`）
  | '_asks'
  // 整块底色（色板槽名；见 `model/style.ts`）
  | typeof FILL_PROP
  | typeof CODE_TEXT_PROP
  | typeof MATH_TEXT_PROP
  | typeof HTML_SOURCE_PROP
  | typeof HTML_HEIGHT_PROP
  | typeof REMOTE_PROP
  // 图片块的身体：指向的资产 hash（字节在资产库，正文里只有地址）
  | typeof ASSET_PROP
  // 外部来源：根 id ＋ 相对路径 ＋ 引用时的版本快照（字节不进库）
  | typeof REF_PROP
  // 图片块的显示：宽度比例与对齐（同一张图两处露面可以不同）
  | typeof ASSET_W_PROP
  | typeof ASSET_ALIGN_PROP
  | typeof ICON_PROP
  | typeof COLOR_PROP
  | typeof DYE_PROP
  | '_date'
  // 地址与露面（语义见文件顶部的「列表」说明；存储位在这里）
  | typeof ALIASES_PROP
  | typeof LISTS_PROP
  | typeof DISPLAY_PROP
  // 单主体屏根行封面配置（见 core/views/cover.ts）：来源属性 + 高度 + 垂直位置
  | '_cover'
  // 媒体块的封面图（见 core/views/poster.ts）：直接图片引用
  | typeof POSTER_PROP
  | '_query'
  // 视图配置（见 `core/view.ts`）：一个块怎么看，与它是什么是两件事
  | typeof VIEWS_PROP
  | typeof ACTIVE_VIEW_PROP
  | typeof DEFAULT_FILTER_PROP
  | typeof DEFAULT_DISPLAY_PROPS_PROP
  | typeof DEFAULT_SHOW_PATHS_PROP
  | typeof DEFAULT_GROUP_PROP
  // 自动化定义（见 `core/automation/automation.ts`）：触发器＋条件＋步骤住在 props
  | '_automation'
  // 这次露面的看法选择（见 `core/views/embed.ts`）：定义住源块，这里只存选择
  | typeof LOOK_PROP
  // 字段定义（prop-def）：kind / 格式 / 声明列表 / 选项记录域
  | '_kind'
  /**
   * 字段的**格式**（见 `core/props.ts` 的 `formatOf`）：同值形状内的约束与渲染增强。
   *
   * 格式不是 kind：`url`／`email`／`phone` 都是 `text` 的格式，`datetime` 是 `date` 的，
   * `image` 是 `asset` 的。它只影响校验与画法，不改存储形状。
   */
  | '_format'
  /**
   * **汇总来源**（见 `core/rollup.ts`）：域＋谓词＋度量，值读时算、不落盘。
   * 与 `_fetch`／`_formula` 同在来源轴上，一条定义只有一个来源。
   */
  | '_rollup'
  /**
   * **公式来源**（见 `core/props/formula.ts`）：值表达式读时算、不落盘，输出形状由 `_kind` 决定。
   * 与 `_rollup` 同轴互斥；表达式语言与自动化步骤参数共用 `core/props/value-expr.ts` 一份。
   */
  | '_formula'
  /**
   * 字段的**目标值**（见 `core/props.ts` 的 `isTargetValue`）：进度的比较基准，
   * 住在定义块上、显示时用；不进值、不落进成员的 `props`。
   */
  | '_target'
  /**
   * 字段的**目标属性**：比较分母取同块另一条属性的值（块级事实，如计划工时）；
   * 与 `_target`（定义级常数）互斥二选一，解析在行派生 `targetValueOf`。
   */
  | '_targetProp'
  /**
   * 字段的**单位**：数值显示的后缀标注（如「杯」），与画法 `_format` 正交；只影响显示，
   * 值层永远是裸数。有效单位在行派生解析（手配优先、时长自动、统计继承源）。
   */
  | '_unit'
  | '_fieldDefs'
  /**
   * **声明的显示过滤**（见 `core/props.ts` 的 `hiddenFieldIds`）：`_fieldDefs` 的子集，
   * 成员块下不展示这些栏。它是**声明级**的投影开关，不是删除、不是定义位置。
   */
  | '_fieldHidden'
  /**
   * **提名代表字段**（见 `core/props.ts` 的 `representativeOf`）：标签提名一条
   * 已声明的单值 select，显式指定成员被行内引用时原子里显示哪一条状态。
   * 缺省不落盘（没有提名 ＝ 跟随块自己 gutter 第一枚已填单值 select 的状态图标）。
   */
  | '_representative'
  /**
   * **定义专属标签**（见 `core/props.ts` 的 `exclusiveTagOf`）：缺省＝全局，
   * 有值＝只有该标签能声明/复用它。它只参与定义准入，不参与 `fieldRows`。
   */
  | '_exclusiveTo'
  /**
   * **选项记录域**（见 `core/props/choices.ts`）：`select` 的值域是一组记录，
   * 存在定义块的这一格里，**不进森林**；数组序＝选项序。
   *
   * 值侧 `props[propId]` 仍存记录 id —— 不透明引用，值不知道它指向记录还是块。
   */
  | '_choices'
  /**
   * 属性定义的**用途**（见 `core/props.ts` 的 `useOf`）：一条属性拿来干什么。
   *
   * 用途是开放命名空间里的数据，不是封闭枚举；语义消费者按 id 精确匹配。
   */
  | '_use'
  /**
   * 字段定义的**基数**（见 `core/props.ts` 的 `cardinalityOf`）：`one`（缺省）／`many`。
   *
   * 它是**值形态轴**，不是新的 kind。允许集按 kind 收
   * （`PROP_KIND_SPECS[kind].many`）：text/number/select/ref/asset 可多值，
   * date 先只 one、checkbox 永不 many。
   */
  | '_cardinality'
  // 自有属性槽：这一块自己登记了哪些属性（见 `core/props.ts` 的 `ownPropIds`）
  | '_ownProps'
  /**
   * **子块行内属性显示**的声明（见 `core/props.ts` 的 `childDisplayProps`）：
   * 父块声明「我的直接子块行内显示这些属性」。只是**显示**声明——字段不继承、
   * 值不落子块、显示凭位置（在声明块直接之下）。
   */
  | '_childProps'
  /**
   * **引用块沿传递目标展开的覆盖**（见 `refDisplayFollowsRef`）：缺省＝跟随源块策略；
   * true／false ＝这一跳强制开／关。缺省不落盘。
   */
  | '_refDisplayFollow'
  /**
   * **源块级默认**（见 `refsInheritDisplay`）：指向本块的引用是否继承本块（及其标签）
   * 的显示——子块行内属性与正文染色。缺省 true；只有 `false` 落盘。与引用块的覆盖
   * 组成一条策略链：引用级覆盖 > 源块级默认 > true。
   */
  | '_refDisplayInherit'
  // 字段定义的**编辑位置**（见 `core/props.ts` 的 `uiPositionOf`）
  | '_uiPosition'
  /**
   * `ref` 定义的**候选标签**（见 `core/props/ref-target.ts`）：一组标签 id，
   * 候选按这些标签的成员过滤（含下级标签闭包）。
   *
   * ⚠️ 它是**软约束**：只影响「下一次挑目标」时列哪些行，不校验存量值 ——
   *    约束改了／标签删了，已经引用的块照常显示。
   * ⚠️ **旧形状**：新写入走 `_refDomain`（一拍下去就统一成「候选域」这个槽）；这一格
   *    只留给已经存在的库，读侧当「标签档」认。
   */
  | '_refTags'
  /**
   * ref 定义的**默认看法**：值行画引用（名字，可跳）还是正文岛（就地编辑，深度 1）。
   *
   * ⚠️ 它是**看法**不是值：`props[propId]` 的块 id 一个字节不动，换看法零迁移。
   *    缺省 `chip` 不落盘；只有 ref 定义认这个键，别的 kind 写了也不读。
   */
  | '_refView'
  /**
   * `ref` 定义的**候选域**（见 `core/props/ref-domain.ts`）：一个判别联合 ——
   * 标签成员／锚块子树／查询块结果；**缺席 ＝ 不限**。
   *
   * ⚠️ 与 `_refTags` 同一条软约束，但只有一档：只过滤**下一次挑目标**的候选，
   *    不校验存量值、显示层不按它过滤。
   */
  | '_refDomain'
  /**
   * 字段定义的**缺省值**（见 `core/props.ts` 的 `readField`）：声明了这一栏却没填的块，
   * 读侧按它取值（select 存选项块 id）。只对写了自己的缺省的定义生效——
   * 没有 `_default` 的定义，未填仍是未填。
   */
  | '_default'
  // 归属边（算作）：子块 → 上级的有序 ref 列表（见 `core/hierarchy.ts`）
  | '_belongsTo'
  /**
   * 备注块的指向槽：这一条备注标了哪些（宿主块，区间锚）对
   * （见 `core/relations/annotates.ts` 的 `annotatesPairsOf`）。
   * 与 `_belongsTo` 同族——边的事实住在源块身上，解析（存活与否）是读的事。
   */
  | '_annotates'
  /**
   * 摘录块的出处槽：引自哪本书、哪个位置
   * （见 `core/relations/cite.ts` 的 `citeOf`）。
   * 与 `_annotates` 同族——槽是唯一真相，`cites` 边由索引派生、不落盘。
   */
  | '_cite'
  /**
   * 这块带着哪些标签：**有序的标签块 id 列表**（见 `core/tags.ts` 的 `tagIdsOf`）。
   *
   * 存 id 不存名字：标签块能改名，归属不该跟着失效。
   * 曾经有一个同名槽位用来存「超级标签」的**定义**（没有任何读写路径，已移除）；
   * 现在这一格是**归属**：块上有哪些标签，与「标签能声明哪些字段」是两件事。
   */
  | '_tags'
  /**
   * 这一块的**挂载区配置**：`{ label, spec }[]`（见 `core/mount.ts`）。
   *
   * 它不是内容：tab 上那一栏是「这一块下面挂的看板」，不是子块。所以它既不在 `children` 里，
   * 也不让块变成身份块（不进 `hasIdentity`）——它只是一格结构属性，与 `_tags` 同形。
   */
  | '_mounts'
  // 真并发的输家（每条冲突一个元素格；见 `sync/conflicts.ts`）
  | typeof CONFLICTS_PROP
  // 删除时间戳（有它 ＝ 这一块被删了，见 `DELETED_AT_PROP`）
  | typeof DELETED_AT_PROP

/**
 * **视图状态：块 id → 收起**。只记「收起的」，展开就是不在表里。
 *
 * 为什么不挂在块上：这一行此刻展开还是收起，**不是这块有什么数据**。
 * 挂在块上的实际代价有三条，都不是理论：
 *   · 它会被树操作当货物搬走（合并时把被并掉的块的折叠态写到前块、复制子树时复制给副本）；
 *   · 它进了撤销栈 ⇒ 折一下再撤销会把折叠撤回去，而用户想撤销的是内容；
 *   · 它随块一起被导出/快照 ⇒ 导出的内容带上了「我上次把哪行收起来了」。
 *
 * 判据与「视图状态外挂、不入内容」同一条：内容按块 id 现读，折叠按块 id 现查。
 */
export type FoldState = Record<string, true>

export interface Block {
  id: string
  /**
   * **行内内容 ＝ run 序列**（文本段与不可分的行内原子；见 `core/runs.ts`）。
   * 空块 ＝ `[]`。要一段「纯文本长什么样」用 `plainText(content)` 投影，
   * 别在这里找字符串字段——投影是派生的，存着的只有 runs。
   */
  content: Run[]
  children: Block[]
  /**
   * **兄弟顺序键**（同一父块下可比较的分数索引；见 `order.ts`）。
   *
   * 为什么落到块上：顺序必须是值，不是指针。`children` 数组是运行时的物化序，
   * `ord` 是持久化/同步/AI 可读的键；插入只改新块这一格，不重排整层。
   * 它**只在同一 parent 内比较**；换父时重新分配。
   *
   * 原型迁移期先做可选：旧夹具/旧行没有它时由 `normalizeOrds` 在装载/seed 补。
   */
  ord?: string
  /**
   * **这块何时诞生**（墙钟毫秒）。
   *
   * 为什么是**必填字段**而不是一个 `_` 开头的系统属性：`props` 里每一个键都允许缺席，
   * 而且缺席本身是信息（`_date` 缺席＝不是日记、`_deletedAt` 缺席＝没被删）。
   * 创建时间不可能缺席 —— 每块都必然诞生过一次。用属性装它，等于给一件
   * 不可能缺席的事开了一个「缺席」的合法状态，然后每处读代码都要处理那个不存在的分支。
   */
  created: number
  /**
   * **最后一次改动这块**（墙钟毫秒）。
   *
   * 与 `created` 同一条判据（必填字段），另有两条落地约束：
   *   · 只在**显式编辑边界**更新（见 `view/editor.ts` 的 `commitEdit`）：每敲一字更新会让
   *     op 流翻倍，且语义退化成「最后按键时刻」；读操作（打开／聚焦／折叠）一律不算改动。
   *   · 它必须与正文改动**并进同一条** `block.upsert`：一次编辑是一条 op，
   *     多一个属性写就多一条账。这也是它不能住在 `props` 里的另一半理由。
   */
  modified: number
  /**
   * **可引用区间**（按需物化）：只有被别处引用时才存在；没有就保持 `undefined`，
   * 不写空数组（空壳会让「有没有」出现两份答案）。
   */
  annos?: Anno[]
  /**
   * **属性**（属性是块第一公民）：任何块可直接有属性，不需标签即可赋值。
   *
   * ⚠️ **键是「字段定义块的块 id」，不是名字**。定义块自己承载显示名（正文＝label）⇒
   *    改显示名不动任何值、两个插件撞名也天然不冲突（id 空间本来就唯一）。
   * ⚠️ **系统结构位用 `_lowerCamelCase`**（`_type`／`_icon`／`_date`／`_aliases`…）：它们没有
   *    定义块，形状由模型代码解释，也不进属性面板（`ownFieldIds` 按这个前缀过滤）。
   * ⚠️ **命名空间（`ns/name`）在属性上还没有载体**。要落时它属于**定义块的别名**，
   *    不是键——「字段地址」与「内容地址」必须是两张索引：字段显示名允许重名、
   *    不进内容地址空间（`isAddressable` 只看 `_aliases`）。
   *    ⇒ 别把 `ns/name` 当键直接写：键已经是 id，混用会让同一字段有两份值。
   */
  props?: BlockProps
}

/**
 * 这一块以哪些身份露面（`props._lists` 的副本）。
 *
 * 为什么它住在属性袋里，而不是块上的又一个顶层字段：块的内容槽只有四个
 * （`id`／`text`／`children`／`props`）。
 * 多一个顶层字段，每个「整份拷贝一个块」的树操作都会漏掉它一次 ——
 * 复制出来的页只是一块长得像页的普通块，而且**不报错**。
 * 放进 `props` 之后，浅拷贝 `props` 就把列表一起带走了（复制子树那条路另有判据：
 * 身份不随副本走，见 `tree.ts` 的 `IDENTITY_PROPS`）。
 *
 * ⚠️ 顺序不承载语义，它只是集合的存储形状；判定只走 `hasList`。
 * ⚠️ 键名导出只为**一处地图**：整份浅拷属性袋的那条路径必须显式跳过它，
 *    而这个键名若在两处各写一遍字符串，改名时就会漏掉一处。
 */
export function listsOf(b: Block | undefined): BlockList[] {
  const raw = b?.props?.[LISTS_PROP]
  if (!Array.isArray(raw)) return []
  return raw.filter(isBlockList)
}

/**
 * 这块以某个身份露面吗。
 *
 * ⚠️ 唯一判定入口：列表是集合而不该被读成单值；裸读 `_lists` 会漏掉
 *    「兼位」与「值没写进数组」两种形状。
 */
export function hasList(b: Block | undefined, list: BlockList): boolean {
  return listsOf(b).includes(list)
}

/**
 * 只戴一格吗：纯页→`'page'`、纯标签→`'tag'`、兼位/都不戴→`null`。
 *
 * 「是不是纯页/纯标」与「戴没戴」是两个问题（`hasList` 只答后者）；纯度的判据只留
 * 这一份，各处别再内联 `hasList(x) && !hasList(y)`——那正是兼位形状被整块漏掉的写法。
 */
export function pureListOf(b: Block | undefined): 'page' | 'tag' | null {
  const page = hasList(b, 'page')
  if (page === hasList(b, 'tag')) return null
  return page ? 'page' : 'tag'
}

/**
 * 加一个列表（幂等；**追加位置不承载语义**）。
 *
 * 判据：列表是「加/减一个露面位」，不是「在两种东西之间转换」——
 * 所以没有破坏性的「转列表」操作（那会顺手抹掉声明、断层级、改写别人的正文）。
 * ⚠️ 加列表不会自动给地址：调用方必须先写主别名（不变量：列表非空 ⇒ 别名非空）。
 */
export function addList(b: Block, list: BlockList): boolean {
  if (hasList(b, list)) return false
  b.props = { ...(b.props ?? {}), [LISTS_PROP]: [...listsOf(b), list] }
  return true
}

/** 减一个列表（幂等；只动这一格，不碰别的列表与数据） */
export function removeList(b: Block, list: BlockList): boolean {
  if (!hasList(b, list)) return false
  const next = listsOf(b).filter((x) => x !== list)
  const props = { ...(b.props ?? {}) }
  // 不留空数组：空数组会让「在不在列表里」有两份答案（空 vs 没有）
  if (next.length === 0) delete props[LISTS_PROP]
  else props[LISTS_PROP] = next
  // 属性袋也不留空壳：`{}` 与「没有属性」在快照比较里是两种东西
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
  return true
}

/**
 * 这一块的地址（**原始字符串副本**，顺序即优先级：首个是主名）。
 *
 * 过滤空串：空地址不是地址，留在数组里会让「有没有名字」有两份答案。
 */
export function aliasesOf(b: Block | undefined): string[] {
  const raw = b?.props?.[ALIASES_PROP]
  if (!Array.isArray(raw)) return []
  return raw.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
}

/**
 * 主名（原始字符串；没有则空串）。
 *
 * ⚠️ 显示与比较是两件事：显示走 `aliasLeaf`／`displayNameOf`（`core/alias.ts`），
 *    比较走 `normalizeAlias`。这里只回答「第一个是哪个」，不做任何归一化。
 */
export function primaryAliasOf(b: Block | undefined): string {
  return aliasesOf(b)[0] ?? ''
}

/* ------------------------------------------------- 由数据派生的身份 */

/**
 * **日记块**：有非空的 `_date`。
 *
 * 判据是数据，不是标记：日期就是它的全部内容，`_date` 在不在是唯一事实。
 * 单独存一个标记会让「有标记、没日期」这种状态存在，而它没有任何合理读法。
 *
 * ⚠️ 住在 `model.ts`（零依赖叶子）而不是 `journal.ts`：`canWriteText`／`hasIdentity`
 *    要用它，反向 import 会成环。
 */
export function isJournalBlock(b: Block | undefined): boolean {
  if (!b) return false
  const d = prop<string>(b, '_date')
  return typeof d === 'string' && d !== ''
}

/** **字段定义块**：有 `_kind`。定义的种类是它自己的数据，不需要第二份声明 */
export function isPropDefBlock(b: Block | undefined): boolean {
  return b?.props?._kind !== undefined
}

/**
 * **记录表的承载块**（引述类型表、资料库目录）：没有正文、没有名字，只装一张表。
 * 它不是内容：「列出全部」的查询与挑块的清单都不该冒出这一条空行。
 */
export function isRecordHost(b: Block): boolean {
  return b.props?.[CALLOUT_TYPES_PROP] !== undefined || b.props?._docTree !== undefined
}

/**
 * **查询块**：`_query` 是一份查询源——条件树（带 `where`）或 SQL（`{ kind:'sql', sql }`）。
 *
 * 判据与读源的那一处（`query-view.ts` 的 `sourceOf`／`view.ts`）必须是同一个：
 * 「能读出源」和「是不是查询块」若各有一套判据，就会出现读不出源的查询块。
 */
export function isQueryBlock(b: Block | undefined): boolean {
  if (!b) return false
  const raw = prop<unknown>(b, '_query')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const r = raw as { where?: unknown; kind?: unknown; sql?: unknown }
  if (r.kind === 'sql') return typeof r.sql === 'string'
  return !!r.where && typeof r.where === 'object'
}

/**
 * **自动化块**：`_automation` 是一个带触发器的定义对象。
 *
 * 与 `isQueryBlock` 同一条形状纪律：这里只查**最小形状**（有没有触发器这一格），
 * 完整合法性（触发器值域／步骤形状）归领域模块——读到坏形状的自动化块仍然是
 * 自动化块（显示成「定义读不出来」的降级态），不是普通内容块。
 *
 * ⚠️ 住在 `model.ts`（零依赖叶子）：`canWriteText`／`hasIdentity` 要用它，
 *    反向 import 会成环——与 `isQueryBlock` 同一个理由。
 */
export function isAutomationBlock(b: Block | undefined): boolean {
  if (!b) return false
  const raw = prop<unknown>(b, '_automation')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const triggers = (raw as { triggers?: unknown }).triggers
  return Array.isArray(triggers) && triggers.length > 0
}

/**
 * **这一块的正文是名字或投影，不是内容** —— 身份块的总判据。
 *
 * 身份有两个来源，缺一不可：地址（`_aliases`）／露面（`_lists`），以及由数据派生的身份
 * （日记／字段定义／查询视图）。只看列表会漏掉「有名内容块」与后三个 ——
 * 那正是「日记日期行被拆块改写」这类静默回归的形状。
 *
 * 判据落成一句话：**这一行的正文是名字或投影，不是内容**。
 * ⚠️ 页／标签的正文现在**是**可写的描述（见 `canWriteText`），但它们仍有名字，
 *    所以仍算身份块：拆块／合并不能把它们的正文当内容搬走。
 */
export function hasIdentity(b: Block | undefined): boolean {
  return (
    aliasesOf(b).length > 0 ||
    listsOf(b).length > 0 ||
    isJournalBlock(b) ||
    isPropDefBlock(b) ||
    isQueryBlock(b) ||
    isAutomationBlock(b)
  )
}

/**
 * **编辑器能不能直接把这一块从正文里摘掉**（摘掉＝splice 当前视图的行）。
 *
 * 这是**机制**判据，不是「这块能不能删」的准入。摘掉只动这一份视图；它等价于真删的
 * 前提是**库里的块跟着没了**。身份块的装载根不满足这一条：`doc.roots[0]` 就是森林里
 * 那块本身，只 splice 视图的话库里那块还在 —— 刷新就回来（「删了又复活」比报错更糟）。
 * 所以它只能回答「要不要绕到库级软删那一路」，不回答「让不让删」。
 *
 * **查询块与自动化块例外**：它们是内容对象（有名字、能进回收站），没有别的删除面。
 *
 * ⚠️ 准入是另一条判据（见块级上下文的 `blockCanDelete`），只看一件事：今天不删。
 *    两条混用过一次，代价是「有名字的块」「属性定义块」既没有菜单行、也没有删除面。
 */
export function removableBySplice(b: Block | undefined): boolean {
  return !hasIdentity(b) || isQueryBlock(b) || isAutomationBlock(b)
}

/**
 * **外观面认得的身份种类**（`identityTags` 的值域，一个块可同时命中多个）。
 *
 * 与查询面的 `{role}` 值域是**两个集合**：这里是「外观要挑出来的身份」，
 * 查询面那边还多两格查询专有用判据（备注——它不是身份块；资料库文档——露面不进外观标记）。
 * 关系的机器表达在 `core/query.ts` 的两条类型断言里（身份 ⊆ 查询值域、差集恰好是那两格），
 * 所以在这里加一种身份、却没在 `ROLE_KINDS` 里加对应值 ⇒ **编译报错**。
 */
export const IDENTITY_KINDS = ['page', 'tag', 'journal', 'schema', 'query', 'automation'] as const
export type IdentityKind = (typeof IDENTITY_KINDS)[number]

/**
 * **身份标记**（给外观与诊断面）：列表 ∪ 由数据派生的身份名。
 *
 * 为什么需要它，而不是直接用 `listsOf`：「日记」「定义」「查询」没有列表值，
 * 但**外面还在按这些名字认它们** —— 样式表按 `data-role` 挑行、诊断面按 `roles` 挑块。
 * 让这些读点跟着改判据，等于把「怎么认一块的身份」这条口径复制到每个消费方；
 * 这里一次性把它们转成名字。
 *
 * ⚠️ 这不是「把身份写回块」：标记是**每次现算**的，不落盘、也读不回来。
 * ⚠️ 顺序不承载语义；调用方只该按集合用（`includes`／`~=`）。
 * ⚠️ 别名**不进**这里：地址是「它叫什么」，不是外观要认的身份种类；把它塞进来
 *    会让每个有名内容块都长出一行 `data-role`，样式与冒烟都跟着被污染。
 */
export function identityTags(b: Block | undefined): IdentityKind[] {
  // 资料库的露面不进外观标记：那是大纲行首 chrome 的事，文档页自己有一套
  const tags: IdentityKind[] = listsOf(b).filter((l): l is 'page' | 'tag' => l === 'page' || l === 'tag')
  if (isJournalBlock(b)) tags.push('journal')
  if (isPropDefBlock(b)) tags.push('schema')
  if (isQueryBlock(b)) tags.push('query')
  if (isAutomationBlock(b)) tags.push('automation')
  return tags
}

/**
 * **块类型**：决定「长什么样」（判据：改外观 → 类型；换露面 → 列表）。
 *
 * 首期只有默认类型 `outline`：块是大纲里的一行（图标 ＋ 正文/名字）。
 * 列表不参与这里的判定 —— 兼位不该改变外观，只往上叠 chrome。
 * `_type` 是系统属性；未声明时就是默认类型。
 */
export const DEFAULT_BLOCK_TYPE = 'outline'

export function blockTypeOf(b: Block): string {
  return prop<string>(b, '_type') ?? DEFAULT_BLOCK_TYPE
}

/**
 * 属性袋：键 = **字段定义块的块 id**（系统结构位例外：`_lowerCamelCase`，见 `Block.props`）。
 *
 * ⚠️ 不是 `ns/kebab-name`：命名空间在属性上还没有载体，落点应是定义块的别名。
 */
export type BlockProps = Record<string, unknown>

export interface Doc {
  roots: Block[]
  /**
   * 这份文档的折叠态。**装在 `Doc` 上而不是到处多传一个参数**：`Doc` 是
   * 「编辑器装载的那份东西」的完整描述（roots ＋ 折叠态），各视图各带一份，互不干扰。
   *
   * ⚠️ 它不参与撤销：折叠不是内容改动。
   */
  folded?: FoldState
  /**
   * **只收起身体**（块 id → 收起）：与 `folded` 分开的一张表。
   *
   * 为什么必须分成两张：有身体的块（代码／查询／露面投影）下面有**两层**东西——
   * 身体（这一块自己的内容）与子块（挂在它下面的别的块）。`folded` 回答的是
   * 「这一行下面整片收起来」，一颗位表达不了两个事实：想「留着子块只看代码」
   * 就没法写。两张表各自只回答一件事，`folded` 的语义一个字节没动。
   *
   * 身体可见 ⟺ `!folded[id] && !bodyFolded[id]`（整片收起当然也收起身体）。
   *
   * ⚠️ 与 `folded` 同一条口径：视图状态、按块 id、不入库内容、不进撤销。
   */
  bodyFolded?: FoldState
  /**
   * **根行的上下文**（面包屑）：root id → 祖先链（从根到父，**不含这一行自己**）。
   *
   * 反链／查询结果里的行可能来自库的任意深度；把「它在哪」画在行首，读者才知道
   * 这一行是「哪一页里的那句话」。子行不需要它——缩进已经表达了父子关系。
   *
   * ⚠️ 派生、视图私有、不入库：路径由 `KbClient.pathOf` 现取，装载时随 `Doc` 一起给。
   * ⚠️ 只有 `roots` 里的块会被查；不在表里 ＝ 这一行没有面包屑（顶层根就是这种）。
   */
  contexts?: ReadonlyMap<string, readonly Block[]>
  /**
   * **行首不画路径**（只存在于关掉路径的装载里；缺省＝照画）。
   *
   * 密度出口：路径每条命中独占一行，来源一多就压人；用户显式关掉后行首只留命中行。
   * 只关**显示**——`contexts` 照算、「收起上下文」照画：重开开关时上下文与展开栈不丢。
   * 为什么是「显示层」而不是删数据：面包屑是派生（不入库），关它就是这一次装载的画法。
   */
  paths?: false
  /**
   * **这一屏的显示白名单**（默认看法的 `_defaultDisplayProps`；缺省＝rich 默认）。
   *
   * 与 `contexts`／`paths` 同族：派生、视图私有、不入库。白名单在场时，块下行的行集
   * 由它覆写（空数组＝只标题）——`_childProps` 与标签声明不再自动出现，
   * 这就是「视图覆写」的诚实语义。
   *
   * 归 gutter 的属性和显式要的列键（`created`／`modified`）由渲染层各自接：
   * 大纲有块标，gutter 那一格照画；时间两键在行面上是引擎属性（`core/created` 那一对）。
   */
  displayProps?: readonly string[]
  /**
   * **哪些根是「展开出来的上下文根」**（不是原始命中行）。
   *
   * 只影响行首那一条控制：这些根可以「收起上下文」退回上一层；普通装载根没有。
   * 与 `contexts` 一样是派生、视图私有、不入库。
   */
  expandedRoots?: ReadonlySet<string>
  /**
   * **分段大纲的组头**：`beforeRootId` 对齐到根行；渲染在那一行前插一段组头 chrome。
   * 与 `contexts` 同族——派生、视图私有、不入库、不参与撤销。缺省＝没有组头。
   */
  groupHeads?: readonly GroupHead[]
  /**
   * **这一份装载里，哪个根的子块不归编辑器画**（非大纲视图的宿主）。
   *
   * 判据：有激活的表格/看板/…视图时，children 由那一段的视图宿主渲染；
   * 编辑器只画根行（标题/说明），否则同一批子块会在正文和表格里各画一遍。
   *
   * ⚠️ 它是**这一屏怎么渲染**，不是块的内容：不进库、不进撤销、不是 `Block` 的第五个槽。
   * ⚠️ **不复用 `folded`**：折叠是用户状态（三角要显示「收着」），而这里视图其实展开了；
   *    两者语义不同，共用一个字段会让折叠三角撒谎。
   */
  viewRootId?: string
  /**
   * **这一屏的聚焦位**：装载只剩这一个根时，它就是这一屏的全部内容
   * ⇒ **它自己的折叠在这一屏不生效**（聚焦即展开）。
   *
   * 为什么必须有这一位：折起来的块被聚焦时，子树不产出可见行 ⇒ 屏幕上只剩那一行，
   * 看起来像「点了没反应」；而这时点折叠三角也折无可折（整屏已经是那一行）。
   * 这一屏本来就是「只看这一块」，再收起它等于把整屏收掉。
   *
   * ⚠️ **它不改折叠表**：`foldStateOf` 只是把这一位从生效表里摘掉。退出聚焦（换成别的
   *    装载）时它自然消失 ⇒ 那一块回到原来的折叠态 —— 不需要记「进来之前收没收」的
   *    快照（两个状态轴互相推导会长出复合态）。
   * ⚠️ 用户在聚焦期间**显式折**它 ⇒ `writeFold` 清掉 `focusRootOpen`：这次折叠当场生效，
   *    同一屏之后的重装（`reloadPage`）也保持；**重新聚焦**这一块时装载入口再给上
   *    （那是一次新的「只看这一块」）。
   * ⚠️ 只给**中心**这种「一屏就是这一块」的装载设（`loadRoots` 一处算）；
   *    侧槽窗口、挂载区、反链那些「一个块装进一栏」的表面不设 ——
   *    那里块自己折起来是正常的（卡片收起是另一个轴，不是折叠表）。
   */
  focusRootId?: string
  /**
   * 这一屏的聚焦根**此刻被展示成展开**（折叠表里它可能是收着的）。
   *
   * 与 `focusRootId` 分两位，是因为它们回答两个不同的问题：
   *   · `focusRootId` —— **装载形状**推出来的（这一屏只剩这一块）；
   *   · 这一位 —— 用户**还没有**在聚焦期间显式折它。
   * 合成一个字段，要么「用户折了不生效」（点了没反应），要么「重装时又自己展开」
   * （用户刚做的选择被悄悄推翻）—— 两种都是静默的行为不一致。
   */
  focusRootOpen?: true
  /**
   * **根行的来源说明**（`root id → 一句「为什么它出现在这一屏里」`）。
   *
   * 为什么需要：搜索/反链这类**派生结果**里，命中常常不在正文里——词可能在别名、
   * 标签名、属性值或链接文本上。用户看到一行「这一块为什么在这儿」却找不到那个词，
   * 会以为搜错了。这一格就是给那一句解释的。
   *
   * ⚠️ 与 `contexts` 完全同一条口径：**派生、视图私有、不入库**（它是「这一次装载
   *    为什么选这些根」的说明，不是块的内容）。只有 `roots` 里的块会被查。
   * ⚠️ 它是**一行文本**而不是结构化数据：谁来解释（搜索面说「经由 属性」、反链说
   *    「被 X 引用」）是调用方的知识；`view` 只负责把它画在行首。
   */
  rootNotes?: ReadonlyMap<string, string>
  /**
   * **备注装载根要不要显示它「在评论谁」**（缺省 true）。
   *
   * 备注块自己带着 `_annotates`（评论谁的哪一段），装载根行首画一行来源，读者才知道
   * 这条评论属于哪里——它住森林顶层，离开宿主页面就没有别的上下文。
   *
   * 两个面**已经说明了宿主**，不该再重复：
   *   · 备注栏（它就是某个宿主的备注清单，行里再写一遍宿主是同义反复）；
   *   · 备注浮窗（抬头已经有引文）。
   * ⇒ 这两处装载给 `false`；其余装载（中心／页签／侧栏／查询列）都不给，
   *    备注出现在哪里都带着来路。
   *
   * ⚠️ 与 `contexts` 同一条口径：**这一屏怎么渲染**，不是块的内容；派生、视图私有、不入库。
   */
  noteSource?: boolean
}

export interface Located {
  parent: Block | null
  index: number
  block: Block
}

export function mkBlock(
  init: string | readonly Run[] = '',
  extra: Partial<Pick<Block, 'props' | 'created' | 'modified'>> = {},
): Block {
  const content = typeof init === 'string' ? textRuns(init) : normalizeRuns(init)
  // 创建时刻的**默认落点**：所有「造一块」的路径都从这里过，只有库外的伪块
  // （反链伪行）与导入/测试显式指定时刻时才各自给值。
  const now = Date.now()
  return { id: uuidv7Hex(), content, children: [], created: now, modified: now, ...extra }
}

/**
 * **写块内容的唯一入口。**
 *
 * 内容有两重身份：普通块的内容是**用户写的字**，身份块的正文是**名字或投影**。
 * 把写入收在一处，是为了让「这次写的是内容还是名字」的判断只有一个落点 ——
 * 否则每加一条写路径都要各自记得它，漏一条就是一次静默改写（块首退格把子块并进
 * 前块时改掉标签名，就是这样发生的）。
 *
 * ⚠️ **新建块不走这里**：`mkBlock` 造出来的块还没有身份，内容随构造一次给定。
 *
 * ⚠️ **anno 的区间映射也只住这里**。正文一写，`anno.range` 就可能漂；维护点放在 29 个
 *    调用点的任何一个都会漏。映射按前缀/后缀剥离算出改了哪一段（`core/model/annos.ts`），
 *    格式操作剥出空编辑天然免疫，整块替换交给 quote 重定位。
 *    事务的改前快照与回滚把 `content`／`annos` 当同一格搬（`kb/memory.ts`），所以这里
 *    就地改 `b.annos` 之后，出口的 `annoOps` 会自动 diff 出 `anno.set`，落盘整列替换也认它。
 */
export function writeBlockContent(b: Block, content: readonly Run[]): void {
  const after = normalizeRuns(content)
  const annos = mapAnnos(b.content, after, b.annos ?? [])
  b.annos = annos.length === 0 ? undefined : annos
  b.content = after
}

/* ---------------------------------------------------------------- props */

/** 读一条属性（没有就是 `undefined`，**不返回默认值**——默认值属派生层） */
export function prop<T = unknown>(b: Block, id: SystemPropId | string): T | undefined {
  return b.props?.[id] as T | undefined
}

/** 写一条属性（返回新块，**不改入参**；块是不可变替换的，事务快照靠它） */
export function withProp(b: Block, id: SystemPropId | string, value: unknown): Block {
  return { ...b, props: { ...(b.props ?? {}), [id]: value } }
}

/* ---------------------------------------------------------------- journal */

/**
 * 日记块：
 *   · **身份 ＝ 有 `_date`**（不存标记）；**内容是日期，由 `_date` 派生显示**（日期**不进 `text`**）
 *   · **日期完全只读**：模型层没有任何写 `_date` 的路径
 *   · **一天一个**：id 由 (本地日) **确定性派生** ⇒ 并发/多设备打开同一天拿到同一个 id，天然幂等
 */
