/**
 * 结构操作：拆块（Enter）／合并（Backspace）／缩进与反缩进／换位／多块拖拽落点／
 * 复制／软删／回收站恢复／可写容器补空格。
 *
 * 从 BlockEditor 拆出的协作对象：没有自有状态，全部经 `ed`。落点全部由
 * `core` 的 `*Move` 纯函数算（一个真相），这里只决定**谁来写**与**怎么收尾**
 * （`structTail` 管光标与重画）；每条「撤销一次全回」的纪律跟着方法走。
 */
import {
  canWriteText,
  blankLineAfterLabelPlan,
  clearChecklistState,
  descendants,
  emptyLabelSelfBackspacePlan,
  isChecklistBlock,
  setChecklistState,
  hasBody,
  cloneSubtree,
  enterPlan,
  flatten,
  isDescendantOf,
  locateAll,
  canRestoreAtOrigin,
  hasIdentity,
  hasLiveChildren,
  indentMove,
  isDeleted,
  isLabelLine,
  isQuoteContainer,
  removableBySplice,
  isJournal,
  locate,
  mergeIntoNextPlan,
  mergeIntoPrevPlan,
  mkBlock,
  applyDefaultStyle,
  copyStyleToNewBlock,
  startOf,
  styleOf,
  START_PROP,
  moveStaysInside,
  normSel,
  outdentMove,
  prevLiveSibling,
  prevPlaceholder,
  siblingMove,
  splitPropsForEnter,
  dropRestoreMove,
  typeDeclOf,
  unfoldBlock,
  writeBlockContent,
  type Block,
  type EnterStyle,
  type Located,
  type MergePlan,
  type MovePlan,
} from '../../core/index.ts'
import { mapAnnos, splitAnnos } from '../../core/model/annos.ts'
import { plainLen, spliceRuns, splitRuns } from '../../core/model/runs.ts'
import type { Tx } from '../../core/kb/types.ts'
import { applyMergePlanInTx } from '../../core/kb/merge.ts'
import type { BlockEditor } from './editor.ts'
import { cardEnter } from './card-ops.ts'
import { tryDividerMarker, tryFenceMarker } from './input-rules.ts'
import { captureIndentMotion, type IndentMotion } from './indent-motion.ts'
import { withEditMotion } from './edit-motion.ts'

const moveRunIsAt = (
  locations: readonly (Located | undefined)[],
  parentId: string | null,
  index: number,
): boolean =>
  locations.length > 0 &&
  locations.every((loc, i) => loc !== undefined && (loc.parent?.id ?? null) === parentId && loc.index === index + i)

export class StructOps {
  private readonly ed: BlockEditor

  constructor(ed: BlockEditor) {
    this.ed = ed
  }


  split(id: string, offset: number, style: EnterStyle = 'roam'): void {
    withEditMotion(this.ed, () => this.splitAt(id, offset, style))
  }

  private splitAt(id: string, offset: number, style: EnterStyle): void {
    /**
     * **编辑边界**：Enter 就是离开这一行 ⇒ 先把这次正文改动当改名交出去。
     * 拒绝时正文已回滚，拆点要收回到新正文长度之内（否则会按旧长度切开一行短文本）。
     */
    this.ed.commitEdit(id)
    const loc = locate(this.ed.doc, id)
    if (!loc) return
    /**
     * **围栏记号（Enter 边界）**：这一行恰好是 ` ```lang ` ⇒ 换成代码块，光标进岛，
     * 不拆块。为什么边界是 Enter 而不是「敲完 ` ``` ` 就变」：围栏后面还能跟语言
     * （空格之后照样能补 `js`），只有 Enter 才宣告「语言到此为止」。
     *
     * 放在引述容器分支**之前**：` ``` ` 不可能是引述抬头，先判更省一层。
     */
    if (tryFenceMarker(this.ed, id, offset)) return
    /**
     * **分割线记号（Enter 兜底）**：这一行恰好是 `---`／`***`／`___`（≥3）
     * ⇒ 换成分割线、光标落到下面新留的空行，不按「拆成两行」处理。逐字打的
     * 路径上第三笔已在 `beforeinput` 转走（见 `tryImmediateDividerMarker`）；
     * 走到这里的只剩整串到达的行。围栏仍是纯 Enter 边界：它后面还能跟语言。
     */
    if (tryDividerMarker(this.ed, id, offset)) return
    if (cardEnter(this.ed, id, offset)) return
    /**
     * **标题不是正文的行不拆标题**：字段定义的名字 / 日记投影（正文不是内容），
     * 以及**有身体的块**（查询/自动化/代码/露面）——后者的那一行是它们的标题，
     * 正文（条件、代码文档、目标）在别的槽里。拆标题要么被内容闸拦下（前者），
     * 要么得到一个共享/搬走了身体的怪块（后者：`_code` 这类身体属性会随前半走）。
     * **标签行**（分割线的说明）同理：它是整条线的标签，不是一段可拆的正文。
     * 三种块同一条口径：Enter ＝ **在下方新建一块**，原行一个字节不动。
     * 落点走 `insertBlockAfter` 那一份（不在这里再算一遍兄弟位）。
     */
    // 引述抬头是行容器：Enter 在容器里落下一行（子块），不是在容器外插兄弟
    if (isQuoteContainer(loc.block)) {
      this.ed.insert.insertChild(id)
      return
    }
    if (!canWriteText(loc.block) || hasBody(loc.block) || isLabelLine(loc.block)) {
      this.ed.insert.insertBlockAfter(id, '', { reuseBlank: false })
      return
    }
    /**
     * **聚焦根是段落时，Enter 会造首个子块**（根没有兄弟位）——p 是叶子，先问一次
     * 「转为列表项并继续」。非根段落 Enter 只造同级，不受这条闸。
     */
    if (loc.parent === null && this.ed.requestParagraphParent(loc.block, () => this.split(id, offset, style))) return
    this.ed.beginUndoEntry()
    /**
     * **同块选区 + Enter = 先删选区，再在选区起点拆**（只做无角色的普通内容块；
     * 跨块选区与页名等身份块仍走原行为）。删除与拆分在**同一笔**里落。
     */
    const sel = this.ed.sel
    const cut =
      loc.parent !== null && !hasIdentity(loc.block) && sel && sel.aBlock === id && sel.hBlock === id && sel.aOff !== sel.hOff
        ? { from: Math.min(sel.aOff, sel.hOff), to: Math.max(sel.aOff, sel.hOff) }
        : null

    const out = this.ed.write((tx) => this.splitTx(tx, id, offset, cut, style))
    if (!out) {
      this.ed.abortUndoEntry()
      return
    }
    this.ed.structTail(out.caret ?? null)
  }

