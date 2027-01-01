/**
 * 剪贴板：复制／粘贴的三种味道（正文、引用、剪切移动）与粘贴落点。
 *
 * 从 BlockEditor 拆出的协作对象：没有自有状态，全部经 `ed`。复制端定身份、
 * 粘贴端定看法的口径只住这一份。`moveClipboardRun` 的次序账（先摘原位、逆序落位）
 * 与多块拖拽是同一本，但管道不复用：剪切粘贴的源可以跨页——⌘X 在 A 页、⌘V 在 B 页
 * 是主用法 ⇒ 源按整片森林定位，落点仍在本视图。
 */
import {
  bareExternalUrl,
  externalUrlSpans,
  blankRowKind,
  blocksOfParsed,
  takeoverProps,
  blockSpanPlan,
  blockTypeOf,
  canWriteText,
  isAutomationBlock,
  isBlankPlaceholder,
  isQueryBlock,
  parseMarkdown,
  looksLikeCode,
  hasMathInline,
  inlineRunsOf,
  setBlockType,
  type ParsedBlock,
  isDescendantOf,
  locateAll,
  isDeleted,
  isFolded,
  isCollapsed,
  flatten,
  liveChildren,
  locate,
  mkBlock,
  normSel,
  applyDefaultStyle,
  blockLabel,
  refTokensIn,
  setCollapsed,
  typeDeclOf,
  uuidv7Hex,
  plainOutlineOfRoots,
  walkForest,
  writeBlockContent,
  type Marks,
  type Block,
  type Doc,
  type Located,
  type Sel,
} from '../../core/index.ts'
import {
  joinRuns,
  plainLen,
  plainText,
  sliceRuns,
  spliceRuns,
  splitRuns,
  textRuns,
  type Run as InlineRun,
} from '../../core/model/runs.ts'
import type { ClipboardRefs } from './clipboard-flavor.ts'
import { freshInlineLines, inlinePayloadFromHtml } from './clipboard-flavor.ts'
import { clipboardCandidates, type PasteCandidates } from './clipboard-route.ts'
import { linkRunOf } from './insert-ops.ts'
import { clipboardTextFallback, type PasteLinkCandidate } from './clipboard-link.ts'
import { inlineSelectionSnapshot, sameSelection } from './clipboard-selection.ts'
import { shiftAnnos, splitAnnos } from '../../core/model/annos.ts'
import { parsedHasChecklist } from '../../core/markdown/parsed.ts'
import { ensureTodoCheckInTx, todoCheckTrashed } from '../../core/kb/ensure-todo-check.ts'
import { copySourceIdOf, outlineRootsOf } from './copy-text.ts'
import { isUnloadedRefTarget } from './ref-target-load.ts'
import type { BlockEditor } from './editor.ts'

export interface PasteTarget {
  viewEpoch: number
  blockId: string
  offset: number
  cut: { from: number; to: number } | null
  selection: Sel | null
  selectionFingerprint: string
}
type PasteRunTarget = Pick<PasteTarget, 'viewEpoch' | 'blockId' | 'offset' | 'cut' | 'selection'>

export function samePasteTarget(a: PasteTarget | null, b: PasteTarget | null): boolean {
  return a !== null && b !== null && a.viewEpoch === b.viewEpoch && a.blockId === b.blockId &&
    sameSelection(a.selection, b.selection) && a.selectionFingerprint === b.selectionFingerprint
}

export function literalClipboardLines(text: string, mode: 'literal' | 'move-source-gone'): InlineRun[][] {
  if (!text) return []
  const lines = text.split(/\r\n?|\n/)
  return (mode === 'literal' ? lines : lines.filter(line => line.trim() !== '')).map(line => textRuns(line))
}

export class ClipboardOps {
  private readonly ed: BlockEditor

  constructor(ed: BlockEditor) {
    this.ed = ed
  }

  /** 粘贴落点：光标处；同块内有区间选中时顺带给出要**替换**的范围（与 Enter 的同块删选区同判据） */
  pasteTarget(): PasteTarget | null {
    const blockId = this.ed.sel?.aBlock ?? this.ed.rows()[0]?.block.id
    if (!blockId) return null
    /**
     * **只读行不是粘贴落点**：日记／字段定义／只读类型的正文是名字或投影，不接受内容写。
     * 不在这里挡住的话，事务会在 `write` 里抛 protected —— 而 `beginUndoEntry` 已经开袋，
     * 那个异常会把 `entryDepth` 永久留在 1：此后所有编辑都记不进撤销栈（⌘Z 看着像坏了）。
     */
    const target = this.ed.store.find(blockId) ?? locate(this.ed.doc, blockId)?.block
    if (!target || !canWriteText(target)) return null
    const s = this.ed.sel
    const cut =
      s && s.aBlock === blockId && s.hBlock === blockId && s.aOff !== s.hOff
        ? { from: Math.min(s.aOff, s.hOff), to: Math.max(s.aOff, s.hOff) }
        : null
    const selection = s ? { ...s } : null
    const selectionFingerprint = s && !isCollapsed(s) ? this.replacementFingerprint(s) : ''
    return { viewEpoch: this.ed.viewEpoch, blockId, offset: s?.aOff ?? 0, cut, selection, selectionFingerprint }
  }

  /** Cross-block text paste uses the model selection captured before async clipboard work. */
  private crossSelection(selection?: Sel | null): Sel | null {
    const s = selection === undefined ? this.ed.sel : selection
    return s && s.aBlock !== s.hBlock ? s : null
  }

