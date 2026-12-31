import type { AutomationStep } from '../automation/automation.ts'
import type { TagPin } from '../storage/prefs.ts'
import type { ClipboardTagPayload } from './clipboard-payload.ts'
/**
 * 端口声明（**只有类型，零运行时代码**）。
 *
 * 为什么单独一个文件：`App` 是「命令 ↔ 装配层」之间的**唯一契约**，但它原先住在 `commands.ts` 里，
 * 于是 `commands.ts` 必须 `import type { BlockEditor } from '../../view/editor/editor.ts'` —— 一条 **core → view** 的
 * 层级反向边，只能靠 `arch-check [13]` 的白名单放行。
 *
 * 把契约提到这里之后：
 *   · `commands.ts` 只依赖本文件（core 层）
 *   · `main.ts`（装配层）实现它
 *   · **那条白名单可以删掉**，层级断言回到「不设例外」
 *
 * 本体能用什么，命令就能用什么；命令**只经这里**改状态。
 * 命令不知道 UI ——这里不许出现任何 DOM 类型（`HTMLElement`／`KeyboardEvent` …）；
 * 唯一放行的是 `DOMRect`，因为「菜单挂在哪个矩形旁边」是**命令参数的形状**，不是 DOM 操作。
 */
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { RowFilterInput } from '../../view/editor/row-projection.ts'
import type { ColorAxis, ColorSlot, CtxKeys } from '../index.ts'
import type { CoverPatch } from '../views/cover.ts'
import type { UndoKind } from '../model/undo.ts'
import type { DyePatch, FoldState, PageMode } from '../model/model.ts'
import type { EnterStyle } from '../model/tree.ts'
import type { QueryNode, QuerySpec } from '../query/query.ts'
import type { SqlQuerySpec } from '../query/sql.ts'
import type { AutomationDef } from '../automation/automation.ts'
import type { RunProposal } from '../automation/proposal.ts'
import type { Cardinality, UiPosition } from '../props/props.ts'
import type { RefDomain } from '../props/ref-domain.ts'
import type { SecLayout } from '../query/feed.ts'
import type { DerivedSource, MountHost } from '../views/mount.ts'
import type { SettingsSection } from '../views/surface.ts'
import type { DerivedLensPatch } from '../views/mount.ts'
import type { CalendarMode, CardGroupDirection, CardsPreset, ChartConfig, CoverRatio, MindmapDirection, TabsDirection, ViewConfig } from '../views/view.ts'
import type { ViewOwnerRef } from '../views/view-owner.ts'
import type { OpenOpts, OpenAction } from '../views/open.ts'
import type { CiteLocator } from '../relations/cite.ts'
import type {
  ApiCommandReply,
  ApiCreatePageResult,
  ApiCreateQueryResult,
  ApiDeleteResult,
  ApiEnsureJournalResult,
  ApiEnsurePropertyResult,
  ApiFindResult,
  ApiGetBlockResult,
  ApiInsertResult,
  ApiProposeRunResult,
  ApiMoveBlockResult,
  ApiEnsureTagResult,
  ApiAddChoiceResult,
  ApiRenamePropertyResult,
  ApiUpdateResult,
  ApiRenderMarkdownResult,
  ApiReadAssetResult,
} from '../api/types.ts'
import type { MarkdownFormat } from '../markdown/render.ts'

export type Capability = 'read' | 'write' | 'admin' | 'plugin'

/**
 * 把一张视图的轴面板挂进一个宿主，返回重画与卸载句柄。
 *
 * 面板本身仍是 `ViewOptionsPanel`（UI）；契约只暴露「挂／重画／摘」三件事，
 * 于是抽屉、浮层与命令层都不需要认识它的类。
 */
export interface ViewOptionsMount {
  render(): void
  dispose(): void
}

/**
 * **这条命令作用于什么**——菜单分域的唯一判据。
 *
 *   · `block`     —— 目标是一块，只要有块 id 就能执行（打开/看属性/身份/删除/复制/视图配置）。
 *   · `editor`    —— 需要一台装载树的实例（缩进/上移下移/折叠/在落点插入/zoom-out）。
 *   · `selection` —— 需要光标选区（清除格式/提及转引用）。
 *
 * 缺省 `editor`：新命令不会因为漏标而出现在没有编辑器的面上。
 * 表面声明自己能执行哪些（编辑器＝全部，记录面＝`block`），菜单按它筛行。
 * 与 `when` 正交：`when` 回答「对**这一块**适不适用」，`actsOn` 回答「**这个面**有没有执行它的机器」。
 */
export type ActsOn = 'block' | 'editor' | 'selection'
export type FixtureName = 'seed' | 'empty' | 'sparse' | 'degraded' | 'boot'
export type PanelKind = 'context' | 'bindings' | 'shortcuts' | 'model'

/**
 * **一条属性挂到块上的两种去处**（不是「按块类型推断」，是调用方声明）。
 *
 *   · `own`      —— 写进这一块自己的值槽（`props._ownProps`）：**我**有这条属性；
 *   · `declared` —— 写进这一块的成员声明清单（`props._fieldDefs`）：**我的成员**有这一格。
 *
 * ⚠️ 为什么必须显式：页/标签**两个都要**（它既可以是成员、又有成员），
 *    用「有没有 page/tag 露面」去猜会让标签块永远加不了自己的属性（真踩过）。
 */
export type PropTarget = 'own' | 'declared'

/**
 * **选区关联的目标**（划选气泡「一键」与「选择关联目标」共用一条命令）。
 *
 * 缺省＝智能默认：同名地址存在就指向它，不存在就建页。选择器只补两件事：
 * 「指向这一个已有块」和「要新建时是页还是普通块」——**不传选中的字**，
 * 那是正文里已经存在的用户内容，写入前由编辑器现取并复核。
 */
export interface SelectionToRefRequest {
  to?: string
  create?: 'page' | 'block'
}

/**
 * 新建属性时对「已有同名同 kind 的定义」怎么办。
 *
 * · `reuse`（缺省）——复用那条定义（误复用可以无损改回，误分槽要迁数据）；
 * · `new`——跳过同名检查，新建**第二个 `propId`**（同名不同义是合法的：
 *   身份是 id，不是名字）。
 *
 * kind 不同时永远不复用：类型住在定义块上、全库一份，复用等于把别人的类型改掉。
 */
export type PropCreateMode = 'reuse' | 'new'

/**
 * 一个参数的**语义引用**：这一格要填的是哪一类东西。
 * 自动化步骤编辑器渲染 picker 的唯一来源——没有它，步骤编辑器就得为每条命令
 * 硬编码第二份映射（两份迟早分叉）。
 */
export type ArgRefKind = 'prop' | 'tag' | 'block' | 'choice'

/** 从哪颗按钮点出来的（纯几何）：声明里收 `anchor` 的命令把菜单贴着它开 */
export interface Anchor {
  left: number
  top: number
  width: number
  height: number
}

/** 命令声明（纯语义）：**没有 `key`／`context`／`host`**——落点归绑定表 */
export interface CommandDecl {
  /** 命名空间名（`core/*` 保留给系统命令） */
  name: string
  /** 人话标签（菜单 / 命令面板默认显示名） */
  title: string
  capability: Capability
  undoable: boolean
  version: string
  /** 命令面板里的分组（纯展示） */
  category: string
  /** 运行时宿主登记的插件所有者；插件脚本不能填写这一格。 */
  pluginOwner?: { id: string; name: string }
  /** 搜索别名（让「加粗 / bold」都能搜到） */
  keywords?: string[]
  /**
   * `args` 的单一来源（最小 JSONSchema 形状）。
   *
   * 两个自动化步骤编辑器按它画表单的保留约定（别在别处再造第二份）：
   *   · `args.required`：`string[]`——缺了整条命令没法跑的参数名；
   *   · 参数格里的 `ref`：这一格填哪一类东西（`ArgRefKind`）。`value` 一类
   *     要按其它参数现解 kind 的格不给 `ref`，由编辑器按依赖参数定画法。
   */
  args?: Record<string, unknown>
  /**
   * 可以作为自动化的**步骤**被引用（声明层的准入标记）。
   *
   * 手动链吃这一格；事件链（事件引擎接上后）只吃 `capability:'write'`＋`undoable`。
   * 投影命令（`automation/<id>`）**不打**这一格——步骤引用它们要天然被拒（防递归）。
   */
  automation?: true
  /** 不进命令面板（编辑器内部键位） */
  hidden?: boolean
  /**
   * 这条命令作用于什么（见 `ActsOn`）。缺省 `editor` ⇒ 只出现在有编辑器的面上。
   * 菜单分域用它，`when` 仍管「对这块适不适用」。
   */
  actsOn?: ActsOn
  /**
   * 可固定声明：带它的命令可以摆在左右槽小卡或顶栏入口条（两处消费同一份）。
   *
   * 只有带它的命令才进「添加卡片／添加到顶栏」选择器——这是一份**策展过的**
   * 集合，不是「所有命令」。危险命令（删页/删块）和依赖光标的命令（加粗/缩进）
   * 不写它，就不会被摆成一个一键入口；需要绑定参数的调用（自动化／AI 配方）
   * 由可固定目录按目标对象生成绑定条目，不塞进这条命令声明。
   *
   * 图标是宿主的词汇（`lucide:<name>`），插件不能自带 path：未知名字由
   * `view/icons.ts` 降级成占位，不会静默消失。
   *
   * 需要绑定参数的隐藏命令（自动化／AI 配方）也在这里声明默认图标：
   * 裸命令仍不进选择器，绑定条目没配目标图标时读这一格，不在装配层硬编码。
   */
  tile?: { icon: string }
  /**
   * 外部调用面的策展声明。AI 动作不再走这一格：提案协议只有一种，
   * 菜单命令与预设配方回答「是不是 AI 动作」，能力注册表回答「能写什么」。
   */
  expose?: {
    http?: { description: string }
    cli?: { aliases: string[] }
  }
}

/** 菜单行（结构上与 `ui/layers.ts` 的 `Row` 一致；这里只声明命令侧需要的字段） */
export interface MenuRow {
  id: string
  label: string
  hint?: string
  /** 长解释：行内走 ⓘ tip 不占行宽（与 `ui/layers.ts` 的 `Row.tip` 同一通道合同） */
  tip?: string
  icon?: string
  group?: string
  command?: string
  /**
   * **这一行开的是下一层菜单**（不是命令）。值是下一层的分组前缀。
   *
   * 子菜单是菜单的结构，不是命令：写成命令（旧 `core.menu/sub`）会让 handler
   * 去找 DOM 锚点，而「记录面」没有编辑器元素可找。浮层自己带 target/ctx 重开一层。
   */
  submenu?: string
  args?: unknown
  keyHint?: string
  disabled?: boolean
  /** 危险动作（删除等）：危险色呈现，与禁用项灰态区分 */
  danger?: boolean
}

/**
 * 菜单的**目标**：这一次菜单在对谁做事，以及从哪种表面打开。
 *
 * 目标进请求之后，命令不再从「活动编辑器的光标」猜自己该改哪一块：
 * 每一行的 args 都会带上 `blockId`（行自带的 args 优先，露面那两行靠它改指向）。
 * `surface` 决定两件事：`record` 用块级 ctx（没有光标/选区）并只放 `block` 域的行；
 * `editor` 沿用活动编辑器的 ctx（右键前光标已落进目标块）。
 */
export interface MenuTarget {
  blockId: string
  surface: 'editor' | 'record'
}

