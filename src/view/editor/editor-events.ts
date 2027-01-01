/**
 * 编辑器的**事件接线**：把 contenteditable 上的原始事件翻译成编辑器动作。
 *
 * 为什么单独成文件：这块原本是 `view.ts` 里最长的私有方法（`bind()`，约 220 行），
 * 而它做的事情**全是"翻译"**——`input` → 同步模型、`compositionstart` → 拦下重渲染、
 * `paste` → 走粘贴事务、拖拽 → 三区放置。把它与「事务／结构操作」混在同一个类里，
 * 会让人以为改结构要动事件代码。
 *
 * **判据**：这里**不持有状态**，所有状态都在注入的 `EditorBridge` 后面。
 * 于是「某个事件该调什么」可以照着代码读出来，而不用在 1000 行的类里追。
 *
 * ⚠️ 两条实测得来的纪律（它们就写在这里，因为这是唯一能保证它们成立的地方）：
 *   1. **组合期（IME composing）不重渲染该块**——否则会打断输入法，`compositionend` 后才补渲染；
 *   2. **键位一个都不在这里处理**——全部交给绑定表，这里只碰「输入与拖拽」。
 */
import { bindDropTarget, draggedTagHostId, dropHint, dropZone, hasInternalPayload, isRefDrag, noteDragRef, resolveDropPlace, setDragBlock, setDragBlockFolds, trashDropHint, type DropPlace } from '../dnd.ts'
import { clipboardAssetFiles } from '../clipboard-files.ts'
import { EDIT_ISLAND_ATTR, inForeignIsland as foreignIsland } from './block-dom.ts'
import { ROW_FLOW_CLASS, rowTxEl } from './row-dom.ts'
import { buildCopyHtml, readClipboardPayload, type ClipboardObserver } from './clipboard-flavor.ts'
import { isBlocksPayload } from '../../core/infra/clipboard-payload.ts'
import { t } from '../../core/infra/msg.ts'
import type { ClipboardRefs, ClipboardTagPayload } from './clipboard-flavor.ts'
import { clipboardTextFallback, type PasteLinkCandidate } from './clipboard-link.ts'
import type { TriggerChar } from '../../core/infra/trigger.ts'
import type { Run, RunWithId } from '../../core/model/runs.ts'
import { textRuns } from '../../core/model/runs.ts'
import type { Sel } from '../../core/model/selection.ts'
import { literalClipboardLines, samePasteTarget, type ClipboardOps, type PasteTarget } from './clipboard-ops.ts'
import type { VisibleRow } from '../../core/model/tree.ts'
import type { ShellCol } from '../../core/query/feed.ts'
import type { FoldSnapshot } from '../../core/views/fold-sync.ts'
import type { Content } from '../../core/model/runs.ts'
import { isCommittedTextInput } from '../../core/infra/ime.ts'
import { clickModsOf, openActionOf, type ClickMods, type OpenAction } from '../../core/views/open.ts'
import { canWriteText, DIVIDER_TYPE, isJournalBlock, isPropDefBlock, type ParsedBlock } from '../../core/index.ts'
import { offsetAtPoint, txContentRect } from './hit-paint.ts'
import { clipboardCandidates } from './clipboard-route.ts'
import { domCaretAt } from './code-body.ts'
import { hideNativeDragImage } from './drag-ghost.ts'
import type { RoomHit } from './drag-room.ts'
import { bindRailHot } from './rail-hot.ts'

import { routeFieldAffordance } from './field-affordance.ts'
import { caretTargetOf, rowHitByY, rowHitById } from './row-hit.ts'
import { createClickClaim } from './click-claim.ts'
/**
 * **「按下期间不换 DOM」的指针接线**：按下 → 冻结；放开 → 延迟一拍。
 *
 * ⚠️ 放开必须听三样：`pointerup` 之外，**原生拖拽开始后指针被浏览器收走，
 * `pointerup` 不会来**（`pointercancel` 取而代之；`dragend` 兜底不是所有引擎
 * 都发 `pointercancel` 的情形）。只听 up 的话「按下」永远放不开：拖拽之后的
 * 每次外部变化都被当成「按下期间」欠着不画，界面停在拖拽前，点一下别处才补
 * （实测：从正文拖块进侧槽窗口，模型已动、两个视图都不动）。
 *
 * ⚠️ 放开**不能立刻做**：`pointerup` 之后紧跟着 `mouseup` 与 `click`（同一个任务）。
 *    `mouseup` 那条路会提交一次编辑 ⇒ `store.touch` ⇒ 别的视图重排 DOM ⇒
 *    正在被按的元素被换掉 ⇒ 浏览器**不派发 `click`**（实测：挂载区里的块标/文本点上去没反应）。
 *    ⇒ 放开推到下一拍，让 `click` 先派发完。
 *
 * 谁在用：编辑器（`br.setPointerDown`）与可编辑块列（自己的冻结位）——
 * 同一条判据的两处接线，收成一份，免得一边补了 `pointercancel` 另一边还冻着。
 */
export function bindPressFreeze(onDown: () => void, onRelease: () => void): () => void {
  const release = (): void => {
    window.setTimeout(onRelease, 0)
  }
  document.addEventListener('pointerdown', onDown, { capture: true })
  // 释放挂 window：浮层关闭／卡片重排会从 document 上摘掉目标，
  // 只听 document 会把「按下」永久留下，后续外部写入全被当成「正在按」而欠账不补。
  window.addEventListener('pointerup', release, { capture: true })
  window.addEventListener('pointercancel', release, { capture: true })
  window.addEventListener('dragend', release, { capture: true })
  return () => {
    document.removeEventListener('pointerdown', onDown, { capture: true })
    window.removeEventListener('pointerup', release, { capture: true })
    window.removeEventListener('pointercancel', release, { capture: true })
    window.removeEventListener('dragend', release, { capture: true })
  }
}

/** `.tx` 是 inline，多行时 `getClientRects()` 给的是逐行矩形；按 y 找落点所在那一行。 */
function txLineAtY(tx: HTMLElement, y: number): DOMRect | null {
  for (const r of Array.from(tx.getClientRects())) {
    if (r.width > 0 && y >= r.top && y <= r.bottom) return r
  }
  return null
}

/**
 * 「指向某块的露面」被点时按下了哪些修饰键。
 *
 * ⚠️ 只传**判据**（修饰键），不传 `MouseEvent`：事件层不是 DOM 类型的分发处，
 *    再往上的消费者（装配层、UI 组件）不该为了读一个 `altKey` 拿到整个原生事件。
 */
export type RefClickMods = ClickMods

/**
 * 一次「指向某块的露面」被点：**去哪**（`to`）＋ **它自己的身份**（`run`，可无）。
 *
 * ⚠️ `to` 与 `run` 指的不是同一个东西：`to` 是**目标块**（点了去哪），`run` 是**这枚露面
 *    自己的行内原子**（有它才有「详情／删引用」可做）。chip 与属性区的标签名只有归属、
 *    没有 run —— 这也是为什么它们不弹详情浮层：那里没有可看可删的东西。
 * ⚠️ `to` 为空串 ＝ 这枚不是块引用（图片／外链），只能弹详情。
 */
export interface RefClickHit {
  to: string
  /** 日期引用在目标尚未物化时的日期（`RefRun.date` 的 DOM 副本） */
  date?: string
  run?: RunWithId
}

/**
 * 右键落在**一枚行内原子**上（引用／行内标签／外链／图片／块级标签 chip）。
 *
 * 为什么它必须与 `onBlockMenu` 分开：同一个 `.blk` 里，右键块标、右键正文里的
 * `#标签`、右键行尾的标签 chip 是三件不同的事。事件层只回答「落点是谁」，
 * 菜单里列什么由装配层按这个身份现算（引用能改锚文本，标签能摘归属，图能看详情）。
 *
 * ⚠️ `runId` 与 `tagId` 是**两种身份**，不能互相兜底：
 *    · `runId` —— 正文里的一枚原子（带 `flavor:'tag'` 时是**提及**，不写 `_tags`）；
 *    · `tagId` —— 标签 chip，它是**归属**（`props._tags`），没有 run。
 *    把 chip 当 run 去删，会把「摘标签」做成「删了显示它的一行字」而归属还在。
 */
export interface AtomMenuHit {
  /** 这枚露面住在哪一块（chip 的归属也写在这一块上） */
  blockId: string
  /** 行内原子自己的 id；chip 没有 */
  runId?: string
  /** 行内原子的种类（`ref`／`link`／`asset`，来自渲染层写下的 `data-atom-kind`） */
  kind?: string
  /** 指向的目标块（引用／行内标签／chip 都有） */
  to?: string
  /** 块级标签 chip 的标签 id（归属，没有 run） */
  tagId?: string
}


/**
 * 浮层要的「此刻在敲什么」。
 *
 * ⚠️ 抹掉这段字的偏移由编辑器自己算（投影坐标 ↔ plain 坐标的换算在 runs 层，
 *    事件层不需要认识）；`from`（触发字符的 plain 偏移）与 `blockId` 只服务
 *    「否决这一次出现」：Esc／点外关掉后字还留着，浮层用它认出「还是刚才那次」，
 *    继续打字不再弹（97 的 Esc 口径）。
 */
export interface TriggerQuery {
  ch: TriggerChar
  query: string
  blockId: string
  /** 触发字符在这块正文投影里的 plain 偏移（`##` 时指向第一个 `#`） */
  from: number
  /** 连续两个半角 `#` 切到的成员模式 */
  instanceOnly?: boolean
}

/**
 * 编辑器暴露给事件层的动作面。
 * ⚠️ 全是方法而不是状态：事件层不该知道 `doc`／`marks`／`sel` 长什么样。
 */
