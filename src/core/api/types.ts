/**
 * **机器接口的参数代数**（外部调用方与既有查询语言共用同一份寻址纪律）。
 *
 * 两种 ref，各管一件事：
 *   · `BlockRef` —— 指向一块：按 id、按地址（页面名）、按日记日期三选一；
 *   · `NameRef` —— 指向一个**名字域**里的成员：标签、属性定义、选项值，按 id 或名字。
 *
 * 判别只看**显式标记的键**，不按字符串形状猜种类（名字改名后按旧名即静默建新 ——
 * `created` 清单让这件事可观测，id 形态永不漂移）。裸字符串只在 `NameRef` 位接受，
 * 读作 `{name}`：那一格没有第二种合法读法；`BlockRef` 位的字符串有三种读法，一律拒。
 */
import type { ReadField, ReadIncomplete, ReadTruncated } from '../read/index.ts'
import type { Run } from '../model/runs.ts'

/** 行内 content 的一枚 run（与存储同形；未知 `t` 按不透明对象透传） */
export type ApiRun = Run

/** 指向一块的三种显式形态，恰一 */
export type BlockRef = { id: string } | { alias: string } | { date: string }

/** 指向名字域成员的两种显式形态（裸字符串是 `{name}` 的简写，只在这一位） */
export type NameRef = { id: string } | { name: string }

/** `core.api/insert-markdown` 的成功结果：插入面全枚举，副作用无一静默。 */
export interface ApiInsertResult {
  /** 新插入的根块 id（空块接管时首根是被接管块自己的 id） */
  rootIds: string[]
  /** 本次新建的块数（接管的那一块不算新建） */
  insertedCount: number
  /** markdown 里未支持的语法种类（原文已带出，非致命） */
  unsupported: string[]
  /** 本次 ensure 出来的东西：改名漂移靠这份清单可观测 */
  created: {
    /** parent 是新建的页／日记块时为真 */
    parentCreated: boolean
    /** 新建的标签名（按解析序、去重） */
    tags: string[]
    /** 新建的选项（属性显示名 → 选项名） */
    choices: { prop: string; label: string }[]
  }
}

/** 读投影里的一条属性行（自然值、空/未填/派生/省略数都在结构化字段里） */
export type ApiReadField = ReadField

/** 属性定义的 schema 形状。 */
export interface ApiPropertySchema {
  kind: string
  format?: string
  cardinality: 'one' | 'many'
  /** 专属定义的属主标签 id；全局定义省略 */
  exclusiveTo?: string
}

/** 标签声明的成员字段（`_fieldDefs` 的活定义投影；悬空 ref 跳过）。 */
export interface ApiDeclaredField {
  id: string
  label: string
  schema: ApiPropertySchema
  /** 仅 select 定义有；顺序即选项序 */
  choices?: { id: string; label: string }[]
}

