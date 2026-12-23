/**
 * 块类型：**声明**（本文件）与**绑定**（渲染器、命令）分开。
 *
 * 判据：`_type` 是唯一一个「值必须来自封闭注册表」的块级字段。
 * 属性系统的前提是「值域开放、系统不需要认识它」；类型系统的前提正相反 ——
 * 「值必须被认识，否则没法画」。两个前提互斥 ⇒ 类型不能塞进属性袋，
 * 也不是一条可以由用户随便填的属性值。
 *
 * 为什么把声明与绑定拆开：声明要能物化进库、能被插件读（纯数据、可序列化），
 * 而渲染器是函数、不可序列化，只能留在代码里。把两者塞进同一条记录，
 * 声明就再也没法离开进程。
 *
 * ⚠️ 依赖方向：本模块 → `model.ts`，单向。`model.ts` 是零依赖叶子，
 *    反过来 import 会成环（`blockTypeOf` 与 `DEFAULT_BLOCK_TYPE` 留在那里）。
 */
import {
  ASSET_ALIGN_PROP,
  ASSET_PROP,
  ASSET_W_PROP,
  CALLOUT_PROP,
  DEFAULT_BLOCK_TYPE,
  MATH_TEXT_PROP,
  VIDEO_PROP,
  REF_PROP,
  assetSourceOf,
  blockTypeOf,
  codeTextOf,
  hasList,
  isAutomationBlock,
  isJournalBlock,
  isPropDefBlock,
  isQueryBlock,
  writeBlockContent,
  type Block,
} from './model.ts'
import { plainLen, type Run } from './runs.ts'
import { parseVideoLink } from '../infra/video-link.ts'

/**
 * 一个类型的**声明**：纯数据、可序列化、无函数。
 *
 * 类型回答的是「这一行的骨架是什么」，所以它能说的也只有骨架层面的事：
 * 有没有子块、正文可不可写、正文能不能跨行。具体画成什么样是绑定的事。
 */
export interface TypeDecl {
  /** 类型 id（`ns/kebab-name`；`core/*` 保留） */
  id: string
  /**
   * 子块是什么。
   * `content` —— 子块是内容（你组织的；页、普通块）
   * `none`    —— 不许有子块（占位型块）
   */
  children: 'content' | 'none'
  /**
   * 正文可不可写。
   * `editable` —— 正文是内容或名字，可编辑（普通块、页、标签、分割线的说明）
   * `readonly` —— 正文不是用户写的字（露面的空槽、引文抬头）
   */
  text: 'editable' | 'readonly'
  /**
   * 正文是否允许字面换行（`\n`）。
   * 只有代码块打开：它的正文是代码纯文本，不拆成行内 run；其余类型的正文是单行内容。
   */
  multiline?: boolean
  /**
   * **这一行的性质**：`paragraph`（缺省：一段普通正文，可拆、可并、可承载替换进来的段落）
   * ｜`label`（整块的一条标签，例如分割线的说明）。
   *
   * 与 `text` 不是同一条：`text` 说「有没有可写的字」，这条说「这一行是不是一段段落」。
   * 标签行**可写**却不参与段落级动作——Enter 拆它会把一条线拆成两条；邻行并进来会
   * 静默造出一句没被写过的标签；拿它当替换/跨块删除的拼接端，会得到「线还在、字进了标签」。
   * ⇒ 四个消费点读同一格：合并（`pairMergePlan`）、Enter 拆分、跨行替换的首块、跨块删除的两端。
   */
  line?: 'paragraph' | 'label'
  /**
   * **空标签行行首退格时，允许把这一块自己删掉。**
   *
   * 「正文空 + 只读」是**形状**，不是许可：露面与查询块正好长这样，删掉会静默丢掉
   * 一次露面/一整个查询。所以删除能力按类型显式声明，默认没有；空格行自己的退格
   * （删线）与「下一行退格不连带删线」都读这一格。
   */
  deleteOnBackspace?: boolean
  /**
   * **类型级「未命名」词条**（字典键，如 `ui.math.untitled`；纯数据，翻译在消费点做）。
   *
   * 代拟页地址（`untitledAliasOf`）读它：声明了的类型铸造「<词条>-<短 id>」。
   * 没声明 ⇒ 地址回落通用「未命名-<id>」——新类型上线必须在这里表态
   * （声明词条，或进枚举测试的通用回落名单并写理由），不许静默漏（`block-types.test` 钉）。
   */
  untitledKey?: string
}

