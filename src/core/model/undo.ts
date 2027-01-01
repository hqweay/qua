/**
 * 撤销栈与命令日志：**条目式 undo**（两侧状态 ＋ 选区），外加组合期守卫需要的调用日志。
 *
 * 条目里只有「这次事务动过的块」的前态／后态（见 `kb/scoped.ts`），不再有整片森林。
 * 撤销/重做只是把条目从一边搬到另一边：**两侧都在条目里**，所以搬家时不需要
 * 现取一份「现在」的快照 —— 那正是旧实现每次 ⌘Z 都要付的第二笔整库序列化。
 */
import type { Sel } from './selection.ts'
import { sameRuns } from './runs.ts'
import type { UndoCapture } from '../kb/scoped.ts'
import { mergeCapture, mergeStates } from '../kb/scoped.ts'

export type UndoKind = 'insert' | 'delete' | 'structural' | 'mark' | 'other'

/**
 * **设备状态的撤销步**（一对闭包）：不碰块森林，只回滚/重放一处设备配置。
 *
 * 为什么在核心撤销栈里：同一种手势（摘一栏／加一栏）在块宿主上走事务（可撤销）、
 * 在日记宿主上写设备状态——后者若进不了栈，用户对着同一个 ⌘Z 得到两种答案。
 * 闭包由装配层在记录时给（只有它认识 prefs 与重画），栈只负责在 undo/redo 时调用；
 * 换库清栈 ⇒ 闭包与栈同生共死，不会把快照写进另一份库的配置。
 */
export interface DeviceUndoStep {
  undo(): void
  redo(): void
}

/**
 * 撤销栈里的条目：一次事务（或一次合并在同一窗口里的连续编辑）的**两侧状态**。
 *
 * 为什么两侧都存：撤销要回到 `before`、重做要回到 `after`。只存一侧就得在撤销时
 * 现取一次「现在」的快照——那正是要消掉的那笔 O(整库)。
 * 条目里**没有整片森林**：只有这次动过的块（id ＋ 深拷的格 ＋ 落点）。
 *
 * `sel` 是**改动之前**的选区（撤销后回到这里）；`kind`／`at` 只服务合并窗口。
 */
export interface UndoEntry extends UndoCapture {
  sel: Sel | null
  kind: UndoKind
  /** 连续击键合并后，只有最后一笔的收尾可以更新这条记录。 */
  action?: string
  at: number
  /**
   * **撤销那一刻**的选区（不是「改动之后」）：重做回到这里。
   *
   * 旧实现把这个值存在 `future` 栈的那份整库快照里；现在它只是一格，跟条目一起走。
   */
  redoSel?: Sel | null
  /**
   * **原子动作**：粘贴这类「用户按了一下，做完就是一步」的条目。
   *
   * 两边都不合并：它不并进前一条（否则「打了几个字，紧接着粘贴」会退成一步，
   * 撤销把刚打的字一起吃掉），后一条也不并进它（粘贴后再打字同理）。
   * 合并窗口只服务「连续同类编辑」，而粘贴是离散动作，不是连续编辑的一段。
   */
  standalone?: boolean
  /** 设备步（只由 `recordDevice` 产生；`before/after` 为空，块侧无 op） */
  device?: DeviceUndoStep
  /**
   * **宿主账本里的设备步令牌**：真正的设备闭包住在面侧，宿主只保管历史顺序。
   * 撤销到它时宿主把它原样交回面，由面执行那个闭包。
   */
  deviceToken?: string
}

export class UndoStack {
  private past: UndoEntry[] = []
  private future: UndoEntry[] = []
  /**
   * 跨异步动作的写袋（一个动作跨多笔事务与等待，如应用内 CLI Agent 的一轮）。
   * 归属由每笔写**声明** action id，不是时间窗口——动作还没结束时用户自己的编辑照常各自成条目，
   * 不会被并进这一条。
   */
  private actions = new Map<string, { capture: UndoCapture; sel: Sel | null }>()
  /** 连续同类编辑的合并窗口（1200ms） */
  mergeWindowMs = 1200

  depth(): number {
    return this.past.length
  }
  isLatest(capture: UndoCapture): boolean {
    return this.past.at(-1)?.after === capture.after
  }
  redoDepth(): number {
    return this.future.length
  }
  peekUndo(): UndoEntry | null {
    return this.past.at(-1) ?? null
  }
  peekRedo(): UndoEntry | null {
    return this.future.at(-1) ?? null
  }
  clear(): void {
    this.past = []
    this.future = []
    this.actions.clear()
  }

  /**
   * 记一笔（`capture === null` ＝ 这次动作没有开过事务：不新建条目）。
   *
   * **合并窗口**对 `insert`／`delete`／`mark` 在 1200ms 内成立（连续打字/连删算一步；
   * 连续格式操作算一步——色盘拖动逐 tick 落一笔 `mark`，合并窗口把一次拖动收成一步）。
   * 合并时**不新建条目**：`before` 保留第一次（撤销要回到开始打字之前），
   * `after` 用最后一次（重做要回到停手那一刻）；`sel` 也保留第一次。
   *
   * `standalone` ＝ 这一条是原子动作（粘贴等）：它两边都不参与合并（见 `UndoEntry.standalone`）。
   *
   * ⚠️ **空捕获不清 redo**：`capture === null` 说明这次动作没有写过模型（零 op 的
   *    拒绝/空操作）。清 redo 会让一次「什么都没做」把用户刚撤销的那一步永久作废；
   *    只有真的落了一条新条目（或合并一条）才该切断 redo。
   */
  record(
    capture: UndoCapture | null,
    sel: Sel | null,
    kind: UndoKind,
    at: number,
    opts: { standalone?: boolean; action?: string } = {},
  ): boolean {
    if (capture === null) return false
    const last = this.past[this.past.length - 1]
    const mergeable =
      opts.standalone !== true &&
      last !== undefined &&
      last.standalone !== true &&
      last.kind === kind &&
      (kind === 'mark' || ((kind === 'insert' || kind === 'delete') && last.after[0]?.id === capture.after[0]?.id)) &&
      at >= last.at &&
      at - last.at <= this.mergeWindowMs
    this.future = []
    if (mergeable && last) {
      last.before = mergeStates(last.before, capture.before, 'first')
      last.after = mergeStates(last.after, capture.after, 'last')
      last.action = opts.action
      last.at = at
      return false
    }
    this.past.push({ ...capture, sel, kind, at, ...opts })
    if (this.past.length > 500) this.past.shift()
    return true
  }

