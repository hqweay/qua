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
  }[]
  /** 解析不到的字段／标签／目标（读模式不建任何东西，缺了就说名字） */
  warnings: string[]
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

/** 两个 `core.api/*` 命令的回执：成功带结果，失败带稳定错误码。 */
export type ApiCommandReply<T> = ({ ok: true } & T) | ApiErrorPayload
