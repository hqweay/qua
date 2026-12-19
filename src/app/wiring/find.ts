/**
 * 页内查找的装配：把「当前视图的行模型 → 匹配器 → 高亮/滚动 → 查找条」接起来。
 *
 * 作用域就是按键那一刻的**可见编辑器**（中心正文或侧槽里的块窗口、查询视图）：
 * 匹配读 `editor.rows()`（与屏幕上画的行同一份投影），所以折叠/筛选改变行集时它跟着变；
 * 虚拟化只影响挂载，不影响行集合——跳转到窗口外的命中先把窗口移过去再画。
 * 每行按**屏幕上读得出来的文字**拆成独立文字段：正文（`inlineVisibleTextOf`）、
 * 块标签、块下属性读投影里的值（含被 `+N`／摘要档收起的项）；段与段不拼词。
 * 被收起的当前命中不改行内渲染，由 fixed 的 `find-reveal` 浮注展示并高亮，
 * 其余隐藏命中只在对应计数徽章上点亮 `data-find-hit`，原可见窗口一个都不动。
 *
 * 高亮不写 DOM：`paintFindSpans` 只给已挂载的行设 `CSS.highlights`，行被重画后靠
 * `MutationObserver`/滚动事件补画；Range 不跨帧保存。查找条本身是 host-menus 的
 * 非模态浮层（focus 在条里时归条，回到正文后页面按键照常走键位表）。
 */
import type { FindFlags, FindMatch, FindRow } from '../../core/search/in-page-find.ts'
import { compileFind, DEFAULT_FIND_FLAGS, findMatchesInRows } from '../../core/search/in-page-find.ts'
import {
  assetRefKindOf,
  assetRefsOf,
  assetSourceOf,
  blockLabel,
  blockTagChipsOf,
  bodyKindOf,
  inlineVisibleTextOf,
  isEmbedBlock,
  plainText,
  resolveEmbed,
  type Block,
  type PropsLineDensity,
  type VisibleRow,
} from '../../core/index.ts'
import { eligibleOcr } from '../../core/ocr/gate.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import { TAG_CHIPS_SHOWN } from '../../view/editor/block-dom.ts'
import { createFindRevealOverlay } from '../../view/editor/find-reveal.ts'
import { clearHits, setHighlight, type PlainSpan } from '../../view/editor/hit-paint.ts'
import { paintFindSpans, rangeAtDisplaySpan, type FindPaintTarget } from '../../view/editor/find-paint.ts'
import { assetMetaOf, assetViewOf, onAssetsChange } from '../../view/asset-views.ts'
import { onPropsLineModeChange, propsLineRowsOf, propsLineValueSegmentsOf } from '../../ui/block-ui/props-line.ts'
import { PROP_VALUE_ASSETS_SHOWN, PROP_VALUE_CHIPS_SHOWN } from '../../ui/block-ui/field-value.ts'
import { FindBar, type FindBarUiState, type FindFlagKey } from '../../ui/find/find-bar.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import { t } from '../../core/infra/msg.ts'

const FIND_ALL_KEY = 'find-in-page'
const FIND_CURRENT_KEY = 'find-in-page-current'

export interface FindDeps {
  layers: Layers
  /** 当前活动编辑器（焦点所在的那一屏） */
  getEditor: () => BlockEditor | undefined
  /** 活动编辑器不可见时的回退（中心正文） */
  getFallbackEditor: () => BlockEditor | undefined
  /** 块下属性行此刻的排法（摘要/清单）；与渲染同一个判据 */
  propsLineMode: (blockId: string) => PropsLineDensity
  /** 属性 `ref` 值的显示名（与属性行同一份兜底） */
  refLabel: (targetId: string) => string
  /** OCR 文本的同步读面（与 ⌘K 共用同一份缓存） */
  ocrTextOf?: (hash: string) => string | undefined
  /** 把当前视图引用的资产文本装入缓存 */
  loadOcrTexts?: (hashes: readonly string[]) => Promise<void>
  /** 让现有 OCR 队列优先处理合格的当前视图图片 */
  ensureOcrTexts?: (hashes: readonly string[]) => void
  /** 这些 hash 是否仍有 OCR 在队列里/识别中 */
  ocrPending?: (hashes: readonly string[]) => boolean
  /** OCR 文本或队列状态变化 */
  subscribeOcr?: (fn: () => void) => () => void
}

type FindTarget =
  | { slot: 'body' }
  | { slot: 'tag'; tagId: string }
  | { slot: 'prop'; propId: string; part: 'value' | 'chip' | 'asset'; index?: number }
  | { slot: 'ocr'; key: string; line: number }

type OcrAnchor =
  | { kind: 'asset-body' }
  | { kind: 'asset-run'; runId: string }
  | { kind: 'asset-prop'; propId: string; index: number }

interface FindOcr {
  hash: string
  /** 浮注里的来源上下文（属性名／行名／图片名） */
  label: string
  /** 可见资产露面的落点；收起项由字段的 `hidden` 提供徽章锚点 */
  anchor: OcrAnchor | null
}

interface FindHidden {
  /** 计数徽章命中态按组统计；当前命中所在组会扣掉这一条 */
  group: 'tag' | 'row' | 'prop'
  propId?: string
  /** 揭示浮注锚到哪一枚计数徽章 */
  anchor: 'tag-count' | 'prop-more' | 'prop-count'
  /** 属性名上下文（浮注里以弱色前置） */
  label?: string
}

interface FindField {
  blockId: string
  /** 行在 `editor.rows()` 里的下标（视觉顺序/锚点用） */
  blockRow: number
  text: string
  target: FindTarget
  /** OCR 派生文本命中：由资产浮注承载，不进行内 visible 串 */
  ocr: FindOcr | null
  /** 不在默认可见窗口里：用 non-reflow 浮注揭示，原可见窗口一个都不动 */
  hidden: FindHidden | null
}