  /**
   * **一次回车 ＝ 一笔事务**：同块选区删除、结构拆分共用这一笔。
   *
   * 为什么必须同笔：拆开落盘会得到「内容直写、结构进 op」两份来源 —— 半批比慢更贵。
   *
   * 拆分＝内容按 plain 偏移切两半：格式随切片走、原子的归属按切点自然分家，
   * 没有「锚点搬家」这一步——它们本来就在内容里。
   *
   * ⚠️ 事务里不再 `splice`：落点全部交给 `tx.insert`／`tx.move`（按整片森林取兄弟列表）。
   */
  private splitTx(
    tx: Tx,
    id: string,
    offset: number,
    cut: { from: number; to: number } | null,
    style: EnterStyle,
  ): { caret: { id: string; off: number } | null } | null {
    const blk = this.ed.store.find(id)
    if (!blk) return null
    // 同块选区先删：只在**内存**里切掉，切点收回到选区起点——
    // 删与拆最终只落**一次**内容写入（两次 patch 会把同一件事记成两段碎账）
    let content = blk.content
    let annos = blk.annos
    if (cut) {
      const from = Math.max(0, Math.min(cut.from, plainLen(content)))
      const to = Math.max(from, Math.min(cut.to, plainLen(content)))
      const after = spliceRuns(content, from, to, '')
      if (annos?.length) annos = mapAnnos(content, after, annos)
      content = after
      offset = from
    }
    offset = Math.min(offset, plainLen(content))
    const loc = locate(this.ed.doc, id)
    if (!loc) return null

    // 空清单项按 Enter 退出勾选形状（删槽位与值，不造下一项）；有子块的块仍按结构 Enter 处理
    if (isChecklistBlock(loc.block) && plainLen(content) === 0 && !hasLiveChildren(loc.block)) {
      tx.patch(id, (b) => clearChecklistState(b))
      return { caret: { id, off: 0 } }
    }

    const checklist = isChecklistBlock(loc.block)
    const parent = loc.parent
    const root = parent === null
    const document = this.ed.presentation === 'document'
    const plan = enterPlan(this.ed.doc, id, offset, style, plainLen(content))
    if (!plan) return null

    const insertAt = (b: Block, site: 'child' | 'sibling'): void => {
      if (site === 'child') {
        unfoldBlock(this.ed.doc, id)
        tx.insert(b, id, 0)
      } else {
        tx.insert(b, parent!.id, loc.index + 1)
      }
    }
    const blank = (site: 'child' | 'sibling') => {
      const b = mkBlock('')
      applyDefaultStyle(b, { op: 'enter', current: loc.block, document, ...(root ? { root: true } : {}) })
      if (checklist) setChecklistState(b, false)
      insertAt(b, site)
      return { caret: { id: b.id, off: 0 } }
    }

    if (plan.kind === 'outdent') {
      // 空块 Enter ⇒ 反缩进：不建新块（与这笔里的转换同一笔）
      const move = outdentMove(this.ed.doc, id)
      if (!move) return { caret: null }
      tx.move(id, move.parentId, move.index)
      return { caret: { id, off: 0 } }
    }

    // 块首非空：原块一字不动，上方插空块（两档同规则）；有序起始号随新块走，原块续编
    if (plan.kind === 'head') {
      if (!parent) return null
      const above = mkBlock('')
      const curStyle = styleOf(loc.block)
      const carryStart = curStyle === 'ol' && startOf(loc.block) !== undefined
      copyStyleToNewBlock(loc.block, above, carryStart)
      tx.insert(above, parent.id, loc.index)
      if (carryStart) {
        tx.patch(id, (b) => {
          if (!b.props) return
          const next = { ...b.props }
          delete next[START_PROP]
          b.props = Object.keys(next).length > 0 ? next : undefined
        })
      }
      return { caret: { id: above.id, off: 0 } }
    }

    // 块尾 / 空顶层 / 有身份根：两档同规则，新块落点只按展开/折叠与子树算
    if (plan.kind === 'tail') return blank(plan.site)

    // 段中拆（含无身份内容根；也覆盖选区先删再断到中间）
    const [left, right] = splitRuns(content, offset)
    const parts = splitAnnos(annos, offset)
    if (plan.kept === 'left') {
      // 原块留左半：id/属性/标签/子树/折叠态/样式全不动，只有右半富文本进新块
      tx.patch(id, (b) => {
        writeBlockContent(b, left)
        b.annos = parts.left.length ? parts.left : undefined
      })
      const b = mkBlock(right)
      if (parts.right.length) b.annos = parts.right
      copyStyleToNewBlock(loc.block, b)
      if (checklist) setChecklistState(b, false)
      insertAt(b, plan.site)
      return { caret: { id: b.id, off: 0 } }
    }

    // 默认档：左半成上方新块，原块保 id/右半/子树；值属性与自有槽随左半走
    // （判据在 core 的 splitPropsForEnter）；右半续文仍是一条未勾清单项
    const curStyle = styleOf(loc.block)
    const carryStart = curStyle === 'ol' && startOf(loc.block) !== undefined
    const { moved, kept } = splitPropsForEnter(loc.block.props, false)
    const rightProps = { ...kept }
    if (carryStart) delete rightProps[START_PROP]
    const leftBlock = mkBlock(left, moved ? { props: moved } : {})
    if (parts.left.length) leftBlock.annos = parts.left
    copyStyleToNewBlock(loc.block, leftBlock, carryStart)
    tx.insert(leftBlock, parent!.id, loc.index)
    tx.patch(id, (b) => {
      writeBlockContent(b, right)
      b.annos = parts.right.length ? parts.right : undefined
      b.props = Object.keys(rightProps).length > 0 ? rightProps : undefined
      if (checklist) setChecklistState(b, false)
    })
    return { caret: { id, off: 0 } }
  }

