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
  EXCLUSIVE_TO_PROP,
  FORMAT_PROP,
  PROP_KIND_SPECS,
  aliasesOf,
  allChoicesOf,
  blockTypeOf,
  blocksOfParsed,
  canWriteText,
  canonicalSpec,
  takeoverProps,
  cardinalityOf,
  choicesOf,
  declareField,
  declaredFieldIds,
  ensurePageInTx,
  exclusiveTagOf,
  flatten,
  formatOf,
  hasList,
  identityTags,
  inlineRunsOf,
  insertJournalDay,
  isBlankPlaceholder,
  isCurrentPropKind,
  isDeleted,
  isEmbedBlock,
  isJournal,
  isPropDefBlock,
  isQueryBlock,
  isQuerySpec,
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
  setBlockType,
  setChoices,
  tagIdsOf,
  todayISO,
  writeBlockContent,
  type Block,
  type BlockRef,
  type NameRef,
  type QueryNode,
  type Run,
} from '../../core/index.ts'
import { ensureTagInTx } from '../../core/kb/ensure-tag.ts'
import type { KbClient, Tx } from '../../core/kb/types.ts'
import { AliasUncheckedError, UnloadedAliasError } from '../../core/kb/unsupported.ts'
import type { App } from '../../core/infra/ports.ts'
import type {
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
  ApiSchemaResult,
  ApiUpdateResult,
} from '../../core/api/types.ts'
import { propValueIssue } from './props.ts'
import type { TxRun } from './types.ts'