export interface EditorBridge {
  /** 容器元素（真编辑区）*/
  container: HTMLElement
  /**
   * **编辑区的事件监听面**（通常比 `container` 大一圈）。
   *
   * ⚠️ 与 `container` 分开是**实测逼出来的**：`#editor` 是 `width:100%` 的块级 div，
   *    高度只包住它的块；它下方那段文档尾缓冲属于 `#scroll` ⇒ 点那里时事件目标
   *    根本不是编辑器，`container` 上的 `click` 监听器**不会触发**
   *    （2026-10-20 探针复现：点 y=500..700 全部命中 `#scroll`）。
   *    所以监听面必须是**编辑器连同它的文档尾**这一整块，由装配层给出。
   */
  blankArea: HTMLElement
  /** 某个 DOM 节点属于哪个块 */
  blockOf: (node: Node | null) => string | null
  /** 起拖那一刻本编辑器当前生效的折叠快照（供侧槽新增摆放一次性复制来源状态） */
  dragFoldSnapshot?: () => FoldSnapshot | null
  /** 从 DOM 选区刷新模型选区 */
  syncSel: () => void
  /** 块标签方向键导航（→/←逐个选中与回正文、⌫ 摘标签）；true = 已接管，要 preventDefault */
  tagNavKey: (e: KeyboardEvent) => boolean
  /** 清掉块标签键盘选中态（输入/点按/组合/离开焦点时；可重入）；remember ⇒ 失焦暂存待页签切换捕获 */
  clearTagNav: (remember?: boolean) => void
  /** 真实窗口失焦：暂存标签/引用原子选中，等窗口重新激活再校验恢复 */
  stashTagNavForWindow: () => void
  /** 窗口重新激活：恢复暂存的标签/引用原子选中（不抢别的输入焦点，目标失效不复活） */
  restoreTagNavForWindow: () => void
  /** 焦点回到本编辑器正文：旧标签选中失焦快照不再作数 */
  forgetTagNavRemembered: () => void
  /** 清掉自动镜像单元素框选（点别行/失焦/首尾落点等离开当前框选时；幂等） */
  clearMirrorSelection: (remember?: boolean) => void
  /** 焦点回到本编辑器正文：旧镜像失焦快照不再作数 */
  forgetMirrorRemembers: () => void
  /** 真实窗口失焦：暂存蓝色元素框选，等窗口重新激活再校验恢复 */
  stashMirrorForWindow: () => void
  /** 窗口重新激活：恢复暂存的蓝色元素框选（不抢别的输入焦点，目标失效不复活） */
  restoreMirrorForWindow: () => void
  /** 光标当前落在哪个块（没有就是 null）。`focusout` 靠它判断「离开的是哪一行」 */
  caretBlock: () => string | null
  /**
   * **把跑到正文槽之外的插入点收回来**（见 `BlockEditor.reclaimCaret`）。
   *
   * @returns 真的收回了一次 ＝ 这次的输入/选中发生在「不该有光标的地方」，调用方要拦掉它
   */
  reclaimCaret: () => boolean
  /**
   * **删除键贴着原子的接管**（⌫／Delete）。`'back'` 判光标前一格、`'forward'` 判
   * 当前格；那一格是原子 ⇒ 摘那枚 run 并返回 `true`（调用方防默认，不放行给原生
   * 删除——不稳定光标位上原生删除会把整行可编辑根摘掉，见 `BlockEditor` 实现）。
   */
  deleteAdjacentAtom: (dir: 'back' | 'forward') => boolean
  /**
   * **⌫ 落在格式段出口的零宽锚里 ⇒ 删正文最后一格**（锚里的零宽空格不是正文）。
   *
   * 与 `deleteAdjacentAtom` 分开：那个判「模型里这一格是原子」，这个判「光标站在
   * 本编辑器插的站位件里」。事件层只负责在 `beforeinput` 这一刻问一句、接管时
   * `preventDefault`，删哪一格由编辑器按模型回答。
   */
  deleteOverCaretAnchor: () => boolean
  /**
   * **打字贴着原子的接管**（⌫/Delete 的对称面）：折叠光标贴着一枚原子时，
   * `insertText` 走模型路径插入（纯引用行没有可站文本节点，原生插入按不稳定位
   * 乱放）。非贴原子 ⇒ `false`，照常走原生。
   */
  insertTextAtCaret: (text: string) => boolean
  /**
   * **输入记号**：这一笔落下之前问一句——空格边界认引述／行样式，单字符
   * `-`／`*`／`_` 的第三笔认分割线。接管时把这一笔吃掉、把行换成对应骨架。
   *
   * 判据（哪段字算记号、每条记号的边界在哪）见 `view/editor/input-rules.ts`；
   * 这里只负责在**这一笔落下之前**把字符递过去。返回 `true` ＝ 接管了，
   * 调用方要 `preventDefault` —— 这一笔是记号的一部分，不进正文。
   *
   * @param data 这一笔 `beforeinput` 的文本
   */
  inputMarker: (data: string) => boolean
  /**
   * 输入法刚把字写完：中文标点（`》》`、`｝｝`）多半走组合提交，不经过 `inputMarker`，
   * 不在这里再问一次，中文用户打的写卡记号就永远不生效。
   */
  composedMarker: () => void
  /**
   * **编辑边界**：把这一行的正文当作一次改名提交（撞名则回滚并报给装配层）。
   * 只在「离开这一行」时调 —— 逐字符校验会打死输入法。
   */
  commitEdit: (id: string) => void
  /**
   * 收拢跨块文本选区，可插入 replacement runs；不传 replacement 表示删除。
   *
   * 返回光标应落到的块 id；`null` ＝ 当前不是一个跨块选区。
   * beforeinput 在原生编辑 DOM 之前调用，粘贴也可传入预先捕获的 Sel。
   */
  collapseSelection: (
    inputType?: string,
    opts?: { standalone?: boolean },
    replacement?: readonly Run[],
    selection?: Sel | null,
  ) => string | null
  /** `syncSel` 后的模型选区；异步粘贴调用方保留自己的快照。 */
  selectionSnapshot: () => Sel | null
  /** 组合候选取消或捕获选区失效时，重投影模型并恢复仍有效的模型选区。 */
  restoreSelection: (selection: Sel, restoreCaret?: boolean) => void
  /** 把某个块的 DOM 文本同步回模型；`reRender` 为 false 时不重渲染（组合期专用）*/
  syncFromDom: (id: string, reRender: boolean) => void
  /** 光标前是不是在敲一个触发词（`/`／`#`／`@`）——由装配层决定弹不弹浮层 */
  emitTrigger: (id: string) => void
  /** 触发词被消费掉之后从正文里抹掉（`#查询词`／`@查询词`／`/查询词`） */
  dropTrigger: (id: string) => void
  /** 插入一行纯文本（多行粘贴用）；`cut` 给出同块要替换的区间（区间选中粘贴） */
  insertPlainText: ClipboardOps['pasteAt']
  /** 剪贴板本质是一枚链接（多格式 HTML/uri-list）：落成 link 原子，地址显示才自动取标题 */
  pasteLinkAt: (target: PasteTarget, link: PasteLinkCandidate) => void
  /**
   * 标准 DOM 剪贴板只给纯 URL、而系统剪贴板还有浏览器私有的带标题链接格式时，
   * 装配层先补读一次（macOS Edge `titled-hyperlink` / `link-preview`）。
   * 读不到或不是带标题链接时回原候选；未接 ⇒ 返回 `null`，不做补读。
   */
  resolvePastedLink?: (link: PasteLinkCandidate) => Promise<PasteLinkCandidate> | null
  /**
   * **当前光标落点**（粘贴/选文件时先捕获它，入库回来按它插）。
   *
   * 为什么事件层不能自己读 `sel`：选区是模型状态，读数要走编辑器；
   * 而且 `paste` 发生在浏览器改 DOM 之前，此刻的 `sel` 才是用户按下那一刻的位置。
   */
  caretPoint: () => { blockId: string; offset: number } | null
  /** 粘贴落点：光标处 + 同块区间选中的替换范围（与 `caretPoint` 同时捕获，事件层不自己读选区） */
  pasteTarget: () => PasteTarget | null
  /** 路由选中的结构化候选（结构化 HTML／强信号 Markdown 共用 pasteParsed 落点）；false 表示拒绝，退回字面。 */
  pasteParsedBlocks?: (blocks: readonly ParsedBlock[], unsupported: string[], targetId: string) => boolean
  /**
   * 粘贴进来一份图片字节（v1 只取第一张）。
   *
   * `point` 由事件层**在入库之前**捕获：入库是异步的，按「入库回来时的光标」插
   * 会把图插到用户后来移到的地方。
   */
  onPasteImage: (
    files: File[],
    point: { blockId: string; offset: number } | null,
    opts?: { anchor?: { x: number; y: number } },
  ) => Promise<void>
  /**
   * 拖入文件：与粘贴同一条入库路，落点是鼠标所在行（松手前捕获，入库是异步的）。
   * `anchor`＝松手坐标（拷贝/链接选择器开在光标处）。
   */
  onDropFiles?: (
    files: File[],
    point: { blockId: string; offset: number } | null,
    opts?: { anchor?: { x: number; y: number } },
  ) => Promise<void>
  /** 当前光标的屏幕矩形（粘贴时选择器锚点）；量不到 ⇒ null */
  caretRect?: () => { x: number; y: number; width: number; height: number } | null
  /** 复制事件报告「复制了哪几块、那段文本是什么」（给同会话的「粘贴为…」用） */
  onCopy?: (ids: readonly string[], text: string) => void
  clipboardLibraryId?: () => string | null
  observeClipboard?: ClipboardObserver
  /** 标签引用落地：一段来自 paste 事件，一段来自拖拽落点，共用同一写入口 */
  pasteTag?: (payload: ClipboardTagPayload, targetIds: readonly string[]) => void
  /** 拖拽提示的标签名；未接退回 id */
  tagLabel?: (tagId: string) => string
  /**
   * 划选复制投影：选区含行内原子时，给出外部纯文本投影与原始 run 行切片。
   * `null` ＝ 没有有效选区或选区全是文字 ⇒ 调用方放行原生复制，行为零变化。
   */
  copySelectionText: () => { ids: string[]; text: string; lines: Run[][] } | null
  /** 划选 ⌘X：剪贴板已写入后从模型删掉选区（跨块/同块同一条删除口径，一笔可撤销） */
  deleteSelectionForCut: () => boolean
  /** 粘贴一份行内切片载荷：落光标／替换块内选区，或按块选区落成新块 */
  pasteInlineRuns: ClipboardOps['pasteInlineRuns']
  /**
   * 粘贴一份带引用味的载荷（`text/html` 注释里解析出来的）：剪切味＝移动到落点后，
   * 引用味＝落点处插引用原子。剪切味返回 `gone` 时由调用方用剪贴板正文降级。
   */
  pasteRefsAt: (
    target: PasteTarget,
    refs: ClipboardRefs,
  ) => 'moved' | 'pasted' | 'gone' | 'refused'
  /**
   * 块选区态的粘贴：没有光标，粘贴的东西作为新块落在选区后面。
   * 与 ⌘V 的命令路径（块选区态的键位命令）共用编辑器里同一份实现。
   */
  pasteIntoSelection: ClipboardOps['pasteIntoSelection']
  /** 剪切味的源块已都不在（粘贴端已按正文降级）：装配层给一句实话 */
  clipboardNotice?: (kind: 'move-source-gone') => void
  /** 拖入文件被拒（v1 不做拖拽入图）：装配层给一句明确文案 */
  onDropFilesRejected?: () => void
  /**
   * 拖拽落点：**视觉反馈（`.dragging`／`data-drop`）由编辑器自己画**，事件层只报坐标与判定。
   * 这样事件层不需要知道 CSS 类名，编辑器也不需要知道 DnD 事件的形状。
   */
  showDropTarget: (el: HTMLElement | null, zone: 'before' | 'after' | 'inside' | null) => void
  /**
   * 纯收掉落点反馈（行高亮与「空白＝末尾」的线都不剩）。
   *
   * 与 `showDropTarget(null)` 分开：那一格的语义是「落到空白处＝插到最后一个根的末尾」，
   * 是**承诺**；悬停被拒绝（落手必被守卫拒）时只能收、不能再许。
   */
  clearDropTarget: () => void
  /**
   * 这一行**前后的可见行**（拖拽的「同层 / 降层」判据读 depth）。
   *
   * 为什么不读 DOM 的 `nextElementSibling`：行是扁平的，但段（`.sec`）与虚拟化窗口会把
   * 「下一行」从 DOM 邻居里拆开；`rows()` 才是这一屏的真实次序。
   */
  rowNeighbors: (id: string) => {
    prev: { id: string; depth: number } | null
    next: { id: string; depth: number } | null
  }
  /** 这一块此刻挂着的行元素（落点改写到下一行时，高亮线画在**下一行**上） */
  rowEl: (id: string) => HTMLElement | null
  /** 这一屏的可见行（指针→行的唯一映射读它，不扫 DOM） */
  rows: () => readonly VisibleRow[]
  /** 按 id 取可见行（命中行索引 O(1)） */
  rowOf: (id: string) => VisibleRow | undefined
  /** 行让位期间指针命中谁；没有在让位 ⇒ null，按事件目标判 */
  dragHit?: (clientX: number, clientY: number) => RoomHit | null
  /** 开始拖某块或跨块文字选区覆盖的整组（编辑器负责加 `.drag-src`） */
  /** 从这一行起拖实际搬的那几块（最上层根，文档序） */
  dragRoots: (id: string, source: 'block' | 'text') => readonly string[]
  beginDrag: (id: string, source?: 'block' | 'text', origin?: { x: number; y: number; rowId?: string }) => void
  /**
   * 这个 id 能不能落到正文里。
   *
   * 判据只有一条：**它是这一份文档里的内容块**（段根不参与 —— 页／天／查询记录
   * 的先后是「真实日期序」或「视图序」，都不是可拖的兄弟序）。
   * 「不能拖进自己的子树」不在这里：那是**落点对目标**的判定，在 `dropMove` 里自带守卫。
   */
  acceptDrag: (id: string) => boolean
  /**
   * 这个回收站已删块此刻还能恢复吗（仍在树上且带删除标记）。
   * 与普通块拖拽分载荷判：已恢复／已清除的 id 不接，避免静默退化成普通移动。
   */
  acceptTrashDrag: (id: string) => boolean
  /**
   * 这个落点（对**这个被拖块**）会不会在落手时被守卫拒绝——悬停期的可落性预告。
   *
   * 为什么 accept 需要它：落手的拒绝是静默的，而提示与高亮已经画出来了；
   * 「提示说能落、松手没反应」必须消灭在悬停期。判据与落手同源（`dropRefused`），
   * 这里不另写第二份。目标在别的露面（镜像／查询）时也答「拒」——那支落手本来就不接。
   */
  dropRefused: (draggedId: string, targetId: string | null, zone: 'before' | 'after' | 'inside') => boolean
  /**
   * 这个**目标**块的类型容许有子块吗（`children !== 'none'`）。
   *
   * 用途只有一个：三区的「中间」在声明不许有子块的目标上（分割线／露面）没有落点，
   * 悬停期就要折算成「后面」，让提示、高亮与落手说同一件事。
   * ⚠️ 与「它此刻有没有子块」无关：空着的普通块照样能被拖成父块。
   */
  acceptsChildren: (id: string) => boolean
  /**
   * 松手：编辑器按落点改结构（含撤销记录与重渲染）。
   *
   * `asRef` ＝ 这一次是**引用式**拖拽（悬停时按着 ⌥）：落点是同一份，但写入不同——
   * 普通拖搬走块，引用式拖在原地插一枚指向被拖块的 `RefRun`。
   */
  dropDrag: (
    draggedId: string,
    targetId: string | null,
    zone: 'before' | 'after' | 'inside',
    asRef?: boolean,
  ) => void
  /** 回收站已删块落手：恢复并移动到落点（单笔事务／一次撤销） */
  dropTrashDrag: (draggedId: string, targetId: string | null, zone: 'before' | 'after' | 'inside') => void
  /** 目录行文档拖进正文的可落性（目标在这份 doc 里即可；插引用不查源子树） */
  acceptDocRef: (docRef: string, targetId: string | null, zone: 'before' | 'after' | 'inside') => boolean
  /** 目录行文档落手：在落点插一枚指向该文档的引用块，不搬动文档 */
  dropDocRef: (docRef: string, targetId: string | null, zone: 'before' | 'after' | 'inside') => void
  /** 结束拖拽（清掉预览）*/
  endDrag: () => void
  /** 当前是否处于组合期 */
  composing: () => boolean
  /** 记录组合序列（诊断用）*/
  noteComposition: (step: 'start' | 'update' | 'end') => void
  /** 组合期从预编辑串到终文并成一条撤销（一次 ⌘Z 直接回到组合前） */
  beginCompositionUndo: () => void
  finishCompositionUndo: (cancelled: boolean) => void
  /** 读某块此刻的 run 序列（组合开始时记快照用；纯读） */
  blockContent: (id: string) => Content
  /** 把某块的 run 序列写回（取消候选时收回预编辑串；**不重渲染**） */
  restoreBlockContent: (id: string, content: Content) => void
  /**
   * **点了一个「指向某块的露面」**——行内原子、行尾标签 chip、属性区的标签名，
   * 全是同一件事，所以只有一个入口。
   *
   * `ref.to` 是**目标块**（去哪；空串 ＝ 这枚不是块引用，例如图片／外链），
   * `ref.runId` 是这枚露面自己的 run id（有它才有「详情／删引用」可做；
   * chip 与属性区只有归属，没有 run）。
   * `mods` 带修饰键：左键默认打开，⌥ 看被指块的属性。
   *
   * ⚠️ 事件层只报「点到了谁」，不判「该不该导航」：目标可能刚被删掉，
   *    那要现查森林，而森林在装配层手里。
   */
  onRefClick: (ref: { to: string; date?: string; runId?: string }, el: HTMLElement, mods: RefClickMods) => void
  /**
   * **点了行尾引用数徽标**：不是「指向别处的露面」，是「关于这一块的计数」。
   * 事件层只报宿主 id 与锚点元素，展开什么由装配层决定。
   * ⚠️ 未接 ⇒ 什么都不做，不退化成落光标（缺入口要看得见地缺）。
   */
  onRefCountClick?: (hostId: string, el: HTMLElement, mods: RefClickMods) => void
  /**
   * **点实例的字段手柄**（脸槽 hover 换手后那一枚 chevron）：打开这条记录的字段卡。
   *
   * 与 `onRefClick` 分开：那是「去哪」，这是「就地改这条记录的字段」。
   * ⚠️ 未接 ⇒ 什么都不做，不退化成导航。
   */
  onRefFields?: (runId: string, el: HTMLElement) => void
  /**
   * **点块标签 chip 的三角**：打开宿主块在这枚标签下的字段卡。
   *
   * 两个 id 一起给：值属于宿主块，筛选属于这枚标签声明。
   * ⚠️ 未接 ⇒ 什么都不做，不退化成打开标签类。
   */
  onTagFields?: (hostId: string, tagId: string, el: HTMLElement) => void
  /**
   * **非引用的行内原子被点**（图片／将来的文件、外链）。
   *
   * 为什么与 `onRefClick` 分成两个入口而不是「to 传空串」：
   *   引用是「去哪」，行内原子是「看它自己」。合成一支之后，装配层只能靠
   *   「`to === ''` 就当图片」来分派 —— 每加一种行内原子就要在那一条分支里再猜一次，
   *   而猜错的表现是「点了没反应」或「点图片跳到一个空页」。
   *
   * `mods.altKey` ＝ 要详情而不是默认动作（图片默认是 lightbox）。
   * ⚠️ 未接 ⇒ 什么都不做（与 `refClick` 同一条口径：缺入口就让它看得见地缺）。
   */
  onAtomClick?: (atom: { runId: string; kind: string; hash?: string }, el: HTMLElement, mods: RefClickMods) => void
  onClozePick?: (blockId: string, cloze: string) => void
  /**
   * **⌥-click 命中被备注的文本**（淡标记是 Custom Highlight，没有元素可委托——
   * 命中判定走 `annoHitAt`，这里只收「点到了哪个块的哪枚锚」）。
   * ⌥ 语义同族：「⌥ 不是落点，只把这一处指着的东西展开一层」——
   * 引用的 ⌥ 是被指块的属性抽屉，备注的 ⌥ 是侧栏聚焦那一条备注。
   * ⚠️ 未接 ⇒ 什么都不做（缺入口看得见地缺，不退化成落光标）。
   */
  /** ⌥-click 命中判定：坐标 → 被备注的（块，锚）；没命中 ⇒ null（调用方照常落光标） */
  annoHitAt?: (x: number, y: number) => { blockId: string; annoId: string } | null
  /**
   * **右键落在被备注的文本上**：「对这一处做什么」的菜单（打开／侧栏／删除），
   * 与右键原子（`onAtomMenu`）同族。`rect` 是指针位置（菜单锚点）。
   * ⚠️ 未接 ⇒ 退回块菜单（不是没反应）——只少一个分流，不少一个菜单。
   */
  onAnnoMenu?: (hit: { blockId: string; annoId: string }, rect: DOMRect) => void
  /**
   * **右键一枚行内原子**：引用／行内标签／外链／图片／标签 chip 各自的菜单。
   *
   * `el` 是落点元素（浮层的锚点），`rect` 是右键那一刻的指针位置。
   * ⚠️ 未接 ⇒ 退回块菜单（不是「点了没反应」）：事件层只少一个分流，不少一个菜单。
   */
  onAtomMenu?: (hit: AtomMenuHit, el: HTMLElement, rect: DOMRect) => void
  /**
   * 打开块菜单（悬停把手/圆点或右键）。
   *
   * `appearanceHost` ＝ 这次右键落在一个**露面行**上（投影行的绑源块标，
   * 或镜像岛里的源那一行）：菜单开在**源**上，装配层会附「移除这次露面」——
   * 露面行自己的 chrome 已交给源（块标绑源），摘露面的出口就跟着走同一条路。
   *
   * `offset` ＝ 点击点的模型偏移（正文里点中部就落中部）：装配层据此落真光标，
   * 菜单里依光标的动作（插入原子／提及命中）才按真实落点算；量不到时缺席，
   * 由装配层回落块首——块标在行首左侧，归 0 与它的几何位置一致。
   */
  onBlockMenu: (blockId: string, rect: DOMRect, appearanceHost?: string, trigger?: Element, offset?: number) => void
  /**
   * **右键落在正文的文本选区上**（选区非空、且落点在选区里）。
   *
   * 与块菜单是**两个操作对象**：选区问「这段字变什么样」，块菜单问「这一块做什么」。
   * 同一个 `.blk` 里两者都存在，判据只有一个：**此刻有没有一段非空文本选区、
   * 右键是否落在其中**。没有选区 ⇒ 落到块菜单（现行行为不变）。
   *
   * ⚠️ 未接 ⇒ 退回块菜单，不是「点了没反应」：事件层少一个分流，不少一个菜单。
   */
  onTextSelMenu?: (blockId: string, rect: DOMRect) => void
  /**
   * **原子边缘 6px 带的点击吸附**：点击落在行内原子左右缝隙带时，把光标放到原子的
   * 模型边界上（左缘 ⇒ 原子前，右缘 ⇒ 原子后），返回是否吸附成功。
   * 为什么在编辑器里判：带内换算要用 `offsetIn`（DOM→模型偏移），只有它认识
   * 「原子占 1 格、锚占 0 格」的读法；原生放置救不了——CE=false 原子的左右缝隙
   * 没有文本几何，Chrome 会把点击吸到原子**另一侧**（真机实测：点左缘落 offset 1）。
   * 返回认领原子的 run id ⇒ 调用方 preventDefault（原生放置不再发生）、不走拖选
   * 起手、并豁免这枚原子紧随的 click 导航；null ⇒ 不在带内，照常走原生路径。
   */
  caretAtAtomEdge: (blockId: string, tx: HTMLElement, x: number, y: number) => string | null
  /**
   * **点击落在原子内部 ⇒ 收光标到最近的原子边**（显示名可选中后的补丁；判据见实现）。
   * 返回收到的原子 id；null ⇒ 点击不在原子盒里，照常走原生放置。
   */
  caretInsideAtom: (blockId: string, tx: HTMLElement, x: number, y: number) => string | null
  /**
   * **跨块拖选**：在 `.tx` 内按下 / 移动 / 松开。
   * 事件层只报坐标；「是否切成块选区」的判定在编辑器里（单块内仍是原生文本选择）。
   * 返回 true = 这次按下被块选区收尾接管（Shift+点击时块选区活着），事件层须
   * preventDefault 并压掉紧随的 click 导航；false = 照常走原生/pending。
   */
  beginMouseSelect: (blockId: string, clientX: number, clientY: number, shiftKey: boolean, blockIntent?: boolean) => boolean
  /** 原子边缘按下（光标已落在原子边）后记下拖选锚：拖动越阈值由 `updateMouseSelect` 延伸成文字选区 */
  armAtomEdgeTextDrag: (clientX: number, clientY: number) => void
  updateMouseSelect: (clientX: number, clientY: number) => boolean
  endMouseSelect: () => void
  /** 是否可以跳过 mouseup 的文本选区同步（块选区激活时） */
  hasBlockSelection: () => boolean
  /**
   * 左右箭头在正文行首/尾跨到相邻可见行（父行的导轨/折叠键会拦住原生光标）。
   * 返回是否接管：false 时这一键仍是原生的逐字符移动。
   */
  moveHorizontalCaret: (dir: -1 | 1) => boolean
  /** 选区作为动作目标（块选区 → 跨块文字覆盖的可见块）；没有选区返回空 */
  selectionTargetIds: () => string[]
  /**
   * **左键点块标**＝ 聚焦/zoom。
   * ⚠️ 与 `onBlockMenu` 分开：「左键聚焦、右键菜单」，
   *    把两者合成一个入口就永远只能实现其中一种。
   */
  focusBlock: (blockId: string) => void
  /**
   * **点在一行左侧/右侧的空白处**：不 navigation、不建块，只把光标落到这一行的首/尾。
   * 坐标对应的行由事件层按几何找；模型偏移由编辑器按块内容算。
   */
  placeCaretAtEdge: (blockId: string, edge: 'start' | 'end') => void
  /**
   * **双击行侧空白＝整块选中这一行**：与 Esc 选中当前块同一口径（只这一行，不含子树）。
   * `blockId` 是单击会把光标落进去的那一块（日期/定义行已由 `caretTargetOf` 重定向），
   * 事件层不另算一份「这一行能不能选」。
   */
  selectBlockRow: (blockId: string) => void
  /**
   * 打开一个块：`place` 已把 Shift／⌘/Ctrl 翻译好，事件层不再认识侧槽与 tab。
   * 省略 ⇒ 非中心落点什么都不做（与「缺入口就让它看得见地缺」同一条）。
   */
  openBlock?: (blockId: string, place: OpenAction) => void
  /** 点面包屑分隔符：展开前一块的直接子块（同级选择器；锚点取分隔符真实矩形） */
  crumbSiblings?: (parentId: string, nextId: string, anchor: DOMRect, trigger: HTMLElement) => void
  /**
   * **面包屑普通点击 ＝ 就地展开上下文**；`rowId` 是这一格所在的行。
   * 省略 ⇒ 事件层退回 `focusBlock`（不是所有编辑器都有「一栏可装载的根」）。
   */
  expandContext?: (ancestorId: string, rowId: string) => void
  /** 展开根行首的「收起上下文」：收掉这一层，露出下一层 */
  contextBack?: (rootId: string) => void
  /**
   * 折叠 / 展开某块（点三角）*/
  toggleCollapse: (blockId: string) => void
  toggleChildrenCollapse: (blockId: string) => void
  /**
   * **点＋ ⇒ 在段的某一边建/复用空块**（head＝第一个子块之前，tail＝末尾）。
   *
   * 渲染层在页/日记标题下的气口与段尾挂载区上方各放一颗可点的＋；
   * 空白本身不写文档（它同时是「点走、取消选择」，一个手势不能既放弃又写库）。
   * 返回是否接住（根不在本编辑器文档里 ⇒ false）。
   */
  insertAtSectionEdge: (rootId: string, edge: 'head' | 'tail') => boolean
  /** 点进空天格子（复盘/单日/回收站）：物化那天归装配层；`place` 已翻译好修饰键 */
  onShellActivate: (date: string, place: OpenAction, kind: ShellCol['kind']) => void
  /** 分段大纲的组头翻折叠（扣行重装是装载单位的知识，归装配层）；组键＝组页 id */
  /** `all`：点的是「全部折叠」，或按着 Alt 点组头 */
  onGroupActivate: (key: string, all: boolean) => void
  /** 普通勾选框（`checkbox` kind）：只翻 on/off；`propId` 防一行多个开关串台 */
  toggleCheck: (blockId: string, propId: string) => void
  /** 点普通 select 的 gutter 图标：右键开取值菜单 */
  pickGutterValue: (blockId: string, propId: string, anchor: DOMRect) => void
  /** 左键点普通 select 的 gutter 图标：先试点击自动化，未处理再开取值菜单 */
  clickGutterValue: (blockId: string, propId: string, anchor: DOMRect) => void
  /** 任何模型变化 */
  onChange: () => void
  /** 重挂载窗口后 */
  onMounted: () => void
  /** 焦点离开编辑岛之后补一次被推迟的结构重排（见 `reloadFromStore`） */
  flushPendingReload: () => void
  /** 排一次「补做」（200ms 后；按下/抬起的间隙里不重排） */
  armFlush: () => void
  /** 指针按下/抬起（按下期间不重排：重排会把 `click` 从按钮上弄丢，见绑定处） */
  setPointerDown: (down: boolean) => void
  /** 焦点进出本实例的主编辑区（行筛选按「编辑中不藏行」重画） */
  onFocusChanged: () => void
}