  private replacementFingerprint(selection: Sel): string {
    const { doc, store } = this.ed
    const find = (id: string) => store.find(id)
    if (selection.aBlock !== selection.hBlock) {
      const r = normSel(doc, selection)
      const plan = blockSpanPlan(doc, r.startBlock, r.startOff, r.endBlock, r.endOff)
      if (plan) {
        // 文字切片包含保留的首块子项，却止于末块正文。真正随替换退场的是计划里的整棵子树。
        const roots = plan.removeIds.map(find).filter((b) => b !== undefined)
        const removed: unknown[] = []
        walkForest(roots, (b, { parent }) => {
          removed.push([b.id, parent?.id, b.content, b.props, b.annos])
        })
        return JSON.stringify({ head: find(plan.headId)?.content, removed })
      }
    }
    const snapshot = inlineSelectionSnapshot(doc, selection, find)
    return snapshot ? JSON.stringify({ ids: snapshot.ids, lines: snapshot.lines }) : ''
  }

  private pasteTargetMatches(target: PasteTarget): boolean {
    return samePasteTarget(target, this.pasteTarget())
  }

  private replaceCrossSelection(runs: readonly InlineRun[], selection?: Sel | null): boolean {
    const s = this.crossSelection(selection)
    return s !== null && this.ed.collapseSelection('insertFromPaste', { standalone: true }, runs, s) !== null
  }

  private pasteLinesOverCrossSelection(lines: readonly (readonly InlineRun[])[], selection: Sel, outline?: PasteCandidates['outline'], mode?: 'literal'): boolean {
    if (lines.every((line) => line.every((r) => r.t === 'text' && r.v === ''))) return false
    if (lines.length === 1) return this.replaceCrossSelection(lines[0] ?? [], selection)
    this.ed.beginUndoGroup()
    let id: string | null = null
    try {
      id = this.ed.collapseSelection('insertFromPaste', {}, [], selection)
      if (!id) {
        return false
      }
      const caret = this.ed.sel
      const loc = caret && locate(this.ed.doc, id)
      if (!loc || !caret) throw new Error('cross-block paste head disappeared')
      if (outline && isBlankPlaceholder(loc.block) && this.pasteParsed(outline.blocks, outline.unsupported, { targetId: id }).applied) return true
      this.pasteRunLinesAt(loc, caret.aOff, caret.aOff, lines, mode)
      return true
    } finally {
      // 内层 finish 只退嵌套深度，只有收组时才能阻止这次粘贴与紧邻的键入合并。
      if (id) this.ed.endUndoGroup('insert', { standalone: true })
      else this.ed.abortUndoGroup()
    }
  }

  pasteAt(
    id: string,
    offset: number,
    text: string,
    cut?: { from: number; to: number } | null,
    opts?: { inlineMarkdown?: boolean; outline?: PasteCandidates['outline']; expectedTarget?: PasteTarget; force?: 'literal' },
  ): void {
    const expected = opts?.expectedTarget
    if (
      expected &&
      (expected.blockId !== id || expected.offset !== offset ||
        expected.cut?.from !== cut?.from || expected.cut?.to !== cut?.to ||
        !this.pasteTargetMatches(expected))
    ) return
    if (expected && opts?.force === 'literal') {
      this.pasteInlineRuns(expected, literalClipboardLines(text, 'literal'), 'literal')
      return
    }
    const loc = locate(this.ed.doc, id)
    if (!loc) return
    // 只读行不落内容：调用方可能绕过 `pasteTarget` 直接调这里（命令／测试），判据同一份
    if (!canWriteText(loc.block)) return
    // 区间选中＝先删后贴，插入点就是范围起点；两步在**同一笔**内容写里落
    const at = cut ? Math.min(cut.from, cut.to) : offset
    const cutTo = cut ? Math.max(cut.from, cut.to) : offset
    const selection = this.crossSelection()
    const outline = opts?.outline
    if (outline && !selection && !cut && this.pasteParsed(outline.blocks, outline.unsupported, { targetId: id }).applied) return
    /**
     * 纯 URL 档（在 `((id))` 记号与文本之前）：整段恰好是一条外链 ⇒ 贴成 link 原子，
     * 不落成文字。同块区间选中被替换时，选区文字成为这枚链接的显示文本（选区为空
     * ⇒ 显示地址本身）。判据住 `core`，粘贴端与打开端对协议口径只有一份答案。
     */
    const bare = bareExternalUrl(text)
    if (bare) {
      if (selection) {
        const snapshot = inlineSelectionSnapshot(this.ed.doc, selection, (selectedId) => this.ed.store.find(selectedId))
        if (!snapshot) return
        const anchor = snapshot.text.trim()
        const inserted = linkRunOf(bare, anchor === '' ? undefined : snapshot.text)
        if (this.replaceCrossSelection([inserted], selection) && anchor === '') {
          this.ed.events.onPastedLinkTitle?.(inserted.id)
        }
        return
      }
      const anchor = cut ? plainText(sliceRuns(loc.block.content, at, cutTo)).trim() : ''
      const inserted = linkRunOf(bare, anchor)
      this.commitLinkReplace(loc, at, cutTo, inserted, anchor === '' ? inserted.id : null)
      return
    }
    const lines = text.split(/\r\n?|\n/)
    /**
     * 首行要落进去的那组 run：**光标落点按它的 plain 宽度算**（原子只占 1 格），
     * 不能拿原始文本长度——`((id))` 记号进来会变成一枚 1 格宽的引用原子。
     * 行内升级档（默认粘贴的行内强信号）逐行走行内解析；块形行（标题／列表行首）
     * 在 `inlineRunsForLine` 里退回字面，记号不被吞。
     */
    const lineRuns = (l: string): InlineRun[] => (opts?.inlineMarkdown ? this.inlineRunsForLine(l) : this.runsWithRefs(l))
    const runs = lines.map(lineRuns)
    if (selection) {
      this.pasteLinesOverCrossSelection(runs, selection, outline)
      return
    }
    this.pasteRunLinesAt(loc, at, cutTo, runs)
  }

