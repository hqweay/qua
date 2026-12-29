/**
 * 插入：结构插入（正文／待办／分割线／查询／看法／露面）与行内原子插入（引用／外链／资产）。
 *
 * 从 BlockEditor 拆出的协作对象：没有自有状态，全部经 `ed`。「空块原地转」与
 * 「section 根插成首子块」两套判据只住这一份（`insertSiteOf` 管落点、这里只解释意图）。
 * 撤销粒度的口径：用户按的是**一次**插入，同一个动作里造出的多个块共用一个撤销条目。
 */
import {
  ASSET_TYPE,
  QUOTE_TYPE,
  CALLOUT_PROP,
  CODE_TEXT_PROP,
  CODE_TYPE,
  DEFAULT_BLOCK_TYPE,
  DIVIDER_TYPE,
  FOLLOW_VIEW,
  LANG_PROP,
  LOOK_PROP,
  VIEWS_PROP,
  canonicalEmbedRef,
  canonicalViews,
  upsertView,
  locate,
  insertSiteOf,
  parentSiblingSlot,
  isBlankPlaceholder,
  mkBlock,
  mkQueryBlock,
  applyDefaultStyle,
  declareOwnProp,
  ownPropIds,
  setChecklistState,
  TODO_CHECK_PROP_ID,
  defaultStyleFor,
  setBlockStyle,
  styleOf,
  setBlockType,
  MATH_TYPE,
  MATH_TEXT_PROP,
  isEmbedBlock,
  typeDeclOf,
  writeBlockContent,
  uuidv7Hex,
  blockLabel,
  copyTextOf,
  canRewriteContent,
  canWriteText,
  liveChildren,
  resolveRef,
  REF_MARKER,
  dropInsertSite,
  dropInsertSiteExternal,
  dropMoveExternal,
  descendants,
  hasDescendant,
  unfoldBlock,
  writeBlockSource,
  flatten,
  type Block,
  type BlockSource,
  type Located,
  type QuerySpec,
} from '../../core/index.ts'
import type { SqlQuerySpec } from '../../core/query/sql.ts'
import { isSqlQuerySpec } from '../../core/query/sql.ts'
import type { InsertQueryInit } from '../../core/infra/ports.ts'
import {
  insertRunAt,
  mathRunOf,
  plainLen,
  plainText,
  removeRunById,
  textRuns,
  type AssetRun,
  type LinkRun,
  type RefRun,
  type Run,
  type RunWithId,
} from '../../core/model/runs.ts'
import { hasRefFlavor, type RefFlavor } from '../../core/model/ref-flavor.ts'
import type { Tx } from '../../core/kb/types.ts'
import { buildTemplateBody, writeTemplateInsert, type TemplateTxHost } from '../../core/automation/template-insert.ts'
import { ensureTodoCheckInTx, hasChecklistBlock, todoCheckTrashed } from '../../core/kb/ensure-todo-check.ts'
import { pathTo } from '../../core/model/tree.ts'
import type { Doc } from '../../core/model/model.ts'
import type { BlockEditor } from './editor.ts'

export class InsertOps {
  private readonly ed: BlockEditor

  constructor(ed: BlockEditor) {
    this.ed = ed
  }

  /**
   * **找到那一块**：先本视图，再退回整片森林。
   *
   * 只用于「**读**它的形状／写它的内容」这类不依赖「它在哪一屏」的动作
   * （类型转换、摘露面、把引用摊开）。⚠️ **位置动作不许用它兜底**：
   * 建块/移动的落点由 `insertSiteOf` 按「它在这棵树里的位置」算，而那个位置
   * 可能根本不在这台编辑器的装载里 —— 真那么建出来的块没有可画的父行，
   * 随后的重载会把**整屏**换成那一块（实测：17 块 → 1 块，屏幕上像是"什么都没了"）。
   * 位置动作只用 `locate(this.ed.doc, …)`：找不到就是「这一屏里没有它」，
   * 该拒绝而不是在别处动。
   */
  private locOf(id: string): Located | null {
    return locate(this.ed.doc, id) ?? locate({ roots: this.ed.store.blocks }, id)
  }

  /**
   * 「插成首个子块」的落点父块是段落时返回它：调用方先收口事务，再交装配层问一次
   * 「转为列表项并继续」。返回 `null` ＝ 照常插。
   */
  private paragraphFirstChild(site: { kind: string; parentId: string | null }): Block | null {
    if (site.kind !== 'first-child' || !site.parentId) return null
    const parent = this.ed.store.find(site.parentId) ?? locate(this.ed.doc, site.parentId)?.block
    return parent && styleOf(parent) === 'p' ? parent : null
  }

  /**
   * 空块原地复用：内容不动，但样式回到「新造一块」的缺省（斜杠 `/正文块` 落在
   * 一个 `p` 空行上时，用户要的是普通正文，不是保留那一行的段落样式）。
   * 调用方已经 `beginUndoEntry`；这里负责写样式或收口。
   */
  private useBlankWithDefaultStyle(b: Block): string | null {
    const style = defaultStyleFor({ op: 'insert', current: b, document: this.ed.presentation === 'document' })
    if (styleOf(b) === style) {
      this.ed.abortUndoEntry()
      this.ed.placeCaret(b.id, 0)
      return b.id
    }
    const ok = this.ed.write((tx) => {
      tx.patch(b.id, (x) => {
        setBlockStyle(x, style)
      })
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 }, [b.id])
    return b.id
  }

  /**
   * 插入一条清单项（斜杠「待办项」）：普通正文块带内置勾选槽位，定义与块同笔物化。
   * 空行原地转清单与正文插入同一落点判据；勾选定义在回收站时拒绝落笔（不复活也不造半批）。
   */
  insertChecklistAfter(id: string, text = '', opts: { reuseBlank?: boolean } = {}): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    if (todoCheckTrashed(this.ed.store.blocks)) return null
    this.ed.beginUndoEntry()
    const blank = opts.reuseBlank === false ? false : isBlankPlaceholder(loc.block)
    if (blank && text === '') return this.useBlankWithChecklist(loc.block)
    const b = mkBlock(text)
    applyDefaultStyle(b, { op: 'insert', current: loc.block, document: this.ed.presentation === 'document' })
    setChecklistState(b, false)
    const site = insertSiteOf(loc, { blank: false })
    if (!site || site.kind === 'replace') {
      this.ed.abortUndoEntry()
      return null
    }
    const pParent = this.paragraphFirstChild(site)
    if (pParent) {
      this.ed.abortUndoEntry()
      this.ed.requestParagraphParent(pParent, () => this.insertChecklistAfter(id, text, opts))
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : site
    const ok = this.ed.write((tx) => {
      ensureTodoCheckInTx(this.ed.store.blocks, tx)
      tx.insert(b, at.parentId, at.index)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 })
    return b.id
  }

  private useBlankWithChecklist(b: Block): string | null {
    const style = defaultStyleFor({ op: 'insert', current: b, document: this.ed.presentation === 'document' })
    const needsStyle = styleOf(b) !== style
    const needsSlot = !ownPropIds(b).includes(TODO_CHECK_PROP_ID)
    if (!needsStyle && !needsSlot) {
      this.ed.abortUndoEntry()
      this.ed.placeCaret(b.id, 0)
      return b.id
    }
    const ok = this.ed.write((tx) => {
      ensureTodoCheckInTx(this.ed.store.blocks, tx)
      tx.patch(b.id, (x) => {
        if (needsStyle) setBlockStyle(x, style)
        if (needsSlot) declareOwnProp(x, TODO_CHECK_PROP_ID)
      })
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 }, [b.id])
    return b.id
  }

