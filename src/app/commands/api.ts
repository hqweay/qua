/**
 * **机器接口命令的实现**（`core.api/*`）：插入／查询／建定义与读改删、建页/日记/查询块、搬块、schema 动作；
 * 以及 `propose-run` 提案收口（建 pending＋界面确认，库零写入）。
 *
 * 一条 resolver 两个模式贯穿始终：`create`（参数能完整构造才 ensure）与 `read`
 * （找不到就报空、绝不建）。写入只开**一笔**机器来源事务（不进本地撤销栈、不触发自动化）；
 * 查找把条件编译成既有 `QuerySpec` 走 `kb.query`——不养第二套求值器。
 * `propose-run` 只做参数校验并交给装配层提案收口（建 pending＋界面确认，库零写入）。
 *
 * 形状校验在开 tx 之前先跑一遍（`propValueIssue` 纯校验）：坏值整单失败、零写入；
 * tx 内的复验只是保险，真抛错时整批回滚（事务的既有语义）。
 */
import {
  CARDINALITY_PROP,
  DOC_MODE_PROP,
  EXCLUSIVE_TO_PROP,
  FORMAT_PROP,
  PROP_KIND_SPECS,
  aliasesOf,
  allChoicesOf,
  assetOf,
  blockTypeOf,
  blocksOfParsed,
  canWriteText,
  canonicalQuerySource,
  takeoverProps,
  cardinalityOf,
  choicesOf,
  declareField,
  declaredFieldIds,
  docModeAvailability,
  docModeOf,
  ensurePageInTx,
  exclusiveTagOf,
  flatten,
  formatOf,
  hasList,
  identityTags,
  inlineRunsOf,
  insertJournalDay,
  isJournalDate,
  isBlankPlaceholder,
  isCurrentPropKind,
  childSlotOf,
  isDeleted,
  liveChildren,
  isJournal,
  isPropDefBlock,
  isQueryBlock,
  journalDate,
  journalId,
  listsOf,
  mkPropDef,
  mkQueryBlock,
  newChoiceId,
  normalizeAlias,
  parseMarkdown,
  patchChoice,
  plainText,
  propKindOf,
  propLabel,
  readBlockBacklinks,
  readBlockTree,
  renderMarkdown,
  renderReadBacklinksText,
  renderReadText,
  setBlockType,
  setChoices,
  tagIdsOf,
  todayISO,
  writeBlockContent,
  type Block,
  type BlockRef,
  type NameRef,
  type QueryNode,
  type QuerySpec,
  type SqlQuerySpec,
  type ReadIncomplete,
  type ReadLimits,
  type ReadNode,
  type ReadTruncated,
  type Run,
} from '../../core/index.ts'
import { isSqlQuerySpec } from '../../core/query/sql.ts'
import { ensureTagInTx } from '../../core/kb/ensure-tag.ts'
import { ensureTodoCheckInTx, todoCheckTrashed } from '../../core/kb/ensure-todo-check.ts'
import { parsedHasChecklist } from '../../core/markdown/parsed.ts'
import type { KbClient, Tx } from '../../core/kb/types.ts'
import { AliasClaimError, AliasUncheckedError, UnloadedAliasError } from '../../core/kb/unsupported.ts'
import type { App } from '../../core/infra/ports.ts'
import type {
  ApiBacklinksResult,
  ApiBlockSummary,
  ApiCommandReply,
  ApiCreatePageResult,
  ApiCreateQueryResult,
  ApiDeclaredField,
  ApiDeleteResult,
  ApiEnsureJournalResult,
  ApiEnsurePropertyResult,
  ApiFindResult,
  ApiGetBlockResult,
  ApiInsertResult,
  ApiMoveBlockResult,
  ApiProposeRunResult,
  ApiEnsureTagResult,
  ApiAddChoiceResult,
  ApiRenamePropertyResult,
  ApiUpdateResult,
  ApiMarkdownAsset,
  ApiRenderMarkdownResult,
  ApiReadAssetResult,
} from '../../core/api/types.ts'
import { API_ASSET_BYTES_MAX } from '../../core/api/contract.ts'
import { parseApiContent } from '../../core/api/runs.ts'
import { bytesToBase64 } from '../../core/infra/base64.ts'
import { extOf, isAssetHash, isImageMime } from '../../core/infra/assets.ts'
import { propValueIssue } from './props.ts'
import type { TxRun } from './types.ts'

export interface ApiDeps {
  kb: KbClient
  /**
   * API 命令的事务入口：装配层按来源分派——外部调用走机器写（不进撤销栈、不触发自动化），
   * 应用内 CLI Agent 的一轮并进该轮的撤销袋（结束后一条条目）。
   */
  run: TxRun
  /** 提案收口（装配层 `createRunProposalInbox`）：建 pending 并交给用户审阅，库零写入。 */
  proposeRun: (automationId: string, targetIds: readonly string[]) => ApiCommandReply<ApiProposeRunResult>
  /** 资产元信息（render-markdown 给 assets 补 mime/ext）；没有资产库的宿主可以不给 */
  assetMeta?: (hash: string) => { mime: string; size: number } | undefined
  /** 按 hash 读资产字节（read-asset）；渲染侧宿主可以不给 */
  readAsset?: (hash: string) => Uint8Array | null
}

/** 机器命令的预期失败：带稳定错误码，handler 边界把它折成回执而不是抛给命令层。 */
export class ApiCommandError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const badArgs = (message: string): ApiCommandError => new ApiCommandError('bad-args', message)
const notFound = (message: string): ApiCommandError => new ApiCommandError('not-found', message)

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `BlockRef` 解析：恰一显式键；裸字符串有三种读法，拒。 */
function parseBlockRef(v: unknown, where: string): BlockRef {
  if (!isRecord(v)) throw badArgs(`${where} must be a BlockRef object ({id} | {alias} | {date})`)
  const keys = Object.keys(v)
  const present = (['id', 'alias', 'date'] as const).filter((k) => keys.includes(k))
  if (keys.some((k) => k !== 'id' && k !== 'alias' && k !== 'date')) {
    throw badArgs(`${where} has unknown keys: ${keys.join(', ')}`)
  }
  if (present.length !== 1) throw badArgs(`${where} must carry exactly one of id/alias/date`)
  const k = present[0]!
  const val = v[k]
  if (typeof val !== 'string' || val.trim() === '') throw badArgs(`${where}.${k} must be a non-empty string`)
  if (k === 'date' && !isJournalDate(val)) throw badArgs(`${where}.date must be YYYY-MM-DD`)
  return { [k]: val } as BlockRef
}

/** `NameRef` 解析：裸字符串读作 `{name}`（这一位没有第二种合法读法）。 */
function parseNameRef(v: unknown, where: string): NameRef {
  if (typeof v === 'string') {
    if (v.trim() === '') throw badArgs(`${where} must not be empty`)
    return { name: v }
  }
  if (!isRecord(v)) throw badArgs(`${where} must be a NameRef ({id} | {name})`)
  const keys = Object.keys(v)
  if (keys.some((k) => k !== 'id' && k !== 'name')) throw badArgs(`${where} has unknown keys: ${keys.join(', ')}`)
  const present = (['id', 'name'] as const).filter((k) => keys.includes(k))
  if (present.length !== 1) throw badArgs(`${where} must carry exactly one of id/name`)
  const k = present[0]!
  const val = v[k]
  if (typeof val !== 'string' || val.trim() === '') throw badArgs(`${where}.${k} must be a non-empty string`)
  return { [k]: val } as NameRef
}

const nameRefLabel = (r: NameRef): string => ('name' in r ? r.name : r.id)

/** `core.api/propose-run` 的入参：显式规则 id ＋显式目标块 id 列表（去重归判据层）。 */
function parseProposeRunArgs(args: Record<string, unknown>): { automationId: string; targetIds: string[] } {
  if (typeof args.automationId !== 'string' || args.automationId.trim() === '') {
    throw badArgs('automationId must be a non-empty string')
  }
  if (!Array.isArray(args.targetIds)) throw badArgs('targetIds must be an array of block ids')
  const targetIds: string[] = []
  for (const id of args.targetIds) {
    if (typeof id !== 'string' || id.trim() === '') throw badArgs('targetIds must contain non-empty strings')
    targetIds.push(id)
  }
  return { automationId: args.automationId, targetIds }
}

export function apiCommands(
  d: ApiDeps,
): Pick<
  App,
  | 'apiInsertMarkdown'
  | 'apiFindBlocks'
  | 'apiEnsureProperty'
  | 'apiProposeRun'
  | 'apiGetBlock'
  | 'apiUpdateBlock'
  | 'apiDeleteBlock'
  | 'apiCreatePage'
  | 'apiEnsureJournal'
  | 'apiCreateQuery'
  | 'apiMoveBlock'
  | 'apiEnsureTag'
  | 'apiAddChoice'
  | 'apiRenameProperty'
  | 'apiRenderMarkdown'
  | 'apiReadAsset'
