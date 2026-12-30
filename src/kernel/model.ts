/**
 * 宿主权威模型：全库一份内存真相，只由内核进程读写。
 *
 * 面侧拿到的只是按需装载的投影；这里负责：
 *   · 从库读回权威模型（`BlockStore` + `MemoryKb`）；
 *   · 把一批 op 应用到权威模型，并产生可撤销的捕获；
 *   · 让自动化规则在同一笔事务里反应（返回规则多写出的 extraOps）。
 */
import type { Block } from '../core/model/model.ts'
import { BlockStore } from '../core/model/store.ts'
import { MemoryKb } from '../core/kb/memory.ts'
import { applyOps, cellsOf, snapshotValue, type BlockCells, type Placement, type TouchedBlock } from '../core/kb/diff.ts'
import { captureOf, mergeCapture, type TouchedState, type UndoCapture } from '../core/kb/scoped.ts'
import type { Op } from '../core/kb/types.ts'
import type { SystemPropContext } from '../core/props/system-props.ts'
import type { Workspace } from '../core/infra/workspace.ts'
import { rowsToWorkspace, type RawLibraryRows } from '../core/storage/db-rows.ts'
import { WORKSPACE_VERSION } from '../core/storage/shape.ts'
import { readCatalog } from './library/session.ts'
import { readAllRows } from './library/reads.ts'
import type { RepoSession } from './library/session.ts'
import { assetKindOf, type AssetKind } from '../core/infra/assets.ts'

export interface HostModel {
  store: BlockStore
  kb: MemoryKb
  ws: Workspace
  /** `{asset}` 的读面（与 kb 注入同一份） */
  assetKindOf: (hash: string) => AssetKind | null
  /** 版本号：每次成功提交/撤销/重做 +1（面据此判断事件新旧） */
  rev: number
}

export function loadHostModel(session: RepoSession): HostModel {
  const raw: RawLibraryRows = readAllRows(session.db)
  const stored = rowsToWorkspace(raw)
  const ws: Workspace = { version: WORKSPACE_VERSION, ...stored }
  const store = new BlockStore(ws.blocks)
  const kb = new MemoryKb(store)
  const catalog = readCatalog(session)
  kb.setCatalog({ journals: catalog.journals, dateRefs: catalog.dateRefs })
  const assets = new Map(session.assets.rows().map((row) => [row.hash, row.mime] as const))
  const assetKind = (hash: string) => assetKindOf(assets.get(hash))
  kb.setAssetKindOf(assetKind)
  return { store, kb, ws, assetKindOf: assetKind, rev: 0 }
}

export interface Snap {
  present: boolean
  cells?: BlockCells
  placement?: Placement
}

export interface OpsBefore {
  snap: Snap
  placement?: Placement
}

function placementOf(store: BlockStore, id: string): Placement {
  const lookup = store.undoLookup()
  const parent = lookup.parentOf(id)
  const siblings = parent === null ? store.blocks : (lookup.get(parent)?.children ?? [])
  const at = siblings.findIndex((b) => b.id === id)
  return { parent, prev: at > 0 ? siblings[at - 1]!.id : null }
}

function snapOf(store: BlockStore, id: string): Snap {
  const b = store.undoLookup().get(id)
  if (!b) return { present: false }
  return { present: true, cells: snapshotValue(cellsOf(b)) as BlockCells }
}

function touchedIdsOfOps(ops: readonly Op[]): Set<string> {
  const ids = new Set<string>()
  for (const op of ops) {
    if (op.e === 'block') ids.add(op.id)
    else ids.add(op.block)
  }
  return ids
}

function placedIdsOfOps(ops: readonly Op[]): Set<string> {
  const ids = new Set<string>()
  for (const op of ops) {
    if (op.e !== 'block') continue
    if (op.op === 'upsert' && op.value.parent !== undefined) ids.add(op.id)
    // 永久清除后撤销需要按原位恢复：落点要记在 before 侧
    else if (op.op === 'exist' && op.state === 'purged') ids.add(op.id)
  }
  return ids
}

/** 在应用 ops **之前**给触碰到的块拍格与（必要时）落点。 */
export function captureBefore(store: BlockStore, ops: readonly Op[]): Map<string, OpsBefore> {
  const placed = placedIdsOfOps(ops)
  const out = new Map<string, OpsBefore>()
  for (const id of touchedIdsOfOps(ops)) {
    const snap = snapOf(store, id)
    out.set(id, {
      snap,
      ...(placed.has(id) && snap.present ? { placement: placementOf(store, id) } : {}),
    })
  }
  return out
}

export function captureAfter(
  store: BlockStore,
  ops: readonly Op[],
  before: ReadonlyMap<string, OpsBefore>,
): UndoCapture {
  const placed = placedIdsOfOps(ops)
  const ids = touchedIdsOfOps(ops)
  const b: TouchedState[] = []
  const a: TouchedState[] = []
  for (const id of ids) {
    const prev = before.get(id) ?? { snap: { present: false } }
    const after = snapOf(store, id)
    if (prev.snap.present) {
      b.push({
        id,
        present: true,
        cells: prev.snap.cells!,
        ...(placed.has(id) && prev.placement ? { placement: prev.placement } : {}),
      })
    } else b.push({ id, present: false })
    if (after.present) {
      a.push({
        id,
        present: true,
        cells: after.cells!,
        ...(placed.has(id) ? { placement: placementOf(store, id) } : {}),
      })
    } else a.push({ id, present: false })
  }
  return { before: b, after: a }
}

export function touchedBlocksOf(
  store: BlockStore,
  ops: readonly Op[],
  before: ReadonlyMap<string, OpsBefore>,
  capture: UndoCapture,
): TouchedBlock[] {
  const placed = placedIdsOfOps(ops)
  const afterById = new Map(capture.after.map((s) => [s.id, s]))
  const beforeById = new Map(capture.before.map((s) => [s.id, s]))
  const out: TouchedBlock[] = []
  for (const id of touchedIdsOfOps(ops)) {
    const live = store.undoLookup().get(id)
    const beforeState = beforeById.get(id)
    const afterState = afterById.get(id)
    const cells = afterState?.cells ?? beforeState?.cells
    if (!cells) continue
    const block: Block = live ?? {
      id,
      content: cells.content,
      children: [],
      created: cells.created,
      modified: cells.modified,
      ...(cells.props ? { props: cells.props } : {}),
      ...(cells.annos ? { annos: cells.annos } : {}),
    }
    const beforeInfo = before.get(id)
    out.push({
      block,
      before: beforeState?.present && beforeState.cells
        ? { cells: snapshotValue(beforeState.cells) as BlockCells, children: [] }
        : null,
      ...(beforeInfo?.placement ? { beforePlacement: beforeInfo.placement } : {}),
      ...(placed.has(id) && afterState?.present && afterState.placement ? { afterPlacement: afterState.placement } : {}),
    })
  }
  return out
}

/**
 * 应用一批 op 并返回捕获。`applyOps` 的收端门先验后吃：校验失败时森林不动。
 */
export function applyOpsToModel(
  store: BlockStore,
  ops: readonly Op[],
  context: SystemPropContext = 'replay',
): { capture: UndoCapture; before: Map<string, OpsBefore> } {
  const before = captureBefore(store, ops)
  applyOps(store.blocks, ops, store.undoLookup(), context)
  store.apply(ops)
  return { capture: captureAfter(store, ops, before), before }
}

export { captureOf, mergeCapture }