  private mergeBack(id: string): void {
    const all = flatten(this.ed.doc)
    const i = all.findIndex((b) => b.id === id)
    if (i <= 0) return
    this.ed.beginUndoEntry()
    /**
     * 紧跟标签行／分割线的空行：退格只删这条空行，光标收回上一块末尾。
     * 必须先于 `prevPlaceholder` ——后者会反过来删掉空分割线，新行却没退。
     */
    const blankLine = blankLineAfterLabelPlan(this.ed.doc, id)
    if (blankLine) {
      this.ed.write((tx) => tx.remove(blankLine.removed))
      this.ed.structTail(blankLine.caret)
      return
    }
    const emptyLabel = emptyLabelSelfBackspacePlan(this.ed.doc, id)
    if (emptyLabel) {
      this.ed.write((tx) => tx.remove(emptyLabel.removed))
      this.ed.structTail(emptyLabel.caret)
      return
    }
    /**
     * 先问「前一块是不是一条没有正文的占位线」：那种情况下这次退格的含义是
     * **删掉它**，而不是「把字并进去」（它没有字可并）。
     * 两支互斥，所以顺序不影响别的块：合并路径只在两边都有正文时成立。
     */
    const placeholder = prevPlaceholder(this.ed.doc, id)
    if (placeholder) {
      this.ed.write((tx) => tx.remove(placeholder.removed))
      this.ed.structTail({ id, off: 0 })
      return
    }
    const plan = mergeIntoPrevPlan(this.ed.doc, id)
    if (plan) {
      this.applyMerge(plan)
      return
    }
    this.ed.abortUndoEntry()
  }

  /**
   * `Delete`（正向删除）在**块尾**：与下一块接成一行。
   *
   * 与 `⌫` 走同一份判据（`mergeIntoNextPlan` 读的是同一个 `pairMergePlan`）：
   * 两个手势回答同一件事，只有触发的边界不同。块内还有字时这不是删除行，
   * 是「删下一个字符」——归原生（与行首退格的边界对称）。
   *
   * @returns 接管了才 `true`；不在块尾／跨块选区 ⇒ `false`（照常走原生）
   */
  forwardDeleteAtCaret(): boolean {
    const s = this.ed.sel
    if (!s) return false
    const r = normSel(this.ed.doc, s)
    if (r.startBlock !== r.endBlock) return false
    const loc = locate(this.ed.doc, s.aBlock)
    if (!loc) return false
    const end = plainLen(loc.block.content)
    if (s.aOff !== end || s.hOff !== end) return false
    /**
     * 块尾没有可接的下一行（末块／跨到另一个根／下一块是身份块）⇒ **吞掉**，
     * 不交给浏览器：与行首退格「没事可做也必须吃掉」同一条（原生删除看不见「块」）。
     */
    const plan = mergeIntoNextPlan(this.ed.doc, s.aBlock)
    if (!plan) return true
    this.ed.beginUndoEntry()
    withEditMotion(this.ed, () => this.applyMerge(plan))
    return true
  }

  /**
   * 两行接成一行的**唯一落点**（`⌫` 与 `Delete` 共用）：内容、子块、软删、光标一起收。
   *
   * ⚠️ 保留块不一定在**上面**：带身体的那一行活下来（判据在 `pairMergePlan`），
   *    被并掉的那一行由 `plan.removed` 说，落点由 `plan.kept`／`plan.at` 说。
   */
  private applyMerge(plan: MergePlan): void {
    this.ed.write((tx) => applyMergePlanInTx(tx, plan))
    this.ed.structTail({ id: plan.kept, off: plan.at })
  }

  /**
   * 行首退格：块首合并到上一块；否则交给原生删除。
   *
   * 合并**不成立**的边界（露面／日记投影／身份块／两个身体／身体块的首个子块）
   * 一律吞掉这一键、什么都不做 —— 「删不了」比「删错」便宜（同族：虎鲸笔记里
   * 日记标题下的第一块，Delete 也不删）。
   */
  backspaceAtCaret(): boolean {
    const s = this.ed.sel
    if (!s) return false
    const r = normSel(this.ed.doc, s)
    if (r.startBlock !== r.endBlock) return false
    if (s.aOff !== 0 || s.hOff !== 0) return false
    return this.backspaceBlockStart(s.aBlock)
  }

