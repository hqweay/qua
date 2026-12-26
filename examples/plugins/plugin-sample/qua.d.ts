/**
 * Qua 插件接口（api 1）的类型说明，只给编辑器看，不参与运行。
 * 在 js 文件开头写上这两行就有提示和检查：
 *
 *   // @ts-check
 *   /// <reference path="./qua.d.ts" />
 */

/** 指一块内容：按 id、按页面名，或按日记日期（2026-01-31） */
type QuaBlockRef = { id: string } | { alias: string } | { date: string }
/** 指一个标签、属性或选项：写名字，或写 id */
type QuaNameRef = string | { id: string } | { name: string }

/** 一次动作发生在哪儿 */
interface QuaContext {
  /** 作用在哪几块：选中的几块、右键点的那块，或光标所在的那块 */
  blockIds: string[]
  /** 当前打开的是哪一页 */
  pageId: string
}

interface QuaField {
  propId: string
  label: string
  kind: string
  cardinality: 'one' | 'many'
  /** 填了没有 */
  filled: boolean
  value?: unknown
}

interface QuaDeclaredField {
  id: string
  label: string
  schema: { kind: string; format?: string; cardinality: 'one' | 'many' }
  /** 单选属性的选项 */
  choices?: { id: string; label: string }[]
}

/** 文字的格式（可以同时有几个） */
interface QuaMarks {
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  /** 行内代码 */
  code?: true
  /** 字色：red / orange / yellow / green / blue / violet / gray，或 #rrggbb */
  ink?: string
  /** 底色：同上 */
  bg?: string
}

/**
 * 行内内容里的一枚 run。块的正文 = run 的数组（`QuaBlock.content`），读写用同一个形状。
 * 改文字时只动 `t: 'text'` 的 run，别的 run（引用、链接、图片、公式…）原样传回就不会丢。
 * 以后新增的种类不在这个联合里，但运行时原样透传（写回时自带 id）。
 */
type QuaRun =
  | { t: 'text'; v: string; marks?: QuaMarks; cloze?: string }
  | {
      t: 'ref'
      id: string
      to?: string
      flavor?: 'tag' | 'obj'
      label?: string
      /** 这一处引用的显示名；不写就跟随目标的名字 */
      anchor?: string
      /** 日期引用的日期（YYYY-MM-DD） */
      date?: string
      marks?: QuaMarks
      cloze?: string
    }
  | { t: 'link'; id: string; v: string; url: string; title?: string; marks?: QuaMarks; cloze?: string }
  | { t: 'asset'; id: string; /** 资产的内容 hash（64 位小写十六进制） */ asset: string; label?: string; cloze?: string }
  | { t: 'math'; id: string; tex: string; display?: true; cloze?: string }
  | { t: 'card'; id: string; dir: 'forward' | 'back' | 'both' }

interface QuaBlock {
  id: string
  /** 上一层那块；最顶层的块是 null */
  parentId: string | null
  /** 页面名（第一个名字）；普通内容没有名字，是 null */
  alias: string | null
  aliases: string[]
  /** 纯文字，不含加粗、链接这些格式（有损视图，给人看/搜索/给 AI；保真读写用 content） */
  text: string
  /** 正文的行内内容：文字（带格式）、引用、链接、图片、公式…原样的一份；预算把 text 截断时没有这一项 */
  content?: QuaRun[]
  /** 'outline' 是普通内容，另有代码、引文、图片等 */
  type: string
  /** 'page'、'tag'、'journal'、'query' 等；普通内容是空的 */
  identities: string[]
  tags: string[]
  /** 和 tags 一一对应 */
  tagIds: string[]
  /** 填了的属性：属性名 → 值 */
  props: Record<string, unknown>
  /** 全部属性，包括还没填的 */
  fields: QuaField[]
  /** 这一块的标签规定了哪些属性 */
  tagFields?: QuaDeclaredField[]
  /** 标签块自己规定的属性 */
  declaredFields?: QuaDeclaredField[]
  /** 日记的日期 */
  date?: string
  /** 只有 includeChildren: true 时才有 */
  children?: QuaBlock[]
  childrenCount?: number
  /** 下一层太多，没有全给 */
  childrenTruncated?: boolean
}