> {
  const kb = d.kb

  /* ---------------------------------------------------------- resolver：读模式 */

  const resolveBlockRead = (ref: BlockRef): Block | undefined => {
    if ('id' in ref) return kb.get(ref.id)
    if ('alias' in ref) return kb.resolveAlias(ref.alias)
    const day = kb.journalDay(ref.date)
    // `journalDay` 对回收站里的天也会返回块（供恢复/诊断）；API 读面按可见树口径把它当不存在
    return day && !isDeleted(day) ? day : undefined
  }

  const resolveTagRead = (ref: NameRef): string | undefined => {
    if ('id' in ref) {
      const b = kb.get(ref.id)
      return b && hasList(b, 'tag') ? b.id : undefined
    }
    return kb.findTag(ref.name)?.id
  }

  const describeDef = (def: Block): string => {
    const owner = exclusiveTagOf(def)
    const ownerBlock = owner === undefined ? undefined : kb.get(owner)
    const ownerName = owner === undefined ? undefined : ownerBlock ? aliasesOf(ownerBlock)[0] ?? owner : owner
    return `${propLabel(def)} [id=${def.id}, kind=${propKindOf(def)}${ownerName !== undefined ? `, tag=${ownerName}` : ''}]`
  }

  const availablePropsHint = (tagIds: readonly string[]): string => {
    const relevant = kb.propDefs().filter((def) => {
      if (isDeleted(def)) return false
      const owner = exclusiveTagOf(def)
      return owner === undefined || tagIds.includes(owner)
    })
    const shown = relevant.slice(0, 20).map(describeDef)
    const more = relevant.length > shown.length ? ` (+${relevant.length - shown.length} more)` : ''
    return shown.length > 0 ? `; available properties: ${shown.join(', ')}${more}` : '; no available properties'
  }

  /**
   * 属性定义按名（或 id）解析：专属定义只在本次标签命中其 owner 时优先，
   * 其余只认全局；同名多个全局 ＝ 多义（报错，不猜先序第一个）。
   */
  const resolveDef = (key: string, tagIds: readonly string[] = []): Block | undefined => {
    const byId = kb.get(key)
    if (byId && isPropDefBlock(byId)) return byId
    const cands = kb.propDefs().filter((x) => propLabel(x) === key)
    if (cands.length === 0) return undefined
    if (tagIds.length > 0) {
      const excl = cands.filter((x) => {
        const owner = exclusiveTagOf(x)
        return owner !== undefined && tagIds.includes(owner)
      })
      if (excl.length === 1) return excl[0]
      if (excl.length > 1) {
        throw new ApiCommandError(
          'ambiguous',
          `ambiguous property: ${key} (${excl.length} exclusive definitions): ${excl.map(describeDef).join('; ')}; pass the property id to disambiguate`,
        )
      }
    }
    const glob = cands.filter((x) => exclusiveTagOf(x) === undefined)
    if (glob.length === 1) return glob[0]
    if (glob.length > 1) {
      throw new ApiCommandError(
        'ambiguous',
        `ambiguous property: ${key} (${glob.length} definitions): ${glob.map(describeDef).join('; ')}; pass the property id to disambiguate`,
      )
    }
    return undefined
  }

  /** 选项按名/id 读解析（活选项优先；按 id 连墓碑也能命中——存量值仍指向它）。 */
  const resolveChoiceRead = (def: Block, ref: NameRef): string | undefined => {
    if ('id' in ref) return allChoicesOf(def).some((c) => c.id === ref.id) ? ref.id : undefined
    return choicesOf(def).find((c) => c.label.trim() === ref.name.trim())?.id
  }

  /* ---------------------------------------------------------- resolver：create 模式（事务内） */

  /** 日记块的事务内物化：与日记命令同一物化路径（活着复用／软删复活／不存在新建）。 */
  const ensureJournalInTx = (date: string, tx: Tx): { block: Block; created: boolean } => {
    const id = journalId(date)
    const live = kb.get(id)
    if (live) return { block: live, created: false }
    const rec = kb.journalRecord(date)
    if (rec) {
      if (rec.deleted && kb.isLoaded(id)) {
        tx.restore(id)
        const restored = kb.get(id)
        if (restored) return { block: restored, created: false }
      }
      throw new ApiCommandError('not-loaded', `journal block exists but is not loaded: ${date}`)
    }
    return { block: insertJournalDay(tx, kb.roots(), date), created: true }
  }

  const resolveBlockCreate = (ref: BlockRef, tx: Tx): { block: Block; created: boolean } => {
    if ('id' in ref) {
      const b = kb.get(ref.id)
      if (!b) throw notFound(`block not found: ${ref.id}`)
      return { block: b, created: false }
    }
    if ('alias' in ref) {
      const existed = kb.resolveAlias(ref.alias) !== undefined
      const b = ensurePageInTx(kb, ref.alias, tx)
      if (!b) throw badArgs(`alias must not be empty: ${ref.alias}`)
      return { block: b, created: !existed }
    }
    return ensureJournalInTx(ref.date, tx)
  }

  const resolveTagCreate = (ref: NameRef, tx: Tx): { id: string; createdName?: string } => {
    if ('id' in ref) {
      const b = kb.get(ref.id)
      if (!b || !hasList(b, 'tag')) throw notFound(`tag block not found: ${ref.id}`)
      return { id: b.id }
    }
    const pre = kb.findTag(ref.name) ?? kb.resolveAlias(ref.name)
    const b = ensureTagInTx(kb, ref.name, tx)
    if (!b) throw badArgs(`tag name must not be empty: ${ref.name}`)
    return { id: b.id, ...(pre ? {} : { createdName: ref.name.trim() }) }
  }

  /**
   * 选项 create 解析：同名活选项复用、墓碑同名复活（与 `create-choice-and-set` 同一口径）；
   * 真没有才建——新建 id 可由开 tx 前的计划预先给定（校验阶段已定形状）。
   */
  const resolveChoiceCreate = (
    def: Block,
    ref: NameRef,
    tx: Tx,
    planned: ReadonlyMap<string, string>,
    createdChoices: { prop: string; label: string }[],
  ): string => {
    if ('id' in ref) {
      const found = allChoicesOf(def).find((c) => c.id === ref.id)
      if (!found) throw notFound(`choice not found in property ${propLabel(def)}: ${ref.id}`)
      if (found.deleted === true) {
        tx.patch(def.id, (x) =>
          setChoices(x, patchChoice(allChoicesOf(x), found.id, (c) => {
            const r = { ...c }
            delete r.deleted
            return r
          })),
        )
      }
      return found.id
    }
    const name = ref.name.trim()
    const found = allChoicesOf(def).find((c) => c.label.trim() === name)
    if (found) {
      if (found.deleted === true) {
        tx.patch(def.id, (x) =>
          setChoices(x, patchChoice(allChoicesOf(x), found.id, (c) => {
            const r = { ...c }
            delete r.deleted
            return r
          })),
        )
      }
      return found.id
    }
    const id = planned.get(`${def.id}\n${name}`) ?? newChoiceId()
    tx.patch(def.id, (x) => setChoices(x, [...allChoicesOf(x), { id, label: name }]))
    createdChoices.push({ prop: propLabel(def), label: name })
    return id
  }

  /* ---------------------------------------------------------- insert-markdown */

  const PLACEHOLDER_ID = '00000000000000000000000000000000'

  const insert = (args: Record<string, unknown>): ApiInsertResult => {
    const markdown = args.markdown
    if (typeof markdown !== 'string' || markdown.trim() === '') throw badArgs('markdown is required')
    if (args.parent === undefined) throw badArgs('parent is required')
    const parentRef = parseBlockRef(args.parent, 'parent')
    // 缺省 outline：机器写入没有窗口呈现可跟，落可嵌套的大纲块；要保 Markdown 段落样式显式传 document
    let paragraphStyle: 'preserve' | 'outline' = 'outline'
    if (args.mode !== undefined) {
      if (args.mode !== 'outline' && args.mode !== 'document') throw badArgs("mode must be 'outline' or 'document'")
      paragraphStyle = args.mode === 'outline' ? 'outline' : 'preserve'
    }
    let docMode = false
    if (args.docMode !== undefined) {
      if (typeof args.docMode !== 'boolean') throw badArgs('docMode must be a boolean')
      docMode = args.docMode
    }
    let index: number | undefined
    if (args.index !== undefined) {
      if (typeof args.index !== 'number' || !Number.isFinite(args.index) || args.index < 0) {
        throw badArgs('index must be a non-negative number')
      }
      index = Math.trunc(args.index)
    }
    let tagRefs: NameRef[] = []
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags)) throw badArgs('tags must be an array')
      tagRefs = args.tags.map((t, i) => parseNameRef(t, `tags[${i}]`))
    }
    let propsRaw: Record<string, unknown> = {}
    if (args.props !== undefined) {
      if (!isRecord(args.props)) throw badArgs('props must be an object')
      propsRaw = args.props
    }
    const parsed = parseMarkdown(markdown)
    if (parsed.blocks.length === 0) throw badArgs('markdown produced no blocks')

    // 标签先读解析一遍只为专属定义优先级（要建的标签此时还没有 id，也不可能有专属定义指向它）
    const tagIdsRead = tagRefs.map((r) => resolveTagRead(r)).filter((x): x is string => x !== undefined)

    /* 开 tx 前的纯校验：定义解析＋形状/格式（`propValueIssue` 唯一值闸）。
       create 形态先以计划值占位（新选项 id / 待建页占位 id），形状过了才进事务。 */
    const plannedChoices = new Map<string, string>()
    interface PropPlan { def: Block; list: unknown[] }
    const plans: PropPlan[] = []
    for (const [key, raw] of Object.entries(propsRaw)) {
      const def = resolveDef(key, tagIdsRead)
      if (!def) throw notFound(`unknown property: ${key}${availablePropsHint(tagIdsRead)}`)
      const list = Array.isArray(raw) ? raw : [raw]
      if (cardinalityOf(def) === 'one' && list.length > 1) {
        throw new ApiCommandError('invalid-value', `property ${key} accepts a single value`)
      }
      if (list.length === 0) continue
      const kind = propKindOf(def)
      const provisional = list.map((v, i) => {
        if (kind === 'select') {
          const ref = parseNameRef(v, `props.${key}[${i}]`)
          const found = resolveChoiceRead(def, ref)
          if (found) return found
          if ('id' in ref) throw notFound(`choice not found in property ${key}: ${ref.id}`)
          const pk = `${def.id}\n${ref.name.trim()}`
          const planned = plannedChoices.get(pk) ?? newChoiceId()
          plannedChoices.set(pk, planned)
          return planned
        }
        if (kind === 'ref') {
          const ref = parseBlockRef(v, `props.${key}[${i}]`)
          const found = resolveBlockRead(ref)
          if (found) return found.id
          if ('id' in ref) throw notFound(`block not found: ${ref.id}`)
          return PLACEHOLDER_ID
        }
        return v
      })
      const stored = cardinalityOf(def) === 'many' ? provisional : provisional[0]
      const issue = propValueIssue(def, stored)
      if (issue) throw new ApiCommandError('invalid-value', issue)
      plans.push({ def, list })
    }

    const created: ApiInsertResult['created'] = { parentCreated: false, tags: [], choices: [] }
    const hasChecklist = parsedHasChecklist(parsed.blocks)
    const out = d.run((tx) => {
      const parentRes = resolveBlockCreate(parentRef, tx)
      created.parentCreated = parentRes.created
      const parent = parentRes.block

      const tagIds: string[] = []
      for (const ref of tagRefs) {
        const r = resolveTagCreate(ref, tx)
        tagIds.push(r.id)
        if (r.createdName !== undefined && !created.tags.includes(r.createdName)) created.tags.push(r.createdName)
      }

      const storedProps: { propId: string; value: unknown }[] = []
      for (const plan of plans) {
        const kind = propKindOf(plan.def)
        const items = plan.list.map((v, i) => {
          if (kind === 'select') return resolveChoiceCreate(plan.def, parseNameRef(v, `props[${i}]`), tx, plannedChoices, created.choices)
          if (kind === 'ref') return resolveBlockCreate(parseBlockRef(v, `props[${i}]`), tx).block.id
          return v
        })
        const value = cardinalityOf(plan.def) === 'many' ? items : items[0]
        const issue = propValueIssue(plan.def, value)
        if (issue) throw new ApiCommandError('invalid-value', issue)
        storedProps.push({ propId: plan.def.id, value })
      }

      if (hasChecklist) {
        if (todoCheckTrashed(kb.roots())) throw new ApiCommandError('invalid-state', 'checkbox property is in trash')
        ensureTodoCheckInTx(kb.roots(), tx)
      }
      const forest = blocksOfParsed(parsed.blocks, { find: (id) => kb.get(id) }, { paragraphStyle })
      for (const root of forest) {
        if (docMode) {
          const availability = docModeAvailability(root)
          if (!availability.available) {
            throw new ApiCommandError('invalid-value', `cannot enable document mode on root: ${availability.reason}`)
          }
        }
        const props = { ...(root.props ?? {}) }
        if (tagIds.length > 0) props._tags = [...tagIds]
        for (const sp of storedProps) props[sp.propId] = sp.value
        if (docMode) props[DOC_MODE_PROP] = true
        root.props = props
      }

      const countOf = (roots: readonly Block[]): number => flatten({ roots: [...roots] }).length
      const rootIds: string[] = []
      let insertedCount = 0
      // 目标位空块占位且无子树 ⇒ 首根接管（与粘贴同一判据）；journal 的 canWriteText=false 天然不在此列
      const takeover =
        isBlankPlaceholder(parent) &&
        !parent.children.some((c) => !isDeleted(c)) &&
        (index === undefined || index === 0)
      if (takeover) {
        const first = forest[0]!
        tx.patch(parent.id, (b) => {
          setBlockType(b, blockTypeOf(first))
          writeBlockContent(b, first.content)
          const props = { ...(takeoverProps(b, first) ?? {}) }
          if (tagIds.length > 0) props._tags = [...tagIds]
          for (const sp of storedProps) props[sp.propId] = sp.value
          if (docModeOf(first)) props[DOC_MODE_PROP] = true
          if (Object.keys(props).length === 0) delete b.props
          else b.props = props
        })
        rootIds.push(parent.id)
        first.children.forEach((c, i) => tx.insert(c, parent.id, i))
        insertedCount += countOf(first.children)
        const rest = forest.slice(1)
        if (rest.length > 0) {
          const pp = kb.parentOf(parent.id)
          const siblings = pp ? pp.children : kb.roots()
          const at = siblings.findIndex((x) => x.id === parent.id) + 1
          rest.forEach((r, i) => tx.insert(r, pp?.id ?? null, at + i))
          rootIds.push(...rest.map((r) => r.id))
          insertedCount += countOf(rest)
        }
      } else {
        const at = index === undefined ? parent.children.length : childSlotOf(parent, index)
        forest.forEach((r, i) => tx.insert(r, parent.id, at + i))
        rootIds.push(...forest.map((r) => r.id))
        insertedCount += countOf(forest)
      }
      return { rootIds, insertedCount }
    })
    return { ...out.result, unsupported: parsed.unsupported, created }
  }

  /* ---------------------------------------------------------- 摘要与自然值投影 */

  const tagNamesOf = (b: Block): string[] =>
    tagIdsOf(b).map((id) => {
      const t = kb.get(id)
      return t ? (aliasesOf(t)[0] ?? id) : id
    })

  const declaredFieldOf = (def: Block): ApiDeclaredField => {
    const kind = propKindOf(def)
    const format = formatOf(def)
    const exclusiveTo = exclusiveTagOf(def)
    return {
      id: def.id,
      label: propLabel(def),
      schema: {
        kind,
        ...(format !== undefined ? { format } : {}),
        cardinality: cardinalityOf(def),
        ...(exclusiveTo !== undefined ? { exclusiveTo } : {}),
      },
      ...(kind === 'select' ? { choices: choicesOf(def).map((c) => ({ id: c.id, label: c.label })) } : {}),
    }
  }

  const tagFieldsOf = (tagIds: readonly string[]): ApiDeclaredField[] => {
    const out: ApiDeclaredField[] = []
    const seen = new Set<string>()
    for (const tagId of tagIds) {
      const tag = kb.get(tagId)
      if (!tag || isDeleted(tag) || !hasList(tag, 'tag')) continue
      for (const id of declaredFieldIds(tag)) {
        if (seen.has(id)) continue
        const def = kb.get(id)
        if (!def || isDeleted(def) || !isPropDefBlock(def)) continue
        seen.add(id)
        out.push(declaredFieldOf(def))
      }
    }
    return out
  }

  const summaryOfBlock = (b: Block): ApiBlockSummary | undefined => {
    const node = readBlockTree(kb, [b.id], { maxDepth: 0 }).value[0]
    return node ? summaryOfNode(node, false) : undefined
  }

  const summaryOfNode = (node: ReadNode, includeChildren: boolean): ApiBlockSummary | undefined => {
    const b = kb.get(node.view.id)
    if (!b) return undefined
    const aliases = aliasesOf(b)
    const tagIds = tagIdsOf(b)
    const props: Record<string, unknown> = {}
    for (const field of node.view.fields) {
      if (!field.filled || field.value === undefined) continue
      const key = field.label !== '' && !(field.label in props) ? field.label : field.propId
      props[key] = field.value
    }
    const summary: ApiBlockSummary = {
      id: b.id,
      parentId: kb.parentOf(b.id)?.id ?? null,
      alias: aliases[0] ?? null,
      aliases,
      text: node.view.text,
      // 预算裁到 text 的块不给 content：要么完整、要么不给（截断由 truncated 说明）
      ...(node.textOmitted === undefined ? { content: structuredClone(b.content) } : {}),
      type: node.view.type,
      identities: node.view.identities,
      tags: node.view.tags.map((tag) => tag.name),
      tagIds,
      props,
      fields: node.view.fields,
    }
    if (docModeOf(b)) summary.docMode = true
    const asset = assetOf(b)
    if (asset !== '') summary.asset = asset
    if (node.view.date !== undefined) summary.date = node.view.date
    if (isPropDefBlock(b)) {
      const format = formatOf(b)
      const exclusiveTo = exclusiveTagOf(b)
      summary.schema = {
        kind: propKindOf(b),
        ...(format !== undefined ? { format } : {}),
        cardinality: cardinalityOf(b),
        ...(exclusiveTo !== undefined ? { exclusiveTo } : {}),
      }
      summary.choices = choicesOf(b).map((c) => ({ id: c.id, label: c.label }))
    }
    if (hasList(b, 'tag')) {
      summary.declaredFields = declaredFieldIds(b).flatMap((id) => {
        const def = kb.get(id)
        if (!def || isDeleted(def) || !isPropDefBlock(def)) return []
        return [declaredFieldOf(def)]
      })
    }
    if (tagIds.length > 0) summary.tagFields = tagFieldsOf(tagIds)
    if (isQueryBlock(b)) {
      const spec = b.props?._query
      if (spec !== undefined) summary.query = spec
    }
    if (includeChildren && node.childrenExpanded === true) {
      summary.childrenCount = node.childrenCount
      summary.children = node.children.flatMap((child) => {
        const childSummary = summaryOfNode(child, includeChildren)
        return childSummary ? [childSummary] : []
      })
      if ((node.omittedChildren ?? 0) > 0) summary.childrenTruncated = true
    } else if (includeChildren && (node.omittedChildren ?? 0) > 0) {
      summary.childrenTruncated = true
    }
    if (node.incomplete) summary.incomplete = node.incomplete
    if (node.textOmitted !== undefined) summary.truncated = { reason: 'chars', omitted: node.textOmitted }
    return summary
  }

  const readLimitsOf = (
    includeChildren: boolean,
    depth: number,
    budget: {
      maxNodes?: number
      maxChildren?: number
      maxChars?: number
      maxValues?: number
      maxDepth?: number
    },
  ): ReadLimits => {
    const expanded = includeChildren && depth > 0
    return {
      maxDepth: expanded ? (budget.maxDepth ?? depth) : 0,
      ...(expanded ? { maxNodes: budget.maxNodes ?? 500, maxChildren: budget.maxChildren ?? 100 } : {}),
      ...(budget.maxChars !== undefined ? { maxChars: budget.maxChars } : {}),
      ...(budget.maxValues !== undefined ? { maxValues: budget.maxValues } : {}),
    }
  }

  const backlinksOf = (
    targetId: string,
    budget: { maxNodes?: number; maxValues?: number; maxChars?: number },
  ): { value: ApiBacklinksResult; truncated?: ReadTruncated; incomplete?: ReadIncomplete; text: string } => {
    const read = readBlockBacklinks(kb, targetId, {
      maxEntries: budget.maxNodes ?? 100,
      ...(budget.maxValues !== undefined ? { maxValues: budget.maxValues } : {}),
      ...(budget.maxChars !== undefined ? { maxChars: budget.maxChars } : {}),
    })
    const entries = read.value?.entries.map((entry) => ({
      blockId: entry.view.id,
      rootId: entry.rootId,
      path: entry.path,
      text: entry.view.text,
      tags: entry.view.tags.map((tag) => tag.name),
      fields: entry.view.fields,
      count: entry.count,
    })) ?? []
    return {
      value: { targetId, total: read.value?.total ?? 0, entries },
      ...(read.truncated ? { truncated: read.truncated } : {}),
      ...(read.incomplete ? { incomplete: read.incomplete } : {}),
      text: renderReadBacklinksText(read, { meta: true }),
    }
  }

  /* ---------------------------------------------------------- find-blocks */

  const find = (args: Record<string, unknown>): ApiFindResult => {
    const warnings: string[] = []
    let impossible = false
    const conditions: QueryNode[] = []

    let tagRefs: NameRef[] = []
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags)) throw badArgs('tags must be an array')
      tagRefs = args.tags.map((t, i) => parseNameRef(t, `tags[${i}]`))
    }
    const tagIds: string[] = []
    for (const ref of tagRefs) {
      const id = resolveTagRead(ref)
      if (id === undefined) {
        warnings.push(`unknown tag: ${nameRefLabel(ref)}`)
        impossible = true
      } else {
        tagIds.push(id)
        conditions.push({ tag: id })
      }
    }

    if (args.props !== undefined) {
      if (!isRecord(args.props)) throw badArgs('props must be an object')
      for (const [key, raw] of Object.entries(args.props)) {
        let def: Block | undefined
        try {
          def = resolveDef(key, tagIds)
        } catch (e) {
          if (e instanceof ApiCommandError) {
            warnings.push(e.message)
            impossible = true
            continue
          }
          throw e
        }
        if (!def) {
          warnings.push(`unknown property: ${key}`)
          impossible = true
          continue
        }
        const list = Array.isArray(raw) ? raw : [raw]
        if (list.length === 0) throw badArgs(`props.${key} must not be empty`)
        if (cardinalityOf(def) === 'one' && list.length > 1) {
          throw badArgs(`property ${key} accepts a single value`)
        }
        const kind = propKindOf(def)
        const items: unknown[] = []
        let failed = false
        for (let i = 0; i < list.length; i++) {
          const v = list[i]
          if (kind === 'select') {
            const ref = parseNameRef(v, `props.${key}[${i}]`)
            const id = resolveChoiceRead(def, ref)
            if (id === undefined) { warnings.push(`unknown choice for ${key}: ${nameRefLabel(ref)}`); failed = true }
            else items.push(id)
          } else if (kind === 'ref') {
            const b = resolveBlockRead(parseBlockRef(v, `props.${key}[${i}]`))
            if (!b) { warnings.push(`unknown block for ${key}`); failed = true }
            else items.push(b.id)
          } else {
            items.push(v)
          }
        }
        if (failed) { impossible = true; continue }
        if (cardinalityOf(def) === 'many' && items.length > 1) {
          conditions.push({ any: items.map((v) => ({ prop: { id: def.id, eq: v } })) })
        } else {
          conditions.push({ prop: { id: def.id, eq: items[0] } })
        }
      }
    }

    if (args.textContains !== undefined) {
      if (typeof args.textContains !== 'string' || args.textContains === '') {
        throw badArgs('textContains must be a non-empty string')
      }
      conditions.push({ text: args.textContains })
    }

    if (args.block !== undefined) {
      const ref = parseBlockRef(args.block, 'block')
      const b = resolveBlockRead(ref)
      if (!b) {
        warnings.push('unknown block')
        impossible = true
      } else {
        conditions.push({ is: b.id })
      }
    }

    const KIND_ROLE: Record<string, 'page' | 'tag' | 'journal' | 'schema' | 'query' | 'automation' | 'note'> = {
      page: 'page',
      tag: 'tag',
      journal: 'journal',
      property: 'schema',
      query: 'query',
      automation: 'automation',
      note: 'note',
    }
    if (args.kind !== undefined) {
      if (typeof args.kind !== 'string' || !Object.prototype.hasOwnProperty.call(KIND_ROLE, args.kind)) {
        throw badArgs("kind must be 'page', 'tag', 'journal', 'property', 'query', 'automation' or 'note'")
      }
      conditions.push({ role: KIND_ROLE[args.kind]! })
    }

    let parentId: string | undefined
    if (args.parent !== undefined) {
      const ref = parseBlockRef(args.parent, 'parent')
      const b = resolveBlockRead(ref)
      if (!b) {
        warnings.push('unknown parent')
        impossible = true
      } else {
        parentId = b.id
        conditions.push({ up: { is: b.id } })
      }
    }

    if (impossible) return { exists: false, total: 0, matches: [], warnings, truncated: false }
    if (conditions.length === 0) throw badArgs('find-blocks requires at least one condition')

    let limit = 20
    if (args.limit !== undefined) {
      if (typeof args.limit !== 'number' || !Number.isFinite(args.limit)) throw badArgs('limit must be a number')
      limit = Math.min(100, Math.max(1, Math.trunc(args.limit)))
    }

    const where: QueryNode = conditions.length === 1 ? conditions[0]! : { all: conditions }
    const rawHits = kb.query({ where }, { today: todayISO() })
    // `parent` 问的是**直接子块**：`up` 原子只能表达「在祖先链里」，所以在求值后按直接父收窄
    // （`total` 也按收窄后的总数报，否则调用方按 total 对账会对不上）。
    const hits = parentId === undefined ? rawHits : rawHits.filter((h) => (kb.parentOf(h.blockId)?.id ?? null) === parentId)
    const matches = hits.slice(0, limit).map((h) => {
      const b = kb.get(h.blockId)
      const props: Record<string, unknown> = {}
      if (b?.props) {
        for (const [k, v] of Object.entries(b.props)) {
          if (!k.startsWith('_')) props[k] = v
        }
      }
      return {
        blockId: h.blockId,
        parentId: kb.parentOf(h.blockId)?.id ?? null,
        text: b ? plainText(b.content) : '',
        props,
        aliases: b ? aliasesOf(b) : [],
        tags: b ? tagNamesOf(b) : [],
        type: b ? blockTypeOf(b) : '',
        identities: b ? identityTags(b) : [],
      }
    })
    return { exists: hits.length > 0, total: hits.length, matches, warnings, truncated: hits.length > matches.length }
  }

  /* ---------------------------------------------------------- render-markdown / read-asset */

  const renderMarkdownOf = (args: Record<string, unknown>): ApiRenderMarkdownResult => {
    if (args.block === undefined) throw badArgs('block is required')
    const root = resolveBlockRead(parseBlockRef(args.block, 'block'))
    if (!root) throw notFound('block not found')
    let format: 'markdown-document' | 'markdown-outline' = 'markdown-document'
    if (args.format !== undefined) {
      if (args.format !== 'markdown-document' && args.format !== 'markdown-outline') {
        throw badArgs("format must be 'markdown-document' or 'markdown-outline'")
      }
      format = args.format
    }
    let textMode: 'literal' | 'raw' = 'literal'
    if (args.textMode !== undefined) {
      if (args.textMode !== 'literal' && args.textMode !== 'raw') {
        throw badArgs("textMode must be 'literal' or 'raw'")
      }
      textMode = args.textMode
    }
    let omitRootTitle = false
    if (args.omitRootTitle !== undefined) {
      if (typeof args.omitRootTitle !== 'boolean') throw badArgs('omitRootTitle must be a boolean')
      omitRootTitle = args.omitRootTitle
    }
    let maxChars: number | undefined
    const limits: { maxNodes?: number; maxChildren?: number; maxDepth?: number } = {}
    if (args.budget !== undefined) {
      if (!isRecord(args.budget)) throw badArgs('budget must be an object')
      for (const key of Object.keys(args.budget)) {
        if (!['maxNodes', 'maxChildren', 'maxChars', 'maxDepth'].includes(key)) throw badArgs(`budget has unknown key: ${key}`)
      }
      const raw = args.budget as Record<string, unknown>
      const int = (key: 'maxNodes' | 'maxChildren' | 'maxChars' | 'maxDepth', min: number, max: number): number | undefined => {
        const v = raw[key]
        if (v === undefined) return undefined
        if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
          throw badArgs(`budget.${key} must be an integer between ${min} and ${max}`)
        }
        return v
      }
      const maxNodes = int('maxNodes', 1, 20000)
      const maxChildren = int('maxChildren', 0, 2000)
      const maxDepth = int('maxDepth', 0, 32)
      maxChars = int('maxChars', 1, 2000000)
      if (maxNodes !== undefined) limits.maxNodes = maxNodes
      if (maxChildren !== undefined) limits.maxChildren = maxChildren
      if (maxDepth !== undefined) limits.maxDepth = maxDepth
    }
    const assets: ApiMarkdownAsset[] = []
    const seen = new Set<string>()
    let readInfo: { truncated?: ReadTruncated; incomplete?: ReadIncomplete } = {}
    let markdown = renderMarkdown(format, root, {
      find: (id) => kb.get(id),
      omitRootTitle,
      textMode,
      ...(Object.keys(limits).length > 0 ? { limits } : {}),
      ...(kb.partial && kb.childrenKnown ? { childrenKnown: (id: string) => kb.childrenKnown!(id) } : {}),
      onRead: (info) => {
        readInfo = info
      },
      assetPath: (hash) => {
        const meta = d.assetMeta?.(hash)
        if (isAssetHash(hash) && !seen.has(hash)) {
          seen.add(hash)
          const mime = meta?.mime ?? 'application/octet-stream'
          assets.push({ hash, mime, ext: extOf(mime) })
        }
        return { url: `qua-asset://${hash}`, image: meta ? isImageMime(meta.mime) : true }
      },
    })
    let truncated = readInfo.truncated
    if (maxChars !== undefined && markdown.length > maxChars) {
      const omitted = markdown.length - maxChars
      markdown = markdown.slice(0, maxChars)
      truncated = { reason: readInfo.truncated?.reason ?? 'chars', omitted: (readInfo.truncated?.omitted ?? 0) + omitted }
    }
    return {
      markdown,
      assets,
      ...(truncated ? { truncated } : {}),
      ...(readInfo.incomplete ? { incomplete: readInfo.incomplete } : {}),
    }
  }

  const readAssetOf = (args: Record<string, unknown>): ApiReadAssetResult => {
    if (typeof args.hash !== 'string' || !isAssetHash(args.hash)) throw badArgs('hash must be a 64-character lowercase hex asset hash')
    const hash = args.hash
    if (!d.readAsset) throw new ApiCommandError('unsupported', 'asset read is not available in this host')
    const bytes = d.readAsset(hash)
    if (!bytes) throw new ApiCommandError('asset-missing', `asset bytes not found: ${hash}`)
    if (bytes.byteLength > API_ASSET_BYTES_MAX) {
      throw new ApiCommandError('asset-too-large', `asset is too large to read (max ${API_ASSET_BYTES_MAX} bytes): ${hash}`)
    }
    const meta = d.assetMeta?.(hash)
    const mime = meta?.mime ?? 'application/octet-stream'
    return { hash, mime, ext: extOf(mime), size: bytes.byteLength, base64: bytesToBase64(bytes) }
  }

  /* ---------------------------------------------------------- get-block */

  const getBlock = (args: Record<string, unknown>): ApiGetBlockResult => {
    const hasBlock = args.block !== undefined
    const hasBlocks = args.blocks !== undefined
    if (!hasBlock && !hasBlocks) throw badArgs('block or blocks is required')
    if (hasBlock && hasBlocks) throw badArgs('pass either block or blocks, not both')
    let includeChildren = false
    if (args.includeChildren !== undefined) {
      if (typeof args.includeChildren !== 'boolean') throw badArgs('includeChildren must be a boolean')
      includeChildren = args.includeChildren
    }
    let depth = 1
    if (args.depth !== undefined) {
      if (typeof args.depth !== 'number' || !Number.isInteger(args.depth) || args.depth < 0 || args.depth > 5) {
        throw badArgs('depth must be an integer between 0 and 5')
      }
      depth = args.depth
    }
    let includeBacklinks = false
    if (args.includeBacklinks !== undefined) {
      if (typeof args.includeBacklinks !== 'boolean') throw badArgs('includeBacklinks must be a boolean')
      includeBacklinks = args.includeBacklinks
    }
    let format: 'json' | 'text' = 'json'
    if (args.format !== undefined) {
      if (args.format !== 'json' && args.format !== 'text') throw badArgs("format must be 'json' or 'text'")
      format = args.format
    }
    const budget: { maxNodes?: number; maxChildren?: number; maxChars?: number; maxValues?: number; maxDepth?: number } = {}
    if (args.budget !== undefined) {
      if (!isRecord(args.budget)) throw badArgs('budget must be an object')
      for (const key of Object.keys(args.budget)) {
        if (!['maxNodes', 'maxChildren', 'maxChars', 'maxValues', 'maxDepth'].includes(key)) {
          throw badArgs(`budget has unknown key: ${key}`)
        }
      }
      const readInt = (key: 'maxNodes' | 'maxChildren' | 'maxChars' | 'maxValues' | 'maxDepth', min: number, max: number): void => {
        const raw = args.budget as Record<string, unknown>
        if (raw[key] === undefined) return
        const value = raw[key]
        if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
          throw badArgs(`budget.${key} must be an integer between ${min} and ${max}`)
        }
        budget[key] = value as number
      }
      readInt('maxNodes', 1, 5000)
      readInt('maxChildren', 0, 1000)
      readInt('maxChars', 1, 200000)
      readInt('maxValues', 0, 500)
      readInt('maxDepth', 0, 5)
    }
    let tagRefs: NameRef[] | undefined
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags)) throw badArgs('tags must be an array of NameRef')
      if (args.tags.length > 20) throw badArgs('tags accepts at most 20 references')
      tagRefs = args.tags.map((r, i) => parseNameRef(r, `tags[${i}]`))
    }
    const limits = readLimitsOf(includeChildren, depth, budget)
    const readTags = (refs: readonly NameRef[] | undefined): { tagBlocks?: ApiBlockSummary[]; warnings: string[] } => {
      if (refs === undefined) return { warnings: [] }
      const tagBlocks: ApiBlockSummary[] = []
      const warnings: string[] = []
      for (const ref of refs) {
        const tagId = resolveTagRead(ref)
        const tag = tagId === undefined ? undefined : kb.get(tagId)
        if (!tag || isDeleted(tag)) {
          warnings.push(`unknown tag: ${nameRefLabel(ref)}`)
          continue
        }
        const summary = summaryOfBlock(tag)
        if (summary) tagBlocks.push(summary)
      }
      return { tagBlocks, warnings }
    }
    const readOne = (ref: BlockRef): ApiGetBlockResult => {
      const b = resolveBlockRead(ref)
      if (!b) return { exists: false, warnings: ['unknown block'] }
      const read = readBlockTree(kb, [b.id], limits)
      const node = read.value[0]
      if (!node) {
        return {
          exists: false,
          warnings: ['unknown block'],
          ...(read.truncated ? { truncated: read.truncated } : {}),
          ...(read.incomplete ? { incomplete: read.incomplete } : {}),
        }
      }
      const summary = summaryOfNode(node, includeChildren)
      const result: ApiGetBlockResult = {
        exists: true,
        ...(format === 'json' && summary ? { block: summary } : {}),
        warnings: [],
        ...(read.truncated ? { truncated: read.truncated } : {}),
        ...(read.incomplete ? { incomplete: read.incomplete } : {}),
      }
      let backlinksText = ''
      if (includeBacklinks) {
        const backlinks = backlinksOf(b.id, budget)
        result.backlinks = backlinks.value
        if (backlinks.truncated && !result.truncated) result.truncated = backlinks.truncated
        if (backlinks.incomplete && !result.incomplete) result.incomplete = backlinks.incomplete
        backlinksText = backlinks.text
      }
      if (format === 'text') {
        result.text = [renderReadText(read.value, { meta: true }), backlinksText].filter((part) => part !== '').join('\n\n')
      }
      return result
    }
    if (hasBlock) {
      const single = readOne(parseBlockRef(args.block, 'block'))
      const tags = readTags(tagRefs)
      return {
        ...single,
        ...(tags.tagBlocks !== undefined ? { tagBlocks: tags.tagBlocks } : {}),
        warnings: [...single.warnings, ...tags.warnings],
      }
    }
    if (!Array.isArray(args.blocks)) throw badArgs('blocks must be an array of BlockRef')
    if (args.blocks.length === 0) throw badArgs('blocks must not be empty')
    if (args.blocks.length > 50) throw badArgs('blocks accepts at most 50 references')
    const refs = args.blocks.map((r, i) => parseBlockRef(r, `blocks[${i}]`))
    const results = refs.map((r) => readOne(r))
    const tags = readTags(tagRefs)
    return {
      exists: results.some((r) => r.exists),
      results,
      ...(tags.tagBlocks !== undefined ? { tagBlocks: tags.tagBlocks } : {}),
      warnings: tags.warnings,
    }
  }

  /* ---------------------------------------------------------- update-block */

  const parseInlineText = (text: string): Run[] => {
    if (text === '') return []
    if (/[\r\n]/.test(text)) throw badArgs('text must be a single line/paragraph')
    const parsed = parseMarkdown(text)
    if (parsed.blocks.length !== 1) throw badArgs('text must be a single line/paragraph')
    const node = parsed.blocks[0]!
    if (
      node.kind !== undefined ||
      node.children.length > 0 ||
      node.view !== undefined ||
      (node.style !== undefined && node.style !== 'p')
    ) {
      throw badArgs('text must be a single line/paragraph (block constructs are not allowed)')
    }
    return inlineRunsOf(node.inline, { find: (id) => kb.get(id) })
  }

  const parseAliasList = (raw: unknown, target: Block): string[] => {
    if (!Array.isArray(raw)) throw badArgs('aliases must be an array of strings')
    if (isJournal(target)) throw badArgs('journal blocks cannot carry aliases')
    const out: string[] = []
    const seen = new Set<string>()
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i]
      if (typeof v !== 'string') throw badArgs(`aliases[${i}] must be a string`)
      const trimmed = v.trim()
      const norm = normalizeAlias(trimmed)
      if (trimmed === '' || norm === '') throw badArgs(`aliases[${i}] must not be empty`)
      if (seen.has(norm)) throw badArgs(`duplicate alias in aliases: ${trimmed}`)
      seen.add(norm)
      out.push(trimmed)
    }
    if (out.length === 0 && listsOf(target).length > 0) {
      throw badArgs('aliases must not be empty for a page/tag block')
    }
    for (const name of out) {
      const state = kb.aliasClaimState?.(name) ?? kb.aliasState(name)
      if (state.kind === 'unchecked') throw new AliasUncheckedError(name)
      if (state.kind === 'owned' && state.id !== target.id) {
        throw new ApiCommandError('alias-conflict', `alias already in use: ${name}`)
      }
    }
    return out
  }

  const updateBlock = (args: Record<string, unknown>): ApiUpdateResult => {
    if (args.block === undefined) throw badArgs('block is required')
    let validateOnly = false
    if (args.validateOnly !== undefined) {
      if (typeof args.validateOnly !== 'boolean') throw badArgs('validateOnly must be a boolean')
      validateOnly = args.validateOnly
    }
    const ref = parseBlockRef(args.block, 'block')
    const hasText = args.text !== undefined
    const hasContent = args.content !== undefined
    if (hasText && hasContent) throw badArgs('use either text or content, not both')
    const editsTags = args.addTags !== undefined || args.removeTags !== undefined
    if (editsTags && args.tags !== undefined) throw badArgs('use either tags or addTags/removeTags, not both')
    const hasTags = args.tags !== undefined || editsTags
    const hasProps = args.props !== undefined
    const hasAliases = args.aliases !== undefined
    const hasDocMode = args.docMode !== undefined
    if (!hasText && !hasContent && !hasTags && !hasProps && !hasAliases && !hasDocMode) {
      throw badArgs('update-block requires at least one of text/content/tags/addTags/removeTags/props/aliases/docMode')
    }
    let docMode: boolean | undefined
    if (hasDocMode) {
      if (typeof args.docMode !== 'boolean') throw badArgs('docMode must be a boolean')
      docMode = args.docMode
    }
    const target = resolveBlockRead(ref)
    if (!target) throw notFound('block not found')
    if (isPropDefBlock(target)) throw badArgs('property definition blocks cannot be updated via API')
    if (docMode === true && !docModeOf(target)) {
      const availability = docModeAvailability(target)
      if (!availability.available) {
        throw new ApiCommandError('invalid-value', `cannot enable document mode: ${availability.reason}`)
      }
    }

    let textContent: Run[] | undefined
    if (hasText) {
      if (typeof args.text !== 'string') throw badArgs('text must be a string')
      if (!canWriteText(target)) throw badArgs('block text is read-only')
      textContent = parseInlineText(args.text)
    } else if (hasContent) {
      if (!canWriteText(target)) throw badArgs('block text is read-only')
      const parsed = parseApiContent(args.content)
      if (!parsed.ok) throw badArgs(parsed.message)
      textContent = parsed.runs
    }

    let tagRefs: NameRef[] | undefined
    /** 只加／只去时原有的那些：不动它们，悬空的也原样留着 */
    let keptTags: string[] = []
    if (hasTags) {
      const list = (key: 'tags' | 'addTags' | 'removeTags'): NameRef[] => {
        const raw = args[key]
        if (raw === undefined) return []
        if (!Array.isArray(raw)) throw badArgs(`${key} must be an array`)
        return raw.map((t, i) => parseNameRef(t, `${key}[${i}]`))
      }
      if (editsTags) {
        const drop = new Set(list('removeTags').map((r) => ('id' in r ? r.id : resolveTagRead(r))))
        keptTags = tagIdsOf(target).filter((id) => !drop.has(id))
        tagRefs = list('addTags').filter((r) => !keptTags.includes(resolveTagRead(r) ?? ''))
      } else tagRefs = list('tags')
      for (const r of tagRefs) {
        if ('id' in r) {
          const tb = kb.get(r.id)
          if (!tb || !hasList(tb, 'tag')) throw notFound(`tag block not found: ${r.id}`)
        }
      }
    }

    let aliasList: string[] | undefined
    if (hasAliases) aliasList = parseAliasList(args.aliases, target)

    const tagIdsRead = tagRefs
      ? [...keptTags, ...tagRefs.map((r) => resolveTagRead(r)).filter((x): x is string => x !== undefined)]
      : tagIdsOf(target)

    interface UpdatePropPlan {
      def: Block
      clear: boolean
      list: unknown[]
    }
    const plannedChoices = new Map<string, string>()
    const plans: UpdatePropPlan[] = []
    if (hasProps) {
      if (!isRecord(args.props)) throw badArgs('props must be an object')
      for (const [key, raw] of Object.entries(args.props)) {
        const def = resolveDef(key, tagIdsRead)
        if (!def) throw notFound(`unknown property: ${key}${availablePropsHint(tagIdsRead)}`)
        if (raw === null) {
          plans.push({ def, clear: true, list: [] })
          continue
        }
        if (raw === undefined) throw badArgs(`props.${key} must not be undefined (use null to clear)`)
        const list = Array.isArray(raw) ? raw : [raw]
        if (list.length === 0) throw badArgs(`props.${key} must not be empty (use null to clear)`)
        if (cardinalityOf(def) === 'one' && list.length > 1) {
          throw new ApiCommandError('invalid-value', `property ${key} accepts a single value`)
        }
        const kind = propKindOf(def)
        const provisional = list.map((v, i) => {
          if (kind === 'select') {
            const r = parseNameRef(v, `props.${key}[${i}]`)
            const found = resolveChoiceRead(def, r)
            if (found) return found
            if ('id' in r) {
              const available = choicesOf(def).map((c) => `${c.label} [id=${c.id}]`).join(', ')
              throw notFound(
                `choice not found in property ${key}: ${r.id}; available choices: ${available || '(none)'}; use an existing label/id or pass the new choice as a label string`,
              )
            }
            const pk = `${def.id}\n${r.name.trim()}`
            const planned = plannedChoices.get(pk) ?? newChoiceId()
            plannedChoices.set(pk, planned)
            return planned
          }
          if (kind === 'ref') {
            const r = parseBlockRef(v, `props.${key}[${i}]`)
            const found = resolveBlockRead(r)
            if (found) return found.id
            if ('id' in r) throw notFound(`block not found: ${r.id}`)
            return PLACEHOLDER_ID
          }
          return v
        })
        const stored = cardinalityOf(def) === 'many' ? provisional : provisional[0]
        const issue = propValueIssue(def, stored)
        if (issue) throw new ApiCommandError('invalid-value', issue)
        plans.push({ def, clear: false, list })
      }
    }

    const changed: ApiUpdateResult['changed'] = []
    if (hasText) changed.push('text')
    else if (hasContent) changed.push('content')
    if (hasTags) changed.push('tags')
    if (hasProps) changed.push('props')
    if (hasAliases) changed.push('aliases')
    if (hasDocMode) changed.push('docMode')
    if (validateOnly) {
      return {
        blockId: target.id,
        updated: false,
        changed,
        created: { tags: [], choices: [] },
        validatedOnly: true,
      }
    }
    const created: ApiUpdateResult['created'] = { tags: [], choices: [] }
    d.run((tx) => {
      if (textContent !== undefined) {
        tx.patch(target.id, (b) => writeBlockContent(b, textContent))
      }
      if (tagRefs !== undefined) {
        const ids: string[] = [...keptTags]
        for (const r of tagRefs) {
          const res = resolveTagCreate(r, tx)
          ids.push(res.id)
          if (res.createdName !== undefined && !created.tags.includes(res.createdName)) {
            created.tags.push(res.createdName)
          }
        }
        tx.setTags(target.id, ids)
      }
      for (const plan of plans) {
        if (plan.clear) {
          tx.clearProp(target.id, plan.def.id)
          continue
        }
        const kind = propKindOf(plan.def)
        const items = plan.list.map((v, i) => {
          if (kind === 'select') {
            return resolveChoiceCreate(plan.def, parseNameRef(v, `props[${i}]`), tx, plannedChoices, created.choices)
          }
          if (kind === 'ref') return resolveBlockCreate(parseBlockRef(v, `props[${i}]`), tx).block.id
          return v
        })
        const value = cardinalityOf(plan.def) === 'many' ? items : items[0]
        const issue = propValueIssue(plan.def, value)
        if (issue) throw new ApiCommandError('invalid-value', issue)
        tx.setProp(target.id, plan.def.id, value)
      }
      if (aliasList !== undefined) tx.setAliases(target.id, aliasList)
      if (docMode !== undefined) {
        if (docMode) tx.setProp(target.id, DOC_MODE_PROP, true)
        else tx.clearProp(target.id, DOC_MODE_PROP)
      }
    })
    const after = kb.get(target.id) ?? target
    return {
      blockId: target.id,
      updated: true,
      changed,
      created,
      block: summaryOfBlock(after),
    }
  }

  /* ---------------------------------------------------------- delete-block */

  const deleteBlock = (args: Record<string, unknown>): ApiDeleteResult => {
    if (args.block === undefined) throw badArgs('block is required')
    let validateOnly = false
    if (args.validateOnly !== undefined) {
      if (typeof args.validateOnly !== 'boolean') throw badArgs('validateOnly must be a boolean')
      validateOnly = args.validateOnly
    }
    const ref = parseBlockRef(args.block, 'block')
    const b = resolveBlockRead(ref)
    if (!b) return { exists: false, blockId: null, deleted: false }
    if (isJournal(b) && journalDate(b) === todayISO()) {
      throw badArgs("today's journal block cannot be deleted")
    }
    if (validateOnly) return { exists: true, blockId: b.id, deleted: false, validatedOnly: true }
    d.run((tx) => {
      tx.remove(b.id)
    })
    return { exists: true, blockId: b.id, deleted: true }
  }

  /* ---------------------------------------------------------- create-page / journal / query */

  const createPage = (args: Record<string, unknown>): ApiCreatePageResult => {
    if (typeof args.name !== 'string' || args.name.trim() === '') throw badArgs('name is required')
    const name = args.name.trim()
    const existed = kb.resolveAlias(name) !== undefined
    const block = d.run((tx) => ensurePageInTx(kb, name, tx)).result
    if (!block) throw badArgs('name must not be empty')
    return { pageId: block.id, created: !existed }
  }

  const ensureJournal = (args: Record<string, unknown>): ApiEnsureJournalResult => {
    if (!isJournalDate(args.date)) throw badArgs('date must be YYYY-MM-DD')
    const date = args.date
    const res = d.run((tx) => ensureJournalInTx(date, tx)).result
    return { journalId: res.block.id, created: res.created }
  }

  const createQuery = (args: Record<string, unknown>): ApiCreateQueryResult => {
    if (typeof args.name !== 'string' || args.name.trim() === '') throw badArgs('name is required')
    const spec = canonicalQuerySource(args.spec as QuerySpec | SqlQuerySpec)
    if (!spec) {
      throw badArgs('spec must be a valid condition QuerySpec or SQL query source')
    }
    const parentRef = args.parent === undefined ? undefined : parseBlockRef(args.parent, 'parent')
    const block = mkQueryBlock({ name: args.name.trim(), spec, icon: isSqlQuerySpec(spec) ? 'lucide:database' : 'lucide:list-filter' })
    let parentId: string | null = null
    let parentCreated = false
    d.run((tx) => {
      if (parentRef === undefined) {
        tx.insert(block, null, kb.roots().length)
      } else {
        const pr = resolveBlockCreate(parentRef, tx)
        parentCreated = pr.created
        parentId = pr.block.id
        tx.insert(block, pr.block.id, pr.block.children.length)
      }
    })
    return { blockId: block.id, parentId, parentCreated }
  }

  /* ---------------------------------------------------------- move-block */

  const moveBlock = (args: Record<string, unknown>): ApiMoveBlockResult => {
    if (args.block === undefined) throw badArgs('block is required')
    if (args.parent === undefined) throw badArgs('parent is required')
    let validateOnly = false
    if (args.validateOnly !== undefined) {
      if (typeof args.validateOnly !== 'boolean') throw badArgs('validateOnly must be a boolean')
      validateOnly = args.validateOnly
    }
    const blockRef = parseBlockRef(args.block, 'block')
    const parentRef = parseBlockRef(args.parent, 'parent')
    let index: number | undefined
    if (args.index !== undefined) {
      if (typeof args.index !== 'number' || !Number.isInteger(args.index) || args.index < 0) {
        throw badArgs('index must be a non-negative integer')
      }
      index = args.index
    }
    const target = resolveBlockRead(blockRef)
    if (!target) throw notFound('block not found')
    const parent = resolveBlockRead(parentRef)
    if (!parent) throw notFound('parent block not found')
    if (isJournal(target) || isPropDefBlock(target)) throw badArgs('this block kind cannot be moved')
    if (isPropDefBlock(parent)) throw badArgs('target parent cannot accept children')
    if (parent.id === target.id || kb.pathOf(parent.id).some((p) => p.id === target.id)) {
      throw badArgs('cannot move a block into itself or its descendants')
    }
    const others = liveChildren(parent).filter((c) => c.id !== target.id)
    const at = Math.min(index ?? others.length, others.length)
    if (validateOnly) return { blockId: target.id, parentId: parent.id, index: at, moved: false, validatedOnly: true }
    d.run((tx) => {
      // 搬移的下标是「先把自己拿走」之后的：同一个父里往后搬时，自己占的那一格不算
      const slot = childSlotOf(parent, at, target.id)
      const own = parent.children.findIndex((c) => c.id === target.id)
      tx.move(target.id, parent.id, own >= 0 && own < slot ? slot - 1 : slot)
    })
    const parentNow = kb.get(parent.id)
    const after = parentNow ? liveChildren(parentNow).findIndex((c) => c.id === target.id) : -1
    return { blockId: target.id, parentId: parent.id, index: after >= 0 ? after : at, moved: true }
  }

  /* ---------------------------------------------------------- ensure-property */

  /**
   * 找或建一条属性定义：kind/format/cardinality 必须显式给全（insert 里不猜 kind，
   * 这条命令就是把构造参数补齐的那一格）。同名不同形不是「再建一个」——机器面的名字是句柄，
   * 多义会毒化后续 insert 的解析，所以冲突响亮报错（kind/format/cardinality-conflict）。
   * `ownerTag` 给了 ⇒ 这条是该标签的**专属**定义并在同一笔声明给标签成员（镜像 UI 里
   * 「在标签页建专属」的一次手势）；不给 ⇒ 全局定义，不声明、不建专属——声明缺席不挡 own
   * 值落盘（insert 同路），专属/全局之外的组织题才归界面。
   */
  const ensureProperty = (args: Record<string, unknown>): ApiEnsurePropertyResult => {
    const labelRaw = args.label
    if (typeof labelRaw !== 'string' || labelRaw.trim() === '') throw badArgs('label is required')
    const label = labelRaw.trim()
    const kindRaw = args.kind
    if (typeof kindRaw !== 'string' || kindRaw.trim() === '') throw badArgs('kind is required')
    let kind = kindRaw.trim()
    let formatReq: string | undefined
    if (args.format !== undefined) {
      if (typeof args.format !== 'string' || args.format === '') throw badArgs('format must be a non-empty string')
      formatReq = args.format
    }
    if (kind === 'url') {
      kind = 'text'
      formatReq = formatReq ?? 'url'
    }
    if (!isCurrentPropKind(kind)) throw badArgs(`unknown kind: ${kindRaw}`)
    const spec = PROP_KIND_SPECS[kind]
    if (formatReq !== undefined && !spec.formats.includes(formatReq)) {
      throw badArgs(`format ${formatReq} not allowed for kind ${kind}`)
    }
    let cardinality: 'one' | 'many' = 'one'
    if (args.cardinality !== undefined) {
      if (args.cardinality !== 'one' && args.cardinality !== 'many') throw badArgs('cardinality must be one or many')
      cardinality = args.cardinality
    }
    if (cardinality === 'many' && !spec.many) throw badArgs(`kind ${kind} does not support multiple values`)

    const ownerRef = args.ownerTag === undefined ? undefined : parseNameRef(args.ownerTag, 'ownerTag')
    // owner 先读解析：按 id 指名而读不到＝不存在（未装载的由 dispatcher 的 prepare 先装好）；
    // 按 name 读不到 ⇒ 事务里建标签（与 insert 的 tags 同一 create 口径），此时专属候选必然为空
    const ownerReadId = ownerRef ? resolveTagRead(ownerRef) : undefined
    if (ownerRef && 'id' in ownerRef && ownerReadId === undefined) {
      throw notFound(`tag block not found: ${ownerRef.id}`)
    }
    const ownerToCreate = ownerRef !== undefined && ownerReadId === undefined

    // text 的缺省格式是 plain（与 createPropDef 的复用对齐同口径）：没给 format 即按 plain 认
    const effFormat = (fmt: string | undefined): string | undefined => fmt ?? (kind === 'text' ? 'plain' : undefined)
    const wantFormat = effFormat(formatReq)
    const cands = ownerToCreate
      ? []
      : kb.propDefs().filter(
          (x) =>
            (ownerReadId !== undefined ? exclusiveTagOf(x) === ownerReadId : exclusiveTagOf(x) === undefined) &&
            normalizeAlias(propLabel(x)) === normalizeAlias(label),
        )
    const matches = cands.filter(
      (x) => propKindOf(x) === kind && effFormat(formatOf(x)) === wantFormat && cardinalityOf(x) === cardinality,
    )
    if (matches.length === 1) {
      const def = matches[0]!
      // 专属定义复用时若还没声明到 owner 上（半批残留）⇒ 补声明；已声明 ⇒ 零事务
      if (ownerReadId !== undefined && !declaredFieldIds(kb.get(ownerReadId)!).includes(def.id)) {
        d.run((tx) => tx.patch(ownerReadId, (b) => void declareField(b, def.id)))
      }
      return { propId: def.id, created: false }
    }
    if (matches.length > 1) throw new ApiCommandError('ambiguous', `multiple definitions named ${label}`)
    if (cands.length > 0) {
      const code = !cands.some((x) => propKindOf(x) === kind)
        ? 'kind-conflict'
        : !cands.some((x) => effFormat(formatOf(x)) === wantFormat)
          ? 'format-conflict'
          : 'cardinality-conflict'
      const dimension = code === 'kind-conflict' ? 'kind' : code === 'format-conflict' ? 'format' : 'cardinality'
      throw new ApiCommandError(code, `property ${label} already exists with a different ${dimension}`)
    }
    const extra: Record<string, unknown> = {}
    if (formatReq !== undefined) extra[FORMAT_PROP] = formatReq
    if (cardinality === 'many') extra[CARDINALITY_PROP] = 'many'
    if (ownerReadId !== undefined) extra[EXCLUSIVE_TO_PROP] = ownerReadId
    const def = mkPropDef(label, kind, extra)
    if (ownerToCreate) {
      // 标签要新建时分两笔：同笔事务里 patch 不到刚 insert 的块（tx 守卫），
      // 硬绕（绕过 patch 直接改活块）对已存在块会漏发 op。先建标签、再建定义+声明；
      // 中间的半批（有标签没定义）是良性中间态，重试即收敛，不冒充原子性。
      const owner = d.run((tx) => resolveTagCreate(ownerRef!, tx)).result
      def.props = { ...(def.props ?? {}), [EXCLUSIVE_TO_PROP]: owner.id }
      d.run((tx) => {
        tx.insert(def, null, kb.roots().length)
        tx.patch(owner.id, (b) => void declareField(b, def.id))
      })
    } else {
      d.run((tx) => {
        tx.insert(def, null, kb.roots().length)
        if (ownerReadId !== undefined) tx.patch(ownerReadId, (b) => void declareField(b, def.id))
      })
    }
    return { propId: def.id, created: true }
  }

  /* ---------------------------------------------------------- ensure-tag / add-choice / rename-property */

  const ensureTag = (args: Record<string, unknown>): ApiEnsureTagResult => {
    if (typeof args.name !== 'string' || args.name.trim() === '') throw badArgs('name is required')
    const name = args.name.trim()
    const existedTag = kb.findTag(name) !== undefined
    const existedAlias = kb.resolveAlias(name) !== undefined
    const block = d.run((tx) => ensureTagInTx(kb, name, tx)).result
    if (!block) throw badArgs('tag name must not be empty')
    return { tagId: block.id, created: !existedTag && !existedAlias }
  }

  const addChoice = (args: Record<string, unknown>): ApiAddChoiceResult => {
    if (typeof args.property !== 'string' || args.property.trim() === '') throw badArgs('property is required')
    if (typeof args.label !== 'string' || args.label.trim() === '') throw badArgs('label is required')
    const label = args.label.trim()
    const def = resolveDef(args.property.trim(), [])
    if (!def) throw notFound(`unknown property: ${args.property}`)
    if (propKindOf(def) !== 'select') throw badArgs('choices are only supported on select properties')
    const createdChoices: { prop: string; label: string }[] = []
    const choiceId = d.run((tx) =>
      resolveChoiceCreate(def, { name: label }, tx, new Map(), createdChoices),
    ).result
    return { propId: def.id, choiceId, label, created: createdChoices.length > 0 }
  }

  const renameProperty = (args: Record<string, unknown>): ApiRenamePropertyResult => {
    if (typeof args.property !== 'string' || args.property.trim() === '') throw badArgs('property is required')
    if (typeof args.label !== 'string' || args.label.trim() === '') throw badArgs('label is required')
    const def = resolveDef(args.property.trim(), [])
    if (!def) throw notFound(`unknown property: ${args.property}`)
    const label = args.label.trim()
    const old = propLabel(def)
    if (normalizeAlias(old) === normalizeAlias(label)) return { propId: def.id, label: old, changed: false }
    d.run((tx) => {
      tx.renameDef(def.id, label)
    })
    return { propId: def.id, label, changed: true }
  }

  /* ---------------------------------------------------------- 门面（错误码折回执） */

  const wrap = <T,>(fn: () => T): ApiCommandReply<T> => {
    try {
      return { ok: true, ...fn() }
    } catch (e) {
      if (e instanceof ApiCommandError) return { ok: false, error: { code: e.code, message: e.message } }
      if (e instanceof AliasUncheckedError) return { ok: false, error: { code: 'alias-unchecked', message: e.message } }
      if (e instanceof UnloadedAliasError) return { ok: false, error: { code: 'not-loaded', message: e.message } }
      if (e instanceof AliasClaimError) {
        return { ok: false, error: { code: 'alias-conflict', message: `alias already in use: ${e.aliasName}` } }
      }
      throw e
    }
  }

  return {
    apiInsertMarkdown: (args) => wrap(() => insert(args)),
    apiFindBlocks: (args) => wrap(() => find(args)),
    apiEnsureProperty: (args) => wrap(() => ensureProperty(args)),
    apiProposeRun: (args) => {
      const parsed = wrap(() => parseProposeRunArgs(args))
      if (!parsed.ok) return parsed
      return d.proposeRun(parsed.automationId, parsed.targetIds)
    },
    apiGetBlock: (args) => wrap(() => getBlock(args)),
    apiUpdateBlock: (args) => wrap(() => updateBlock(args)),
    apiDeleteBlock: (args) => wrap(() => deleteBlock(args)),
    apiCreatePage: (args) => wrap(() => createPage(args)),
    apiEnsureJournal: (args) => wrap(() => ensureJournal(args)),
    apiCreateQuery: (args) => wrap(() => createQuery(args)),
    apiMoveBlock: (args) => wrap(() => moveBlock(args)),
    apiEnsureTag: (args) => wrap(() => ensureTag(args)),
    apiAddChoice: (args) => wrap(() => addChoice(args)),
    apiRenameProperty: (args) => wrap(() => renameProperty(args)),
    apiRenderMarkdown: (args) => wrap(() => renderMarkdownOf(args)),
    apiReadAsset: (args) => wrap(() => readAssetOf(args)),
  }
}