  /**
   * 粘贴一组行内切片（来自鼠标划选的 `kind:'inline'` 载荷）。
   * 与纯文本 `pasteAt` 共用同一份落点/多行拆块/一笔撤销；原子换新 run id、
   * 目标身份（`to`/`flavor`/`anchor`）原样保留。
   */
  pasteInlineRuns(
    target: PasteRunTarget,
    lines: readonly (readonly InlineRun[])[],
    mode?: 'literal',
  ): 'pasted' | 'gone' | 'refused' {
    const loc = locate(this.ed.doc, target.blockId)
    if (!loc) return 'gone'
    if (!canWriteText(loc.block)) return 'refused'
    const fresh = freshInlineLines(lines)
    if (fresh.every((line) => line.length === 0)) return 'pasted'
    const selection = this.crossSelection(target.selection)
    if (selection) return this.pasteLinesOverCrossSelection(fresh, selection, undefined, mode) ? 'pasted' : 'refused'
    const at = target.cut ? Math.min(target.cut.from, target.cut.to) : target.offset
    const cutTo = target.cut ? Math.max(target.cut.from, target.cut.to) : target.offset
    this.pasteRunLinesAt(loc, at, cutTo, fresh, mode)
    return 'pasted'
  }

  /** 纯文本与行内切片的共享落点：单行接光标/选区，多行保留块边界，一笔撤销 */
  private pasteRunLinesAt(
    loc: Located,
    at: number,
    cutTo: number,
    lines: readonly (readonly InlineRun[])[],
    mode?: 'literal',
  ): void {
    if (lines.length === 0) return
    const id = loc.block.id
    const firstLine = [...(lines[0] ?? [])]
    // 异库投影里的空行可能属于代码正文，不能像普通粘贴一样当分隔符丢弃。
    const rest = lines.slice(1).filter(line => mode === 'literal' || line.some(r => r.t !== 'text' || r.v.trim() !== ''))
    this.ed.beginUndoEntry()
    try {
      if (rest.length === 0) {
        const next = spliceRuns(loc.block.content, at, cutTo, firstLine)
        // 单行粘贴与打字同档（把字落进这一行）；多行分支含拆块，归结构路径
        this.ed.write((tx) => tx.patch(id, (b) => writeBlockContent(b, next)))
      } else {
        // 光标处切两半：首行接在左半后面，余下各成新块，**原右半接到最后一块尾部**
        const base = cutTo > at ? spliceRuns(loc.block.content, at, cutTo, []) : loc.block.content
        const [head, tail] = splitRuns(base, at)
        const first = joinRuns(head, firstLine)
        const created: Block[] = []
        for (const line of rest) {
          const c = mkBlock(line)
          applyDefaultStyle(c, { op: 'paste', current: loc.block, document: this.ed.presentation === 'document' })
          created.push(c)
        }
        const last = created[created.length - 1]!
        // 这是**刚造出来、还没进树**的新块（上面 `mkBlock` 那批）⇒ 不走内容写入入口，
        // 它的内容随构造一次给定；那里管的是「改写一个已经存在的地址」
        const tailOffset = plainLen(last.content)
        if (tail.length > 0) writeBlockContent(last, joinRuns(last.content, tail))
        const tailAnnos = splitAnnos(loc.block.annos, cutTo).right
        const movedAnnoIds = new Set(tailAnnos.map((anno) => anno.id))
        const shiftedTailAnnos = shiftAnnos(tailAnnos, tailOffset)
        if (shiftedTailAnnos.length > 0) last.annos = shiftedTailAnnos
        const list = loc.parent ? loc.parent.children : this.ed.doc.roots
        /**
         * 落点与 `insertBlockAfter` 同一条规则：section 根没有兄弟位，余下行成为它的**子块**
         * （往 `roots` 里插兄弟就是「看得见、写不回去」的死区）。其余块插在它后面的同级位。
         */
        const parentId = loc.parent ? loc.parent.id : loc.block.id
        const baseIndex = loc.parent ? list.indexOf(loc.block) + 1 : 0
        this.ed.write((tx) => {
          tx.patch(id, (b) => {
            writeBlockContent(b, first)
            if (movedAnnoIds.size > 0) b.annos = (b.annos ?? []).filter((anno) => !movedAnnoIds.has(anno.id))
          })
          created.forEach((c, i) => tx.insert(c, parentId, baseIndex + i))
        })
      }
    } finally {
      // 同上一档：粘贴独占一个撤销条目，且 `begin`／`finish` 在任何路径上都配对
      this.ed.finishUndoEntry('insert', Date.now(), { standalone: true })
    }
    this.ed.renderAll()
    this.ed.placeCaret(id, at + plainLen(firstLine))
    this.ed.emitChange('text')
  }

  /** 剪贴板本身是一枚链接（浏览器复制链接的多格式味）：落成 link 原子，地址显示才取标题。 */
  pasteLinkAt(
    target: PasteTarget,
    link: PasteLinkCandidate,
  ): void {
    if (!this.pasteTargetMatches(target)) return
    const loc = locate(this.ed.doc, target.blockId)
    if (!loc) return
    if (!canWriteText(loc.block)) return
    const selection = this.crossSelection(target.selection)
    if (selection) {
      const snapshot = inlineSelectionSnapshot(this.ed.doc, selection, (id) => this.ed.store.find(id))
      if (!snapshot) return
      const anchor = snapshot.text.trim()
      const replacement = linkRunOf(link.url, anchor === '' ? link.text : snapshot.text)
      const replaced = this.replaceCrossSelection([replacement], selection)
      if (replaced && anchor === '' && link.autoTitle) this.ed.events.onPastedLinkTitle?.(replacement.id)
      return
    }
    const at = target.cut ? Math.min(target.cut.from, target.cut.to) : target.offset
    const cutTo = target.cut ? Math.max(target.cut.from, target.cut.to) : target.offset
    const anchor = target.cut ? plainText(sliceRuns(loc.block.content, at, cutTo)).trim() : ''
    const inserted = linkRunOf(link.url, anchor !== '' ? anchor : link.text)
    const autoTitleRunId = anchor === '' && link.autoTitle ? inserted.id : null
    this.commitLinkReplace(loc, at, cutTo, inserted, autoTitleRunId)
  }