/** 分割线的类型 id：出现在声明表、插入入口与渲染绑定三处，只写一份 */
export const DIVIDER_TYPE = 'core/divider'

/**
 * 露面块的类型 id（`TYPE_DECLS` 里一行）。
 *
 * 与其它类型 id 一起住这里、不住 `views/embed.ts`：类型词汇表只有这一处定义，
 * 而字段声明要按 id 给人话名字——id 留在 views 会让 model 反过来 import views。
 */
export const EMBED_TYPE = 'core/view-embed'

/** 引文与代码块的类型 id：声明、插入入口与静态投影共用同一份 id */
export const QUOTE_TYPE = 'core/quote'
/**
 * 引述块是**行容器**：它的正文是抬头（可选标题），真正的文字住在子块里——
 * 每一行一个块，各有 id ⇒ 可单独引用。判据只认类型；外观变体住 `_callout`。
 */
export function isQuoteContainer(b: Block): boolean {
  return blockTypeOf(b) === QUOTE_TYPE
}
export const CODE_TYPE = 'core/code'

/**
 * **图片块**的类型 id：一张图独占一块（资产的**块级露面**）。
 *
 * 与行内图片原子（`AssetRun`）是同一份资产的两种露面：原子占正文 1 格、跟着字走；
 * 这一块有自己的说明行、尺寸与折叠。资产本身仍是独立对象（内容寻址、字节在资产库），
 * 这一块只存它的 hash（`_asset`）。
 */
export const ASSET_TYPE = 'core/asset'

/**
 * **数学块**的类型 id：这一行就是一条公式（TeX 源住 content 的 `MathRun`）。
 *
 * 它不是「第二套数学」：行内 `$x$` 与块级 `$$x$$` 是同一枚 run 的两种布局。
 * 类型只声明骨架——行是公式（可以带一个同行标签）、子块是注释；
 * 源仍在 run 里，复制/搜索/撤销只有一份。
 */
export const MATH_TYPE = 'core/math'

/**
 * **视频块**的类型 id：行是标题，身体是 B 站／YouTube 的播放器（地址在 `_video`）。
 * 正文里的视频链接不会自己变成它，要用户说了才变。
 */
export const VIDEO_TYPE = 'core/video'

export function isVideoBlock(b: Block): boolean {
  return blockTypeOf(b) === VIDEO_TYPE
}

/** 这一行除了一条视频链接什么都没有 ⇒ 可以整行变成视频块 */
export function loneVideoLinkOf(b: Block): { url: string; text: string } | null {
  if (isVideoBlock(b) || !canConvertBlockType(b) || assetSourceOf(b) !== null || blockTypeOf(b) === CODE_TYPE || isMathBlock(b)) return null
  const runs = b.content.filter((r) => r.t !== 'text' || r.v.trim() !== '')
  const only = runs.length === 1 ? runs[0]! : null
  if (only === null || only.t !== 'link' || parseVideoLink(only.url) === null) return null
  return { url: only.url, text: only.v }
}

/** 这一块是不是数学块（只认骨架；是不是数学内容由 content 的 run 决定） */
export function isMathBlock(b: Block): boolean {
  return blockTypeOf(b) === MATH_TYPE
}

/** 这一块是不是分割线（只认类型 id，与 isMathBlock / isQuoteContainer 同一条判据） */
export function isDividerBlock(b: Block): boolean {
  return blockTypeOf(b) === DIVIDER_TYPE
}

