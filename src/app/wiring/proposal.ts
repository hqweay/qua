/**
 * **应用内 Agent 一轮的提案簿**（需同意档）：写工具在草稿分叉上执行，结束时审阅、
 * 一次应用、一次撤销。
 *
 * 口径：
 *   · 写工具只改**草稿**（`BlockStore.fork()` ＋ `MemoryKb`），主库、别的视图、落盘与
 *     撤销栈在用户点「应用」之前一个字节都不动；工具自己的后续读走同一份草稿
 *     （同一轮里的写入与读回自洽）。
 *   · 草稿的事务捕获（`UndoCapture`）按 `mergeCapture` 累积成整轮一条；应用时把目标侧
 *     状态经 `scopedOps` 转回主库的 op，再 `applyOps` ＋ 记一条撤销条目。
 *   · 失败的命令要整条不留：每次命令前记捕获指针，命令返回失败就回到那次分叉重放
 *     已成功的写（`restore`）。冲突判据在应用前对外部改动重验（块格、移动前落点、
 *     父链存活、别名归属、日记日期唯一）。
 *   · 符号引用一律走主库的 `KbClient` 读面与草稿自己的索引；零 DOM、零持久化。
 */
import { DELETED_AT_PROP, isPropDefBlock, type Block } from '../../core/model/model.ts'
import { plainText } from '../../core/model/runs.ts'
import { BlockStore } from '../../core/model/store.ts'
import { walkForest } from '../../core/model/walk.ts'
import { MemoryKb } from '../../core/kb/memory.ts'
import { mergeCapture, scopedOps, type UndoCapture } from '../../core/kb/scoped.ts'
import { applyOps, cellsOf, type BlockCells, type Placement } from '../../core/kb/diff.ts'
import { validate } from '../../core/kb/validate.ts'
import type { ForestLookup, KbClient, Op, Tx } from '../../core/kb/types.ts'
import type { AssetKind } from '../../core/infra/assets.ts'
import { t } from '../../core/infra/msg.ts'
import { propLabel } from '../../core/props/props.ts'
import type { ProposalChangeRow, ProposalReview } from '../../core/ai/proposal.ts'

export interface ProposalBookDeps {
  store: BlockStore
  kb: KbClient
  assetKindOf?: (hash: string) => AssetKind | null
  now?: () => number
}

interface Draft {
  store: BlockStore
  kb: MemoryKb
}

interface ProposalSession {
  readonly runId: string
  state: 'open' | 'pending'
  draft: Draft | null
  capture: UndoCapture | null
  /** 草稿上次与主库对齐时的装载读数（成员数＋装载代次）——没变就不必扫主森林 */
  syncMark?: { loaded: number; revision: number }
}

export interface ProposalApplyPlan {
  status: 'ready' | 'conflict' | 'empty'
  ops?: Op[]
  capture?: UndoCapture
  ids?: string[]
  conflicts?: string[]
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false
    return true
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keysA = Object.keys(ao).filter((k) => ao[k] !== undefined)
  const keysB = Object.keys(bo).filter((k) => bo[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(bo, key)) return false
    if (!sameValue(ao[key], bo[key])) return false
  }
  return true
}

const sameCells = (a: BlockCells | undefined, b: BlockCells | undefined): boolean => sameValue(a ?? {}, b ?? {})

const deletedOfCells = (cells: BlockCells | undefined): boolean =>
  cells?.props !== undefined && DELETED_AT_PROP in cells.props

function aliasesOfCells(cells: BlockCells | undefined): string[] {
  const raw = cells?.props?.['_aliases']
  return Array.isArray(raw) ? raw.filter((name): name is string => typeof name === 'string') : []
}

function textOfCells(cells: BlockCells | undefined): string {
  return cells ? plainText(cells.content).trim() : ''
}

function labelOfCells(cells: BlockCells | undefined, id: string): string {
  const alias = aliasesOfCells(cells)[0]
  if (alias !== undefined && alias.trim() !== '') return alias.trim()
  const text = textOfCells(cells).split('\n')[0]?.trim() ?? ''
  return text !== '' ? text : id
}

type PartsKb = Pick<KbClient, 'get' | 'getIncludingDeleted' | 'aliasState' | 'prepareAlias' | 'journalDay'>