  /**
   * 行首退格（指定块）：块首合并到上一块；根块/首块吞掉。
   * 镜像宿主首格的「普通行首语义」与文本行首退格共用这一份落点。
   */
  backspaceBlockStart(id: string): boolean {
    /**
     * **根块的行首退格没有「上一块」**：`doc.roots` 是这一屏的边界，不是整片森林。
     * 放它进 `mergeBack` 会让「第 2 个结果行」并进「第 1 个结果行的最后一个后代」——
     * 跨结果行合并，正文被搬到另一棵子树里，而用户只按了一次退格。
     *
     * 判据是「这一块在**本视图**里是不是根」，不是「它在森林里有没有上一块」：
     * 镜像的源块、查询命中、feed 里第二天，都在本视图里是根，退格只该吃掉。
     */
    const loc = locate(this.ed.doc, id)
    if (!loc || loc.parent === null) return true
    const all = flatten(this.ed.doc)
    const i = all.findIndex((x) => x.id === id)
    /**
     * **块首但没有上一块可并（首块）⇒ 这次退格没有语义，必须吃掉它。**
     *
     * 放给浏览器会出真事故：原生删除看不见「块」这个单位，它只看见一串内联元素，
     * 于是会把 gutter（`.left`）和正文（`.tx`）当成两个可删的节点整段摘掉——
     * 那一行从此**没有可落光标的地方**，用户看到的是「把这块删空之后再也打不进字」
     * （光标还在编辑器里、选区也还在，就是字进不去）。
     * ⇒ 判据是「这一下有没有事可做」：有事就自己做，没事就吞掉，绝不交给浏览器。
     */
    if (i <= 0) return true
    withEditMotion(this.ed, () => this.mergeBack(id))
    return true
  }

  /** 缩进/反缩进的影响行：被搬块 ＋ 它的整棵子树（不管当前折没折，量不到的行自然跳过） */
  private indentMotionOf(ids: readonly string[]): IndentMotion {
    const affected: string[] = []
    const seen = new Set<string>()
    for (const id of ids) {
      const loc = locate(this.ed.doc, id)
      if (!loc) continue
      if (!seen.has(id)) {
        seen.add(id)
        affected.push(id)
      }
      for (const d of descendants(loc.block)) {
        if (seen.has(d.id)) continue
        seen.add(d.id)
        affected.push(d.id)
      }
    }
    return captureIndentMotion(this.ed, affected)
  }

  indent(id: string): void {
    const loc = locate(this.ed.doc, id)
    if (loc && loc.parent !== null) {
      // 前兄弟与落点同一份判据（活块）：已删块当不了缩进的父，也问不到段落转换
      const prev = prevLiveSibling(this.ed.doc, loc)
      if (prev && styleOf(prev) === 'p' && this.ed.requestParagraphParent(prev, () => this.indent(id))) return
    }
    const plan = indentMove(this.ed.doc, id)
    if (!plan || !this.scopeAllowsMove(id, plan)) return
    const motion = this.indentMotionOf([id])
    this.structuralMove(id, plan, { unfoldId: plan.parentId })
    motion.finish()
  }

  outdent(id: string): void {
    const plan = outdentMove(this.ed.doc, id)
    if (!plan || !this.scopeAllowsMove(id, plan)) return
    const motion = this.indentMotionOf([id])
    this.structuralMove(id, plan)
    motion.finish()
  }