/**
 * 纵向（↑/↓）落到这一行时光标必须去的偏移；`null` ⇒ 不强制落点，仍按调用方原规则。
 *
 * 分割线的正文格是 flex 居中的「线—说明—线」：原生纵移会把插入点落在说明开头或行容器，
 * 空说明时还可能落在零宽锚外。这一行只有一个可写位——说明末尾（空说明即 0）；
 * 上、下两个方向统一读这里，避免同一行因路径不同有两种光标位。
 */
export function verticalCaretOffset(b: Block): number | null {
  return isDividerBlock(b) ? plainLen(b.content) : null
}

/**
 * 类型声明表。
 *
 * `outline` 是默认类型（没有 `_type` 的块都是它），所以它必须有一条声明 ——
 * 否则「按声明判能力」会先把绝大多数块判成未知。
 */
export const TYPE_DECLS: Record<string, TypeDecl> = {
  [DEFAULT_BLOCK_TYPE]: { id: DEFAULT_BLOCK_TYPE, children: 'content', text: 'editable' },
  /**
   * **分割线**：一条线，可带一句说明——说明就是这一行的正文。
   *
   * 说明不是第二个槽，也不是 `_caption`：分割线本来没有正文，这是它的第一格字。
   * 它说的是这条线、以及后面那一段是什么，所以措辞走「说明」不借「标题」——
   * 这一块的身份还是线，不是标题。
   * `children:'none'`：线不装东西（子块按同级续写，见复制/导出的降级）。
   * `line:'label'`：说明是标签不是段落（四个消费点见字段说明）。
   * `deleteOnBackspace`：空的分割线在行首可被退格自删；下一行退格只删新行、不连带删线，
   * 有说明的线不整体删。
   */
  [DIVIDER_TYPE]: {
    id: DIVIDER_TYPE,
    children: 'none',
    text: 'editable',
    line: 'label',
    deleteOnBackspace: true,
  },
  /**
   * **露面块**（镜像／投影）：它自己不写正文、不能有子块。
   *
   * 为什么 `children: 'none'`：它的孩子是谁这个问题有两个答案（`children` 还是源的子块），
   * 所以数据上只留一个——子块归源，露面只画。
   * 正文只读：那一行画的是「这次露面」的抬头与身体，不是用户写的字。
   */
  [EMBED_TYPE]: { id: EMBED_TYPE, children: 'none', text: 'readonly' },
  /** 引述是**行容器**：抬头只画变体徽章，正文住在子块里，每行一个块（可单独引用）。抬头正文只读，不会在徽章后面打字。 */
  [QUOTE_TYPE]: { id: QUOTE_TYPE, children: 'content', text: 'readonly' },
  [CODE_TYPE]: { id: CODE_TYPE, children: 'content', text: 'editable', multiline: true, untitledKey: 'ui.code.untitled' },
  /**
   * **图片块**：行是说明（可空），身体是图。
   *
   * 正文可写（366：`content` 恒等于这一行说的话）；`multiline: false`——
   * 说明是一行，长文该另起子块，不要在同一条说明里换行。
   */
  [ASSET_TYPE]: { id: ASSET_TYPE, children: 'content', text: 'editable', untitledKey: 'ui.asset.unnamed' },
  /**
   * **数学块**：行是标题（`content`），身体是公式（`_math`）。子块是注释/推导。
   *
   * 这是有身体块的统一范式：代码＝标题＋`_code`，图片＝说明＋`_asset`，
   * 查询＝名字＋`_query`，数学＝标题＋`_math`。标题非唯一、可空；别名才是身份。
   * `text:'editable'` 说的是**标题可写**；公式 source 是身体，走专用编辑器。
   * 行内 `$x$` 仍是 `MathRun`；块级公式不再住 content（`mathContentHasDisplay` 拦旧形状）。
   */
  [MATH_TYPE]: { id: MATH_TYPE, children: 'content', text: 'editable', untitledKey: 'ui.math.untitled' },
  /** **视频块**：行是标题，身体是播放器；子块是笔记和总结 */
  [VIDEO_TYPE]: { id: VIDEO_TYPE, children: 'content', text: 'editable', untitledKey: 'ui.video.untitled' },
}

