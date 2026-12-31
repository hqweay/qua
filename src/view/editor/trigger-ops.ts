/**
 * 触发词（`/`／`#`／`@`）：浮层报什么、抹字、以及选中浮层一行之后的一次性落账。
 *
 * 从 BlockEditor 拆出的协作对象：没有自有状态，全部经 `ed`。判定本身在
 * `core/trigger.ts`（纯函数、被单测逐条钉），这里只负责「模型偏移 ⇄ 投影文本」
 * 的换算与落点的一笔事务。
 */
import {
  appendMirrorTailRuns,
  embedRefOf,
  createObjRecordInTx,
  detectTrigger,
  ensurePageInTx,
  canWriteText,
  hasList,
  isBlankPlaceholder,
  locate,
  mkBlock,
  tagIdsOf,
  uuidv7Hex,
  writeBlockContent,
  type Block,
  type TriggerChar,
  type TriggerHit,
} from '../../core/index.ts'
import { fromProjection, plainLen, plainText, projectOff, spliceRuns, type RefRun } from '../../core/model/runs.ts'
import { ensureTagAppearanceInTx, ensureTagInTx, tagLookupOf } from '../../core/kb/ensure-tag.ts'
import { deferAliasGate, deferUnloadedAlias } from '../../core/kb/alias-gate.ts'
import { AliasClaimError } from '../../core/kb/unsupported.ts'
import type { Tx } from '../../core/kb/types.ts'
import type { AcceptPick, BlockEditor } from './editor.ts'

export class TriggerOps {
  constructor(private readonly ed: BlockEditor) {}

  /**
   * 此刻光标前有没有一个**正在输入的触发词**。
   *
   * 判定落在**投影**（`plainText`）上：触发字符是正文里的字，与格式无关。
   * `from`／`to` 是 plain 偏移：抹字与插原子都在这套坐标里做，
   * 于是「删掉触发词、插入一枚原子」不需要第二套偏移换算。
   */
  triggerAt(id?: string): (Omit<TriggerHit, 'from'> & { from: number; to: number }) | null {
    const bid = id ?? this.ed.sel?.aBlock
    if (!bid) return null
    const loc = locate(this.ed.doc, bid)
    // 只读行（日记日期等）上不该弹：那里连字都敲不进去。判据是「这一行能不能直接编辑」，
    // 不是「正文是不是内容」——查询块的正文是名字，但名字行同样敲得进字、弹得出补全。
    if (!loc || !canWriteText(loc.block)) return null
    const off = this.ed.sel?.aBlock === bid ? (this.ed.sel?.aOff ?? 0) : 0
    const text = plainText(loc.block.content).slice(0, projectOff(loc.block.content, off))
    const hit = detectTrigger(text, { composing: this.ed.probe.isComposing })
    if (!hit) return null
    return {
      ch: hit.ch,
      query: hit.query,
      from: fromProjection(loc.block.content, hit.from),
      to: off,
      ...(hit.instanceOnly ? { instanceOnly: true } : {}),
    }
  }

  /** 选命令先 dropTrigger，落点须按抹词后的整行判断，光标右侧也可能有正文。 */
  blankAfterTrigger(): boolean {
    const id = this.ed.caretBlock()
    const block = id && this.ed.store.find(id)
    if (!block) return false
    const hit = this.triggerAt(block.id)
    return isBlankPlaceholder(hit ? { ...block, content: spliceRuns(block.content, hit.from, hit.to, '') } : block)
  }

  /** 上报「在敲什么」（`null` ＝ 这一段已经结束，浮层该关） */
  emitTrigger(id: string): void {
    if (!this.ed.events.triggerQuery) return
    const hit = this.triggerAt(id)
    if (!hit) {
      this.ed.events.triggerQuery(null, new DOMRect())
      return
    }
    this.ed.events.triggerQuery(
      {
        ch: hit.ch,
        query: hit.query,
        blockId: id,
        from: hit.from,
        ...(hit.instanceOnly ? { instanceOnly: true } : {}),
      },
      this.ed.caretRect() ?? new DOMRect(),
    )
  }