function parentLabel(kb: PartsKb, parentId: string | null): string {
  if (parentId === null) return t('ui.ai.proposal.root')
  const block = kb.get(parentId) ?? kb.getIncludingDeleted(parentId)
  return block ? labelOfCells(cellsOf(block), parentId) : parentId
}

function fieldLabel(kb: Pick<KbClient, 'get'>, key: string): string {
  if (key === '_aliases') return t('ui.ai.proposal.field.aliases')
  if (key === '_tags') return t('ui.ai.proposal.field.tags')
  if (key === '_lists') return t('ui.ai.proposal.field.lists')
  const def = kb.get(key)
  return def && isPropDefBlock(def) ? propLabel(def) : key
}

function changedFields(
  kb: Pick<KbClient, 'get'>,
  beforeProps: Record<string, unknown> | undefined,
  afterProps: Record<string, unknown> | undefined,
): string[] {
  const keys = new Set([...Object.keys(beforeProps ?? {}), ...Object.keys(afterProps ?? {})])
  keys.delete(DELETED_AT_PROP)
  const labels: string[] = []
  for (const key of keys) {
    if (!sameValue(beforeProps?.[key], afterProps?.[key])) labels.push(fieldLabel(kb, key))
  }
  return [...new Set(labels)]
}

/** 由整轮捕获生成审阅行：只有真的可见变化（正文／属性／存在／位置）才出一行。 */
export function buildProposalRows(capture: UndoCapture, kb: PartsKb): ProposalChangeRow[] {
  const beforeById = new Map(capture.before.map((s) => [s.id, s]))
  const afterById = new Map(capture.after.map((s) => [s.id, s]))
  const seen = new Set<string>()
  const ids: string[] = []
  for (const state of [...capture.before, ...capture.after]) {
    if (seen.has(state.id)) continue
    seen.add(state.id)
    ids.push(state.id)
  }
  const rows: ProposalChangeRow[] = []
  for (const id of ids) {
    const before = beforeById.get(id)
    const after = afterById.get(id)
    const beforePresent = before?.present === true
    const afterPresent = after?.present === true
    if (!beforePresent && !afterPresent) continue
    const beforeCells = beforePresent ? before.cells : undefined
    const afterCells = afterPresent ? after.cells : undefined

    if (!beforePresent) {
      const cells = afterCells
      rows.push({
        id,
        kind: 'create',
        label: labelOfCells(cells, id),
        beforeText: '',
        afterText: textOfCells(cells),
        fields: [],
      })
      continue
    }
    if (!afterPresent) {
      rows.push({
        id,
        kind: 'delete',
        label: labelOfCells(beforeCells, id),
        beforeText: textOfCells(beforeCells),
        afterText: '',
        fields: [],
      })
      continue
    }

    const beforeDeleted = deletedOfCells(beforeCells)
    const afterDeleted = deletedOfCells(afterCells)
    const label = labelOfCells(afterCells ?? beforeCells, id)
    if (!beforeDeleted && afterDeleted) {
      rows.push({
        id,
        kind: 'delete',
        label,
        beforeText: textOfCells(beforeCells),
        afterText: '',
        fields: [],
      })
      continue
    }

    const beforeText = textOfCells(beforeCells)
    const afterText = textOfCells(afterCells)
    const fields = changedFields(kb, beforeCells?.props, afterCells?.props)
    const beforePlacement = before.placement
    const afterPlacement = after.placement
    const moved = afterPlacement !== undefined && (
      beforePlacement === undefined
      || beforePlacement.parent !== afterPlacement.parent
      || beforePlacement.prev !== afterPlacement.prev
    )
    const textChanged = beforeText !== afterText
    const cellsChanged = !sameCells(beforeCells, afterCells)
    if (!textChanged && fields.length === 0 && !moved && !cellsChanged && !beforeDeleted) continue

    const kind = moved && !textChanged && fields.length === 0 ? 'move' : 'update'
    rows.push({
      id,
      kind,
      label,
      beforeText,
      afterText,
      fields,
      ...(moved
        ? {
            moveFrom: parentLabel(kb, beforePlacement?.parent ?? null),
            moveTo: parentLabel(kb, afterPlacement?.parent ?? null),
          }
        : {}),
    })
  }
  return rows
}