/** 查询条件，可以互相套：all 全部满足，any 满足一个，not 不满足 */
type QuaCondition =
  /** 是什么：schema 是属性，note 是给别的内容写的备注 */
  | { role: 'page' | 'tag' | 'journal' | 'query' | 'note' | 'schema' | 'automation' }
  /** 带某个标签，写标签 id */
  | { tag: string }
  /** 正文里有这段字 */
  | { text: string }
  /** 属性，写属性 id：有没有这一项（exists）、填没填（empty）、等于、包含、比大小 */
  | { prop: { id: string; exists?: boolean; empty?: boolean; eq?: unknown; neq?: unknown; contains?: string; gt?: unknown; gte?: unknown; lt?: unknown; lte?: unknown } }
  /** 上面某一层满足条件 */
  | { up: QuaCondition }
  /** 下面某一层满足条件 */
  | { down: QuaCondition }
  | { all: QuaCondition[] }
  | { any: QuaCondition[] }
  | { not: QuaCondition }

/** qua.api 能用的全部命令 */
interface QuaApi {
  /** 找内容：几个条件要同时满足，至少写一个。找不到时 exists 是 false，不会报错 */
  'find-blocks': {
    args: {
      textContains?: string
      /** 要同时带有这些标签 */
      tags?: QuaNameRef[]
      /** 属性名 → 值；给一组值表示满足任意一个 */
      props?: Record<string, unknown>
      kind?: 'page' | 'tag' | 'journal' | 'property' | 'query' | 'automation' | 'note'
      /** 直接在谁下面 */
      parent?: QuaBlockRef
      block?: QuaBlockRef
      /** 不写是 20，最多 100 */
      limit?: number
    }
    result: {
      exists: boolean
      /** 一共有多少，可能比 matches 多 */
      total: number
      matches: {
        blockId: string
        parentId: string | null
        text: string
        aliases: string[]
        tags: string[]
        type: string
        identities: string[]
        /** 属性 id → 存的原值；要属性名和选项名请再用 get-block */
        props: Record<string, unknown>
      }[]
      truncated: boolean
      /** 哪个标签、属性名没找到 */
      warnings: string[]
    }
  }
  /** 把一块（通常是一页）读成 Markdown 文本；和导出共用同一份规则，不改笔记 */
  'render-markdown': {
    args: {
      block: QuaBlockRef
      /** 'markdown-document'（默认）或 'markdown-outline' */
      format?: 'markdown-document' | 'markdown-outline'
      /** 文本 run 的出口方式：literal 保字面（默认转义）；raw 按 Markdown 源原样写（不转义） */
      textMode?: 'literal' | 'raw'
      /** 不带根标题（页面/日记/文档根，或普通内容根自己那一行） */
      omitRootTitle?: boolean
      /** 内容很多时限制读取；被截断会在 truncated 里说明 */
      budget?: { maxNodes?: number; maxChildren?: number; maxChars?: number; maxDepth?: number }
    }
    result: {
      markdown: string
      /** 正文引用到的库内资产（按出现顺序去重）；用 read-asset 取字节 */
      assets: { hash: string; mime: string; ext: string }[]
      /** 被节点/子块/字符预算截断时出现 */
      truncated?: { reason: string; omitted: number }
      /** 子树不全（页面未完整装载）时出现；发布前应当停手 */
      incomplete?: { at: string; reason: string }
    }
  }
  /** 按内容 hash 读库内一份资产（base64，最多 8 MB）；只读 */
  'read-asset': {
    args: { hash: string }
    result: { hash: string; mime: string; ext: string; size: number; base64: string }
  }
  /** 取一块（block）或最多 50 块（blocks，结果在 results 里） */
  'get-block': {
    args: {
      block?: QuaBlockRef
      blocks?: QuaBlockRef[]
      includeChildren?: boolean
      /** 往下取几层，0–5，不写是 1 */
      depth?: number
      /** 顺便查这些标签规定了哪些属性，结果在 tagBlocks 里 */
      tags?: QuaNameRef[]
      /** 顺便查谁引用了它 */
      includeBacklinks?: boolean
      /** 'text' 时另给一份缩进好的纯文字，在 text 里 */
      format?: 'json' | 'text'
      /** 内容很多时，最多取多少 */
      budget?: { maxNodes?: number; maxChildren?: number; maxChars?: number; maxValues?: number; maxDepth?: number }
    }
    result: {
      exists: boolean
      /** 找不到时没有这一项 */
      block?: QuaBlock
      results?: { exists: boolean; block?: QuaBlock }[]
      tagBlocks?: QuaBlock[]
      text?: string
      backlinks?: { total: number; entries: { blockId: string; rootId: string; text: string; tags: string[] }[] }
      warnings: string[]
    }
  }
  /** 把一段 Markdown 插到 parent 下面。parent 是空行时直接填进去；页面或日记不存在会自动建 */
  'insert-markdown': {
    args: {
      markdown: string
      parent: QuaBlockRef
      /** 插在第几个，从 0 数；不写就放最后 */
      index?: number
      /** 给插进去的每一条最上层内容都加上；没有的标签会自动建 */
      tags?: QuaNameRef[]
      /** 属性名 → 值；属性要先存在 */
      props?: Record<string, unknown>
      /** 'document' 保留段落样式，不写是大纲 */
      mode?: 'outline' | 'document'
      docMode?: boolean
    }
    result: {
      /** 新内容最上层的 id */
      rootIds: string[]
      insertedCount: number
      /** 不支持的 Markdown 写法 */
      unsupported: string[]
      created: { parentCreated: boolean; tags: string[]; choices: { prop: string; label: string }[] }
    }
  }
  /** 改一块。写了哪项改哪项，一次可以改几项 */
  'update-block': {
    args: {
      block: QuaBlockRef
      /** 整行替换，可以用行内 Markdown，不能换行。会把原有格式整套换掉（有损）；要保住格式用 content */
      text?: string
      /**
       * 整份替换正文的行内内容（和 text 二选一）。形状就是 get-block 返回的 content：
       * 改文字时只改 `t: 'text'` 的 run，其余原样传回。新建的原子 run（ref/link/asset/math/card）
       * 可以不写 id，由宿主补发；写了的 id 在同一块里不能重复；未知种类的 run 原样保留（要自带 id）。
       * 有一处不合法就整笔拒收，错误里带出错的位置。
       */
      content?: QuaRun[]
      /** 加这几个标签，原有的不动；没有的标签会自动建 */
      addTags?: QuaNameRef[]
      /** 去掉这几个标签，别的不动 */
      removeTags?: QuaNameRef[]
      /** 整组替换成这些，[] 是全部去掉；不能和 addTags、removeTags 一起用 */
      tags?: QuaNameRef[]
      /** 属性名 → 值；null 是清空 */
      props?: Record<string, unknown>
      /** 整组替换；给页面改名就是改第一个 */
      aliases?: string[]
      docMode?: boolean
      /** 只检查写得对不对，不真的改 */
      validateOnly?: boolean
    }
    result: {
      blockId: string
      updated: boolean
      changed: ('text' | 'content' | 'tags' | 'props' | 'aliases' | 'docMode')[]
      created: { tags: string[]; choices: { prop: string; label: string }[] }
      block?: QuaBlock
    }
  }
  /** 删掉一块和它下面的全部内容，进回收站。今天的日记不能删 */
  'delete-block': {
    args: { block: QuaBlockRef; validateOnly?: boolean }
    result: { exists: boolean; blockId: string | null; deleted: boolean }
  }
  /** 搬到另一块下面，下面的内容跟着走 */
  'move-block': {
    args: { block: QuaBlockRef; parent: QuaBlockRef; index?: number; validateOnly?: boolean }
    result: { blockId: string; parentId: string; index: number; moved: boolean }
  }
  /** 按名字找页面，没有就建 */
  'create-page': { args: { name: string }; result: { pageId: string; created: boolean } }
  /** 取某一天的日记，没有就建 */
  'ensure-journal': { args: { date: string }; result: { journalId: string; created: boolean } }
  /** 按名字找标签，没有就建 */
  'ensure-tag': { args: { name: string }; result: { tagId: string; created: boolean } }
  /** 找属性，没有就建。同名但种类不同会报错 */
  'ensure-property': {
    args: {
      label: string
      kind: 'text' | 'number' | 'date' | 'checkbox' | 'select' | 'ref' | 'asset'
      /** text：plain、url、email、phone；date：date、datetime；asset：image、file、any */
      format?: string
      cardinality?: 'one' | 'many'
      /** 只给这个标签用；不写就是到处能用 */
      ownerTag?: QuaNameRef
    }
    result: { propId: string; created: boolean }
  }
  /** 给单选属性加一个选项 */
  'add-choice': {
    args: { property: string; label: string }
    result: { propId: string; choiceId: string; label: string; created: boolean }
  }
  /** 给属性改名 */
  'rename-property': { args: { property: string; label: string }; result: { propId: string; label: string; changed: boolean } }
  /** 建一个查询：把符合条件的内容列在一处，自动更新 */
  'create-query': {
    args: {
      name: string
      /** tag 和 prop.id 要写 id，不能写名字；sort 的 by 可以是 'core/created' 或属性 id */
      spec: { where: QuaCondition; sort?: { by: string; dir: 'asc' | 'desc' }[]; limit?: number; todayFrom?: 'host' }
      parent?: QuaBlockRef
    }
    result: { blockId: string; parentId: string | null; parentCreated: boolean }
  }
  /** 请用户确认后运行一个自动化。用户点同意之前什么都不会改 */
  'propose-run': {
    args: { automationId: string; targetIds: string[] }
    result: { runId: string; automationId: string; name: string; targetIds: string[]; stepCount: number }
  }
}