  /**
   * 在**当前光标/选区**处插入一段模板：选区被替换、光标落 `{{cursor}}`（缺省落末块末尾）、
   * 一笔撤销。
   *
   * 这是「插入文本」的编辑器原语（命令 handler 用）。**与自动化文本动作共用同一份
   * 建树与落笔实现**（`core/automation/template-insert.ts`）：模板体是 Markdown，
   * 单块并入光标行、带身体的整片插到后面、段根落成首个子块。这里只负责 DOM／撤销收尾。
   */
  insertTextAt(text: string): boolean {
    if (text === '') return false
    const sel = this.ed.sel
    if (!sel || sel.aBlock !== sel.hBlock) return false
    const id = sel.aBlock
    const loc = this.locOf(id)
    if (!loc || !canWriteText(loc.block)) return false
    const from = Math.min(sel.aOff, sel.hOff)
    const to = Math.max(sel.aOff, sel.hOff)
    const marker = uuidv7Hex()
    const body = buildTemplateBody(text, Date.now(), {
      document: this.ed.presentation === 'document',
      cursorMarker: marker,
      deps: {
        find: (bid) => this.ed.store.find(bid),
        annoQuote: (aid) => this.ed.store.index.annos.get(aid)?.anno.quote?.exact,
      },
    })
    if (body.roots.length === 0) return false
    const needsChecklist = hasChecklistBlock(body.roots)
    if (needsChecklist && todoCheckTrashed(this.ed.store.blocks)) return false
    const inserted: string[] = []
    for (const root of body.roots) for (const b of flatten({ roots: [root] })) inserted.push(b.id)
    this.ed.beginUndoEntry()
    let landing: { id: string; off: number } | null = null
    try {
      this.ed.write((tx) => {
        if (needsChecklist) ensureTodoCheckInTx(this.ed.store.blocks, tx)
        const host: TemplateTxHost = {
          get: (bid) => this.ed.store.find(bid),
          roots: () => this.ed.store.blocks,
          pathOf: (bid) => pathTo({ roots: this.ed.store.blocks } satisfies Doc, bid) ?? [],
          patch: (bid, fn) => tx.patch(bid, fn),
          insert: (block, parentId, index) => tx.insert(block, parentId, index),
        }
        const r = writeTemplateInsert(host, id, from, to, body, Date.now())
        landing = { id: r.landing.blockId, off: r.landing.from }
        return true
      })
    } catch (e) {
      this.ed.abortUndoEntry()
      throw e
    }
    this.ed.structTail(landing, [id, ...inserted])
    return true
  }

  /** 整块换成一段纯文本（清除所有格式与原子；命令/测试用） */
  setText(id: string, text: string): void {
    const loc = locate(this.ed.doc, id)
    if (!loc) return
    this.ed.beginUndoEntry()
    const next = textRuns(text)
    this.ed.write((tx) => tx.patch(id, (b) => writeBlockContent(b, next)))
    this.ed.finishUndoEntry('insert')
    this.ed.renderBlock(id)
    this.ed.emitChange('text')
  }

  /**
   * 在当前块后面插入一个块（`/` 命令与测试用）。
   *
   * **插入点本身是空块时，改它，而不是在它下面再造一个**：
   * 用户在一行空白里打 `/` 选「正文块」，想要的是「这一行就是正文」，
   * 而不是「多出一个空行、原来那个还留在上面」。
   *
   * ⚠️ **任意 section 根**（页／天／查询记录）要插成它的子块，不能插成 `roots[n]`：
   * 视图层没有「根级同级」这个真实位置，插进去的块没有家。
   * ⚠️ 「空块」的判据是**正文为空且没有子块**：有子块的块不能被改掉类型/值 ——
   *    那会让子树挂在一个用户没打算改的块下面。
   */
  insertBlockAfter(
    id: string,
    text: string,
    /**
     * 「空块原地改」的复用支。省略 ＝ 复用（斜杠菜单的口径：空行打 `/正文` 是把这一行
     * 变成正文）；**显式的「在下方新建块」必须关掉它**——否则对一个空代码块按「新建」
     * 会把光标放回原块，一块都不建（看起来就是按钮没反应）。
     */
    opts: { reuseBlank?: boolean } = {},
  ): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    this.ed.beginUndoEntry()
    const blank = opts.reuseBlank === false ? false : isBlankPlaceholder(loc.block)
    if (blank && text === '') return this.useBlankWithDefaultStyle(loc.block)
    const b = mkBlock(text)
    applyDefaultStyle(b, { op: 'insert', current: loc.block, document: this.ed.presentation === 'document' })
    /**
     * **落点只由 `tx.insert` 算**（它按整片森林取兄弟列表）。
     * 这里不能再顺手 `splice`/`unshift` 一下：那样同一件事就有两个计算者，
     * 而树的身份只有一份 —— 谁先算、谁后算，读者无从判断。
     *
     * section 根（页／天／查询记录）没有兄弟位，插成它的**首个子块**：
     * 视觉上「根行之后」就是第一个子块，写回也按 root id 走。
     *
     * 事务里**只**开结构那一笔：`b` 自带的属性随整块落库 ——
     * `insert` 已经为每个新块报了 `{parent,index}`，再补一条 `prop.set` 就是同一件事记两遍。
     *
     * 声明「不许有子块」的根在这里容纳不下一个新块：直接返回 `null`，
     * 事务里什么都没写 ⇒ 没有任何 op。
     */
    const site = insertSiteOf(loc, { blank: false })
    if (!site || site.kind === 'replace') {
      this.ed.abortUndoEntry()
      return null
    }
    const pParent = this.paragraphFirstChild(site)
    if (pParent) {
      this.ed.abortUndoEntry()
      this.ed.requestParagraphParent(pParent, () => this.insertBlockAfter(id, text, opts))
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : site
    const ok = this.ed.write((tx) => {
      tx.insert(b, at.parentId, at.index)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 })
    return b.id
  }

  /**
   * 插入可写正文的带类型块（引文/代码块）。
   *
   * 与只读组件的 `insertTypedAfter` 不同，这里不再留一个额外空光标位：代码块自己就是正文。
   * 空块原地换骨架，撤销一次回到空行；有正文则在下面新建，一次动作一笔事务。
   *
   * `initialCode` 是代码身体的**初始文档**（图表插入的模板走这里）：标题行不动，
   * 模板住 `_code` —— 块的第一行仍然是名字，不是代码。
   */
  insertEditableTypeAfter(id: string, typeId: string, lang?: string, initialCode?: string): string | null {
    return this.insertEditableTypedAfter(id, typeId, (b) => {
      if (typeId !== CODE_TYPE) return
      if (lang) b.props = { ...(b.props ?? {}), [LANG_PROP]: lang }
      if (initialCode && initialCode !== '') {
        b.props = { ...(b.props ?? {}), [CODE_TEXT_PROP]: initialCode }
      }
    })
  }

  /**
   * 插入一个**数学块**（行就是公式）：空行原地变身，有内容在下面新建。
   *
   * 与代码块同一条落点纪律，差别只在身体**不是** `_code`：TeX 源是 content 里的
   * 一枚 `MathRun`，块类型只声明「这一行是公式」。新块带一个空源，随后由调用方
   * 打开源编辑器；空源不是「没有公式」——它是「还没写」，与空代码块同一条。
   *
   * `insertTypedAfter` 会在新块后面留一个空块当光标位（数学块的行只读，不能直接
   * 落光标）；那个空块是用户下一句话的落点，不是第二份数学。
   */
  insertMathBlockAfter(id: string, tex = ''): string | null {
    const source = tex.trim()
    return this.insertTypedAfter(id, MATH_TYPE, (b) => {
      // 行＝标题（空），身体＝`_math`；公式不再住 content 的 display MathRun。
      writeBlockContent(b, [])
      if (source !== '') b.props = { ...(b.props ?? {}), [MATH_TEXT_PROP]: source }
    })
  }