  /**
   * 批量缩进（块选区 Tab）：文档序逐块落进**各自当时**的前兄弟——
   * 连续选区里后一块的前兄弟会随前一块搬走而变成同一个目标，整段选区自然
   * 保持原有次序一起进同一层。一笔撤销；section 根与前兄弟不可收留的块跳过。
   *
   * ⚠️ **落点先算好再动手**（与批量删除同一条纪律）：写路径里的树要过事务，
   * 边写边 locate 读到哪棵树是没保证的；全部落点从**同一份快照**推出、
   * 前一块的最终位置喂给后一块（它的前兄弟刚搬走 ⇒ 跟着进同一层），一笔事务落。
   */
  indentMany(ids: readonly string[]): boolean {
    const snap = this.ed.doc
    /** 前一个兄弟位在本批里已经搬走的块 → 它的最终落点（后一块跟着进同一层） */
    const movedPrev = new Map<string, { parentId: string; index: number }>()
    /** 同一目标层本批已追加几个（前兄弟没搬的块落在快照长度之后，按这个顺延） */
    const appendedTo = new Map<string, number>()
    const plans: { id: string; parentId: string; index: number }[] = []
    let firstTarget: string | null = null
    for (const id of ids) {
      const loc = locate(snap, id)
      if (!loc || loc.parent === null) continue
      const prev = prevLiveSibling(snap, loc)
      const chained = prev ? movedPrev.get(prev.id) : undefined
      const plan = chained
        ? { parentId: chained.parentId, index: chained.index + 1 }
        : indentMove(snap, id)
      if (!plan || plan.parentId === null || !this.scopeAllowsMove(id, plan)) continue
      const index = chained ? plan.index : plan.index + (appendedTo.get(plan.parentId) ?? 0)
      if (plans.length === 0) firstTarget = plan.parentId
      plans.push({ id, parentId: plan.parentId, index })
      movedPrev.set(id, { parentId: plan.parentId, index })
      appendedTo.set(plan.parentId, (appendedTo.get(plan.parentId) ?? 0) + 1)
    }
    if (plans.length === 0) return false
    const motion = this.indentMotionOf(plans.map((p) => p.id))
    this.ed.beginUndoEntry()
    /**
     * ⚠️ **改前落点要专门记**。撤销恢复走 `prev`（前兄弟 id），而实移会改掉后面
     * 块的 prev：先移 A，B 的「改前落点」就被记成 mid-batch 的（prev 全坍缩到
     * 同一个目标层），撤销按 prev 恢复时次序整个倒掉（实测 [A,B,C] → [C,B,A]）。
     * ⇒ 实移前先给每块做一次**原位 move**（no-op，位置不变），让捕获里记下的
     *   「改前落点」是真·批前落点；撤销按状态序逐块 prev 恢复，次序自然对。
     *
     * ⚠️ **全部装进一笔事务**：原先每块两笔（no-op ＋ 实移），k 块选区就是 2k 笔，
     * 每笔都走一次 diff／捕获／索引修补／订阅通知。顺序仍是「先全部 no-op，再全部实移」。
     */
    try {
      this.ed.write((tx) => {
        for (const p of plans) {
          const cur = locate(snap, p.id)
          if (cur) tx.move(p.id, cur.parent?.id ?? null, cur.index)
        }
        for (const p of plans) {
          tx.move(p.id, p.parentId, p.index)
          tx.patch(p.id, (x) => (x.modified = Date.now()))
        }
      })
    } catch (e) {
      motion.abort()
      this.ed.abortUndoEntry()
      throw e
    }
    // 刚搬进去的那一层必须看得见（与单块缩进同一条纪律）
    if (firstTarget) unfoldBlock(this.ed.doc, firstTarget)
    this.ed.structTail()
    motion.finish()
    return true
  }

  /**
   * 批量反缩进（块选区 Shift+Tab）：同一父块的块都插到「父的下一个兄弟位」，
   * 后处理的块按已有几个顺延一格，原有次序保持。一笔撤销。
   */
  outdentMany(ids: readonly string[]): boolean {
    const snap = this.ed.doc
    /** 同一落点层（某个父的下一个兄弟位）本批已占几个 */
    const appendedTo = new Map<string, number>()
    const plans: { id: string; parentId: string; index: number }[] = []
    for (const id of ids) {
      const loc = locate(snap, id)
      if (!loc || loc.parent === null) continue
      const plan = outdentMove(snap, id)
      if (!plan || plan.parentId === null || !this.scopeAllowsMove(id, plan)) continue
      const index = plan.index + (appendedTo.get(plan.parentId) ?? 0)
      plans.push({ id, parentId: plan.parentId, index })
      appendedTo.set(plan.parentId, (appendedTo.get(plan.parentId) ?? 0) + 1)
    }
    if (plans.length === 0) return false
    const motion = this.indentMotionOf(plans.map((p) => p.id))
    this.ed.beginUndoEntry()
    // 同 indentMany：实移前先原位 no-op 记下真·改前落点；全部装进一笔事务
    try {
      this.ed.write((tx) => {
        for (const p of plans) {
          const cur = locate(snap, p.id)
          if (cur) tx.move(p.id, cur.parent?.id ?? null, cur.index)
        }
        for (const p of plans) {
          tx.move(p.id, p.parentId, p.index)
          tx.patch(p.id, (x) => (x.modified = Date.now()))
        }
      })
    } catch (e) {
      motion.abort()
      this.ed.abortUndoEntry()
      throw e
    }
    this.ed.structTail()
    motion.finish()
    return true
  }

  move(id: string, delta: -1 | 1): void {
    this.structuralMove(id, siblingMove(this.ed.doc, id, delta))
  }

  /**
   * 这一笔结构移动的落点还在不在本视图的可寻址范围内。
   *
   * `structuralScope === 'document'` 时全放行（正文/页的真实位置）。
   * `'roots'`（查询结果、镜像）时由 `moveStaysInside` 回答：根不搬、落点不出窗口。
   */
  private scopeAllowsMove(id: string, plan: MovePlan): boolean {
    if (this.ed.structuralScope !== 'roots') return true
    return moveStaysInside(this.ed.doc, id, plan)
  }

  /**
   * 结构移动的**统一落点管道**（缩进 / 反缩进 / 上下换位 / 拖拽）。
   *
   * 落点由 `core/tree.ts` 的 `*Move` 算（一个真相），这里只决定**谁来写**：
   * 注入事务入口时走 `tx.move` —— 一次移动就是一条 `block.upsert{parent,index}`；
   * 没有事务入口时才直改活块（迁移期兜底）。
   *
   * ⚠️ 折叠态不跟着进事务：那是「这一行此刻收着」，不是内容（与 `unfoldBlock` 同源）。
   *    缩进进去 / 拖进去之后必须展开，否则块被折在一个看不见的层里。
   * ⚠️ 事务里**只**开移动那一笔：`applyMove` 与 `tx.move` 是同一件事实的两种落地，
   *    都写一次就等于同一件事记两遍。
   */
  /** 拖拽协作对象的统一落手也走这里；签名不动，只是不再私有 */
  structuralMove(
    id: string,
    plan: MovePlan | null,
    o: { unfoldId?: string | null; caretAt?: { id: string; off: number } } = {},
  ): void {
    if (!plan) return
    if (!this.scopeAllowsMove(id, plan)) return
    const loc = locate(this.ed.doc, id)
    if (loc && moveRunIsAt([loc], plan.parentId, plan.index)) return
    this.ed.beginUndoEntry()
    this.ed.write((tx) => {
      tx.move(id, plan.parentId, plan.index)
      // 结构换位置也是一次改动：时刻若只跟着正文走，块会被搬到别处、时间停在原处
      tx.patch(id, (x) => (x.modified = Date.now()))
    })
    if (o.unfoldId) unfoldBlock(this.ed.doc, o.unfoldId)
    this.ed.structTail(o.caretAt ?? (this.ed.sel ? { id: this.ed.sel.aBlock, off: this.ed.sel.aOff } : null))
  }