  /**
   * 把触发词从模型里抹掉（选中命令后调用）。
   *
   * 只在**命令行**上有这一步：命令要落在「触发词原来那一格」，所以得先把它让出来。
   * `#`／`@` 的落点不走这里——它们与插入本身是**同一笔事务**（见 `acceptTrigger`）。
   */
  dropTrigger(id: string): boolean {
    const hit = this.triggerAt(id)
    if (!hit) return false
    // 抹触发词是用户刚在这一行敲下那几个字的逆动作，与打字同档
    this.ed.editBlock(id, hit.from, hit.to, '', 'delete')
    this.ed.placeCaret(id, hit.from)
    return true
  }

  /**
   * **选中浮层一行之后的落点**：删掉触发词，并把结果落到它原来的位置。
   *
   * 三件事在同一笔事务里（一次撤销就是一次动作）：
   *   ① 抹掉 `#查询词`／`@查询词`；② 需要时建出标签块／记录；③ 插入露面 run 或写归属。
   * 拆开落盘会留下「字删了、标签没建」这种半批，而半批比慢更贵。
   *
   * `ch` 是**打开浮层时那个触发字符**：落点前再检测一次（文本此刻才是事实），
   * 若最近敲下的已经不是它（用户改了主意／挪了光标），就什么都不做而不是猜一个落点。
   *
   * 为什么只有 `tag`／`newObj` 才建标签块：`ref` 指向的目标已经存在（浮层刚列出它），
   * 再 `ensureTag` 一遍等于用名字重新解析一次，反而会把别名/同名页的口径再走一道。
   */
  /**
   * 把一种 `AcceptPick` 在事务内物化成「标签归属 / 新块 / 要插的 run」。
   * 正文落点与镜像尾部落点共用这一份，差别只在 `inserted` 写进哪一格、归类写谁的 `_tags`。
   */
  private materializePick(
    tx: Tx,
    pick: AcceptPick,
    tagHost: Block,
    loc: ReturnType<typeof locate> | null,
  ): { ok: boolean; inserted: RefRun[]; createdBlock: boolean; assignedTagId: string | null } {
    let createdBlock = false
    let assignedTagId: string | null = null
    let tagId: string | null = null
    let recordId: string | null = null
    let pageId: string | null = null
    let newBlockId: string | null = null
    const fail = () => ({ ok: false, inserted: [] as RefRun[], createdBlock, assignedTagId })

    const needTag = pick.kind === 'tag' || pick.kind === 'newTag'
    if (needTag) {
      if (pick.kind === 'tag' && pick.id) {
        const target = ensureTagAppearanceInTx(tx, this.ed.store.find(pick.id))
        if (!target) return fail()
        tagId = target.id
      } else if (pick.kind === 'tag' || pick.kind === 'newTag') {
        const tag = ensureTagInTx(tagLookupOf(this.ed.store.blocks, this.ed.store), pick.name, tx)
        if (!tag) return fail()
        tagId = tag.id
      }
    }
    if (pick.kind === 'newObj') {
      const tagBlock = this.ed.store.find(pick.tagId)
      if (!tagBlock) return fail()
      if (!hasList(tagBlock, 'tag')) {
        const promoted = ensureTagAppearanceInTx(tx, tagBlock)
        if (!promoted || promoted.id !== pick.tagId) return fail()
      }
      tagId = tagBlock.id
    }
    if (pick.kind === 'newPage') {
      const page = ensurePageInTx(tagLookupOf(this.ed.store.blocks, this.ed.store), pick.name, tx)
      if (!page) return fail()
      pageId = page.id
      createdBlock = true
    }
    if (pick.kind === 'newBlock') {
      if (!loc) return fail()
      const made = mkBlock(pick.name)
      tx.insert(made, loc.parent?.id ?? null, loc.index + 1)
      newBlockId = made.id
      createdBlock = true
    }
    if (pick.kind === 'newObj' || (pick.kind === 'newTag' && pick.action === 'instance')) {
      const record = createObjRecordInTx(tx, this.ed.store.blocks, pick.name, tagId!)
      recordId = record.id
      createdBlock = true
    }

    let inserted: RefRun[] = []
    if (pick.kind === 'ref') {
      inserted = [
        {
          id: uuidv7Hex(),
          t: 'ref',
          to: pick.to,
          ...(pick.flavor ? { flavor: pick.flavor } : {}),
          ...(pick.anchor ? { anchor: pick.anchor } : {}),
          label: pick.label,
        },
      ]
    } else if (pick.kind === 'newPage') {
      inserted = [{ id: uuidv7Hex(), t: 'ref', to: pageId!, label: pick.name }]
    } else if (pick.kind === 'newBlock') {
      inserted = [{ id: uuidv7Hex(), t: 'ref', to: newBlockId!, label: pick.name }]
    } else if (pick.kind === 'newObj') {
      inserted = [{ id: uuidv7Hex(), t: 'ref', to: recordId!, flavor: 'obj', label: pick.name }]
    } else if (pick.kind === 'newTag' && pick.action !== 'assign') {
      const to = pick.action === 'instance' ? recordId! : tagId!
      inserted = [{ id: uuidv7Hex(), t: 'ref', to, flavor: pick.action === 'inline' ? 'tag' : 'obj', label: pick.name }]
    }
    if (pick.kind === 'tag' || (pick.kind === 'newTag' && pick.action === 'assign')) {
      tx.setTags(tagHost.id, [...tagIdsOf(tagHost), tagId!])
      assignedTagId = tagId
    }
    return { ok: true, inserted, createdBlock, assignedTagId }
  }