  /** 把一枚 link 原子写进光标所在行（选区替换同档），一笔撤销；光标落在原子后，按需通知取标题。 */
  private commitLinkReplace(loc: Located, at: number, cutTo: number, inserted: InlineRun, autoTitleRunId: string | null): void {
    const next = spliceRuns(loc.block.content, at, cutTo, [inserted])
    this.ed.beginUndoEntry()
    try {
      this.ed.write((tx) => tx.patch(loc.block.id, (b) => writeBlockContent(b, next)))
    } finally {
      /**
       * `begin` 与 `finish` **必须配对**：写抛异常（落点在这一笔里变成只读等）时也要收口。
       * 少这一下，`entryDepth` 会永久留下 1 ⇒ 此后所有编辑都记不进撤销栈，
       * 用户看到的是「粘贴之后 ⌘Z 什么都不做」。
       */
      this.ed.finishUndoEntry('insert', Date.now(), { standalone: true })
    }
    this.ed.renderAll()
    this.ed.placeCaret(loc.block.id, at + plainLen([inserted]))
    this.ed.emitChange('text')
    if (autoTitleRunId) this.ed.events.onPastedLinkTitle?.(autoTitleRunId)
  }

  /**
   * Markdown 粘贴（显式命令与默认粘贴的强信号升级共用）：解析出的整棵节树落进块树，不与当前正文合并。
   * 空块接管第一块，块选区态插在选区后面；只读行与查询抬头拒绝。
   * 整次动作只开一个撤销条目——结构插入与首块改写同笔。
   */
  pasteMarkdown(markdown: string, expected?: PasteTarget, source?: 'literal'): { applied: boolean; unsupported: string[]; refused: boolean } {
    if (expected && !this.pasteTargetMatches(expected)) return { applied: false, unsupported: [], refused: false }
    const cand = clipboardCandidates({ refs: null, text: markdown }, 'markdown')
    if (!cand.markdown) return { applied: false, unsupported: [], refused: false }
    return this.pasteParsed(cand.markdown.blocks, cand.markdown.unsupported, { targetId: expected?.blockId, source })
  }

  /** Structured paste 的唯一写入路径：落点、空行让位、一笔撤销与只读拒绝都在这里判。 */
  pasteParsed(
    blocks: readonly ParsedBlock[],
    unsupported: string[],
    /** `appendTo`：没有光标可参照时接在这一页末尾（末行可能是查询这类不收同级粘贴的块，不能拿它当落点） */
    opts?: { targetId?: string; appendTo?: string; source?: 'literal' },
  ): { applied: boolean; unsupported: string[]; refused: boolean } {
    if (blocks.length === 0) return { applied: false, unsupported, refused: false }
    if (this.ed.structuralScope === 'roots') return { applied: false, unsupported, refused: true }
    const selIds = opts?.targetId ? [] : this.ed.bsel.hasBlockSelection() ? this.ed.bsel.selectedRootIds() : []
    const targetId = opts?.appendTo ?? opts?.targetId ?? selIds[selIds.length - 1] ?? this.ed.sel?.aBlock ?? this.ed.rows()[0]?.block.id
    if (!targetId) return { applied: false, unsupported, refused: true }
    const target = this.ed.store.find(targetId) ?? locate(this.ed.doc, targetId)?.block
    const append = opts?.appendTo !== undefined
    if (!target || isQueryBlock(target) || isAutomationBlock(target) || (!append && !canWriteText(target))) {
      return { applied: false, unsupported, refused: true }
    }
    const floc = locate({ roots: this.ed.store.blocks } satisfies Doc, targetId)
    if (!floc) return { applied: false, unsupported, refused: true }
    const hasChecklist = parsedHasChecklist(blocks)
    if (hasChecklist && todoCheckTrashed(this.ed.store.blocks)) return { applied: false, unsupported, refused: true }
    // 空块且没有子树才让位：否则接管会把已有子块和粘来的节树混成一段
    const takeover = !append && selIds.length === 0 && isBlankPlaceholder(target)

    this.ed.beginUndoEntry()
    const inserted: string[] = []
    try {
      this.ed.write((tx) => {
        // 清单项的勾选定义与内容同笔落盘，避免值进库而 gutter 认不出属性
        if (hasChecklist) ensureTodoCheckInTx(this.ed.store.blocks, tx)
        // 解析树 → 块森林的构造只有一份（core），粘贴只管落点与一笔撤销；
        // 段落档随目的地呈现：文档模式根保 `p`，其余落大纲缺省块（与纯文本粘贴的 document 旗标同一输入）
        const forest = blocksOfParsed(
          blocks,
          {
            find: (id) => opts?.source === 'literal' ? undefined : this.ed.store.find(id),
            annoQuote: (id) => this.ed.store.index.annos.get(id)?.anno.quote?.exact,
          },
          { paragraphStyle: this.ed.presentation === 'document' ? 'preserve' : 'outline' },
        )
        const insertForest = (nodes: readonly Block[], parentId: string | null, at: number): void => {
          nodes.forEach((b, i) => {
            tx.insert(b, parentId, at + i)
            inserted.push(...flatten({ roots: [b] }).map((x) => x.id))
          })
        }

        if (takeover) {
          const first = forest[0]!
          // 首块接管目标行：类型与正文搬过去（围栏的 `_code`/`_lang` 只抄给了才写，与旧分支同口径）
          tx.patch(targetId, (b) => {
            setBlockType(b, blockTypeOf(first))
            writeBlockContent(b, first.content)
            const props = takeoverProps(b, first)
            if (props) b.props = props
            else delete b.props
          })
          insertForest(first.children, targetId, 0)
          insertForest(forest.slice(1), floc.parent?.id ?? null, floc.index + 1)
        } else if (append) {
          insertForest(forest, target.id, target.children.length)
        } else {
          insertForest(forest, floc.parent?.id ?? null, floc.index + 1)
        }
        return true
      })
    } catch (e) {
      // 异常路径也要收口，否则 `entryDepth` 留在 1，之后所有编辑都进不了撤销栈
      this.ed.finishUndoEntry('structural')
      throw e
    }
    this.ed.finishUndoEntry('insert', Date.now(), { standalone: true })
    this.ed.structTail(undefined, inserted)
    this.ed.emitChange('text')
    return { applied: true, unsupported, refused: false }
  }