export interface MenuRequest {
  /** 打开哪一种浮层——**不是**绑定种类（面板枚举命令表，不绑定表） */
  kind: 'palette' | 'menu' | 'slash'
  anchor: DOMRect | (() => DOMRect | null) | null
  title?: string
  prefix?: string
  /**
   * 浮层宽度（px）。缺省走 layers 的 430（命令面板/块菜单）；
   * 贴着导航行的窄菜单传 260，避免一整条命令面板宽压在一行上。
   */
  width?: number
  query?: string
  ctx?: CtxKeys
  /** 这一次菜单对谁做事（见 `MenuTarget`）；不给＝沿用旧行为（光标/环境） */
  target?: MenuTarget
  /**
   * **调用方现算的追加项**（排在绑定解析出的行之后）。菜单的主体来自绑定表
   * （静态声明 ＋ `when` 过滤）；少数入口的**参数**只有打开那一刻才知道
   * （例如「移除这次露面」的露面块 id）——它们不是声明，不该为了传一个 id
   * 去发明一条假的 ctx 键。
   */
  extraRows?: MenuRow[]
  /**
   * 这次菜单**不出现**的命令 id：绑定表是全局唯一口径，个别面按当前对象收窄时
   * 在这里声明，不复制一份行表、也不往绑定表塞动态分支（露面行没有「删除块」——
   * 它会删源；删除只留命名准确的「移除这次露面」）。
   */
  omitCommands?: string[]
  /** 每一项点击前先跑（例如斜杠菜单要先抹掉 `/查询词`） */
  before?: () => void
  /** 覆盖默认行为（演示状态菜单等） */
  onPick?: (row: MenuRow, decl: CommandDecl | undefined) => void
  /** 关掉时回调（斜杠菜单用来复位内部状态） */
  onClose?: () => void
  /** 这次打开的触发元素（点/右键的那个节点，含行内 SVG 图标）；给了它，同一处再触发一次＝收起（toggle） */
  trigger?: Element
  /**
   * 触发的稳定身份（与 `trigger` 并存）：正文行会被重渲染换节点，元素身份会断；
   * 同一块/同一枚原子再触发一次按 key 认 toggle，不靠节点还在不在。
   */
  triggerKey?: string
  /**
   * 这张菜单给不给搜索框（缺省不给）。
   *
   * 只有**长清单**值得（几十行的语言表／页签列表）：短菜单多一个输入框只是多一道手续。
   * 块菜单的子菜单由渲染层按行数自己判（见 `showMenu`），不需要每个入口各自声明。
   */
  searchable?: boolean
}

/** 引用这一跳的覆盖：跟随源块 / 强制开 / 强制关 */
export type RefDisplayFollowMode = 'follow' | 'on' | 'off'

/** 可引用的身份目标：引用选择器列谁，插入 handler 就认谁 */
export interface RefPickerTarget {
  id: string
  title: string
  /** 目标块的全部地址（搜索名）：引用选择器按副别名也要搜得到 */
  names?: readonly string[]
  icon: string
  blocks: number
  kind: 'page' | 'tag'
}

/** 一次块操作的标的：单块与多选是同一件事的两种规模（按序去重的 id 列表） */
export type BlockTarget = string | readonly string[]

/** 命令处理器拿到的「受管门面」 */
/** 新建查询块的初始源与初始视图（斜杠 SQL／图表入口共用） */
export type InsertQueryInit = { ask?: boolean } & (
  | {
      /** 缺省＝空条件查询块；SQL 源传 SqlQuerySpec */
      spec?: QuerySpec | SqlQuerySpec
      /** 建好后把某一种视图设为激活（如 /chart） */
      viewKind?: 'table' | 'chart'
      chart?: never
    }
  | {
      /** SQL chart 可在创建时携带已经通过 `readChartConfig` 的配置 */
      spec: SqlQuerySpec
      viewKind: 'chart'
      chart: ChartConfig
    }
)