  acceptTrigger(opts: { ch: TriggerChar; pick: AcceptPick }): boolean {
    const hit = this.triggerAt()
    if (!hit || hit.ch !== opts.ch) return false
    const id = this.ed.sel?.aBlock
    const loc = id ? locate(this.ed.doc, id) : null
    if (!id || !loc) return false
    const pick = opts.pick
    /**
     * **按名字落点的目标先装载／先核定**：名字被一个未装载的块占着 ⇒ 先装它再重放这次
     * 落点（复用同一块，不建第二个同名身份）；归属还没问过库 ⇒ 先问一次再重放。
     * 触发词还在正文里 ⇒ 重放时 `triggerAt` 仍能找到落点。问不到就落空（触发词留成纯文本）。
     */
    const named =
      pick.kind === 'newTag' || pick.kind === 'newPage' || (pick.kind === 'tag' && !pick.id)
        ? pick.name
        : null
    if (named !== null) {
      // 归属还没问过库 ⇒ 问一次再重放（闸的语义见 `core/kb/alias-gate.ts`）
      if (deferAliasGate(this.ed.store, named, () => this.acceptTrigger(opts))) return true
      if (deferUnloadedAlias(this.ed.store, named, () => this.acceptTrigger(opts), { light: true })) return true
    }
    this.ed.beginUndoEntry()
    /** 这次是否往树上插了新块（记录）——真插了就整片重画（索引／块数要跟上） */
    let createdBlock = false
    /** 归类落点刚挂上的标签 id：渲染后给新 chip 挂入场动效（只此一次） */
    let assignedTagId: string | null = null
    /** 归类落点：抹词+写宿主 `_tags`，不插 run（光标要落回原位，不是 `hit.from + 1`） */
    const assign = pick.kind === 'tag' || (pick.kind === 'newTag' && pick.action === 'assign')

    // 落点改的是「正在打字的这一行」的正文（抹触发词＋插 run），与打字同档
    let ok = false
    try {
      ok = this.ed.write((tx) => {
        const materialized = this.materializePick(tx, pick, loc.block, loc)
        if (!materialized.ok) return false
        const next = spliceRuns(loc.block.content, hit.from, hit.to, materialized.inserted)
        tx.patch(id, (b) => writeBlockContent(b, next))
        createdBlock = materialized.createdBlock
        assignedTagId = materialized.assignedTagId
        return true
      })
    } catch (e) {
      // 失败也要收口（本方法在 `write` 之前已经 `beginUndoEntry`）：
      // begin/finish 不配对会让此后所有编辑都记不进撤销栈
      this.ed.finishUndoEntry('other')
      // 名字被一个未装载的块占着 ⇒ 不新建（否则地址空间出现第二个同名身份）；这次落点取消
      if (e instanceof AliasClaimError) {
        console.warn(`[trigger] "${e.aliasName}" has a reserved alias; pick cancelled`)
        return false
      }
      throw e
    }
    if (!ok) {
      this.ed.finishUndoEntry('other')
      return false
    }
    /**
     * 撤销合并窗口的陷阱：打字那笔（`insert`）与这一笔若同 kind 且落在 1200ms 内，
     * 会被并成一步 —— 一次撤销就回到「输入前」，跳过落点那一格。所以这里一律记
     * `other`（不可合并）：落点动作是**显式的一次选择**，不是打字的延续。
     */
    this.ed.finishUndoEntry('other')
    // 插了新块 ⇒ 整片重画（索引／块数要跟上）；只改这一行时仍走单行
    if (createdBlock) this.ed.renderAll()
    else this.ed.renderBlock(id)
    if (assignedTagId) this.ed.tagNav.markAdded(id, assignedTagId)
    // 光标：插了露面的落在它之后（1 格）；只归类的那一格已经没了，落在原处
    this.ed.placeCaret(id, hit.from + (assign ? 0 : 1))
    this.ed.emitChange(createdBlock ? 'struct' : 'text', [id])
    return true
  }

