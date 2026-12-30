/**
 * 每库唯一的库宿主：权威模型、事务、撤销、派生索引、搜索索引、机器网关与读写面。
 *
 * 进程形态 = 独立 Node 宿主进程（无窗口，本地 socket）；面只通过协议说 `call` / `tx` / `invoke` / `api/*`。
 * 宿主是唯一打开 `qua.db` 的地方；提交成功后才广播，失败不广播、内存回滚。
 */
import type { Change, Op, TxOrigin } from '../core/kb/types.ts'
import type { ApiDeps } from '../app/commands/api.ts'
import { applyOps } from '../core/kb/diff.ts'
import { changesOf } from '../core/kb/changes.ts'
import { scopedOps, type UndoCapture } from '../core/kb/scoped.ts'
import type { Sel } from '../core/model/selection.ts'
import { planRunProposal } from '../core/automation/proposal.ts'
import { uuidv7Hex } from '../core/model/ids.ts'
import { todayISO } from '../core/identity/journal.ts'
import { DB_SCHEMA_VERSION, isLogicalLibraryId, META_KEYS } from '../core/identity/library.ts'
import { ASSET_DELETE_BATCH, assetKindOf as kindOfMime, assetUrl, isAssetHash } from '../core/infra/assets.ts'
import { createWorkspaceStore, type WorkspaceStore } from '../core/storage/index.ts'
import { workspaceToRowWrites } from '../core/storage/db-rows.ts'
import { WORKSPACE_VERSION, type Workspace } from '../core/infra/workspace.ts'
import type { Block } from '../core/model/model.ts'
import { createSerialQueue } from '../core/storage/queue.ts'
import type { CommitBatch, SaveResult, StoragePort } from '../core/storage/port.ts'
import { applyStateCells, parseStateCellKey, type StateCell } from '../core/sync/state-cells.ts'
import { LIBRARY_STATE_KEY } from '../core/storage/device.ts'
import type { LibraryState } from '../core/storage/state-subject.ts'
import { indexWritesOf, type IndexReads } from '../core/storage/index-rows.ts'
import { relationWritesOf } from '../core/storage/workset.ts'
import { snapshotRootsOfOps } from '../core/sync/snapshot-roots.ts'
import { RESTORE_SNAPSHOT_SETTING } from '../core/sync/snapshot-v2.ts'
import type { ApiIdempotencyEntry } from '../core/storage/prefs.ts'
import { isCandidatePlan } from '../core/storage/library-reads.ts'
import { candidateBuildOf } from '../core/storage/query-candidates.ts'
import { openQuerySession, type QuerySession } from '../core/infra/index-port.ts'
import {
  canonicalNode,
  contextKey,
  isQuerySpec,
  needsForestWalk,
  queryLimitOf,
  refCountNeeds,
  type QueryContext,
  type QueryHit,
  type QuerySpec,
} from '../core/query/query.ts'
import { isDerivedPath } from '../core/storage/derived-plans.ts'
import { FTS_TOKENIZER_VERSION } from '../core/search/tokenizer.ts'
import { FTS_SOURCES, ftsRowKey, type FtsSource } from '../core/search/sources.ts'
import type { App } from '../core/infra/ports.ts'
import type { TxRun } from '../app/commands/types.ts'
import { apiCommands } from '../app/commands/api.ts'
import { API_HANDLERS } from '../app/handlers/api.ts'
import { createApiDispatcher, type ApiReply } from '../app/api-dispatch.ts'
import { SearchIndexer, type FtsState, type SearchSnapshot } from '../app/search/indexer.ts'
import { rebuildSearch } from '../app/search/rebuild.ts'
import { tokenizeMany } from './tokenizer.ts'
import {
  applyOpsToModel,
  captureBefore,
  mergeCapture,
  loadHostModel,
  touchedBlocksOf,
  type HostModel,
} from './model.ts'
import { createAutomationEngine } from '../core/automation/engine.ts'
import { applyBatch } from '../app/wiring/ai-batch-write.ts'
import { createOcrCommit } from '../app/ocr/commit.ts'
import { createOcrTextCache } from '../app/ocr/text-cache.ts'
import type { BatchReview } from '../core/ai/batch.ts'
import { createCardsReader } from './library/cards.ts'
import { commitReviewed, reviewedReceipt } from './library/reviewed.ts'
import {
  openSession,
  readAliasTargets,
  readAssetRefBlocks,
  readBlocks,
  readCatalog,
  readCandidates,
  readCandidatesWithPaths,
  readDependentIds,
  readMentionIds,
  readDoc,
  readDocWindow,
  readFtsMap,
  readIdentity,
  readIndexChildren,
  readIndexFollowing,
  readIndexRankTaken,
  readIndexRows,
  readRelations,
  readRoots,
  readSyncBlocks,
  readSyncOrder,
  readSyncRoots,
  readSubtreeIds,
  readTree,
  saveContent,
  type OpenFailure,
  type RepoSession,
} from './library/session.ts'
import { hasContent, isSearchPlan, readSetting, searchFts, searchFtsPlan, snapshotLibrary, writeSetting, type RowWrite } from './library/sqlite.ts'
import { readAllFtsMap } from './library/reads.ts'
import { readMeta } from './library/meta.ts'
import { DERIVED_PATH_VERSION } from '../core/identity/library.ts'
import { clearBookkeeping, hasBookkeeping } from './library/sync-store.ts'
import {
  beginFullBook,
  bookCtxs,
  bookFlush,
  bookLoad,
  changesTake,
  hashes,
  orphanHashesRead,
  snapshotState,
  stateHashesRead,
  versions,
} from './library/sync-book.ts'
import { restoreFromBackup } from './library/restore.ts'
import { rebuildDerivedTables } from '../app/boot/derived-rebuild.ts'
import { rebuildAllIndexes } from '../app/boot/rebuild-indexes.ts'
import type { OcrCommitRow } from '../core/ocr/gate.ts'
import type {
  KernelError,
  KernelEvent,
  KernelEventBody,
  KernelEventName,
  KernelHelloResult,
  KernelReply,
  KernelRequest,
  KernelTxMeta,
  KernelTxResult,
  KernelUndo,
  KernelUndoResult,
} from '../core/kernel/protocol.ts'
import { KERNEL_PROTOCOL_VERSION } from '../core/kernel/protocol.ts'
import { kernelShape } from '../core/kernel/shape-stamp.ts'

const PAGE_LIMIT_MAX = 2000
const API_IDEMPOTENCY_KEY = 'api-idempotency'
/** 单次 queryPage 最多推进的候选页数；稀疏/无命中查询按游标续扫，不在一次 IPC 里扫到底。 */
const QUERY_PAGE_READ_BUDGET = 2
const QUERY_CANDIDATE_PAGE = 400
const QUERY_CACHE_LIMIT = 8
const QUERY_SCAN_HARD_LIMIT = 1_000_000
const SORTED_CURSOR_PREFIX = 's:'

function isRootList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 512 &&
    v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256)
  )
}

function isNameList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 128 &&
    v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256)
  )
}

function isPageLimit(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PAGE_LIMIT_MAX
}

function isNullableId(v: unknown): v is string | null {
  return v === null || (typeof v === 'string' && v !== '' && v.length <= 256)
}

function isQueryContext(v: unknown): v is QueryContext | undefined {
  if (v === undefined) return true
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const c = v as Record<string, unknown>
  if (c.selfId !== undefined && (typeof c.selfId !== 'string' || c.selfId === '')) return false
  if (c.today !== undefined && typeof c.today !== 'string') return false
  if (c.excludeIds !== undefined && (!Array.isArray(c.excludeIds) || !c.excludeIds.every((x) => typeof x === 'string'))) return false
  return true
}

function errorOf(code: KernelError['code'], message: string): KernelError {
  return { code, message }
}

class HostError extends Error {
  code: KernelError['code']
  constructor(code: KernelError['code'], message: string) {
    super(message)
    this.code = code
  }
}

export interface HostInit {
  id: string
  dir: string
  name?: string
  deviceId?: string
  restore?: readonly string[]
  /** fork 出来的库：第一轮同步前等这份远端快照，不 seed（等同旧 SyncService 的标记） */
  restorePending?: string
}

export interface HostClient {
  id: string
  post(message: KernelReply | KernelEvent): void
  close(): void
}

interface BufferedRun {
  ops: Op[]
  changes: Change[]
  captures: { capture: UndoCapture; trail: KernelUndo }[]
}

/**
 * 无排序查询的分页游标：编码「已消费命中数 + 最后一个已判定候选的 path」。
 * 候选流按 `BlockIndex.path` 扫描；停在一页中途时下次从该候选之后继续，
 * 不重扫前面，也不为下一页物化完整命中集。
 */
const STREAM_CURSOR_PREFIX = 'p:'

function encodeStreamCursor(path: string, consumed: number): string {
  return `${STREAM_CURSOR_PREFIX}${consumed}:${path}`
}

function decodeStreamCursor(cursor: string | null): { path: string | null; consumed: number } | null {
  if (cursor === null) return { path: null, consumed: 0 }
  if (!cursor.startsWith(STREAM_CURSOR_PREFIX)) return null
  const body = cursor.slice(STREAM_CURSOR_PREFIX.length)
  const at = body.indexOf(':')
  if (at <= 0) return null
  const consumed = Number(body.slice(0, at))
  const path = body.slice(at + 1)
  if (!Number.isSafeInteger(consumed) || consumed < 0 || path === '') return null
  return { path, consumed }
}