export interface App {
  ed: BlockEditor
  /**
   * **把一组同步写／命令收进同一个撤销条目**（一次 ⌘Z 全回）。
   *
   * 这是「显式命令分组」在本模型里的对应物：分组的是**历史**，不是事务。
   * 真正「要么全成要么全败」的批量模型写在 `Tx`（`d.run(tx => …)`）那一层；
   * 这里只保证「这一段里发生的所有写入，撤销时算一步」。
   *
   * ⚠️ 嵌套安全：内层 `runGroup` 并入外层，不会重置外层的捕获袋。
   * ⚠️ `fn` 抛错时已经发生的写入仍会收成一个可撤销条目（不做自动回滚）；
   *    要原子性请在 `fn` 里用一笔 `tx`。
   */
  runGroup<T>(fn: () => T, kind?: UndoKind): T
  /** 焦点在露面岛里向上越界时，把活动编辑器交回外层并整块选中这次露面的宿主 */
  selectEmbedHost(hostId: string): boolean
  /** 自动镜像元素框选态 Enter：普通块进源块真实编辑器；页面/标签进别名编辑 */
  editMirrorTitle(hostId: string): boolean
  /** 自动镜像元素框选态打开源块（当前页签或新页签） */
  openMirrorTarget(hostId: string, place: 'center' | 'tab'): boolean
  /** 自动镜像元素框选态 ←/→ 进入宿主引用前/后边界格（不进入源标题或标签） */
  enterMirrorEdge(hostId: string, edge: 'head' | 'tail'): boolean
  /** 自动镜像元素框选态折叠快捷键：折/展当前镜像岛内源块自己的子树（只改这一宿主的折叠快照） */
  toggleMirrorCollapse(hostId: string): boolean
  /** 代码岛纵向越界交回外层；没有相邻行时返回 false，光标留在岛内 */
  leaveCodeIsland(dir: -1 | 1): boolean
  /** 当前 Enter 拆块风格（设备偏好；默认档） */
  enterStyle(): EnterStyle
  /* 页面 */
  listPages(): { id: string; title: string; icon: string; blocks: number }[]
  /** 引用目标＝页＋标签；纯标签不是页，但同样能被行内引用 */
  listRefTargets(): RefPickerTarget[]
  activePageId(): string
  /**
   * 建一个未命名页并打开它（`未命名-<id>` 占位地址）。
   *
   * ⚠️ 用户面的「新建页」不直接调这里：那条先问名字（`openPagePicker`），
   *    因为页的名字就是地址——先造一个未命名页再改名，等于先占一个假地址再换人。
   *    按名字落页走 `openOrCreatePage`。
   */
  newPage(mode?: PageMode): void
  /** 页候选浮层（输入即找页，`↵` 建页或打开）：名字先于页，取消什么都不写；`mode` 为新建页的初始模式 */
  openPagePicker(mode?: PageMode): void
  /**
   * **按名字落一个页**：地址已经在场 ⇒ 复用它（补 `page` 露面），否则新建并打开。
   *
   * 一个判据供三个入口（`@` 的新建行、搜索面的创建、页候选的新建行）：地址全局唯一，
   * 按名字建页必须先问「这个名字已经归谁」——各写一遍就会建出第二个同名块。
   */
  openOrCreatePage(name: string, mode?: PageMode): void
  openPage(id: string, done?: (committed: boolean) => void): void
  /**
   * **删一块（按 id，软删可撤销）** —— 删除只有这一个入口，所有块同一份。
   *
   * 页／标签／日记／字段定义／内容块在这里不分家：它们差别只在**怎么删**
   * （摘行还是库级软删＋换落点），那是机制，藏在门面里。准入（今天不删）由菜单行的
   * `when` 回答；要问确认的那一层（命令 handler）按 `deletionCostOf` 报的代价决定。
   * @returns 真的删了
   */
  deleteBlock(id: string): boolean
  /**
   * **批量删除**：目标集在按下那一刻固化，祖先去重，一笔事务／一步撤销。
   * 落点只在「当前打开的对象也被删」时换一次；确认按合计代价问一次。
   */
  deleteBlocks(ids: readonly string[]): boolean
  /** 复制一块（含子树，原子换新 id）到它自己后面；返回新块 id。 */
  duplicateBlock(id: string): string | null
  /**
   * 永久清除回收站条目（整棵子树级联，不可恢复、不进撤销栈）。
   *
   * **完成是异步的**：级联账（每块一条 `exist{purged}`）只能按内存子树发，
   * 而部分装载下子块通常还没装 —— 先用装载补齐子树再清（装载要过 IPC）。
   * ⚠️ 不补齐就清，未装载的子块拿不到自己的账，会以「父块没了、自己没删」的孤儿
   * 留在库里：它不在任何顶层根下面，界面再也够不着（内容丢失，不是显示问题）。
   * 报数与落盘都在这条门面里收口，handler 只管说「开始清了」。
   */
  purgeTrash(ids: readonly string[]): void
  /**
   * **重建当前库的全部派生索引**：位置／关系／日期引用与全文检索，内容/属性/用户状态一行不碰；
   * 先等未保存编辑落盘，全部成功才报完成，失败/取消保持降级态。异步完成，结果由提示回报。
   */
  rebuildIndexes(): void
  /**
   * **清理无引用的库内资源**：扫描全库（含回收站）＋资产索引，确认后删除无引用的库内资产。
   * 异步完成；扫描与确认框归装配层，handler 只发起。
   */
  cleanUnusedAssets(): void
  renamePage(id: string, title: string): void
  /** 把焦点交给页名（**UI 归装配层**：命令只说「要改名」，不碰 `document` — 59 ） */
  focusTitle(): void
  showRefPicker(): void
  /**
   * **切换划选气泡展开哪个颜色值轴**（同一轴再点一次＝收起）。
   *
   * 只切 UI 状态、不写库、不进撤销；与 `showRefPicker` 同一条分工——
   * 命令报「要选值了」，浮层归装配层。选区塌了由 `refreshSelectionBar` 一并清掉。
   */
  toggleColorAxis(axis: ColorAxis): void
  /**
   * **备注浮窗**：锚在被备注文本旁的可编辑浮层（浮层归装配层，与 showRefPicker
   * 同一条理由——命令 handler 不碰 DOM）。
   * `blockId`／`annoId` 定锚（实时取矩形：正文滚动/重排浮层跟着走，锚没了自动关）；
   * `noteId` 是浮窗里装载的备注块——省略时装配层按 annotates 边由 annoId 反查
   * （右键菜单只有锚坐标，没有备注身份）。
   */
  openNotePopover(sig: { noteId?: string; blockId: string; annoId: string }): void
  /**
   * **冲突浮层**：这一块有哪几处两版并存、各留哪一版。
   *
   * 浮层归装配层（命令 handler 不碰 DOM）：内容由「块上的 `_conflicts`」现投影。
   * 锚点默认**按块 id 现找行尾徽章**——徽章被重画也跟着走，最后一条解决后徽章消失
   * ⇒ 锚点 `null` ⇒ 浮层自动关（`layers` 的既有口径）。不另收一个矩形快照：
   * 快照记不住自己指向谁。
   *
   * `trigger` 给**另一处入口**用：回收站行的冲突记号。软删块不画正文行、徽章没有宿主，
   * 那一枚自己就是锚点（它重画时也按自己算，所以仍传元素而不是矩形）。
   */
  openConflictPopover(blockId: string, trigger?: HTMLElement): void
  /**
   * 打开闪卡面。`blockId` ＝ 只看这一篇（含下级文档）；日记块 ＝ 只看那一天；不给 ＝ 接着上次的范围。
   */
  /** 在这张图上画遮挡；不是图、或图还打不开 ⇒ false */
  openMasks(blockId: string): boolean
  /** 这一行的卡（行旁小窗）；`ask` ＝ 直接把光标放进「换个问法」 */
  openCardPanel(blockId: string, ask: boolean): boolean
  /** 按住 Ctrl/⌘ 点挖空：挑几处合成一张 */
  pickCloze(blockId: string, cloze: string): boolean
  openCards(o?: { blockId?: string; tagId?: string; page?: 'review' | 'manage'; order?: boolean; place?: 'float' | 'tab' }): boolean
  /**
   * **打开日期选择器**（`core.editor/insert-date-ref` 不带 `date` 时的那条路）。
   *
   * 与 `showRefPicker` 同一条理由：选择日期要一个浮层，而命令 handler 不碰 DOM。
   * 选中之后的插入仍回命令面（带 `date` 那一支）——选择器只回答日期，
   * 「物化那天 ＋ 插引用」不在这里。
   */
  showDatePicker(): void
  /** 选一个块作为露面的源（锚在 `at` 那一行上）；插入位置也在 `at` 后面 */
  showEmbedPicker(at: string): void
  /** 选一种看法来插（`core.view/insert` 不带 `kind` 时）：只列 children 源兼容的非缺省看法 */
  showViewPicker(at: string): void
  /** 读剪贴板文本（粘贴为… 用；命令层不直接碰浏览器全局） */
  readText(): Promise<string>
  /**
   * 读**原始**系统剪贴板文本（文本动作的 `{{clipboard}}` 用）。
   *
   * 与 `readText` 分家：后者会把「同会话复制过的块」对上 `((id))`，那是「粘贴为块」的语义；
   * 文本动作插的是字面文本，不能把用户复制的正文悄悄改写成引用。
   */
  readRawText(): Promise<string>
  /**
   * 写剪贴板的多味载体：`text` 给外部应用，`html` 尾部的注释载荷给本应用
   * （引用/剪切意图），`clip` 同时更新会话账。命令层不直接碰浏览器全局。
   * `label` 传 `null` ＝ 成功不弹提示——反馈由画面上的其它通道给（如剪切抖动）；
   * 写入失败的那句警告不受它影响，照弹。
   */
  copyFlavors(
    f: { text: string; html?: string; clip?: { ids: readonly string[]; move?: boolean; anchor?: string } },
    label?: string | null,
  ): void
  /**
   * **把一块（或一组）复制成图片**：装载补齐子树 → 读态投影 → 栅格化 → 写剪贴板。
   * 命令 handler 只报目标（与调用那一刻的呈现快照：折叠＋筛选，仅正文面调用有编辑器在场时给）；
   * 导出是单向投影（不改库、不进撤销）。
   */
  copyImage(
    blockIds: readonly string[],
    pres?: { folded?: FoldState; bodyFolded?: FoldState; filter?: RowFilterInput },
  ): void
  /**
   * **把一张 PNG 写进系统剪贴板**（图片出口的底层：与 `copy`／`copyFlavors` 同一个家）。
   * `label` 是成功那句；不可用/被拒时由实现说失败，不静默。
   */
  writeImage(png: Blob, label?: string): void
  /**
   * **「抓进剪贴板」的确认反馈**：正常动效＝被抓的行抖一下（编辑器画，view 层管 DOM）；
   * reduced-motion ＝ 无动画，退回 `label` 那句提示——那是此刻唯一的反馈，不可省。
   * 判据住在门面（`matchMedia` 是浏览器全局，命令层不碰）。
   */
  confirmGrab(ids: readonly string[], label: string): void
  /**
   * 读剪贴板的引用味、正文味与 HTML 原文（块选区态的粘贴用：那边没有光标，走命令路径）。
   * 解析链与 paste 事件同序：文件 → HTML 注释载荷 → 结构化 HTML →（没有就）纯文本。
   */
  readFlavors(): Promise<{ refs: { ids: string[]; move?: boolean; anchor?: string } | null; text: string; html: string; fromMd: boolean; uriList: string; files: File[] }>
  /**
   * 把一份标签引用挂到目标块：一批＝一步撤销；目标已有值不覆盖。
   * `payload` 由 paste 事件／拖拽落点现给；没给就从剪贴板读（批量菜单那条路）。
   */
  pasteTag(targetIds: readonly string[], payload?: ClipboardTagPayload): void
  /**
   * **露面块的结构动作**：落在**中心编辑器**上，而不是「此刻焦点所在的那一台」。
   *
   * 为什么：焦点可能在一面镜像的岛里（它的装载只有源那一棵），而要被改的露面块
   * 在正文里。用活动编辑器会「找不到 ⇒ 什么都没发生」，且不报错。
   */
  insertEmbed(at: string, targetId: string, view: 'mirror' | 'table'): string | null
  expandAtomToEmbed(atomId: string, view: 'mirror' | 'table'): string | null
  removeEmbed(blockId: string): boolean
  /**
   * **用系统浏览器打开一个外链**（`core.link/open` 的落点）。
   *
   * 为什么「打开」要成为门面上的一个方法：命令 handler **不许碰 `window`**
   * （`arch-check [18]`：命令面也是机器接口，HTTP／CLI 会走到它），
   * 而打开外部地址这件事只有宿主做得到。
   *
   * 协议白名单（`http:`／`https:`）由 `core/link.ts` 的 `checkExternalUrl` 判——
   * 调用方可以先自己判一遍以便给用户一句人话，但**判据只有那一份**。
   *
   * @returns 真的把请求发出去了才 `true`（空串／写得不完整／协议不在白名单 ⇒ `false`）
   */
  openExternal(url: string): boolean
  /**
   * **取一枚外链的网页标题，并写成这一处的显示文字**（显式动作）。
   *
   * 网络在宿主（主进程），异步时序与目标校验在装配层；真的写入仍走既有 set-link 命令，
   * 所以撤销、落盘与别的改外链入口同一条路。返回 `false` ⇒ 目标/宿主能力不成立（已有反馈）。
   */
  fetchLinkTitle(runId: string): boolean
  /**
   * **放一个远程媒体块**（`core/asset` + `_remote`）：已有块换地址／某块后面新建／
   * 把正文里那条链接变过去。认不出是哪家的视频 ⇒ 提示一句，什么都不改。
   */
  insertMedia(o: { url: string } & ({ blockId: string } | { afterId: string } | { linkId: string })): boolean
  /**
   * **粘贴链接后自动取网页标题**（受设备偏好开关控制）：与 `fetchLinkTitle` 共用目标校验、
   * 提示与 `set-link` 写回；只在桌面宿主且开关打开时发起，网页版或关闭时直接返回 false。
   */
  autoFetchLinkTitle(runId: string): boolean
  /**
   * **打开插入外链的输入框**（`core.editor/insert-link` 不带 `url` 时的那条路）。
   *
   * 与「选图片」同一条理由：这一步要向用户**要一句话**（URL 与显示名），
   * 而命令 handler 不许碰 DOM ⇒ 浮层归装配层。
   */
  showLinkComposer(): void
  /** 插入数学式/数学块的源表单（提交才落库；取消无痕） */
  showMathComposer(kind: 'inline' | 'block', targetId?: string): void
  /**
   * **选一张图片并插到当前光标处**（`core.editor/insert-image` 的入口）。
   *
   * 为什么落点在门面而不是命令 handler：入库是**异步**的（算 hash、写字节、读尺寸），
   * 而命令 handler 是同步返回 `handled` 的。真正要做的是：
   * 捕获落点 → 等字节落库 → 按捕获点插 run。这段时序只有装配层管得了。
   *
   * 失败（拒绝的类型／超限／解码失败／块被删）都给用户一句明确文案，不静默。
   */
  pickImage(): void
  /** 聚焦媒体块的原地输入框（`core.editor/insert-media` 建出草稿块后） */
  focusMediaInput(blockId: string): void
  /**
   * **提交媒体块原地输入框里的字**：自动识别在线视频链接 / 本机路径；
   * valid ⇒ 填进草稿块并变成可播放媒体；认不出 ⇒ 提示一句，块不动。
   */
  submitMediaInput(blockId: string, raw: string): boolean
  /** 把粘贴进来的文件填进媒体草稿块（同一次动作入库后换来源） */
  fillMediaDraftFiles(blockId: string, files: readonly File[]): void
  /**
   * **给媒体/文件块选文件**：`owned` 复制入库（默认），`external` 只登记来源（不随库走）。
   * 目标若是媒体草稿块（无来源的 `core/asset`），选中后直接填进这一块，不另开块。
   */
  pickMediaFile(blockId: string | undefined, mode: 'owned' | 'external'): void
  /**
   * **图片块的显示宽度**（占文本列的比例，`1` ＝ 铺满）：拖把手松手时写一次。
   * 只写这一块的 `_w`——同一张图两处露面可以不同大小。
   */
  setAssetWidth(blockId: BlockTarget, width: number): boolean
  /** **图片块的对齐**（`l`／`c`／`r`）：只在窄于铺满时看得出来，缺键＝左 */
  setAssetAlign(blockId: BlockTarget, align: 'l' | 'c' | 'r'): boolean
  /**
   * **「识别文字」只读面板**（图片块菜单的入口；v1 唯一的 OCR 露面）。
   *
   * 未算／过期时先触发一次计算（交互道），算完再开面板；失败走既有 toast。
   * 面板归装配层（命令 handler 不碰 DOM）。
   */
  showOcrPanel(blockId: string): void
  /**
   * **图片工具条的「图内文字」**：有已识别文本就复制；没有／为空就触发识别并开面板。
   * 与 `showOcrPanel` 是同一份计算与失败处理，差别只有“先试复制”这一格。
   */
  ocrTextAction(blockId: string): void
  /**
   * **给 `asset` 属性值选本地资源**：只入库，把内容 hash 列表交给回调写值。
   *
   * 与 `pickImage` 的分界只有一条：那条路最终往正文插 `AssetRun`（要先有光标落点），
   * 这条路最终写 `props[propId]`（属性面板没有光标语义）。校验、去重、地址登记两条路
   * 共用同一份实现——拆开会有一边收下另一种格式。`opts.multiple` 打开多选，
   * 一次选中的全部文件按同一批入库、一次回调（写值仍是一笔）。
   * 命令 handler 不碰文件对话框，所以入口仍在装配层；组件只接一个「选好了」的 hash 列表。
   */
  pickAssetValue(onPick: (hashes: string[]) => void, opts?: { multiple?: boolean; imagesOnly?: boolean }): void
  /**
   * **打开媒体封面来源浮层**（上传／链接／粘贴，与图片属性同一个组件）：
   * 卡片上的封面入口与块配置行共用；写入走 `_poster` 事务。
   */
  openMediaCoverPicker(blockId: string, trigger: HTMLElement): void
  /**
   * **属性值粘贴图片**：把一次粘贴里的图片全部入库，把内容 hash 列表交给回调。
   *
   * 与 `pickAssetValue` 同一条校验／去重／登记路径，只是字节从剪贴板来；
   * 单值／多值的裁量在值控件（它知道这一格是不是多值），这里只管字节。
   */
  ingestAssetFiles(files: File[], onPick: (hashes: string[]) => void): void
  /**
   * 把**一次粘贴里的所有图片**入库，并按**捕获到的落点**放下。
   *
   * 为什么收复数：剪贴板里常常是几张图（截图列表、Finder 多选）。从前只取第一张，
   * 其余静默丢掉——用户看不到任何报错，只看到「少了两张」。
   *
   * 落点规则与单张一致：目标行是**空行** ⇒ 首张把它变成图片块、其余依次在下新建；
   * 否则全部作为行内原子插进这一行。
   *
   * `point` 是用户按下那一刻的光标位置（入库期间光标会动，不能等回来再取）。
   *
   * @returns 至少放下了一张才 `true`；块没了／全部不合法 ⇒ `false`（一个字节都不写）
   */
  insertAssetBlobs(files: File[], point?: { blockId: string; offset: number }): Promise<boolean>
  /**
   * **外部来源的三个恢复动作**（目标都是这一块）：
   * 离线/无权限重试、缺失重新链接文件、根换了挂载点重新定位。
   *
   * 它们住门面而不是命令 handler：选文件、弹目录、写设备映射都是壳/装配层的事；
   * 命令层只认内存文档。
   */
  retryExternalBlock(blockId: string): void
  relinkExternalBlock(blockId: string): Promise<boolean>
  reimportExternalBlock(blockId: string): Promise<boolean>
  relocateRootForBlock(blockId: string): Promise<boolean>
  /** Alt 拖放：把这几份本机文件登记为外部引用并落块（不进库）；web 无路径能力⇒明确拒绝 */
  insertExternalFiles(files: File[], point?: { blockId: string; offset: number }): Promise<boolean>
  /** 拖放/粘贴总入口：默认直接拷贝入库（外部引用只走显式命令/API） */
  insertDroppedFiles(
    files: File[],
    point?: { blockId: string; offset: number },
    /** `afterBlock`：块选区态没有光标，图片各成一块、依次排在这一块后面 */
    opts?: { anchor?: { x: number; y: number }; afterBlock?: string },
  ): Promise<boolean>
  /** 来源互转与打开（external↔owned 都是一笔撤销；路径解析归壳） */
  copyAssetIntoLibrary(blockId: string): Promise<boolean>
  referenceAssetLocally(blockId: string): Promise<boolean>
  openAssetFile(blockId: string): Promise<boolean>
  exportAssetFile(blockId: string): Promise<boolean>
  /**
   * **打标签**＝给当前块加一格分类（`props._tags`；`ensureTag` 找不到标签块就先建）。
   *
   * ⚠️ 为什么整个动作要一门面方法、而不是 handler 里「建块 ＋ 写属性」两步：
   *    「找到或创建标签块」要**写森林**，而森林由装配层持有；handler 拿它不到。
   *    拆成两步又会让「建了标签但没写上归属」这种半截状态成为可能。
   */
  insertTag(tag: string, targetIds?: readonly string[]): void
  /** 只建标签块（同名地址复用）；目录卡按名字新建走这里 */
  createTag(name: string): void
  /**
   * **把一处提及转成引用**（提及栏片段行的高亮按钮是唯一入口）。
   *
   * `start`/`end` 是 plain 偏移区间（渲染端从派生值里拿的）。写前复核那一区间
   * 仍是目标**此刻**的名字：渲染与点击之间正文可能已经变了——复核不过就
   * 一句实话，一个字节不写。转换是一条内容写，一次撤销。
   *
   * @returns 真的转换了才 `true`
   */
  convertMention(blockId: string, to: string, start: number, end: number): boolean
  /**
   * **选区关联**（划选气泡那一颗，以及它的「选择关联目标」逃逸口）。
   *
   * 选中的是一串纯文本：原位换成一枚 `RefRun`，**这几个字写成 `anchor`**——
   * 目标可以叫别的名字，用户写下的字不该被目标现算名顶掉。
   * 不带参数＝一键默认（同名地址，没有就建页）；带 `req`＝选择器挑过的目标。
   * 建目标与替换正文在**同一笔事务**里，一次撤销回到原文（也会撤掉顺手建的页／块）。
   *
   * @returns 真的转换了才 `true`
   */
  convertSelectionToRef(req?: SelectionToRefRequest): boolean
  /** 打开「关联到…」选择器（划选气泡的逃逸口）；浮层归装配层，handler 不碰 DOM */
  showSelectionRefPicker(): void
  /* 属性（属性是块第一公民；值在块上 `props[propId]`，一块一槽） */
  setPropValue(blockId: string, propId: string, value: unknown): void
  /** 批量设同一格值：一笔事务、一次撤销；值形状走与单格同一条闸 */
  setPropValueMany(blockIds: readonly string[], propId: string, value: unknown): boolean
  /** 循环一格值：checkbox 翻布尔；select 单值按活选项序循环（多值/非法属性拒绝） */
  cyclePropValue(blockId: string, propId: string): boolean
  /**
   * 清一格的值。两种语义由调用方说（缺省不说＝只清值）：
   *   · 缺省：清值；定义给了缺省值（`_default`）时**留栏**（行回到「待填」）；
   *   · `drop: true`：**摘掉这一栏**（值连同自有槽一起删）。
   *
   * ⚠️ 为什么两件事要分开：`keepField` 的口子（有缺省值的字段留栏）给的是
   *    「值控件清空」那一路；把它套到「删这一栏」的按钮上，按钮就永远只能清值，
   *    自有槽留着 ⇒ 行停在「待填」、再点也没反应（零 op）。声明来的行本来摘不掉
   *    （声明在标签上），`drop` 对它只清值 —— 那是正确行为，不是失败。
   */
  clearPropValue(blockId: string, propId: string, opts?: { drop?: boolean }): void
  /** 批量清同一格值：一笔事务、一次撤销；`drop` 与单格同一条语义 */
  clearPropValueMany(blockIds: readonly string[], propId: string, drop?: boolean): boolean
  /**
   * 新建字段定义，并按 `target` 挂到该块上；返回 `propId`（空串＝没建）。
   *
   * `target` 必填、不许猜：写自己的值槽与写「成员的声明清单」是**两件事**，
   * 用「这个块有没有 page/tag 露面」去推断会让页/标签永远走不到「给自己加一条」。
   */
  createPropDef(
    blockId: string,
    label: string,
    kind: string,
    target: PropTarget,
    mode?: PropCreateMode,
    /** text 格式轴的一等入口（新建时就定格式，不用建完再进配置）；不在允许集 ⇒ 忽略 */
    format?: string,
    /** 专属标签 id（标签页新建默认「仅本标签」）；缺省＝全局 */
    ownerTagId?: string,
  ): string
  /** 字段定义改名：名字＝定义块正文，值按 id 存 ⇒ 零值迁移 */
  renamePropDef(defId: string, label: string): boolean
  /**
   * 把**另一标签的专属定义**复制成 `ownerTagId` 的专属定义并声明给它：
   * 新 `propId`／新选项 id，只复制 schema，不复制值；已有同名同 kind 的专属定义时复用。
   */
  copyPropDef(defId: string, ownerTagId: string): string
  /**
   * 把**标签专属**定义提升为全局：删 `_exclusiveTo`，值／声明／`propId` 零迁移。
   * 已有同名同 kind 的全局定义时拒绝（提示先改名）。
   */
  promotePropDef(defId: string): boolean
  /**
   * 把**全局**定义收窄为 `ownerTagId` 的专属：写 `_exclusiveTo`，值／声明／`propId` 零迁移
   * （与 `promotePropDef` 是同一个键的两个方向）。
   *
   * 只在「它当前是全局、且没有别的页/标签声明着它」时成立：收窄后留下的旧声明
   * 会变成「声明了却不再有准入」的半成品，所以拒绝并要求先摘声明。
   */
  demotePropDef(defId: string, ownerTagId: string): boolean
  /**
   * 把已有定义挂到块上：`own` ＝ 这一块自己的值槽，`declared` ＝ 声明给成员。
   *
   * ⚠️ 两个目标写的是两个不同的槽（`_ownProps` / `_fieldDefs`），不共用一条写路径。
   */
  addProp(blockId: string, propId: string, target: PropTarget): void
  /**
   * 解除标签属性声明。
   * 默认保留成员块上的属性值；`clearMemberValues` 时在同一笔里清掉由这条声明
   * 带来、且没有其他标签声明、也不是成员自有槽的属性（一次撤销全部恢复）。
   */
  undeclareProp(blockId: string, propId: string, opts?: { clearMemberValues?: boolean }): void
  /**
   * 重排一条标签声明：移到 `beforeId` 之前（空串＝末尾）。
   * 顺序的唯一存储是 `_fieldDefs` 的数组序，不另存位置。
   */
  moveDeclaredProp(blockId: string, propId: string, beforeId: string): void
  /**
   * 写一条声明的显示开关：隐藏＝从成员块下撤掉这个声明贡献的行。
   * 声明、定义与值都不动；多标签时另一个标签仍可展示。
   */
  setDeclaredPropHidden(blockId: string, propId: string, hidden: boolean): void
  /* 选项（`select`）：选项＝定义块 `_choices` 里的记录（不进森林），值＝记录 id */
  /** 给定义加一条选项记录；返回新记录的 id（空串＝没写） */
  addChoice(defId: string, label: string): string
  /**
   * 建一条选项并把块的值切过去（同名复用、软删复活），**一笔事务一次撤销**。
   * 取值浮层与机器接口共用这一条语义；返回 false 表示没写。
   */
  createChoiceAndSet(blockId: string, propId: string, label: string): boolean
  /** 只清零引用的已删除选项；返回 false 表示仍被使用或记录不存在 */
  purgeChoice(choiceId: string): boolean
  /** 改选项名（**零值迁移**：值存的是 id） */
  setChoiceLabel(choiceId: string, label: string): void
  /** 重排选项：把它移到 `beforeId` 之前（空串＝末尾） */
  moveChoice(defId: string, choiceId: string, beforeId: string): void
  /** 写选项的图标（`lucide:<name>` 或字面文本；空串＝无图标） */
  setChoiceIcon(choiceId: string, icon: string): void
  /**
   * 写选项颜色（`identityColorCss` 的值域：色板 key 或 hex；空串＝摘色、渲染中性）。
   * 只染值图标，不染文字与块标方框；坏值不写。
   */
  setChoiceColor(choiceId: string, color: string): void
  /**
   * 切换单值/多值（全 kind 轴；允许集按 kind 收，见 `PROP_KIND_SPECS`）。
   *
   * 切回 `one` 时若仍有块选了多个值 ⇒ **拒绝**并给一句提示，不静默只显示第一个。
   */
  setChoiceCardinality(defId: string, cardinality: Cardinality): void
  /**
   * 写/摘定义的**格式**（同值形状内的约束与画法；`plain` 与「没有这一格」同义）。
   * 没有格式轴的 kind 拒绝写入。
   */
  setPropFormat(defId: string, format: string): void
  /**
   * 写/摘定义的**目标值**（`_target`）：进度的比较基准（如打卡目标 8 杯）。
   *
   * 只对 `number` 定义成立；正有限数才写，坏值静默拒绝。`null` ＝ 摘键。
   * 它是配置不是值：住在定义块上、所有持有该属性的块共用，不进成员块的 props。
   */
  setPropTarget(defId: string, target: number | null): void
  /**
   * 写/摘定义**的进度目标属性**（`_targetProp`）：分母取同块另一条属性的值（块级事实）。
   *
   * 只对 `number` 定义成立；源须是单值 number 定义且不是自己；与常数 `_target` 互斥
   * （写一条摘另一条）。`null` ＝ 摘键。
   */
  setPropTargetProp(defId: string, targetPropId: string | null): void
  /**
   * 写/摘定义**的单位**（`_unit`）：数值显示的后缀标注（如「杯」），与画法正交、只影响显示。
   *
   * 只对 `number` 定义成立；非空修剪后至多 16 字才写，`null`/空白 ＝ 摘键。
   * 时长自动档在场时本行在界面上不出现（那时数值按量级换算显示，贴后缀会说谎）。
   */
  setPropUnit(defId: string, unit: string | null): void
  /**
   * 写/摘定义的**汇总来源**（`_rollup`）：值由一批子块折叠出来、读时算、不落盘。
   *
   * 只对 `number` 定义成立；形状由命令层验（`parseRollup`），坏值不写。
   * `_format` 跟着来源走（比率＝`progress`，统计＝摘掉）；`null` ＝ 手填，
   * **只摘 `_rollup`**——手填的 number 仍可用进度格式。
   */
  setPropRollup(defId: string, rollup: unknown | null): void
  /**
   * 写/摘定义的**公式来源**（`_formula`）：值由同块其他格子经值表达式算出、读时算、不落盘。
   *
   * 与汇总同一条来源轴、互斥；形状与类型由命令层验（`valueExprOf` + 类型表），坏值不写。
   * 时长结果未设 unit 时盖 `duration` 格式（自动单位显示）；`null` ＝ 手填，摘公式与 duration 格式。
   */
  setPropFormula(defId: string, formula: unknown | null): void
  /**
   * 改一条属性定义的**类型**（`_kind`）：值不动，读侧按新 kind 重新解释。
   * 非法 kind 与非定义块拒绝写入——`_kind` 是派生身份的载体，不往坏形状里写。
   */
  setPropKind(defId: string, kind: string): void
  /**
   * 写/摘 `ref` 定义的**候选域**（`_refDomain`）：标签成员／锚块子树／查询块结果。
   * **软约束**——只过滤候选，不校验存量值；`null` ＝ 摘键（不限）。
   * 顺带把旧形状 `_refTags` 清掉（一槽一真值）。
   */
  setPropRefDomain(defId: string, domain: RefDomain | null): void
  /**
   * 写 `ref` 定义的**默认看法**（`_refView`）：值行画引用 chip 还是正文岛。
   * 这是看法不是值——块 id 一个字节不动；缺省态不落盘，非法值与非 ref 定义拒绝写入。
   */
  setPropRefView(defId: string, view: string): void
  /**
   * **新建并引用**：物化一个新块（页块，落森林顶层；同名地址已存在则复用）并把它的 id
   * 写进 `blockId` 的这一格。建页与写值同一笔事务。返回 id（空串＝没写）。
   */
  createPropRefTarget(blockId: string, propId: string, name: string): string
  /** 写定义块的快捷入口位置（`block-left` ＝ 块左侧图标；`panel` ＝ 只留属性面板） */
  setUiPosition(defId: string, position: UiPosition): void
  /**
   * **提名/取消成员状态图标的显式覆盖**（标签块上的 `_representative`）：`null` ＝ 摘键。
   * 准入（已声明、单值 select）由核心写入口 `setRepresentativeField` 判；
   * 非法组合静默不写，与 `setUiPosition` 同一失败形态。
   */
  setRepresentative(tagId: string, propId: string | null): void
  /**
   * 写/摘「子块行内属性显示」声明（`_childProps`）：父块声明「我的直接子块行内
   * 显示这一格」。字段不继承、值不落子块——只是显示声明，撤掉零残留。
   */
  setChildProps(blockId: string, propId: string, on: boolean): void
  /**
   * 写引用块这一跳的**覆盖**（`_refDisplayFollow`）：`follow` ＝跟随源块（删格），
   * `on`／`off` ＝这一跳强制继承／强制停止（子块属性与正文染色同进退）。
   */
  setRefDisplayFollow(blockId: string, mode: RefDisplayFollowMode): void
  /**
   * 写源块级默认（`_refDisplayInherit`）：`off` ＝所有指向本块的引用都不再继承
   * 这份显示（子块属性与正文染色；引用块仍可逐跳覆盖）；`on` ＝ 缺省态（删格）。
   */
  setRefDisplayInherit(blockId: string, on: boolean): void
  /**
   * **打开子块行内属性的选择器**（`core.props/child-props-menu` 的落点）。
   * 多选清单：引擎两项＋全部属性定义；勾选态来自父块的 `_childProps`。
   * 浮层归装配层（命令 handler 不碰 DOM，与 showRefPicker 同一条理由）。
   */
  showChildPropsPicker(blockId: string, trigger?: HTMLElement): void
  /** 删一条选项 ＝ **立墓碑**（值保留、旧名仍显示；恢复走 `restoreChoice`） */
  deleteChoice(choiceId: string): void
  /** 撤掉墓碑：选项回到候选，指向它的值自动解析回来 */
  restoreChoice(choiceId: string): void
  /* 归属边（属于／包含；一条边存在子块的 `_belongsTo`，任何块都能配） */
  addBelongsTo(childId: string, parentId: string): boolean
  /** 按名加归属边：名字没有对应块时同一笔事务里先建块（露面继承子块）再写边 */
  addBelongsToByName(childId: string, name: string): boolean
  removeBelongsTo(childId: string, parentId: string): void
  /** 清理失效归属（上级**真的没了**；在回收站里的不清——复活要自愈） */
  pruneBelongs(childId: string): void
  /** 打开标签选择器（显示层级；选中＝在当前块插一条 tag 边） */
  showTagPicker(targetIds: readonly string[]): void
  /**
   * 「移动到…」：弹目标选择器（页 ＋ 标签块）。
   *
   * 与 `insert-page-ref` 共用同一个选择器组件，只是选中之后做的是**搬块**。
   * ⚠️ 目标集合按**身份**找（页/标签），不按位置——位置不是「可不可搬进去」的判据。
   */
  showMovePicker(blockId: string): void
  /**
   * 把一块（连子树）搬到目标容器末尾。自环/原地不动由命令层先判并给提示，
   * 这条只管「搬」——一条事务一条 op。
   */
  moveBlockTo(blockId: string, targetId: string): void
  /* 露面：加/减一格标记（非破坏性；页/标签各自独立、可兼位） */
  addBlockRole(blockId: BlockTarget, role: 'page' | 'tag'): boolean
  removeBlockRole(blockId: BlockTarget, role: 'page' | 'tag'): boolean
  /**
   * **设身份色**（`_color`，色板封闭集）：`null`/空串 ＝ 摘色（「无颜色」是合法态）。
   * 色板外的值拒绝——值域由判据登记表把守，未知值渲染中性是读侧的宽容，不是写侧的口子。
   */
  setBlockColor(blockId: BlockTarget, color: string | null): boolean
  /** 整块底色（`_fill`）：`null` ＝ 去掉。不能排版的块跳过；一块都没改返回假 */
  setBlockFill(blockId: BlockTarget, fill: ColorSlot | null): boolean
  /**
   * **设正文染色范围**（`_dye`，住色源块上）：
   * patch 里 `undefined` ＝ 不动该项、`null` ＝ 关（删键）、`line|tree` ＝ 开。
   * `self` 管本块/子块，`member` 管标签成员/成员子块；不要求当前是标签。
   * @returns 真的改了才 `true`（没变化不产事务）
   */
  setBlockDye(blockId: BlockTarget, patch: DyePatch): boolean
  /**
   * **设脸**（`_icon`）：`null`/空串 ＝ 摘图标（回落角色默认）。值域只放宽不收紧：
   * `lucide:<name>` 或字面文本都收，读侧画不出的名字降级占位。
   */
  setBlockIcon(blockId: BlockTarget, icon: string | null): boolean
  /**
   * **设块封面**（`_cover`）：`prop` 选来源属性（`null`/空串＝清除整份封面配置），
   * `height`／`y` 只改对应一格（夹进合法区间、缺省值不落盘）；无变化不产事务。
   */
  setBlockCover(blockId: BlockTarget, patch: CoverPatch): boolean
  /** 将已有图片设封面；多值属性首图重排与来源配置一笔提交。 */
  setAssetCover(blockId: string, propId: string, ref: string): boolean
  /**
   * **AI 整理**：问一次模型 → 给出一组待审阅步骤 → 人点头后执行或存成规则。
   * 产物是 `AutomationStep[]`，审阅面改的也是它；执行走既有 runner，不是新写通道。
   */
  openAiStepProposals(
    ids: readonly string[],
    onApply: (steps: readonly AutomationStep[], saveAsRule: boolean, approvedOverwrites: readonly number[]) => void,
    recipeId?: string,
  ): void
  /**
   * 用一份配方打开提案审阅，执行／存规则的收尾固定：手动运行、菜单动作、事件确认
   * 都走这一口，避免每处各拼一遍回调。
   */
  openAiRecipeSteps(ids: readonly string[], recipeId: string): void
  openTagAction(hostId: string, tagId: string, recipeId: string, automationId?: string): void
  openAiBatch(place?: 'dock' | 'tab'): void
  /**
   * **文本配方**（如总结）：问一次模型 → 审阅面看全文 →
   * 复制，或在宿主选定的一块下面插入为子块。插入走宿主事务口，一次撤销。
   */
  openAiRecipeText(ids: readonly string[], recipeId: string): void
  /** 一次事务执行 AI 提案的步骤；`approvedOverwrites` 是审阅时明确勾选的步号 */
  applyAiSteps(steps: readonly AutomationStep[], approvedOverwrites?: readonly number[]): boolean
  /** 把确认后的步骤存成一条手动自动化（不执行、不保存模型选择） */
  saveAiStepsAsRule(steps: readonly AutomationStep[], name: string): string | null
  /** 一块的正文（给提案读；`authoredTextOf` 的投影，空块给空串） */
  blockText(blockId: string): string
  /**
   * **一块喂给模型的那段**（标题 ＋ 前几行子块）。
   *
   * 子块要读：大纲里一块的身份常常写在子块里（`发布流程` 的下一层就是它的内容），
   * 只读标题会让 `阶段二` 这类块无从判断。上限（行数／每行长度）只限成本。
   * 工作集模式下子块可能还没装载 ⇒ 这里按「已知的就用」处理，不额外拉整棵子树：
   * 图标是一个便宜的判断，为它把子树读进来是拿延迟换准确，而准确本来就只是启发式。
   */
  blockPromptText(blockId: string): string
  /**
   * **提取为页**：补 `page` 露面 ＋ 搬到森林顶层 ＋ 原位置留一枚引用。
   *
   * 与 `addBlockRole(...,'page')` 的区别只在位置：那条原地不动，这条显式搬家。
   * 一次事务一条撤销；原块 id 不变，引用不受影响。
   */
  extractToPage(blockId: string): boolean
  /**
   * **把页／标签并进另一个**：内容、名字、所有指向它的地方都归目标。
   * `targetId` 缺席 ⇒ 弹出选择。先问库、装齐相关页再写，所以是异步的；一次撤销全回。
   */
  mergeInto(blockId: string, targetId?: string): void
  /** 起的名字已经归 `holder`：说一句，能合并就顺手给一颗「合并」 */
  nameTaken(blockId: string, name: string, holder: import('../model/model.ts').Block): void
  /**
   * 打开块配置弹窗（名字、露面、显示模式、标签、归属、脸）——纯 UI，落在装配层。
   * `anchor` 缺省锚在当前光标；`autofocus` 把光标放进「添加别名」输入框
   * （无名块被打成标签的那条路用）。属性面板的脸行不经过这里：它就地换脸。
   */
  openBlockConfig(blockId: string, opts?: { anchor?: HTMLElement | (() => DOMRect | null) | null; autofocus?: boolean }): void
  /**
   * 打开数学式的源编辑器（浮层）。`id` 是行内数学式的 run id，或数学块的块 id；
   * 找不到返回 false。插入命令用它把「建出来」直接接到「开始写」。
   */
  openMathEditor(id: string): boolean
  /**
   * **看这一块的属性**：打开属性抽屉（整高右滑的任务面）。
   *
   * 显式入口的落点：**不换中心、不动侧槽、不入历史**——用户点的是「看属性」，
   * 不是「换个屏」。抽屉钉在这一块上（不跟焦点），做完即走；要常驻是另一件事，
   * 归窗口卡。zoom / 打开页 / 点链接是导航，永远不替用户改侧栏的开合。
   */
  openPropertiesDrawer(blockId: string, focusPropId?: string): void
  /* 挂载区（块底面板）：写哪一格由 `MountHost` 判，命令层不自己判「是不是日记」 */
  /**
   * 加一栏 **local tab**：这一栏自己拥有条件与视图。**不建块**（块数一个都不变）。
   *
   * 默认路径就是它：随手加一栏不该在树里多一个对象，也没有「删块 tab 怎么办」。
   * 没给视图时不补命名视图 ⇒ 缺省大纲；要别的看法由调用方显式传 `views`。
   * @returns 新栏的稳定 id（写不进去 ⇒ `''`）
   */
  addLocalTab(
    host: MountHost,
    label: string,
    spec: QuerySpec,
    views?: ViewConfig[],
    activeView?: string,
    /** 指定栏 id（占用内置栏稳定 id ⇒ 顶进那条位置标记的原位）；撞另一条 local ⇒ 回退随机 id */
    id?: string,
  ): string
  /** 摘一栏（`tabId` 是稳定 id，不是数组下标）。**不删任何块** */
  removeMountTab(host: MountHost, tabId: string): boolean
  /** 改栏名（只有 local 有名字） */
  renameMountTab(host: MountHost, tabId: string, label: string): boolean
  /** 挪一栏（拖拽排序）：顺序＝数组位，只动 local 那几栏 */
  moveMountTab(host: MountHost, tabId: string, targetId: string, place: 'before' | 'after'): boolean
  /** 换这一栏选的视图（配置在 local tab 自己身上） */
  setMountTabView(host: MountHost, tabId: string, view: string): boolean
  /**
   * **派生栏的镜头**：叠加筛选/排序，或换掉整条默认规则（`where`；`null` ＝恢复默认）。
   *
   * 配置写在这一栏的条目上：块宿主 `_mounts`（内容）、日记宿主 `Prefs.journalMounts`
   * （设备态）。过去的日记天不可编辑（与整条 tab 条同一条准入）。
   * @returns 是否真的变了（没变不产生一次可撤销动作）
   */
  setDerivedLens(
    host: MountHost,
    source: DerivedSource,
    patch: DerivedLensPatch,
  ): boolean
  /** **固定派生栏**（引用/成员/同类/提及 → local）：把现算的条件变成一栏可编辑的查询 */
  /**
   * 写块的类型（`_type`），代码块可同时给出语言提示（`_lang`）。
   *
   * ⚠️ 类型 id **不由这里校验**：不认识的值照写，降级是读侧的事 ——
   *    否则插件或更新版本写的类型会在这一层被抹掉。
   */
  setBlockType(blockId: BlockTarget, typeId: string, lang?: string): boolean
  /**
   * 写引述块的类型（`_callout`）：值域是**类型表的记录 id**（开放），
   * 拼错由命令层「存在且未删」的闸挡；缺省类型＝摘键。
   * 与 `setBlockType` 同一条「属性写＋重画这一行」的路径，改完徽章当场变色。
   */
  setCalloutVariant(blockId: BlockTarget, variant: string): boolean
  /**
   * **引述类型表**（记录数组，住在隐藏单例块上）的编辑面。
   *
   * 名字是容器的显示名（面包屑/引用 chip 读它），所以空名与重名在命令层拒绝；
   * 删除是墓碑（旧引述仍读得出名字），缺省类型不可删。
   * 每次编辑都要做一次**词汇级重画**——类型改名/换色不产生引述块的 op，
   * 块级订阅看不见（屏幕会停在旧名字，见各实现）。
   * @returns 新类型的 id；失败返回 `''`
   */
  addCalloutType(label: string, icon?: string, color?: string): string
  renameCalloutType(typeId: string, label: string): boolean
  setCalloutTypeIcon(typeId: string, icon: string): boolean
  /** `color` 空串＝摘色（中性是合法态）；色板外/坏 hex 不写 */
  setCalloutTypeColor(typeId: string, color: string): boolean
  /** 把 `typeId` 挪到 `beforeId` 之前（空串＝末尾） */
  moveCalloutType(typeId: string, beforeId: string): boolean
  /** 删＝立墓碑（旧引述仍显示原名）；缺省类型拒绝 */
  deleteCalloutType(typeId: string): boolean
  restoreCalloutType(typeId: string): boolean
  /**
   * **新建并应用**：建一个类型，同一笔事务把它写到这一块引述上（一步撤销）。
   * @returns 新类型的 id；失败返回 `''`
   */
  createCalloutTypeAndApply(blockId: string, label: string): string
  /** 把一块转成引述容器：原正文搬进首个子块（每行一块可引用），抬头只画徽章 */
  convertToQuote(blockId: BlockTarget, variant?: string): boolean
  /**
   * 删一个行内原子（引用 / 标签）。
   *
   * ⚠️ 摘标签可能触发「要不要清理它带来的值」的提示 —— 所以删除入口在门面，
   *    不是组件直接调编辑器（编辑器不知道属性与提示）。
   */
  removeAtom(atomId: string): void
  /* 日记（日期只读、一天一个、物化幂等） */
  /** 回到今日的日记流（不带 `date`）；带日期＝把那一天幂等物化并只打开它（写路径语义） */
  journalToday(date?: string): void
  /** 相对当前日期前后翻（`days` 可正可负）；目标没有块时只展示空天壳，不写库 */
  journalShift(days: number): void
  /**
   * 复盘＝**带参的日记流**（同一个装载路径换 `days`／排列），不是并列的第二种视图。
   * 窗口里没写过的天渲染空壳格子，落笔才物化。
   */
  journalReview(days: number): void
  /**
   * 在空天格子里落笔：`review`＝物化那一天、按复盘参数重开；`day`＝物化并打开单日；
   * `trash`＝恢复回收站里那一天并打开单日。只有这一处把「视图空壳」变成真块。
   */
  journalShellWrite(date: string, kind?: 'review' | 'day' | 'trash' | 'feed'): void
  /** 设定日记流的段排列（设备偏好；复盘的排列切换入口将来接这里） */
  journalFeedLayout(layout: SecLayout): void
  /* zoom（块可任意 zoom in；zoom 是视图配置，不是新对象） */
  /**
   * 聚焦到此块：中心槽以 `source=block-ref` 渲染它（以它为根、含它自身）。
   *
   * `feed` 只由历史回放使用：还原「当时看的是日记流」这一形态；
   * 普通聚焦永远只装目标块自己。
   */
  zoomTo(id: string, feed?: boolean, restore?: 'saved' | 'none', done?: (committed: boolean) => void): void
  /**
   * **在一个新 tab 打开块/页**（⌘+点击引用/块标、命令面）。
   *
   * 同一个视图已经开着 ⇒ 切到那一张 tab，不重复开（一个视图只开一张 tab）。
   */
  openInNewTab(id: string, feed?: boolean): boolean
  /**
   * **打开一个块的唯一落点路由**（点击/键盘入口共用）。
   *
   * 与 `zoomTo`／`openInDock`／`openInNewTab` 不是四种导航语义，而是把它们组合成
   * 一条策略：`place` 从 `openActionOf(mods)` 来；`tabWide` 是 `tab` 的一次性加强
   * （打开后顺手进宽屏，档位仍住窗口）；`center:'keep'` 给导航面（不抢焦点），
   * 缺省 `'focus'` 给内容面（聚焦到这一块）。命令面仍可直调底层方法，互不替代。
   */
  openBlock(id: string, place?: OpenAction, opts?: OpenOpts): void
  /**
   * **在父块中打开并定位**：中心换成目标的父块，再把目标滚进视口闪一下。
   *
   * 默认左键仍然是「打开目标本身」；这一条是显式的上下文导航，不占点击修饰键。
   * 目标没有父块（顶层页／顶层块）时退回打开它自己，不让动作静默失败。
   * `after` 在父块画上屏、目标定位收尾之后调用一次。
   * 返回 `false` ＝ 目标解析不到（调用方按缺入口处理，不假装成功）。
   */
  openParent(blockId: string, after?: () => void): boolean
  /**
   * 把某一块**展开到可见、滚进中心视口，并在它真正进入视口后给一段落地闪光**。
   * 返回 `false` ＝ 这一块不在中心主编辑器的这一屏里（调用方可退回打开它自己）。
   */
  revealBlock(blockId: string): boolean
  /**
   * **打开某一天的日记**（日历/单日导航的唯一入口）。
   *
   * 中心默认是**只读预览**：那一天还没块 ⇒ 只装一个空天壳（`kind:'day'`，不写库）；
   * 在回收站 ⇒ `kind:'trash'`（点壳恢复同一块）。真正物化只发生在首次落笔。
   * `place` 改指右槽／新 tab／属性面板时是显式「打开对象」，按既有语义幂等物化。
   */
  openJournal(date: string, place?: OpenAction): void
  /**
   * **机器接口·插入**（`core.api/insert-markdown` 的实现面）：markdown 纯解析后成树插入，
   * 每棵根同笔挂同一份标签与属性值；写入**不进本地撤销栈**（外部来源与用户步分开）。
   * 参数与结果形状住 `core/api/types.ts`；失败回稳定错误码、不抛给命令层。
   */
  apiInsertMarkdown(args: Record<string, unknown>): ApiCommandReply<ApiInsertResult>
  /** **机器接口·查找**（`core.api/find-blocks`）：条件编译成既有 `QuerySpec` 走同一求值器，只读。 */
  apiFindBlocks(args: Record<string, unknown>): ApiCommandReply<ApiFindResult>
  /**
   * **机器接口·建定义**（`core.api/ensure-property`）：按名找或建一条属性定义
   * （kind/format/cardinality 显式给全才建——insert 里不猜 kind）；同名不同 kind 是冲突报错。
   * `ownerTag` 给了 ⇒ 专属定义并声明到该标签（镜像 UI 的标签页建专属手势），不给 ⇒ 全局、
   * 不声明；写入不记步，同 insert。
   */
  apiEnsureProperty(args: Record<string, unknown>): ApiCommandReply<ApiEnsurePropertyResult>
  /**
   * **机器接口·提交运行提案**（`core.api/propose-run`）：只读构造目标/分支/步骤快照，
   * 在界面上打开确认（库零写入）；返回 `runId` 与冻结摘要。确认/放弃只在用户手里，
   * 不是第二个可被机器调用的入口。
   */
  apiProposeRun(args: Record<string, unknown>): ApiCommandReply<ApiProposeRunResult>
  /** **机器接口·读单块**（`core.api/get-block`）：块摘要＋自然值属性，可选有界子块摘要。 */
  apiGetBlock(args: Record<string, unknown>): ApiCommandReply<ApiGetBlockResult>
  /** **机器接口·Markdown 投影**（`core.api/render-markdown`）：与导出同一份书写器，回传引用资产与截断/不完整标记。 */
  apiRenderMarkdown(args: Record<string, unknown>): ApiCommandReply<ApiRenderMarkdownResult>
  /** **机器接口·读资产**（`core.api/read-asset`）：按 hash 读库内资产字节（base64，上限 8 MB）。 */
  apiReadAsset(args: Record<string, unknown>): ApiCommandReply<ApiReadAssetResult>
  /** **机器接口·改块**（`core.api/update-block`）：text/tags/props/aliases 一笔事务原子写入。 */
  apiUpdateBlock(args: Record<string, unknown>): ApiCommandReply<ApiUpdateResult>
  /** **机器接口·删块**（`core.api/delete-block`）：软删到回收站，缺失时幂等返回 exists:false。 */
  apiDeleteBlock(args: Record<string, unknown>): ApiCommandReply<ApiDeleteResult>
  /** **机器接口·建页**（`core.api/create-page`）：按名找或建页块（复用地址/补 page 露面）。 */
  apiCreatePage(args: Record<string, unknown>): ApiCommandReply<ApiCreatePageResult>
  /** **机器接口·物化日记**（`core.api/ensure-journal`）：复用/软删复活/新建某天日记块。 */
  apiEnsureJournal(args: Record<string, unknown>): ApiCommandReply<ApiEnsureJournalResult>
  /** **机器接口·建查询块**（`core.api/create-query`）：验 QuerySpec + canonical 后经 mkQueryBlock 插入。 */
  apiCreateQuery(args: Record<string, unknown>): ApiCommandReply<ApiCreateQueryResult>
  /** **机器接口·搬块**（`core.api/move-block`）：tx.move 一条结构 op，含自环/身份守卫。 */
  apiMoveBlock(args: Record<string, unknown>): ApiCommandReply<ApiMoveBlockResult>
  /** **机器接口·确保标签**（`core.api/ensure-tag`）：按名找或建标签块。 */
  apiEnsureTag(args: Record<string, unknown>): ApiCommandReply<ApiEnsureTagResult>
  /** **机器接口·添加选项**（`core.api/add-choice`）：给 select 属性添加或复活选项。 */
  apiAddChoice(args: Record<string, unknown>): ApiCommandReply<ApiAddChoiceResult>
  /** **机器接口·重命名属性**（`core.api/rename-property`）：改属性定义显示名。 */
  apiRenameProperty(args: Record<string, unknown>): ApiCommandReply<ApiRenamePropertyResult>
  /** 新 tab（今日）；今日已经开着就切过去 */
  newTab(): boolean
  /** 关 tab（省略 id ＝ 当前）；关掉最后一张会补一张今日 */
  closeTab(id?: string): boolean
  /**
   * 页签对象菜单的批量关闭（省略 id ＝ 当前页签）：五种关闭共用状态层一条路径，
   * 钉住的页签永不被批量关摘掉；关到只剩钉住时落点滑到钉住的那一张，一张不剩补「今日」。
   */
  closeOtherTabs(tabId?: string): boolean
  closeAllTabs(): boolean
  closeLeftTabs(tabId?: string): boolean
  closeRightTabs(tabId?: string): boolean
  /** 重开最近关闭的页签（省略 key ＝ 最近一张）；名单空或目标已不在返回 false */
  reopenClosedTab(key?: string): boolean
  /** 打开便签小窗；这个宿主没有就提示一句并返回 false */
  openQuickNote(): boolean
  /** 打开「最近关闭」名单 */
  showClosedTabs(anchor?: Anchor): boolean
  /** 把另一张页签并排放到当前屏的右侧／下方（多张可选时先挑） */
  splitWith(side: 'right' | 'bottom'): boolean
  /** 把这张页签放到某一侧 */
  splitPlace(tabId: string, side: 'left' | 'right' | 'top' | 'bottom'): boolean
  /** 收起当前这一屏，页签留在条里；单屏时返回 false */
  closeSplitPane(): boolean
  /** 只留当前这一屏 */
  onlySplitPane(): boolean
  focusNextPane(): boolean
  /** 页签条在顶部横排与左侧竖排之间切换 */
  toggleVerticalTabs(): boolean
  /** 竖排页签条折成一列图标／展开；横排时返回 false */
  toggleTabRail(): boolean
  /** 钉住 ⇄ 取消（省略 id ＝ 当前）。位置不动，只翻旗——页签序归用户，不替他重排 */
  togglePinTab(tabId?: string): boolean
  /**
   * 给页签起自定义显示名（省略 id ＝ 当前）；空串/全空白清除覆盖、回退默认名。
   * 只改页签面上的字，不改底层页面/块。
   */
  renameTab(tabId: string | undefined, title: string): boolean
  /**
   * 打开一张**系统面**（派生面／工具面）：在当前页签里导航过去，和打开一页／点链接
   * 同一条时间线（`⌘[` 退回打开它之前那一处）。面内位置（设置哪一节、搜索词、日历哪一天）
   * 进历史快照。id 能不能开由两张目录（派生卡目录 ∧ 中心接得住的子集／工具面目录）守卫；
   * 不认识的 id 返回 `false`。
   */
  openSurface(
    ref: { kind: 'derived' | 'utility'; id: string },
    opts?: {
      section?: SettingsSection
      expandNotes?: boolean
      /** 快捷键页深链：进来就以此为查询词（自动化卡的键位格带当前块名过来） */
      keysQuery?: string
      /** 深链目标行（动作身份）：落页高亮并把焦点交给检索框 */
      keysActionId?: string
    },
  ): boolean
  /**
   * **打开一本书的阅读面**（块 tab 的第二个面）。
   *
   * 不是书／格式还没有阅读面 ⇒ `false` 并给一句提示（不静默）。书 tab 没开就开、
   * 已开就切过去；面属于这本书，`activeId` 一变就自动回大纲。
   */
  openReader(blockId: string, locator?: CiteLocator): boolean
  /**
   * **打开视频的原地播放层**：行里只留封面卡，播放器住固定层；行不在屏上会先导航过去。
   * `at` 是秒数（引用/时刻回跳）；没有就不跳。
   */
  openPlayer(blockId: string, at?: number): boolean
  /** 关闭视频播放层；没有开着 ⇒ `false`（Esc 与关闭入口共用） */
  closePlayer(): boolean
  /**
   * **从摘录回到原文**：读这条摘录的 `_cite`，打开书的阅读面并跳到那一段。
   * 书已删除 ⇒ 给一句实话并返回 `false`（不静默消失）。
   */
  openCite(blockId: string): boolean
  /**
   * **在右槽打开当前阅读面这本书**（做笔记的第二列；⇧⌘B 与工具条图标键）。
   * 复用在右槽打开块那一条路；不在阅读面 ⇒ `false`。
   */
  openReaderInDock(): boolean
  /** 回大纲面；当前不在阅读面 ⇒ `false`（Esc 与抬头返回键共用） */
  closeReader(): boolean
  /** 取消阅读面正在进行的区域框选；没有框选 ⇒ `false`（Esc 先退框选、再退面） */
  cancelReaderRegion(): boolean
  /**
   * 主动检查更新：走壳提供的那一次检查（发现新版本由主进程弹框），web 宿主返回 false。
   * 命令层只报「查一次」，不自己拿桥、不碰 DOM。
   */
  checkUpdates(): boolean
  nextTab(): boolean
  prevTab(): boolean
  /** 退回该容器所在的顶层块（面包屑的「根」） */
  zoomOut(): void
  /**
   * **导航历史**：中心槽「我在哪」的先后（不是 undo/redo 的撤销栈）。
   *
   * 链接点击、页/日记打开、zoom、面包屑、打开设置／搜索／回收站、资料库切换文档
   * 都会记一条；左右槽显式钉住、不跟随导航。落点可以是块视图或系统面（带面内位置快照）。
   * 历史里指向的块可能已被删除 ⇒ 跳过继续找，不把用户卡在一个不存在的落点。
   */
  historyBack(): boolean
  historyForward(): boolean
  /* 视图 */
  /** 三档直选（菜单用；`toggleTheme` 是给键位/常驻按钮的循环） */
  setTheme(mode: string): void
  toggleTheme(): void
  /** 设置亮/暗槽选用的主题 id（内置预设或已启用的主题插件）；固定档位与目标变体不符时切到目标变体 */
  setThemePreset(variant: string, themeId: string): void
  /**
   * 界面语言（设备态）：写偏好、落盘、整页重载。
   * 重载是硬要求——命令表／绑定表在 import 时就取走了文案，就地换档只会让一半界面变语言。
   */
  setLocale(locale: string): void
  /**
   * **块下属性的默认密度**（设备态）：`summary` 一行摘要／`list` 一栏一行。
   * 它只是默认值（单块覆盖照旧生效）；改行高 ⇒ 实现里要重排这一屏。
   */
  setPropsDensity(density: string): void
  /**
   * **单块显式覆盖**（设备态，不进撤销）：`'list'` 读全／`'summary'` 收成一行／
   * **`''` 清除覆盖、回到跟随默认**。双向是硬要求：只能展开不能收起，
   * 默认档一切到 list 就把每块永久锁死在全显。
   */
  setPropsLineMode(blockId: string, mode: string): void
  /**
   * **这一块代码折不折行**（设备态，不进撤销）：折行是缺省，`false` ＝ 显式切成横向滚动。
   *
   * 屏幕上的每一份壳当场重读（读写两态、正文/卡片/镜像），并重测这一行的高度——
   * 折行会改行高，虚拟化的占位不跟上，滚动条就偏。
   */
  setCodeWrap(blockId: string, wrap: boolean): void
  /** 开/关一个槽（槽的开关归槽自己；`side` 只有左右，中心槽常驻） */
  toggleDock(side: 'left' | 'right'): void
  /** 打开/亮出独立「资料库」体验面（Quiet 风格整窗：侧栏 + 首页卡堆 + 长文文档页） */
  showLongLibrary(): boolean
  /**
   * 收起 / 展开一侧槽里的**所有卡**（槽头那颗按钮的键盘入口）。
   * 判据与按钮同一条：有展开的卡 ⇒ 全收；全收着 ⇒ 全展开。
   */
  toggleDockFoldAll(side: 'left' | 'right'): void
  /** 打开一侧槽的「添加组件」画廊（槽头 `+` 的键盘入口；槽收着时先露出来） */
  openDockGallery(side: 'left' | 'right'): void
  /**
   * 档位轴（常规 ↔ 宽屏）：沿轴进/退一档；已在端点则原地不动。
   *
   * 档位是**叠在设备偏好上的一层**：进入不写 prefs，退出清释放表、可见性交回 prefs；
   * 档位本身只住窗口（任务态，不是偏好），不跨会话恢复。
   * 宽屏＝双槽默认收起＋正文容器吃满可用宽度；用户手动开过的槽以他为准。
   *
   * @returns 真的换了一档才 `true`（到端点 ＝ `false`）
   */
  axisStep(dir: 1 | -1): boolean
  /**
   * 档位轴**直接落到宽屏**（「宽屏打开」这类一步到位的入口用它）。
   *
   * 与 `axisStep` 同一条 overlay 判据：不写 prefs、退出口照常；已在宽屏 ＝ `false`。
   */
  axisTo(mode: 'wide'): boolean
  /**
   * **在侧槽打开一个块**（一张窗口）：确保槽开着、把块放进 `cards`、滚到它。
   *
   * 与 `openPropertiesDrawer` 的区别：那个是瞬态任务面（不动侧槽）、这个在侧槽
   * **常驻**一张窗口（确保槽开着、入 `cards`）；
   * 与 `zoomTo` 的区别：zoom 是导航，这个是视图配置。
   * 同一块可分别在左右槽/同侧不同页签各摆一份窗口（各是一份摆放）；
   * 同一侧当前页签已有则复用，不重复添加；跨侧不搬走已有那份。
   *
   * `solo` ＝ 打开并单卡（「只看这张」）。打开的缺省是**退出单卡**（单卡是「只看一张」，
   * 加一张与它矛盾）；显式要求单卡是用户 fresh 的意图，覆盖这个缺省——新卡成为这一槽唯一要看的。
   */
  openInDock(id: string, side?: 'left' | 'right', solo?: boolean): void
  /**
   * **把一个块已打开的窗口置顶**（移到它那一槽窗口组的最前，并滚到它）。
   *
   * 置顶是动作不是状态：位置住 `cards` 的序，常驻（pin）是另一位。目标没开着的窗口 ⇒ false。
   */
  topWindow(id: string, side?: 'left' | 'right'): boolean
  /**
   * **在侧槽加一颗指向该块的快捷小卡**（设备状态，不进撤销）。
   *
   * 与 `openInDock` 是两条独立露面：同一块可以同时有窗口卡和快捷卡，
   * 所以这条只加 `{kind:'shortcut'}`，不碰那张窗口卡，也不替用户关掉它。
   */
  addShortcut(id: string, side?: 'left' | 'right'): boolean
  /* 视图配置（`_views` / `_activeView`；视图不是实体，配置住在**拥有者**上） */
  /**
   * 新建一个视图并设为激活，返回它的 id（空串＝没建）。
   *
   * 表格的列在这里算**一次**并写进配置：算完就不随结果漂移（否则列宽/列序会自己动）。
   * `owner` 可以是块，也可以是 local tab —— 「配置住哪」由拥有者回答。
   */
  addView(owner: ViewOwnerRef, kind: string, preset?: CardsPreset): string
  /** 切换激活视图（`''` ＝ 这一份源的默认看法，删掉 `_activeView` 而不是存一个 outline） */
  setActiveView(owner: ViewOwnerRef, viewId: string): boolean
  /** 删一个视图：只动配置，记录一个字节不碰；删的是激活那个就去相邻项 */
  removeView(owner: ViewOwnerRef, viewId: string): boolean
  /** 给当前激活的视图改名（空名 ⇒ 回到按类型的默认名） */
  renameActiveView(owner: ViewOwnerRef, name: string): boolean
  /** 新建一行＝在容器末尾插一个子块（查询源没有这一行：它的行是命中） */
  viewInsertRow(owner: ViewOwnerRef, blockId?: string): boolean
  /**
   * 看板列尾「新建」＝插一块**并写上这一列的值**（一笔事务，一轮撤销）。
   * 落点跟源语义走：children/items 源插容器末尾；查询源的命中没有天然父块 ⇒ 住顶层
   * （与记录、备注同一条「没有宿主的内容住顶层」的口径）。
   */
  viewNewCard(owner: ViewOwnerRef, propId: string, value: unknown): boolean
  /** 删除一行＝软删那个子块（可恢复） */
  viewDeleteRow(rowId: string): boolean
  /**
   * **表头排序＝显示排序**：写视图顶层的 `sort`（多键，数组序即优先级）。
   *
   * ⚠️ 不写查询的成员顺序（`QuerySpec.sort`）：那是「取哪些、按什么序」，
   *    由构建器编辑。点表头不该换一批行。空数组 ＝ 清掉。
   */
  viewSetSort(owner: ViewOwnerRef, viewId: string, sort: unknown): boolean
  /**
   * **结构映射表的排序**（矩阵的声明例外）：键是**第几列**的位置，不与 `sort` 合成一个键空间。
   * `dir === ''` ＝ 清掉。
   */
  viewSetListSort(owner: ViewOwnerRef, viewId: string, col: string, dir: string): boolean
  /** 写**列宽**（含标题列；布局元数据）。`width === null` ＝ 回到缺省宽度。只认表格视图。 */
  viewSetWidth(owner: ViewOwnerRef, viewId: string, key: string, width: number | null): boolean
  /** 写图表视图的结构化配置（含可选 ECharts 逃生口）；只认 chart 视图，坏形状拒绝 */
  viewSetChart(owner: ViewOwnerRef, viewId: string, chart: ChartConfig): boolean
  /**
   * 写**显示白名单**（显示轴的视图级写口）：`props` 是原始数组，形状校验在读路径那一份
   * （`displayPropsOfRaw`）——标题列不在清单里，其余按 key 去重；空数组＝只标题。
   * 只认矩阵上支持 display 的看法。
   */
  viewSetDisplay(owner: ViewOwnerRef, viewId: string, props: unknown): boolean