  /**
   * 镜像尾部 `#`/`##` 选择的落点：与正文 `acceptTrigger` 共用 `materializePick` 的语义，
   * 只换写入位置——归类写**源块** `_tags`（绝不写源正文），行内内容追加在**宿主引用之后**
   * （宿主退回普通引用，同一笔撤销恢复镜像）。宿主不再指向该源就整笔不做。
   */
  acceptMirrorHashPick(hostId: string, targetId: string, pick: AcceptPick): boolean {
    const host = this.ed.store.find(hostId)
    if (!host || embedRefOf(host)?.block !== targetId) return false
    const assign = pick.kind === 'tag' || (pick.kind === 'newTag' && pick.action === 'assign')
    const inline =
      pick.kind === 'ref' || pick.kind === 'newObj' || (pick.kind === 'newTag' && pick.action !== 'assign')
    if (!assign && !inline) return false
    const named =
      pick.kind === 'newTag' || (pick.kind === 'tag' && !pick.id) ? pick.name : null
    if (named !== null) {
      if (
        deferAliasGate(this.ed.store, named, () => {
          this.acceptMirrorHashPick(hostId, targetId, pick)
        })
      ) {
        return true
      }
      if (
        deferUnloadedAlias(
          this.ed.store,
          named,
          () => {
            this.acceptMirrorHashPick(hostId, targetId, pick)
          },
          { light: true },
        )
      ) {
        return true
      }
    }
    this.ed.beginUndoEntry()
    let ok = false
    let createdBlock = false
    let assignedTagId: string | null = null
    try {
      ok = this.ed.write((tx) => {
        const liveHost = this.ed.store.find(hostId)
        if (!liveHost || embedRefOf(liveHost)?.block !== targetId) return false
        const tagHost = assign ? this.ed.store.find(targetId) : liveHost
        if (!tagHost) return false
        const materialized = this.materializePick(tx, pick, tagHost, null)
        if (!materialized.ok) return false
        if (inline) {
          if (materialized.inserted.length === 0) return false
          tx.patch(hostId, (b) => {
            writeBlockContent(b, appendMirrorTailRuns(b.content, materialized.inserted))
          })
        }
        createdBlock = materialized.createdBlock
        assignedTagId = materialized.assignedTagId
        return true
      })
    } catch (e) {
      this.ed.finishUndoEntry('other')
      if (e instanceof AliasClaimError) {
        console.warn(`[trigger] "${e.aliasName}" has a reserved alias; pick cancelled`)
        return false
      }
      throw e
    }
    if (!ok) {
      this.ed.finishUndoEntry('other')
      return false
    }
    this.ed.finishUndoEntry('other')
    if (assign) {
      if (createdBlock) this.ed.renderAll()
      else if (this.ed.blockEl(targetId)) this.ed.renderBlock(targetId)
      if (assignedTagId && this.ed.blockEl(targetId)) this.ed.tagNav.markAdded(targetId, assignedTagId)
      this.ed.emitChange(createdBlock ? 'struct' : 'text', [targetId])
      return true
    }
    if (createdBlock) this.ed.renderAll()
    else this.ed.renderBlock(hostId)
    const after = this.ed.store.find(hostId)
    this.ed.placeCaretAndFocus(hostId, after ? plainLen(after.content) : 0)
    this.ed.emitChange(createdBlock ? 'struct' : 'text', [hostId])
    return true
  }
}
