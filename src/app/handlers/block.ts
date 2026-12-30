/**
 * 结构类 handler：块自身的拆/并/缩进/增删，块选区，行内原子，区间格式，历史。
 *
 * 判据：它们动的是**编辑器里的那几块**，落点都是「当前块」。
 * 只经 `App` 门面改状态（`app.ed.*`），不碰 DOM。
 */
import { t } from '../../core/infra/msg.ts'
import {
  checkExternalUrl,
  hasBody,
  hasLiveChildren,
  hasRefFlavor,
  isBlankContent,
  isColorMarkValue,
  isHexColor,
  isJournalDate,
  journalDate,
  journalDateLabel,
  journalId,
  loneMediaLinkOf,
  plainLen,
  rejectText,
  resolveRef,
  todayISO,
} from '../../core/index.ts'
import { CODE_TYPE } from '../../core/index.ts'
import { MISSING_ASSET_HASH, SEED_ASSET_HASH } from '../../core/fixtures/assets.ts'
import type { App, Handler } from '../../core/infra/ports.ts'
import { buildCopyHtml, tagPayloadFromHtml } from '../../view/editor/clipboard-flavor.ts'
import { copySourceIdOf } from '../../view/editor/copy-text.ts'
import { openCodeEdit } from '../../view/editor/code-body.ts'
import { openAskRow } from '../../view/editor/code-projections/ask-row.ts'
import type { AdjacentMove } from '../../view/editor/block-selection.ts'
import { curBlock, idsOfThisCall, S, selectionOwns, targetBlock, targetIdsOf, targetsOfThisCall } from './shared.ts'

/**
 * 块复制的多味载体（引用意图）：正文味给外部应用，HTML 载荷给本应用
 * （软内 ⌘V 贴成引用）。
 *
 * 正文与序列化都交给门面（`copyBlocks`）：它先按 `needsDoc` 把子树补读全，
 * 再用导出的那个 Markdown 序列化器——同步读会静默少一截子树，那是复制不能接受的。
 * 引用味的 id 落**源**（露面复制不拿镜子自己当目标）。
 * 确认不弹话：被抄的行抖一下（`confirmGrab`，reduced-motion 退回提示）。
 */
const copyRefs = (app: App, ids: readonly string[], opts?: { move?: boolean; anchor?: string; plain?: boolean }): void => {
  const find = (id: string) => app.ed.store.find(id)
  /**
   * 引用味的 `ids` ＝**粘贴后新引用指向谁**（露面块落到源）；
   * 剪切味（`move`）的 `ids` ＝**这次要搬走的块行**（搬宿主行，不是搬源）。
   * 两个角色不能共用一个 id：镜像宿主与它的源不是同一块。
   */
  const refs = opts?.move ? [...ids] : ids.map((id) => copySourceIdOf(find(id), find)).filter((id) => id !== '')
  if (opts?.plain || refs.length === 0) {
    app.copyBlocks(ids)
    return
  }
  app.copyBlocks(ids, {
    refs: { ids: refs, ...(opts?.move ? { move: true } : {}), ...(opts?.anchor ? { anchor: opts.anchor } : {}) },
    label: null,
  })
  app.confirmGrab([...ids], t(opts?.move ? 'ui.toast.cutBlocks' : 'ui.toast.blockRefCopied'))
}
/**
 * 方向键三态 → 命令的「处理了吗」。
 *
 * 只有 `native`（块内行盒 / 交给浏览器跨到相邻正文行）才把键还回去；
 * `stop`（真边界、选区态没有定义的方向）算**处理了**：边界键的落点不该由浏览器决定。
 */
const arrowHandled = (r: AdjacentMove): boolean => r !== 'native'
/** 岛首行的源块是岛自己的根：向上越界的对象是这次露面，不是源树里不存在的上一行 */
const atEmbedIslandTop = (app: App): boolean => {
  const s = app.ed.sel
  if (!app.ed.embedHostId || !s || s.aBlock !== s.hBlock || s.aOff !== s.hOff || s.aOff !== 0) return false
  return app.ed.rows()[0]?.block.id === s.aBlock
}
/**
 * 位置命令该作用在**整组选区**上吗：没有显式目标（键位），或显式目标就在选区里
 * （多选菜单会把被右键的那一块灌进来——它命中的是选区）。
 * 显式目标在选区外 ⇒ 单块菜单（打开菜单时选区已被清掉，这条兜底不会误吞）。
 */
/**
 * 光标停在「某天唯一活着的空白块」边缘时返回那一天 id（仅非今天的 journal 天）。
 * 退格/Delete 与删除命令同一条语义：删最后一块＝删这一天；今天保持原行为（不删天）。
 */
const soleDeletableDayAtCaret = (app: App, edge: 'back' | 'forward'): string | null => {
  const s = app.ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return null
  const b = app.ed.store.find(s.aBlock)
  if (!b || !isBlankContent(b.content) || hasBody(b) || hasLiveChildren(b)) return null
  if (edge === 'back' ? s.aOff !== 0 : s.aOff !== plainLen(b.content)) return null
  const day = app.ed.soleDayOf(s.aBlock)
  if (!day || journalDate(day) === todayISO()) return null
  return day.id
}