  /**
   * 在给定落点插一枚**行内数学式**（`$...$`）。落点显式给，理由同 `insertAssetAt`：
   * 异步/跨入口的动作不能按「此刻光标」猜，先捕获，再插。
   *
   * @returns 新 run 的 id；块不在了或偏移越界 ⇒ `null`（一个字节都不写）
   */
  insertMathAt(blockId: string, offset: number, tex = ''): string | null {
    const loc = this.locOf(blockId)
    if (!loc) return null
    const len = plainLen(loc.block.content)
    if (offset < 0 || offset > len) return null
    this.ed.beginUndoEntry()
    const run = mathRunOf(tex, false)
    const next = insertRunAt(loc.block.content, offset, run)
    this.ed.commitContent(blockId, next, 'other', offset + 1)
    return run.id
  }

  /** 在当前光标处插一枚行内数学式（入口应先捕获落点；这是便捷版）。 */
  insertMathAtCaret(tex = ''): string | null {
    const id = this.ed.sel?.aBlock ?? this.ed.rows()[0]?.block.id
    if (!id) return null
    return this.insertMathAt(id, this.ed.sel?.aOff ?? 0, tex)
  }

  /**
   * 建一个**无来源的媒体块草稿**（空的 `core/asset`）：行内身体由装配层画原地输入框，
   * 用户粘贴/选文件/填路径之后才落来源；与旧在线视频「先出输入框」同一形状，但骨架统一。
   */
  insertMediaDraftAfter(id: string): string | null {
    return this.insertTypedAfter(id, ASSET_TYPE, (b) => {
      writeBlockContent(b, [])
    })
  }

  /**
   * 插入一个**媒体/文件块**（行是标题/说明，身体是来源）：空行原地变身，有字则在下面新建。
   *
   * 来源三种（owned/external/remote）走同一个 `BlockSource`，块类型一律 `core/asset`；
   * 机身差异只在来源与 mime，不再有第二种视频块骨架。
   */
  insertAssetBlockAfter(id: string, source: BlockSource, title?: string): string | null {
    const created = this.insertEditableTypedAfter(id, ASSET_TYPE, (b) => {
      writeBlockSource(b, source)
      /**
       * 书/媒体的名字由调用方给（图片不写：文件名是机器名，说明由作者写）。
       * 传进来的是已判过 mime 的名字；这里不再判种类——落点只解释意图。
       */
      if (title !== undefined && title.trim() !== '') writeBlockContent(b, textRuns(title.trim()))
    })
    if (created) this.focusAdjacentBlankAfter(created)
    return created
  }