/** 排序查询的游标：扫描期带 token/path，扫描完成后带 token/结果偏移；token 隔离并发扫描。 */
function encodeSortedScan(token: string, path: string): string {
  return `${SORTED_CURSOR_PREFIX}${token}:scan:${path}`
}

function encodeSortedPage(token: string, offset: number): string {
  return `${SORTED_CURSOR_PREFIX}${token}:page:${offset}`
}

function decodeSortedCursor(
  cursor: string,
): { token: string; mode: 'scan'; path: string } | { token: string; mode: 'page'; offset: number } | null {
  if (!cursor.startsWith(SORTED_CURSOR_PREFIX)) return null
  const body = cursor.slice(SORTED_CURSOR_PREFIX.length)
  const at = body.indexOf(':')
  if (at <= 0) return null
  const token = body.slice(0, at)
  const rest = body.slice(at + 1)
  if (rest.startsWith('scan:')) {
    const path = rest.slice('scan:'.length)
    return path === '' ? null : { token, mode: 'scan', path }
  }
  if (rest.startsWith('page:')) {
    const offset = Number(rest.slice('page:'.length))
    if (!Number.isSafeInteger(offset) || offset < 0) return null
    return { token, mode: 'page', offset }
  }
  return null
}

interface SortedMergeEntry {
  hit: QueryHit
  run: number
  index: number
}

interface SortedScanState {
  queryKey: string
  rev: number
  cursor: string | null
  runs: QueryHit[][]
  seen: Set<string>
  done: boolean
  merge: { heap: SortedMergeEntry[]; offset: number } | null
}

function pushMinHeap<T>(heap: T[], item: T, compare: (a: T, b: T) => number): void {
  let i = heap.length
  heap.push(item)
  while (i > 0) {
    const parent = (i - 1) >> 1
    if (compare(heap[i]!, heap[parent]!) >= 0) break
    const tmp = heap[i]!
    heap[i] = heap[parent]!
    heap[parent] = tmp
    i = parent
  }
}

function popMinHeap<T>(heap: T[], compare: (a: T, b: T) => number): T | undefined {
  if (heap.length === 0) return undefined
  const first = heap[0]!
  const last = heap.pop()!
  if (heap.length === 0) return first
  heap[0] = last
  let i = 0
  for (;;) {
    const left = i * 2 + 1
    if (left >= heap.length) break
    const right = left + 1
    let smallest = left
    if (right < heap.length && compare(heap[right]!, heap[left]!) < 0) smallest = right
    if (compare(heap[smallest]!, heap[i]!) >= 0) break
    const tmp = heap[i]!
    heap[i] = heap[smallest]!
    heap[smallest] = tmp
    i = smallest
  }
  return first
}

export class KernelHost {
  private session!: RepoSession
  private model!: HostModel
  private wsStore!: WorkspaceStore
  private indexer!: SearchIndexer
  private automation!: ReturnType<typeof createAutomationEngine>
  private init!: HostInit
  private restoreErrors: string[] = []
  private clients = new Map<string, HostClient>()
  private subscribed = new Set<string>()
  private queue = createSerialQueue()
  private ftsRebuilding: Promise<void> | null = null
  private readonly readCards = createCardsReader(() => this.model)
  private derivedRebuilding: Promise<void> | null = null
  private idempotencyEntries: ApiIdempotencyEntry[] = []
  private pendingIdempotency: ApiIdempotencyEntry[] | null = null
  private activeRun: {
    trail: KernelUndo
    origin: TxOrigin
    sel: unknown
    batch: BufferedRun
  } | null = null
  private ocrCache = new Map<string, string>()
  private proposals = new Map<string, unknown>()
  private apiDispatch!: ReturnType<typeof createApiDispatcher>
  private apiApp!: App
  /** 需要完整命中集的 `query` 接口缓存；按条件＋上下文，模型修订号变即失效（分页接口不经过这里） */
  private queryCache = new Map<string, { rev: number; hits: QueryHit[] }>()
  /** 内核查询会话：复用 q/env/matcher，分页扫描只换候选页，不重建判定环境 */
  private querySessions = new Map<string, { rev: number; session: QuerySession }>()
  /** 排序查询的渐进扫描状态：按游标 token 隔离，候选流分段推进，扫完才按全局排序切页 */
  private queryScans = new Map<string, SortedScanState>()
  private queryScanSeq = 0

  /* ------------------------------------------------------------ init */

  async start(init: HostInit): Promise<{ hello: KernelHelloResult; restoreErrors: string[] }> {
    this.init = init
    const restoreErrors: string[] = []
    for (const file of init.restore ?? []) {
      const r = restoreFromBackup(init.dir, file)
      if (r.status !== 'ok') restoreErrors.push(JSON.stringify(r))
    }
    const opened = openSession(init.dir, { expectId: init.id })
    if (opened.status === 'failed') {
      const f: OpenFailure = opened.failure
      throw new HostError('no-library', `open failed: ${JSON.stringify(f)}`)
    }
    this.session = opened.session
    if (typeof init.restorePending === 'string' && init.restorePending !== '') {
      writeSetting(this.session.db, RESTORE_SNAPSHOT_SETTING, init.restorePending)
    }
    this.model = loadHostModel(this.session)
    this.idempotencyEntries = this.loadIdempotency()
    this.setupStore()
    this.setupAutomation()
    this.setupApi()
    void (async () => {
      await this.ensureDerived()
      await this.ensureFts()
    })().catch((e) => console.warn('[kernel] startup index build failed', e))
    this.restoreErrors = restoreErrors
    return {
      hello: this.hello(init),
      restoreErrors,
    }
  }

  private hello(init: HostInit): KernelHelloResult {
    return {
      protocol: KERNEL_PROTOCOL_VERSION,
      libraryId: this.session.id,
      dir: this.session.dir,
      name: init.name ?? this.session.id,
      shape: kernelShape(),
    }
  }

  /** 测试/优雅停机：等落盘并关闭会话连接。 */
  async dispose(): Promise<void> {
    if (this.derivedRebuilding) await this.derivedRebuilding.catch(() => undefined)
    if (this.ftsRebuilding) await this.ftsRebuilding.catch(() => undefined)
    await this.wsStore.settle()
    try {
      this.session.close()
    } catch {
      // 已关闭
    }
  }