  /**
   * **多块拖拽**：把一组最上层根作为一个**连续的 run** 落到目标处。
   *
   * 为什么不能逐块算 `dropMove` 再挨个落：
   * 每次移动都会从原列表摘掉一块、再插进目标位；同一列表里「后一块」的最终下标
   * 会被前面已经搬走的块改变（实测把 `[B,C]` 拖回 `D` 前面会得到 `[A,B,D,C]`）。
   * ⇒ 先确认「这一组最终落在目标父的哪个下标」，再做两段写：
   *   ① 全部追加到目标父末尾（文档序，先得到一个有序的 run）；
   *   ② 从后往前把每块插到 `index`（逆序插入 ⇒ 正是在 index 处拼回原序）。
   * 两段在同一条事务里，一次 ⌘Z 全回。
   *
   * 目标落在被拖子树里（含自己）⇒ 不移动：那会造环，和单块拖拽同一条守卫。
   * 派生面（查询结果／镜像）的根不在块选区里（选区只收 depth > 0），但落点仍要走
   * `structuralScope === 'roots'` 的同一道门：不能把块搬到本文档之外。
   */
  moveBlocksTo(ids: readonly string[], targetId: string | null, zone: 'before' | 'after' | 'inside'): boolean {
    const snap = this.ed.doc
    const byId = locateAll(snap)
    const roots = [...new Set(ids)].filter((id) => {
      const loc = byId.get(id)
      return loc === undefined || loc.parent !== null
    })
    if (roots.length === 0) return false
    const locOf = new Map(roots.map((id) => [id, byId.get(id)] as const))
    if (locOf.size === 0) return false
    /** 从别的编辑器拖来的那几块：不在这份 doc 里，自环与原位置都要问 store */
    const outside = roots.filter((id) => locOf.get(id) === undefined)
    for (const id of outside) {
      const b = this.ed.store.find(id)
      if (!b || (targetId !== null && (id === targetId || descendants(b).some((x) => x.id === targetId)))) return false
    }
    // 窗口卡的根行没有兄弟位：放在它前后只能是「进它里面」（与单块那一支 `dropMoveExternal` 同一条）
    if (outside.length > 0 && targetId !== null && byId.get(targetId)?.parent === null) zone = 'inside'
    /**
     * **落点父块是段落**：先问一次「转为列表项并继续」，不静默塞进去。
     * `before/after` 的新父是目标的父；`inside` 的新父就是目标自己。
     */
    const dropTarget = targetId === null ? (snap.roots[snap.roots.length - 1] ?? null) : (byId.get(targetId)?.block ?? null)
    const dropParent = targetId === null ? dropTarget : zone === 'inside' ? dropTarget : (byId.get(targetId)?.parent ?? null)
    if (dropParent && styleOf(dropParent) === 'p' && this.ed.requestParagraphParent(dropParent, () => this.moveBlocksTo(ids, targetId, zone))) {
      return false
    }
    // 目标不能落在被拖的子树里（含选中的块自己）
    if (targetId !== null) {
      for (const id of roots) {
        if (id === targetId || isDescendantOf(targetId, id, byId)) return false
      }
    }
    /** 目标父里，本批有几块**直接**子块（它们会先被摘走再追加回来） */
    const directChildren = (parentId: string): number => {
      let n = 0
      for (const loc of locOf.values()) if (loc?.parent?.id === parentId) n++
      return n
    }
    /** 目标父里、下标在 `at` 之前的本批块数（它们摘走后目标下标要前移） */
    const beforeAt = (parentId: string, at: number): number => {
      let n = 0
      for (const loc of locOf.values()) if (loc?.parent?.id === parentId && loc.index < at) n++
      return n
    }

    let parentId: string
    let index: number
    if (targetId === null) {
      const root = snap.roots[snap.roots.length - 1]
      if (!root || typeDeclOf(root).children === 'none') return false
      parentId = root.id
      index = root.children.length - directChildren(parentId)
    } else {
      const tgt = byId.get(targetId)
      if (!tgt) return false
      if (zone === 'inside') {
        if (typeDeclOf(tgt.block).children === 'none') return false
        parentId = tgt.block.id
        index = tgt.block.children.length - directChildren(parentId)
      } else {
        if (!tgt.parent) return false
        parentId = tgt.parent.id
        index = tgt.index + (zone === 'after' ? 1 : 0) - beforeAt(parentId, tgt.index)
      }
    }
    // 目标父不能在被拖的子树里（与「目标落在被拖子树里」是同一件事的另一侧）
    for (const id of roots) if (id === parentId || isDescendantOf(parentId, id, byId)) return false
    // 派生面：根不搬、落点必须在本文档里（与单块 `moveStaysInside` 同一条门）
    if (this.ed.structuralScope === 'roots' && !byId.has(parentId)) return false
    if (outside.length === 0 && moveRunIsAt(roots.map((id) => locOf.get(id)), parentId, index)) return false

    const savedSel = this.ed.sel
    this.ed.beginUndoEntry()
    this.ed.write((tx) => {
      /**
       * **改前落点要先记**：撤销按「前兄弟 id」恢复，而随后的实移会把后面块的 prev 改掉。
       * 先在原位做一次 no-op move（位置不变），让捕获记下真·批前落点；否则撤销会
       * 按迁移途中的 prev 恢复，次序整个倒过来（实测 [A,B,C] → [C,B,A]）。
       */
      for (const id of roots) {
        const loc = locOf.get(id)
        const parent = loc?.parent?.id
        if (parent) tx.move(id, parent, loc!.index)
      }
      for (const id of outside) {
        const parent = this.ed.store.parentIdInTree(id) ?? null
        const at = parent === null ? -1 : (this.ed.store.find(parent)?.children.findIndex((x) => x.id === id) ?? -1)
        if (at >= 0) tx.move(id, parent, at)
      }
      // ① 先按文档序追加到目标父末尾，得到一个有序的 run
      for (const id of roots) tx.move(id, parentId, Number.MAX_SAFE_INTEGER)
      // ② 从后往前插到 index：每次插到同一位置，后插的会排到前面，逆序拼回原序
      for (let i = roots.length - 1; i >= 0; i--) tx.move(roots[i]!, parentId, Math.max(0, index))
      for (const id of roots) tx.patch(id, (x) => (x.modified = Date.now()))
    })
    if (zone === 'inside' && targetId) unfoldBlock(this.ed.doc, targetId)
    this.ed.structTail()
    if (savedSel) {
      this.ed.sel = savedSel
      this.ed.reprojectSel()
    }
    this.ed.bsel.paintBlockSel()
    return true
  }