  /**
   * **只把空白行变成媒体/文件块**：非空白行不动，返回 `false`
   * 让调用方退回行内原子（图在句子里仍按行内放，媒体不走行内）。
   */
  turnBlankIntoAssetBlock(id: string, source: BlockSource, title?: string): boolean {
    const loc = locate(this.ed.doc, id)
    if (!loc || !isBlankPlaceholder(loc.block)) return false
    this.ed.beginUndoEntry()
    const ok = this.ed.write((tx) => {
      tx.patch(loc.block.id, (b) => {
        setBlockType(b, ASSET_TYPE)
        writeBlockSource(b, source)
        if (title !== undefined && title.trim() !== '') writeBlockContent(b, textRuns(title.trim()))
      })
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return false
    }
    this.ed.structTail(null, [loc.block.id])
    this.focusAdjacentBlankAfter(loc.block.id)
    return true
  }

  /**
   * **资产块插入后的光标**：落到紧邻的空行，别落进刚藏起来的说明行。
   *
   * 图片的下一步通常是继续写，不是给图起名；而说明行在展开态是 0 高的，
   * 把光标放进去会把它临时叫出来（`data-caret`），刚说完“默认不显示”又弹一条。
   * 只找**紧邻的既有空行**：不造块、不进撤销栈；没有就保持调用方原来的落点。
   */
  private focusAdjacentBlankAfter(id: string): boolean {
    const loc = locate(this.ed.doc, id)
    if (!loc) return false
    const siblings = loc.parent ? liveChildren(loc.parent) : this.ed.doc.roots
    const next = siblings[loc.index + 1]
    if (!next || !isBlankPlaceholder(next)) return false
    this.ed.placeCaret(next.id, 0)
    return true
  }

  /**
   * 带类型的可编辑块：落点（空行原地／下方新建）、一笔撤销、光标收尾全在这里。
   * 差异只有 `decorate`（类型自己的参数），别再各写一份落点判据。
   */
  private insertEditableTypedAfter(id: string, typeId: string, decorateExtra: (b: Block) => void): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    const decorate = (b: Block) => {
      setBlockType(b, typeId)
      decorateExtra(b)
    }
    this.ed.beginUndoEntry()
    if (isBlankPlaceholder(loc.block)) {
      this.ed.write((tx) => tx.patch(loc.block.id, (b) => decorate(b)))
      this.ed.structTail(null, [loc.block.id])
      return loc.block.id
    }
    const b = mkBlock('')
    decorate(b)
    const site = insertSiteOf(loc, { blank: false })
    if (!site || site.kind === 'replace') {
      this.ed.abortUndoEntry()
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : site
    const ok = this.ed.write((tx) => {
      tx.insert(b, at.parentId, at.index)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 })
    return b.id
  }

  /**
   * 插入一个**引述容器**：抬头块只画变体徽章，正文住在第一行子块里。
   *
   * 为什么是两块一笔（`beginUndoEntry`）：每一行要能单独引用 ⇒ 行必须是独立的块；
   * 而用户按的是「插一条引述」这一次动作 ⇒ 抬头＋首行同笔撤销。空块原地换骨架时
   * 原内容搬进首行（不丢字），否则抬头留空、在下面新建一整组。
   */
  insertQuoteAfter(id: string, variant?: string): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    this.ed.beginUndoEntry()
    const head = isBlankPlaceholder(loc.block) ? loc.block : mkBlock('')
    const line = mkBlock('')
    const carried = isBlankPlaceholder(loc.block) ? '' : plainText(loc.block.content)
    if (carried !== '') writeBlockContent(line, textRuns(carried))
    const decorate = (b: Block) => {
      setBlockType(b, QUOTE_TYPE)
      if (variant) b.props = { ...(b.props ?? {}), [CALLOUT_PROP]: variant }
    }
    const ok = this.ed.write((tx) => {
      if (head === loc.block) {
        // 空块原地换骨架：先清掉占位正文，子树继续挂在它下面（抬头接管）
        tx.patch(head.id, (b) => {
          writeBlockContent(b, [])
          decorate(b)
        })
        tx.insert(line, head.id, 0)
      } else {
        decorate(head)
        const site = insertSiteOf(loc, { blank: false })
        if (!site || site.kind === 'replace') return false
        const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : site
        tx.insert(head, at.parentId, at.index)
        tx.insert(line, head.id, 0)
      }
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    unfoldBlock(this.ed.doc, head.id)
    // 光标落在首行：抬头是 chrome，不是写字的地方
    this.ed.structTail({ id: line.id, off: 0 })
    return line.id
  }

  /**
   * 在 `id` **上方**插一个空正文块（⌘⇧↵），返回新块 id。
   *
   * 与 `insertBlockAfter` 同一套判据，只有落点方向不同：
   *   · 空块 ⇒ 意图已经满足：不动模型、不记撤销，光标落回它自己块首；
   *   · section 根没有「上方兄弟位」⇒ 退化为它的首个子块（判据在 `insertSiteOf` 的
   *     `before` 注释里，不在编辑器里另判一份）；
   *   · 其余 ⇒ 插在**上一个兄弟位**，新块成为当前块的前一个同级。
   *
   * 落点只由 `insertSiteOf` ＋ `tx.insert` 算（理由同 `insertBlockAfter`：树的身份只有一份）。
   */
  insertBlockBefore(id: string, opts: { reuseBlank?: boolean } = {}): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    this.ed.beginUndoEntry()
    const blank = opts.reuseBlank === false ? false : isBlankPlaceholder(loc.block)
    if (blank) return this.useBlankWithDefaultStyle(loc.block)
    const site = insertSiteOf(loc, { blank: false, dir: 'before' })
    if (!site || site.kind !== 'before' && site.kind !== 'first-child') {
      this.ed.abortUndoEntry()
      return null
    }
    const pParent = this.paragraphFirstChild(site)
    if (pParent) {
      this.ed.abortUndoEntry()
      this.ed.requestParagraphParent(pParent, () => this.insertBlockBefore(id, opts))
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : site
    const b = mkBlock('')
    applyDefaultStyle(b, { op: 'insert', current: loc.block, document: this.ed.presentation === 'document' })
    const ok = this.ed.write((tx) => {
      tx.insert(b, at.parentId, at.index)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 })
    return b.id
  }

  /**
   * 在 `id` 块的**首个子位**插一个空正文块（⇧↵「新建子块」），返回新块 id；
   * 目标类型声明容不下子块 ⇒ null。
   *
   * 与块尾 Enter 的 child 支同形（同一个意图：「在这一行下面开始写一层」——两个交互入口
   * 必须落在同一处，否则就是「同一动作不同落点」的漂移）；与自动化步骤
   * `core.tree/insert-template` **不共用**：那是规则动作（绑 id、无光标、插模板），
   * 这是编辑意图（缺省取光标块、光标进新块）。
   *
   * 「插进这一块里面」不是 `insertSiteOf` 的问题形状（它回答「相对这一行插哪」），
   * 但守卫与它根分支同源：同一条 `typeDeclOf(b).children` 判据。空块目标不特判——
   * 空行变容器，无害、零新判据。
   */
  insertChild(id: string): string | null {
    const loc = locate(this.ed.doc, id)
    if (!loc) return null
    if (typeDeclOf(loc.block).children === 'none') return null
    if (this.ed.requestParagraphParent(loc.block, () => this.insertChild(id))) return null
    const b = mkBlock('')
    const kids = liveChildren(loc.block)
    applyDefaultStyle(b, { op: 'insert-child', parent: loc.block, prev: kids[kids.length - 1], document: this.ed.presentation === 'document' })
    this.ed.beginUndoEntry()
    const ok = this.ed.write((tx) => {
      tx.insert(b, id, 0)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    unfoldBlock(this.ed.doc, id)
    this.ed.structTail({ id: b.id, off: 0 })
    return b.id
  }

  /**
   * 在当前块的**父块的下一兄弟位**插一个空块（⌥↵）。
   *
   * 面向自动化创作时的层跳转：站在孙块上要给 A 添一个子块、让「在 A 下新建子块」
   * 规则开火，就必须在目标层**直接出生**。走「Enter 建同级 + Shift+Tab 反缩进」
   * 会让新块先以 A 的子块身份出生，规则在移动之前就写完了——那正是要避开的误写。
   *
   * 落点复用 `parentSiblingSlot`（与反缩进同一条判据）；父是装载根时它没有落点，
   * 这里返回 null，不造写不回去的块。
   */
  insertParentSibling(id: string): string | null {
    if (!locate(this.ed.doc, id)) return null
    const slot = parentSiblingSlot(this.ed.doc, id)
    if (!slot) return null
    const b = mkBlock('')
    applyDefaultStyle(b, { op: 'insert', document: this.ed.presentation === 'document' })
    this.ed.beginUndoEntry()
    const ok = this.ed.write((tx) => {
      tx.insert(b, slot.parentId, slot.index)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: b.id, off: 0 })
    return b.id
  }

  /**
   * 插入一个**分割线**：用户要的是分隔，不是给这条线起名。
   *
   * 为什么它不是 `insertBlockAfter`：插进去之后光标该落到**下面那一行**（写下一段），
   * 不是落进说明格——`---` 打出来也一样。所以插入动作自己负责在下面留一个空块当落点
   * （判据与形状见 `insertTypedAfter`）；说明由用户点线去写。
   *
   * 空行原地变线的那一支没有「下面那一行」：光标留在说明格里（不放会整个消失——
   * 这一行刚换成线，选区旧位置已经不存在了）。要写在下面，↵ 即可。
   */
  insertDividerAfter(id: string): boolean {
    const made = this.insertTypedAfter(id, DIVIDER_TYPE)
    if (made === null) return false
    if (made === id) this.ed.placeCaretAndFocus(id, 0)
    return true
  }

  /**
   * 建一个**查询块**（`/查询` 的唯一落点），返回它的 id。
   *
   * 落点与「插入其他块」同一套，判据是**这一行本身空不空**：
   *   · 空块 ⇒ **原地变成**查询块（不多出一行空行）—— 用户在一行空白里要一个查询，
   *     要的就是那一行变成查询，而不是「多一个查询、原来那行还留在上面」；
   *   · 有正文 ⇒ 在它**后面**新建同级块。section 根没有兄弟位，插成它的首个子块
   *     （与 `insertBlockAfter` 同一条规则：视觉上「根行之后」就是第一个子块）。
   *
   * 查询块没有可写的正文（`canWriteText` 为假）⇒ 两种落点都要在它**后面**留一个空块当光标位，
   * 否则插完光标悬空、下一句话没处落。
   *
   * 条件种子按**新查询块的容器**给（`$self` 解析成它所在的那一层）：
   * 有容器 ⇒「这一处下面」；没有（森林顶层）⇒ 全库。
   */
  insertQueryAfter(id?: string, init?: InsertQueryInit): string | null {
    /**
     * 缺省落点是**光标所在块**，不是「当前打开的那一屏」（`ws.activeId`）。
     *
     * 两者在日记流里一定不同：activeId 是**第一个**根（那一天的段头），光标却在最后一天的
     * 某一行 ⇒ 按 activeId 建会把查询扔到整个流的顶部。这条口径与其它「插块」命令同源
     * （`curBlock` 也是先取光标、再退回首行）。
     */
    const target = id !== undefined && id !== '' ? id : (this.ed.caretBlock() ?? this.ed.rows()[0]?.block.id ?? '')
    if (target === '') return null
    const loc = this.locOf(target)
    if (!loc) return null
    this.ed.beginUndoEntry()
    const parentId = loc.parent?.id ?? null
    /**
     * **新查询一条都不查**（空条件 ＝ 永不命中）：先给条件，结果才会出现。
     *
     * 曾经在这里按「落点有没有父块」给 `{up:{is:'$self'}}`（＝这一页之下）——那是
     * 「顺手先看看这一页」的便利，代价是**新建即出现一大批行**，用户读成「它自己
     * 在乱查」；而条件该由用户给（条件树／筛选都就位了）。落点仍按 `insertSiteOf` 判。
     */
    const seed: QuerySpec | SqlQuerySpec = init?.spec ?? { where: { any: [] } }
    const blank = isBlankPlaceholder(loc.block)
    const view = init?.viewKind
      ? {
          id: uuidv7Hex(),
          kind: init.viewKind,
          ...(init.viewKind === 'chart' && isSqlQuerySpec(seed) && init.chart !== undefined ? { chart: init.chart } : {}),
        }
      : null
    const query = mkQueryBlock({
      name: '',
      spec: seed,
      icon: isSqlQuerySpec(seed) ? 'lucide:database' : 'lucide:list-filter',
      ...(view ? { views: [view], activeView: view.id } : {}),
    })
    const empty = mkBlock('')
    applyDefaultStyle(empty, { op: 'insert', document: this.ed.presentation === 'document' })

    /**
     * 空块：**原地改**（正文本来就是空的，一个字节都不丢），只在后面补一个落点。
     * 已有的属性（标签之类）留着 —— 换成查询不等于把它们删掉。
     */
    if (blank) {
      const ok = this.ed.write((tx) => {
        tx.patch(loc.block.id, (b) => {
          b.props = { ...(b.props ?? {}), ...(query.props ?? {}) }
          b.modified = Date.now()
        })
        tx.insert(empty, parentId, loc.index + 1)
        return true
      })
      if (!ok) {
        this.ed.abortUndoEntry()
        return null
      }
      this.ed.structTail({ id: empty.id, off: 0 }, [loc.block.id, empty.id])
      return loc.block.id
    }

    const site = insertSiteOf(loc, { blank: false })
    if (!site || site.kind === 'replace') {
      this.ed.abortUndoEntry()
      return null
    }
    const pParent = this.paragraphFirstChild(site)
    if (pParent) {
      this.ed.abortUndoEntry()
      this.ed.requestParagraphParent(pParent, () => this.insertQueryAfter(id, init))
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : { parentId: site.parentId, index: site.index }
    const ok = this.ed.write((tx) => {
      tx.insert(query, at.parentId, at.index)
      tx.insert(empty, at.parentId, at.index + 1)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: empty.id, off: 0 }, [query.id, empty.id])
    return query.id
  }

  /**
   * 斜杠「插入看法」的落点：建（或空块原地转）一个**预配看法**的容器块，返回它的 id。
   *
   * 落点与 `insertQueryAfter` 同一条判据（空块原地转／有正文插兄弟，`insertSiteOf` 收口）。
   * 看法配置作为**初始 props** 随整块落库（`mkQueryBlock` 同形）：调用方经
   * `withBlockOwnerData` 规范化后传入，本方法不解释它的内容——这样视图配置的写
   * 仍然只有 `ViewOwnerStore` 一份语义，这里只是搭车。
   *
   * 与查询块的两处不同：
   *   · 容器块**有可写正文**（那一行就是它的名字）⇒ 光标落进块自己，不留尾部空块；
   *   · 空块原地转时也不新增落点块——那一行原地变成容器，光标留在原地。
   *
   * `blanks`：随容器一起建几个空子块（分栏要一插进来就看得见两格），同一步撤销。
   */
  insertViewAfter(id?: string, ownerProps?: Record<string, unknown>, blanks = 0): string | null {
    const target = id !== undefined && id !== '' ? id : (this.ed.caretBlock() ?? this.ed.rows()[0]?.block.id ?? '')
    if (target === '') return null
    const loc = this.locOf(target)
    if (!loc) return null
    this.ed.beginUndoEntry()

    const blank = isBlankPlaceholder(loc.block)
    if (blank) {
      const ok = this.ed.write((tx) => {
        tx.patch(loc.block.id, (b) => {
          b.props = { ...(b.props ?? {}), ...(ownerProps ?? {}) }
          b.modified = Date.now()
        })
        for (let i = 0; i < blanks; i++) tx.insert(mkBlock(''), loc.block.id, i)
        return true
      })
      if (!ok) {
        this.ed.abortUndoEntry()
        return null
      }
      this.ed.structTail(null, [loc.block.id])
      return loc.block.id
    }

    const site = insertSiteOf(loc, { blank: false })
    if (!site || site.kind === 'replace') {
      this.ed.abortUndoEntry()
      return null
    }
    const pParent = this.paragraphFirstChild(site)
    if (pParent) {
      this.ed.abortUndoEntry()
      this.ed.requestParagraphParent(pParent, () => this.insertViewAfter(id, ownerProps, blanks))
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : { parentId: site.parentId, index: site.index }
    const view = mkBlock('', ownerProps ? { props: ownerProps } : {})
    const ok = this.ed.write((tx) => {
      tx.insert(view, at.parentId, at.index)
      for (let i = 0; i < blanks; i++) tx.insert(mkBlock(''), view.id, i)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: view.id, off: 0 }, [view.id])
    return view.id
  }

  /**
   * 插入一块**插入后不把光标留给自己**的块（分割线／露面／公式身体），返回它的 id
   * （原地改类型时就是 `id` 自己）。
   *
   * 判据是**意图**不是可写性：用户按「插入分割线」要的是分隔，不是给这条线起名；
   * 公式块要的是身体，代码块才走可写正文那一支（`insertEditableTypeAfter`）。
   * 所以这里统一在下方补一个空块接光标——分割线的说明由用户点线去写。
   *
   * 分两支，判据是**插入点本身是不是一个空块**：
   *   · 空块 ⇒ 它**原地变成**这个类型（不新建）—— 用户在一行空白里要一个分隔线，
   *     得到的就是那一行变成分隔线，而不是分隔线 + 多出来的空行；
   *   · 有内容 ⇒ 在它下面**新建**，并留一个空块给光标。
   *
   * ⚠️ 改类型那一支**不新建块**，所以撤销一次就回到「那行还是空白」。
   * ⚠️ 新建那一支**两个块共用一个撤销条目**：用户按的是一次「插入」，
   *    撤销一次该回到按下之前，而不是先撤光标再撤组件。
   *
   * `decorate` 在同一次事务里给新块补属性（露面的指针、看法）——分开写会变成两条 op、
   * 两次撤销，而用户按的是一次「插入」。
   */
  private insertTypedAfter(
    id: string,
    typeId: string,
    decorate?: (b: Block) => void,
    prepare?: (tx: Tx, loc: Located) => void,
  ): string | null {
    /**
     * 定位**先看本视图，再退回整片森林**：命令带的是块 id，而当前活动编辑器可能是
     * 一面镜像的岛（它的 `doc.roots` 只有源那一棵）。只看本视图会让「在镜像里展开引用」
     * 这类动作找不到宿主块——不报错，只是没反应。
     */
    const loc = this.locOf(id)
    if (!loc) return null
    this.ed.beginUndoEntry()

    /**
     * 空块 ⇒ 原地变类型。
     * 判据要**两块都空**：正文为空、且没有子块。有子块的块不能变成组件 ——
     * 那会把子树藏进一行摘要后面（组件块不许有子块，子块看不见）。
     */
    if (isBlankPlaceholder(loc.block)) {
      // 原地改类型是一次属性写入：`_type` 一条 op，撤销一次回到「那行还是空白」。
      // 改类型也算一次改动 ⇒ 时刻并进同一笔（第二条 op）。
      this.ed.write((tx) => {
        prepare?.(tx, loc)
        tx.patch(loc.block.id, (b) => {
          setBlockType(b, typeId)
          decorate?.(b)
          b.modified = Date.now()
        })
      })
      this.ed.structTail(null, [loc.block.id])
      return loc.block.id
    }

    const widget = mkBlock('')
    setBlockType(widget, typeId)
    decorate?.(widget)
    const empty = mkBlock('')
    applyDefaultStyle(empty, { op: 'insert', document: this.ed.presentation === 'document' })
    // 两个块共用一笔（用户按的是一次「插入」）；落点与 `insertNear` 同一条规则：
    // section 根没有兄弟位，插成它的首两个子块
    const site = insertSiteOf(loc, { blank: false })
    if (!site || site.kind === 'replace') {
      this.ed.abortUndoEntry()
      return null
    }
    const pParent = this.paragraphFirstChild(site)
    if (pParent) {
      this.ed.abortUndoEntry()
      this.ed.requestParagraphParent(pParent, () => this.insertTypedAfter(id, typeId, decorate, prepare))
      return null
    }
    const at = site.kind === 'first-child' ? { parentId: site.parentId, index: 0 } : site
    const ok = this.ed.write((tx) => {
      prepare?.(tx, loc)
      tx.insert(widget, at.parentId, at.index)
      tx.insert(empty, at.parentId, at.index + 1)
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return null
    }
    this.ed.structTail({ id: empty.id, off: 0 })
    return widget.id
  }

  /**
   * 在 `id` 下面插入一次**露面**（镜像／大纲表格），返回露面块的 id。
   *
   * 引用块的指针就是正文里那枚普通块引用—— 看法选择挂在位置上的 `_look`，定义住在**源块**的命名视图上。
   * 写进指针的目标一律用 `canonicalEmbedRef` 收到**引用链的最终源**：镜像的镜像＝源的镜像，
   * 不会留下指向另一面镜子的第二层指针。`mirror` 跟随源时继承链上的看法选择；
   * `table` 在最终源上建一张命名视图，并把这一处的 `_look` 指向它。
   */
  insertEmbedAfter(id: string, targetId: string, view: 'mirror' | 'table' = 'mirror'): string | null {
    /**
     * ⚠️ **不要**在这里判 `targetId === id`：那是最常见的一种用法——「在我这一块下面
     * 再放一份这一块的镜像」。目标是自己不等于「露面指向自己」：露面块的 id 是新发的，
     * 自指只可能来自坏数据（由 `resolveEmbed` 的 `self` 态兜）。
     */
    const find = (x: string) => this.ed.store.find(x)
    const base = canonicalEmbedRef({ block: targetId, view: FOLLOW_VIEW }, find)
    const viewId = view === 'table' ? `v-${uuidv7Hex().slice(0, 16)}` : base.view
    const target = find(base.block)
    const label = target ? blockLabel(target, find) : ''
    return this.insertTypedAfter(
      id,
      DEFAULT_BLOCK_TYPE,
      (b) => {
        writeBlockContent(b, [refRunOf(base.block, label)])
        if (viewId !== '') b.props = { ...(b.props ?? {}), [LOOK_PROP]: viewId }
      },
      // 建的那张视图写在**最终源**上，与插引用块同一笔（不留「有引用没视图」的半截）
      view === 'table'
        ? (tx) =>
            tx.patch(base.block, (t) => {
              const views = canonicalViews(t.props?.[VIEWS_PROP], { kind: 'children', blockId: base.block })
              t.props = { ...(t.props ?? {}), [VIEWS_PROP]: upsertView(views, { id: viewId, kind: 'list-table' }) }
            })
        : undefined,
    )
  }

  /**
   * **把一枚行内引用就地展开成露面块**：摘掉那一枚原子，在它所在块的下面插一块。
   *
   * 为什么是「下面」而不是「在文字中间劈开」：劈开要把 marks／annos／子块归属按三条规则
   * 各算一次（拆块那条路径），而这一步的用户意图只是「这一处引用要摊开看」——
   * 摊开的东西放在这句话下面，是能一眼验证的落点；劈错一次却要撤销两回。
   *
   * 一次动作一笔事务：摘原子与插露面块共用一个撤销条目（用户按的是一次「展开」）。
   */
  expandAtomToEmbed(atomId: string, view: 'mirror' | 'table' = 'mirror'): string | null {
    const hit = this.ed.findRun(atomId)
    if (!hit || hit.run.t !== 'ref' || !hit.run.to) return null
    const hostId = hit.block.id
    const find = (x: string) => this.ed.store.find(x)
    const base = canonicalEmbedRef({ block: hit.run.to, view: FOLLOW_VIEW }, find)
    const viewId = view === 'table' ? `v-${uuidv7Hex().slice(0, 16)}` : base.view
    const target = find(base.block)
    const label = target ? blockLabel(target, find) : ''
    return this.insertTypedAfter(
      hostId,
      DEFAULT_BLOCK_TYPE,
      (b) => {
        writeBlockContent(b, [refRunOf(base.block, label)])
        if (viewId !== '') b.props = { ...(b.props ?? {}), [LOOK_PROP]: viewId }
      },
      (tx) => {
        tx.patch(hostId, (b) => writeBlockContent(b, removeRunById(b.content, atomId)))
        if (view === 'table') {
          tx.patch(base.block, (t) => {
            const views = canonicalViews(t.props?.[VIEWS_PROP], { kind: 'children', blockId: base.block })
            t.props = { ...(t.props ?? {}), [VIEWS_PROP]: upsertView(views, { id: viewId, kind: 'list-table' }) }
          })
        }
      },
    )
  }

  /**
   * 移除一次露面（只删露面块；源与其它露面不动）。
   *
   * ⚠️ 走**整片森林**定位，不走 `this.doc`：命令可能从一面镜像里发起（活动编辑器是岛），
   *    而要被摘掉的露面块在另一个视图里。按 `doc` 找会「找不到 ⇒ 什么都不做」。
   *    删除仍然是一笔事务（产 op、能撤销），只是不再有「补一块落点」那套窗口语义——
   *    露面块从不是装载根。
   */
  removeEmbed(hostId: string): boolean {
    const b = this.ed.store.find(hostId)
    if (!b || !isEmbedBlock(b)) return false
    this.ed.beginUndoEntry()
    this.ed.write((tx) => tx.remove(hostId))
    this.ed.structTail()
    return true
  }

  /**
   * 在**当前光标**处插一枚原子 run（引用／外链共用；资产的落点是显式捕获的，走下面那一条）。
   * @returns 新 run 的 id；此刻没有可落的块 ⇒ `null`
   */
  private insertRun(run: RunWithId): string | null {
    const id = this.ed.sel?.aBlock ?? this.ed.rows()[0]?.block.id
    if (!id) return null
    const loc = this.locOf(id)
    if (!loc) return null
    const off = this.ed.sel?.aOff ?? 0
    this.ed.beginUndoEntry()
    const next = insertRunAt(loc.block.content, off, run)
    this.ed.commitContent(id, next, 'other', off + 1)
    return run.id
  }

  /**
   * 在光标处插一枚引用 run（页引用／行内标签／实例胶囊共用；风味由调用方给）。
   * 返回 run id。
   *
   * `anchor` **只由显式命名入口给**（按别名点名、插入时用户自己打的名字）：
   * 那是「用户想让这一处叫什么」，不是插入时刻的静默快照。没给 ⇒ 不写
   * （继续跟随目标改名；否则「这一处显示什么」会有两个书写入口且无人负责同步）。
   */
  insertRef(opts: { to: string; label: string; flavor?: RefFlavor; anchor?: string; date?: string }): string | null {
    return this.insertRun(refRunOf(opts.to, opts.label, opts.flavor, opts.anchor, opts.date))
  }

  /**
   * **把一枚引用换成「目标文本 + 标记引用」**：文字留在原处，指向源的边也留着。
   *
   * 用途：想改写／续写这段文字，又不想丢掉指向源的边。文本取目标**此刻**的名字
   * （`targetLabel`，不是这一处的 anchor——用户要的是源上的文字），标记是同一目标上
   * 一枚 `anchor = '*'` 的引用；两枚 run 同笔事务、一次撤销。
   *
   * 只对普通块引用（非 `#`）且目标可解析时成立：`#` 的语义是「提及」，给它换显示名
   * 会把 `#X` 读成 `#自定义`；dangling 没有文本可搬。
   */
  runToTextAlias(runId: string): boolean {
    const hit = this.ed.findRun(runId)
    if (!hit || hit.run.t !== 'ref' || hasRefFlavor(hit.run) || !hit.run.to) return false
    const view = resolveRef((id) => this.ed.store.find(id), hit.run)
    const source = view.targetLabel ?? ''
    if (view.state !== 'resolved' || source === '') return false
    const marks = hit.run.marks
    const text: Run = { t: 'text', v: source, ...(marks ? { marks } : {}) }
    const marker: RefRun = {
      ...refRunOf(hit.run.to, source, undefined, REF_MARKER),
      ...(marks ? { marks } : {}),
    }
    const next = hit.block.content.flatMap((r) => (r.t !== 'text' && r.id === runId ? [text, marker] : [r]))
    this.ed.beginUndoEntry()
    this.ed.commitContent(hit.block.id, next, 'other')
    return true
  }

  /**
   * **带风味的引用 → 普通引用**：只摘掉 `flavor`，目标与 run id 都不变。
   *
   * 为什么不给 `#` 加自定义锚文本：`#` 是种类记号，后面必须是目标的名字；
   * 想让这一处换个说法，先诚实变换成引用，再改它的显示名——两件事两步，
   * 但每一步都说真话。正文边（反链、查询）不随这次变换改变。
   */
  mentionToRef(runId: string): boolean {
    const hit = this.ed.findRun(runId)
    if (!hit || hit.run.t !== 'ref' || !hasRefFlavor(hit.run) || !hit.run.to) return false
    if (!this.ed.store.find(hit.run.to)) return false
    const next = hit.block.content.map((r) => {
      if (r.t !== 'ref' || r.id !== runId) return r
      const plain: RefRun = { ...r }
      delete plain.flavor
      return plain
    })
    this.ed.beginUndoEntry()
    this.ed.commitContent(hit.block.id, next, 'other')
    return true
  }

  /**
   * **应用子块**：把引用目标的子块**复制**到宿主块下（最前面，挨着这一行）。
   *
   * 两档：
   *   · `ref` —— 每个直接子块造一枚**引用块**（指针：源改它跟）；
   *   · `text` —— 每个子块造一个**文本块**，并**递归**它的活子块（快照：源改它不跟）。
   *     文本取这一行的可读投影（引用读成名字），空行退回显示名；代码/查询的**身体**
   *     不是这一行的字，不搬。
   *
   * 源块不动（这是复制，不是移动）；整批一笔事务、一次撤销；新块统一落在
   * `children[0..]`，原有的子块让到后面。
   */
  applyRefChildren(atomId: string, mode: 'text' | 'ref'): boolean {
    const hit = this.ed.findRun(atomId)
    if (!hit || hit.run.t !== 'ref' || hasRefFlavor(hit.run) || !hit.run.to) return false
    const host = hit.block
    if (!canRewriteContent(host)) return false
    const target = this.ed.store.find(hit.run.to)
    if (!target || target.id === host.id) return false
    const kids = liveChildren(target)
    if (kids.length === 0) return false
    const find = (id: string) => this.ed.store.find(id)
    const textOf = (b: Block): string => {
      const line = copyTextOf(b.content, find)
      return line !== '' ? line : blockLabel(b, find)
    }
    const buildText = (b: Block): Block => {
      const made = mkBlock(textOf(b))
      made.children = liveChildren(b).map(buildText)
      return made
    }
    const made = mode === 'ref'
      ? kids.map((k) => mkBlock([refRunOf(k.id, blockLabel(k, find))]))
      : kids.map(buildText)
    this.ed.beginUndoEntry()
    const ok = this.ed.write((tx) => {
      made.forEach((b, i) => tx.insert(b, host.id, i))
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return false
    }
    this.ed.structTail(null, [host.id, ...made.map((b) => b.id)])
    return true
  }

  /**
   * **与原块交换**：把「带着这枚引用的这一行（宿主块）」和引用目标交换位置。
   *
   *   · `row`  —— 只换两行；双方的**直接子块留在原位**，改认新来的父
   *               （`h*` 留在宿主的老位置、归目标；`s*` 留在目标的老位置、归宿主）。
   *   · `subtree` —— 整棵子树一起换（子块跟着自己的父走）。
   *
   * 守卫（菜单与命令各判一次，命令面对 HTTP/自动化也安全）：宿主与目标都在**当前文档**、
   * 都有父（不换段根）、都是可写内容块（页/日记/标签这类身份块的正文是名字，不能当货物搬）、
   * 互不为祖先、不是同一块。引用 run 留在宿主里，交换后仍指向目标（目标已到宿主的老位置）。
   */
  swapRefHost(atomId: string, mode: 'row' | 'subtree'): boolean {
    const hit = this.ed.findRun(atomId)
    if (!hit || hit.run.t !== 'ref' || hasRefFlavor(hit.run) || !hit.run.to) return false
    const host = hit.block
    const target = this.ed.store.find(hit.run.to)
    if (!target || target.id === host.id) return false
    if (!canRewriteContent(host) || !canRewriteContent(target)) return false
    const doc = this.ed.doc
    const hLoc = locate(doc, host.id)
    const sLoc = locate(doc, target.id)
    if (!hLoc?.parent || !sLoc?.parent) return false
    if (hasDescendant(doc, host.id, target.id) || hasDescendant(doc, target.id, host.id)) return false
    const hKids = liveChildren(host)
    const sKids = liveChildren(target)
    this.ed.beginUndoEntry()
    const ok = this.ed.write((tx) => {
      tx.move(target.id, hLoc.parent!.id, hLoc.index)
      tx.move(host.id, sLoc.parent!.id, sLoc.index)
      if (mode === 'row') {
        // 子块留在原位：把双方的直接子块交给新来的父（各自的子树跟着子块走）
        hKids.forEach((k, i) => tx.move(k.id, target.id, i))
        sKids.forEach((k, i) => tx.move(k.id, host.id, i))
      }
      return true
    })
    if (!ok) {
      this.ed.abortUndoEntry()
      return false
    }
    const off = this.ed.sel?.aBlock === host.id ? (this.ed.sel?.aOff ?? 0) : 0
    this.ed.structTail({ id: host.id, off }, [host.id, target.id, ...hKids.map((k) => k.id), ...sKids.map((k) => k.id)])
    return true
  }

  /**
   * **⌥ 拖的落手**：在拖拽落点插一组引用块（每个被拖块一枚 `RefRun`），原块不动。
   *
   * 与 `insertRef` 分工：那个往**已有正文**的光标位插一枚 run；这个造**新块**——
   * 拖拽自带显式的三区落点，`insertSiteOf`（回答「没给落点时插哪」）不适用。
   * 两者共用的是「一枚引用长什么样」：`RefRun`，`to`＝源块 id，`label`＝命名快照
   * （显示名一律现算，这里只给源进回收站之后的兜底）。
   *
   * 落点复用 `dropInsertSite`：与普通拖的 `dropMove` 是同一份判据，只少「摘掉自己」那一格
   * ⇒ 悬停高亮画在哪，引用就落在哪；不另写第二套三区规则。
   *
   * **不补空块**：补位纪律属于「没有可写正文的块」（分割线／查询／露面）。
   * 这里插的是普通可写块，光标落到最后一枚的引用之后即可。
   *
   * **源不必在这一份 doc 里**：引用只需要「指向谁 ＋ 显示什么」，侧槽卡／挂载区／
   * 别的露面拖来的块都能落成引用（普通拖在这一格走 `dropMoveExternal`）。
   * 两种来源各用自己那一份落点判据——它们本来就是「同一件事的两个版本」：
   * 源在 doc 内用 `dropInsertSite`（与 `dropMove` 同一份，只少「摘掉自己」那格）；
   * 源在外用 `dropMoveExternal`（外部位移本来就没有「摘掉自己」那格）。
   *
   * 整组多选：N 块各一枚引用，同笔事务 ⇒ 一次撤销全回。
   */
  insertRefDrop(
    ids: readonly string[],
    targetId: string | null,
    zone: 'before' | 'after' | 'inside',
    opts: { external?: boolean; allowSourceInside?: boolean } = {},
  ): boolean {
    const doc = this.ed.doc
    const find = (id: string) => this.ed.store.find(id)
    const roots = [...new Set(ids)]
    if (roots.length === 0) return false
    const locOf = new Map(roots.map((id) => [id, opts.external ? undefined : locate(doc, id)] as const))
    const external = roots.filter((id) => !locOf.get(id) && find(id))
    const internal = roots.filter((id) => Boolean(locOf.get(id)))
    // 有既不在 doc 里、store 里也查不到的 id ⇒ 不是一次有效拖拽
    if (internal.length + external.length !== roots.length) return false
    // 一次拖拽只有一个来源（侧槽卡／挂载区／正文），不会混着来
    if (external.length > 0 && internal.length > 0) return false
    const fromOutside = external.length > 0
    /** 段根（页／天／查询记录）没有兄弟位：日记流是真实日期序、查询结果集是视图序 */
    if (!opts.external && roots.some((id) => locOf.get(id)?.parent === null)) return false
    if (targetId !== null) {
      const tgt = locate(doc, targetId)
      if (!tgt) return false
      // doc 内的目标也是段根时，before/after 会给它造一个没有家的兄弟；
      // 外部位移没有这个问题（`dropMoveExternal` 自己把 before/after 折成 inside）
      if (!fromOutside && tgt.parent === null && zone !== 'inside') return false
      // 落点不能落在被拖的子树里（含被拖块自己）——与单块拖拽同一条守卫。
      // 文档引用只把目标当作一条引用边的落点，源块不搬动，因此允许落在源文档内部。
      for (const id of roots) {
        if (!opts.allowSourceInside && id === targetId) return false
        if (opts.allowSourceInside) continue
        const isInside = fromOutside ? descendants(find(id)!).some((b) => b.id === targetId) : hasDescendant(doc, id, targetId)
        if (isInside) return false
      }
    }
    const first = roots[0]!
    /**
     * 段落不装子块：**在算落点之前**问一次（core 的 `dropInsertSite` 见到 p 父会直接
     * 返 null，等到那时就没有「转为列表项并继续」的机会了）。⌥ 拖进来的引用块同样是
     * 「加一个子块」。
     */
    const targetLoc = targetId === null ? null : locate(doc, targetId)
    const preParent =
      targetId === null
        ? (doc.roots[doc.roots.length - 1] ?? null)
        : zone === 'inside'
          ? (targetLoc?.block ?? null)
          : (targetLoc?.parent ?? targetLoc?.block ?? null)
    if (preParent && styleOf(preParent) === 'p') {
      this.ed.requestParagraphParent(preParent, () => this.insertRefDrop(ids, targetId, zone, opts))
      return false
    }
    const site = fromOutside
      ? (opts.allowSourceInside
          ? dropInsertSiteExternal(doc, targetId, zone)
          : dropMoveExternal(doc, find(first)!, targetId, zone))
      : dropInsertSite(doc, first, targetId, zone)
    if (!site) return false
    // 派生面（查询结果／镜像）：落点必须还在本文档里（与 `moveStaysInside` 同一条门）
    if (this.ed.structuralScope === 'roots' && (site.parentId === null || !locate(doc, site.parentId))) return false

    const made = roots.map((id) => {
      const src = find(id)
      const b = mkBlock([refRunOf(id, src ? blockLabel(src, find) : '')])
      applyDefaultStyle(b, { op: 'insert', document: this.ed.presentation === 'document' })
      return b
    })
    this.ed.beginUndoEntry()
    this.ed.write((tx) => {
      made.forEach((b, i) => tx.insert(b, site.parentId, site.index + i))
    })
    /**
     * **插进了折叠的层就展开它**：inside 的落点父可能是收着的（「这一行收着」是视图态，
     * 不进事务）——不展开的话引用块真的插进去了，屏幕却一丝不动，读起来就是
     * 「拖了没反应」。普通拖在同一格走 `structuralMove` 的 `unfoldId`，这里同口径。
     */
    if (zone === 'inside' && site.parentId) unfoldBlock(this.ed.doc, site.parentId)
    const last = made[made.length - 1]!
    this.ed.structTail({ id: last.id, off: plainLen(last.content) })
    this.ed.bsel.paintBlockSel()
    return true
  }

  /**
   * 在光标处插一枚外链 run（`core.editor/insert-link` 的落点）。
   *
   * ⚠️ url 的合法性由调用方用 `core/link.ts` 的 `checkExternalUrl` 判过：
   *    编辑器只管形状，协议的取舍不属于它。
   */
  insertLink(opts: { url: string; text?: string }): string | null {
    return this.insertRun(linkRunOf(opts.url, opts.text))
  }

  /**
   * 在**给定落点**插一枚资产 run。
   *
   * 为什么落点要显式给、而不是「插到当前光标」：入库是异步的（算 hash、写字节、读尺寸），
   * 这期间光标会动、块甚至会被删。正确的顺序是**先捕获 `{blockId, offset}`**，
   * 字节落库成功后再按捕获点插 —— 按当前光标插会把图插到用户后来移到的地方。
   *
   * @returns 新 run 的 id；块不在了或 offset 越界 ⇒ `null`（一个字节都不写，不静默插到别处）
   */
  insertAssetAt(blockId: string, offset: number, asset: string, snap?: { label?: string }): string | null {
    const loc = this.locOf(blockId)
    if (!loc) return null
    const len = plainLen(loc.block.content)
    if (offset < 0 || offset > len) return null
    this.ed.beginUndoEntry()
    const run: AssetRun = {
      id: uuidv7Hex(),
      t: 'asset',
      asset,
      ...(snap?.label ? { label: snap.label } : {}),
    }
    const next = insertRunAt(loc.block.content, offset, run)
    this.ed.commitContent(blockId, next, 'other', offset + 1)
    return run.id
  }

  /** 在当前光标处插一枚资产 run（落点捕获的便捷版；入口应当用 `insertAssetAt`）。 */
  insertAsset(asset: string, snap?: { label?: string }): string | null {
    const id = this.ed.sel?.aBlock ?? this.ed.rows()[0]?.block.id
    if (!id) return null
    return this.insertAssetAt(id, this.ed.sel?.aOff ?? 0, asset, snap)
  }

  /** 当前光标落点（粘贴/选文件时**先捕获**它，入库回来按它插） */
  caretPoint(): { blockId: string; offset: number } | null {
    const blockId = this.ed.sel?.aBlock ?? this.ed.rows()[0]?.block.id
    if (!blockId) return null
    return { blockId, offset: this.ed.sel?.aOff ?? 0 }
  }
}

/**
 * 一枚引用 run 的形状（两条插入路径共用：光标位插入 / 拖拽落点插块）。
 *
 * 为什么收成一个函数：形状写两遍，`flavor`／`anchor` 这类字段的口径迟早有一处漏掉，
 * 而漏掉的表现是「同一个引用在两处长得不一样」。
 *
 * `anchor` 只有**显式命名入口**会传（按别名点名、插入时用户自己打的名字）；空串等于没写。
 */
function refRunOf(to: string, label: string, flavor?: RefFlavor, anchor?: string, date?: string): RefRun {
  const text = anchor?.trim() ?? ''
  return {
    id: uuidv7Hex(),
    t: 'ref',
    to,
    ...(date ? { date } : {}),
    ...(flavor ? { flavor } : {}),
    ...(text === '' ? {} : { anchor: text }),
    label,
  }
}

/**
 * 一枚外链 run 的形状（命令插入与粘贴纯 URL 两条路径共用）。
 *
 * `text` 省略/空白 ⇒ 显示**地址本身**：`LinkRun.v` 是内容而不是提示占位，
 * 留空会让这枚 link 显示成一片空白（用户看不出那里有个 link）。
 */
export function linkRunOf(url: string, text?: string): LinkRun {
  const t = (text ?? '').trim()
  return { id: uuidv7Hex(), t: 'link', v: t === '' ? url : t, url }
}