/**
 * 这一块的类型声明。
 *
 * ⚠️ **不认识的类型降级成默认类型的声明**：未知类型仍然要画出来（兜底渲染），
 *    数据也一个字节不能丢。降级是**读侧**的事：写侧可以写进一个本版不认识的
 *    id（可能是别的版本或插件写的），读的时候不认识就按大纲行对待。
 */
export function typeDeclOf(b: Block): TypeDecl {
  return TYPE_DECLS[blockTypeOf(b)] ?? TYPE_DECLS[DEFAULT_BLOCK_TYPE]!
}

/**
 * **这一行是不是标签行**（缺省＝段落行）。四个消费点见 `TypeDecl.line`：
 * 合并、Enter 拆分、跨行替换的首块、跨块删除的两端。
 */
export function isLabelLine(b: Block): boolean {
  return typeDeclOf(b).line === 'label'
}

/**
 * **这一行的正文能不能写**（打字、拆块、合并、程序化整段替换共用这一条）。
 *
 * `content` 是**这一块在大纲里那一行**说的话：页/标签是描述，查询/自动化是名字，
 * 代码/露面是标题（代码文档在 `_code` 里）。
 *
 * 有两类块的正文不是用户写的字：字段定义的名字（改名走命令）与日记的日期投影；
 * 还有一类块的行**不是可编辑的正文**（类型声明说 `text: 'readonly'`，例如露面的空槽、
 * 引文抬头）。把别的块的正文并进它们，用户只按了一次退格，换来的是一次**静默改名**
 * （更糟的是往只读的日期行里塞字，而日期行的正文恒空是一条不变量）。
 * 所以要有一道判据挡在所有内容写路径前面 —— **一条**判据，不是每个调用点各判一次。
 *
 * ⚠️ **页与标签的正文可写**：名字住在 `_aliases`，正文是描述。
 * ⚠️ **查询/自动化块的正文也可写**：名字就是它们那一行，与别的行同一条写路径
 *    （它们不会被合并掉——`mergeIntoPrevPlan` 拒绝有身份或有身体的块）。
 *    ⇒ 但**「按区间改写」不是这条路**：把正文里命中的词转成引用会**原地改掉名字**，
 *    那是另一件事，判据是 `canRewriteContent`（见下），不在这里放行。
 * ⚠️ 住在类型模块而不是 `model.ts`：这条判据要看类型声明，而 `model.ts` 是
 *    零依赖叶子（依赖只能从这边指向它）。放在声明旁边也更顺：它本来就是声明里的一格。
 * ⚠️ **改名不走这条判据**：改名写的是 `_aliases`，它走 `core/alias.ts`。
 */
export function canWriteText(b: Block): boolean {
  return !isJournalBlock(b) && !isPropDefBlock(b) && typeDeclOf(b).text !== 'readonly'
}

/**
 * 数学块的**行**是标题；公式身体在 `_math`。这条只拦旧形状：
 * 标题里可以有行内 `$…$`，但不能把一枚 `display:true` 的 MathRun 当第二份身体。
 */
export function mathContentHasDisplay(content: readonly Run[]): boolean {
  return content.some((r) => r.t === 'math' && r.display === true)
}