  /** 写日历的时间轴：`endBy`/`pointBy`/`mode` 传 null 清掉；只对日历看法放行。 */
  viewSetCalendar(
    owner: ViewOwnerRef,
    viewId: string,
    dateBy: string,
    endBy: string | null,
    mode: CalendarMode | null,
    pointBy: string | null,
  ): boolean
  /**
   * 写**分组键**（记录视图共用的顶层配置位）：`groupBy === ''` ＝ 清掉。
   *
   * 分组是视图配置，不是查询的一部分：改它不重查、不改成员，只是这批记录换一种摆法。
   *
   * `structure === true` ＝ **按一级子块分组**（组＝容器的直接子块、记录＝它的孩子）；
   * 与按值分组互斥：写一边就清另一边。
   */
  viewSetGroup(
    owner: ViewOwnerRef,
    viewId: string,
    groupBy: string,
    groupOrder?: readonly string[],
    structure?: boolean,
  ): boolean
  /**
   * 页签的**切换条方向**：`horizontal`（横排，缺省）／`vertical`（纵排）。
   * 只对页签视图有意义；别的 kind 当场拒绝。
   */
  viewSetTabsDirection(owner: ViewOwnerRef, viewId: string, direction: TabsDirection): boolean
  /** 分栏各列占几份（键是列首块 id）；`null` ＝ 各列等宽。只对分栏视图有意义 */
  viewSetColumnWidths(owner: ViewOwnerRef, viewId: string, widths: Record<string, number> | null): boolean
  /** 导图的铺开方向：`both`（双侧，缺省）／`right`（单侧向右）。只对导图视图有意义 */
  viewSetMindmapDirection(owner: ViewOwnerRef, viewId: string, direction: MindmapDirection): boolean
  /**
   * 卡片的**呈现 preset**：块卡（缺省）／画廊卡。
   * 只对 cards 视图有意义：切换卡面不换记录、不换分组。
   */
  viewSetCardsPreset(owner: ViewOwnerRef, viewId: string, preset: CardsPreset): boolean
  /** 网格每行固定几张（`null` ＝ 自动）；只对 cards 视图有意义 */
  viewSetCardsColumns(owner: ViewOwnerRef, viewId: string, columns: number | null): boolean
  viewSetCardsGroupDirection(owner: ViewOwnerRef, viewId: string, direction: CardGroupDirection): boolean
  viewSetCardsMasonry(owner: ViewOwnerRef, viewId: string, enabled: boolean): boolean
  /** 画廊封面的来源（`own` 缺省自动取图／`none` 纯文字卡）。只对 cards 视图有意义 */
  viewSetGalleryCover(owner: ViewOwnerRef, viewId: string, cover: 'own' | 'none'): boolean
  /** 画廊封面钉在哪一栏（`''` ＝ 自动取图）。只对 cards 视图有意义 */
  viewSetGalleryCoverProp(owner: ViewOwnerRef, viewId: string, propId: string): boolean
  /** 画廊封面比例（`16:9` 缺省／`4:3`／`1:1`／`native`）。只对 cards 视图有意义 */
  viewSetGalleryCoverRatio(owner: ViewOwnerRef, viewId: string, ratio: CoverRatio): boolean
  /** 画廊标题行（`true` 缺省显示／`false` 隐藏）。只对 cards 视图有意义 */
  viewSetGalleryTitle(owner: ViewOwnerRef, viewId: string, show: boolean): boolean
  /**
   * 写一张视图的**切片**：与源的基础条件 AND 叠加（不替换），`null` ＝ 清掉。
   *
   * 只对 query 源有效；别的源当场拒绝（写进去也会被读路径丢掉）。
   */
  setViewFilter(owner: ViewOwnerRef, viewId: string, filter: QueryNode | null): boolean
  /**
   * 写**行首路径显隐**（默认大纲的那一格）：`false` ＝ 关，`null` ＝ 开回默认。
   * 只对 query 源有效；没有视图位——大纲不落盘，行首面包屑只存在于默认看法。
   */
  setViewPaths(owner: ViewOwnerRef, showPaths: false | null): boolean
  /** 打开**切片构建器**：与「视图… → 编辑切片…」同一台浮层（点抬头 chip 也走这里） */
  openViewSlice(owner: ViewOwnerRef, viewId: string, anchor?: (() => DOMRect | null) | null): void
  /** 从刚才右键的那条结果开始多选；不在结果里返回 `false` */
  pickResult(): boolean
  /** 「视图…」菜单：列出默认看法 ＋ 已有视图 ＋ 新建…（**纯 UI**，落在装配层） */
  openViewMenu(
    owner: ViewOwnerRef,
    anchor?: DOMRect | null,
    trigger?: HTMLElement,
    /** `hideOptions`：已经在一个显示轴的宿主里，藏掉「视图选项」行，避免再开一张浮层 */
    opts?: { hideOptions?: boolean },
  ): void
  /**
   * 块菜单「我的自动化…」：对给定块列出手动自动化。
   *
   * 可运行的行走 `core.automation/run`；停用/条件不满足/没步骤/坏定义的行打开定义去修。
   * 事件-only 不列（没有手动触发＝不是手动动作）。
   */
  openAutomationMenu(blockId: string): void
  /**
   * 固定/取消固定一条手动自动化到命令面板。
   *
   * 库态（跟库同步），不是设备偏好：它回答「这个库里哪些动作常用」，引用的是库里的 id。
   * 不写块、不入撤销栈；写的是 `LibraryState.palettePins`。
   */
  setAutomationPinned(automationId: string, on: boolean): boolean
  /**
   * 把一条手动自动化显式加入／移出**斜杠菜单**。
   *
   * 库态（跟库同步），与面板固定同一层：写的是 `LibraryState.slashPins`。
   * 斜杠只列加入过的（空名单一条不列）；手动触发仍是准入——没手动触发的自动化
   * 不进任何手动投影，加入也没有意义（身体上的开关在那种定义下置灰）。
   */
  setAutomationSlashPinned(automationId: string, on: boolean): boolean
  setAutomationTagPin(tagId: string, pin: TagPin | null): boolean
  /** 打开**视图选项**面板（四轴一个面；块菜单入口与抬头「选项」共用这一台） */
  showViewOptions(owner: ViewOwnerRef): void
  /** 打开**条件构建器**（一个浮层；草稿改在本地，点「应用」才写一次） */
  openQueryBuilder(owner: ViewOwnerRef): void
  /**
   * 写**条件**（构建器／JSON 的落点）。
   *
   * ⚠️ 只写条件，不写结果 —— 结果由每个表面实例自己冻结，
   *    条件变了（⇒ `specKey` 变）那一处会自动重算，不会出现「旧条件 ＋ 新结果」。
   */
  setQuerySpec(owner: ViewOwnerRef, spec: QuerySpec | SqlQuerySpec): boolean
  /** AI 一次写回 SQL 与图表配置：只能写到 chart 视图，同一笔事务、一条撤销 */
  setQuerySpecChart(owner: ViewOwnerRef, spec: QuerySpec | SqlQuerySpec, viewId: string, chart: ChartConfig): boolean
  /** 新建查询块（内容对象：能被引用、能进回收站） */
  createQuery(name: string, spec: QuerySpec | SqlQuerySpec, parentId?: string): string
  /**
   * **在当前位置建一个查询块**（`core.query/insert` 的落点）。
   *
   * 落点与「插入其他块」同一套：**空块 ⇒ 原地变成查询块**；有正文 ⇒ 建在它**后面**
   * （section 根没有兄弟位 ⇒ 首个子块）。两种落点都在后面留一个可编辑空块做落点，
   * 结构写与落点空块在同一笔事务里 ⇒ 一次撤销。
   */
  insertQueryBlock(blockId?: string, init?: InsertQueryInit): string
  /**
   * **斜杠「插入看法」的落点**：建（或空块原地转）一个预配看法的容器块，返回块 id。
   *
   * 看法配置随新块的初始 props 一次落库（与查询块同形）⇒ 结构与配置同一笔事务、
   * 一次撤销。`kind` 不认识时返回空串（选择器只列兼容的 kind，正常流到不了这里）。
   */
  insertViewBlock(blockId: string, kind: string): string
  /** 改一次露面选的视图（`core.embed/set-view` 的落点） */
  setEmbedView(blockId: string, view: string): boolean
  /* ---- 自动化（命令块）：创建物化顶层；手动链目标＝当前块，防自改 ---- */
  /** 新建一条自动化（默认手动触发、停用、空步骤），跳到那一块开始写定义 */
  createAutomation(name: string, tagId?: string): string
  /** 手动运行一条自动化（`targetId` 缺省＝当前块）；guards 与面板灰态同一份判据 */
  runAutomation(automationId: string, targetId?: string): boolean
  /**
   * 手动运行（光标路径）：面板/键位/块菜单的默认入口。
   *
   * 与 `runAutomation` 的差别只有「输入包」：这里在触发那一刻定格光标/选区/时钟，
   * 模板含 `{{clipboard}}` 时先异步读一次剪贴板，再同步跑事务；期间光标或内容变了就放弃。
   * 非文本步骤的行为与 `runAutomation` 一致。
   */
  runAutomationAtCaret(automationId: string, targetId?: string): boolean
  /**
   * 左键点状态图标：有唯一启用的点击规则且命中就运行（true），否则返回 false
   * 让调用方打开原来的取值菜单。
   */
  runAutomationOnClick(blockId: string, propId: string): boolean
  /** 显式目标集运行（多选）：逐块选分支、整批一步撤销；目标已按 selectedRootIds 去重父子 */
  runAutomationTargets(automationId: string, targetIds: readonly string[]): { ok: number; failed: number } | null
  /**
   * 批量运行：对满足「如果」的每一块各跑一遍（每块独立事务、整批一步撤销）。
   * `targetIds` 是**全库解析**好的目标集（选择器算出来的）；缺省＝按内存工作集现查。
   */
  runAutomationBatch(automationId: string, targetIds?: readonly string[]): { ok: number; failed: number } | null
  /**
   * 确认执行一份已审阅的运行提案（用户动作）：复核规则/目标/分支未变后，把全部目标的
   * 冻结步骤包进一笔事务（失败整批回滚；成功记一次撤销）。
   */
  confirmRunProposal(proposal: RunProposal): boolean
  /** 启停一条自动化（`on` 缺省＝翻转） */
  toggleAutomation(automationId: string, on?: boolean): boolean
  /** 整份定义写回（块身体的编辑面落点；一次编辑＝一笔事务＝一步撤销） */
  setAutomationDef(automationId: string, def: AutomationDef): boolean
  /** id 绑定的移动（身份约束与 runner 同一份） */
  treeMove(blockId: string, parentId: string | null, position?: number): boolean
  /* 浮层 / 提示 */
  toast(text: string, kind?: 'ok' | 'warn' | 'info'): void
  /**
   * **开启文档模式后还有大纲项**：给一次非阻塞、可执行的「转为文档」提示。
   *
   * 动作仍是 `core.block/to-document`（同一层、一条撤销），这里只负责把出口摆在
   * 用户刚做完决定的地方；不自动转换、不改数据。
   */
  promptDocConvert(blockId: string): void
  /**
   * 打开全文检索（⌘K）。
   *
   * 它不是一个查询块，也不是命令面板：输入的是**正文关键词**，结果是块。
   * 首版独立成一层，不塞进 `_query`（查询求值是同步的，FTS 是异步的）。
   *
   * `place` ＝ 挂载形态（与块打开同一套落点语言）：缺省＝⌘K 浮层；
   * `'dock'` ＝ 搜索卡住进右槽；`'tab'` ＝ 中心 tab。同一份 `SearchFace`。
   */
  openSearch(place?: 'center' | 'dock' | 'tab' | 'tabWide'): void
  /** 打开当前视图的页内查找（⌘F）；没有可见的块编辑器时不处理 */
  openFind(): boolean
  showMenu(req: MenuRequest): void
  showPopover(render: (host: HTMLElement) => void, anchor: (() => DOMRect | null) | null): void
  closeLayers(): void
  showPanel(kind: PanelKind): void
  copy(text: string, label?: string): void
  /** 取一份纯形状的诊断报告并写进剪贴板（用户手动贴进 Issue/QQ/微信） */
  copyDiagnostics(): void
  /**
   * **把一组块写进剪贴板（复制块正文／批量复制共用）**：`text/plain` 是纯文本大纲
   * （外部应用直接读的正文），结构化往返走 `text/html` 的载荷注释——引用味带块 id，
   * 正文味带 Markdown 源。`markdown: true` 时只写 Markdown 大纲纯文本
   * （「复制为 Markdown」的块级入口与默认路共用同一个序列化器）。
   *
   * 异步在门面里收尾：工作集模式下这些块可能只装了根行（`childrenKnown` 为假），
   * 同步读会静默少一截子树。判据与打开页面同一条（`needsDoc`），补读完再序列化。
   */
  copyBlocks(
    ids: readonly string[],
    opts?: { refs?: { ids: readonly string[]; move?: boolean; anchor?: string }; label?: string | null; markdown?: boolean },
  ): void
  /**
   * **把一块（通常是一页）读成 Markdown 并写进剪贴板**。
   *
   * 异步在门面里收尾：工作集模式要先按需把子树读全，纯函数才看得到完整层级；
   * 命令 handler 只报「要导出哪一块、哪种格式」，不碰装载与剪贴板。
   */
  copyMarkdown(blockId: string, format: MarkdownFormat): void
  /**
   * **把一块（或一组）读成跨库 URL 并写进剪贴板**。异步在门面里收尾（逻辑 id 在主进程），
   * 命令 handler 只报目标块；web 单库没有库身份，给一句实话而不是假地址。
   * 多个目标是**一行一条**——粘贴时每条各自成一块，与「一行一样东西」的读取口径一致。
   */
  copyBlockUrl(blockIds: readonly string[]): void
  /* 演示与诊断 */
  loadState(state: FixtureName): void
  /**
   * **备份当前字节并重建本地库**（演示数据）。
   *
   * 这是只读态的出路，不是常规清库入口：实现必须先备份，备份失败就放弃覆盖。
   * 异步在实现里收尾（按钮已经退场，不需要等它）。
   */
  resetWorkspace(): void
  /**
   * **清空成真空库**（只有今天一行，没有演示内容）。
   *
   * 同样是「先备份、失败就放弃覆盖」：它与 `resetWorkspace` 的差别只在换成什么内容，
   * 以及要不要把每库的视图状态一起回默认（换的是整份库，旧 id 全作废）。
   */
  blankWorkspace(): void
  setVirtualize(on: boolean, radius?: number): void
  runImeProbe(): { fired: number; seq: string[] }
}

/**
 * 处理器回执：`false` ＝未处理；`void`/`true` ＝已处理无载荷；对象/数组/字符串等
 * 非布尔值 ＝已处理且带回执载荷（机器接口的命令用它把结果交回 `InvokeResult.result`，
 * 界面调用方不看这一格）。既有处理器全是前两态，载荷格对它们恒缺席。
 */
export type Handler = (args: Record<string, unknown>, app: App) => unknown