  /**
   * 这次复制/剪切**作用在哪些块行上**（宿主行本身，不是引用指向的源）。
   * 块选区＝最上层根；镜像元素框选/光标＝`focusBlockId`；都没有才退到界首。
   * 与 `copySnapshot().ids` 分开：那个是「粘贴出的引用指向谁」（露面落到源）。
   */
  selectionBlockIds(): string[] {
    if (this.ed.bsel.hasBlockSelection()) return this.ed.bsel.selectedRootIds()
    const id = this.ed.focusBlockId() ?? this.ed.rows()[0]?.block.id
    return id ? [id] : []
  }

  /**
   * 复制快照：块选区＝最上层根（按序），否则当前目标块（镜像元素框选认宿主行）。
   * `text` 是随剪贴板走的正文味，`blockIds` 是这次真正被抓的块行（抖动反馈与剪切移动都用它），
   * `ids` 是引用味——露面块改指源（粘贴出的新引用指向源，不指向镜子自己）。
   */
  copySnapshot(): { ids: string[]; blockIds: string[]; text: string } | null {
    const find = (x: string) => this.ed.store.find(x)
    const blockIds = this.selectionBlockIds()
    if (blockIds.length === 0) return null
    const ids = blockIds.map((id) => copySourceIdOf(find(id), find)).filter(Boolean)
    if (ids.length === 0) return null
    return { ids, blockIds, text: this.selectedOutlineText(blockIds) }
  }

  /** 划选快照（⌘⇧C 的锚文本）：`selectionSpot` 已把「单块纯文本」的判据收在一处 */
  anchorSnapshot(): { id: string; text: string } | null {
    const spot = this.ed.selectionSpot()
    return spot ? { id: spot.blockId, text: spot.text } : null
  }

  /**
   * **多块的纯文本大纲**：「复制选中的块」在块选区与批量条里共用这一份（`text/plain` 的默认渲染）。
   *
   * 行由 core 的 `plainOutlineOfRoots` 产生（引用读现解析名、代码读原文），这里只负责
   * 「挑出最上层根」和「把 store 交给它解析引用」。结构化往返不经这份文本：
   * 引用味走 HTML 载荷、正文味走 Markdown 源载荷（见装配层复制端）。
   */
  selectedOutlineText(ids: readonly string[]): string {
    const find = (id: string) => this.ed.store.find(id)
    const roots = outlineRootsOf(ids, find, (id) => this.ed.store.parentIdInTree(id))
    if (roots.length === 0) return ''
    return plainOutlineOfRoots(roots, { find })
  }

  private refRunsTo({ ids, anchor }: ClipboardRefs): InlineRun[] {
    const { store } = this.ed
    return ids.map((id): InlineRun => {
      const block = store.find(id)
      // 局部工作集缺席不等于删除，保留原 ID 才能在显示引用时补读。
      const unloaded = !block && isUnloadedRefTarget(store, id)
      return {
        id: uuidv7Hex(),
        t: 'ref',
        to: unloaded || (block && !isDeleted(block)) ? id : undefined,
        label: block ? blockLabel(block, (key) => store.find(key)) : undefined,
        ...(anchor ? { anchor } : {}),
      }
    })
  }

  /**
   * 一行文本的行内升级：整行按 Markdown 解析，只取段落的行内结果（marks／链接／引用记号
   * 与整段解析同一份转换）。块形行（标题、列表、引文、围栏、分割线行首）退回字面——
   * 行内档不许吞掉行首记号，那是块判据的领地，弱信号时它保持原样。
   */
  private inlineRunsForLine(line: string): InlineRun[] {
    if (!line.trim()) return this.runsWithRefs(line)
    // 代码行形（运算符／关键字／`//`、`/*` 起头）不渲染：那是作为代码被复制的文本
    // 代码行不渲染行内记号；但 `$E=mc^2$` 的 `=` 是公式的一部分，不是代码信号。
    if (looksLikeCode(line) && !hasMathInline(line)) return this.runsWithRefs(line)
    const parsed = parseMarkdown(line)
    const b = parsed.blocks[0]
    if (
      !b ||
      parsed.blocks.length !== 1 ||
      b.kind !== undefined ||
      b.children.length > 0 ||
      (b.style !== undefined && b.style !== 'p')
    ) {
      return this.runsWithRefs(line)
    }
    return inlineRunsOf(b.inline, {
      find: (id) => this.ed.store.find(id),
      annoQuote: (id) => this.ed.store.index.annos.get(id)?.anno.quote?.exact,
    })
  }

  /**
   * 粘贴文本 → runs 的唯一入口：纯 URL 档在最前，其次句中 URL、`((id))` 记号。
   * 只在粘贴落定时扫一次；打字过程不做，免得半截网址被冻成原子。
   */
  private runsForPaste(text: string): InlineRun[] {
    const bare = bareExternalUrl(text)
    if (bare) return [linkRunOf(bare)]
    return this.runsWithRefs(text)
  }

