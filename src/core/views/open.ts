/**
 * **一次点击去哪／看什么**：修饰键只回答这一个问题，不回答「打开什么」。
 *
 * 为什么把它收成一份纯函数：同一个动作在正文块标、面包屑、行内引用、属性区、
 * 左槽行、查询的六种看法、日历格里各写一遍 if/else，必然有两处漂移
 * （实测：槽里的行认 Shift 不认 ⌘，而文档头面包屑正好相反）。
 * 事件层只把鼠标上的修饰键交进来（`clickModsOf`），分流由装配层按这唯一一份判据做。
 *
 * 七档与优先级（自上而下）：
 *   · `⌘/Ctrl + ⌥`（不带 Shift）→ `parent`：**在父块中打开并定位**（目标所在的
 *     那一块换成父块，再把目标滚进视口）。这是「换一层看」，不是新落点。
 *   · `Shift + ⌥`（不带 ⌘/Ctrl）→ `dockSolo`：在右槽开一个窗口，**并单卡（只看这一张）**。
 *   · `⌥` → `inspect`：**看被指之物的第二层**——被指块在 ⇒ 它的属性抽屉
 *     （块标／引用／chip 同一句话，不看载体形状）；被指块不在 ⇒ 调用方退回
 *     这一枚自己的详情（dangling 没有别的面可看）。
 *   · `⌘/Ctrl + Shift` → `tabWide`：在新页签打开，**并一次性进宽屏**。
 *   · `Shift` → `dock`：在右槽开一个窗口（并排看）。
 *   · `⌘/Ctrl` → `tab`：在新页签打开（另开一处看）。
 *   · 无修饰 → `center`：默认动作（打开/聚焦）。
 *
 * ⚠️ **两键组合只承认三个，且都是「加强／换层」不是新落点**：`tabWide` 是 `tab`
 *    的加强（同一落点 ＋ 一次性给足空间），`dockSolo` 是 `dock` 的加强（同一落点
 *    ＋ 进入单卡），`parent` 是 `⌥` 族里的「换到父层看」（不改落点种类）。
 *    其余组合仍按优先级归一，不开「两两组合」的矩阵。
 * ⚠️ **`⌥` 不是落点**：它不改「你在哪」，只把这一处自己的东西展开一层。
 *    所以 `inspect` 与另外几档的区别是**生命周期**（瞬态 vs 常驻），不是位置；
 *    `Shift+⌥` 里再带 `⌘/Ctrl` 时不认加强，仍归 `inspect`。
 */
export type OpenAction = 'center' | 'dock' | 'dockSolo' | 'tab' | 'inspect' | 'tabWide' | 'parent'

/** 三个真正的落点（`inspect`／`parent` 不是「去哪」；`tabWide`/`dockSolo` 是加强，不是新落点）。 */
export type OpenPlace = Exclude<OpenAction, 'inspect' | 'tabWide' | 'dockSolo' | 'parent'>

export interface OpenMods {
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
}

/**
 * 一次点击带下来的**全部**修饰键。
 *
 * 为什么四个都必填：这份结构被「顺手抄窄」过几次（表格标题格、卡片、属性区），
 * 每次都是 `{ altKey, shiftKey }` —— 于是 ⌘+点在这些入口静默退化成普通点击，
 * 而可选字段让类型检查也拦不住。必填 ＋ `clickModsOf()` 唯一取法，让下一次
 * 「再抄一份窄的」在编译期就红。
 */
export interface ClickMods {
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
}

/**
 * 从事件取修饰键的唯一入口。
 *
 * 收成结构类型（而不是 `MouseEvent`）：`core` 零 DOM，而调用方既有鼠标事件也有
 * 键盘事件，它们在这四个字段上同形。
 */
export function clickModsOf(e: {
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
}): ClickMods {
  return {
    altKey: e.altKey === true,
    shiftKey: e.shiftKey === true,
    metaKey: e.metaKey === true,
    ctrlKey: e.ctrlKey === true,
  }
}

/**
 * 一次点击的动作：`⌘/Ctrl + ⌥`（不带 Shift）优先，其次 `Shift+⌥`（不带 ⌘/Ctrl），
 * 再 `⌥`，再 `⌘/Ctrl + Shift`，再 `Shift`，最后 `⌘/Ctrl`。
 *
 * 组合键只产生一种语义，不让用户去记两两组合；被承认的三个组合都是
 * 「已有语义的加强／换层」：`tabWide` 加强 `tab`，`dockSolo` 加强 `dock`，
 * `parent` 是 `⌥` 族里的「去父层看」（不是又一个落点）。
 */
export function openActionOf(mods: OpenMods = {}): OpenAction {
  if ((mods.metaKey === true || mods.ctrlKey === true) && mods.altKey === true && mods.shiftKey !== true) return 'parent'
  if (mods.shiftKey && mods.altKey && !mods.metaKey && !mods.ctrlKey) return 'dockSolo'
  if (mods.altKey) return 'inspect'
  if ((mods.metaKey === true || mods.ctrlKey === true) && mods.shiftKey === true) return 'tabWide'
  if (mods.shiftKey) return 'dock'
  if (mods.metaKey || mods.ctrlKey) return 'tab'
  return 'center'
}

/**
 * 复合动作在这里**只拆一次**：只关心「去哪」的下游（命令参数白名单等）用 `openPlaceOf`
 * 归一，不必懂加强；装配层用 `openAxisOf` 施加一次性档位。
 *
 * 为什么不把 axis 做成每个入口多传的一个参数：那些入口的修饰键结构被抄窄过三次
 * （见 `ClickMods` 注释），多一个必传字段就多一处静默退化的机会。
 */
export function openPlaceOf(
  action: Exclude<OpenAction, 'parent'>,
): Exclude<OpenAction, 'tabWide' | 'dockSolo' | 'parent'> {
  if (action === 'tabWide') return 'tab'
  if (action === 'dockSolo') return 'dock'
  return action
}

/** 这一次打开要不要顺手进档位；`null` ＝ 不碰窗口（档位是窗口任务态：不写 prefs、不跨会话）。 */
export function openAxisOf(action: OpenAction): 'wide' | null {
  return action === 'tabWide' ? 'wide' : null
}

/**
 * 中心落点的**语义**：内容面「聚焦到这一块」；导航面（左槽行、面包屑返回）
 * 只换当前对象、不抢焦点。两者本来就有差异，统一入口时不要把它们悄悄合并。
 */
export interface OpenOpts {
  center?: 'focus' | 'keep'
  feed?: boolean
  restore?: 'saved' | 'none'
  /**
   * **导航收尾**：目标已经装载并画到屏上之后调用一次（装载失败不调）。
   *
   * 中心换屏是异步的（未装载的块先补子树），而「打开之后再对目标做一件事」的
   * 调用方（反链栏激活、在父块中打开后定位）不能靠 rAF 猜。回调只在收尾处执行，
   * 不参与装载判定。
   */
  after?: () => void
}