  private loadIdempotency(): ApiIdempotencyEntry[] {
    const raw = readSetting(this.session.db, API_IDEMPOTENCY_KEY)
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as ApiIdempotencyEntry[]) : []
    } catch {
      return []
    }
  }

  private saveIdempotencyNow(entries: readonly ApiIdempotencyEntry[]): void {
    this.idempotencyEntries = [...entries]
    try {
      writeSetting(this.session.db, API_IDEMPOTENCY_KEY, JSON.stringify(this.idempotencyEntries))
    } catch (e) {
      console.warn('[kernel] idempotency persist failed', e)
    }
  }

  private setupStore(): void {
    const port: StoragePort = {
      kind: 'kernel-host',
      consumes: 'rows',
      commit: async (batch: CommitBatch): Promise<SaveResult> => {
        try {
          saveContent(this.session, batch.writes ?? [], {
            replace: batch.replace === true,
            ...(batch.plans !== undefined ? { plans: batch.plans } : {}),
            ...(batch.snapshotRoots !== undefined ? { snapshotRoots: batch.snapshotRoots } : {}),
            ...(batch.snapshotAll === true ? { snapshotAll: true } : {}),
            ...(batch.purged !== undefined ? { purged: batch.purged } : {}),
            ...(batch.ocr !== undefined ? { ocr: batch.ocr } : {}),
          })
          return { ok: true, savedAt: batch.savedAt }
        } catch (error) {
          return { ok: false, error }
        }
      },
      clear: async () => undefined,
      backup: async () => snapshotLibrary(this.session.db, this.session.dir, 'manual'),
      settle: async () => undefined,
    }
    const session = this.session
    const indexReads: IndexReads = {
      async byBlock(ids) {
        return new Map(readIndexRows(session, ids).map((row) => [row.block, row] as const))
      },
      async following(parent, prev) {
        return readIndexFollowing(session, parent, prev)
      },
      async rankTaken(path, before, prefix, exceptId) {
        return readIndexRankTaken(session, path, before, prefix, exceptId)
      },
      async children(parent) {
        return readIndexChildren(session, parent)
      },
    }
    const catalog = readCatalog(this.session)
    const map = new Map<string, number>()
    for (const row of readAllFtsMap(this.session.db)) {
      if (typeof row.source !== 'string' || !(FTS_SOURCES as readonly string[]).includes(row.source)) continue
      map.set(ftsRowKey(row.block_id, row.source as FtsSource), Number(row.fts_rowid))
    }
    const snapshot: SearchSnapshot = {
      map,
      state:
        catalog.meta.ftsState === 'ready' && catalog.meta.ftsTokenizer === FTS_TOKENIZER_VERSION
          ? 'ready'
          : ('pending' as FtsState),
      rowidSeq: catalog.meta.ftsRowidSeq,
      tokenizer: catalog.meta.ftsTokenizer,
    }
    this.indexer = new SearchIndexer(snapshot, tokenizeMany, {
      ocrTextOf: (hash) => this.ocrCache.get(hash),
      loadOcrTexts: async (hashes) => {
        const texts = this.session.assets.ocrTexts(hashes)
        for (const [hash, text] of texts) this.ocrCache.set(hash, text)
      },
    })
    const ftsSource = {
      plan: (w: Parameters<SearchIndexer['plan']>[0], ops: readonly Op[]) => this.indexer.plan(w, ops),
      onError: () => this.indexer.onError(),
      onReplace: () => {
        this.indexer.onReplace()
        // 整份替换把两套派生索引都打回 pending：只补全文那套，引用数与上下级要等重启才有
        void this.ensureDerived().then(() => this.ensureFts())
      },
    }
    this.wsStore = createWorkspaceStore(port, ftsSource, {
      relationWrites: (ops, staged) =>
        relationWritesOf(this.model.store, new Set(this.model.store.index.all.keys()), ops, staged),
      indexWrites: async (ops) => indexWritesOf(this.model.store.index, ops, indexReads),
    })
  }

  private setupAutomation(): void {
    this.automation = createAutomationEngine({
      kb: this.model.kb,
      lookup: this.model.kb,
      onError: ({ ruleId, targetId, error }) => {
        console.warn(`[kernel] automation rule ${ruleId} on ${targetId} failed:`, error)
      },
      onAiRecipeHit: (hit) => {
        this.broadcast('automation-ai-hit', { ruleId: hit.ruleId, recipeId: hit.recipeId, targetIds: [...hit.targetIds] })
      },
    })
  }

  private setupApi(): void {
    const deps: ApiDeps = {
      kb: this.model.kb,
      run: this.apiRun,
      proposeRun: (automationId, targetIds) => this.proposeRun(automationId, targetIds),
      assetMeta: (hash) => {
        const m = this.session.assets.meta(hash)
        return m ? { mime: m.mime, size: m.size } : undefined
      },
      readAsset: (hash) => this.session.assets.read(hash),
    }
    this.apiApp = apiCommands(deps) as unknown as App
    this.apiDispatch = createApiDispatcher({
      invoke: (name, args, via, action) => this.invokeCommand(name, args, via, 'machine', action),
      libraryId: () => this.logicalIdForApi(),
      idempotency: () => this.idempotencyEntries,
      saveIdempotency: (entries) => {
        // apiDispatch 在拿到回执前就调这里；真正落盘放到本批提交成功之后
        this.pendingIdempotency = [...entries]
      },
      prepare: async (refs) => {
        if (refs.names.length > 0) await this.model.kb.prepareAlias(refs.names)
      },
    })
  }

  private apiRun: TxRun = (fn, opts) => {
    const active = this.activeRun
    const trail: KernelUndo = active?.trail ?? { mode: 'none' }
    const origin: TxOrigin = active?.origin ?? 'machine'
    const r = this.model.kb.tx(fn, { origin })
    if (this.activeRun) {
      this.activeRun.batch.ops.push(...r.ops)
      this.activeRun.batch.changes.push(...r.changes)
      this.activeRun.batch.captures.push({ capture: r.undo, trail })
    }
    void opts
    return { ops: r.ops, result: r.result }
  }

  private invokeCommand(
    name: string,
    args: Record<string, unknown>,
    via: string,
    origin: TxOrigin,
    action?: string,
  ): { ok: boolean; handled: boolean; error?: string; result?: unknown } {
    const handler = API_HANDLERS[name]
    if (!handler) return { ok: false, handled: false, error: `command not registered: ${name}` }
    const prev = this.activeRun
    if (!prev) {
      this.activeRun = {
        trail: action ? { mode: 'action', action } : { mode: 'none' },
        origin,
        sel: undefined,
        batch: { ops: [], changes: [], captures: [] },
      }
    } else if (action && prev.trail.mode === 'none') {
      prev.trail = { mode: 'action', action }
    }
    try {
      const r = handler(args, this.apiApp)
      void via
      if (r === false) return { ok: true, handled: false }
      if (r !== undefined && typeof r !== 'boolean') return { ok: true, handled: true, result: r }
      return { ok: true, handled: true }
    } catch (e) {
      return { ok: false, handled: false, error: e instanceof Error ? e.message : String(e) }
    } finally {
      if (!prev) {
        // 单命令调用：由调用方 finishActiveBatch 提交
      }
    }
  }

  private proposeRun(
    automationId: string,
    targetIds: readonly string[],
  ): { ok: true; runId: string; automationId: string; name: string; targetIds: string[]; stepCount: number } | { ok: false; error: { code: string; message: string } } {
    const plan = planRunProposal(this.model.kb, automationId, targetIds, { today: todayISO() })
    if (!plan.ok) {
      return { ok: false, error: { code: plan.reason, message: `cannot propose run: ${plan.reason}` } }
    }
    const runId = uuidv7Hex()
    this.proposals.set(runId, plan.proposal)
    this.broadcast('proposal-request', {
      runId,
      automationId: plan.proposal.automationId,
      targetIds: plan.proposal.items.map((item) => item.targetId),
    })
    return {
      ok: true,
      runId,
      automationId: plan.proposal.automationId,
      name: plan.proposal.name,
      targetIds: plan.proposal.items.map((item) => item.targetId),
      stepCount: plan.proposal.items.reduce((n, item) => n + item.steps.length, 0),
    }
  }

  private logicalIdForApi(): string {
    const cur = readSetting(this.session.db, 'lib-id')
    if (cur && isLogicalLibraryId(cur)) return cur
    return this.session.id
  }

  /* ------------------------------------------------------------ clients */

  attachClient(client: HostClient): void {
    this.clients.set(client.id, client)
  }

  detachClient(clientId: string): void {
    this.clients.delete(clientId)
    this.subscribed.delete(clientId)
  }

  private broadcast<K extends KernelEventName>(event: K, body: KernelEventBody[K], except?: string): void {
    const msg = { type: 'event', event, clientId: 'host', body } as KernelEvent
    for (const id of this.subscribed) {
      if (id === except) continue
      const c = this.clients.get(id)
      if (!c) continue
      try {
        c.post(msg)
      } catch {
        // 断开的客户端由 main 清理；这里只保证其它订阅者继续收到
      }
    }
  }

  private reply(reqId: string, result: unknown): KernelReply {
    return { type: 'reply', id: reqId, ok: true, result }
  }

  private fail(reqId: string, error: KernelError): KernelReply {
    return { type: 'reply', id: reqId, ok: false, error }
  }

  /* ------------------------------------------------------------ request entry */

  handleRequest(clientId: string, raw: unknown): Promise<KernelReply | null> {
    const req = raw as KernelRequest
    if (!req || typeof req !== 'object' || typeof req.id !== 'string' || typeof req.op !== 'string') {
      return Promise.resolve({ type: 'reply', id: '', ok: false, error: { code: 'bad-request', message: 'malformed request' } })
    }
    return this.queue.run(() => this.execute(clientId, req))
  }

  private async execute(clientId: string, req: KernelRequest): Promise<KernelReply> {
    try {
      switch (req.op) {
        case 'hello':
          return this.reply(req.id, { ...this.hello(this.init), restoreErrors: this.restoreErrors })
        case 'ping':
          return this.reply(req.id, req.payload ?? null)
        case 'subscribe':
          this.subscribed.add(clientId)
          return this.reply(req.id, { ok: true })
        case 'unsubscribe':
          this.subscribed.delete(clientId)
          return this.reply(req.id, { ok: true })
        case 'flush':
          await this.wsStore.settle()
          return this.reply(req.id, { ok: true })
        case 'shutdown':
          await this.wsStore.settle()
          try {
            this.session.close()
          } catch (e) {
            console.warn('[kernel] close session failed', e)
          }
          setTimeout(() => process.exit(0), 10)
          return this.reply(req.id, { ok: true })
        case 'call':
          return this.reply(req.id, await this.handleCall(async () => this.dispatchCall(req.method, req.args ?? [])))
        case 'tx':
          return this.reply(req.id, await this.handleTx(clientId, req.ops, req.meta ?? {}))
        case 'undo':
          return this.reply(req.id, await this.handleUndo(clientId, 'undo', req.sel))
        case 'redo':
          return this.reply(req.id, await this.handleUndo(clientId, 'redo', req.sel))
        case 'undo/action-finish':
          this.model.store.undoStack.finishAction(
            req.action, req.kind ?? 'other', req.at ?? Date.now(), { standalone: req.standalone !== false },
          )
          return this.reply(req.id, { ok: true })
        case 'undo/action-abort':
          this.model.store.undoStack.dropAction(req.action)
          return this.reply(req.id, { ok: true })
        case 'undo/device-record':
          this.model.store.undoStack.recordDeviceToken(req.token, req.at ?? Date.now())
          return this.reply(req.id, { ok: true })
        case 'invoke':
          return this.reply(req.id, await this.handleInvoke(req))
        case 'api/invoke':
          return this.reply(req.id, await this.handleApiInvoke(req.envelope, req.action))
        case 'api/asset-put':
          return this.reply(req.id, await this.handleApiAssetPut(req.bytes, req.mime, req.name))
        default: {
          const unknown = req as { id?: string }
          return this.fail(String(unknown.id ?? ''), errorOf('unknown-method', `unknown op`))
        }
      }
    } catch (e) {
      if (e instanceof HostError) return this.fail(req.id, { code: e.code, message: e.message })
      return this.fail(req.id, { code: 'internal', message: e instanceof Error ? e.message : String(e) })
    }
  }

  private async handleCall<T>(fn: () => Promise<T> | T): Promise<T> {
    return await fn()
  }

  /* ------------------------------------------------------------ tx / undo */

  private async handleTx(clientId: string, opsUnknown: readonly Op[], meta: KernelTxMeta): Promise<KernelTxResult> {
    const ops = Array.isArray(opsUnknown) ? opsUnknown : []
    const before = captureBefore(this.model.store, ops)
    let initialCapture: UndoCapture = { before: [], after: [] }
    if (ops.length > 0) {
      const replay = meta.replay === 'sync' && meta.origin === 'machine' && meta.undo?.mode === 'none'
      const applied = applyOpsToModel(this.model.store, ops, replay ? 'replay' : 'write')
      initialCapture = applied.capture
    }
    // 自动化：宿主权威模型上跑反应（只对 user origin；machine 静默）
    let extraOps: Op[] = []
    if (ops.length > 0 && (meta.origin ?? 'user') !== 'machine') {
      try {
        const touched = touchedBlocksOf(this.model.store, ops, before, initialCapture)
        const r = this.model.kb.tx(
          (tx) => this.automation.react({ tx, initial: touched, origin: meta.origin ?? 'user' }),
          { origin: meta.origin ?? 'user' },
        )
        if (r.ops.length > 0) {
          extraOps = r.ops
          initialCapture = mergeCapture(initialCapture, r.undo)
        }
      } catch (e) {
        console.warn('[kernel] automation failed', e)
      }
    }
    const allOps = ops.length === 0 && extraOps.length === 0 ? [] : [...ops, ...extraOps]
    const changes = allOps.length > 0 ? changesOf(allOps) : []
    const roots = meta.snapshotRoots
      ? { roots: [...meta.snapshotRoots], all: meta.snapshotAll === true }
      : snapshotRootsOfOps(allOps, this.model.store.undoLookup())
    if (allOps.length > 0 || meta.replace === true) {
      const committed = await this.commitModel(allOps, {
        replace: meta.replace,
        snapshotRoots: roots.roots,
        snapshotAll: roots.all || meta.snapshotAll === true,
        purged: meta.purged,
        ocr: meta.ocr,
      })
      if (!committed.ok) {
        await this.rollbackModel(initialCapture)
        throw new HostError('apply-failed', String(committed.error))
      }
    }
    // 撤销归属（提交成功之后才记账）
    const recorded = this.recordUndo(initialCapture, meta.undo ?? { mode: 'none' }, allOps.length > 0 || extraOps.length > 0)
    this.model.rev++
    const eventChanges = allOps.length > 0 ? changes : []
    if (allOps.length > 0) {
      this.broadcast(
        'change',
        {
          rev: this.model.rev,
          ops: allOps,
          changes: eventChanges,
          ...(meta.origin ? { origin: meta.origin } : {}),
          ...(meta.undo?.mode === 'action' ? { action: meta.undo.action } : {}),
        },
        clientId,
      )
    }
    if (meta.undo?.mode === 'none' && allOps.length === 0 && meta.replace !== true) {
      return { rev: this.model.rev, extraOps: [], changes: [], recorded: false }
    }
    return { rev: this.model.rev, extraOps, changes: eventChanges, recorded }
  }

  private recordUndo(capture: UndoCapture, undo: KernelUndo, hasChange: boolean): boolean {
    if (!hasChange) return false
    const empty = capture.before.length === 0 && capture.after.length === 0
    if (empty) return false
    switch (undo.mode) {
      case 'none':
        return false
      case 'entry':
        return this.model.store.undoStack.record(
          capture,
          (undo.sel ?? null) as Sel | null,
          undo.kind ?? 'other',
          Date.now(),
          undo.standalone === true ? { standalone: true } : {},
        )
      case 'action':
        this.model.store.undoStack.absorbAction(undo.action, capture, (undo.sel ?? null) as Sel | null)
        return true
    }
  }

  private async commitModel(
    ops: readonly Op[],
    opts: {
      replace?: boolean
      snapshotRoots?: readonly string[]
      snapshotAll?: boolean
      purged?: readonly string[]
      ocr?: readonly OcrCommitRow[]
    },
  ): Promise<{ ok: true } | { ok: false; error: unknown }> {
    this.model.ws.savedAt = Date.now()
    return this.wsStore.commit(this.model.ws, ops, {
      ...(opts.replace === true ? { replace: true } : {}),
      ...(opts.snapshotRoots !== undefined ? { snapshotRoots: opts.snapshotRoots } : {}),
      ...(opts.snapshotAll === true ? { snapshotAll: true } : {}),
      ...(opts.purged !== undefined && opts.purged.length > 0 ? { purged: opts.purged } : {}),
      ...(opts.ocr !== undefined && opts.ocr.length > 0 ? { ocr: opts.ocr } : {}),
    })
  }

  private async rollbackModel(capture: UndoCapture): Promise<void> {
    try {
      const inverse = scopedOps(this.model.store.undoLookup(), capture.before)
      if (inverse.length === 0) return
      applyOps(this.model.store.blocks, inverse, this.model.store.undoLookup())
      this.model.store.apply(inverse)
    } catch (e) {
      console.error('[kernel] rollback failed', e)
    }
  }

  private async handleUndo(clientId: string, dir: 'undo' | 'redo', selUnknown: unknown): Promise<KernelUndoResult> {
    const sel = (selUnknown ?? null) as Sel | null
    const stack = this.model.store.undoStack
    const entry = dir === 'undo' ? stack.undo(sel) : stack.redo()
    if (!entry) return { ops: [], rev: this.model.rev }
    const returnedSel = dir === 'undo' ? entry.sel : (entry.redoSel ?? entry.sel)
    if (dir === 'redo') delete entry.redoSel
    if (entry.deviceToken) {
      return {
        ops: [],
        kind: entry.kind,
        ...(entry.sel ? { sel: entry.sel } : {}),
        deviceToken: entry.deviceToken,
        rev: this.model.rev,
      }
    }
    const target = dir === 'undo' ? entry.before : entry.after
    const ops = scopedOps(this.model.store.undoLookup(), target)
    if (ops.length > 0) {
      const roots = snapshotRootsOfOps(ops, this.model.store.undoLookup())
      const applied = applyOpsToModel(this.model.store, ops)
      const r = await this.commitModel(ops, {
        snapshotRoots: roots.roots,
        snapshotAll: roots.all,
      })
      if (!r.ok) {
        await this.rollbackModel(applied.capture)
        // 放回原栈：失败时历史不能移动
        if (dir === 'undo') stack.redo()
        else stack.undo(sel)
        throw new HostError('apply-failed', String(r.error))
      }
      this.model.rev++
      this.broadcast(
        'change',
        { rev: this.model.rev, ops, changes: changesOf(ops) },
        clientId,
      )
    }
    return {
      ops,
      ...(entry.kind ? { kind: entry.kind } : {}),
      ...(returnedSel ? { sel: returnedSel } : {}),
      rev: this.model.rev,
    }
  }

  /* ------------------------------------------------------------ invoke / api */

  private async handleInvoke(req: Extract<KernelRequest, { op: 'invoke' }>): Promise<unknown> {
    const prev = this.activeRun
    const trail: KernelUndo =
      req.undo === 'action'
        ? { mode: 'action', action: req.action ?? '' }
        : req.undo === 'entry'
          ? { mode: 'entry', kind: 'other' }
          : { mode: 'none' }
    if (prev) {
      const r = this.invokeCommand(req.command, req.args ?? {}, req.via ?? 'api', req.origin ?? 'user', req.action)
      return r
    }
    this.activeRun = { trail, origin: req.origin ?? 'user', sel: undefined, batch: { ops: [], changes: [], captures: [] } }
    try {
      const r = this.invokeCommand(req.command, req.args ?? {}, req.via ?? 'api', req.origin ?? 'user', req.action)
      const batch = this.activeRun.batch
      let committed = true
      if (batch.ops.length > 0) {
        this.model.ws.savedAt = Date.now()
        const roots = snapshotRootsOfOps(batch.ops, this.model.store.undoLookup())
        const c = await this.commitModel(batch.ops, { snapshotRoots: roots.roots, snapshotAll: roots.all })
        if (!c.ok) {
          committed = false
          const merged = batch.captures.reduce<UndoCapture | null>((a, x) => (a ? mergeCapture(a, x.capture) : x.capture), null)
          if (merged) await this.rollbackModel(merged)
          throw new HostError('apply-failed', String(c.error))
        }
        this.model.rev++
        this.broadcast('change', { rev: this.model.rev, ops: batch.ops, changes: changesOf(batch.ops) })
        for (const x of batch.captures) {
          if (x.trail.mode === 'entry') {
            this.model.store.undoStack.record(x.capture, (x.trail.sel ?? null) as Sel | null, x.trail.kind ?? 'other', Date.now(), x.trail.standalone ? { standalone: true } : {})
          } else if (x.trail.mode === 'action') {
            this.model.store.undoStack.absorbAction(x.trail.action, x.capture, (x.trail.sel ?? null) as Sel | null)
          }
        }
      }
      if (req.undo === 'action' && req.action) this.model.store.undoStack.finishAction(req.action)
      return committed ? r : { ok: false, handled: false, error: 'commit failed' }
    } finally {
      this.activeRun = null
    }
  }

  private async handleApiInvoke(envelope: unknown, action?: string): Promise<ApiReply> {
    this.activeRun = {
      trail: action ? { mode: 'action', action } : { mode: 'none' },
      origin: 'machine',
      sel: undefined,
      batch: { ops: [], changes: [], captures: [] },
    }
    this.pendingIdempotency = null
    try {
      const reply = await this.apiDispatch(envelope, action)
      const batch = this.activeRun.batch
      if (batch.ops.length > 0) {
        const roots = snapshotRootsOfOps(batch.ops, this.model.store.undoLookup())
        const c = await this.commitModel(batch.ops, { snapshotRoots: roots.roots, snapshotAll: roots.all })
        if (!c.ok) {
          const merged = batch.captures.reduce<UndoCapture | null>((a, x) => (a ? mergeCapture(a, x.capture) : x.capture), null)
          if (merged) await this.rollbackModel(merged)
          this.pendingIdempotency = null
          return { ok: false, error: { code: 'invoke-failed', message: String(c.error) } }
        }
        this.model.rev++
        this.broadcast('change', { rev: this.model.rev, ops: batch.ops, changes: changesOf(batch.ops), origin: 'machine', ...(action ? { action } : {}) })
        for (const x of batch.captures) {
          if (x.trail.mode === 'action') this.model.store.undoStack.absorbAction(x.trail.action, x.capture, null)
        }
      }
      if (this.pendingIdempotency) {
        this.saveIdempotencyNow(this.pendingIdempotency)
        this.pendingIdempotency = null
      }
      return reply
    } finally {
      this.activeRun = null
    }
  }

  private async handleApiAssetPut(bytes: ArrayBuffer | Uint8Array, mime: string, name?: string): Promise<ApiReply> {
    try {
      const raw = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
      if (!raw || raw.byteLength === 0) return { ok: false, error: { code: 'bad-args', message: 'empty asset body' } }
      const meta = await this.session.assets.put(raw, mime)
      this.refreshAssetKinds()
      this.assetsChanged()
      void name
      return {
        ok: true,
        result: {
          hash: meta.hash,
          mime: meta.mime,
          size: meta.size,
          ...(meta.w !== undefined ? { w: meta.w } : {}),
          ...(meta.h !== undefined ? { h: meta.h } : {}),
          url: assetUrl(meta.hash),
        },
      }
    } catch (e) {
      return { ok: false, error: { code: 'invoke-failed', message: e instanceof Error ? e.message : String(e) } }
    }
  }

  private refreshAssetKinds(): void {
    const map = new Map(this.session.assets.rows().map((row) => [row.hash, row.mime] as const))
    const assetKind = (hash: string) => kindOfMime(map.get(hash))
    this.model.kb.setAssetKindOf(assetKind)
    this.model.assetKindOf = assetKind
    this.queryCache.clear()
    this.querySessions.clear()
    this.queryScans.clear()
  }

  /**
   * 资产行变了要通知其它面重取索引：索引是随库装载的快照，不通知的话
   * 别的窗口（便签小窗 ↔ 主窗）会按 `missing` 画新图，直到整页重开。
   */
  private assetsChanged(): void {
    this.broadcast('invalidate', { topics: ['assets'] })
  }

  /* ------------------------------------------------------------ FTS */

  private localClient(): {
    roots: () => Promise<{ status: 'ok'; value: string[] }>
    doc: (roots: readonly string[]) => Promise<{ status: 'ok'; value: ReturnType<typeof readDoc> }>
    blocks: (ids: readonly string[]) => Promise<{ status: 'ok'; value: ReturnType<typeof readBlocks> }>
  } {
    return {
      roots: async () => ({ status: 'ok' as const, value: readRoots(this.session) }),
      doc: async (roots) => ({ status: 'ok' as const, value: readDoc(this.session, roots) }),
      blocks: async (ids) => ({ status: 'ok' as const, value: readBlocks(this.session, ids) }),
    }
  }

  private async ensureDerived(): Promise<void> {
    const catalog = readCatalog(this.session)
    if (catalog.meta.derivedState === 'ready' && catalog.meta.derivedPathVersion === DERIVED_PATH_VERSION) return
    if (!this.derivedRebuilding) {
      this.derivedRebuilding = (async () => {
        try {
          const r = await rebuildDerivedTables({
            client: this.localClient() as never,
            store: this.wsStore,
            revision: () => this.model.rev,
          })
          if (r.ok) this.broadcast('invalidate', { topics: ['derived'] })
          else console.warn('[kernel] derived rebuild incomplete', r.reason ?? '')
        } catch (e) {
          console.warn('[kernel] derived rebuild failed', e)
        } finally {
          this.derivedRebuilding = null
        }
      })()
    }
    await this.derivedRebuilding
  }

  private async ensureFts(): Promise<void> {
    if (this.derivedRebuilding) await this.derivedRebuilding
    if (this.indexer.status !== 'ready' && !this.ftsRebuilding) {
      this.ftsRebuilding = (async () => {
        try {
          const r = await rebuildSearch({
            forest: () => this.model.store.blocks,
            indexer: this.indexer,
            save: async (writes) => {
              try {
                saveContent(this.session, writes, { derived: true })
                return { ok: true as const }
              } catch (error) {
                return { ok: false as const, error }
              }
            },
          })
          if (!r.ok) console.warn('[kernel] fts rebuild failed; search falls back to scan')
          this.broadcast('invalidate', { topics: ['search'] })
        } finally {
          this.ftsRebuilding = null
        }
      })()
    }
    await this.ftsRebuilding
  }

  private queryBaseSpec(spec: QuerySpec): QuerySpec {
    return spec.limit !== undefined ? { ...spec, limit: undefined } : spec
  }

  /** 规范 key：条件走 canonical 形，键序/空格不影响会话复用；上下文按 `contextKey` 归一。 */
  private queryKey(spec: QuerySpec, ctx: QueryContext): string {
    const base = this.queryBaseSpec(spec)
    const sort = base.sort?.map((k) => ({
      by: k.by,
      dir: k.dir,
      ...(k.seed !== undefined ? { seed: k.seed } : {}),
    }))
    return JSON.stringify([
      {
        where: canonicalNode(base.where),
        ...(sort !== undefined ? { sort } : {}),
        ...(base.todayFrom !== undefined ? { todayFrom: base.todayFrom } : {}),
      },
      contextKey(ctx),
    ])
  }

  /** 会话缓存：命中时提到队尾（LRU），淘汰最久未用的一份。 */
  private touchQueryEntry<K, V>(map: Map<K, V>, key: K, value: V): void {
    map.delete(key)
    map.set(key, value)
    while (map.size > QUERY_CACHE_LIMIT) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }

  /** 内核会话：q/env/matcher 只建一次；模型修订号变则重建，装载已完整无需 refresh。 */
  private querySessionFor(spec: QuerySpec, ctx: QueryContext): QuerySession {
    const key = this.queryKey(spec, ctx)
    const cached = this.querySessions.get(key)
    if (cached !== undefined && cached.rev === this.model.rev) {
      this.touchQueryEntry(this.querySessions, key, cached)
      return cached.session
    }
    const host = ctx.selfId !== undefined ? this.model.kb.get(ctx.selfId) : undefined
    const session = openQuerySession(this.model.store.index, this.model.store.blocks, this.queryBaseSpec(spec), {
      ...(ctx.selfId !== undefined ? { selfId: ctx.selfId } : {}),
      ...(ctx.excludeIds !== undefined ? { excludeIds: ctx.excludeIds } : {}),
      ...(ctx.today !== undefined ? { today: ctx.today } : {}),
      ...(host !== undefined ? { host } : {}),
      assetKindOf: this.model.assetKindOf,
    })
    this.touchQueryEntry(this.querySessions, key, { rev: this.model.rev, session })
    return session
  }

  private candidatePagingReady(): boolean {
    return (
      readMeta(this.session.db, META_KEYS.derivedState) === 'ready' &&
      readMeta(this.session.db, META_KEYS.derivedPathVersion) === DERIVED_PATH_VERSION
    )
  }

  /** 完整命中集：只供无分页的 `query` 接口；循环必须有界，耗尽时报错不静默截断。 */
  private queryFullHitsFor(spec: QuerySpec, ctx: QueryContext): QueryHit[] {
    const key = this.queryKey(spec, ctx)
    const cached = this.queryCache.get(key)
    if (cached !== undefined && cached.rev === this.model.rev) {
      this.touchQueryEntry(this.queryCache, key, cached)
      return cached.hits
    }
    const base = this.queryBaseSpec(spec)
    const session = this.querySessionFor(spec, ctx)
    const host = ctx.selfId !== undefined ? this.model.kb.get(ctx.selfId) : undefined
    const build = candidateBuildOf(base, host, this.model.store.blocks, ctx)
    const ids = new Set<string>()
    let after: string | null = null
    for (let i = 0; i < QUERY_SCAN_HARD_LIMIT; i++) {
      const page = readCandidates(this.session, build.plan, { after, limit: QUERY_CANDIDATE_PAGE })
      for (const id of page.ids) ids.add(id)
      if (page.next === null) break
      if (page.next === after) throw new Error('query candidates stalled')
      after = page.next
      if (i === QUERY_SCAN_HARD_LIMIT - 1) throw new Error('query candidate scan exceeded safety limit')
    }
    const hits = session.matchIds(ids)
    this.touchQueryEntry(this.queryCache, key, { rev: this.model.rev, hits })
    return hits
  }

  /**
   * 无排序查询的驻页求值：沿 SQL 候选流一页页判，凑够 limit 或用完本次候选页预算就停；
   * 游标是「已消费命中数 + 最后一个已判定候选 path」。需要整树条件的形状也在这条路里
   * 按页 `matchIds` 判定，不整林回退；只有排序查询走 `querySortedPage`。
   */
  private queryStreamPage(
    spec: QuerySpec,
    ctx: QueryContext,
    after: string | null,
    limit: number,
  ): { hits: QueryHit[]; next: string | null } | null {
    const decoded = decodeStreamCursor(after)
    if (decoded === null) return null
    if (spec.sort && spec.sort.length > 0) return null
    if (!this.candidatePagingReady()) return null
    const cap = queryLimitOf(spec.limit)
    if (decoded.consumed >= cap) return { hits: [], next: null }
    const want = Math.min(Math.max(1, limit), cap === Infinity ? Infinity : cap - decoded.consumed)
    if (want <= 0) return { hits: [], next: null }

    const base = this.queryBaseSpec(spec)
    const session = this.querySessionFor(spec, ctx)
    const host = ctx.selfId !== undefined ? this.model.kb.get(ctx.selfId) : undefined
    const build = candidateBuildOf(base, host, this.model.store.blocks, ctx)
    let cursorPath = decoded.path
    let consumed = decoded.consumed
    const out: QueryHit[] = []
    let done = false

    for (let i = 0; i < QUERY_PAGE_READ_BUDGET; i++) {
      const detailed = readCandidatesWithPaths(this.session, build.plan, { after: cursorPath, limit: QUERY_CANDIDATE_PAGE })
      const page = detailed.page
      if (page.ids.length === 0) {
        if (page.next === null) {
          done = true
          cursorPath = null
          break
        }
        if (page.next === cursorPath) throw new Error('query candidates stalled')
        cursorPath = page.next
        continue
      }
      // 方向/children 需要整树事实；`matchIds` 用会话内同一份 matcher 在这一批判定，
      // 不做整林回退。普通形状仍走更窄的 queryIds（不携带整树）。
      const hits = needsForestWalk(spec.where) || refCountNeeds(spec.sort)
        ? session.matchIds(page.ids)
        : (session.queryIds(page.ids) ?? session.matchIds(page.ids))
      const room = want - out.length
      if (room <= 0) break
      if (hits.length <= room) {
        out.push(...hits)
        consumed += hits.length
        if (page.next === null) {
          done = true
          cursorPath = null
          break
        }
        if (page.next === cursorPath) throw new Error('query candidates stalled')
        cursorPath = page.next
        if (out.length >= want) break
        continue
      }
      const take = hits.slice(0, room)
      out.push(...take)
      consumed += take.length
      if (consumed >= cap) return { hits: out, next: null }
      const lastId = take[take.length - 1]!.blockId
      const at = page.ids.indexOf(lastId)
      const path = at >= 0 ? detailed.paths[at] : ''
      if (!path) throw new Error('query cursor path unavailable')
      return { hits: out, next: encodeStreamCursor(path, consumed) }
    }

    if (done || consumed >= cap || cursorPath === null) return { hits: out, next: null }
    return { hits: out, next: encodeStreamCursor(cursorPath, consumed) }
  }

  /**
   * 排序查询的渐进扫描：候选按页判定并各自排序成有序 run，扫完后用最小堆合并取页。
   * 单次调用只排序一页候选（≤ 400 条）、只从合并堆弹出本页条数，不再累积全量后一次排序。
   */
  private querySortedPage(
    spec: QuerySpec,
    ctx: QueryContext,
    after: string | null,
    limit: number,
  ): { hits: QueryHit[]; next: string | null } | null {
    if (!spec.sort || spec.sort.length === 0) return null
    if (!this.candidatePagingReady()) return null
    const key = this.queryKey(spec, ctx)
    const freshState = (): SortedScanState => ({
      queryKey: key,
      rev: this.model.rev,
      cursor: null,
      runs: [],
      seen: new Set<string>(),
      done: false,
      merge: null,
    })
    let mode: 'start' | 'scan' | 'page' = 'start'
    let scanPath: string | null = null
    let pageOffset = 0
    let token: string
    if (after === null) {
      token = `q${++this.queryScanSeq}`
      this.touchQueryEntry(this.queryScans, token, freshState())
    } else {
      const decoded = decodeSortedCursor(after)
      if (decoded === null) return null
      token = decoded.token
      if (decoded.mode === 'scan') {
        mode = 'scan'
        scanPath = decoded.path
      } else {
        mode = 'page'
        pageOffset = decoded.offset
      }
    }

    let state = this.queryScans.get(token)
    if (state === undefined || state.rev !== this.model.rev || state.queryKey !== key) {
      const nextToken = `q${++this.queryScanSeq}`
      state = freshState()
      token = nextToken
      this.touchQueryEntry(this.queryScans, token, state)
      mode = 'start'
      scanPath = null
      pageOffset = 0
    } else {
      if (mode === 'scan' && scanPath !== null) state.cursor = scanPath
      this.touchQueryEntry(this.queryScans, token, state)
    }
    if (mode === 'page' && !state.done) {
      // 游标状态丢失（或模型修订变化后旧游标）：从新扫描开始，绝不拿不完整结果切片。
      const nextToken = `q${++this.queryScanSeq}`
      state = freshState()
      token = nextToken
      this.touchQueryEntry(this.queryScans, token, state)
      mode = 'start'
      scanPath = null
      pageOffset = 0
    }

    const base = this.queryBaseSpec(spec)
    const session = this.querySessionFor(spec, ctx)
    const host = ctx.selfId !== undefined ? this.model.kb.get(ctx.selfId) : undefined
    const build = candidateBuildOf(base, host, this.model.store.blocks, ctx)

    if (!state.done) {
      for (let i = 0; i < QUERY_PAGE_READ_BUDGET; i++) {
        const detailed = readCandidatesWithPaths(this.session, build.plan, {
          after: state.cursor,
          limit: QUERY_CANDIDATE_PAGE,
        })
        const page = detailed.page
        if (page.ids.length > 0) {
          const fresh: QueryHit[] = []
          for (const hit of session.matchIdsRaw(page.ids)) {
            if (state.seen.has(hit.blockId)) continue
            state.seen.add(hit.blockId)
            fresh.push(hit)
          }
          if (fresh.length > 0) state.runs.push(session.sortHits(fresh))
        }
        if (page.next === null) {
          state.done = true
          state.cursor = null
          state.seen.clear()
          break
        }
        if (page.next === state.cursor) throw new Error('query candidates stalled')
        state.cursor = page.next
      }
      this.touchQueryEntry(this.queryScans, token, state)
    }

    if (!state.done) {
      if (state.cursor === null) throw new Error('query candidates stalled')
      return { hits: [], next: encodeSortedScan(token, state.cursor) }
    }

    const compareEntry = (a: SortedMergeEntry, b: SortedMergeEntry): number => {
      const bySort = session.compareHits(a.hit, b.hit)
      if (bySort !== 0) return bySort
      if (a.run !== b.run) return a.run - b.run
      return a.index - b.index
    }
    const buildHeap = (): SortedMergeEntry[] => {
      const heap: SortedMergeEntry[] = []
      for (let run = 0; run < state.runs.length; run++) {
        const rows = state.runs[run]!
        if (rows.length === 0) continue
        pushMinHeap(heap, { hit: rows[0]!, run, index: 0 }, compareEntry)
      }
      return heap
    }
    const targetOffset = mode === 'page' ? Math.max(0, pageOffset) : 0
    let merge = state.merge
    if (merge === null || targetOffset < merge.offset) {
      merge = { heap: buildHeap(), offset: 0 }
      state.merge = merge
    }
    while (merge.offset < targetOffset) {
      const entry = popMinHeap(merge.heap, compareEntry)
      if (entry === undefined) break
      const nextIndex = entry.index + 1
      const rows = state.runs[entry.run]!
      if (nextIndex < rows.length) pushMinHeap(merge.heap, { hit: rows[nextIndex]!, run: entry.run, index: nextIndex }, compareEntry)
      merge.offset += 1
    }

    const cap = queryLimitOf(spec.limit)
    if (merge.offset >= cap) return { hits: [], next: null }
    const want = Math.min(Math.max(1, limit), cap === Infinity ? Infinity : cap - merge.offset)
    const hits: QueryHit[] = []
    while (hits.length < want && merge.heap.length > 0) {
      const entry = popMinHeap(merge.heap, compareEntry)
      if (entry === undefined) break
      hits.push(entry.hit)
      const nextIndex = entry.index + 1
      const rows = state.runs[entry.run]!
      if (nextIndex < rows.length) pushMinHeap(merge.heap, { hit: rows[nextIndex]!, run: entry.run, index: nextIndex }, compareEntry)
      merge.offset += 1
    }
    this.touchQueryEntry(this.queryScans, token, state)
    return {
      hits,
      next: merge.heap.length > 0 && merge.offset < cap ? encodeSortedPage(token, merge.offset) : null,
    }
  }

  /* ------------------------------------------------------------ call methods */

  private async dispatchCall(method: string, args: unknown[]): Promise<unknown> {
    const s = this.session
    switch (method) {
      case 'libraryInfo': {
        const restorePending = readSetting(s.db, RESTORE_SNAPSHOT_SETTING)
        return {
          status: 'ok',
          id: s.id,
          name: this.init.name ?? s.id,
          dir: s.dir,
          deviceId: this.init.deviceId ?? '',
          schemaVersion: DB_SCHEMA_VERSION,
          hasContent: hasContent(s.db),
          restorePending: restorePending || null,
          writes: { ...s.writes },
          reads: { ...s.reads },
        }
      }
      case 'libraryLogicalId': {
        return { status: 'ok', logicalId: this.logicalIdForApi() }
      }
      case 'doc': {
        const roots = args[0]
        if (!isRootList(roots)) return { status: 'bad-args' }
        try {
          return { status: 'ok', doc: readDoc(s, roots) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'docWindow': {
        const [root, after, limit] = args
        if (typeof root !== 'string' || root === '' || !isNullableId(after) || !isPageLimit(limit)) return { status: 'bad-args' }
        try {
          return { status: 'ok', doc: readDocWindow(s, root, after, limit) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'blocks': {
        const ids = args[0]
        if (!isRootList(ids)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readBlocks(s, ids) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'syncBlocks': {
        const ids = args[0]
        if (!isRootList(ids)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readSyncBlocks(s, ids) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'syncOrder':
        try {
          return { status: 'ok', ids: readSyncOrder(s) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      case 'syncRoots':
        try {
          return { status: 'ok', roots: readSyncRoots(s) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      case 'candidates': {
        const [plan, after, limit] = args
        if (!isCandidatePlan(plan) || !isNullableId(after) || !isPageLimit(limit)) return { status: 'bad-args' }
        try {
          const page = readCandidates(s, plan, { after, limit })
          return { status: 'ok', ids: page.ids, next: page.next }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'query': {
        const [spec, ctx] = args
        if (!isQuerySpec(spec) || !isQueryContext(ctx)) return { status: 'bad-args' }
        try {
          const all = this.queryFullHitsFor(spec, ctx ?? {})
          const cap = queryLimitOf(spec.limit)
          return { status: 'ok', hits: cap === Infinity ? all : all.slice(0, cap) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'queryPage': {
        const [spec, ctx, after, limit] = args
        if (!isQuerySpec(spec) || !isQueryContext(ctx) || !isNullableId(after) || !isPageLimit(limit)) {
          return { status: 'bad-args' }
        }
        try {
          if (!this.candidatePagingReady()) await this.ensureDerived()
          const page =
            this.querySortedPage(spec, ctx ?? {}, after, limit) ??
            this.queryStreamPage(spec, ctx ?? {}, after, limit)
          if (page !== null) return { status: 'ok', hits: page.hits, next: page.next }
          if (this.candidatePagingReady()) return { status: 'bad-args' }
          return { status: 'error', error: 'query candidate index unavailable' }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'tree': {
        const [ids, withChildren] = args
        if (!isRootList(ids)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readTree(s, ids, withChildren === true) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'catalog':
        try {
          return { status: 'ok', catalog: readCatalog(s) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      case 'aliasTargets': {
        const names = args[0]
        if (!isNameList(names)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readAliasTargets(s, names) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'ftsMap': {
        const ids = args[0]
        if (!isRootList(ids)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readFtsMap(s, ids) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'relations': {
        const [ids, notesInSubtrees] = args
        if (!isRootList(ids) || (notesInSubtrees !== undefined && typeof notesInSubtrees !== 'boolean')) return { status: 'bad-args' }
        try {
          const state = readSetting(s.db, META_KEYS.derivedState)
          if (state !== 'ready') return { status: 'ok', rows: [], ready: false }
          return { status: 'ok', rows: readRelations(s, ids, notesInSubtrees === true), ready: true }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'roots':
        try {
          return { status: 'ok', ids: readRoots(s) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      case 'indexRows': {
        const ids = args[0]
        if (!isRootList(ids)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readIndexRows(s, ids) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'indexFollowing': {
        const [parent, left] = args
        if (!isNullableId(parent) || !isNullableId(left)) return { status: 'bad-args' }
        try {
          return { status: 'ok', row: readIndexFollowing(s, parent, left) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'indexChildren': {
        const parent = args[0]
        if (!isNullableId(parent)) return { status: 'bad-args' }
        try {
          return { status: 'ok', rows: readIndexChildren(s, parent) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'indexRankTaken': {
        const [from, before, prefix, exceptId] = args
        if (!isDerivedPath(from) || !(before === null || isDerivedPath(before)) || !isDerivedPath(prefix) || !isNullableId(exceptId)) {
          return { status: 'bad-args' }
        }
        try {
          return { status: 'ok', hit: readIndexRankTaken(s, from, before, prefix, exceptId ?? '') }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'dependents': {
        const targetId = args[0]
        if (typeof targetId !== 'string' || targetId === '') return { status: 'bad-args' }
        try {
          return { status: 'ok', dependents: readDependentIds(s, targetId) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'mentions': {
        const targetId = args[0]
        if (typeof targetId !== 'string' || targetId === '') return { status: 'bad-args' }
        try {
          return { status: 'ok', ids: readMentionIds(s, targetId) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'identity':
        try {
          return { status: 'ok', rows: readIdentity(s) }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      case 'search': {
        const [match, limit, offset] = args
        const single = typeof match === 'string' && match.length > 0 && match.length <= 4096
        if (!single && !isSearchPlan(match)) return { status: 'bad-args' }
        try {
          const n = Number(limit) || 50
          const off = Number(offset) || 0
          const hits = single ? searchFts(s.db, match as string, n, off) : searchFtsPlan(s.db, match as string[][], n, off)
          return { status: 'ok', hits }
        } catch (err) {
          return { status: 'error', error: String(err) }
        }
      }
      case 'settings/get': {
        const key = args[0]
        if (typeof key !== 'string') return { status: 'no-library' }
        const value = readSetting(s.db, key)
        return value === undefined ? { status: 'empty' } : { status: 'ok', value }
      }
      case 'settings/set': {
        const [key, value, changesJson] = args
        if (typeof key !== 'string' || typeof value !== 'string') return { ok: false, error: 'bad-args' }
        try {
          let nextValue = value
          if (changesJson !== undefined) {
            if (key !== LIBRARY_STATE_KEY || typeof changesJson !== 'string') return { ok: false, error: 'bad-args' }
            const changes: unknown = JSON.parse(changesJson)
            if (!Array.isArray(changes) || changes.some((change) =>
              !change || typeof change !== 'object' || typeof change.key !== 'string' ||
              !parseStateCellKey(change.key) ||
              (change.existingOnly !== undefined && typeof change.existingOnly !== 'boolean')
            )) return { ok: false, error: 'bad-args' }
            if (changes.length === 0) return { ok: true }
            const currentRaw = readSetting(s.db, key)
            if (currentRaw !== undefined) {
              const current: unknown = JSON.parse(currentRaw)
              if (!current || typeof current !== 'object' || Array.isArray(current)) return { ok: false, error: 'bad-state' }
              nextValue = JSON.stringify(applyStateCells(current as LibraryState, changes as StateCell[]))
            }
          }
          writeSetting(s.db, key, nextValue)
          this.broadcast('invalidate', { topics: ['settings'] })
          return { ok: true }
        } catch (err) {
          return { ok: false, error: String(err) }
        }
      }
      case 'backupLibrary': {
        const label = args[0]
        const name = typeof label === 'string' && /^[a-z0-9-]{1,40}$/.test(label) ? label : 'manual'
        try {
          return { status: 'ok', path: snapshotLibrary(s.db, s.dir, name) }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetIndex':
        return { status: 'ok', rows: s.assets.rows() }
      case 'assetRead': {
        const hash = args[0]
        if (typeof hash !== 'string') return { ok: false, error: 'bad-args' }
        const bytes = s.assets.read(hash)
        if (!bytes) return { ok: false, missing: true }
        return { ok: true, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
      }
      case 'assetPutByHash': {
        const [hash, bytes, mime, dims] = args
        if (typeof hash !== 'string' || typeof mime !== 'string') return { ok: false, error: 'bad-args' }
        const raw = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
        if (!raw) return { ok: false, error: 'bad-bytes' }
        const d = (dims && typeof dims === 'object' ? dims : {}) as { w?: number; h?: number }
        try {
          const meta = s.assets.putByHash(hash, raw, mime, d)
          this.refreshAssetKinds()
          this.assetsChanged()
          return { ok: true, meta }
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetLocateMany': {
        const hashes = args[0]
        if (!Array.isArray(hashes)) return { status: 'bad-args' }
        const paths: Record<string, string> = {}
        for (const hash of hashes) {
          if (typeof hash !== 'string' || !isAssetHash(hash)) continue
          const hit = s.assets.locate(hash)
          if (hit) paths[hash] = hit.path
        }
        return { status: 'ok', paths }
      }
      case 'assetPut': {
        const [bytes, mime, dims] = args
        if (!(bytes instanceof ArrayBuffer) || typeof mime !== 'string') return { status: 'bad-args' }
        const d = (dims && typeof dims === 'object' ? dims : {}) as { w?: number; h?: number }
        try {
          const meta = await s.assets.put(new Uint8Array(bytes), mime, d)
          this.refreshAssetKinds()
          this.assetsChanged()
          return { status: 'ok', meta }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetPutPath': {
        const path = args[0]
        if (typeof path !== 'string' || path === '') return { status: 'bad-args' }
        try {
          const meta = await s.assets.putFromPath(path)
          this.refreshAssetKinds()
          this.assetsChanged()
          return { status: 'ok', meta }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetDelete': {
        const hashes = args[0]
        if (!Array.isArray(hashes) || hashes.length > ASSET_DELETE_BATCH) return { status: 'bad-args' }
        const list = hashes.filter((h): h is string => typeof h === 'string' && isAssetHash(h))
        try {
          const r = s.assets.deleteUnused(list)
          if (r.deleted.length > 0) this.assetsChanged()
          return { status: 'ok', deleted: r.deleted, failed: r.failed }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetLocate': {
        const hash = args[0]
        if (typeof hash !== 'string' || !isAssetHash(hash)) return null
        return s.assets.locate(hash)
      }
      case 'assetOcrGap': {
        const q = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as {
          rev?: unknown
          afterAt?: unknown
          afterHash?: unknown
          limit?: unknown
        }
        if (!Number.isInteger(q.rev) || !Number.isInteger(q.limit)) return { status: 'bad-args' }
        const afterAt = Number.isInteger(q.afterAt) ? (q.afterAt as number) : undefined
        const afterHash = typeof q.afterHash === 'string' && q.afterHash !== '' ? q.afterHash : undefined
        try {
          return {
            status: 'ok',
            page: s.assets.ocrGapPage({
              rev: q.rev as number,
              limit: Math.min(200, Math.max(1, q.limit as number)),
              ...(afterAt !== undefined ? { afterAt } : {}),
              ...(afterHash !== undefined ? { afterHash } : {}),
            }),
          }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetOcrState': {
        const hash = args[0]
        if (typeof hash !== 'string' || hash === '') return { status: 'bad-args' }
        try {
          return { status: 'ok', state: s.assets.ocrState(hash) ?? null }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'assetOcrTexts': {
        const hashes = args[0]
        if (!Array.isArray(hashes)) return { status: 'bad-args' }
        const list = hashes.filter((h): h is string => typeof h === 'string' && h !== '')
        try {
          const texts: Record<string, string> = {}
          for (const [hash, text] of s.assets.ocrTexts(list)) texts[hash] = text
          return { status: 'ok', texts }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'cards': {
        const [retention, known] = args
        if (typeof retention !== 'number' || !(retention > 0 && retention < 1) || !isNullableId(known)) return { status: 'bad-args' }
        return this.readCards(retention, known)
      }
      case 'assetRefBlocks': {
        const hashes = args[0]
        if (!Array.isArray(hashes)) return { status: 'bad-args' }
        const list = hashes.filter((h): h is string => typeof h === 'string' && h !== '')
        try {
          return { status: 'ok', ids: readAssetRefBlocks(s, list) }
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'replaceWorkspace': {
        const raw = args[0]
        if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { blocks?: unknown }).blocks)) {
          return { status: 'bad-args' }
        }
        const o = raw as { blocks: Block[]; activeId?: unknown; version?: unknown; savedAt?: unknown }
        const next: Workspace = {
          version: WORKSPACE_VERSION,
          blocks: o.blocks,
          activeId: typeof o.activeId === 'string' ? o.activeId : '',
          savedAt: typeof o.savedAt === 'number' ? o.savedAt : Date.now(),
        }
        try {
          saveContent(this.session, workspaceToRowWrites(next), { replace: true })
        } catch (err) {
          return { status: 'error', error: err instanceof Error ? err.message : String(err) }
        }
        this.model.store.reset(next.blocks)
        this.model.ws = { ...next, blocks: this.model.store.blocks, savedAt: Date.now() }
        const cat = readCatalog(this.session)
        this.model.kb.setCatalog({ journals: cat.journals, dateRefs: cat.dateRefs })
        this.indexer.onReplace()
        this.model.rev++
        const r = await rebuildAllIndexes({
          persistent: true,
          client: this.localClient() as never,
          store: this.wsStore,
          indexer: this.indexer,
          revision: () => this.model.rev,
        })
        this.broadcast('invalidate', { topics: ['search', 'derived'] })
        return { status: 'ok', rebuild: r.ok }
      }
      case 'derivedStatus': {
        const cat = readCatalog(this.session)
        return {
          status: 'ok',
          ready: cat.meta.derivedState === 'ready' && cat.meta.derivedPathVersion === DERIVED_PATH_VERSION,
        }
      }
      case 'syncBookLoad':
        return bookLoad(this.session.db)
      case 'syncBookCtxs':
        return bookCtxs(this.session.db, args[0])
      case 'syncBookFlush':
        return bookFlush(this.session.db, args[0])
      case 'syncSnapshotState':
        return snapshotState(this.session.db)
      case 'syncChangesTake':
        return changesTake(this.session.db)
      case 'syncBeginFull':
        return beginFullBook(this.session.db)
      case 'syncHashes':
        return hashes(this.session.db, args[0])
      case 'syncVersions':
        return versions(this.session.db, args[0])
      case 'syncStateHashes':
        return stateHashesRead(this.session.db)
      case 'syncOrphanHashes':
        return orphanHashesRead(this.session.db)
      case 'syncSubtreeIds': {
        const ids = args[0]
        if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string' && x !== '')) {
          return { ok: false, error: 'bad-args' }
        }
        try {
          return { ok: true, ids: readSubtreeIds(this.session.db, ids as string[]) }
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
      }
      case 'syncHasBookkeeping':
        return { ok: true, value: hasBookkeeping(this.session.db) }
      case 'syncResetBookkeeping': {
        clearBookkeeping(this.session.db)
        return { ok: true }
      }
      case 'settings/all': {
        const rows = this.session.db.prepare('select key, value from settings').all() as { key?: unknown; value?: unknown }[]
        const values: Record<string, string> = {}
        for (const row of rows) {
          if (typeof row.key === 'string' && typeof row.value === 'string') values[row.key] = row.value
        }
        return { status: 'ok', values }
      }
      case 'rebuildAllIndexes': {
        if (this.derivedRebuilding) await this.derivedRebuilding
        if (this.ftsRebuilding) await this.ftsRebuilding
        const r = await rebuildAllIndexes({
          persistent: true,
          client: this.localClient() as never,
          store: this.wsStore,
          indexer: this.indexer,
          revision: () => this.model.rev,
        })
        const topics: string[] = []
        if (r.derived?.ok) topics.push('derived')
        if (r.fts?.ok) topics.push('search')
        if (topics.length > 0) this.broadcast('invalidate', { topics })
        return r
      }
      case 'ftsStatus':
        return { status: this.indexer.status as FtsState, ready: this.indexer.ready }
      case 'ocrCommit': {
        const rows = args[0]
        if (!Array.isArray(rows) || rows.length === 0) return { ok: true }
        const list = rows as OcrCommitRow[]
        const commit = createOcrCommit({
          save: async (writes, opts) => {
            try {
              saveContent(this.session, writes as RowWrite[], {
                derived: opts.derived === true,
                ...(Array.isArray(opts.ocr) ? { ocr: opts.ocr as OcrCommitRow[] } : {}),
              })
              return { ok: true }
            } catch (error) {
              return { ok: false, error }
            }
          },
          refBlocks: async (hashes) => readAssetRefBlocks(this.session, hashes),
          texts: async (hashes) => new Map(this.session.assets.ocrTexts(hashes)),
          loadBlocks: async () => undefined,
          find: (id) => this.model.kb.get(id),
          plan: async (ids) => {
            const p = await this.indexer.planOcrTexts(this.model.ws, ids)
            return p ? { writes: p.writes, apply: () => p.apply() } : null
          },
          cache: createOcrTextCache(),
        })
        await commit(list)
        for (const row of list) this.ocrCache.set(row.hash, row.text)
        this.broadcast('invalidate', { topics: ['search'] })
        return { ok: true }
      }
      case 'aiBatchApply': {
        const [reviewRaw, excludedRaw, libraryId, key] = args
        if (!reviewRaw || typeof reviewRaw !== 'object' || typeof key !== 'string' || typeof libraryId !== 'string') {
          return { status: 'failed' }
        }
        const review = reviewRaw as BatchReview
        const excluded = new Set<string>(Array.isArray(excludedRaw) ? excludedRaw.filter((x): x is string => typeof x === 'string') : [])
        const result = await applyBatch(
          {
            blocks: this.model.store,
            kb: this.model.kb,
            store: this.wsStore,
            workspace: () => this.model.ws,
            flush: async () => true,
            send: (request, checkOnly) =>
              checkOnly ? reviewedReceipt(this.session, request) : commitReviewed(this.session, request),
            selection: () => null,
            undo: () => undefined,
            repaint: () => undefined,
          },
          review,
          excluded,
          libraryId,
          key,
          () => true,
        )
        if (result.status !== 'applied') return result
        const ops = result.ops ?? []
        this.model.rev++
        if (ops.length > 0) {
          this.broadcast('change', { rev: this.model.rev, ops, changes: changesOf(ops), origin: 'machine' })
        }
        return { status: 'applied', ids: result.ids, ops }
      }
      case 'ftsRebuild':
        await this.ensureFts()
        return { ok: true, status: this.indexer.status }
      case 'proposal/cancel': {
        const runId = args[0]
        if (typeof runId === 'string') this.proposals.delete(runId)
        return { ok: true }
      }
      default:
        throw new HostError('unknown-method', `unknown method: ${method}`)
    }
  }

  /** 供测试/诊断：当前已注册的 call 方法名（`handleCall` 只接受端口消息） */
  assetFilePath(hash: string): string | null {
    return this.session.assets.locate(hash)?.path ?? null
  }
}