/**
 * 鼠标是否按在空分割线的占位提示上（`::after` 生成内容，内容 Range 量不到它）。
 * 返回命中的锚（调用方据此落光标/挡原生选择）；未命中返回 null。
 */
function dividerHintAt(tx: HTMLElement, x: number, y: number): HTMLElement | null {
  const hint = tx.querySelector<HTMLElement>(':scope > .tx-caret-anchor[data-divider-hint]')
  if (!hint) return null
  const r = hint.getBoundingClientRect()
  if (r.width === 0 || r.height === 0) return null
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? hint : null
}

/**
 * 装上所有编辑区事件。
 * @returns 卸载函数（测试与热重载用；`BlockEditor` 在 demo 里不卸载）
 */
export function bindEditorEvents(br: EditorBridge): () => void {
  let pasteBindingActive = true
  let compositionBase:
    | { kind: 'block'; id: string; content: Content }
    | { kind: 'span'; selection: Sel; target: PasteTarget | null }
    | { kind: 'span-committed' }
    | null = null
  const composingSpan = () => compositionBase?.kind === 'span' && br.composing()

  const c = br.container
  const off: (() => void)[] = []
  /**
   * **岛界**：本编辑器的容器若住在某个岛根里，那颗岛根就是「自己的地盘」；
   * 主编辑器（不在任何岛里）的地盘为 null。委托到容器上的事件若发生在
   * **别人的岛**里，一律不接——岛内事件归岛（里层编辑器绑了同一套处理器），
   * 外层再接一遍就是双投：两边各折一次、各开一次菜单，且外层的重排会把
   * 里层刚做的（视图私有的）状态冲掉。
   */
  const inForeignIsland = (ev: Event): boolean => foreignIsland(ev, c)
  const on = <K extends keyof HTMLElementEventMap>(
    target: HTMLElement | Document | Window,
    type: K | string,
    fn: (e: never) => void,
    opts?: AddEventListenerOptions & { /** 岛内事件也照常接（语义本来就是「岛里发生的事，离开时收尾」） */ foreignOk?: boolean },
  ): void => {
    /**
     * 只给**委托到容器**的处理器加岛界（document／window 级的全局机械——按下期间
     * 冻结重排、选区同步——对所有编辑器都要照常跑，不筛）。
     * 更外层的 `blankArea` 不在这里筛：那里既有外层 chrome（`.sec-mount` 的 ＋）
     * 也有行语义，得按语义在分支前让路（见下面的 click）。
     */
    const listener: EventListener =
      target === c && !opts?.foreignOk
        ? (ev: Event): void => {
            if (inForeignIsland(ev)) return
            fn(ev as never)
          }
        : (fn as EventListener)
    target.addEventListener(type, listener, opts)
    off.push(() => target.removeEventListener(type, listener, opts))
  }

  /**
   * **指针按下的这一小段时间里不重排 DOM**。
   *
   * 为什么：`click` 的生灭要求按下与抬起落在同一个节点上。若两次之间本视图重排一次
   * （很常见：点按钮时里层编辑器失焦 ⇒ 提交一次编辑 ⇒ 别的视图 `touch`），
   * 按钮会被搬到别处，Chrome 就**不派发 `click`** —— 用户看到的是「这颗按钮点了没反应」。
   * 实测：同一颗刷新按钮，真鼠标点击不触发、脚本 `.click()` 触发。
   * ⇒ 按下期间只记「该重排了」，抬起后再补（`flushPendingReload`）。
   */
  /**
   * 「按下期间不换 DOM」的指针接线（帮手见 `bindPressFreeze`）。
   */
  off.push(bindPressFreeze(() => br.setPointerDown(true), () => br.setPointerDown(false)))

  /**
   * **编辑岛的惰性面不吃外层编辑区的焦点**：按下落在岛内非控件区域（属性卡空白、
   * 标签背景、段头垫片）时，浏览器的默认聚焦会把焦点交给外层 contenteditable
   * 容器，编辑器随即按模型旧选区把光标投回正文（甚至叫出大标题下隐藏的根描述行，
   * 行高一变就是布局抖动）。压在默认上：岛内控件（输入框、按钮、嵌套编辑宿主、
   * 可拖件）照常拿焦点；其余区域的点击不改变焦点，也不延时补。
   *
   * 只压**不可划选的 chrome**（`user-select: none`）：可划选的岛内容（反链、查询结果、
   * 卡片正文、代码投影等）保持原生 mousedown，拖选复制不受影响；chrome 请用
   * `user-select: none` 声明自己的边界（仓库既有口径，属性管理档照此标）。
   */
  const ISLAND_CONTROL_SELECTOR =
    'input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), [tabindex], [draggable="true"], [data-drag-for]'
  const islandChromeAt = (target: Element, island: Element): boolean => {
    for (let el: Element | null = target; el && island.contains(el); el = el.parentElement) {
      const style = getComputedStyle(el)
      const select = (style.getPropertyValue('user-select') || style.getPropertyValue('-webkit-user-select')).trim()
      if (select === 'none') return true
      if (select === 'text' || select === 'all' || select === 'contain') return false
    }
    return false
  }
  on(
    c,
    'mousedown',
    (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = e.target
      if (!(target instanceof Element)) return
      const island = target.closest(`[${EDIT_ISLAND_ATTR}]`)
      if (!island || island === c.closest(`[${EDIT_ISLAND_ATTR}]`)) return
      const control = target.closest(ISLAND_CONTROL_SELECTOR)
      if (control && island.contains(control)) return
      if (!islandChromeAt(target, island)) return
      e.preventDefault()
    },
    { foreignOk: true },
  )

  /* ── 选区 ───────────────────────────────────────────── */
  on(document, 'selectionchange', () => {
    const s = document.getSelection()
    if (!c.contains(s?.anchorNode ?? null)) return
    if (composingSpan()) return
    // 岛（代码块／镜像）里的选区归岛自己：外层 `syncSel` 会把插入点「收回」到 `.tx`，
    // 而代码块的 `.tx` 是隐藏的 ⇒ 点进岛里打字一个字符都落不进去。
    const anchorEl = s?.anchorNode instanceof Element ? s.anchorNode : s?.anchorNode?.parentElement
    if (anchorEl?.closest(`[${EDIT_ISLAND_ATTR}]`)) return
    br.syncSel()
  })

  /* ── 方向键跨过光标锚 ────────────────────────────────
   * 锚里的零宽空格（`block-dom.ts`）是 Chrome 的可遍历字符：光标贴着它的一侧
   * （零宽空格之前向右、之后向左）按键，第一步只跨过那个看不见的字符——看上去
   * 就是按键没反应。这里接管这两种情形：按方向的意图直接吃两步（跨锚 ＋ 跨原子
   * ／跨出行），落点仍由原生逐字符移动给出（跨块、只读行这些语义归 Chrome，
   * 不自己算）。其余方向从锚出发本来就是干净的一步；Shift 扩选保持原生节奏。
   */
  on(c, 'keydown', (e: KeyboardEvent) => {
    if (br.tagNavKey(e)) {
      e.preventDefault()
      return
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    if (br.composing()) return
    if (br.moveHorizontalCaret(e.key === 'ArrowLeft' ? -1 : 1)) {
      e.preventDefault()
      return
    }
    const sel = document.getSelection()
    const n = sel?.anchorNode
    if (!sel || sel.type !== 'Caret' || !n || n.nodeType !== Node.TEXT_NODE) return
    if ((n as Text).nodeValue !== '\u200B') return
    if ((n.parentElement as HTMLElement | null)?.dataset?.caretAnchor !== '1') return
    // 贴着零宽空格内侧才接管：offset 0 向右、offset 1 向左。外侧那步原生本来就是
    // 干净的一步（直接跨原子或跨出行）
    const steppingOver = e.key === 'ArrowRight' ? sel.anchorOffset === 0 : sel.anchorOffset === 1
    if (!steppingOver) return
    e.preventDefault()
    const dir = e.key === 'ArrowRight' ? 'forward' : 'backward'
    sel.modify('move', dir, 'character')
    sel.modify('move', dir, 'character')
  })

  // 焦点离开编辑区时也要把选区同步一次：否则"最后一次点的地方"会丢
  on(c, 'beforeinput', (e: InputEvent) => {
    br.clearTagNav()
    if (!composingSpan()) br.syncSel()
    const selection = br.selectionSnapshot()
    if (!br.composing() && !e.isComposing && (e.inputType.startsWith('delete') || e.inputType.startsWith('insert'))) {
      if (selection && selection.aBlock !== selection.hBlock) {
        if (e.inputType.startsWith('delete')) {
          br.collapseSelection(e.inputType, {}, [], selection)
          e.preventDefault()
          return
        }
        if (isCommittedTextInput(e) && e.data !== null) {
          const id = br.collapseSelection(e.inputType, {}, textRuns(e.data), selection)
          if (id) br.emitTrigger(id)
          e.preventDefault()
          return
        }
        if (e.inputType.startsWith('insert')) {
          // Refused/protected spans must not let the browser mutate DOM ahead of the model.
          e.preventDefault()
          return
        }
      }
    }
    /**
     * ⚠️ **插入点不在可写正文槽里就不许输入**（`reclaimCaret` 的入口守卫）。
     *
     * 场景：行首按 `←` 会把插入点挤出 `.tx`（落到行容器 `.blk` 里），接着打字，字就
     * 变成挂在 `.blk` 上的裸节点 —— 渲染在块标左侧（看起来像「写在这一块前面」），
     * 而 `readRuns` 只读 `.tx` ⇒ 模型里没有，重渲染一过就消失。
     * 所以在这里先收回光标，再吞掉这一笔输入：宁可少打一个字，也不留看不见的脏数据。
     *
     * ⚠️ 组合期（IME）不碰：拦掉 `beforeinput` 会打断输入法，而组合期的中间态本来就
     *    不该按「一次插入」来判。组合结束后 `compositionend` 会走 `syncFromDom`，
     *    那时再收（`syncSel` → `reclaimCaret`）。
     */
    if (!br.composing() && br.reclaimCaret()) {
      e.preventDefault()
      return
    }
    /**
     * **删除键贴着原子 ⇒ 接管**（⌫／Delete）：那一格是原子就摘那枚 run，不放行。
     * 不稳定光标位上（「块尾是原子」的元素位）原生删除会把整行可编辑根摘掉而
     * 模型一字不动——接管之后稳定位与不稳定位同一个结果、同一档撤销。
     * 先 `syncSel` 再判：不稳定位经 `offsetIn` 映射回的模型偏移仍然正确。
     */
    if (
      !br.composing() &&
      (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') &&
      br.deleteAdjacentAtom(e.inputType === 'deleteContentBackward' ? 'back' : 'forward')
    ) {
      e.preventDefault()
      return
    }
    /**
     * **⌫ 落在本编辑器插的零宽锚里 ⇒ 删的是正文最后一格**：锚里的空格是站位件，
     * 原生删除会先吃掉它（用户按一次什么也没发生）。forward 删除不在此列——锚尾
     * 之后本来就是正文，原生删除的落点已经正确。
     */
    if (!br.composing() && e.inputType === 'deleteContentBackward' && br.deleteOverCaretAnchor()) {
      e.preventDefault()
      return
    }
    /**
     * **输入记号**：空格这一笔是引述／行样式记号的一部分（吃掉、换骨架）；
     * `-`／`*`／`_` 的第三笔是分割线记号的一部分（吃掉、换成分割线）。
     * 每条记号的边界为什么不同在 `view/editor/input-rules.ts`。
     *
     * ⚠️ `>` 后面跟别的字是正文（有人在笔记里写 markdown 语法），空格那一笔
     *    只有在整行恰好是记号时才被吃——判据在编辑器侧，这里只递字符。
     * ⚠️ 组合期不碰：拦掉 `beforeinput` 会打断输入法。
     */
    if (
      !br.composing() &&
      e.inputType === 'insertText' &&
      e.data != null &&
      (e.data.trim() === '' || e.data.length === 1) &&
      br.inputMarker(e.data)
    ) {
      e.preventDefault()
      return
    }
    /**
     * **打字贴着原子 ⇒ 接管**（删除接管的对称面）：`insertText` 每字符一发；
     * 组合期（IME）不碰——预编辑串仍走原生，`compositionend` 后的
     * `syncFromDom` 照常读回。
     */
    if (
      !br.composing() &&
      e.inputType === 'insertText' &&
      e.data != null &&
      br.insertTextAtCaret(e.data)
    ) {
      e.preventDefault()
      return
    }
  })
  on(c, 'mouseup', () => {
    // mouseup 后浏览器可能恢复一个非折叠 Range。块选区态由 `syncSel` 负责清掉它
    // （「块选区在场 ⇒ 没有光标」只有一个落点），这里不再各判一次。
    br.syncSel()
    br.onChange()
  })

  /* ── 跨块拖选：单块内仍是文本；拖过块边界才切块选区 ── */
  /**
   * **最近一次认领**（合同见 `click-claim.ts`）：mousedown 已接管的手势记下目标 id，
   * 紧随的 click 命中同一 id 就豁免导航（收尾不是打开）。未被接管的 mousedown 先清掉。
   */
  const atomEdgeClaim = createClickClaim()
  const blockExtendClaim = createClickClaim()
  on(c, 'mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return
    // 点到本编辑器自己的行（非别家编辑岛）＝ 换行/离开旧框选；镜像岛内的点击归岛捕获处理
    br.clearMirrorSelection()
    br.clearTagNav()
    const target = e.target as HTMLElement
    const tx = target.closest<HTMLElement>('.tx')
    if (!tx || tx.closest('[data-readonly]')) return
    const blk = tx.closest<HTMLElement>('[data-block-id]')
    if (!blk?.dataset.blockId) return
    /**
     * **只在真的点到原子时才走吸附**：`caretAtAtomEdge`／`caretInsideAtom` 的
     * 判定带按几何距离算，而原子后面紧跟正文时，那段文字的起点天然落进几像素带内。
     * 按几何接管会把「点正文／从正文拖选」吞成「点原子」——光标粘在引用边，
     * 后面的字选不中。事件目标是不是原子，是这里唯一可靠的判据：
     *   · 目标在原子盒内（左右边缘／显示名）⇒ 吸附，原生放置会站进不可编辑区；
     *   · 目标是正文（`.tx` 或其文本）⇒ 完全交给原生选择，不按距离抢。
     */
    if (target.closest('[data-atom-id]')) {
      /**
       * **原子边缘吸附先于一切**：吸附成功 ⇒ 光标已放好，原生放置（会吸到原子
       * 另一侧）必须挡掉；同时把这一格记成拖选锚——原子在行尾时那是唯一的
       * 「块文本最后」位置，拖离它必须能往回选中正文，不能因为 preventDefault 丢掉。
       */
      const claimed = br.caretAtAtomEdge(blk.dataset.blockId, tx, e.clientX, e.clientY)
      if (claimed) {
        e.preventDefault()
        atomEdgeClaim.set(claimed)
        br.armAtomEdgeTextDrag(e.clientX, e.clientY)
        return
      }
      /**
       * 原子内部的点击：光标收到最近的原子边（原生放置会站进不可编辑的显示名里，打字从此丢）。
       * **拖选也必须从这里能起来**：一行只有一枚引用时，原子就是这一行唯一的起选位；
       * 原生选区起不进 `contenteditable=false` 的盒子，所以只走块选区（位移阈值在
       * `updateMouseSelect` 里判）。单击不动 ⇒ 不起块选区，光标仍在原子边。
       */
      const inside = br.caretInsideAtom(blk.dataset.blockId, tx, e.clientX, e.clientY)
      if (inside) {
        e.preventDefault()
        atomEdgeClaim.clear()
        blockExtendClaim.clear()
        // Shift+点击且块选区活着 ⇒ 收尾延伸接管（认领压掉紧随的 click 开原子）
        if (br.beginMouseSelect(blk.dataset.blockId, e.clientX, e.clientY, e.shiftKey, true)) {
          blockExtendClaim.set(blk.dataset.blockId)
        }
        return
      }
    }
    atomEdgeClaim.clear()
    blockExtendClaim.clear()
    // 空分割线提示格的按下交给后面的分割线支处理：这里先起文本拖选，
    // 拖一下就会变成整块选区、落光标也留不住。
    if (dividerHintAt(tx, e.clientX, e.clientY)) return
    // Shift+点击且块选区活着 ⇒ 收尾延伸接管：原生文本延伸不发生，click 只剩收尾不导航
    if (br.beginMouseSelect(blk.dataset.blockId, e.clientX, e.clientY, e.shiftKey)) {
      e.preventDefault()
      blockExtendClaim.set(blk.dataset.blockId)
      return
    }
  })
  const endMouseSelect = (): void => {
    document.removeEventListener('mousemove', moveMouseSelect)
    br.endMouseSelect()
  }
  const moveMouseSelect = (e: MouseEvent): void => {
    if ((e.buttons & 1) === 0) return endMouseSelect()
    if (br.updateMouseSelect(e.clientX, e.clientY)) e.preventDefault()
  }
  // Shift 续选薄片会吞掉 mousedown 冒泡。只在按下期间监听，避免空闲移动逐编辑器执行收尾。
  on(document, 'mousedown', (e: MouseEvent) => {
    if (e.button === 0) document.addEventListener('mousemove', moveMouseSelect)
  }, { capture: true })
  off.push(() => document.removeEventListener('mousemove', moveMouseSelect))
  on(document, 'mouseup', endMouseSelect)
  on(window, 'pointercancel', endMouseSelect, { capture: true })
  on(window, 'dragend', endMouseSelect, { capture: true })
  on(c, 'keyup', (e: KeyboardEvent) => {
    br.syncSel()
    void e // 按键命中追踪在 dispatch 层，这里只需要"松手后同步"
    br.onChange()
  })
  /**
   * 只认发在 window 本身的失焦/回归（真实窗口切换）；不能带 capture，否则会截到
   * 页内元素（页签/按钮）的 blur/focus，把正在暂存的镜像框选提前清掉。
   */
  const onWindow = (type: 'blur' | 'focus', fn: () => void): void => {
    const listener = (e: Event): void => {
      if (e.target === window) fn()
    }
    window.addEventListener(type, listener)
    off.push(() => window.removeEventListener(type, listener))
  }
  onWindow('blur', () => {
    br.stashMirrorForWindow()
    br.stashTagNavForWindow()
    endMouseSelect()
  })
  onWindow('focus', () => {
    br.restoreMirrorForWindow()
    br.restoreTagNavForWindow()
  })
  on(c, 'blur', () => {
    br.clearMirrorSelection(true)
  })
  on(c, 'focus', () => {
    // 窗口重新激活时浏览器先把焦点还给容器；这里再试一次兜住不发 window focus 的平台
    br.restoreMirrorForWindow()
    br.restoreTagNavForWindow()
    br.forgetMirrorRemembers()
    br.forgetTagNavRemembered()
    br.syncSel()
    br.onChange()
    br.onFocusChanged()
  })
  /**
   * **失焦 ＝ 编辑边界**：离开一行时把它的正文当作一次改名提交。
   *
   * ⚠️ 判据不是「有没有 focusout」：整片编辑区共用**一个**焦点，块与块之间移动也会走这里
   *    （`focusout` 的 target 是容器本身，看不出离开的是哪一行）。
   *    所以判据是「离开的块 id 变了没有」——移动到同一块内（或 relatedTarget 仍在本块）
   *    不算离开，否则在块中间点一下就把编辑提前结了。
   */
  on(c, 'focusout', (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node) || !c.contains(e.relatedTarget)) br.clearTagNav(true)
    const from = br.caretBlock()
    if (!from) return
    const to = e.relatedTarget instanceof Node ? br.blockOf(e.relatedTarget) : null
    if (to === from) return
    br.commitEdit(from)
  })

  /**
   * **焦点离开编辑岛之后补上被推迟的结构重排**。
   *
   * 嵌在本视图里的挂载区／查询视图也是编辑器；它们拿着焦点时本视图不做全量重排
   * （搬 DOM 会把它们的光标扔掉，见 `BlockEditor.reloadFromStore`）。等焦点真的离开，
   * 那些推迟的重排在这里一次补上——否则「在挂载区里删掉一行」之后正文会停在旧形状。
   */
  on(
    c,
    'focusout',
    () => {
      // ⚠️ 排到 `armFlush`（200ms）而不是 `setTimeout(…, 0)`：焦点变化常常发生在**按下**那一瞬，
      //    0 毫秒就补一次重排会把正在被按的按钮换掉 ⇒ `click` 不派发（实测）。
      br.onFocusChanged()
      br.armFlush()
    },
    // ⚠️ **不加岛界**：这条的语义就是「岛里发生的事，焦点离开时收尾」——
    //    岛内编辑期间本视图欠下的结构重排，靠它补上（漏接 ⇒ 正文停在旧形状）。
    { foreignOk: true },
  )

  /**
   * 组合期撤销分组的统一收口：终文可能随 `compositionend` 落地，也可能随一笔
   * 已提交的 `input` 落地（没有 compositionend 的输入法）。重复收口是空操作；
   * 取消候选丢弃分组——预编辑串已回滚，不该在撤销栈里留一步空操作。
   */
  let imeUndoOpen = false
  const finishCompositionUndo = (cancelled = false) => {
    if (!imeUndoOpen) return
    imeUndoOpen = false
    br.finishCompositionUndo(cancelled)
  }
  const commitSpanComposition = (span: Extract<NonNullable<typeof compositionBase>, { kind: 'span' }>, data: string | null): string | null => {
    const stillCurrent = samePasteTarget(span.target, br.pasteTarget())
    const id = data && stillCurrent
      ? br.collapseSelection('insertFromComposition', {}, textRuns(data), span.selection)
      : null
    if (!id) br.restoreSelection(span.selection, stillCurrent)
    return id
  }
  /* ── 输入与组合（**不打断 IME**）────────────────────── */
  on(c, 'input', (e: InputEvent) => {
    /**
     * ⚠️ **「已提交的文本输入」本身就是组合结束的信号**，不能只等 `compositionend`。
     *
     * 判据：`isComposing === false` 且 `inputType ∈ {insertText, insertReplacementText,
     * insertFromComposition}`。外接键盘、部分输入法的 `compositionend` 会缺失；漏掉它
     * `composing` 就永久为真 —— 而组合期现在**挡着所有换 DOM 的路径**，卡住的代价比之前大得多
     * （正文会一直停在旧形状）。所以恢复信号必须在这里。
     */
    const wasComposing = br.composing()
    const spanComposition = compositionBase?.kind === 'span' ? compositionBase : null
    if (isCommittedTextInput(e) && wasComposing) br.noteComposition('end')
    if (spanComposition && wasComposing && isCommittedTextInput(e)) {
      compositionBase = { kind: 'span-committed' }
      const id = commitSpanComposition(spanComposition, e.data)
      finishCompositionUndo(!id)
      if (id) {
        br.emitTrigger(id)
        br.composedMarker()
      }
      return
    }
    /**
     * ⚠️ **先收跨块选区**：浏览器会把整段内容删掉，但模型里那些块一块都没少
     *    ⇒ 不收的话重渲染时它们又全回来了（看起来像「删除没生效」）。
     * 收拢之后光标落在拼接块里，下面照常同步这一块的文本。
     */
    // Preedit DOM is transient. The compositionend/committed-input path replaces
    // the captured model range once; collapsing here would delete it with no text.
    if (spanComposition && wasComposing) return
    const collapsed = br.collapseSelection(e.inputType)
    if (collapsed) {
      if (wasComposing && isCommittedTextInput(e)) finishCompositionUndo()
      if (!br.composing()) br.emitTrigger(collapsed)
      return
    }
    /**
     * **先信模型光标，DOM 选区只作旁证**：Chrome 在 `input` 派发的那一刻，
     * `getSelection().anchorNode` 可能报成**另一个块**的 `#text`（offset 0，实测）。
     * 照 DOM 选区写会把那一块的正文顺手改一遍（它的 run 序列被重建成别的东西）；
     * 模型光标由 `selectionchange`/`beforeinput` 先行同步，比这一刻的 DOM 更可信。
     */
    const id = br.caretBlock() ?? br.blockOf(document.getSelection()?.anchorNode ?? null)
    if (!id) return
    br.syncSel()
    // 组合期不重渲染（否则打断输入法）；合成结束时会补渲染
    br.syncFromDom(id, !br.composing())
    if (wasComposing && isCommittedTextInput(e)) {
      finishCompositionUndo()
      br.composedMarker()
    }
    if (!br.composing()) br.emitTrigger(id)
  })

  /**
   * **取消候选（Esc 语义）后要把预编辑串收回。**
   *
   * 为什么不能指望浏览器：组合期我们**把预编辑串同步进了模型**（DOM 是模型的投影，不投影
   * 就会「打拼音时正文不动」）。Chromium 在取消候选时会把 DOM 里的预编辑串撤掉，模型跟着
   * 被下一笔 `syncFromDom` 改正——但这条依赖**浏览器一定会撤**。实测里本机 Chromium 确实会撤，
   * 所以这条回滚现在是「第二道保险」，不是主路径。
   *
   * 判据：`compositionstart` 记下那一刻这一块的 run 序列；空 `compositionend`（`data === ''`）
   * 时如果模型还带着预编辑串，就整块写回快照。
   * ⚠️ 只在**空 data** 时回滚：有 data ＝ 用户选了词，那是正常提交，回滚会吃掉他的字。
   * ⚠️ 不重渲染（`renderBlock`）——组合刚结束，换 DOM 仍可能撞上浏览器的收尾；只改模型，
   *    外观交给紧随其后的那次 `syncFromDom(id, true)`。
   */
  on(c, 'compositionstart', () => {
    // 同一次组合的重复 start 不能从预编辑 DOM 重取选区，也不能把后来插入的行纳入替换范围。
    if (composingSpan()) return br.noteComposition('start')
    br.clearTagNav()
    br.syncSel()
    const selection = br.selectionSnapshot()
    // 空内容上有的输入法会连发两次 compositionstart（实测）：分组只开一次
    if (!imeUndoOpen) {
      br.beginCompositionUndo()
      imeUndoOpen = true
    }
    br.noteComposition('start')
    const id = br.blockOf(document.getSelection()?.anchorNode ?? null)
    compositionBase = selection && selection.aBlock !== selection.hBlock
      ? { kind: 'span', selection, target: br.pasteTarget() }
      : id ? { kind: 'block', id, content: br.blockContent(id) } : null
    br.onChange()
  })
  on(c, 'compositionupdate', () => br.noteComposition('update'))
  on(c, 'compositionend', (e: CompositionEvent) => {
    br.noteComposition('end')
    if (compositionBase?.kind === 'span-committed') {
      compositionBase = null
      br.onChange()
      return
    }
    const span = compositionBase?.kind === 'span' ? compositionBase : null
    if (span) {
      compositionBase = null
      const id = commitSpanComposition(span, e.data)
      br.onChange()
      finishCompositionUndo(!id)
      if (id) {
        br.emitTrigger(id)
        br.composedMarker()
      }
      return
    }
    const id = br.blockOf(document.getSelection()?.anchorNode ?? null)
    /**
     * 取消候选：`data === ''` ⇒ 用户没选词，正文必须回到组合前。
     * ⚠️ 判据用 `compositionBase.id === id`：光标换过块就不能拿旧块的内容往回写。
     */
    const cancelled = compositionBase?.kind === 'block' && e.data === '' && id !== null && compositionBase.id === id
    if (cancelled && compositionBase?.kind === 'block' && id) br.restoreBlockContent(id, compositionBase.content)
    compositionBase = null
    if (id) {
      br.syncSel()
      br.syncFromDom(id, true)
      br.emitTrigger(id)
    }
    br.onChange()
    finishCompositionUndo(cancelled)
    if (!cancelled) br.composedMarker()
  })

  /**
   * **复制的正文味 + 行内载荷 + 会话账**。
   *
   * 划选若含行内原子，原生选区会把 `user-select:none` 的原子整格吞掉 ⇒ 用模型投影
   * 覆盖 `text/plain`（引用出现解析目标名），并把原始 run 行切片写进 `text/html`
   * 注释载荷（本应用贴回时保类型/目标身份/顺序与混排；外部应用只看到正文）。
   * 普通纯文字选区不动剪贴板；选中合成零宽光标锚时同样走模型投影，避免站位字符进剪贴板。
   *
   * 会话账仍要记：它不是自定义 MIME（Chromium 在 copy 事件里写自定义类型读不回，
   * 2026-10-30 实测），而是「块 id + 这次贴出去的字」；粘贴为… 读回文本对得上才用，
   * 对不上（用户在别处复制过）就退回纯文本并说一句实话。块上 ⌘C 的引用味由命令
   * 路径另写 HTML 载荷，与这里无关。
   */
  const writeSelectionClipboard = (e: ClipboardEvent, picked: { ids: string[]; text: string; lines: Run[][] }): boolean => {
    if (!e.clipboardData) return false
    e.clipboardData.setData('text/plain', picked.text)
    e.clipboardData.setData('text/html', buildCopyHtml(picked.text, { kind: 'inline', lines: picked.lines }, br.clipboardLibraryId?.() ?? null))
    e.preventDefault()
    return true
  }

  on(c, 'copy', (e: Event) => {
    const ce = e as ClipboardEvent
    const picked = br.copySelectionText()
    if (picked && writeSelectionClipboard(ce, picked)) {
      br.onCopy?.(picked.ids, picked.text)
      return
    }
    const sel = document.getSelection()
    const id = br.blockOf(sel?.anchorNode ?? null) ?? br.caretBlock()
    if (!id) return
    br.onCopy?.([id], sel?.toString() ?? '')
  })

  on(c, 'cut', (e: Event) => {
    const ce = e as ClipboardEvent
    const picked = br.copySelectionText()
    if (!picked || !writeSelectionClipboard(ce, picked)) return
    // preventDefault 已挡掉原生删 DOM；内容改由模型切片删除，撤销才回得到原 run
    if (br.deleteSelectionForCut()) br.onCopy?.(picked.ids, picked.text)
  })

  /* ── 粘贴（多行 = 多块，**绝不把换行塞进一个块**）── */
  /** 输入框/代码岛里的 ⌘V 是文本粘贴，标签载荷不劫持它们 */
  const tagPasteInTextTarget = (e: ClipboardEvent): boolean =>
    e.composedPath().some(
      (n) => n instanceof HTMLElement && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.hasAttribute(EDIT_ISLAND_ATTR)),
    )

  on(c, 'paste', (e: ClipboardEvent) => {
    /**
     * 标签引用先分流：它是「把这枚标签挂到块上」，不是往正文里贴一段字。
     * 目标集与所有块命令同一份判据（块选区 → 跨块文字覆盖）→ 都没有才落到光标块。
     */
    const rawHtml = e.clipboardData?.getData('text/html') ?? ''
    const text = e.clipboardData?.getData('text/plain') ?? ''
    const payload = readClipboardPayload(rawHtml, br.clipboardLibraryId?.() ?? null)
    br.observeClipboard?.(text, rawHtml, payload)
    const html = payload !== 'literal' && payload?.kind === 'text' ? '' : rawHtml
    if (payload !== 'literal' && payload?.kind === 'tag') {
      if (tagPasteInTextTarget(e)) return
      e.preventDefault()
      br.syncSel()
      const selected = br.selectionTargetIds()
      const ids = selected.length > 0 ? selected : (() => {
        const t = br.pasteTarget()
        return t ? [t.blockId] : []
      })()
      br.pasteTag?.(payload, ids)
      return
    }
    e.preventDefault()
    /**
     * **先看剪贴板里有没有文件**：截图与文件粘贴走同一条路（图片／PDF／EPUB 都由
     * 入库那唯一一处按字节判类型）。图片只住在 `clipboardData.items`（`getData` 只给文本）。
     *
     * 三条口径：
     *   ① 一次粘贴里的**每一份文件**都报上去（部分失败各给各的提示）；
     *   ② 落点**先捕获**（`br.caretPoint()`）：入库是异步的，插的时候光标可能已经动了；
     *   ③ 没有文件就继续走文本 —— 剪贴板里常常同时有图与文本（复制网页内容），
     *      这时用户按的是「粘贴文字」的直觉。
     */
    const files = clipboardAssetFiles(e.clipboardData)
    if (files.length > 0) {
      const point = br.caretPoint()
      const rect = br.caretRect?.()
      const anchor = rect ? { x: rect.x, y: rect.y + rect.height } : undefined
      /**
       * 事件层只报「有这几份字节、落在哪」，入库与落点是装配层的事。
       * ⚠️ 一次粘贴里的**每一张**都要报上去：只取第一张会让其余静默消失
       *    （用户看不到报错，只看到「少了几张」）。
       */
      void br.onPasteImage(files, point, { anchor })
      return
    }
    const uriList = e.clipboardData?.getData('text/uri-list') ?? ''
    /**
     * 划选行内切片（标签/引用/混排）：内部粘贴保留 run 身份；外部只看到
     * text/plain 投影，损坏或缺失载荷照旧落到下面的路由/纯文本降级。
     */
    if (payload === 'literal' || payload?.kind === 'inline') {
      br.syncSel()
      if (br.hasBlockSelection()) {
        if (payload === 'literal') br.pasteIntoSelection(null, text, '', { force: 'literal' })
        else br.pasteIntoSelection(null, text, html)
        return
      }
      const target = br.pasteTarget()
      if (!target) return
      if (payload === 'literal') br.pasteInlineRuns(target, literalClipboardLines(text, payload), payload)
      else br.pasteInlineRuns(target, payload.lines)
      return
    }
    /**
     * 先认引用味（text/html 尾部的载荷注释）：本应用复制的块带身份来——
     * 剪切味贴成移动、引用味贴成引用；外部应用复制的没有注释，落回下面的结构/纯文本。
     */
    if (isBlocksPayload(payload)) {
      const refs = payload
      br.syncSel()
      if (br.hasBlockSelection()) {
        if (br.pasteIntoSelection(refs, text, html) === 'gone') br.clipboardNotice?.('move-source-gone')
        return
      }
      const target = br.pasteTarget()
      if (!target) return
      if (br.pasteRefsAt(target, refs) === 'gone' && refs.move) {
        const lines = literalClipboardLines(text, 'move-source-gone')
        if (lines.length && br.pasteInlineRuns(target, lines) === 'pasted') br.clipboardNotice?.('move-source-gone')
      }
      return
    }
    br.syncSel()
    /**
     * 落点在同步选区后先捕获（和贴图同一条纪律），再决定这段剪贴板走哪条路径。
     * 结构化 HTML 自报层级，不需要从纯文本猜；没有自报结构就逐行拆块。
     */
    const target = br.pasteTarget()
    if (!target) return
    /**
     * 「复制块正文」的 Markdown 源载荷：`text/plain` 已是纯文本，别让它那份行 div
     * 先被结构化 HTML 候选截走——源在注释里，按强信号 Markdown 结构化贴回。
     */
    if (payload?.kind === 'blocks-md') {
      const candMd = clipboardCandidates({ refs: null, text: payload.md, html: '' }, 'markdown')
      if (candMd.markdown && br.pasteParsedBlocks?.(candMd.markdown.blocks, candMd.markdown.unsupported, target.blockId)) return
    }
    // 路由与块选区态共用一份候选表（clipboard-route）：结构化 HTML ＞ 单链接剪贴板 ＞ 强信号 Markdown ＞ 行内 ＞ 字面
    const plainText = clipboardTextFallback(text, uriList)
    const cand = clipboardCandidates({ refs: null, text: plainText, html, uriList })
    if (cand.structured && br.pasteParsedBlocks?.(cand.structured.blocks, cand.structured.unsupported, target.blockId)) return
    if (cand.link) {
      const link = cand.link
      const resolved = link.autoTitle ? (br.resolvePastedLink?.(link) ?? null) : null
      if (resolved) {
        const pasteResolved = (next: PasteLinkCandidate): void => {
          if (!pasteBindingActive) return
          br.pasteLinkAt(target, next)
        }
        void resolved.then(
          pasteResolved,
          () => pasteResolved(link),
        )
        return
      }
      br.pasteLinkAt(target, link)
      return
    }
    if (cand.markdown && br.pasteParsedBlocks?.(cand.markdown.blocks, cand.markdown.unsupported, target.blockId)) return
    if (cand.grid && br.pasteParsedBlocks?.(cand.grid.blocks, cand.grid.unsupported, target.blockId)) return
    if (!plainText) return
    br.insertPlainText(target.blockId, target.offset, plainText, target.cut, { inlineMarkdown: cand.inline, outline: cand.outline })
  })

  /* ── 拖入文件：与粘贴同一条入库路；**必须拦住原生注入** ── */
  /**
   * contenteditable 会把拖进来的 `<img>` 直接塞进 DOM，而它没有 `data-atom-id`
   * —— `readRuns` 读不到，重渲染就消失；同时「拖进来一张图」看起来像成功了。
   * ⇒ 对 `Files` 一律 `preventDefault`，文件交给装配层走 `insertAssetBlobs`
   * （与粘贴同一条校验→入库→插 run 的路）；没接这条路的编辑器才退回「暂不支持」文案。
   * 落点在下面 `rowAtY` 定义处捕获（松手那一刻的鼠标行），见 `dropPointOf`。
   */
  const filesOnly = (e: DragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')

  /** 指针 → 可见行的唯一入口；DOM 只提供几何，身份/可写性读模型。 */
  const rowHost = {
    rows: () => br.rows(),
    rowOf: (id: string) => br.rowOf(id),
    rowEl: (id: string) => br.rowEl(id),
  }
  const rowAtY = (y: number) => rowHitByY(rowHost, y)
  const rowOfId = (id: string) => rowHitById(rowHost, id)

  /**
   * **拖放落点**：鼠标所在行（与点字的行定位同一份 `rowHitByY`），行内偏移取
   * `offsetAtPoint`；命中不到行、或命中只读行时退回当前光标（`caretPoint`）。
   * 落点先捕获再交装配层——入库是异步的，回来时鼠标早已松开。
   */
  const dropPointOf = (e: DragEvent): { blockId: string; offset: number } | null => {
    const hit = rowAtY(e.clientY)
    if (!hit) return br.caretPoint()
    const tx = rowTxEl(hit.el)
    if (!tx || !tx.isContentEditable || tx.closest('[data-readonly]')) return br.caretPoint()
    return { blockId: hit.id, offset: offsetAtPoint(tx, e.clientX, e.clientY) ?? 0 }
  }
  /**
   * **文件拖拽的落点高亮**：与松手落点同一份 `dropPointOf` 判据——虚线框住的正是
   * 松手后会落到的那一行（只读行退光标行，与落点一致，不另画一幅图）。量不到行
   * （虚拟化外）就只收不许：`clearDropTarget` 不留「末尾」的假承诺。
   * dragover 在此注册（在 `dropPointOf` 定义之后），与 drop 共用落点函数。
   */
  on(c, 'dragover', (e: DragEvent) => {
    if (!filesOnly(e)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = br.onDropFiles ? 'copy' : 'none'
    if (!br.onDropFiles) return
    const point = dropPointOf(e)
    const el = point ? br.rowEl(point.blockId) : null
    if (el) br.showDropTarget(el, 'inside')
    else br.clearDropTarget()
  })
  on(c, 'dragleave', (e: DragEvent) => {
    if (!filesOnly(e)) return
    if (e.relatedTarget instanceof Node && c.contains(e.relatedTarget)) return
    br.clearDropTarget()
  })
  on(c, 'drop', (e: DragEvent) => {
    if (!filesOnly(e)) return
    e.preventDefault()
    e.stopPropagation()
    br.clearDropTarget()
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length === 0) return
    if (br.onDropFiles) {
      void br.onDropFiles(files, dropPointOf(e), { anchor: { x: e.clientX, y: e.clientY } })
      return
    }
    br.onDropFilesRejected?.()
  })

  /**
   * **行外空白按下**：光标当场落到纵向对应行（与点字同节奏），不等 click 松开。
   * 行内的 gutter 空白由容器 mousedown 支处理；这里只接 `.blk` 之外的那条空带。
   */
  on(br.blankArea, 'mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return
    const path = e.composedPath()
    if (!path.some((n) => n instanceof HTMLElement && n.classList.contains('blk'))) br.clearMirrorSelection()
    /**
     * 只接**空白**：面包屑、按钮、链接、原子都是别的控件的可点面，按下不能被
     * 「落到纵向对应行」吞掉（否则点面包屑会先把光标挪到别的行，再导航）。
     */
    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea, .marker, .grip, .atom, [data-ref-to]')) return
    if (path.some((n) => n instanceof HTMLElement && n.closest?.('.tx'))) return
    if (path.some((n) => n instanceof HTMLElement && n.classList.contains('blk'))) return
    const nestedRoot = path.find(
      (n): n is HTMLElement =>
        n instanceof HTMLElement && (n.classList.contains('mount') || n.classList.contains('queryview')),
    )
    if (nestedRoot && !nestedRoot.contains(br.container)) return
    const hit = rowAtY(e.clientY)
    if (!hit) return
    const plan = caretTargetOf(rowHost, hit)
    if (plan.kind === 'focus') return
    /**
     * **双击 = 对「单击会把光标落进去的那一块」按 Esc**：整块选中这一行。
     * 判据复用 `caretTargetOf`，不另立一份「这一行能不能选」——日期/定义行的
     * 单击本来就重定向到首个内容块，双击选中的也是它（同一片空白、同一落点）。
     */
    if (e.detail === 2) {
      br.selectBlockRow(plan.id)
      e.preventDefault()
      return
    }
    const target = rowOfId(plan.id)
    if (!target) return
    const tx = rowTxEl(target.el)
    if (!tx) return
    const tr = tx.getBoundingClientRect()
    // `.tx` 是 inline：多行时 bounding rect 是各行并集。点落在短行右侧空白（仍在并集
    // 横向范围内、但不在该行字上）时必须按行尾落光标，不能被并集矩形挡掉。
    const line = txLineAtY(tx, e.clientY)
    const insideX = line ? e.clientX >= line.left && e.clientX <= line.right : e.clientX >= tr.left && e.clientX <= tr.right
    if (insideX) return
    // Shift+点击且块选区活着 ⇒ 收尾延伸到这一行，不先落光标（落了会先清选区）
    if (
      e.shiftKey &&
      br.hasBlockSelection() &&
      br.beginMouseSelect(target.id, e.clientX, e.clientY, true, true)
    ) {
      blockExtendClaim.set(target.id)
      e.preventDefault()
      return
    }
    br.placeCaretAtEdge(target.id, e.clientX < tr.left ? 'start' : 'end')
    br.beginMouseSelect(target.id, e.clientX, e.clientY, e.shiftKey, true)
    e.preventDefault()
  })

  /* ── 点击：原子 / 块标聚焦 ─────────────────────────── */
  on(br.blankArea, 'click', (e: MouseEvent) => {
    /**
     * ⚠️ **必须用 `composedPath()`，不能用 `target.closest()`**（2026-10-20 探针抓到的真 bug）：
     *    面包屑与块标左键都会触发 **zoom ⇒ 整棵树重渲染**，那一刻被点的元素已从 DOM 摘掉；
     *    事件继续冒泡到这里时，`detachedElement.closest('#crumbs-trail')` 恒为 null
     *    ⇒ 误判成「点了空白」⇒ **zoom 的同时顺手建一个空块**（探针实测：点面包屑后块数 +1）。
     *    `composedPath()` 在**派发时**就把整条路径快照下来，元素被摘掉也还在数组里。
     * ⚠️ 这条对块标同样致命（块标＝zoom）：所以 `.blk` 与 `#crumbs-trail` 都要进判据。
     */
    const path = e.composedPath()
    /**
     * **别的视图**（挂载区 / 查询结果 / 反链）各有自己的编辑器实例，而它们的 DOM 可能落在
     * 正文的 `blankArea`（`#scroll`）里面 ⇒ 点它们时事件也会冒到**正文**的这套监听上。
     *
     * 判据：路径里有没有某个「视图根」，且它**不是本实例所属的那一棵**
     * （`nestedRoot.contains(br.container)`）。这样两种挂法都对：
     *   · 视图挂在正文之外（右槽/旧 footer）⇒ 本实例的 container 不在它里面 ⇒ 交还；
     *   · 视图嵌在正文的段里（块底的挂载区）⇒ 本实例的 container 也不在它里面 ⇒ 交还；
     *   · 视图**自己**的点击 ⇒ container 在视图根内 ⇒ 继续往下走（否则它自己的块标永远没反应）。
     */
    const nestedRoot = path.find(
      (n): n is HTMLElement =>
        n instanceof HTMLElement &&
        (n.classList.contains('mount') || n.classList.contains('queryview')),
    )
    if (nestedRoot && !nestedRoot.contains(br.container)) return

    // 空天整列点击会物化。翻日只打开按钮所指的日期，不能先写入当前天。
    const step = path.find((n): n is HTMLButtonElement => n instanceof HTMLButtonElement && n.classList.contains('journal-step'))
    if (step) {
      e.preventDefault()
      const date = step.dataset.journalTarget
      if (!date) return
      br.onRefClick({ to: '', date }, step, clickModsOf(e))
      // 真实天由打开命令把光标送进正文。空天没有正文，键盘翻日后保留同向键。
      if (e.detail === 0 && openActionOf(e) === 'center') {
        c.querySelector<HTMLButtonElement>(`:scope > .sec[data-shell="${date}"] .journal-step[name="${step.name}"]`)
          ?.focus({ preventScroll: true })
      }
      return
    }

    /**
     * 空天格子（复盘兜底）：整列都是纯 DOM，点任何地方＝「开始写这一天」。
     * 必须最先判——格子里的行复用了 `.blk` 的视觉（没有 blockId），
     * 落进后面的块分支会把它吞掉。
     */
    const shellSec = path.find(
      (n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('sec') && n.dataset.shell !== undefined,
    )
    if (shellSec?.dataset.shell) {
      const kind =
        shellSec.dataset.shellKind === 'day'
          ? 'day'
          : shellSec.dataset.shellKind === 'trash'
            ? 'trash'
            : shellSec.dataset.shellKind === 'feed'
              ? 'feed'
              : 'review'
      br.onShellActivate(shellSec.dataset.shell, openActionOf(e), kind)
      e.preventDefault()
      return
    }

    /**
     * **＋ ＝ 插入**：渲染层在页/日记标题下的气口与段尾挂载区上方各放一颗
     * `[data-insert-edge]`。这是空白边上唯一的鼠标写入口——空白本身不建块
     * （点空白同时是「点走/取消选择」，同一个手势不能既放弃又写库）。
     * 判据落在标记上，不按坐标猜位置：可见的＋就是可点的＋。
     */
    const insertMark = path.find(
      (n): n is HTMLElement => n instanceof HTMLElement && n.dataset.insertEdge !== undefined,
    )
    if (
      insertMark?.dataset.insertRoot &&
      (insertMark.dataset.insertEdge === 'head' || insertMark.dataset.insertEdge === 'tail')
    ) {
      br.insertAtSectionEdge(insertMark.dataset.insertRoot, insertMark.dataset.insertEdge)
      e.preventDefault()
      return
    }

    /**
     * **岛界**：只有主编辑面自己的外壳（空天格子、`.sec-mount` 里的段边 ＋）归这一层。
     * 下面每一支都是「行／引用／字段／上下文 chrome」语义，归事件路径上**最里层**那台
     * 编辑器：镜像与嵌套编辑器里的同一枚元素会先由里层处理器接住；外层再跑一遍就会
     * 把 `inspect` 的开关拨两次（开完当场关，表现为右侧面板闪一下即消失），也会让
     * 普通点击在两层各导航一次。`.sec-mount` 自身带岛标记，所以 ＋ 必须在这道判据
     * 之前接掉；其余元素在别人的地盘上，本层一律让路。
     */
    if (inForeignIsland(e)) return

    /**
     * **「收起上下文」**：收掉这一层展开，露出下一层（退完就是原始命中行）。
     */
    const backEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.contextBackFor !== undefined)
    if (backEl?.dataset.contextBackFor) {
      br.contextBack?.(backEl.dataset.contextBackFor)
      e.preventDefault()
      return
    }

    /**
     * **面包屑一格**：普通点＝就地展开上下文；⌘/Ctrl 点＝跳转；Shift 点＝右槽。
     * `rowId` 是这一格所在的行（原始命中或已展开的上下文根），用来算展开后滚到哪。
     */
    const sepEl = path.find(
      (n): n is HTMLElement => n instanceof HTMLElement && n.dataset.crumbSepFor !== undefined,
    )
    if (sepEl?.dataset.crumbSepFor) {
      br.crumbSiblings?.(
        sepEl.dataset.crumbSepFor,
        sepEl.dataset.crumbNext ?? '',
        sepEl.getBoundingClientRect(),
        sepEl,
      )
      e.preventDefault()
      return
    }
    const crumbEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.crumbFor !== undefined)
    if (crumbEl?.dataset.crumbFor) {
      const ancestor = crumbEl.dataset.crumbFor
      const place = openActionOf(e)
      if (place !== 'center') {
        // Shift＝右槽；⌘/Ctrl＝新 tab。落点由装配层分流，事件层只报 place
        br.openBlock?.(ancestor, place)
      } else if (br.expandContext) {
        const rowEl = path.find(
          (n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('blk') && n.dataset.blockId !== undefined,
        )
        br.expandContext(ancestor, rowEl?.dataset.blockId ?? '')
      } else {
        // 没有「一栏可装载的根」的编辑器：退回旧行为，不让点击看起来像成功
        br.focusBlock(ancestor)
      }
      e.preventDefault()
      return
    }

    /**
     * **备注根的来源格**：这一格说「这条备注在评论哪里」，点它＝去那里。
     *
     * 与面包屑不同：宿主不是这一行的祖先（备注住森林顶层），所以没有「就地展开上下文」
     * 这一档——三个落点都由装配层分流（普通＝中心，⌘/Ctrl＝新 tab，Shift＝右槽）。
     * 评审口径：宿主块此刻在哪儿、要不要露出整页上下文，是导航层的决定。
     */
    const noteHostEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.noteHost !== undefined)
    if (noteHostEl?.dataset.noteHost) {
      const host = noteHostEl.dataset.noteHost
      if (br.openBlock) br.openBlock(host, openActionOf(e))
      else br.focusBlock(host)
      e.preventDefault()
      return
    }

    /**
     * **分段大纲的组头**：组名（`data-grp-open`）＝去那一页——与备注来源格同一条
     * 落点分流（普通＝聚焦，修饰键＝别处）；其余（箭头/空白）＝翻这一段的折叠，
     * 扣行重装是装载单位的知识，归装配层（`onGroupActivate` 只报组键）。
     */
    const grpHeadEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.grpHead !== undefined)
    if (grpHeadEl) {
      const openEl = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-grp-open]') : null
      if (openEl?.dataset.grpOpen) {
        const pageId = openEl.dataset.grpOpen
        if (br.openBlock) br.openBlock(pageId, openActionOf(e))
        else br.focusBlock(pageId)
      } else {
        const all = e.altKey || (e.target instanceof Element && e.target.closest('[data-grp-all]') !== null)
        br.onGroupActivate(grpHeadEl.dataset.grpHead ?? '', all)
      }
      e.preventDefault()
      return
    }

    /**
     * **行尾引用数徽标**：只认 `data-ref-count-for`，自己不带 `data-ref-to`。
     *
     * 为什么单独一支：露面那一支的语义是「去 X」，这一枚的语义是「就地展开关于本块的列表」。
     * 合成一支就得在装配层靠「to 是不是自己」再猜一次，猜错的表现是点计数直接跳走。
     */
    const countEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.refCountFor !== undefined)
    if (countEl?.dataset.refCountFor) {
      br.onRefCountClick?.(countEl.dataset.refCountFor, countEl, clickModsOf(e))
      e.preventDefault()
      return
    }

    /**
     * **块选区 Shift+点击收尾的 click 豁免**：mousedown 已把端点落到点中行（见正文/
     * 原子/空白/gutter 四支的接管登记），紧随的 click 是收尾不是导航——认领期内
     * 命中同一块就整支放行（认领合同见 `click-claim.ts`）。
     */
    if (blockExtendClaim.take((id) => path.some((n) => n instanceof HTMLElement && n.dataset.blockId === id))) {
      e.preventDefault()
      return
    }

    /**
     * **实例的字段手柄**：脸槽 hover 换手后的那一枚。它住在带 `data-ref-to` 的原子
     * 里面，所以这一支必须排在导航之前——语义是「就地改字段」，不是「去目标」。
     */
    // 字段入口与「去目标」是两件事：先用同一份判据分派，命中就不再走下面的导航。
    // `commitLeavingLine` 包在 br 的回调里（contenteditable=false 不派 focusout）。
    if (
      routeFieldAffordance(path, {
        onRefFields: (runId, el) => br.onRefFields?.(runId, el),
        onTagFields: (hostId, tagId, el) => br.onTagFields?.(hostId, tagId, el),
      })
    ) {
      e.preventDefault()
      return
    }

    /**
     * **指向某块的露面**（行内引用／行尾标签 chip）：同一句话，不分形状。
     *
     * 判据是 `data-ref-to` 而不是 `classList.contains('atom')`：chip 不是原子
     * （不占正文、没有 run），但它和原子是同一件事的两种露面 —— 「点了一个指向 X 的东西」。
     * 只认 `.atom` 的话，每多一种露面就要在这里多一条分支，而漏掉的那一种会静默不响应。
     */
    const refEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.refTo !== undefined)
    // 边缘点击豁免：这次 click 是「在原子边缘放光标」的收尾，不是「打开」
    if (atomEdgeClaim.take((id) => path.some((n) => n instanceof HTMLElement && n.dataset.atomId === id))) {
      e.preventDefault()
      return
    }
    if (refEl?.dataset.refTo) {
      br.onRefClick(
        {
          to: refEl.dataset.refTo,
          ...(refEl.dataset.refDate ? { date: refEl.dataset.refDate } : {}),
          ...(refEl.dataset.atomId ? { runId: refEl.dataset.atomId } : {}),
        },
        refEl,
        clickModsOf(e),
      )
      e.preventDefault()
      return
    }

    /**
     * 非引用的行内原子（图片／外链）：它们没有目标块，只有一枚 run 可看可删。
     * ⚠️ 这一支必须在上面那支**之后**：它是「没有 `data-ref-to` 的原子」，
     *    而上面那一支只认有目标的露面。
     * ⚠️ 分派按 `data-atom-kind`（渲染层写进 DOM 的种类），不按类名：
     *    呈现（`.atom-image` / `.atom-file`）会随字节到没到而变化，种类不会。
     */
    const atomEl = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('atom'))
    // 按住 Ctrl/⌘ 点挖空＝挑它来合并；不按就是普通的点字放光标
    const clozeId = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.cloze !== undefined)?.dataset.cloze
    const clozeHost = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('blk'))?.dataset.blockId
    if (clozeId && clozeHost && br.onClozePick && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      br.onClozePick(clozeHost, clozeId)
      e.preventDefault()
      return
    }
    if (atomEl?.dataset.atomId) {
      const mods = clickModsOf(e)
      if (br.onAtomClick) {
        br.onAtomClick(
          {
            runId: atomEl.dataset.atomId,
            kind: atomEl.dataset.atomKind ?? '',
            ...(atomEl.dataset.assetHash ? { hash: atomEl.dataset.assetHash } : {}),
          },
          atomEl,
          mods,
        )
      } else {
        // 没有专门的入口 ⇒ 退回「看它自己」的详情（旧行为），而不是让它点了没反应
        br.onRefClick({ to: '', runId: atomEl.dataset.atomId }, atomEl, mods)
      }
      e.preventDefault()
      return
    }

    /**
     * 块标左键 ＝ **聚焦/zoom**。
     * ⚠️ 菜单改到**右键**：`contextmenu` 那一支已经在做这件事（见下），
     *    所以这里不再有「左键也开菜单」的分支。
     */
    // 「中心＝聚焦，修饰键＝开到别处」是块标与 journal 标题共用的同一条路由
    const zoomOrOpen = (id: string) => {
      const action = openActionOf(e)
      if (action === 'center') br.focusBlock(id)
      else {
        e.preventDefault()
        br.openBlock?.(id, action)
      }
    }
    const marker = path.find((n): n is HTMLElement => n instanceof HTMLElement && 'focusFor' in n.dataset)
    // 文档里的抓手＝这一段的操作入口（点开菜单、拖着移动）；带修饰键仍按「开到别处」走
    if (marker?.dataset.focusFor && c.dataset.presentation === 'document' && openActionOf(e) === 'center') {
      e.preventDefault()
      br.onBlockMenu(marker.dataset.focusFor, (marker.querySelector('.grip') ?? marker).getBoundingClientRect(), marker.closest<HTMLElement>('.blk')?.dataset.blockId, marker)
      return
    }
    if (marker?.dataset.focusFor) {
      // Shift+左键 ⇒ 右槽；⌘/Ctrl+左键 ⇒ 新页签；⌥+左键 ⇒ 看这一块的属性；
      // ⌘/Ctrl+⌥+左键 ⇒ 在父块中打开并定位（同一份 openActionOf）。
      // 动作由 `openActionOf` 算，落点/面板由装配层的同一条路由分流。
      zoomOrOpen(marker.dataset.focusFor)
    }

    /** 标题行与行侧空白只解释本视图自己的行（岛里的点击已由上面的岛界让路）。 */
    /**
     * 标题行统一走模型身份：journal 日期＝那一天的标题；属性定义名＝定义名。
     * 两者都是只读投影——journal 点它打开那一天，属性定义有子内容就落第一条内容，
     * 没有子内容才聚焦定义本身。
     *
     * ⚠️ **只解释点在标题格（`.tx`）上的那一下**：块标／折叠／gutter 各有自己的手势，
     *    且已经在上面的分支里执行过。按整行认标题会让「块标 ⌥ 点」先开抽屉、再被
     *    这一支按同一块再跑一次 `inspect`，toggle 把它当场关掉——表现为「展开又消失」。
     */
    const titleEl = path.find(
      (n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('tx'),
    )
    const rowEl = path.find(
      (n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('blk') && n.dataset.blockId !== undefined,
    )
    const titleHit = titleEl && rowEl?.dataset.blockId ? rowOfId(rowEl.dataset.blockId) : undefined
    if (titleHit && isJournalBlock(titleHit.block)) {
      // 日期行住在**流**里（不是中心装载的根）⇒ 「聚焦」（placeCaret）够不到那一天，
      // 只会把光标留在只读行里。有 openBlock 路由的表面走它（zoom 装载那一天，修饰键同表）；
      // 没有的表面退回与块标同一条路由。
      if (br.openBlock) {
        e.preventDefault()
        br.openBlock(titleHit.id, openActionOf(e))
      } else {
        zoomOrOpen(titleHit.id)
      }
    } else if (titleHit && isPropDefBlock(titleHit.block)) {
      const plan = caretTargetOf(rowHost, titleHit)
      e.preventDefault()
      if (plan.kind === 'caret' && plan.id !== titleHit.id) {
        const target = rowOfId(plan.id)
        if (target) br.placeCaretAtEdge(target.id, 'start')
      } else {
        zoomOrOpen(titleHit.id)
      }
    }

    // 跨行拖选松手后，click 的目标可能是两行的公共祖先。单击空白已在按下时折叠选区。
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed && c.contains(selection.anchorNode)) return

    /**
     * **点在一行的左右空白**：光标落到**纵向对应那一行**的首/尾。
     *
     * 两个面都要盖：
     *   · 行外（编辑器左/右那条空带）——整片 contenteditable 里没有可写槽，
     *     原生不会把插入点放进正文；
     *   · 行内左侧的 gutter 空白（`.blk` 自己，不落在 fold/grip/bullet 这些控件上）。
     *     只接**直接点在行容器上**的点击：控件、chip、块标各有自己的手势，不能被吞。
     * 几何：y 命中已挂载行；x 在正文槽左侧 ⇒ 行首，右侧 ⇒ 行尾。
     */
    const onBareGutter =
      e.target === rowEl || (e.target instanceof HTMLElement && e.target.classList.contains('left'))
    // 从这片空白拖出来的块选区不能被随后的 click 落光标覆盖
    if (br.hasBlockSelection()) return
    // 面包屑／按钮／链接／原子有自己的点击语义，不能当作「行外空白」落光标
    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea, .marker, .grip, .atom, [data-ref-to]')) return
    if (!rowEl || onBareGutter) {
      const hit = rowEl?.dataset.blockId ? rowOfId(rowEl.dataset.blockId) : rowAtY(e.clientY)
      if (hit) {
        const plan = caretTargetOf(rowHost, hit)
        if (plan.kind === 'focus') {
          e.preventDefault()
          zoomOrOpen(plan.id)
          return
        }
        const target = rowOfId(plan.id) ?? hit
        const tx = rowTxEl(target.el)
        if (tx) {
          const tr = tx.getBoundingClientRect()
          if (e.clientX < tr.left || e.clientX > tr.right) {
            br.placeCaretAtEdge(target.id, e.clientX < tr.left ? 'start' : 'end')
            e.preventDefault()
          }
        }
      }
    }
  })

  on(c, 'contextmenu', (e: MouseEvent) => {
    const target = e.target as HTMLElement
    const el = target.closest<HTMLElement>('[data-block-id]')
    if (!el?.dataset.blockId) return
    // 文字选区薄片盖在选中的字上：右键仍是「对这段字做什么」，交回系统选区菜单。
    if (target.closest('.textsel-sheet')) return

    /**
     * **正文可写文本／空插入点 ⇒ 交给系统原生菜单**（空选区时主进程只给可用粘贴）。
     * 右键块标、gutter、属性或原子仍由各自入口接手。
     *
     * ⚠️ **必须排在 `preventDefault()` 之前**：一旦吞掉事件，主进程的
     *    `context-menu` 根本不会来（实测已验），系统菜单就被静默压住了。
     */
    // 空行的 .tx 只有一个 br，宽度为零，鼠标实际命中外面的正文流。
    const empty = target.matches('.blk-flow') ? rowTxEl(el) : null
    const tx = target.closest<HTMLElement>('.tx') ?? (empty?.firstChild instanceof HTMLBRElement ? empty : null)
    const annoHit = br.annoHitAt?.(e.clientX, e.clientY)
    if (!annoHit && tx && !br.hasBlockSelection() && !target.closest('.atom, [data-atom-id], [data-tag-id], [data-ref-to]')) {
      const textSel = document.getSelection()
      if (textSel && textSel.rangeCount > 0 && !textSel.isCollapsed) {
        const at = domCaretAt(e.clientX, e.clientY)
        if (at && at.node.nodeType === Node.TEXT_NODE && textSel.getRangeAt(0).isPointInRange(at.node, at.offset)) return
      }
      if (tx.isContentEditable && !tx.closest('[data-readonly]')) return
    }
    e.preventDefault()
    const rect = new DOMRect(e.clientX, e.clientY, 0, 0)
    /**
     * **右键落在属性图标上 ⇒ 开这一栏的取值菜单**（不是块菜单）。
     *
     * 这是「换一个属性值」的通用手势：select 类字段（任务状态、普通单选/多选）
     * 的候选值只有库读得准，菜单统一交给装配层的取值菜单（与左键点普通 select
     * 同一条路）。勾选框的值只有 on/off，左键就是换值，右键不另开菜单（落回块菜单）。
     *
     * 判据：图标带 `data-prop-id`；select 类的行 id 住在 `data-prop-for` 上——
     * 只带 `data-check-for`（布尔开关）的不接：它的值只有 on/off，左键就是换值。
     */
    const propMark = target.closest<HTMLElement>('[data-prop-id]')
    if (propMark?.dataset.propId) {
      const rowId = propMark.dataset.propFor
      if (rowId) {
        br.pickGutterValue(rowId, propMark.dataset.propId, rect)
        return
      }
    }
    /**
     * **右键落在一枚行内原子上 ⇒ 开它自己的菜单**（不是块菜单）。
     *
     * 判据与 `click` 那一支同源：用 `composedPath()`，因为菜单动作会重渲染，
     * `target.closest()` 在重渲染之后可能已经不在树上（与面包屑同一条实测理由）。
     * 顺序：chip 先于原子 —— chip 有 `data-tag-id` 但**没有** `data-atom-id`，
     * 而原子反过来；两条不会同时命中，写反只会让读者以为 chip 靠原子那条路工作。
     */
    const path = e.composedPath()
    if (br.onAtomMenu) {
      const chip = path.find(
        (n): n is HTMLElement => n instanceof HTMLElement && n.dataset.tagId !== undefined,
      )
      if (chip?.dataset.tagId) {
        br.onAtomMenu(
          {
            blockId: el.dataset.blockId,
            tagId: chip.dataset.tagId,
            ...(chip.dataset.refTo ? { to: chip.dataset.refTo } : {}),
          },
          chip,
          rect,
        )
        return
      }
      const atom = path.find(
        (n): n is HTMLElement => n instanceof HTMLElement && n.dataset.atomId !== undefined,
      )
      if (atom?.dataset.atomId) {
        br.onAtomMenu(
          {
            blockId: el.dataset.blockId,
            runId: atom.dataset.atomId,
            kind: atom.dataset.atomKind ?? '',
            ...(atom.dataset.refTo ? { to: atom.dataset.refTo } : {}),
          },
          atom,
          rect,
        )
        return
      }
    }

    /**
     * **右键落在被备注的文本上 ⇒ 这一处的备注菜单**（打开／侧栏／删除）。
     * 在原子分支之后：点的是引用/原子时它们自己的菜单优先；标记是画层没有元素，
     * 命中判定走 `annoHitAt`（与画层同源的区间缓存）。
     */
    if (annoHit) {
      br.onAnnoMenu?.(annoHit, rect)
      return
    }

    /**
     * **右键落在块标上 ⇒ 菜单开在块标绑定的那一块**。普通行两者同 id（行为不变）；
     * 投影行的绑源块标不同 id ⇒ 菜单开在源上，附「移除这次露面」。
     */
    const marker = target.closest<HTMLElement>('[data-focus-for]')
    const rowId = marker?.closest<HTMLElement>('.blk[data-block-id]')?.dataset.blockId
    if (marker?.dataset.focusFor && rowId && rowId !== marker.dataset.focusFor) {
      br.onBlockMenu(marker.dataset.focusFor, rect, rowId, marker)
      return
    }
    /**
     * **镜像岛里的源那一行**：岛首行就是露面行的 chrome，右键它 ＝ 右键这次露面
     * ⇒ 同样附「移除这次露面」。岛内更深的行是源子树自己的内容，菜单照旧、不加段。
     */
    const body = target.closest<HTMLElement>('.blk-embed-body')
    /**
     * **右键落在某一次露面里 ⇒ 菜单带上这次露面的两件事**（看法／移除／在它上下建块）。
     *
     * 判据是「**在不在那格身体里**」，不是「点的是不是岛首行」（2026-11-26 修订）：
     * 镜像的身体里除了源那一行，还有它的整棵子树、卡片与卡片之间的空白、
     * 以及投影的面板——那些位置点下去，用户心里想的仍然是「这一次露面」。
     * 只认岛首行时，右键身体空白出来的是一份**没有露面那几条**的普通块菜单
     * （实测：用户报「右键块标也总没生效，效果还是光标在的那行右键」）。
     *
     * ⚠️ `blockId` 仍是**块标绑的那一块**（投影行＝源，镜像岛首行＝源）；
     *    露面自己的身份走 `appearanceHost`，两者分工不变。
     */
    if (body?.dataset.embedBodyFor) {
      const first = body.querySelector<HTMLElement>('.blk[data-depth="0"]')
      br.onBlockMenu(el.dataset.blockId, rect, body.dataset.embedBodyFor, first ?? undefined)
      return
    }
    /**
     * **右键落点带上点击偏移**：正文点中部就落中部才算数——菜单里依光标的动作
     * （插入原子／提及转引用）按块首 0 算就是静默落错位置。
     * 只认这一行自己那格 `.tx`（`:scope`，不认岛内的）：点在块标／gutter 上量不到
     * 或量到块首，正文只读投影行（名字／日期）不传，装配层回落块首。
     */
    const hitRow = rowOfId(el.dataset.blockId)
    const ownTx = rowTxEl(el)
    const clickOffset =
      hitRow && ownTx && canWriteText(hitRow.block)
        ? (offsetAtPoint(ownTx, e.clientX, e.clientY) ??
          // 点在正文左侧（块标/gutter）量不到字上：落点就是行首 0——几何结果，
          // 不是入口特判；装配层「同块保留原偏移」的那档回落只留给量不到的行这类情形。
          (e.clientX < ownTx.getBoundingClientRect().left ? 0 : null))
        : null
    br.onBlockMenu(
      el.dataset.blockId,
      rect,
      undefined,
      target instanceof Element ? target : undefined,
      clickOffset ?? undefined,
    )
  })

  /* ── gutter 上的三个动作：折叠三角 / 导轨 / 待办方框 ── */
  // ⚠️ 用 mousedown 而不是 click：gutter 是 contenteditable=false 的兄弟节点，
  //    click 之前浏览器会先移动插入点，导致「点折叠时顺便把光标挪走」。
  on(c, 'mousedown', (e: MouseEvent) => {
    const target = e.target as HTMLElement

    /**
     * ⓞ **插入点只准落在可写正文槽（`.tx`）里**。gutter、行容器的空白、只读行
     *    （journal 的日期）都算「正文之外」，在这里一律不移动插入点。
     *
     * 为什么必须自己挡：整片编辑区是**一个** contenteditable 容器，行容器 `.blk`
     * 因此也是可编辑的。当点到的地方没有可写正文时，浏览器会把插入点放进**行容器自己**
     * （或它旁边）—— 那一处不属于任何 `.tx`，打出来的字就以**裸文本节点挂在 `.blk` 里**：
     * `readRuns` 只读 `.tx` ⇒ 模型拿不到，重渲染一过就消失，可用户当场看得见
     * （表现为「点这一行的竖线，光标跳到块标左边，还能打字」）。
     * `contenteditable=false` 只挡住「往里打字」，挡不住浏览器在外面找一个落点，
     * 所以拦在 `mousedown`：默认行为不发生 ＝ 插入点原地不动。
     *
     * ⚠️ 豁免**一切起拖原生拖拽的元素**（块标 `[data-drag-for]`、行尾可重排的标签
     *    chip `[draggable="true"]`）：`mousedown` 被吞掉连拖拽一起没
     *    （实测：preventDefault 之后 `dragstart` 一次都不派发）。
     *    光标被挪走的副作用由各自的 click 收尾（块标＝聚焦、chip＝打开标签页），
     *    拖成的那次没有 click，靠拖完的重渲染复原。
     */
    const tx = target.closest<HTMLElement>('.tx')
    const inWritable = Boolean(tx && !tx.closest('[data-readonly]'))
    if (!inWritable && !target.closest('[data-drag-for], [draggable="true"]') && target.closest('.blk')) {
      e.preventDefault()
    }

    /**
     * 下面四支 gutter 动作都只认**左键**：右键在 `contextmenu` 之前也会派发一次
     * `mousedown`，不判按键的话，右键属性图标会先翻一次值、再开菜单（实测踩过）。
     * 右键有自己的菜单入口（contextmenu 支），到这里就该让路。
     * ⓞ 的插入点拦截放在它前面，右键照旧不挪光标。
     */
    if (e.button !== 0) return

    /**
     * **分割线的线段是画出来的东西，不是正文**：落在备注内容矩形外＝点对象，整块选中
     * （与双击行侧空白同一口径），否则浏览器就近吸进中间的备注格；矩形内＝点字走原生。
     * 已选中时薄片盖住 `.tx`，再点走 caretFromSheet 落回备注边缘——先选中、再进编辑。
     */
    const divRow = tx?.closest<HTMLElement>('.blk')
    if (tx && divRow?.dataset.type === DIVIDER_TYPE && divRow.dataset.blockId) {
      const id = divRow.dataset.blockId
      if (dividerHintAt(tx, e.clientX, e.clientY)) {
        e.preventDefault()
        br.placeCaretAtEdge(id, 'start')
        return
      }
      const cap = txContentRect(tx)
      const onCaption =
        cap !== null && e.clientX >= cap.left && e.clientX <= cap.right && e.clientY >= cap.top && e.clientY <= cap.bottom
      if (!onCaption) {
        if (e.shiftKey) {
          if (br.hasBlockSelection() && br.beginMouseSelect(id, e.clientX, e.clientY, true)) {
            e.preventDefault()
            return
          }
        } else {
          br.beginMouseSelect(id, e.clientX, e.clientY, false, true)
          br.selectBlockRow(id)
          e.preventDefault()
          return
        }
      }
    }

     /**
     * **从行容器 / 左侧 gutter / 正文流空白起拖 = 块选区**（与点击落光标同一片区域）。
     * 只接「直接点在行上、裸 `.left` 空白、`.blk-flow` 空白」；fold／grip／bullet 与
     * 标签 chip 是它们自己的子元素，不会进来。`blockIntent` 这一位在这里的含义是
     * 「起选位没有可写文本」——同一行内拖出距离也能起块选区，而不是等一个永远不会出现的原生选区。
     */
    const bareRow = target.closest<HTMLElement>('.blk[data-block-id]')
    const bareFlow = target.classList.contains(ROW_FLOW_CLASS)
    const bareBlank = target === bareRow || target.classList.contains('left') || bareFlow
    if (bareRow?.dataset.blockId && bareBlank) {
      const hit = rowOfId(bareRow.dataset.blockId)
      const plan = hit ? caretTargetOf(rowHost, hit) : undefined
      /**
       * **双击行侧空白＝整块选中这一行**（与 Esc 同一口径）：命中面与单击落光标
       * 完全相同，落点也复用 `caretTargetOf`（日期/定义行重定向到首个内容块）。
       * 必须先于下面的落光标/拖选起手：那两步都会清掉刚建好的块选区。
       */
      if (e.detail === 2) {
        if (plan?.kind === 'caret') br.selectBlockRow(plan.id)
        e.preventDefault()
        return
      }
      if (plan?.kind === 'caret') {
        const target = rowOfId(plan.id)
        const rowTx = rowTxEl(target?.el)
        if (target && rowTx) {
          const tr = rowTx.getBoundingClientRect()
          // `.tx` 是 inline：多行时 bounding rect 是各行并集，短行右侧空白仍落在里面。
          // 命中 `.blk-flow` 自身即正文外空白（点到字会命中 `.tx`），不按并集矩形挡。
          if (bareFlow || e.clientX < tr.left || e.clientX > tr.right) {
            // Shift+点击且块选区活着 ⇒ 收尾延伸到这一行，不先落光标（落了会先清选区）
            if (
              e.shiftKey &&
              br.hasBlockSelection() &&
              br.beginMouseSelect(target.id, e.clientX, e.clientY, true, true)
            ) {
              blockExtendClaim.set(target.id)
              e.preventDefault()
              return
            }
            // 光标在按下那一刻就落下（与原生点字同节奏），不等 click
            br.placeCaretAtEdge(target.id, e.clientX < tr.left ? 'start' : 'end')
          }
          br.beginMouseSelect(target.id, e.clientX, e.clientY, e.shiftKey, true)
        }
      }
    }

    /**
     * **＋**：按下不挪光标、不起文本选区；动作放在 `click` 里——按下就插的话，
     * 从＋上起手的一次拖拽也会顺手建块。
     */
    if (target.closest('[data-insert-edge]')) {
      e.preventDefault()
      return
    }

    // ① 折叠三角：只给有子块的行生成，所以这里不需要判 empty
    const fold = target.closest<HTMLElement>('[data-fold-for]')
    if (fold?.dataset.foldFor) {
      e.preventDefault()
      br.toggleCollapse(fold.dataset.foldFor)
      return
    }

    /**
     * ② **可点导轨**（④）：点哪一段就折叠哪一层祖先。
     *    `preventDefault` 与三角同理由——点线不该顺便把光标挪走。
     */
    const rail = target.closest<HTMLElement>('[data-fold-line-for]')
    if (rail?.dataset.foldLineFor) {
      e.preventDefault()
      br.toggleChildrenCollapse(rail.dataset.foldLineFor)
      return
    }

    /**
     * ③ 开关方框：**一块独立的命中区**，挂在块标的身份后缀上（不是块标本身）。
     *    它也走 preventDefault —— 勾选不该顺便把光标挪走。
     *    ⚠️ 它和上面「点块标＝聚焦」互不遮挡：块标上只有 `data-focus-for`，
     *       方框上只有 `data-check-for`，一次点击只可能命中其中一个。
     */
    /** 普通勾选框（`checkbox` kind）：只翻自己的布尔值 */
    const check = target.closest<HTMLElement>('[data-check-for]')
    if (check?.dataset.checkFor && check.dataset.propId) {
      e.preventDefault()
      br.toggleCheck(check.dataset.checkFor, check.dataset.propId)
      return
    }

    /**
     * ④ **普通 select 的 gutter 图标**：点开选项菜单（不是翻转）。
     *    与开关互斥：开关带 `data-check-for`，上面那一支先接住。
     */
    const gutterProp = target.closest<HTMLElement>('[data-prop-for]')
    if (gutterProp?.dataset.propFor && gutterProp.dataset.propId) {
      e.preventDefault()
      br.clickGutterValue(gutterProp.dataset.propFor, gutterProp.dataset.propId, gutterProp.getBoundingClientRect())
    }
  })

  /** 导轨的**跨段悬停**：同一条线的段分散在多行上，单段的 `:hover` 只能亮自己 */
  off.push(bindRailHot(c))

  /* ── 拖拽重排（HTML5 DnD，三区判定）────────────────── */
  /**
   * 三区的**实际**含义：声明不许有子块的目标（分割线／露面）没有「里面」这一区 ——
   * 它容纳不下任何东西，`dropMove`／`dropInsertSite` 都会拒绝。
   *
   * ⚠️ 折算必须发生在**这里**（提示、高亮与落手读同一个值），不能只在落手里偷偷改：
   *    只在落手改就会出现「提示说移进、松手却按后面处理」；只在落手拒绝就会出现
   *    「提示说移进、松手什么都不发生」——后者是本轮真踩到的（⌥ 拖到露面行上没反应）。
   */
  /** `to`：这个落点归哪台编辑器写（同一屏里镜像与正文是两台） */
  type DropAt = { targetId: string | null; zone: 'before' | 'after' | 'inside'; place: DropPlace; to: EditorBridge }
  /**
   * **一次解析出落点**：目标行、三区、用户语言里的位置。
   *
   * 为什么不能只看「指针在哪一行、在行的上/下四分之一」：视觉缝隙不等于一个落点。
   * 同层兄弟与父→首子的缝隙只有一个位置（「下一行前面」）；上一行更深时（降层）才有两个
   * ——「和上一行同层」与「和下一行同层」。判据在 `resolveDropPlace`（纯函数），这里只负责
   * 把「要不要换成下一行」落到具体 id 与行元素上。
   */
  let cached: { e: DragEvent; at: DropAt } | null = null
  /** 一次事件只判一次：判完会让行让位，同一事件里再判就读到了挪动后的行 */
  const dropAt = (e: DragEvent): DropAt => {
    if (cached?.e !== e) cached = { e, at: resolveAt(e) }
    return cached.at
  }
  const resolveAt = (e: DragEvent): DropAt => {
    // 让位期间由它说了算：纵向挑缝、横向挑层，空位就开在那里
    const hit = br.dragHit?.(e.clientX, e.clientY) ?? null
    if (hit) return { targetId: hit.targetId, zone: hit.zone, place: hit.zone === 'inside' ? 'inside' : 'between', to: hit.ed.bridge }
    const el = rowOf(e)
    if (!el) return { targetId: null, zone: 'after', place: 'end', to: br }
    const id = el.dataset.blockId ?? ''
    const { prev, next } = br.rowNeighbors(id)
    const res = resolveDropPlace({
      zone: dropZone(el, e.clientY),
      depth: Number(el.dataset.depth ?? 0),
      prev,
      next,
      acceptsChildren: br.acceptsChildren(id),
    })
    return { targetId: res.useNext ? (next?.id ?? id) : id, zone: res.zone, place: res.place, to: br }
  }

  // 拖源只报「我是谁」；载荷形状与悬停记忆在 `view/dnd.ts`（跨组件共用的那一份）
  on(c, 'dragstart', (e: DragEvent) => {
    const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-drag-for]')
    if (!handle?.dataset.dragFor) return
    const fromTextSelection = handle.classList.contains('textsel-sheet')
    /**
     * ⌥ 的**初值**（`clickModsOf` 是修饰键唯一取法）。真正的判定在每次悬停时刷新：
     * 拖拽期间键盘事件不派发，只有 `dragover` 的 `altKey` 能反映用户此刻的手 ——
     * 起拖时锁死会让「拖到一半再按 ⌥」永远不生效（最常见的那个手势）。
     *
     * 只接**从块标/把手/选区薄片起拖**这一条：`.tx` 内按下拖过块边界是选区那条路，
     * 它根本不派发 `dragstart` ⇒ ⌥ 的引用语义碰不到它。
     */
    const lead = br.dragRoots(handle.dataset.dragFor, fromTextSelection ? 'text' : 'block')[0]!
    setDragBlock(e.dataTransfer, lead, clickModsOf(e).altKey)
    setDragBlockFolds(br.dragFoldSnapshot?.() ?? null)
    // 预览换页面内 ghost（原生拖影是静态位图，补不了聚合动画）；系统拖影只留透明像素
    hideNativeDragImage(e.dataTransfer)
    br.beginDrag(lead, fromTextSelection ? 'text' : 'block', {
      x: e.clientX,
      y: e.clientY,
      rowId: handle.closest<HTMLElement>('.blk')?.dataset.blockId,
    })
  })

  // 落点：正文三区。含义（移到这里／移入／移到后面）由**这个落点**说，模块只管贴出来
  off.push(
    bindDropTarget(c, {
      attr: 'drop',
      /**
       * 悬停期刷新「这一次悬停是不是引用式」：⌥ 只有在这个落点（正文行间三区）
       * 才有意义，所以由落点自己读、自己记；此后光标、提示与落手都读这一份
       * ⇒ 用户按下 ⌥ 的那一刻（下一帧悬停）就能看到提示变化，松手也一定照它做。
       */
      onHover: (_id, e) => noteDragRef(clickModsOf(e).altKey),
      // 悬停时按着 ⌥ ⇒ 这个落点是「在这里留一枚引用」，不是搬走。
      // ⚠️ 必须答 **copy** 不能答 link：macOS 上 ⌥ 是系统拷贝修饰键，系统给这次拖拽
      // 提议的操作是 Copy；落点若答 link，与提议不相容 ⇒ 松手被系统整个取消，
      // `drop` 根本不派发（悬停提示照常，读起来就是「有提示、松手没反应」）。
      // copy 也更真：这一手插的是一枚新块。
      effect: () => (isRefDrag() ? 'copy' : 'move'),
      // 段根（页／天／查询记录）不参与拖拽；未知 id 也不接（别人的载荷可能不是块）
      accept: (id, e) => {
        /**
         * 悬停期就拒绝「落手必被拒」的落点：守卫拒绝是静默的，而提示与高亮已经
         * 许诺出去了——「拖到自己／自己的子树上」「段根的前后」这些格子曾经
         * 提示照说、松手什么都没发生。判据与落手同源（`dropRefused`），不另写第二份。
         * `dropAt` 已经把「后面」改写成下一行的「前面」，这里读的是改写后的同一份。
         */
        const at = dropAt(e)
        return at.to.acceptDrag(id) && !at.to.dropRefused(id, at.targetId, at.zone)
      },
      targetId: (e) => dropAt(e).targetId,
      // 空位已经把落点画出来了，不再贴一句话挡着
      hint: (_id, e) => (br.dragHit?.(e.clientX, e.clientY) ? '' : dropHint(dropAt(e).place, isRefDrag())),
      // 高亮线由编辑器自己画（模块不认识 CSS 类名）；重定向到下一行时线画在那一行上
      mark: (_id, e) => {
        const at = dropAt(e)
        const el = at.targetId ? at.to.rowEl(at.targetId) : null
        if (el) at.to.showDropTarget(el, at.zone)
        else at.to.showDropTarget(null, null)
      },
      unmark: () => br.clearDropTarget(),
      onDrop: (draggedId, _targetId, e) => {
        const at = dropAt(e)
        /**
         * 落点**原样**交给编辑器：悬停时说「移进这一行（作为子块）」的落点，松手就必须
         * 真的成为它的子块。曾经把「目标是叶子」的 inside 静默折成 after —— 提示说移进、
         * 结果只是挪到旁边，看起来像「拖了没反应」（目标本来就在它上面时完全没变化）。
         *
         * ⚠️ 只有**类型声明不许有子块**的目标（分割线／露面）没有「里面」这一区：
         *    它在 `resolveDropPlace` 里就折算成 after（提示与高亮一起折），不在这里偷偷改。
         */
        at.to.dropDrag(
          draggedId,
          at.targetId,
          at.zone,
          // 读**最后一次悬停**刷新下来的那一份：提示说的什么，落手就做什么
          isRefDrag(),
        )
        at.to.onMounted()
      },
    }),
  )
  /**
   * 回收站已删块落进正文：独立载荷 `TRASH_MIME`，普通块落点不认它；
   * 这里只认「仍在回收站里的块」，落手恢复并移动到同一落点（一次撤销）。
   * ⌥ 引用语义不接：块还在删除态时不能只插引用，要恢复就得走恢复移动那一笔。
   */
  off.push(
    bindDropTarget(c, {
      kind: 'trash',
      attr: 'drop',
      effect: () => 'move',
      accept: (id, e) => {
        if (!br.acceptTrashDrag(id)) return false
        const at = dropAt(e)
        return !at.to.dropRefused(id, at.targetId, at.zone)
      },
      targetId: (e) => dropAt(e).targetId,
      hint: (_id, e) => trashDropHint(dropAt(e).place),
      mark: (_id, e) => {
        const at = dropAt(e)
        const el = at.targetId ? at.to.rowEl(at.targetId) : null
        if (el) at.to.showDropTarget(el, at.zone)
        else at.to.showDropTarget(null, null)
      },
      unmark: () => br.clearDropTarget(),
      onDrop: (draggedId, _targetId, e) => {
        const at = dropAt(e)
        at.to.dropTrashDrag(draggedId, at.targetId, at.zone)
        at.to.onMounted()
      },
    }),
  )
  off.push(
    bindDropTarget(c, {
      kind: 'docRef',
      targetId: (e) => dropAt(e).targetId,
      accept: (id, e) => {
        const at = dropAt(e)
        return at.to.acceptDocRef(id, at.targetId, at.zone)
      },
      effect: () => 'copy',
      hint: (_id, e) => (br.dragHit?.(e.clientX, e.clientY) ? '' : dropHint(dropAt(e).place, true)),
      mark: (_id, e) => {
        const at = dropAt(e)
        const el = at.targetId ? at.to.rowEl(at.targetId) : null
        if (el) at.to.showDropTarget(el, at.zone)
        else at.to.showDropTarget(null, null)
      },
      unmark: () => br.clearDropTarget(),
      onDrop: (draggedId, _targetId, e) => {
        const at = dropAt(e)
        at.to.dropDocRef(draggedId, at.targetId, at.zone)
        at.to.onMounted()
      },
    }),
  )
  /**
   * 一枚块标签落到**别的块**：只挂上去，原块不动。
   *
   * 同宿主那一格由 chip 自己的重排落点先接（最内层落点先赢）；这里只接跨宿主。
   * 提示在松手前就把「原块保留」说清——同一个拖拽手势在不同落点有不同结果，
   * 不能让用户猜。载荷只有 tagId，不在这里带值。
   */
  off.push(
    bindDropTarget(c, {
      kind: 'tag',
      targetId: (e) => dropAt(e).targetId,
      accept: (_tagId, e) => {
        const at = dropAt(e)
        // 同宿主判的是指针所在的原行，不是 dropAt 改写后的落点行：
        // 指针在宿主行下区时改写目标是下一行（多半是它的首个子块），
        // 按改写后的 id 判会把同宿主重排当跨块挂标签挂到子块上。
        const rawId = rowOf(e)?.dataset.blockId ?? null
        return at.targetId !== null && rawId !== null && rawId !== draggedTagHostId()
      },
      effect: () => 'copy',
      hint: (tagId) => t('ui.dnd.tagToBlock', { name: br.tagLabel?.(tagId) ?? tagId }),
      mark: (_tagId, e) => {
        const at = dropAt(e)
        at.to.showDropTarget(at.targetId ? at.to.rowEl(at.targetId) : null, at.targetId ? 'inside' : null)
      },
      unmark: () => br.clearDropTarget(),
      onDrop: (tagId, targetId) => {
        if (!targetId) return
        br.pasteTag?.({ kind: 'tag', ids: [tagId] }, [targetId])
      },
    }),
  )
  /**
   * **没被任何落点认领的内部拖拽，在编辑器面上必须吞掉**——落点拒绝只是「这次手势取消」，
   * 不能降级。非可编辑面上拒绝的后果只是「不亮」；但编辑器是 contenteditable，`.tx` 是
   * 平台原生插入口，无人认领的 `text/plain`（块 id／标签名）会被插进正文（真鼠标实测：
   * 标签拖到同行正文松手，名字插进正文中间、归属却没动）。
   * 判据只读事件本身：已被认领的落点在 `dragover`／`drop` 上都已 `preventDefault`
   * （`bindDropTarget` 接受分支同节点先跑，内层认领已 `stopPropagation`），能走到这里
   * 且仍未被 prevent 的就是残余；不重算 accept，不养第二份判据。注册在本文件两个
   * `bindDropTarget` 之后，正是为了让同节点监听先读到认领结果。
   * 外部纯文本与选区文本没有内部 MIME，照常走原生插入，不在这里。
   */
  on(c, 'dragover', (e: DragEvent) => {
    if (e.defaultPrevented || !hasInternalPayload(e.dataTransfer)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  })
  on(c, 'drop', (e: DragEvent) => {
    if (e.defaultPrevented || !hasInternalPayload(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
  })
  on(c, 'dragend', () => br.endDrag())

  return () => {
    pasteBindingActive = false
    for (const f of off) f()
    off.length = 0
  }
}

/** 事件落在哪一行（`.blk`；没有就是拖在空白处） */
function rowOf(e: DragEvent): HTMLElement | null {
  return (e.target as HTMLElement | null)?.closest<HTMLElement>('.blk') ?? null
}