export interface ApiDeps {
  kb: KbClient
  /** 机器来源事务入口（装配层 `runTx` 变体）：op/落盘/重画不变，不进撤销栈、不触发自动化 */
  runMachine: TxRun
  /** 提案收口（装配层 `createRunProposalInbox`）：建 pending 并交给用户审阅，库零写入。 */
  proposeRun: (automationId: string, targetIds: readonly string[]) => ApiCommandReply<ApiProposeRunResult>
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

const isDateStr = (s: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00`))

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
  if (k === 'date' && !isDateStr(val)) throw badArgs(`${where}.date must be YYYY-MM-DD`)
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
  | 'apiSchema'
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
    let paragraphStyle: 'preserve' | 'outline' = 'preserve'
    if (args.mode !== undefined) {
      if (args.mode !== 'outline' && args.mode !== 'document') throw badArgs("mode must be 'outline' or 'document'")
      paragraphStyle = args.mode === 'outline' ? 'outline' : 'preserve'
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
    const out = d.runMachine((tx) => {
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

      const forest = blocksOfParsed(parsed.blocks, { find: (id) => kb.get(id) }, { paragraphStyle })
      for (const root of forest) {
        const props = { ...(root.props ?? {}) }
        if (tagIds.length > 0) props._tags = [...tagIds]
        for (const sp of storedProps) props[sp.propId] = sp.value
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
        const at = index ?? parent.children.length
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

  const rawPropsOf = (b: Block): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(b.props ?? {})) {
      if (!k.startsWith('_')) out[k] = v
    }
    return out
  }

  const naturalValueOf = (def: Block | undefined, value: unknown): unknown => {
    if (!def || value === null || value === undefined) return value
    const kind = propKindOf(def)
    const one = (v: unknown): unknown => {
      if (kind === 'select' && typeof v === 'string') {
        const c = allChoicesOf(def).find((x) => x.id === v)
        return c ? c.label : v
      }
      if (kind === 'ref' && typeof v === 'string') {
        const target = kb.get(v)
        return target ? { id: target.id, alias: aliasesOf(target)[0] ?? null } : { id: v, alias: null }
      }
      return v
    }
    return Array.isArray(value) ? value.map(one) : one(value)
  }

  const naturalPropsOf = (b: Block): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(b.props ?? {})) {
      if (k.startsWith('_')) continue
      const def = kb.get(k)
      const isDef = def !== undefined && isPropDefBlock(def)
      const label = isDef ? propLabel(def) : k
      const key = label !== '' && !(label in out) ? label : k
      out[key] = naturalValueOf(isDef ? def : undefined, v)
    }
    return out
  }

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

  const MAX_CHILDREN_PER_BLOCK = 100
  const MAX_TOTAL_CHILDREN = 500

  const blockSummaryOf = (
    b: Block,
    includeChildren: boolean,
    depth: number,
    budget: { left: number },
  ): ApiBlockSummary => {
    const aliases = aliasesOf(b)
    const tagIds = tagIdsOf(b)
    const summary: ApiBlockSummary = {
      id: b.id,
      parentId: kb.parentOf(b.id)?.id ?? null,
      alias: aliases[0] ?? null,
      aliases,
      text: plainText(b.content),
      type: blockTypeOf(b),
      identities: identityTags(b),
      tags: tagNamesOf(b),
      tagIds,
      props: naturalPropsOf(b),
      rawProps: rawPropsOf(b),
    }
    if (isJournal(b)) {
      const date = journalDate(b)
      if (date !== '') summary.date = date
    }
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
    if (includeChildren && depth > 0) {
      const live = b.children.filter((c) => !isDeleted(c))
      summary.childrenCount = live.length
      const max = Math.min(MAX_CHILDREN_PER_BLOCK, Math.max(0, budget.left))
      const take = live.slice(0, max)
      summary.children = take.map((c) => {
        budget.left -= 1
        return blockSummaryOf(c, true, depth - 1, budget)
      })
      if (live.length > take.length) summary.childrenTruncated = true
    }
    return summary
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
    let tagRefs: NameRef[] | undefined
    if (args.tags !== undefined) {
      if (!Array.isArray(args.tags)) throw badArgs('tags must be an array of NameRef')
      if (args.tags.length > 20) throw badArgs('tags accepts at most 20 references')
      tagRefs = args.tags.map((r, i) => parseNameRef(r, `tags[${i}]`))
    }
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
        tagBlocks.push(blockSummaryOf(tag, false, 0, { left: 0 }))
      }
      return { tagBlocks, warnings }
    }
    const readOne = (ref: BlockRef): ApiGetBlockResult => {
      const b = resolveBlockRead(ref)
      if (!b) return { exists: false, warnings: ['unknown block'] }
      return {
        exists: true,
        block: blockSummaryOf(b, includeChildren, depth, { left: MAX_TOTAL_CHILDREN }),
        warnings: [],
      }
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
      const state = kb.aliasState(name)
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
    const hasTags = args.tags !== undefined
    const hasProps = args.props !== undefined
    const hasAliases = args.aliases !== undefined
    if (!hasText && !hasTags && !hasProps && !hasAliases) {
      throw badArgs('update-block requires at least one of text/tags/props/aliases')
    }
    const target = resolveBlockRead(ref)
    if (!target) throw notFound('block not found')
    if (isPropDefBlock(target)) throw badArgs('property definition blocks cannot be updated via API')
    if (isEmbedBlock(target)) throw badArgs('embedded mirror blocks are read-only')

    let textContent: Run[] | undefined
    if (hasText) {
      if (typeof args.text !== 'string') throw badArgs('text must be a string')
      if (!canWriteText(target)) throw badArgs('block text is read-only')
      textContent = parseInlineText(args.text)
    }

    let tagRefs: NameRef[] | undefined
    if (hasTags) {
      if (!Array.isArray(args.tags)) throw badArgs('tags must be an array')
      tagRefs = args.tags.map((t, i) => parseNameRef(t, `tags[${i}]`))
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
      ? tagRefs.map((r) => resolveTagRead(r)).filter((x): x is string => x !== undefined)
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
    if (hasTags) changed.push('tags')
    if (hasProps) changed.push('props')
    if (hasAliases) changed.push('aliases')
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
    d.runMachine((tx) => {
      if (textContent !== undefined) {
        tx.patch(target.id, (b) => writeBlockContent(b, textContent))
      }
      if (tagRefs !== undefined) {
        const ids: string[] = []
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
    })
    const after = kb.get(target.id) ?? target
    return {
      blockId: target.id,
      updated: true,
      changed,
      created,
      block: blockSummaryOf(after, false, 0, { left: 0 }),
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
    d.runMachine((tx) => {
      tx.remove(b.id)
    })
    return { exists: true, blockId: b.id, deleted: true }
  }

  /* ---------------------------------------------------------- create-page / journal / query */

  const createPage = (args: Record<string, unknown>): ApiCreatePageResult => {
    if (typeof args.name !== 'string' || args.name.trim() === '') throw badArgs('name is required')
    const name = args.name.trim()
    const existed = kb.resolveAlias(name) !== undefined
    const block = d.runMachine((tx) => ensurePageInTx(kb, name, tx)).result
    if (!block) throw badArgs('name must not be empty')
    return { pageId: block.id, created: !existed }
  }

  const ensureJournal = (args: Record<string, unknown>): ApiEnsureJournalResult => {
    if (typeof args.date !== 'string' || !isDateStr(args.date)) throw badArgs('date must be YYYY-MM-DD')
    const date = args.date
    const res = d.runMachine((tx) => ensureJournalInTx(date, tx)).result
    return { journalId: res.block.id, created: res.created }
  }

  const createQuery = (args: Record<string, unknown>): ApiCreateQueryResult => {
    if (typeof args.name !== 'string' || args.name.trim() === '') throw badArgs('name is required')
    if (!isQuerySpec(args.spec)) {
      throw badArgs('spec must be a valid QuerySpec { where: QueryNode, sort?, limit?, todayFrom? }')
    }
    const spec = canonicalSpec(args.spec)
    const parentRef = args.parent === undefined ? undefined : parseBlockRef(args.parent, 'parent')
    const block = mkQueryBlock({ name: args.name.trim(), spec, icon: 'lucide:list-filter' })
    let parentId: string | null = null
    let parentCreated = false
    d.runMachine((tx) => {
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
    if (isPropDefBlock(parent) || isEmbedBlock(parent)) throw badArgs('target parent cannot accept children')
    if (parent.id === target.id || kb.pathOf(parent.id).some((p) => p.id === target.id)) {
      throw badArgs('cannot move a block into itself or its descendants')
    }
    const at = index ?? parent.children.length
    if (validateOnly) {
      const siblings = parent.children.filter((c) => c.id !== target.id)
      const predicted = Math.min(at, siblings.length)
      return { blockId: target.id, parentId: parent.id, index: predicted, moved: false, validatedOnly: true }
    }
    d.runMachine((tx) => {
      tx.move(target.id, parent.id, at)
    })
    const after = kb.get(parent.id)?.children.findIndex((c) => c.id === target.id) ?? -1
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
        d.runMachine((tx) => tx.patch(ownerReadId, (b) => void declareField(b, def.id)))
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
      const owner = d.runMachine((tx) => resolveTagCreate(ownerRef!, tx)).result
      def.props = { ...(def.props ?? {}), [EXCLUSIVE_TO_PROP]: owner.id }
      d.runMachine((tx) => {
        tx.insert(def, null, kb.roots().length)
        tx.patch(owner.id, (b) => void declareField(b, def.id))
      })
    } else {
      d.runMachine((tx) => {
        tx.insert(def, null, kb.roots().length)
        if (ownerReadId !== undefined) tx.patch(ownerReadId, (b) => void declareField(b, def.id))
      })
    }
    return { propId: def.id, created: true }
  }

  /* ---------------------------------------------------------- schema */

  const schema = (args: Record<string, unknown>): ApiSchemaResult => {
    const action = args.action
    if (typeof action !== 'string' || action === '') throw badArgs('action is required')
    if (action === 'ensure_property') {
      const r = ensureProperty(args)
      return { action: 'ensure_property', ...r }
    }
    if (action === 'ensure_tag') {
      if (typeof args.name !== 'string' || args.name.trim() === '') throw badArgs('name is required')
      const name = args.name.trim()
      const existedTag = kb.findTag(name) !== undefined
      const existedAlias = kb.resolveAlias(name) !== undefined
      const block = d.runMachine((tx) => ensureTagInTx(kb, name, tx)).result
      if (!block) throw badArgs('tag name must not be empty')
      return { action: 'ensure_tag', tagId: block.id, created: !existedTag && !existedAlias }
    }
    if (action === 'add_choice') {
      if (typeof args.property !== 'string' || args.property.trim() === '') throw badArgs('property is required')
      if (typeof args.label !== 'string' || args.label.trim() === '') throw badArgs('label is required')
      const label = args.label.trim()
      const def = resolveDef(args.property.trim(), [])
      if (!def) throw notFound(`unknown property: ${args.property}`)
      if (propKindOf(def) !== 'select') throw badArgs('choices are only supported on select properties')
      const createdChoices: { prop: string; label: string }[] = []
      const choiceId = d.runMachine((tx) =>
        resolveChoiceCreate(def, { name: label }, tx, new Map(), createdChoices),
      ).result
      return { action: 'add_choice', propId: def.id, choiceId, label, created: createdChoices.length > 0 }
    }
    if (action === 'rename_property') {
      if (typeof args.property !== 'string' || args.property.trim() === '') throw badArgs('property is required')
      if (typeof args.label !== 'string' || args.label.trim() === '') throw badArgs('label is required')
      const def = resolveDef(args.property.trim(), [])
      if (!def) throw notFound(`unknown property: ${args.property}`)
      const label = args.label.trim()
      const old = propLabel(def)
      if (normalizeAlias(old) === normalizeAlias(label)) {
        return { action: 'rename_property', propId: def.id, label: old, changed: false }
      }
      d.runMachine((tx) => {
        tx.renameDef(def.id, label)
      })
      return { action: 'rename_property', propId: def.id, label, changed: true }
    }
    throw badArgs(`unknown action: ${action}`)
  }

  /* ---------------------------------------------------------- 门面（错误码折回执） */

  const wrap = <T,>(fn: () => T): ApiCommandReply<T> => {
    try {
      return { ok: true, ...fn() }
    } catch (e) {
      if (e instanceof ApiCommandError) return { ok: false, error: { code: e.code, message: e.message } }
      if (e instanceof AliasUncheckedError) return { ok: false, error: { code: 'alias-unchecked', message: e.message } }
      if (e instanceof UnloadedAliasError) return { ok: false, error: { code: 'not-loaded', message: e.message } }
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
    apiSchema: (args) => wrap(() => schema(args)),
  }
}