/**
 * **这一格的 content 能不能出现在同步流里**（发送侧 / 接收侧 / 落库前共用这一条）。
 *
 * ## 为什么它不能就是 `canWriteText`
 *
 * `canWriteText` 的主语是**块**（「这一行有没有可写的正文」），而同步四层要回答的是
 * 「**这一格**（某块的 content）该不该被写出去 / 收下来 / 落库」。两个问题在「块已存在
 * 且是普通块」时重合，在另外两种情况下不重合：
 *
 * - **新块 genesis**：块还不存在，没有「受保护的正文」可言——正文随构造给定；
 * - **字段定义改名**：它的正文**就是名字**，走的是整行命名路径（`tx.renameDef`），
 *   与普通打字是两件事。
 *
 * 主语错位的代价是实测过的：这条判据曾在四处各写一遍，且已经漂移（有的带新块豁免、
 * 有的带字段定义豁免、有的用否定的合取）。加一条豁免要记住改四处，漏一处就是静默
 * 数据问题——所以差异必须**进签名**，不能进实现。
 *
 * @param pre 本地已有的这一块；`undefined` ⇒ 这是 genesis（新块），放行
 * @param opts.allowPropDefRename 是否放行字段定义的正文（发送侧/接收侧/落库前都为 true：
 *        它走的是整行改名，不是普通内容写）
 */
export function canCarryContent(
  pre: Block | undefined,
  opts: { allowPropDefRename: boolean },
): boolean {
  if (pre === undefined) return true // genesis：块还没有身份，正文随构造给定
  if (canWriteText(pre)) return true
  return opts.allowPropDefRename && isPropDefBlock(pre)
}

/**
 * **这一行的正文能不能按区间改写**（把命中的词换成引用、把选区转成引用……）。
 *
 * 与 `canWriteText` 回答的不是同一个问题，别合并：
 *   · `canWriteText` 问「这一行有没有可写的正文」——查询块的名字**是**正文，答「有」；
 *   · 这条问「能不能只改其中一段」——名字是一个**整体**，切掉一段再拼回去就是
 *     一次静默改名（`转换守卫页STU 查询块` → ` 查询块`，一个字节的报错都没有）。
 *     用户要改名字，走的是「正对着这一行打字」，不是「把某个词转成引用」。
 *
 * 判据与 `canWriteText` 只差一条：正文是**名字**的块（查询／自动化）不给区间改写。
 * 页与标签的正文是描述（名字在 `_aliases`），照常可改。
 */
export function canRewriteContent(b: Block): boolean {
  return canWriteText(b) && !isQueryBlock(b) && !isAutomationBlock(b)
}

/**
 * 写一个块的类型（幂等，返回是否真的改了）。
 *
 * ⚠️ **不认识的值不拒绝**：降级是**读侧**的事（`typeDeclOf` 会把未知类型当默认类型画）。
 *    写侧不该假装认识所有类型 —— 插件或更新版本写进来的 id 在这一层被挡住，
 *    用户看到的会是「设了却没生效」，而原因在另一层。
 * ⚠️ **换类型清旧参数**：参数只对自己的骨架有意义。代码块的语言留在 `_lang`，
 *    转回别的骨架时就成了没人读的旧解释；清掉它，撤销仍一步全回。
 */
export function setBlockType(b: Block, typeId: string): boolean {
  if (blockTypeOf(b) === typeId) return false
  const props = { ...(b.props ?? {}) }
  // 默认类型不落 `_type`：没有这个键就是默认类型，多存一份等于同一件事有两个答案
  if (typeId === DEFAULT_BLOCK_TYPE) delete props._type
  else props._type = typeId
  if (typeId !== CODE_TYPE) delete props._lang
  // 代码文档只对代码骨架有意义；换回普通骨架后它就成了看不见的旧解释
  if (typeId !== CODE_TYPE) delete props._code
  if (typeId !== VIDEO_TYPE) delete props[VIDEO_PROP]
  // 行样式只对正文骨架有意义（引文/代码/图片的抬头不是「兄弟里的一行」）
  if (typeId !== DEFAULT_BLOCK_TYPE) {
    delete props._style
    delete props._start
  }
  // 资产块的身体同理：换走以后那份来源没有落点，留着就是一份没人读的旧解释
  if (typeId !== ASSET_TYPE) {
    delete props[ASSET_PROP]
    delete props[REF_PROP]
  }
  // 尺寸/对齐只对图片块有意义：换走之后它们不再有读者
  if (typeId !== ASSET_TYPE) {
    delete props[ASSET_W_PROP]
    delete props[ASSET_ALIGN_PROP]
  }
  // 引述变体同理：转回正文后它只是一份没人读的旧解释
  if (typeId !== QUOTE_TYPE) delete props[CALLOUT_PROP]
  // 属性袋也不留空壳：`{}` 与「没有属性」在快照比较里是两种东西
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
  return true
}