/** 单块摘要（`get-block` 与它的 children 共用同一形状，递归层级有界）。 */
export interface ApiBlockSummary {
  id: string
  /** 直接父块 id；顶层块为 `null` */
  parentId: string | null
  /** 主别名（`_aliases[0]`）；没有地址为 `null` */
  alias: string | null
  aliases: string[]
  /** 正文纯文本投影（有损视图，给搜索/预览/LLM；保真读写用 content） */
  text: string
  /**
   * 正文的行内内容（Run[]，与存储同形，读写同构）；预算把这一块的 text 截断时缺席
   * （truncated 已说明；绝不给半截 runs）。
   */
  content?: ApiRun[]
  /** 块类型（`blockTypeOf`：缺省 `outline`，代码/引文/图片等各有类型） */
  type: string
  /** 派生身份（`identityTags`：page/tag/journal/schema/query/automation） */
  identities: string[]
  /** 属性定义块的 schema 形状（仅属性定义块有） */
  schema?: ApiPropertySchema
  /** 属性定义块的活选项（仅属性定义块有；顺序即选项序） */
  choices?: { id: string; label: string }[]
  /** 标签声明的成员字段（仅标签块有；空数组表示未声明任何标签属性） */
  declaredFields?: ApiDeclaredField[]
  /** 本块当前标签声明的适用字段（按标签声明序去重；有标签时出现，空数组表示没有字段） */
  tagFields?: ApiDeclaredField[]
  /** 查询块的条件（仅查询块有；`_query` 原值） */
  query?: unknown
  /** 归属标签的主名（顺序同 `_tags`） */
  tags: string[]
  /** 归属标签 id（悬空 id 保留） */
  tagIds: string[]
  /** 自然值属性（键＝属性显示名；select→选项名，ref→`{id, alias}`）；由 fields 中有值的项派生 */
  props: Record<string, unknown>
  /** 统一读取投影的属性行（含已声明未填、派生、待定、多值省略数；隐藏字段已过滤） */
  fields: ApiReadField[]
  /** 文档模式（`_docMode:true` 时出现；聚焦成整屏时按文档排版，不改 `_style`） */
  docMode?: boolean
  /** 资产块指向的内容 hash（`_asset`，SHA-256 小写 hex；仅资产块有） */
  asset?: string
  /** 日记块的日期（仅日记块有） */
  date?: string
  /** 子块摘要（仅 `includeChildren:true` 且 depth > 0 时出现） */
  children?: ApiBlockSummary[]
  /** 活子块总数（截断前） */
  childrenCount?: number
  /** 子块因单层/总预算被截断时为真 */
  childrenTruncated?: boolean
  /** 这一块的子树因预算被截断（显式；不静默截断） */
  truncated?: ReadTruncated
  /** 子树未装载/children 未知/定义块未装载（工作集部分装载） */
  incomplete?: ReadIncomplete
}

/** `get-block` 可选反链投影：按既有索引选的来源块，复用同一读取视图 */
export interface ApiBacklinksResult {
  targetId: string
  total: number
  entries: {
    blockId: string
    rootId: string
    path: { id: string; name: string }[]
    text: string
    tags: string[]
    fields: ApiReadField[]
    count: number
  }[]
  truncated?: ReadTruncated
  incomplete?: ReadIncomplete
}

/** `core.api/render-markdown` 引用的库内资产 */
export interface ApiMarkdownAsset {
  hash: string
  mime: string
  ext: string
}

/** `core.api/render-markdown` 的结果：单向投影；截断/不完整必须显式回传 */
export interface ApiRenderMarkdownResult {
  markdown: string
  assets: ApiMarkdownAsset[]
  truncated?: ReadTruncated
  incomplete?: ReadIncomplete
}

/** `core.api/read-asset` 的结果：按 hash 读一份字节（base64） */
export interface ApiReadAssetResult {
  hash: string
  mime: string
  ext: string
  size: number
  base64: string
}

/** `core.api/get-block` 的结果：读模式，解析不到是 `{exists:false}` + warnings。 */
export interface ApiGetBlockResult {
  exists: boolean
  block?: ApiBlockSummary
  /** 批量读（`blocks` 参数）时逐项结果；单项读时省略 */
  results?: ApiGetBlockResult[]
  /** 请求里显式点名的标签块（`tags`）解析结果；只读，缺失只在 warnings 报告 */
  tagBlocks?: ApiBlockSummary[]
  /** `format:'text'` 时的文本读投影（正文大纲；元数据独立行，不混进正文） */
  text?: string
  /** `includeBacklinks:true` 时的反链投影 */
  backlinks?: ApiBacklinksResult
  truncated?: ReadTruncated
  incomplete?: ReadIncomplete
  warnings: string[]
}

/** `core.api/find-blocks` 的结果：查无此栏是合法答案（`exists:false`＋`warnings`）。 */
export interface ApiFindResult {
  exists: boolean
  /** 截断前的命中总数 */
  total: number
  matches: {
    blockId: string
    /** 直接父块 id；顶层块为 `null` */
    parentId: string | null
    /** 正文纯文本摘录（供调用方自判全等，不另设 exact 原子） */
    text: string
    /** 块自己的非系统属性（落盘原值：select/ref 存 id） */
    props: Record<string, unknown>
    aliases: string[]
    /** 归属标签的主名（顺序同 `_tags`） */
    tags: string[]
    type: string
    identities: string[]
  }[]
  /** 解析不到的字段／标签／目标（读模式不建任何东西，缺了就说名字） */
  warnings: string[]
  /** 命中总数超过本次返回的 matches（被 limit 截断）时为真 */
  truncated: boolean
}