export const STRUCT_HANDLERS: Record<string, Handler> = {
  /* ---- 结构 ---- */
  'core.editor/split-block': (_a, app) => {
    const id = curBlock(app)
    if (!id) return false
    if (app.ed.commitMirrorBodyEditing(id)) return true
    app.ed.struct.split(id, app.ed.caretOffset(), app.enterStyle())
    return true
  },
  // ⌘A：接管原生全选（系统键归命令表）——见 `view/editor.ts` 的 `selectAll` 注释
  'core.editor/select-all': (_a, app) => app.ed.selectAll(),
  'core.editor/backspace': (_a, app) => {    // 合并成 ⇒ 已处理；没合并 ⇒ **放行给浏览器**（原生删除：命名的威力在于**允许不处理**）
    if (app.ed.mirrorElementSelected() && app.ed.mirrorSel) {
      app.ed.removeMirrorReference(app.ed.mirrorSel)
      return true
    }
    const dayId = soleDeletableDayAtCaret(app, 'back')
    if (dayId) {
      app.deleteBlock(dayId)
      return true
    }
    return app.ed.struct.backspaceAtCaret()
  },
  // 与 ⌫ 同一条口径：块尾才接行；块内还有字时是「删下一个字符」，归原生
  'core.editor/forward-delete': (_a, app) => {
    if (app.ed.mirrorElementSelected() && app.ed.mirrorSel) {
      app.ed.removeMirrorReference(app.ed.mirrorSel)
      return true
    }
    const dayId = soleDeletableDayAtCaret(app, 'forward')
    if (dayId) {
      app.deleteBlock(dayId)
      return true
    }
    return app.ed.struct.forwardDeleteAtCaret()
  },
  /**
   * **缩进/反缩进**：一次调用作用于一块还是整组，只由 `idsOfThisCall` 回答。
   * 单块走 `struct`（一步 move、可 unfold），多块走批量（先算全部落点再一笔事务）；
   * 两条实现不同不是分叉的理由——「作用在谁身上」这一层只该有一份判据。
   */
  'core.editor/indent-block': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    if (ids.length > 1) return app.ed.bsel.indentSelectedBlocks(ids)
    app.ed.struct.indent(ids[0]!)
    return true
  },
  'core.editor/outdent-block': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    if (ids.length > 1) return app.ed.bsel.outdentSelectedBlocks(ids)
    app.ed.struct.outdent(ids[0]!)
    return true
  },
  /**
   * 上移/下移：有**显式目标**（块菜单灌进来的那一块）就只搬它；否则块选区在场时
   * 搬整组。少了这条，选区态下 `caretBlock()` 是 null，`targetBlock` 会退到
   * `rows()[0]`——一次「移选区」变成动屏幕第一行（安静的错目标）。
   */
  'core.editor/move-block-up': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    if (ids.length > 1) return app.ed.bsel.moveSelectedBlocks(-1, ids)
    app.ed.struct.move(ids[0]!, -1)
    return true
  },
  'core.editor/move-block-down': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    if (ids.length > 1) return app.ed.bsel.moveSelectedBlocks(1, ids)
    app.ed.struct.move(ids[0]!, 1)
    return true
  },
  'core.editor/toggle-collapse': (a, app) => {
    if (!S(a.blockId) && app.ed.mirrorElementSelected()) {
      app.toggleMirrorCollapse(app.ed.mirrorSel!)
      return true
    }
    const id = targetBlock(a, app)
    if (!id) return false
    app.ed.toggleCollapse(id)
    return true
  },
  'core.editor/toggle-children-collapse': (a, app) => {
    // 导轨点击带着显式 blockId（它不改光标，目标块不一定是聚焦块）；键位／面板走聚焦块
    const id = targetBlock(a, app)
    if (!id) return false
    app.ed.toggleChildrenCollapse(id)
    return true
  },
  'core.editor/duplicate-block': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    let duplicated = false
    app.runGroup(() => {
      for (const id of ids) if (app.duplicateBlock(id)) duplicated = true
    }, 'structural')
    if (!duplicated) return false
    app.toast(t('ui.toast.blockDuplicated'))
    return true
  },
  /**
   * **删除一块** —— 页／标签／日记／字段定义／内容块共用这一条。
   *
   * 对象只由「这一下作用在谁身上」决定：显式 target 优先，否则是光标所在的块。
   * 镜像宿主行（蓝框选中／首尾标题落点／展开根行）的删除对象是本处整行宿主，
   * 不是源块；子块仍按源子树自己的块操作——判据收在 `mirrorHostTargetId` 一份。
   * 怎么删、要不要确认、删完落到哪，全交给 `App.deleteBlock`。
   */
  /**
   * **删除＝一件事**：单块与块选区同一条命令（选区在场且这次调用没有点名别的块 ⇒ 删整组）。
   *
   * 合并的理由不是「少一条命令」，而是**同一个动作的两种规模**：目标集由调用方给
   * （`targetIds`，批量面已经按根去重）或由此刻的选区回答；两套命令会让同一行在
   * 两种选区下换一个名字、换一个位置，用户学到的就不是「删除」而是「删除的两种方言」。
   */
  'core.block/delete': (a, app) => {
    const explicit = targetIdsOf(a.targetIds).length > 0 || S(a.blockId) !== ''
    if (!explicit) {
      const host = app.ed.mirrorHostTargetId()
      const bsel = app.ed.bsel
      if (host && !bsel.hasBlockSelection() && bsel.textCoverageIds().length === 0) {
        if (app.ed.mirrorSel === host) app.ed.clearMirrorSelection()
        return app.deleteBlock(host)
      }
    }
    const t0 = targetsOfThisCall(a, app)
    if (!t0) return false
    /**
     * 块选区：装载根不删自己、只删它被选中的孩子（见 `deletionTargets`）。
     * 选区里有某天的唯一活子块时走 App 删除分派（删最后一块＝删这一天，今天仍拒绝）；
     * 其余选区照旧走选区那一份。
     */
    const isSelectionDelete =
      t0.from === 'selection' ||
      (t0.from === 'explicit' &&
        app.ed.bsel.hasBlockSelection() &&
        t0.ids.length > 0 &&
        t0.ids.every((id) => app.ed.bsel.inBlockSelection(id)))
    if (isSelectionDelete) {
      const ids = app.ed.bsel.selectedDeletionIds()
      if (ids.some((id) => app.ed.soleDayOf(id) !== null)) {
        app.ed.bsel.clearBlockSelection()
        return app.deleteBlocks(ids)
      }
      return app.ed.bsel.deleteSelectedBlocks()
    }
    if (t0.ids.length === 1) return app.deleteBlock(t0.ids[0]!)
    return app.deleteBlocks(t0.ids)
  },
  /**
   * 修一枚 dangling 引用：回收站里有目标 ⇒ 恢复；真没了 ⇒ 建同名块并把这一枚指过去。
   * 两条都在 `BlockEditor.repairRef` 里，判据只有那一份（菜单只负责显示哪一句文案）。
   */
  'core.editor/repair-ref': (a, app) => {
    const id = S(a.atomId)
    if (!id) return false
    const r = app.ed.repairRef(id)
    if (r === 'restored') app.toast(t('ui.toast.refRestored'))
    else if (r === 'repointed') app.toast(t('ui.toast.refRebuilt'))
    return r !== 'none'
  },
  /**
   * 从回收站恢复一块（回收站卡的「恢复」按钮与命令面板共用这一条）。
   *
   * 判据：恢复**不改变「它是哪一块」**——只摘掉删除标记，块回到原位。
   * 所以这里不新建块、不复制内容，也不改它的 id（引用它的地方会自己接回来）。
   */
  'core.block/restore': (args, app) => {
    const id = (args as { blockId?: string }).blockId
    if (!id) return false
    if (!app.ed.struct.restoreFromTrash(id)) return false
    app.toast(t('ui.toast.blockRestored'))
    return true
  },
  /**
   * 永久清除回收站条目（回收站卡的「清空」是唯一入口，确认框长在卡里——
   * 这条命令本身不带确认：从别处调它不会问）。
   *
   * 判据：purge **不进撤销栈**（不可逆是口径）——所以它不走编辑器写入口，
   * 走 `App.purgeTrash`（撤销/重做同一条 op 路：建 op → 应用 → 宣布 → 落盘）。
   * 清除要先补齐子树装载才能级联发账，完成与报数都在门面里（这里只说「开始清了」）。
   */
  'core.trash/purge': (args, app) => {
    const raw = (args as { ids?: string }).ids ?? ''
    const ids = raw.split(',').filter((s) => s !== '')
    if (ids.length === 0) return false
    app.purgeTrash(ids)
    return true
  },
  // 提及栏片段行的按钮与块菜单那一条都走这道门面；区间复核与「没转成」的实话在门面那一步
  'core.block/convert-mention': (a, app) => {
    // 菜单行不带参数：它问的是「光标正停在哪一处命中上」，与 ⌥ 单击同一份判据
    if (!a.blockId) {
      const hit = app.ed.mentionHitAtCaret()
      const id = app.ed.caretBlock()
      if (!hit || !id) return false
      return app.convertMention(id, hit.to, hit.start, hit.end)
    }
    return app.convertMention(S(a.blockId), S(a.to), Number(a.start), Number(a.end))
  },
  'core.editor/insert-block': (a, app) => {
    const id = targetBlock(a, app)
    if (!id) return false
    const text = S(a.text, '')
    const type = S(a.type, 'paragraph')
    // 显式「在下方新建块」要真的多一块；斜杠在空行上仍是原地换骨架
    const opts = a.reuseBlank === false ? { reuseBlank: false as const } : {}
    // 待办项是普通正文块 ＋ 内置勾选属性；不与任务状态 select 耦合
    if (type === 'todo') return app.ed.insert.insertChecklistAfter(id, text, opts) !== null
    // 分割线要的是分隔，不是给线起名：插入动作自己负责在它下面留一个落点
    if (type === 'divider') return app.ed.insert.insertDividerAfter(id)
    // 引文是行容器：抬头＋首行两块一笔；代码块仍是单块正文
    if (type === 'quote') {
      return app.ed.insert.insertQuoteAfter(id, S(a.variant, '') || undefined) !== null
    }
    if (type === 'code') {
      const lang = S(a.lang, '') || undefined
      // `text` 对代码块是**身体的初始文档**（图表插入的模板走这里），不是标题
      const template = S(a.text, '')
      const created = app.ed.insert.insertEditableTypeAfter(id, CODE_TYPE, lang, template === '' ? undefined : template)
      // 插入带着「要写」的显式意图：落块即进写态并聚焦（挂载一律读态的唯一例外）。
      // 判据只在 `openCodeEdit` 里写一份：插入内部的 renderAll 已把壳挂上（读态）⇒
      // 就地进；虚拟化挡在屏外时把意图留给挂载那一刻。
      // `ask`：不是要自己写，是要说需求让 AI 写
      if (created && a.ask === true) openAskRow(created)
      else if (created) openCodeEdit(created, app.ed)
      return created !== null
    }
    /**
     * 只认正文块。**未知类型不降级成段落**：命令面的 `enum` 只是元数据，
     * `invoke` 不会按它校验——放过去就会「插了一行普通文字」，
     * 而用户以为那个类型还在（删掉的入口不该变成另一种东西）。
     */
    if (type !== 'paragraph') return false
    app.ed.insert.insertBlockAfter(id, text, opts)
    return true
  },
  // 缺省目标取光标所在块（curBlock），不是「当前打开的那一屏」——
  // 日记流里 activeId 是第一个根，新块会飞到流顶部而不是光标处
  'core.editor/insert-block-before': (a, app) => {
    const id = targetBlock(a, app)
    if (!id) return false
    const opts = a.reuseBlank === false ? { reuseBlank: false as const } : {}
    return app.ed.insert.insertBlockBefore(id, opts) !== null
  },
  'core.editor/insert-child': (a, app) => {
    if (!S(a.blockId)) {
      // 蓝框与首尾格同义：子块建在源里，不把镜像拆回普通引用
      const host = app.ed.mirrorHostTargetId()
      if (host && app.ed.mirrorPlacementOf(host)?.insertChildInSource?.()) return true
    }
    const id = targetBlock(a, app)
    if (!id) return false
    return app.ed.insert.insertChild(id) !== null
  },
  'core.editor/insert-parent-sibling': (a, app) => {
    const id = targetBlock(a, app)
    if (!id) return false
    return app.ed.insert.insertParentSibling(id) !== null
  },
  'core.editor/clear-block': (_a, app) => {
    const id = curBlock(app)
    if (!id) return false
    app.ed.insert.setText(id, '')
    return true
  },
  'core.editor/insert-tag': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    if (!ids) return false
    const tag = S(a.tag, t('ui.arg.defaultTag'))
    // 整件事在门面里一次做完：ensureTag（可能写森林）＋ 写目标块的归属。
    // 标签标的是**整块**，目标集与其它块命令同一份判据（选区 / 跨块文字覆盖 / 单块）。
    app.insertTag(tag, ids)
    return true
  },
  /**
   * 划选气泡那一颗（一键默认）与「关联到…」选择器（带目标）共用这一条命令。
   * 选择器只报「指向谁／新建成什么」，选中的字仍由门面从模型选区现取并复核——
   * 浮层抢过焦点，把字塞进参数反而会在正文改动后写错区间。
   */
  'core.editor/selection-to-ref': (a, app) =>
    app.convertSelectionToRef({
      ...(S(a.to) ? { to: S(a.to) } : {}),
      ...(a.create === 'block' ? { create: 'block' as const } : {}),
    }),
  // 逃逸口：打开「关联到…」搜索窗（浮层归装配层，与 showRefPicker 同一条理由）
  'core.editor/pick-selection-ref': (_a, app) => {
    app.showSelectionRefPicker()
    return true
  },
  // 写备注：点名了某一块就写在那一块上；块选区态是一条备注锚 N 个整块；否则划选单块。
  // 锚与备注块在同一笔事务里；写作面＝就地浮窗（装配层开，handler 不碰 DOM）
  'core.notes/create': (a, app) => {
    const created = S(a.blockId)
      ? app.ed.wholeNote(S(a.blockId))
      : app.ed.bsel.hasBlockSelection()
      ? app.ed.createNoteFromBlockSelection()
      : app.ed.createNoteFromSelection()
    if (!created) return false
    const first = created.pairs[0]!
    app.openNotePopover({ noteId: created.noteId, blockId: first.block, annoId: first.anno })
    return true
  },
  // 删除备注：软删可撤销（⌘Z 回来）；边被索引摘除 ⇒ 标记与收集栏自动消失（读侧判活）
  'core.notes/delete': (a, app) => {
    const noteId = S(a.noteId)
    if (!noteId) return false
    app.ed.beginUndoEntry()
    app.ed.write((tx) => tx.remove(noteId))
    app.ed.finishUndoEntry('delete', Date.now())
    app.toast(t('ui.toast.noteDeleted'), 'ok')
    return true
  },
  /**
   * 复制成**文本记号** `((block-id))`：粘贴时会被解析成行内引用，也能被「粘贴为…」读成露面源。
   * 与 `copy-ref`（引文快照 JSON）分开：那个是给人看的引文，这个是给库内粘贴用的指针。
   */
  /** `((id))` 记号：单块／块选区同一行（批量面给 `targetIds`；多块就是多行记号） */
  'core.editor/copy-block-ref': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    copyRefs(app, ids)
    return true
  },
  /**
   * 与 `((id))` 那一味分开：这里复制的是**给外部用的跨库 URL**。
   * 露面块落源 id（拿镜子自己当目标会指向不存在的一块），其余交给门面异步收尾。
   */
  'core.editor/copy-block-url': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    // 多个目标各给一条跨库链接，一行一条（粘贴时每条各自成一块）
    const find = (id: string) => app.ed.store.find(id)
    const urls = ids
      .map((id) => copySourceIdOf(find(id), find))
      .filter((src) => src !== '')
    if (urls.length === 0) return false
    app.copyBlockUrl(urls)
    return true
  },
  /**
   * 复制块（块上 ⌘C，光标无划选／块选区都归它）：多味载体——
   * 软内 ⌘V 贴成引用（HTML 载荷），软外 ⌘V 贴出正文（text/plain）。
   * 划选文本的 ⌘C 不归这里：选区非空时键位不命中，原生复制原样保留。
   */
  /**
   * 复制块（块上 ⌘C，光标无划选／块选区都归它）：多味载体——
   * 软内 ⌘V 贴成引用（HTML 载荷），软外 ⌘V 贴出正文（text/plain）。
   * 划选文本的 ⌘C 不归这里：选区非空时键位不命中，原生复制原样保留。
   *
   * 落点判据只有一条：**这次调用点名了哪几块**——显式目标（块菜单／记录面／批量面）
   * 优先，否则由选区快照回答（块选区多块 / 光标单块）。正文由门面按 `needsDoc`
   * 补读后序列化，记录面不用另写一条复制路径。
   */
  'core.editor/copy-block': (a, app) => {
    /**
     * 键位路径的特殊之处在于**它不是「对一块」**：光标态复制要靠 `copySnapshot()`
     * （它同时带出编辑器自己算好的软内/软外载荷），而块选区与显式目标都是「一组 id」。
     * 所以这里先问选区/显式目标；都没有才交给快照——两个来源合起来仍是同一份判据，
     * 只是快照那一档的**载荷形状**由编辑器给。
     */
    if (targetIdsOf(a.targetIds).length === 0 && !selectionOwns(a, app)) {
      const snap = app.ed.clip.copySnapshot()
      if (!snap) return false
      copyRefs(app, snap.blockIds)
      return true
    }
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    copyRefs(app, ids)
    return true
  },
  /**
   * 复制份（块上 ⌘⇧C／划选外的情况）：只写正文味、不带引用意图——
   * 软内软外 ⌘V 行为一致，贴出来都是新块。与 ⌘C 是同一动作的两个身份档。
   */
  'core.editor/copy-block-text': (a, app) => {
    const ids = idsOfThisCall(a, app)
    if (!ids) return false
    // 与 ⌘C 同一条确认通道（行抖，reduced-motion 退回提示）——抓的是同一块，不按味分通道
    app.copyBlocks(ids)
    app.confirmGrab(ids, t('ui.toast.blocksCopied'))
    return true
  },
  /** 划选 ⌘⇧C：块引＋静态锚文本（划选文本是这一处的显示名；源块改文锚不跟） */
  'core.editor/copy-ref-anchor': (_a, app) => {
    const snap = app.ed.clip.anchorSnapshot()
    if (!snap) return false
    const html = buildCopyHtml(snap.text, { ids: [snap.id], anchor: snap.text })
    app.copyFlavors(
      { text: snap.text, html, clip: { ids: [snap.id], anchor: snap.text } },
      t('ui.toast.refCopied'),
    )
    return true
  },
  /**
   * 剪切块（块选区 ⌘X；光标态 ⌘X 与 ⌘C 同判据——塌缩光标下原生文本剪切无事可做，
   * 剪整块才是有用的那一个）：引用味＋移动意图。⌘X 本身不动文档——移动发生在
   * 粘贴那一刻（一笔事务，id 不变、可反复贴）；划选态键位不命中 ⇒ 原生文本剪切照旧。
   * 成功不弹提示：被抓的行抖一下（`confirmGrab`）就是反馈；失败照常有警告。
   */
  'core.editor/cut-blocks': (a, app) => {
    /**
     * 剪切的落点与复制同一条判据：显式目标／块选区／跨块文字覆盖都给一组 id；
     * 都没有才问编辑器自己的快照（光标塌缩态）。多选菜单会灌被右键那一块的
     * blockId——它在选区里时按整组，不是只剪这一块。
     */
    const ids = idsOfThisCall(a, app)
    const snap = ids ? { blockIds: ids } : app.ed.clip.copySnapshot()
    if (!snap) return false
    copyRefs(app, snap.blockIds, { move: true })
    return true
  },
  /** 块选区态的 ⌘V：没有光标，粘贴的东西作为新块落在选区后面（与 paste 事件同一份编辑器实现） */
  'core.editor/paste-into-selection': (_a, app) => {
    void app.readFlavors().then(({ refs, text, html, fromMd, uriList, files }) => {
      /**
       * 块选区态的 ⌘V 走键位命令，不派 paste 事件 ⇒ 标签载荷必须在这里先分流。
       * 目标就是这批选中的块，不再落新块；其余载荷照旧走块粘贴。
       */
      const tag = tagPayloadFromHtml(html)
      if (tag) {
        app.pasteTag(app.ed.selectionTargetIds(), tag)
        return
      }
      // 与 paste 事件同序：有文件先收文件（只读文字会让截图静默消失）
      const last = app.ed.bsel.selectedRootIds().at(-1)
      if (files.length > 0 && last !== undefined) {
        void app.insertDroppedFiles(files, undefined, { afterBlock: last })
        return
      }
      const r = app.ed.clip.pasteIntoSelection(refs, text, html, fromMd ? { force: 'markdown', uriList } : { uriList })
      if (r === 'gone') app.toast(t('ui.toast.moveSourceGone'), 'warn')
    }).catch(() => app.toast(t('err.clipboardFailed'), 'warn'))
    return true
  },

  /**
   * 显式 Markdown 粘贴：无条件结构化（弱信号文本也管用，这正是它与默认 ⌘V 的分工——
   * 默认链只认整段演示了语法的强信号文档，判据在 core）。
   * 剪贴板文本由门面读，落点与一笔撤销在编辑器里判；不支持的语法只给一句实话。
   */
  'core.editor/paste-markdown': (_a, app) => {
    void app
      .readText()
      .then((text) => {
        if (text.trim() === '') {
          app.toast(t('err.markdownEmpty'), 'warn')
          return
        }
        const r = app.ed.clip.pasteMarkdown(text)
        if (r.refused) app.toast(t('err.markdownRefused'), 'warn')
        else if (r.unsupported.length > 0) app.toast(t('ui.toast.markdownPartial'), 'info')
      })
      .catch(() => app.toast(t('err.clipboardFailed'), 'warn'))
    return true
  },
  /**
   * 字面逃生口：默认 ⌘V 对强信号 Markdown 升级结构化，这条命令强制走字面链
   * （`pasteAt` 与打字同档，含区间替换与按行拆块）。无默认键位——它是
   * 智能档的对偶出口，不是日常动作；需要时在设置里自配键。
   */
  'core.editor/paste-plain': (_a, app) => {
    const ed = app.ed
    const viewEpoch = ed.viewEpoch
    const destination = ed.bsel.hasBlockSelection()
      ? { kind: 'blocks' as const, ids: [...ed.bsel.selectedRootIds()] }
      : { kind: 'text' as const, target: ed.clip.pasteTarget() }
    void app
      .readText()
      .then((text) => {
        if (app.ed !== ed || ed.viewEpoch !== viewEpoch) return
        if (text.trim() === '') {
          app.toast(t('err.markdownEmpty'), 'warn')
          return
        }
        // 块选区态与 ⌘V 同落点（选区后逐行字面块），不走光标拼接——两态共用同一条「字面」语义。
        if (destination.kind === 'blocks') {
          const currentIds = ed.bsel.hasBlockSelection() ? ed.bsel.selectedRootIds() : []
          if (
            currentIds.length !== destination.ids.length ||
            currentIds.some((id, i) => id !== destination.ids[i])
          ) return
          if (ed.clip.pasteIntoSelection(null, text, '', { force: 'plain' }) === 'gone') {
            app.toast(t('ui.toast.moveSourceGone'), 'warn')
          }
          return
        }
        if (ed.bsel.hasBlockSelection()) return
        if (!destination.target) {
          app.toast(t('err.markdownRefused'), 'warn')
          return
        }
        const { target } = destination
        ed.clip.pasteAt(target.blockId, target.offset, text, target.cut, { expectedTarget: target })
      })
      .catch(() => app.toast(t('err.clipboardFailed'), 'warn'))
    return true
  },
  /**
   * 批量复制：`text` ＝大纲 Markdown（子树随块、可回粘成树）；`refs` ＝引用味。
   *
   * 序列化交给 core 的 `markdownOutlineOfRoots`——与「复制为 Markdown（大纲）」
   * 同一份渲染器，批量路径不再自己拼文本（自己拼的版本既丢子块、也不是 Markdown）。
   */
  'core.selection/clear': (_a, app) => {
    const had = app.ed.bsel.hasBlockSelection()
    app.ed.bsel.exitBlockSelection()
    return had
  },
  'core.selection/select-all-blocks': (_a, app) => app.ed.bsel.selectAllBlocks(),
  'core.selection/select-block': (_a, app) => {
    if (app.ed.mirrorSel !== null) {
      app.ed.clearMirrorSelection()
      return true
    }
    if (app.ed.mirrorBody) {
      // 镜像源内 Esc：退出编辑；折叠镜像交回同一宿主蓝框，展开态保持只清残留
      app.ed.exitMirrorBodyEditing()
      return true
    }
    return app.ed.bsel.selectFromCurrentSelection()
  },
  'core.selection/focus-first': (_a, app) => app.ed.bsel.focusFirstSelected(),
  'core.selection/extend-up': (a, app) => {
    const dir = Number(a.dir) === 1 ? 1 : -1
    const host = app.ed.embedHostId
    const s = app.ed.sel
    // 岛首行的源块是岛自己的根，没有上一行可扩；越界的对象是这次露面本身
    if (host && dir < 0 && s && s.aBlock === s.hBlock && s.aOff === s.hOff && s.aOff === 0) {
      return app.selectEmbedHost(host)
    }
    return app.ed.bsel.extendBlockSelection(dir)
  },
  'core.selection/extend-down': (a, app) => app.ed.bsel.extendBlockSelection(Number(a.dir) === -1 ? -1 : 1),

  'core.selection/move-up': (_a, app) => {
    if (app.ed.bsel.hasBlockSelection()) return arrowHandled(app.ed.bsel.moveAdjacentBlock(-1))
    if (app.ed.mirrorSel !== null) return arrowHandled(app.ed.bsel.moveAdjacentBlock(-1))
    if (atEmbedIslandTop(app)) {
      if (app.ed.leaveEmbedEdge?.(-1)) return true
      return app.selectEmbedHost(app.ed.embedHostId!)
    }
    return arrowHandled(app.ed.bsel.moveAdjacentBlock(-1))
  },
  'core.selection/move-down': (_a, app) => arrowHandled(app.ed.bsel.moveAdjacentBlock(1)),
  'core.mirror/edit-title': (_a, app) => {
    const id = app.ed.mirrorSel
    if (!id) return false
    return app.editMirrorTitle(id)
  },
  'core.mirror/open-target': (a, app) => {
    const id = app.ed.mirrorSel
    if (!id) return false
    return app.openMirrorTarget(id, S(a.place) === 'tab' ? 'tab' : 'center')
  },
  'core.mirror/enter-edge': (a, app) => {
    const id = app.ed.mirrorSel
    if (!id) return false
    return app.enterMirrorEdge(id, S(a.edge) === 'head' ? 'head' : 'tail')
  },
  /* ---- 行内原子 ---- */
  'core.editor/insert-page-ref': (a, app) => {
    const pageId = S(a.pageId)
    if (!pageId) {
      app.showRefPicker()
      return true
    }
    const target = app.listRefTargets().find((t) => t.id === pageId)
    if (!target) return false
    // 标签行的引用是「提及这个标签」（`#名`）：显示名跟随目标，不收显式显示名。
    const flavor = target.kind === 'tag' ? 'tag' : undefined
    const anchor = flavor === undefined ? S(a.anchor).trim() : ''
    app.ed.insert.insertRef({
      to: target.id,
      label: target.title || t('ui.page.untitled'),
      ...(flavor === undefined ? {} : { flavor }),
      ...(anchor === '' ? {} : { anchor }),
    })
    return true
  },
  /**
   * 日期引用：目标＝那天的 journal 块（身份由日期确定性派生）。
   *
   * · 不带 `date` ⇒ 开日历选择器（`App.showDatePicker`）；带 ⇒ 直接插。
   * · **不物化那一天**：`to` 先写派生 id，`date` 兜底显示与点击；那天将来写出来时
   *   用同一个 id 自动接上。只有显式打开/落笔才会创建块。
   * · `label` 只是 dangling 兜底快照；显示名走日期投影。
   */
  'core.editor/insert-date-ref': (a, app) => {
    const date = S(a.date)
    if (!date) {
      app.showDatePicker()
      return true
    }
    if (!isJournalDate(date)) return false
    app.ed.insert.insertRef({ to: journalId(date), label: journalDateLabel(date), date })
    return true
  },
  /**
   * 字面文本插入（机器/命令面）：替换当前选区、一笔撤销、光标落尾。
   *
   * `{{…}}` 模板由自动化步骤渲染——这条裸命令只收已经渲染好的字面文本，
   * 不读剪贴板、不读时钟（机器调用方给什么就插什么）。
   */
  'core.editor/insert-text': (a, app) => {
    const text = S(a.text)
    return text !== '' && app.ed.insert.insertTextAt(text)
  },
  'core.editor/insert-image': (a, app) => {
    /**
     * **没有 `preset` ⇒ 真入口**：选一张图（隐藏的 file input）→ 校验 → 入库 → 按捕获点插 run。
     * 这段时序是异步的（算 hash、写字节、读尺寸），所以只能交给门面：
     * 命令 handler 同步返回 `handled`，它拿不到「入库回来之后」那一刻。
     *
     * **有 `preset` ⇒ 验收/演示入口**：直接插种子里的样本（`ready`）或刻意缺失的地址
     * （`missing`）。冒烟用它验「缺失态长什么样」，不需要真的去挑一张图。
     */
    const preset = a.preset === undefined ? undefined : S(a.preset, 'ready')
    if (preset === undefined) {
      app.pickImage()
      return true
    }
    // 尺寸不在这里：一份字节多大由资产索引回答（见 `AssetRun`）
    app.ed.insert.insertAsset(preset === 'missing' ? MISSING_ASSET_HASH : SEED_ASSET_HASH, {
      label: preset === 'missing' ? t('ui.sample.assetMissingName') : t('ui.sample.assetReadyName'),
    })
    return true
  },

  /**
   * **插入媒体/文件块**（唯一块级入口）：
   *   · 不带 url/pick ⇒ 在落点建一个无来源草稿块并聚焦原地输入框；
   *   · 带 url ⇒ 远程媒体块（机器接口与链接变身走这一支）；
   *   · 带 pick ⇒ 选本地文件（`owned` 复制入库／`external` 只引用）。
   *
   * 人走的那条同样先问后建块：不会留下一个空壳块等用户贴 URL。
   */
  'core.editor/insert-media': (a, app) => {
    const id = targetBlock(a, app)
    if (!id) return false
    if (a.url !== undefined) return app.insertMedia({ afterId: id, url: S(a.url) })
    if (a.pick === 'owned' || a.pick === 'external') {
      app.pickMediaFile(id, a.pick)
      return true
    }
    const made = app.ed.insert.insertMediaDraftAfter(id)
    if (made === null) return false
    app.focusMediaInput(made)
    return true
  },
  /** 并入资产库／改为引用：换来源是一笔撤销，字节搬运在装配层（门面）异步完成 */
  'core.editor/asset-into-library': (a, app) => {
    void app.copyAssetIntoLibrary(a.blockId === undefined ? '' : S(a.blockId))
    return true
  },
  'core.editor/asset-reference-locally': (a, app) => {
    void app.referenceAssetLocally(a.blockId === undefined ? '' : S(a.blockId))
    return true
  },

  /**
   * **插入行内数学式**：先插一枚空源 run，再打开源编辑器。
   *
   * 空源不是「没有公式」，是「还没写」——与空代码块同一条；源编辑器是唯一入口，
   * 建出来就把焦点放进去，用户不用再找一次「哪里能写」。
   */
  'core.editor/insert-math': (a, app) => {
    /**
     * **人走的入口先开表单，提交才插**：空原子留在句子里比没有更糟
     * （实测取消后模型多一枚 `tex:''`，屏幕上出现“添加公式”死原子）。
     * 机器接口/验收带 `tex` 时才直接写。
     */
    if (a.tex === undefined) {
      app.showMathComposer('inline')
      return true
    }
    const blockId = S(a.blockId)
    const rawOffset = typeof a.offset === 'number' ? a.offset : Number(a.offset)
    const runId =
      blockId !== '' && Number.isFinite(rawOffset)
        ? app.ed.insert.insertMathAt(blockId, rawOffset, S(a.tex))
        : app.ed.insert.insertMathAtCaret(S(a.tex))
    return runId !== null
  },

  /** 把正文里一枚远程媒体链接（或整行只有它一条的块）变成 `core/asset` 媒体块 */
  'core.link/to-media': (a, app) => {
    if (a.atomId !== undefined) {
      const hit = app.ed.findRun(S(a.atomId))
      if (!hit || hit.run.t !== 'link') return false
      return app.insertMedia({ linkId: hit.run.id, url: hit.run.url })
    }
    if (a.blockId === undefined) return false
    const b = app.ed.store.find(S(a.blockId))
    const link = b ? loneMediaLinkOf(b) : null
    if (!b || link === null) return false
    const run = b.content.find((r) => r.t === 'link')
    if (!run || run.t !== 'link') return false
    return app.insertMedia({ linkId: run.id, url: link.url })
  },

  /**
   * **插入数学块**：空行原地变身、有内容在下面新建（与代码/图片块同一条落点）。
   * 人走的入口先开表单，提交才建块；机器接口带 `tex` 时直接建。
   */
  'core.editor/insert-math-block': (a, app) => {
    const id = targetBlock(a, app)
    if (!id) return false
    if (a.tex === undefined) {
      app.showMathComposer('block', id)
      return true
    }
    return app.ed.insert.insertMathBlockAfter(id, S(a.tex)) !== null
  },

  /**
   * 外链：给 `url` ⇒ 直接插（机器接口与验收走这一条）；不给 ⇒ 开输入框（人走的入口）。
   *
   * ⚠️ 协议白名单在这里**先判一次**：插入与打开是外链仅有的两个出口，
   *    两个都判、判据只有 `core/link.ts` 那一份，就不会出现「能插进去但打不开」的链接。
   */
  'core.editor/insert-link': (a, app) => {
    if (a.url === undefined) {
      app.showLinkComposer()
      return true
    }
    const chk = checkExternalUrl(S(a.url))
    if (!chk.ok) {
      app.toast(rejectText(chk), 'warn')
      return true
    }
    const text = a.text === undefined ? undefined : S(a.text)
    return app.ed.insert.insertLink({ url: chk.url, ...(text === undefined ? {} : { text }) }) !== null
  },

  /**
   * **锚文本**（这一处引用显示什么）：`text` 为空串 ⇒ 删掉这个键 ⇒ 回到「跟随目标现算」。
   *
   * ⚠️ 入口只有 ⌥ 浮层那一个输入框（正文流里的原子不可编辑），
   *    命令化是为了让撤销与落盘走同一条路，不是为了给人第二个入口。
   */
  'core.editor/set-anchor': (a, app) => app.ed.setRunAnchor(S(a.atomId), S(a.text)),

  /**
   * **改一枚外链**：显示文字与地址一起写。
   *
   * 地址先过白名单（与插入、打开共用 `core/link.ts`）：非法地址不写模型，
   * 但**给一句话**——静默拒绝会让用户以为自己没按到。
   */
  'core.editor/set-link': (a, app) => {
    const id = S(a.atomId)
    if (!id) return false
    const hit = app.ed.findRun(id)
    if (!hit || hit.run.t !== 'link') return false
    const chk = checkExternalUrl(a.url === undefined ? hit.run.url : S(a.url))
    if (!chk.ok) {
      app.toast(rejectText(chk), 'warn')
      return true
    }
    const text = a.text === undefined ? hit.run.v : S(a.text)
    return app.ed.setRunLink(id, { url: chk.url, text })
  },

  'core.editor/selection-to-math': (_a, app) => app.ed.selectionToMath(),
  'core.editor/open-math': (a, app) => {
    const id = targetBlock(a, app)
    return id ? app.openMathEditor(id) : false
  },

  /** 数学式的 TeX 源：一条命令、一笔事务、一次撤销（浮层是唯一入口） */
  'core.block/set-math-body': (a, app) => {
    const id = targetBlock(a, app)
    return id ? app.ed.setMathBody(id, S(a.tex)) : false
  },
  'core.editor/set-math': (a, app) => app.ed.setRunMath(S(a.atomId), S(a.tex)),

  /** 行内原子 → 纯文本：字留在原处，取消的是它作为一个对象的身份 */
  'core.editor/atom-to-text': (a, app) => app.ed.runToText(S(a.atomId)),
  /** 引用 → 目标文本 + 标记引用：文字留在原处，指向源的边也留着（一笔事务） */
  'core.editor/atom-to-text-alias': (a, app) => app.ed.insert.runToTextAlias(S(a.atomId)),
  /** `#` 提及 → 普通引用：摘掉种类记号，显示名从此可以就地改 */
  'core.editor/mention-to-ref': (a, app) => app.ed.insert.mentionToRef(S(a.atomId)),
  /**
   * **复制这一处引用**：文本味与载荷都带上**这一处的显示名**（anchor），
   * 贴回 Qua 还是同一处（目标＋显示名）；贴到外部得到眼前这段字。
   * `#` 提及不带 flavor 载荷，暂不走这条（会静默丢 `#`）。
   */
  'core.editor/copy-atom-ref': (a, app) => {
    const runId = S(a.atomId)
    if (!runId) return false
    const hit = app.ed.findRun(runId)
    if (!hit || hit.run.t !== 'ref' || hasRefFlavor(hit.run) || !hit.run.to) return false
    if (!app.ed.store.find(hit.run.to)) return false
    const view = resolveRef((id) => app.ed.store.find(id), hit.run)
    const text = view.label
    if (text === '') return false
    const anchor = (hit.run.anchor ?? '').trim()
    const ref = { ids: [hit.run.to], ...(anchor === '' ? {} : { anchor }) }
    app.copyFlavors({ text, html: buildCopyHtml(text, ref), clip: ref }, t('ui.toast.refCopied'))
    return true
  },
  /** 应用子块：把目标子块复制到宿主下（`text` 快照递归 / `ref` 直接子块引用） */
  'core.editor/apply-ref-children': (a, app) =>
    app.ed.insert.applyRefChildren(S(a.atomId), S(a.mode) === 'ref' ? 'ref' : 'text'),
  /** 与原块交换：只换两行（子块留原位）/ 连同子树 */
  'core.editor/swap-ref-host': (a, app) =>
    app.ed.insert.swapRefHost(S(a.atomId), S(a.mode) === 'subtree' ? 'subtree' : 'row'),

  /**
   * 打开一枚外链：`atomId` ⇒ 去正文里读它**此刻**的 url（run 是唯一事实源，
   * 浮层上显示的那一份是它的投影）。点与浮层的「打开」按钮共用这一条命令。
   */
  'core.link/open': (a, app) => {
    const atomId = S(a.atomId)
    if (!atomId) return false
    const hit = app.ed.findRun(atomId)
    if (!hit || hit.run.t !== 'link') return false
    return app.openExternal(hit.run.url)
  },

  /**
   * 取这一枚外链网页的标题（显式动作）：命令只做目标存在与链接形状的准入；
   * 联网是异步的，时序、目标未变校验与写回全在装配层（`fetchLinkTitle`）。
   */
  'core.link/fetch-title': (a, app) => {
    const atomId = S(a.atomId)
    if (!atomId) return false
    const hit = app.ed.findRun(atomId)
    if (!hit || hit.run.t !== 'link') return false
    return app.fetchLinkTitle(atomId)
  },

  /* ---- 区间格式 ---- */
  'core.editor/remove-atom': (a, app) => {
    const id = S(a.atomId)
    if (!id) return false
    // 摘标签可能要提示「清理它带来的值」⇒ 走门面，而不是直接调编辑器
    app.removeAtom(id)
    return true
  },
  'core.anno/toggle-bold': (_a, app) => {
    app.ed.toggleMark({ bold: true })
    return true
  },
  'core.anno/toggle-italic': (_a, app) => {
    app.ed.toggleMark({ italic: true })
    return true
  },
  /**
   * ⌘E 有**两义**：
   *   · 有选区 ⇒ 高亮（背景黄槽），再按一次取消（键位沿用旧版）；
   *   · 塌缩光标 ⇒ **通用出口**：不论这一截带的是高亮／删除线／下划线／文字色哪一种，
   *     都让下一笔落在格式之外。用户点名要一个键记，不为每种格式各背一个。
   * 出口的判据与落点在编辑器里（`exitCaretMarks`），这里只做分流。
   */
  'core.anno/toggle-highlight': (_a, app) => {
    if (app.ed.exitCaretMarks()) return true
    app.ed.toggleMark({ bg: 'yellow' })
    return true
  },
  'core.anno/toggle-code': (_a, app) => {
    app.ed.toggleMark({ code: true })
    return true
  },
  'core.anno/toggle-underline': (_a, app) => {
    app.ed.toggleMark({ underline: true })
    return true
  },
  'core.anno/toggle-strike': (_a, app) => {
    app.ed.toggleMark({ strike: true })
    return true
  },
  // 色板的两个轴：值必须是登记过的槽名或 hex（自由色，与块身份色同口径），非法值直接拒（不静默写进正文）
  'core.anno/set-ink': (a, app) => {
    const slot = S(a.slot)
    if (!isColorMarkValue(slot)) return false
    app.ed.toggleMark({ ink: isHexColor(slot) ? slot.toLowerCase() : slot })
    return true
  },
  'core.anno/set-bg': (a, app) => {
    const slot = S(a.slot)
    if (!isColorMarkValue(slot)) return false
    app.ed.toggleMark({ bg: isHexColor(slot) ? slot.toLowerCase() : slot })
    return true
  },
  'core.anno/clear-marks': (_a, app) => {
    app.ed.clearMarksAtSel()
    return true
  },
  // 值轴入口：只切气泡的展开态（不写库、不进撤销）；同一轴再点由装配层收起
  'core.anno/pick-ink': (_a, app) => { app.toggleColorAxis('ink'); return true },
  'core.anno/pick-bg': (_a, app) => { app.toggleColorAxis('bg'); return true },

  /* ---- 历史 ---- */
  'core.history/undo': (_a, app) => {
    app.ed.undoStep()
    return true
  },
  'core.history/redo': (_a, app) => {
    app.ed.redoStep()
    return true
  },
  'core.history/back': (_a, app) => app.historyBack(),
  'core.history/forward': (_a, app) => app.historyForward(),
}