interface Qua {
  readonly id: string
  readonly version: string
  /** 界面语言，例如 'zh-CN'、'en' */
  readonly locale: string

  /** 登记一条命令。只能写在 index.js 里；id 用小写字母、数字、连字符 */
  command(o: {
    id: string
    title: string
    /** 'lucide:' 加图标名，图标在 lucide.dev/icons 找 */
    icon?: string
    /** 例如 'mod+alt+l'；用户可以改 */
    key?: string
    /** 不在命令面板里显示，快捷键照样能用 */
    hidden?: boolean
    run: (at: QuaContext) => unknown
  }): void
  /** 登记一条右键菜单。只能写在 index.js 里；用户可以在设置里隐藏或调整同组顺序 */
  menu(o: { id: string; title: string; icon?: string; on?: 'block' | 'page' | 'tag'; run: (at: QuaContext) => unknown }): void
  /** 登记一条斜杠命令。只能写在 index.js 里；用户可以在设置里隐藏或调整同组顺序 */
  slash(o: { id: string; title: string; icon?: string; keywords?: string[]; run: (at: QuaContext) => unknown }): void

  /** 读写笔记。写之前要在 plugin.json 的 permissions 里声明 read 或 write */
  api<K extends keyof QuaApi>(name: K, args: QuaApi[K]['args']): Promise<QuaApi[K]['result']>