interface PrevActive {
  blockId: string
  target: FindTarget
  start: number
  end: number
}

interface FieldCache {
  rows: readonly VisibleRow[]
  rev: number
  docKey: string
  fields: FindField[]
  ocrHashes: string[]
}

type FindAnchor = { row: number; offset: number }

export interface FindController {
  open(): boolean
  close(): void
  isOpen(): boolean
}

const sameTarget = (a: FindTarget, b: FindTarget): boolean => {
  if (a.slot !== b.slot) return false
  if (a.slot === 'body' || b.slot === 'body') return true
  if (a.slot === 'tag' && b.slot === 'tag') return a.tagId === b.tagId
  if (a.slot === 'prop' && b.slot === 'prop') {
    return a.propId === b.propId && a.part === b.part && (a.index ?? 0) === (b.index ?? 0)
  }
  if (a.slot === 'ocr' && b.slot === 'ocr') return a.key === b.key && a.line === b.line
  return false
}

const paintSlotOf = (f: FindField): 'body' | 'tag' | 'prop' =>
  f.target.slot === 'ocr' ? 'prop' : f.target.slot

/** 标签槽：普通行是 `.blk > .blk-tags`，单主体屏根行挂进标题行（`.blk-alias > .blk-tags`） */
const rowTagsOf = (row: HTMLElement | null): HTMLElement | null =>
  row?.querySelector<HTMLElement>(':scope > .blk-tags, :scope > .blk-alias > .blk-tags') ?? null

const targetHost = (ed: BlockEditor, blockId: string, target: FindTarget): HTMLElement | null => {
  if (target.slot === 'body') return ed.txEl(blockId)
  if (target.slot === 'ocr') return null
  const row = ed.blockEl(blockId)
  if (!row) return null
  if (target.slot === 'tag') {
    const chips = rowTagsOf(row)?.querySelectorAll<HTMLElement>(':scope > .tag-chip[data-tag-id]') ?? []
    return Array.from(chips).find((chip) => chip.dataset.tagId === target.tagId) ?? null
  }
  const pairs = row.querySelectorAll<HTMLElement>(':scope > .blk-props-line > .blk-prop')
  const pair = Array.from(pairs).find((p) => p.dataset.propId === target.propId)
  if (!pair) return null
  const value = pair.querySelector<HTMLElement>(':scope > .blk-prop-value')
  if (!value) return null
  if (target.part === 'value') return value
  const index = String(target.index ?? 0)
  if (target.part === 'chip') {
    const chips = value.querySelectorAll<HTMLElement>(':scope > .blk-prop-chips > .blk-prop-chip')
    return Array.from(chips).find((chip) => chip.dataset.valueIndex === index) ?? null
  }
  const thumbs = value.querySelectorAll<HTMLElement>(':scope > .blk-prop-assets > .prop-asset-thumb')
  return Array.from(thumbs).find((thumb) => thumb.dataset.valueIndex === index) ?? null
}