  duplicate(id: string): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    /**
     * 结果集/镜像的根是派生的：复制根会插到窗口顶上（`parentId: null`），
     * 那是一个刷新就消失的位置。根要复制，走源位置。
     */
    if (this.ed.structuralScope === 'roots' && loc.parent === null) return null
    this.ed.beginUndoEntry()
    // 克隆自带内容（原子已换新 id——复制的是内容不是身份），没有第二份锚点要搬
    const { block } = cloneSubtree(loc.block)
    this.ed.write((tx) => tx.insert(block, loc.parent?.id ?? null, loc.index + 1))
    this.ed.structTail({ id: block.id, off: 0 })
    return block.id
  }

  /**
   * 从回收站恢复一块：它回原位（`Tx.restore`），整棵子树一起重新可见。
   *
   * 为什么走编辑器而不是模型层的裸 `kb.tx`：**写入口只有一个**（`this.write` 里带着
   * 撤销条目与落盘排期）。绕过去的话，这次恢复不进撤销栈、也不触发落盘——
   * 用户按 ⌘Z 撤不回来，关掉应用还会丢。
   */
  restoreFromTrash(id: string): boolean {
    this.ed.beginUndoEntry()
    /**
     * 恢复的是**被删的那个操作根**；它的祖先若也被删了，它仍然不可见
     * （不可见是继承来的）⇒ 这种情况如实返回 `false`，由调用方给文案。
     *
     * `canRestoreAtOrigin` 走含删除定位，同时验证目标自身标记和祖先可见性。
     */
    if (!canRestoreAtOrigin(this.ed.store.blocks, id)) {
      this.ed.abortUndoEntry()
      return false
    }
    this.ed.write((tx) => {
      tx.restore(id)
    })
    this.ed.structTail()
    return true
  }

  /** 回收站拖源此刻仍有效吗：块在树上且带删除标记（已恢复／已清除都拒） */
  isTrashBlock(id: string): boolean {
    const b = this.ed.store.loadedObject(id)
    return b !== undefined && isDeleted(b)
  }

  /** 拖进正文的「恢复并移动」落点；与普通跨容器拖拽共用 `dropRestoreMove` 的守卫 */
  private restoreMovePlan(id: string, targetId: string | null, zone: 'before' | 'after' | 'inside'): MovePlan | null {
    const dragged = this.ed.store.loadedObject(id)
    if (!dragged) return null
    const plan = dropRestoreMove(this.ed.doc, dragged, targetId, zone)
    if (!plan || !this.scopeAllowsMove(id, plan)) return null
    return plan
  }

  /**
   * 回收站块拖进正文：**恢复 + 移动到落点在同一笔事务里**（一次撤销回到回收站原位）。
   * 落手前重新按当前状态算落点：拖拽期间块被别处恢复/清除或目标变了 ⇒ 静默不写。
   */
  restoreFromTrashAt(id: string, targetId: string | null, zone: 'before' | 'after' | 'inside'): boolean {
    const plan = this.restoreMovePlan(id, targetId, zone)
    if (!plan) return false
    this.ed.beginUndoEntry()
    try {
      this.ed.write((tx) => {
        tx.restoreAt(id, plan.parentId, plan.index)
        tx.patch(id, (x) => (x.modified = Date.now()))
      })
    } catch (e) {
      this.ed.abortUndoEntry()
      throw e
    }
    if (zone === 'inside' && plan.parentId) unfoldBlock(this.ed.doc, plan.parentId)
    this.ed.structTail({ id, off: 0 })
    return true
  }

  /**
   * 删一块。**返回值回答「真的删了」**：两条守卫（有身份的装载根／`allowRootRemove`
   * 关掉的实例）会静默拒绝——调用方要拿这个值决定 toast 说不说「已删除」，
   * 不然就是「提示删了、其实没删」（露面岛的源行上真踩过：菜单在源上、
   * 源是有身份的根 ⇒ 拒绝，toast 照发）。
   */
  remove(id: string): boolean {
    const loc = locate(this.ed.doc, id)
    if (!loc) return false
    /**
     * **有身份的根块不许从编辑器删**——**查询块例外**。
     *
     * 为什么按身份而不是按「是不是根」判：正文的根既可能是
     *   · 一个**有身份的容器**（页／日记／反链）—— 它是视图的装载单位，
     *     `doc.roots[0]` 就是森林里那块本身；只 splice 视图的话库里那块还在
     * ⇒ 刷新就回来（「删了又复活」比报错更糟）。所以它要绕到库级软删那一路
     * （`App.deleteBlock` 拿到 `false` 后自己走）。
     *   · 也可能是一个**普通内容块**（zoom 进来的某一块）—— 没有身份语义，
     *     删掉就是删掉这块内容，应当放行。
     *   · **查询块根**：晋升出来的查询是内容，又没有自己的删除命令面——
     *     也按内容放行（整棵软删、⌘Z 可回）。
     *   · **自动化块根**：与查询块同一支——规则是内容对象（有名字、能进回收站），
     *     没有专属删除命令面，块菜单的「删除块」就是它的删除路径；删掉后规则
     *     停止执行（automations 派生列表退场），回收站可恢复、恢复不触发。
     *
     * ⚠️ `allowRootRemove: false` 是另一条更严的线（实例显式关掉才生效），只服务
     *    **绑定单一块的岛**：侧槽窗口（根是钉住的锚块，删掉窗口就没有对象——
     *    收尾是关闭不是删除）与卡片格（岛与块 id 绑定，提交假定块存在）。
     *    其余面默认放行：行的删除＝软删真块，面按 store 重算收尾。
     */
    if (loc.parent === null && !removableBySplice(loc.block)) return false
    if (loc.parent === null && !this.ed.allowRootRemove) return false
    this.ed.beginUndoEntry()
    const visibleBefore = this.ed.rows().filter((r) => !r.hidden)
    const firstVisible = visibleBefore.findIndex((r) => r.block.id === id)
    const wasRoot = loc.parent === null
    /**
     * **窗口里只剩这一块**时，删掉之后必须补一块可编辑的空块，否则编辑器没有落点。
     *
     * 补的那块要**真的落进森林**（插在原来那块的位置），不能只塞进 `doc.roots`：
     * 窗口 roots 不是森林的根，塞进去会得到一个刷新就消失的块。所以它与删除同一笔事务。
     *
     * ⚠️ UI 的三个删除入口都带 `!blockIsRoot` ⇒ 正常操作删不到装载根，这一支只服务 API/测试。
     */
    const fill = wasRoot && this.ed.rootRemoveFill && this.ed.doc.roots.length === 1 ? mkBlock('') : null
    if (fill) applyDefaultStyle(fill, { op: 'blank', document: this.ed.presentation === 'document' })
    const forestLoc = fill ? locate({ roots: this.ed.store.blocks }, id) : null
    withEditMotion(this.ed, () => {
      this.ed.write((tx) => {
        tx.remove(id)
        if (fill && forestLoc) tx.insert(fill, forestLoc.parent?.id ?? null, forestLoc.index)
      })
      // 森林那边已由事务改完；窗口 roots 是**装载单位**，要跟着换掉（它不在事务里）
      if (wasRoot && fill && forestLoc) {
        this.ed.doc.roots.splice(0, this.ed.doc.roots.length, fill)
        this.ed.viewRootIds = [fill.id]
      } else if (wasRoot) {
        this.ed.doc.roots.splice(this.ed.doc.roots.indexOf(loc.block), 1)
        this.ed.viewRootIds = this.ed.viewRootIds.filter((x) => x !== id)
      }
      this.ed.finishUndoEntry('structural')
      if (!this.ed.render.reconcileRows()) this.ed.renderAll()
      this.ed.settleCaretAfterDelete(firstVisible >= 0 ? firstVisible : 0)
      this.ed.emitChange('struct')
    })
    return true
  }

  /**
   * **可写容器至少留一格**（在写出口归一，不挂在某个删除入口上）。
   *
   * journal 的日期行是只读的：一天一旦没有**看得见**的子块，屏幕上就没有任何能落光标
   * 的地方（「打得开却打不了字」），而删除恰恰能造出这个状态——删掉的是块，活下来的
   * 是一天。所以任何一次写之后，装载进来的 journal 段若没有活着的子块，就在**同一笔**
   * 事务里补一个空块：与那次删除同一条撤销，`⌘Z` 一次回到删之前。
   *
   * 为什么在写出口而不是删除入口：删除不止一条路（删块／跨块删／合并／以后新增的路径），
   * 逐个补必然漏一处，而漏了不报错——只是那个入口又变回「点了没反应」。
   * 这里只有一个漏斗；开销与**装载窗口的段数**成正比（每段一次 `some()`，命中即短路），
   * 与库体量无关。
   */
  keepWritableSlots(tx: Tx): void {
    for (const r of this.ed.doc.roots) {
      if (isDeleted(r) || !isJournal(r) || hasLiveChildren(r)) continue
      const b = mkBlock('')
      applyDefaultStyle(b, { op: 'insert-child', parent: r, document: this.ed.presentation === 'document' })
      tx.insert(b, r.id, 0)
    }
  }
}