  /** 句中 URL → link run；边界与协议白名单只有 `externalUrlSpans` 一份判据。 */
  private runsWithUrls(text: string, marks?: Marks): InlineRun[] {
    const spans = externalUrlSpans(text)
    if (spans.length === 0) return textRuns(text, marks)
    const out: InlineRun[] = []
    let at = 0
    for (const span of spans) {
      if (span.start > at) out.push(...textRuns(text.slice(at, span.start), marks))
      out.push(linkRunOf(span.url, span.text))
      at = span.end
    }
    if (at < text.length) out.push(...textRuns(text.slice(at), marks))
    return out
  }

  /** 正文里的 `((id))` 记号解析成引用 run；URL 扫描交给 `runsWithUrls`，不在同一处重写判据。 */
  private runsWithRefs(text: string, marks?: Marks): InlineRun[] {
    const tokens = refTokensIn(text)
    if (tokens.length === 0) return this.runsWithUrls(text, marks)
    const out: InlineRun[] = []
    let at = 0
    for (const t of tokens) {
      if (t.start > at) out.push(...this.runsWithUrls(text.slice(at, t.start), marks))
      const target = this.ed.store.find(t.id)
      if (!target) {
        out.push(...textRuns(text.slice(t.start, t.end), marks))
      } else {
        // to 指向 anno ⇒ 这一处显示成引文片段，而不是宿主块的名字
        const quote = this.ed.store.index.annos.get(t.id)?.anno.quote?.exact
        out.push({
          id: uuidv7Hex(),
          t: 'ref',
          to: t.id,
          label: blockLabel(target, (id) => this.ed.store.find(id)),
          ...(quote ? { anchor: quote } : {}),
        })
      }
      at = t.end
    }
    if (at < text.length) out.push(...this.runsWithUrls(text.slice(at), marks))
    return out
  }

  /**
   * 粘贴一份带引用味的载荷（文本态落点，paste 事件与命令共用）。
   *
   * 剪切味 ⇒ 整组**移动**到落点块的后面（一笔事务，id 不变；标记不消费 ⇒ 可反复贴、
   * 反复移）。引用味 ⇒ 落点处插行内引用原子（带锚文本写 `anchor`，显示名链照旧解析）。
   * 返回 `gone` ＝ 剪切味但源块已都不在 ⇒ 调用方按纯文本降级并给一句实话。
   */
  pasteRefsAt(
    target: PasteRunTarget,
    refs: ClipboardRefs,
  ): 'moved' | 'pasted' | 'gone' | 'refused' {
    if (refs.move) return this.moveClipboardRun(refs.ids, target.blockId, 'after')
    const loc = locate(this.ed.doc, target.blockId)
    if (!loc) return 'gone'
    // 只读行不落内容（与 `pasteTarget`／`pasteAt` 同一判据）
    if (!canWriteText(loc.block)) return 'refused'
    const selection = this.crossSelection(target.selection)
    const runs = this.refRunsTo(refs)
    if (selection && runs.length === 1) {
      return this.replaceCrossSelection(runs, selection) ? 'pasted' : 'refused'
    }
    /**
     * **多块引用味保住块边界**：复制了两个块，光标态粘贴就不是「两枚引用挤一行」。
     * 单个 id 仍是行内引用（往句子里放一枚引用）；非空划选仍走「替换选区」——
     * 用户明确在替这段字，拆成新块会把选区文字留在原地。
     */
    if (runs.length > 1 && !target.cut && this.ed.structuralScope !== 'roots') {
      return this.pasteRefBlocks(loc, runs)
    }
    const at = target.cut ? Math.min(target.cut.from, target.cut.to) : target.offset
    const cutTo = target.cut ? Math.max(target.cut.from, target.cut.to) : target.offset
    const next = spliceRuns(loc.block.content, at, cutTo, runs)
    this.ed.beginUndoEntry()
    try {
      // 与单行粘贴同档：把内容落进这一行
      this.ed.write((tx) => tx.patch(target.blockId, (b) => writeBlockContent(b, next)))
    } finally {
      // 粘贴独占一步（不并进前后打字）：否则「打了字紧接着贴引用」按一次 ⌘Z 会连刚打的字一起吃掉
      this.ed.finishUndoEntry('insert', Date.now(), { standalone: true })
    }
    this.ed.renderAll()
    // 光标落在**引用后面**：原子在 plain 偏移里各占 1 格（`plainText` 投影不含原子，不能拿它算）
    this.ed.placeCaret(target.blockId, at + plainLen(runs))
    this.ed.emitChange('text')
    return 'pasted'
  }

  /**
   * **多块引用味的块级落点**（光标态，`refs.ids.length > 1`）。
   *
   * 一个 id 一块，按序插在光标块后面；空行让位（第一枚引用占这一行），
   * section 根没有兄弟位 ⇒ 余下成为它的子块，与多行纯文本粘贴的落点规则同源。
   * 整组一笔事务、一步撤销。
   */
  private pasteRefBlocks(loc: Located, runs: InlineRun[]): 'pasted' {
    const blocks = runs.map((run) => mkBlock([run]))
    const blank = isBlankPlaceholder(loc.block)
    const rest = blank ? blocks.slice(1) : blocks
    const touched: string[] = []
    this.ed.beginUndoEntry()
    try {
      this.ed.write((tx) => {
        if (blank) {
          // 空行让位：第一枚引用占这一行，不再多留一条空块
          tx.patch(loc.block.id, (b) => writeBlockContent(b, blocks[0]!.content))
          touched.push(loc.block.id)
        }
        const parentId = loc.parent ? loc.parent.id : loc.block.id
        const list = loc.parent ? loc.parent.children : loc.block.children
        const base = loc.parent ? list.indexOf(loc.block) + 1 : 0
        rest.forEach((b, i) => {
          tx.insert(b, parentId, base + i)
          touched.push(b.id)
        })
      })
    } catch (e) {
      // `structTail` 只在成功路径跑；失败也要收口撤销条目，否则 entryDepth 永久留下
      this.ed.finishUndoEntry('structural')
      throw e
    }
    const last = blocks[blocks.length - 1]!
    this.ed.structTail({ id: last.id, off: plainLen(last.content) }, touched)
    this.ed.bsel.paintBlockSel()
    return 'pasted'
  }