/** `core.api/update-block` 的成功结果：改了什么与本次 ensure 出来的副作用。 */
export interface ApiUpdateResult {
  blockId: string
  /** 真的写入了为 true；`validateOnly: true` 的预检为 false（零写入） */
  updated: boolean
  /** 本次请求并生效的字段（按 text/content/tags/props/aliases/docMode 固定序） */
  changed: ('text' | 'content' | 'tags' | 'props' | 'aliases' | 'docMode')[]
  created: {
    tags: string[]
    choices: { prop: string; label: string }[]
  }
  /** 写入后的真实块摘要（标签/自然值与适用字段）；`validateOnly` 预检不产生 */
  block?: ApiBlockSummary
  /** `validateOnly: true` 预检通过时在场 */
  validatedOnly?: true
}

/** `core.api/delete-block` 的结果：软删成功或目标本就不在（幂等）。 */
export type ApiDeleteResult =
  | { exists: true; blockId: string; deleted: boolean; validatedOnly?: true }
  | { exists: false; blockId: null; deleted: false }

/** `core.api/create-page`：按名找或建页块。 */
export interface ApiCreatePageResult {
  pageId: string
  created: boolean
}

/** `core.api/ensure-journal`：物化某天日记块（复用/复活/新建）。 */
export interface ApiEnsureJournalResult {
  journalId: string
  created: boolean
}

/** `core.api/create-query`：新建查询块（条件经 `isQuerySpec` 验形并 canonical）。 */
export interface ApiCreateQueryResult {
  blockId: string
  parentId: string | null
  parentCreated: boolean
}

/** `core.api/move-block`：把一块连子树搬到目标容器（index 为落位后的实际下标）。 */
export interface ApiMoveBlockResult {
  blockId: string
  parentId: string
  index: number
  /** 真的搬了为 true；`validateOnly: true` 的预检为 false（零写入） */
  moved: boolean
  /** `validateOnly: true` 预检通过时在场 */
  validatedOnly?: true
}

/** `core.api/ensure-tag` 的结果：标签块已就位。 */
export interface ApiEnsureTagResult {
  tagId: string
  created: boolean
}

/** `core.api/add-choice` 的结果：选项已添加或复活。 */
export interface ApiAddChoiceResult {
  propId: string
  choiceId: string
  label: string
  created: boolean
}

/** `core.api/rename-property` 的结果：属性定义显示名已就位。 */
export interface ApiRenamePropertyResult {
  propId: string
  label: string
  changed: boolean
}

/** `core.api/ensure-property` 的结果：定义已就位（新建与否都说清）。 */
export interface ApiEnsurePropertyResult {
  /** 属性定义块 id（insert/find 的 props 用这个身份落盘） */
  propId: string
  /** 本次新建＝true；复用已有同名同 kind 定义＝false（兼作只读探针） */
  created: boolean
}

/**
 * `core.api/propose-run` 的结果：提案已交给用户确认（库未改）。
 * 确认/放弃只发生在界面上；外部调用方按 `runId` 识别这一次提案。
 */
export interface ApiProposeRunResult {
  runId: string
  automationId: string
  name: string
  /** 去重后、按调用方顺序的目标块 id */
  targetIds: string[]
  /** 全部目标冻结步骤的总数 */
  stepCount: number
}

/** 机器命令的失败形状（错误码稳定、文案是契约文案不是界面文案）。 */
export interface ApiErrorPayload {
  ok: false
  error: { code: string; message: string }
}

/** `core.api/*` 命令的回执：成功带结果，失败带稳定错误码。 */
export type ApiCommandReply<T> = ({ ok: true } & T) | ApiErrorPayload