export function setupFind(deps: FindDeps): FindController {
  let open = false
  let target: BlockEditor | null = null
  let bar: FindBar | null = null
  let term = ''
  let flags: FindFlags = { ...DEFAULT_FIND_FLAGS }
  let matches: FindMatch[] = []
  let fields: FindField[] = []
  let fieldCache: FieldCache | null = null
  let spansByRow = new Map<number, PlainSpan[]>()
  let active = -1
  let error: 'invalid-regex' | null = null
  let lastRows: readonly VisibleRow[] | null = null
  let lastRevision = -1
  let lastDocKey = ''
  let sessionEpoch = -1
  let forceRecompute = false
  let seekBlock: string | null = null
  let seekUntil = 0
  let teardown: (() => void) | null = null
  let syncTimer: number | null = null
  let paintRaf = 0
  let hiddenHits = {
    tags: new Map<string, number>(),
    rows: new Map<string, number>(),
    props: new Map<string, Map<string, number>>(),
  }
  let currentOcrHashes: string[] = []
  const ocrLoading = new Set<string>()
  const ocrLoadRequested = new Set<string>()
  const ocrEnsureRequested = new Set<string>()
  const revealOverlay = createFindRevealOverlay()

  const isVisible = (ed: BlockEditor | undefined): ed is BlockEditor =>
    Boolean(ed && ed.container.isConnected && ed.container.getClientRects().length > 0)

  const pickEditor = (): BlockEditor | null => {
    const current = deps.getEditor()
    if (isVisible(current)) return current
    const fallback = deps.getFallbackEditor()
    return isVisible(fallback) ? fallback : null
  }

  const activeMatch = (): FindMatch | null => (active >= 0 ? (matches[active] ?? null) : null)

  const capturePrev = (): PrevActive | null => {
    const m = active >= 0 ? (matches[active] ?? null) : null
    if (!m) return null
    const f = fields[m.row]
    if (!f) return null
    return { blockId: f.blockId, target: f.target, start: m.start, end: m.end }
  }

  const anchorFromPrev = (rows: readonly VisibleRow[], prev: PrevActive): FindAnchor | null => {
    const row = rows.findIndex((r) => r.block.id === prev.blockId)
    if (row < 0) return null
    return { row, offset: prev.target.slot === 'body' ? prev.start : 0 }
  }

  const ocrPending = (): boolean => {
    if (currentOcrHashes.length === 0) return false
    if (currentOcrHashes.some((hash) => ocrLoading.has(hash))) return true
    return deps.ocrPending?.(currentOcrHashes) === true
  }

  const syncBar = (): void => {
    const state: FindBarUiState = {
      index: active,
      total: matches.length,
      error,
      hasQuery: term !== '',
      ocrPending: ocrPending(),
    }
    bar?.setState(state)
  }

  const viewAnchor = (ed: BlockEditor, rows: readonly VisibleRow[]): FindAnchor => {
    const sel = ed.sel
    if (sel) {
      const ia = rows.findIndex((r) => r.block.id === sel.aBlock)
      const ih = rows.findIndex((r) => r.block.id === sel.hBlock)
      if (ia >= 0 && ih >= 0) {
        if (ia < ih) return { row: ia, offset: sel.aOff }
        if (ih < ia) return { row: ih, offset: sel.hOff }
        return { row: ia, offset: Math.min(sel.aOff, sel.hOff) }
      }
      if (ia >= 0) return { row: ia, offset: sel.aOff }
    }
    const box = ed.blankArea.getBoundingClientRect()
    for (let i = 0; i < rows.length; i++) {
      const id = rows[i]!.block.id
      if (!ed.mounted.has(id)) continue
      const el = ed.blockEl(id)
      if (!el) continue
      if (el.getBoundingClientRect().bottom > box.top) return { row: i, offset: 0 }
    }
    return { row: 0, offset: 0 }
  }

  const selectedTerm = (ed: BlockEditor): string => {
    const sel = document.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return ''
    const range = sel.getRangeAt(0)
    if (!ed.container.contains(range.commonAncestorContainer) && !ed.container.contains(range.startContainer)) return ''
    const text = sel.toString().replace(/\s*\n\s*/g, ' ').trim()
    return text.length > 0 && text.length <= 200 ? text : ''
  }

  const buildFields = (
    ed: BlockEditor,
    rows: readonly VisibleRow[],
  ): { fields: FindField[]; ocrHashes: string[] } => {
    const findBlock = (id: string) => ed.store.find(id)
    const assetView = ed.events.assetView ?? assetViewOf
    const below = ed.render.visiblePropsFor(rows.map((r) => r.block))
    const out: FindField[] = []
    const ocrHashes = new Set<string>()
    const addOcrFields = (
      b: Block,
      blockRow: number,
      hash: string,
      context: string,
      anchor: OcrAnchor | null,
      key: string,
      hidden: FindHidden | null,
    ): void => {
      const meta = assetMetaOf(hash)
      if (
        !meta ||
        !eligibleOcr({
          mime: meta.mime,
          size: meta.size,
          ...(meta.w !== undefined ? { w: meta.w } : {}),
          ...(meta.h !== undefined ? { h: meta.h } : {}),
        })
      ) {
        return
      }
      ocrHashes.add(hash)
      const text = deps.ocrTextOf?.(hash)
      if (typeof text !== 'string' || text.trim() === '') return
      text.split('\n').forEach((line, lineIndex) => {
        if (line.trim() === '') return
        out.push({
          blockId: b.id,
          blockRow,
          text: line,
          target: { slot: 'ocr', key, line: lineIndex },
          ocr: { hash, label: context, anchor },
          hidden,
        })
      })
    }
    rows.forEach((r, blockRow) => {
      const b = r.block
      const bodyText = inlineVisibleTextOf(b.content, findBlock, assetView)
      if (bodyText !== '') {
        out.push({ blockId: b.id, blockRow, text: bodyText, target: { slot: 'body' }, ocr: null, hidden: null })
      }
      const inlineContext = plainText(b.content).trim() || blockLabel(b, findBlock)
      for (const run of b.content) {
        if (run.t !== 'asset' || assetRefKindOf(run.asset) !== 'internal') continue
        addOcrFields(
          b,
          blockRow,
          run.asset,
          (run.label ?? '').trim() || inlineContext,
          { kind: 'asset-run', runId: run.id },
          `run:${run.id}`,
          null,
        )
      }
      const embed = isEmbedBlock(b) ? resolveEmbed(b, findBlock) : null
      if (!(embed && embed.status === 'ok')) {
        blockTagChipsOf(b, findBlock).forEach((tag, index) => {
          if (tag.label === '') return
          out.push({
            blockId: b.id,
            blockRow,
            text: tag.label,
            target: { slot: 'tag', tagId: tag.id },
            ocr: null,
            hidden: index >= TAG_CHIPS_SHOWN ? { group: 'tag', anchor: 'tag-count' } : null,
          })
        })
      }
      if (bodyKindOf(b) === 'asset') {
        const source = assetSourceOf(b)
        if (source?.kind === 'owned' && assetRefKindOf(source.hash) === 'internal') {
          const context = plainText(b.content).trim() || blockLabel(b, findBlock)
          addOcrFields(b, blockRow, source.hash, context, { kind: 'asset-body' }, `body:${source.hash}`, null)
        }
      }
      const data = below.get(b.id)
      if (data) {
        const visibleRows = propsLineRowsOf(data, deps.propsLineMode(b.id))
        const visibleIds = new Set(visibleRows.map((row) => row.propId))
        for (const row of data.rows) {
          const rowHidden = !visibleIds.has(row.propId)
          for (const seg of propsLineValueSegmentsOf(row, deps.refLabel)) {
            const hidden: FindHidden | null = rowHidden
              ? { group: 'row', anchor: 'prop-more', label: row.label }
              : seg.part === 'chip' && (seg.index ?? 0) >= PROP_VALUE_CHIPS_SHOWN
                ? { group: 'prop', propId: row.propId, anchor: 'prop-count', label: row.label }
                : seg.part === 'asset' && (seg.index ?? 0) >= PROP_VALUE_ASSETS_SHOWN
                  ? { group: 'prop', propId: row.propId, anchor: 'prop-count', label: row.label }
                  : null
            out.push({
              blockId: b.id,
              blockRow,
              text: seg.text,
              target: {
                slot: 'prop',
                propId: row.propId,
                part: seg.part,
                ...(seg.index !== undefined ? { index: seg.index } : {}),
              },
              ocr: null,
              hidden,
            })
          }
          if (row.kind === 'asset') {
            const refs = assetRefsOf(row.value)
            refs.forEach((ref, index) => {
              if (assetRefKindOf(ref) !== 'internal') return
              const hidden: FindHidden | null = rowHidden
                ? { group: 'row', anchor: 'prop-more', label: row.label }
                : index >= PROP_VALUE_ASSETS_SHOWN
                  ? { group: 'prop', propId: row.propId, anchor: 'prop-count', label: row.label }
                  : null
              addOcrFields(
                b,
                blockRow,
                ref,
                row.label,
                hidden ? null : { kind: 'asset-prop', propId: row.propId, index },
                `prop:${row.propId}:${index}`,
                hidden,
              )
            })
          }
        }
      }
    })
    return { fields: out, ocrHashes: [...ocrHashes] }
  }

  const docKeyOf = (ed: BlockEditor): string =>
    `${(ed.doc.displayProps ?? []).join('\u0001')}\u0002${ed.doc.roots.map((b) => b.id).join(',')}`

  const fieldsFor = (ed: BlockEditor, rows: readonly VisibleRow[], rebuild: boolean): FieldCache => {
    const docKey = docKeyOf(ed)
    if (
      !rebuild &&
      fieldCache &&
      fieldCache.rows === rows &&
      fieldCache.rev === ed.store.revision &&
      fieldCache.docKey === docKey
    ) {
      return fieldCache
    }
    const built = buildFields(ed, rows)
    fieldCache = { rows, rev: ed.store.revision, docKey, fields: built.fields, ocrHashes: built.ocrHashes }
    return fieldCache
  }

  const requestOcrTexts = (hashes: readonly string[]): void => {
    if (hashes.length === 0) return
    if (deps.loadOcrTexts) {
      const toLoad = hashes.filter((hash) => deps.ocrTextOf?.(hash) === undefined && !ocrLoadRequested.has(hash))
      if (toLoad.length > 0) {
        for (const hash of toLoad) {
          ocrLoadRequested.add(hash)
          ocrLoading.add(hash)
        }
        void deps.loadOcrTexts(toLoad).then(
          () => {
            for (const hash of toLoad) ocrLoading.delete(hash)
            scheduleSync(0)
          },
          () => {
            for (const hash of toLoad) {
              ocrLoading.delete(hash)
              ocrLoadRequested.delete(hash)
            }
            scheduleSync(0)
          },
        )
      }
    }
    const toEnsure = hashes.filter(
      (hash) => !ocrEnsureRequested.has(hash) && (deps.ocrTextOf?.(hash) ?? '').trim() === '',
    )
    if (toEnsure.length > 0) {
      for (const hash of toEnsure) ocrEnsureRequested.add(hash)
      deps.ensureOcrTexts?.(toEnsure)
    }
  }

  const chooseActive = (list: readonly FindMatch[], prev: PrevActive | null, anchor: FindAnchor | null): number => {
    if (list.length === 0) return -1
    if (prev) {
      const exact = list.findIndex((m) => {
        const f = fields[m.row]
        return (
          f !== undefined &&
          f.blockId === prev.blockId &&
          sameTarget(f.target, prev.target) &&
          m.start === prev.start &&
          m.end === prev.end
        )
      })
      if (exact >= 0) return exact
    }
    if (anchor) {
      const at = list.findIndex((m) => {
        const f = fields[m.row]
        if (!f) return false
        if (f.blockRow > anchor.row) return true
        if (f.blockRow < anchor.row) return false
        if (f.target.slot === 'body') return m.start >= anchor.offset
        return true
      })
      if (at >= 0) return at
    }
    return 0
  }

  const resetHiddenHits = (): void => {
    hiddenHits = { tags: new Map(), rows: new Map(), props: new Map() }
  }

  const recordHidden = (field: FindField): void => {
    const hidden = field.hidden
    if (!hidden) return
    if (hidden.group === 'tag') {
      hiddenHits.tags.set(field.blockId, (hiddenHits.tags.get(field.blockId) ?? 0) + 1)
      return
    }
    if (hidden.group === 'row') {
      hiddenHits.rows.set(field.blockId, (hiddenHits.rows.get(field.blockId) ?? 0) + 1)
      return
    }
    if (hidden.propId !== undefined) {
      let byProp = hiddenHits.props.get(field.blockId)
      if (!byProp) {
        byProp = new Map()
        hiddenHits.props.set(field.blockId, byProp)
      }
      byProp.set(hidden.propId, (byProp.get(hidden.propId) ?? 0) + 1)
    }
  }

  const recompute = (
    rows: readonly VisibleRow[],
    anchorAt: FindAnchor | null,
    prev: PrevActive | null,
  ): void => {
    const ed = target
    if (!ed) return
    const rebuild = forceRecompute
    forceRecompute = false
    const cache = fieldsFor(ed, rows, rebuild)
    fields = cache.fields
    currentOcrHashes = cache.ocrHashes
    requestOcrTexts(currentOcrHashes)
    resetHiddenHits()
    const input: FindRow[] = fields.map((f) => ({ blockId: f.blockId, text: f.text }))
    const result = findMatchesInRows(input, term, flags)
    if (!result.ok) {
      error = result.reason
      matches = []
      active = -1
      spansByRow = new Map()
      revealOverlay.hide()
      syncBar()
      return
    }
    error = null
    matches = result.matches
    spansByRow = new Map()
    for (const m of matches) {
      let arr = spansByRow.get(m.row)
      if (!arr) {
        arr = []
        spansByRow.set(m.row, arr)
      }
      arr.push({ start: m.start, end: m.end })
      const f = fields[m.row]
      if (f) recordHidden(f)
    }
    const anchor = prev ? (anchorFromPrev(rows, prev) ?? anchorAt) : anchorAt
    active = chooseActive(matches, prev, anchor)
    syncBar()
  }

  const fieldHost = (ed: BlockEditor, f: FindField): HTMLElement | null => {
    if (f.hidden || !ed.mounted.has(f.blockId)) return null
    return targetHost(ed, f.blockId, f.target)
  }

  const hiddenAnchor = (ed: BlockEditor, f: FindField): HTMLElement | null => {
    const hidden = f.hidden
    if (!hidden) return null
    const row = ed.blockEl(f.blockId)
    if (!row) return null
    if (hidden.anchor === 'tag-count') {
      return rowTagsOf(row)?.querySelector(':scope > .tag-count') ?? null
    }
    const line = row.querySelector<HTMLElement>(':scope > .blk-props-line')
    if (!line) return null
    if (hidden.anchor === 'prop-more') {
      return line.querySelector(':scope > .blk-prop-more[data-prop-expand]')
    }
    const pairs = Array.from(line.querySelectorAll<HTMLElement>(':scope > .blk-prop'))
    const pair = pairs.find((p) => p.dataset.propId === hidden.propId)
    return (
      pair?.querySelector(':scope > .blk-prop-value > .blk-prop-count') ??
      pair?.querySelector(':scope > .blk-prop-value') ??
      line.querySelector(':scope > .blk-prop-more[data-prop-expand]') ??
      null
    )
  }

  const ocrAnchor = (ed: BlockEditor, f: FindField): HTMLElement | null => {
    const anchor = f.ocr?.anchor
    if (!anchor) return null
    const row = ed.blockEl(f.blockId)
    if (!row) return null
    if (anchor.kind === 'asset-body') {
      return (
        row.querySelector(':scope > .blk-asset-body .asset-figure') ??
        row.querySelector(':scope > .blk-asset-body')
      )
    }
    if (anchor.kind === 'asset-run') {
      const atoms = row.querySelectorAll<HTMLElement>(':scope > .tx .atom[data-asset-hash]')
      return Array.from(atoms).find((atom) => atom.dataset.atomId === anchor.runId) ?? null
    }
    const pairs = Array.from(row.querySelectorAll<HTMLElement>(':scope > .blk-props-line > .blk-prop'))
    const pair = pairs.find((p) => p.dataset.propId === anchor.propId)
    const thumbs = pair?.querySelectorAll<HTMLElement>(':scope > .blk-prop-value .prop-asset-thumb') ?? []
    return Array.from(thumbs).find((thumb) => thumb.dataset.valueIndex === String(anchor.index)) ?? null
  }

  const ocrAnchorOf = (ed: BlockEditor, f: FindField): HTMLElement | null =>
    f.ocr ? (f.hidden ? hiddenAnchor(ed, f) : ocrAnchor(ed, f)) : null

  const ocrLabelOf = (f: FindField): string => {
    const raw = f.ocr?.label ?? ''
    return [t('ui.search.via.ocr'), raw].filter((x) => x !== '').join(' · ')
  }

  const paintHiddenHints = (ed: BlockEditor): void => {
    for (const el of ed.container.querySelectorAll<HTMLElement>('[data-find-hit]')) {
      el.removeAttribute('data-find-hit')
    }
    const activeField =
      active >= 0 && matches[active] ? fields[matches[active]!.row] : undefined
    const activeHidden = activeField?.hidden ?? null
    const activeBlock = activeField?.blockId
    for (const [blockId, count] of hiddenHits.tags) {
      const left = count - (activeHidden?.group === 'tag' && activeBlock === blockId ? 1 : 0)
      if (left <= 0) continue
      rowTagsOf(ed.blockEl(blockId))?.querySelector(':scope > .tag-count')?.setAttribute('data-find-hit', '1')
    }
    for (const [blockId, count] of hiddenHits.rows) {
      const left = count - (activeHidden?.group === 'row' && activeBlock === blockId ? 1 : 0)
      if (left <= 0) continue
      ed
        .blockEl(blockId)
        ?.querySelector(':scope > .blk-props-line > .blk-prop-more[data-prop-expand]')
        ?.setAttribute('data-find-hit', '1')
    }
    for (const [blockId, byProp] of hiddenHits.props) {
      const row = ed.blockEl(blockId)
      if (!row) continue
      const line = row.querySelector<HTMLElement>(':scope > .blk-props-line')
      if (!line) continue
      const pairs = Array.from(line.querySelectorAll<HTMLElement>(':scope > .blk-prop'))
      for (const [propId, count] of byProp) {
        const activeSameProp =
          activeHidden?.group === 'prop' && activeBlock === blockId && activeHidden.propId === propId
        if (count - (activeSameProp ? 1 : 0) <= 0) continue
        const pair = pairs.find((p) => p.dataset.propId === propId)
        pair?.querySelector(':scope > .blk-prop-value > .blk-prop-count')?.setAttribute('data-find-hit', '1')
      }
    }
  }

  const textNodesOf = (root: HTMLElement): Text[] => {
    const nodes: Text[] = []
    const walk = (n: Node): void => {
      if (n.nodeType === Node.TEXT_NODE) {
        nodes.push(n as Text)
        return
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return
      const el = n as HTMLElement
      if (el.classList.contains('tag-chip-caret')) return
      for (const child of Array.from(el.childNodes)) walk(child)
    }
    for (const child of Array.from(root.childNodes)) walk(child)
    return nodes
  }

  const tagListRanges = (cur: FindMatch | null): { all: Range[]; current: Range[] } => {
    const all: Range[] = []
    const current: Range[] = []
    if (term === '' || !cur) return { all, current }
    const compiled = compileFind(term, flags)
    if (!compiled.ok) return { all, current }
    const curField = fields[cur.row]
    const activeTag =
      curField?.target.slot === 'tag'
        ? { blockId: curField.blockId, tagId: curField.target.tagId, start: cur.start, end: cur.end }
        : null
    for (const list of document.querySelectorAll<HTMLElement>('.tag-list[data-tag-list-for]')) {
      const hostId = list.dataset.tagListFor
      for (const chip of list.querySelectorAll<HTMLElement>('.tag-chip[data-tag-id]')) {
        const nodes = textNodesOf(chip)
        let base = 0
        for (const node of nodes) {
          for (const span of compiled.scan(node.data)) {
            const range = document.createRange()
            range.setStart(node, span.start)
            range.setEnd(node, span.end)
            const start = base + span.start
            const end = base + span.end
            if (
              activeTag &&
              hostId === activeTag.blockId &&
              chip.dataset.tagId === activeTag.tagId &&
              start === activeTag.start &&
              end === activeTag.end
            ) {
              current.push(range)
            } else {
              all.push(range)
            }
          }
          base += node.data.length
        }
      }
    }
    return { all, current }
  }

  const ocrPanelRanges = (cur: FindMatch | null): { all: Range[]; current: Range[] } => {
    const all: Range[] = []
    const current: Range[] = []
    if (term === '') return { all, current }
    const compiled = compileFind(term, flags)
    if (!compiled.ok) return { all, current }
    const panel = Array.from(document.querySelectorAll<HTMLElement>('.ocr-panel[data-ocr-hash]')).find(
      (el) => !el.classList.contains('is-out'),
    )
    if (!panel) return { all, current }
    const body = panel.querySelector<HTMLElement>('.ocr-panel-text')
    if (!body || body.classList.contains('is-empty')) return { all, current }
    const hash = panel.dataset.ocrHash ?? ''
    const full = body.textContent ?? ''
    const curField = cur ? fields[cur.row] : undefined
    let activeStart = -1
    let activeEnd = -1
    if (
      cur &&
      curField?.ocr &&
      curField.ocr.hash === hash &&
      curField.target.slot === 'ocr'
    ) {
      const lines = full.split(String.fromCharCode(10))
      const lineIndex = curField.target.line
      if (lineIndex >= 0 && lineIndex < lines.length && lines[lineIndex] === curField.text) {
        let start = 0
        for (let i = 0; i < lineIndex; i++) start += lines[i]!.length + 1
        activeStart = start + cur.start
        activeEnd = start + cur.end
      }
    }
    let base = 0
    for (const node of textNodesOf(body)) {
      for (const span of compiled.scan(node.data)) {
        const range = document.createRange()
        range.setStart(node, span.start)
        range.setEnd(node, span.end)
        const start = base + span.start
        const end = base + span.end
        if (activeStart >= 0 && start === activeStart && end === activeEnd) current.push(range)
        else all.push(range)
      }
      base += node.data.length
    }
    return { all, current }
  }

  const paint = (): void => {
    const ed = target
    if (!open || !ed) return
    for (const el of ed.container.querySelectorAll<HTMLElement>('[data-find-current-asset]')) {
      el.removeAttribute('data-find-current-asset')
    }
    const all: FindPaintTarget[] = []
    for (const [rowIndex, spans] of spansByRow) {
      const f = fields[rowIndex]
      // 收起的命中不在 DOM 里；OCR 走资产浮注，只在当前命中时展示
      if (!f || f.hidden || f.ocr) continue
      const el = fieldHost(ed, f)
      if (!el) continue
      all.push({ el, slot: paintSlotOf(f), spans })
    }
    const cur = activeMatch()
    const listed = tagListRanges(cur)
    const panel = ocrPanelRanges(cur)
    const allRanges = all.length > 0 ? paintFindSpans(all, FIND_ALL_KEY, { bgVar: '--ui-hit-bg' }) : []
    if (all.length === 0) clearHits(FIND_ALL_KEY)
    if (listed.all.length > 0 || panel.all.length > 0) {
      setHighlight(FIND_ALL_KEY, [...allRanges, ...listed.all, ...panel.all], { bgVar: '--ui-hit-bg' })
    }
    const currentRanges: Range[] = []
    let currentAsset: HTMLElement | null = null
    if (cur) {
      const f = fields[cur.row]
      if (f?.ocr) {
        if (panel.current.length > 0) {
          revealOverlay.hide()
        } else {
          const anchor = ocrAnchorOf(ed, f)
          const range = anchor
            ? revealOverlay.show(
                {
                  text: f.text,
                  label: ocrLabelOf(f),
                  matchStart: cur.start,
                  matchEnd: cur.end,
                  kind: 'ocr',
                },
                anchor,
                ed.blankArea,
                bar?.root ?? null,
              )
            : null
          if (range) {
            currentRanges.push(range)
            if (!f.hidden) currentAsset = anchor
          } else {
            revealOverlay.hide()
          }
        }
      } else if (f?.hidden) {
        // 可见的展开面（如 +N 列表）已经承载了当前命中 ⇒ 不再叠浮注，避免两处同讲一件事
        if (listed.current.length > 0) {
          revealOverlay.hide()
        } else {
          const anchor = hiddenAnchor(ed, f)
          const range = anchor
            ? revealOverlay.show(
                {
                  text: f.text,
                  ...(f.hidden.label !== undefined ? { label: f.hidden.label } : {}),
                  matchStart: cur.start,
                  matchEnd: cur.end,
                  kind: f.hidden.group === 'tag' ? 'tag' : 'prop',
                },
                anchor,
                ed.blankArea,
                bar?.root ?? null,
              )
            : null
          if (range) currentRanges.push(range)
          else revealOverlay.hide()
        }
      } else {
        revealOverlay.hide()
        const el = f ? fieldHost(ed, f) : null
        const range = el ? rangeAtDisplaySpan(el, { start: cur.start, end: cur.end }, paintSlotOf(f)) : null
        if (range) currentRanges.push(range)
      }
    } else {
      revealOverlay.hide()
    }
    currentRanges.push(...listed.current, ...panel.current)
    if (currentAsset) currentAsset.setAttribute('data-find-current-asset', '1')
    if (currentRanges.length > 0) {
      setHighlight(FIND_CURRENT_KEY, currentRanges, {
        bgVar: '--ui-find-current-bg',
        decorationVar: '--ui-accent',
      })
    } else {
      clearHits(FIND_CURRENT_KEY)
    }
    paintHiddenHints(ed)
  }

  const revealActive = (): void => {
    const ed = target
    const m = activeMatch()
    if (!ed || !m) return
    const f = fields[m.row]
    if (!f) return
    // 懒加载（日记流下滚追加）会让编辑器重排窗口；短时间内若目标被卸掉，重做一次定位
    seekBlock = f.blockId
    seekUntil = Date.now() + 700
    if (!ed.blockEl(f.blockId)) ed.applyWindow(f.blockId)
    const area = ed.blankArea
    const box = area.getBoundingClientRect()
    const ocrTarget = f.ocr ? ocrAnchorOf(ed, f) : null
    const host = f.hidden || f.ocr ? null : fieldHost(ed, f)
    const range = host ? rangeAtDisplaySpan(host, { start: m.start, end: m.end }, paintSlotOf(f)) : null
    const rect =
      range?.getClientRects()[0] ?? range?.getBoundingClientRect() ?? ocrTarget?.getBoundingClientRect() ?? null
    const row = ed.blockEl(f.blockId)
    const rowH = row && row.getBoundingClientRect().height > 0 ? row.getBoundingClientRect().height : 24
    /**
     * 虚拟化窗口按行数收口：跳转后把目标放在靠上处，顶部那一行的窗口才能盖住它
     * （放在视口中线时，小半径窗口会被滚动联动的换窗挪走，目标行随即卸载）。
     */
    const desiredTop = ed.virtualize
      ? Math.min(box.height * 0.3, Math.max(0, ed.radius - 4) * rowH)
      : box.height * 0.42
    const scrollable = area.scrollHeight > area.clientHeight
    if (rect && rect.height > 0) {
      const margin = Math.min(96, box.height * 0.25)
      if (scrollable && (rect.top < box.top + margin || rect.bottom > box.bottom - margin)) {
        const nextTop = area.scrollTop + rect.top - box.top - desiredTop
        area.scrollTop = Math.max(0, Math.min(area.scrollHeight - area.clientHeight, nextTop))
      } else if (!scrollable) {
        row?.scrollIntoView({ block: 'center' })
      }
    } else if (row) {
      if (scrollable) {
        const nextTop = area.scrollTop + row.getBoundingClientRect().top - box.top - desiredTop
        area.scrollTop = Math.max(0, Math.min(area.scrollHeight - area.clientHeight, nextTop))
      } else {
        row.scrollIntoView({ block: 'center' })
      }
    }
    paint()
    if (paintRaf === 0) {
      paintRaf = requestAnimationFrame(() => {
        paintRaf = 0
        if (open) paint()
      })
    }
  }

  const refreshForQuery = (): void => {
    const ed = target
    if (!ed) return
    const rows = ed.rows()
    const prev = capturePrev()
    const anchorAt = prev ? (anchorFromPrev(rows, prev) ?? viewAnchor(ed, rows)) : viewAnchor(ed, rows)
    lastRows = rows
    lastRevision = ed.store.revision
    lastDocKey = docKeyOf(ed)
    recompute(rows, anchorAt, prev)
    paint()
    if (term !== '' && matches.length > 0) revealActive()
  }

  const step = (dir: 1 | -1): void => {
    if (!open || matches.length === 0) return
    active = active < 0 ? (dir > 0 ? 0 : matches.length - 1) : (active + dir + matches.length) % matches.length
    syncBar()
    paint()
    revealActive()
  }

  const close = (): void => {
    if (!open) return
    if (deps.layers.toolPopoverOpen()) deps.layers.closeToolPopover()
    else teardownSession()
  }

  const teardownSession = (): void => {
    if (!open) return
    open = false
    if (syncTimer !== null) {
      window.clearTimeout(syncTimer)
      syncTimer = null
    }
    if (paintRaf !== 0) {
      cancelAnimationFrame(paintRaf)
      paintRaf = 0
    }
    teardown?.()
    teardown = null
    clearHits(FIND_ALL_KEY)
    clearHits(FIND_CURRENT_KEY)
    revealOverlay.destroy()
    if (target) {
      for (const el of target.container.querySelectorAll<HTMLElement>('[data-find-hit]')) {
        el.removeAttribute('data-find-hit')
      }
      for (const el of target.container.querySelectorAll<HTMLElement>('[data-find-current-asset]')) {
        el.removeAttribute('data-find-current-asset')
      }
    }
    bar = null
    target = null
    matches = []
    resetHiddenHits()
    fields = []
    fieldCache = null
    spansByRow = new Map()
    active = -1
    error = null
    lastRows = null
    lastRevision = -1
    lastDocKey = ''
    sessionEpoch = -1
    currentOcrHashes = []
    ocrLoading.clear()
    ocrLoadRequested.clear()
    ocrEnsureRequested.clear()
    forceRecompute = false
    seekBlock = null
    seekUntil = 0
  }

  const sync = (): void => {
    const ed = target
    if (!open || !ed) return
    if (!ed.container.isConnected || ed.container.getClientRects().length === 0) {
      close()
      return
    }
    const active = deps.getEditor()
    if (sessionEpoch !== ed.viewEpoch || (active && active !== ed)) {
      close()
      return
    }
    const rows = ed.rows()
    const rev = ed.store.revision
    const docKey = docKeyOf(ed)
    if (!forceRecompute && rows === lastRows && rev === lastRevision && docKey === lastDocKey) {
      paint()
      return
    }
    const prev = capturePrev()
    const anchorAt = viewAnchor(ed, rows)
    lastRows = rows
    lastRevision = rev
    lastDocKey = docKey
    recompute(rows, anchorAt, prev)
    paint()
    if (seekBlock !== null && Date.now() <= seekUntil && activeMatch()?.blockId === seekBlock && !ed.blockEl(seekBlock)) {
      revealActive()
    }
  }

  const scheduleSync = (delay = 60): void => {
    if (!open || syncTimer !== null) return
    syncTimer = window.setTimeout(() => {
      syncTimer = null
      sync()
    }, delay)
  }

  const schedulePaint = (): void => {
    if (!open || paintRaf !== 0) return
    paintRaf = requestAnimationFrame(() => {
      paintRaf = 0
      if (open) paint()
    })
  }

  const attach = (ed: BlockEditor): (() => void) => {
    const offStore = ed.store.subscribe(() => scheduleSync())
    const offView = ed.onViewChange(() => close())
    const onFocusIn = (): void => {
      if (!open || !target) return
      const active = deps.getEditor()
      if (active && active !== target) close()
    }
    document.addEventListener('focusin', onFocusIn)
    // 资产状态（同步中／缺失／就绪）会改变芯片上显示的字，不走 store 版本号
    const offAssets = onAssetsChange(() => {
      forceRecompute = true
      fieldCache = null
      scheduleSync()
    })
    // 块下属性行的排法（摘要/清单）决定哪几行/几条值可见
    const offPropsMode = onPropsLineModeChange(() => {
      forceRecompute = true
      fieldCache = null
      scheduleSync()
    })
    const offOcr = deps.subscribeOcr?.(() => {
      forceRecompute = true
      fieldCache = null
      scheduleSync(0)
    })
    const onScroll = (): void => schedulePaint()
    ed.blankArea.addEventListener('scroll', onScroll, { passive: true })
    const watcher = new MutationObserver(() => {
      schedulePaint()
      scheduleSync()
    })
    watcher.observe(ed.container, { childList: true, subtree: true })
    // `.tag-list` 浮层直接挂 body（瞬时层），打开/关闭要重画列表内的命中高亮
    const listWatcher = new MutationObserver(() => schedulePaint())
    listWatcher.observe(document.body, { childList: true })
    const attrWatcher = new MutationObserver(() => scheduleSync(0))
    attrWatcher.observe(ed.blankArea, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] })
    const host = ed.blankArea.parentElement
    if (host) attrWatcher.observe(host, { childList: true })
    const resizer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            scheduleSync(0)
            deps.layers.reflowPopover()
          })
    resizer?.observe(ed.blankArea)
    return () => {
      offStore()
      offView()
      document.removeEventListener('focusin', onFocusIn)
      offAssets()
      offPropsMode()
      offOcr?.()
      ed.blankArea.removeEventListener('scroll', onScroll)
      watcher.disconnect()
      listWatcher.disconnect()
      attrWatcher.disconnect()
      resizer?.disconnect()
    }
  }

  const openFind = (): boolean => {
    const ed = pickEditor()
    if (!ed) return false
    if (open) {
      if (target === ed && sessionEpoch === ed.viewEpoch) {
        bar?.focusAndSelect()
        return true
      }
      close()
    }
    const preselected = selectedTerm(ed)
    if (preselected !== '') term = preselected
    const rows = ed.rows()
    lastRows = rows
    lastRevision = ed.store.revision
    lastDocKey = docKeyOf(ed)
    target = ed
    open = true
    sessionEpoch = ed.viewEpoch
    fieldCache = null
    forceRecompute = false
    const widget = new FindBar(
      {
        onTerm: (value) => {
          term = value
          refreshForQuery()
        },
        onToggle: (key: FindFlagKey) => {
          flags = { ...flags, [key]: !flags[key] }
          refreshForQuery()
        },
        onNext: () => step(1),
        onPrev: () => step(-1),
        onClose: () => close(),
      },
      { term, flags },
    )
    bar = widget
    const initialAnchor = viewAnchor(ed, rows)
    recompute(rows, initialAnchor, null)
    deps.layers.openToolPopover(
      (box) => {
        box.classList.add('find-bar-popover')
        box.appendChild(widget.root)
      },
      () => {
        const view = target?.blankArea.getBoundingClientRect()
        if (!view) return null
        return new DOMRect(view.left, view.top, view.width, 0)
      },
      () => teardownSession(),
      {
        placement: 'below',
        align: 'right',
        focusTarget: () => (bar?.input.isConnected ? bar.input : null),
      },
    )
    widget.focusAndSelect()
    teardown = attach(ed)
    paint()
    if (term !== '' && matches.length > 0) revealActive()
    return true
  }

  return { open: openFind, close, isOpen: () => open }
}