  /** 存插件自己的数据，能转成 JSON 的都行，总共最多 8 MB。每个笔记库各存一份 */
  readonly data: {
    /** 没存过是 undefined */
    get(key: string): Promise<any>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
    keys(): Promise<string[]>
  }
  /** 设置项现在的值，键是 plugin.json 里写的 key */
  settings(): Promise<Record<string, any>>

  /** 联网。要声明 network 权限，并把网址写进 hosts */
  fetch(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ): Promise<{ ok: boolean; status: number; headers: Record<string, string>; text: string }>

  /** 弹一句提示 */
  toast(text: string, kind?: 'ok' | 'warn' | 'info'): Promise<void>
  /** 打开一页或一块：center 当前位置，side 侧栏，tab 新标签页 */
  open(id: string, where?: 'center' | 'side' | 'tab'): Promise<void>
  /**
   * 打开自己的一个面板，写 plugin.json 里 panels 的 id。
   * 默认放进侧栏卡；`surface: 'floating'` 打开居中的浮窗（适合预览、确认这类任务面）。
   */
  openPanel(id: string, options?: { surface?: 'slot' | 'floating' }): Promise<void>
  /** 后台脚本和面板之间传话，对方用 on('message') 收 */
  post(message: unknown): Promise<void>

  /** 当前页变了，给出页 id。订阅时会先收到一次现在这页 */
  on(event: 'page', run: (pageId: string) => unknown): () => void
  /** 有内容被改了，给出是哪几块。连续打字时大约停下半秒才来一次 */
  on(event: 'change', run: (blockIds: string[]) => unknown): () => void
  /** 用户改了设置项，给出全部现值 */
  on(event: 'settings', run: (values: Record<string, any>) => unknown): () => void
  /** 收到 post 发来的内容 */
  on(event: 'message', run: (message: any) => unknown): () => void
}

declare const qua: Qua