function liveSiblings(store: BlockStore, lookup: ForestLookup, parentId: string | null): readonly Block[] {
  if (parentId === null) return store.blocks
  return lookup.get(parentId)?.children ?? []
}

function placementMatches(store: BlockStore, lookup: ForestLookup, id: string, placement: Placement): boolean {
  if (lookup.parentOf(id) !== placement.parent) return false
  const siblings = liveSiblings(store, lookup, placement.parent)
  const index = siblings.findIndex((b) => b.id === id)
  if (index < 0) return false
  const prev = index === 0 ? null : (siblings[index - 1]?.id ?? null)
  return prev === placement.prev
}

/**
 * API 命令的按轮读面门面：同一次同步调用期间由 `action()` 决定读主库还是读该轮草稿。
 * 属性逐次转派给当刻目标（方法绑定到目标本身，Proxy 不改变任何命令的读语义）。
 */
export function createProposalKb(book: ProposalBook, action: () => string | null): KbClient {
  return new Proxy({} as KbClient, {
    get(_target, prop) {
      const target = book.activeKb(action())
      const value: unknown = Reflect.get(target, prop, target)
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
}

export class ProposalBook {
  private readonly sessions = new Map<string, ProposalSession>()
  private readonly deps: ProposalBookDeps

  constructor(deps: ProposalBookDeps) {
    this.deps = deps
  }

  private makeDraft(): Draft {
    const store = this.deps.store.fork()
    const kb = new MemoryKb(store, this.deps.now ? { now: this.deps.now } : {})
    if (this.deps.assetKindOf) kb.setAssetKindOf(this.deps.assetKindOf)
    return { store, kb }
  }

  private syncMarkNow(): { loaded: number; revision: number } {
    return { loaded: this.deps.store.worksetProbe.loaded, revision: this.deps.store.loadRevision }
  }

  /** 一轮开始时登记（写之前还没有草稿；首个写工具调用时现分叉）。 */
  begin(runId: string): void {
    if (this.sessions.has(runId)) return
    this.sessions.set(runId, { runId, state: 'open', draft: null, capture: null })
  }

  has(runId: string): boolean {
    return this.sessions.has(runId)
  }

  isOpen(runId: string): boolean {
    return this.sessions.get(runId)?.state === 'open'
  }

  /** API 读面路由：这一轮草稿已存在走草稿，否则/非提案轮走主库。 */
  activeKb(runId: string | null | undefined): KbClient {
    const session = runId ? this.sessions.get(runId) : undefined
    return session?.draft?.kb ?? this.deps.kb
  }

  /** 提案轮的一笔写：在草稿上跑事务并把捕获并入整轮（不碰主库、撤销栈与落盘）。 */
  write<R>(runId: string, fn: (tx: Tx) => R): { ops: readonly Op[]; result: R } {
    const session = this.sessions.get(runId)
    if (!session || session.state !== 'open') throw new Error(`proposal run "${runId}" is not open`)
    if (!session.draft) {
      session.draft = this.makeDraft()
      session.syncMark = this.syncMarkNow()
    }
    const draft = session.draft
    const r = draft.kb.tx(fn, { origin: 'machine' })
    session.capture = session.capture ? mergeCapture(session.capture, r.undo) : r.undo
    return { ops: r.ops, result: r.result }
  }

  /** 命令入口的捕获指针：失败命令据此回到命令前的草稿状态。 */
  checkpoint(runId: string): UndoCapture | null {
    return this.sessions.get(runId)?.capture ?? null
  }

  /** 丢弃失败命令产生的草稿改动：从主库重新分叉并重放此前已成功的捕获。 */
  restore(runId: string, capture: UndoCapture | null): void {
    const session = this.sessions.get(runId)
    if (!session || session.state !== 'open' || session.capture === capture) return
    const fresh = this.makeDraft()
    if (capture) {
      const lookup = fresh.store.undoLookup()
      const ops = scopedOps(lookup, capture.after)
      if (ops.length > 0) {
        applyOps(fresh.store.blocks, ops, lookup)
        fresh.store.apply(ops)
        fresh.store.markCreated(capture.after.filter((state) => state.present).map((state) => state.id))
      }
    }
    session.draft = fresh
    session.capture = capture
    session.syncMark = this.syncMarkNow()
  }

  /** 去库里核定别名归属（草稿自己的 `prepareAlias`；每个请求的开头调一次）。 */
  async prepareAlias(runId: string, names: readonly string[]): Promise<void> {
    const draft = this.sessions.get(runId)?.draft
    if (draft && names.length > 0) await draft.kb.prepareAlias(names)
  }

  /**
   * 部分装载下把主库新装进来的块补进草稿（读面一致）：
   * 草稿是分叉快照，主库装载新子树之后草稿看不见它们；补录不进捕获（不是本轮改动）。
   */
  syncLoaded(runId: string): void {
    const session = this.sessions.get(runId)
    const draft = session?.draft
    const main = this.deps.store
    if (!session || !draft || !main.partial) return
    const mark = session.syncMark
    if (mark && mark.loaded === main.worksetProbe.loaded && mark.revision === main.loadRevision) return
    session.syncMark = this.syncMarkNow()
    const lookup = draft.store.undoLookup()
    const missing: { block: Block; parentId: string | null; index: number; siblings: readonly Block[] }[] = []
    walkForest(
      main.blocks,
      (block, ctx) => {
        if (!main.isLoaded(block.id)) return
        if (lookup.get(block.id)) return
        missing.push({
          block,
          parentId: ctx.parent?.id ?? null,
          index: ctx.index,
          siblings: ctx.parent?.children ?? main.blocks,
        })
      },
      { includeDeleted: true },
    )
    if (missing.length === 0) return
    const inserted: string[] = []
    for (const entry of missing) {
      if (entry.parentId !== null && !draft.kb.getIncludingDeleted(entry.parentId)) continue
      let index = 0
      for (let i = 0; i < entry.index; i++) {
        const sibling = entry.siblings[i]
        if (sibling && draft.kb.getIncludingDeleted(sibling.id)) index++
      }
      const copy = structuredClone({ ...entry.block, children: [] as Block[] })
      try {
        draft.kb.tx((tx) => tx.insert(copy, entry.parentId, index))
        inserted.push(entry.block.id)
      } catch {
        // 父链还没补进草稿（极少见）：跳过这一块，后续兄弟能补则补
      }
    }
    if (inserted.length === 0) return
    draft.store.adoptLoaded(inserted)
    const unknown = inserted.filter((id) => !main.childrenKnown(id))
    if (unknown.length > 0) draft.store.markChildrenUnknown(unknown)
    session.syncMark = this.syncMarkNow()
  }

  /** 一轮结束：封存写入口，生成审阅行；没有可审的改动 ⇒ null（调用方照常收口）。 */
  seal(runId: string): ProposalReview | null {
    const session = this.sessions.get(runId)
    if (!session || session.state !== 'open') return null
    session.state = 'pending'
    if (!session.capture || !session.draft) {
      this.sessions.delete(runId)
      return null
    }
    const rows = buildProposalRows(session.capture, session.draft.kb)
    if (rows.length === 0) {
      this.sessions.delete(runId)
      return null
    }
    return { runId, rows: rows.map((row) => ({ ...row, fields: [...row.fields] })), count: rows.length }
  }

  /** 放弃本轮提案（零写入主库）。 */
  discard(runId: string): void {
    this.sessions.delete(runId)
  }

  /**
   * 应用前重验与生成主库 op：外部改过相关块、别名被抢、父链删除、校验不过 ⇒ conflict；
   * 没东西可写 ⇒ empty；否则 ready，由装配层把 `ops` 应用到主库并记一条撤销。
   */
  async planApply(runId: string): Promise<ProposalApplyPlan> {
    const session = this.sessions.get(runId)
    if (!session || session.state !== 'pending' || !session.capture) return { status: 'empty' }
    const capture = session.capture
    const mainStore = this.deps.store
    const mainKb = this.deps.kb
    const lookup = mainStore.undoLookup()
    const beforeById = new Map(capture.before.map((state) => [state.id, state]))
    const afterById = new Map(capture.after.map((state) => [state.id, state]))
    const seen = new Set<string>()
    const touched: string[] = []
    for (const state of [...capture.before, ...capture.after]) {
      if (seen.has(state.id)) continue
      seen.add(state.id)
      touched.push(state.id)
    }

    const aliasNames = new Set<string>()
    for (const state of capture.after) {
      if (!state.present) continue
      for (const name of aliasesOfCells(state.cells)) aliasNames.add(name)
    }
    if (aliasNames.size > 0) await mainKb.prepareAlias([...aliasNames])

    const conflicts = new Set<string>()

    const finalStateOf = (id: string): { present: boolean; deleted: boolean; placement?: Placement } | null => {
      const after = afterById.get(id)
      if (after) {
        return {
          present: after.present,
          deleted: after.present ? deletedOfCells(after.cells) : true,
          ...(after.placement ? { placement: after.placement } : {}),
        }
      }
      const cur = lookup.get(id)
      if (!cur) return null
      return { present: true, deleted: deletedOfCells(cellsOf(cur)) }
    }

    /** 目标状态下的父链里有没有已删/缺失的块（软删只标在根上，祖先删了后代不在库里）。 */
    const finalParentChainAlive = (parentId: string | null): boolean => {
      let cur = parentId
      const visited = new Set<string>()
      while (cur !== null) {
        if (visited.has(cur)) return false
        visited.add(cur)
        const state = finalStateOf(cur)
        if (!state || !state.present || state.deleted) return false
        const after = afterById.get(cur)
        if (after?.placement) cur = after.placement.parent
        else if (after) cur = lookup.parentOf(cur)
        else cur = lookup.parentOf(cur)
      }
      return true
    }

    // ① 改前状态对账：格没变、动过的位置还是原位置
    for (const state of capture.before) {
      const cur = lookup.get(state.id)
      if (!state.present) {
        if (cur) conflicts.add(state.id)
        continue
      }
      if (!cur) {
        conflicts.add(state.id)
        continue
      }
      if (!sameCells(state.cells, cellsOf(cur))) conflicts.add(state.id)
      else if (state.placement && !placementMatches(mainStore, lookup, state.id, state.placement)) conflicts.add(state.id)
    }

    // ② 目标侧约束：父链存活、别名归属、日记日期唯一
    for (const state of capture.after) {
      if (!state.present) continue
      if (deletedOfCells(state.cells)) continue
      const afterPlacement = state.placement
      const parentId = afterPlacement ? afterPlacement.parent : lookup.parentOf(state.id)
      if (afterPlacement || beforeById.get(state.id)?.present === true) {
        if (!finalParentChainAlive(parentId)) conflicts.add(state.id)
      }
      const names = aliasesOfCells(state.cells)
      for (const name of names) {
        const owner = mainKb.aliasState(name)
        if (owner.kind === 'owned') {
          if (owner.id === state.id) continue
          const otherAfter = afterById.get(owner.id)
          if (!otherAfter) {
            conflicts.add(state.id)
            continue
          }
          const stillOwned = otherAfter.present && !deletedOfCells(otherAfter.cells)
            && aliasesOfCells(otherAfter.cells).includes(name)
          if (stillOwned) conflicts.add(state.id)
        } else if (owner.kind === 'unchecked') {
          conflicts.add(state.id)
        }
      }
      const date = (state.cells?.props?.['_date'] as unknown)
      if (typeof date === 'string' && date !== '') {
        const beforeDate = beforeById.get(state.id)?.cells?.props?.['_date']
        if (beforeDate !== date) {
          const existing = mainKb.journalDay(date)
          if (existing && existing.id !== state.id && !afterById.has(existing.id)) conflicts.add(state.id)
        }
      }
    }

    if (conflicts.size > 0) return { status: 'conflict', conflicts: [...conflicts] }

    let ops: Op[]
    try {
      ops = scopedOps(lookup, capture.after)
    } catch {
      return { status: 'conflict', conflicts: touched }
    }
    if (ops.length === 0) return { status: 'empty' }
    const violations = validate(mainStore.blocks, ops, lookup)
    if (violations.length > 0) {
      const ids: string[] = []
      for (const violation of violations) {
        if (typeof violation.blockId === 'string') ids.push(violation.blockId)
      }
      return { status: 'conflict', conflicts: ids.length > 0 ? [...new Set(ids)] : touched }
    }
    return { status: 'ready', ops, capture, ids: touched }
  }
}