  /**
   * 块选区态的粘贴落点：没有光标，⌘V 的东西作为新块落在选区后面。
   * 剪切味 ⇒ 移动到选区后（源没了 ⇒ 降级为文本）；引用味 ⇒ 每枚引用一块；
   * 结构化 HTML ⇒ 与 Markdown 命令同一份节树落点；纯文本 ⇒ 每行一块。
   */
  pasteIntoSelection(
    refs: ClipboardRefs | null,
    text: string,
    html = '',
    opts?: { force?: 'markdown' | 'plain' | 'literal'; uriList?: string },
  ): 'moved' | 'pasted' | 'gone' | 'refused' {
    const selIds = this.ed.bsel.selectedRootIds()
    const lastId = selIds[selIds.length - 1]
    if (!lastId) return 'refused'
    if (opts?.force === 'literal') return this.insertBlocksAfter(lastId, literalClipboardLines(text, 'literal').map(line => mkBlock(line)))
    if (!opts?.force && html) {
      const inline = inlinePayloadFromHtml(html)
      if (inline) {
        const blocks = freshInlineLines(inline.lines)
          .filter((line) => line.some((r) => r.t !== 'text' || r.v.trim() !== ''))
          .map((line) => mkBlock(line))
        if (blocks.length === 0) return 'pasted'
        return this.insertBlocksAfter(lastId, blocks)
      }
    }
    const plainText = opts?.force ? text : clipboardTextFallback(text, opts?.uriList)
    const cand = clipboardCandidates({ refs, text: plainText, html, uriList: opts?.uriList }, opts?.force)
    if (cand.refs?.move) {
      const r = this.moveClipboardRun(cand.refs.ids, lastId, 'after')
      if (r !== 'gone') return r
      const blocks = literalClipboardLines(text, 'move-source-gone').map(line => mkBlock(line))
      return this.insertBlocksAfter(lastId, blocks) === 'pasted' ? 'gone' : 'refused'
    } else if (cand.refs) {
      return this.insertBlocksAfter(lastId, this.refRunsTo(cand.refs).map((run) => mkBlock([run])))
    }
    if (cand.link) {
      const run = linkRunOf(cand.link.url, cand.link.text)
      const autoTitleRunId = cand.link.autoTitle ? run.id : null
      const r = this.insertBlocksAfter(lastId, [mkBlock([run])])
      if (r === 'pasted' && autoTitleRunId) this.ed.events.onPastedLinkTitle?.(autoTitleRunId)
      return r
    }
    const structured = cand.structured ?? cand.markdown ?? cand.outline ?? cand.grid
    if (structured) {
      const r = this.pasteParsed(structured.blocks, structured.unsupported, { targetId: lastId })
      return r.applied ? 'pasted' : 'refused'
    }
    // 空行不落块（与光标态 pasteAt 同口径）；全空粘贴无操作、不新起块。
    const contentLines = plainText.split(/\r\n?|\n/).filter((l) => l.trim() !== '')
    if (contentLines.length === 0) return 'pasted'
    if (cand.inline) {
      return this.insertBlocksAfter(lastId, contentLines.map((l) => mkBlock(this.inlineRunsForLine(l))))
    }
    return this.insertBlocksAfter(lastId, contentLines.map((l) => mkBlock(this.runsForPaste(l))))
  }

  /** 新块插到 `afterId` 后面（同级位；日记根的兄弟位按整片森林算，不是本视图的 roots） */
  private insertBlocksAfter(afterId: string, blocks: Block[]): 'pasted' | 'refused' {
    if (this.ed.structuralScope === 'roots' || blocks.length === 0) return 'refused'
    const floc = locate({ roots: this.ed.store.blocks }, afterId)
    if (!floc) return 'refused'
    // 纯文本粘贴 / 引用块：只补没有显式样式的；显式 `_style` 是作者写下的语义，不覆盖
    for (const b of blocks) if (b.props?._style === undefined) applyDefaultStyle(b, { op: 'paste', document: this.ed.presentation === 'document' })
    this.ed.beginUndoEntry()
    try {
      this.ed.write((tx) => blocks.forEach((b, i) => tx.insert(b, floc.parent?.id ?? null, floc.index + 1 + i)))
    } catch (e) {
      // 失败也要收口（`structTail` 只在成功路径上跑），否则 `entryDepth` 会永久留下
      this.ed.finishUndoEntry('structural')
      throw e
    }
    this.ed.structTail(undefined, flatten({ roots: blocks } satisfies Doc).map((b) => b.id))
    this.ed.bsel.paintBlockSel()
    return 'pasted'
  }