/**
 * 换骨架的准入：身份块的名字与日记的日期都不住在正文里，改 `_type` 会换掉渲染骨架
 * 却改不动那一格内容；只读类型根本没有可写正文。入口与命令处理器共用这一份判据。
 *
 * 引述是**行容器**：抬头只读（变体徽章），但它的子块是可写内容，换骨架仍有意义
 * （例如转回正文摘掉竖线）。否则引述一旦造成就没有回头路。
 */
export function canConvertBlockType(b: Block): boolean {
  // 查询/自动化是**有身体的对象**：换骨架会留下一份读不出来的旧配置（条件/定义没有落点）
  return (
    (canWriteText(b) || isQuoteContainer(b)) &&
    !isQueryBlock(b) &&
    !isAutomationBlock(b) &&
    !hasList(b, 'page') &&
    !hasList(b, 'tag')
  )
}

/**
 * **转为数学块怎么搬运内容**（`null` = 不能无损地转）。
 *
 * 数学块装得下两样东西：行（标题）与公式源（`_math`），外加原样子块。换骨架时按这个落点安置：
 *   · 行内容留在行上（数学块的行本来就是可写标题）——不猜它是不是 TeX，也不丢它；
 *   · 整行只一枚数学 run ⇒ 它就是公式，升成身体（`takeLine`，标题清空）；
 *   · 代码块的正文（`_code`）是纯文本，搬进 `_math` 当公式源（标题照旧）；
 *   · 图片块的身体（`_asset`/`_ref`）是图，没处安放 ⇒ 不给转。
 *
 * 菜单准入（`blockCanBecomeMath`）与写入路径（`convertBlockToMath`）共用这一份，
 * 不在两边各算一次——以前只按 `content` 判，代码正文就被换骨架静默清掉了。
 */
interface MathConversionPlan {
  source: string
  takeLine: boolean
}

function mathConversionPlanOf(b: Block): MathConversionPlan | null {
  if (isMathBlock(b) || !canConvertBlockType(b)) return null
  // 图进不了公式：转换会丢掉资产引用（清掉 _asset/_ref），直接不给入口
  if (assetSourceOf(b) !== null) return null
  if (blockTypeOf(b) === CODE_TYPE) {
    const code = codeTextOf(b).trim()
    if (code !== '') return { source: code, takeLine: false }
  }
  const lone = b.content.length === 1 && b.content[0]!.t === 'math' ? b.content[0]! : null
  if (lone) return { source: lone.tex.trim(), takeLine: true }
  return { source: '', takeLine: false }
}

/** 这一块能不能无损地转成数学块（菜单准入用；与 `convertBlockToMath` 同一判据） */
export function canBecomeMathBlock(b: Block): boolean {
  return mathConversionPlanOf(b) !== null
}

/**
 * 把一块无损耗地转成数学块：按同一份搬运计划安放内容后换骨架。
 * 返回 `false` ⇒ 不能转（图片身体等）且一个字节都不动。
 */
export function convertBlockToMath(b: Block): boolean {
  const plan = mathConversionPlanOf(b)
  if (!plan) return false
  setBlockType(b, MATH_TYPE)
  if (plan.takeLine) writeBlockContent(b, [])
  const props = { ...(b.props ?? {}) }
  if (plan.source === '') delete props[MATH_TEXT_PROP]
  else props[MATH_TEXT_PROP] = plan.source
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
  return true
}