  /**
   * 把一笔写并进命名动作的写袋（同一动作的多笔捕获按首/尾状态合并）；
   * 动作结束由 `finishAction` 收成一条，不经过这里就不会进撤销栈。
   */
  absorbAction(action: string, capture: UndoCapture, sel: Sel | null): void {
    const bag = this.actions.get(action)
    this.actions.set(action, bag
      ? { capture: mergeCapture(bag.capture, capture), sel: bag.sel }
      : { capture, sel })
  }

  /**
   * 动作边界（如一轮 Agent run 结束）：袋里的写合成一条，缺省是独立条目（不参与连续编辑合并）。
   * 袋为空 ⇒ 不建条目、也不切断 redo（与 `record(null)` 同口径）。
   *
   * `standalone: false`：桌面版编辑器的**每次击键**也走动作袋（写在宿主进程，动作边界由面侧报），
   * 它们是连续编辑，要照常进合并窗口——否则一次 ⌘Z 只退一个字。
   */
  finishAction(action: string, kind: UndoKind = 'other', at = Date.now(), opts: { standalone?: boolean } = {}): boolean {
    const bag = this.actions.get(action)
    if (!bag) return false
    this.actions.delete(action)
    return this.record(bag.capture, bag.sel, kind, at, { standalone: opts.standalone !== false, action })
  }

  /** 离开编辑行才写时间。仅给原动作补重做后态，不新增历史，也不清 redo。 */
  finishEdit(id: string, owner: string | UndoCapture, stamp: UndoCapture): void {
    const last = this.peekUndo()
    const cells = last?.after.find((s) => s.id === id)?.cells
    if (!last || !cells) return
    // 宿主按动作名，本地按最后一次写入的格（连续击键合并会重建 after 数组）。
    if (typeof owner === 'string' ? last.action !== owner : owner.after.find((s) => s.id === id)?.cells !== cells) return
    const before = stamp.before.find((s) => s.id === id)?.cells
    const after = stamp.after.find((s) => s.id === id)?.cells
    if (!before || !after || cells.modified !== before.modified || !sameRuns(cells.content, before.content)) return
    cells.modified = after.modified
    last.standalone = true
  }

  /** 放弃一个尚未收口的动作袋（候选取消 / 预编辑回滚）：不落条目、不碰 redo。 */
  dropAction(action: string): boolean {
    return this.actions.delete(action)
  }

  /**
   * 记一笔**设备步**（不碰块的配置改动）：独立条目、不合并、块侧零 op。
   * undo/redo 时由栈的使用方调用闭包（见 `DeviceUndoStep`）。
   */
  recordDevice(step: DeviceUndoStep, at = Date.now()): boolean {
    this.future = []
    this.past.push({ before: [], after: [], sel: null, kind: 'other', at, device: step })
    if (this.past.length > 500) this.past.shift()
    return true
  }

  /** 记一条**设备步令牌**（宿主账本用）：面侧持有闭包，这里只保留顺序与红做栈语义 */
  recordDeviceToken(token: string, at = Date.now()): boolean {
    this.future = []
    this.past.push({ before: [], after: [], sel: null, kind: 'other', at, deviceToken: token })
    if (this.past.length > 500) this.past.shift()
    return true
  }

  /** 撤销一步：条目搬进 `future`（不取「当前」快照——重做要的那一侧就在条目里） */
  undo(sel: Sel | null): UndoEntry | null {
    const e = this.peekUndo()
    if (!e) return null
    this.past.pop()
    e.redoSel = sel
    this.future.push(e)
    return e
  }

  /** 重做一步：条目搬回 `past` */
  redo(): UndoEntry | null {
    const e = this.peekRedo()
    if (!e) return null
    this.future.pop()
    this.past.push(e)
    return e
  }
}

/* -------------------------------------------------- 上下文键与命令守卫 */

export type CtxKeys = Record<string, unknown>

export interface CommandLogEntry {
  name: string
  at: number
}

export class CommandLog {
  entries: CommandLogEntry[] = []
  run(name: string): void {
    this.entries.push({ name, at: Date.now() })
  }
  count(name: string): number {
    return this.entries.filter((e) => e.name === name).length
  }
  reset(): void {
    this.entries = []
  }
}

/** 组合期守卫：`composing` 为真时命令**零触发** */
export function guarded(log: CommandLog, ctx: CtxKeys, name: string): boolean {
  if (ctx.composing) return false
  log.run(name)
  return true
}

/* 假数据统一放在 `seed.ts`：文案门禁的白名单按**文件**划，
   夹具留在 core 里会让「中文只许出现在字典/种子/测试」这条断言失去意义。 */