  /**
   * 剪贴板移动的核心：把一组块搬到目标块 `zone` 侧，**一笔事务**（undo 一步全回）。
   *
   * 为什么不复用拖拽的 `moveBlocksTo`：那条管道的源必须在本文档里，而剪切粘贴的源
   * 可以在任何页——⌘X 在 A 页、⌘V 在 B 页是主用法。⇒ 源按**整片森林**定位，
   * 落点仍在本视图。同一笔里先在原位 no-op 记下「改前落点」（撤销按 prev 恢复，
   * 不先记会被迁移途中的 prev 污染）、再追加成 run、逆序插回目标位——
   * 这本次序账与多块拖拽是同一本。
   *
   * **落点 = 光标所在的那一行**，由 `blankRowKind` 一份判据给：
   *   · 空行（没正文、可写）是占位 ⇒ 整组占它那一行、它同笔软删让位。否则无论插在
   *     它前面还是后面，都会多留一条空行，看起来就是「块跳过光标一行」；
   *     让位后原光标宿主已不在画面上 ⇒ 光标交给搬来的最后一块的块尾；
   *   · 空行下面挂着子树（容器档）⇒ 让位时把子树按原序交给最后一块接住，
   *     并把这一行原来的折叠态也带过去；屏幕上只变一行，子块的深度与次序不变。
   *     三条例外退回「收首子块、不删这一行」：它带属性、最后一块不许有子块、
   *     搬来的块里有它的子孙（换父会成环）。
   *
   * 派生面（查询结果／镜像）不收结构性粘贴：结果行不是块的位置。
   * 标记是意图不是锁：调用方对同一份剪贴板可以反复调（反复贴＝反复移）。
   */
  private moveClipboardRun(ids: readonly string[], targetId: string, zone: 'before' | 'after'): 'moved' | 'gone' | 'refused' {
    if (this.ed.structuralScope === 'roots') return 'refused'
    const forest: Doc = { roots: this.ed.store.blocks }
    const byId = locateAll(forest)
    const tgt = byId.get(targetId)
    if (!tgt) return 'refused'
    const parentId = tgt.parent?.id ?? null
    const live: Array<{ id: string; loc: Located }> = []
    for (const id of [...new Set(ids)]) {
      const b = this.ed.store.find(id)
      if (!b || isDeleted(b)) continue
      const loc = byId.get(id)
      if (loc) live.push({ id, loc })
    }
    if (live.length === 0) return 'gone'
    // 目标落在被搬的子树里（含目标就是被搬块自己）⇒ 拒：那会造环，与拖拽同一条守卫
    for (const { id } of live) {
      if (id === targetId || isDescendantOf(targetId, id, byId)) return 'refused'
    }
    if (parentId !== null) {
      const parent = this.ed.store.find(parentId)
      if (!parent || isDeleted(parent) || typeDeclOf(parent).children === 'none') return 'refused'
    }

    const row = blankRowKind(tgt.block)
    const host = live[live.length - 1]!
    /**
     * 空行让位 ＝ 来的块占它那一行、它同笔软删。容器档额外把子树交给 host 接住，
     * 否则软删这一行会连整棵子树一起藏掉。三条例外退回「收首子块、不删这一行」的
     * 老落点：宁可多留一行，也不静默丢配置／造环。
     */
    const takeOver = row === 'placeholder' || (
      row === 'container'
      && Object.keys(tgt.block.props ?? {}).length === 0
      && typeDeclOf(host.loc.block).children !== 'none'
      && !live.some(({ id }) => isDescendantOf(id, targetId, byId))
    )
    const siteParent = takeOver ? parentId : row === 'container' ? targetId : parentId
    // 让位 ⇒ 用它自己的下标；退化到首子块 ⇒ 0；普通块 ⇒ 按 zone 插在前／后
    const at = takeOver ? tgt.index : row === 'container' ? 0 : tgt.index + (zone === 'after' ? 1 : 0)
    // 目标下标之前的本批块会先被摘走 ⇒ 目标下标前移（与多块拖拽同一本账）
    let index = at
    for (const { loc } of live) if (loc.parent?.id === siteParent && loc.index < at) index--
    /** 子块清单要在动手前抓：事务里再 locate 读到的是一棵已经改过的树 */
    const inherited = takeOver && row === 'container' ? liveChildren(tgt.block).map((b) => b.id) : []
    const wasFolded = inherited.length > 0 && isFolded(this.ed.doc, targetId)
    this.ed.beginUndoEntry()
    try {
      this.ed.write((tx) => {
        /** 原位软删即可（与库里所有删除同一条路径，撤销一步全回）：空行不留在中间 */
        if (takeOver) tx.remove(targetId)
        /**
         * 接住的子块先在**原位** no-op 记一笔改前落点：不记的话，K1 搬走之后 K2
         * 会把「E 的首位」当成自己的原位，撤销时两块都往首位插 ⇒ 次序翻转。
         * 这条与下面搬动整组时的 no-op 是同一本次序账，不是第二套规则。
         */
        inherited.forEach((kid, i) => tx.move(kid, targetId, i))
        // 再按原序追加到 host 尾部（host 自带的子块在前，两棵子树各自成段）
        for (const kid of inherited) tx.move(kid, host.id, Number.MAX_SAFE_INTEGER)
        for (const { id, loc } of live) if (loc.parent) tx.move(id, loc.parent.id, loc.index)
        for (const { id } of live) tx.move(id, siteParent, Number.MAX_SAFE_INTEGER)
        for (let i = live.length - 1; i >= 0; i--) tx.move(live[i]!.id, siteParent, Math.max(0, index))
        for (const { id } of live) tx.patch(id, (x) => (x.modified = Date.now()))
      })
    } catch (e) {
      // `structTail` 只在成功路径上跑；失败时这里收口，别把 `entryDepth` 留下
      this.ed.finishUndoEntry('structural')
      throw e
    }
    // 折叠态跟着子树走：换父不该把用户折起来的子树自动摊开（折叠态不进撤销）
    if (wasFolded) setCollapsed(this.ed.doc, host.id, true)
    const caret = takeOver && !this.ed.bsel.hasBlockSelection()
      ? { id: host.id, off: plainLen(host.loc.block.content) }
      : undefined
    this.ed.structTail(caret)
    this.ed.bsel.paintBlockSel()
    return 'moved'
  }
}
