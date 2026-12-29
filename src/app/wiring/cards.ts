/**
 * **闪卡装配**：全库卡片清单、一轮复习、管理动作，和它们的两个落脚处（悬浮窗、页签）。
 *
 * 复习写库只经过这里：不进笔记撤销、不改修改时间（见 `core/cards/write.ts`）。
 */
import { blockLabel } from '../../core/relations/ref.ts'
import { t } from '../../core/infra/msg.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { hasLiveChildren, isDeleted, type Block } from '../../core/model/model.ts'
import type { BlockStore } from '../../core/model/store.ts'
import { isJournal, journalDateLabel, dateOfMs, dayStartMs, shiftISO } from '../../core/identity/journal.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import { mkAnno, plainLen, type Run } from '../../core/model/runs.ts'
import { ensureNoteInTx } from '../../core/kb/ensure-note.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import { cardsOf, contextRunsOf } from '../../core/cards/card.ts'
import { MASKS_PROP, QUIZ_PROP, masksOf, patchQuiz, quizRestOf } from '../../core/cards/masks.ts'
import { CARD_GROUPS, groupCards, rowsOfGroup, type CardGroup, type CardGroupBy, type DocNode } from '../../core/cards/groups.ts'
import type { CardPrefs } from '../../core/cards/prefs.ts'
import { countsOf, dueByHome, newLeft, queueOf, rowsIn, totalByHome, type CardCounts, type CardMode, type CardScope, type ScopeEnv } from '../../core/cards/queue.ts'
import { reviewsOf, type CardSwitch, type RecallGrade, type Review } from '../../core/cards/record.ts'
import { cardRowsOf, learnStateOf, type CardRow } from '../../core/cards/rows.ts'
import { gradeMemory, dueFrom } from '../../core/cards/schedule.ts'
import { currentCard, graded, reconcileSession, reveal, showMore, skip, startSession, stepBack, type Session } from '../../core/cards/session.ts'
import { addReview, dropReview, setCardFix, setCardFlag } from '../../core/cards/write.ts'
import type { TxRun } from '../commands/types.ts'
import type { Layers, Row } from '../../ui/overlay/layers.ts'
import { CardFace, type CardPage } from '../../ui/cards/card-face.ts'
import { gapText, dueText } from '../../ui/cards/card-text.ts'
import { openMaskEditor } from '../../ui/cards/mask-editor.ts'
import type { CardBatch } from '../../ui/cards/manage-view.ts'
import type { CardEditHandle, ShownCard } from '../../ui/cards/review-view.ts'
import type { CardNoteLinks } from '../../ui/cards/note-links.ts'
import { sameScope } from '../../ui/cards/scope-picker.ts'

export interface CardsWiringDeps {
  kb: MemoryKb
  store: BlockStore
  /** 不进撤销、不触发自动化的写 */
  runQuiet: TxRun
  flushReview: () => Promise<boolean>
  /** 普通编辑：进撤销，写完重画 */
  runEdit: (fn: Parameters<TxRun>[0]) => void
  /** 这一块的图片地址；不是图、或字节不在 ⇒ null */
  imageOf: (b: Block) => string | null
  /** 只装了一部分块时，全库清单要问宿主；整库都在内存里就没有它 */
  ask: ((retention: number, known: string | null) => Promise<{ tag: string; rows?: CardRow[] } | null>) | null
  prefs: () => Prefs
  scheduleDeviceSave: () => void
  ensureDoc: (ids: readonly string[]) => Promise<void>
  /** 资料库的目录 */
  docs: () => readonly DocNode[]
  tagName: (id: string) => string | undefined
  layers: () => Layers
  openBlock: (id: string) => void
  openTab: () => void
  closeTab: () => void
  drawRuns: (block: Block, runs: readonly Run[], into: HTMLElement) => void
  drawBlock: (block: Block, into: HTMLElement) => () => void
  editBlock: (blockId: string, into: HTMLElement, focus?: boolean) => CardEditHandle
  drawNoteRefs: CardNoteLinks
  /** 数字变了：角标、标题旁的入口跟着重画 */
  onCounts: () => void
}

export type CardsOpen = { scopes?: readonly CardScope[]; page?: CardPage; mode?: CardMode; place?: 'float' | 'tab' }

const GROUP_LABEL = {
  doc: 'ui.card.byDoc',
  tag: 'ui.card.byTag',
  due: 'ui.card.byDue',
  at: 'ui.card.byAt',
  created: 'ui.card.byCreated',
  none: 'ui.card.byNone',
} as const satisfies Record<CardGroupBy, string>

/** 库安静下来多久再去问一次清单：打字途中不必每个字都问 */
const SETTLE_MS = 700

export function setupCards(d: CardsWiringDeps) {
  const now = (): number => Date.now()
  let rows: CardRow[] = []
  const byId = new Map<string, CardRow>()
  const countByBlock = new Map<string, number>()
  let tag: string | null = null
  let timer = 0
  let dueTimer = 0
  let openSeq = 0
  let grading = false
  const unconfirmed = new Map<string, Review>()
  let page: CardPage = 'review'
  let scopes: readonly CardScope[] = [{ k: 'all' }]
  let session: Session | null = null
  let shown: ShownCard | null = null
  let face: CardFace | null = null
  /** 打开时清单还没回来：回来后按这个范围开始 */
  let ready: Promise<void> | null = null

  const conf = (): CardPrefs => d.prefs().cardPrefs
  const patch = (p: Partial<CardPrefs>): void => {
    Object.assign(d.prefs().cardPrefs, p)
    d.scheduleDeviceSave()
  }

  /* ------------------------------------------------------------ 清单 */

  const nextDue = (list: readonly CardRow[], at: number): CardRow | undefined => {
    let next: CardRow | undefined
    let first = Infinity
    for (const r of list) {
      if (r.paused || !r.memory) continue
      const due = dueFrom(r.memory)
      if (due > at && due < first) { first = due; next = r }
    }
    return next
  }
  // 分钟到期和跨天不依赖写库事件；只设一个计时器，窗口留在完成页也能继续。
  const armDue = (): void => {
    window.clearTimeout(dueTimer)
    if (!rows.length) return
    const at = now()
    const next = nextDue(rows, at)
    const wake = Math.min(dayStartMs(shiftISO(dateOfMs(at), 1)), next?.memory ? dueFrom(next.memory) : Infinity)
    dueTimer = window.setTimeout(() => {
      d.onCounts()
      if (face?.shown && !face.isEditing && (page === 'manage' || session?.face.t === 'done')) face.refresh()
      armDue()
    }, Math.max(1, wake - at))
  }
  const setRows = (next: CardRow[]): void => {
    rows = next
    byId.clear()
    countByBlock.clear()
    for (const r of next) {
      byId.set(r.id, r)
      countByBlock.set(r.block, (countByBlock.get(r.block) ?? 0) + 1)
    }
    armDue()
    d.onCounts()
  }

  const pull = async (): Promise<void> => {
    if (d.ask) {
      const got = await d.ask(conf().retention, tag)
      if (!got) return
      tag = got.tag
      if (got.rows) setRows(got.rows)
      else d.onCounts() // 文档目录移动或克隆也会影响范围统计。
      return
    }
    const find = (id: string): Block | undefined => d.kb.get(id)
    setRows(cardRowsOf(d.store.blocks, conf().retention, find, (b) => blockLabel(b, find)))
  }

  const refresh = async (): Promise<void> => {
    window.clearTimeout(timer)
    timer = 0
    await pull()
    if (!face?.shown || face.isEditing || grading) return
    if (page === 'review') await loadShown()
    face.refresh()
  }
  const soon = (): void => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => void refresh(), SETTLE_MS)
  }
  const cardsChanged = (id: string): boolean => {
    const block = d.store.find(id)
    if (!block) return countByBlock.has(id)
    const live = cardsOf(block, d.kb.parentOf(id)?.children ?? d.store.blocks)
    return live.length !== (countByBlock.get(id) ?? 0) || live.some((c) => byId.get(c.id)?.block !== id)
  }
  d.store.subscribe((_source, ids) => {
    // 事务通知早于宿主写入排队。等本笔入队再读，删卡后的连续输入不能推迟角标更新。
    if (ids?.some(cardsChanged)) queueMicrotask(() => void refresh())
    else soon()
  })
  soon()

  const env = (): ScopeEnv => ({ docsUnder })
  const docsUnder = (id: string): string[] => {
    const out: string[] = []
    const walk = (n: DocNode, on: boolean): void => {
      const mine = on || n.id === id
      if (mine) out.push(n.id)
      for (const k of n.kids) walk(k, mine)
    }
    for (const n of d.docs()) walk(n, false)
    return out.length > 0 ? out : [id]
  }
  const left = (): number => newLeft(rows, conf().newPerDay, now())
  const countIn = (s: readonly CardScope[]): CardCounts => countsOf(rowsIn(rows, s, env()), left(), now())
  const dueOf = (list: readonly CardRow[]): number => {
    const c = countsOf(list, left(), now())
    return c.due + c.fresh
  }

  /* ------------------------------------------------------------ 一轮复习 */

  /** 卡的正文要整篇装：标题卡的答案在它后面的平级行里 */
  const loadCard = async (id: string): Promise<ShownCard | null> => {
    const row = byId.get(id)
    if (!row) return null
    await d.ensureDoc([row.home])
    if (!d.kb.get(row.block)) await d.ensureDoc([row.block])
    const block = d.kb.get(row.block)
    if (!block || isDeleted(block)) return null
    const path = d.kb.pathOf(block.id)
    const parent = path[path.length - 2]
    const card = cardsOf(block, parent ? parent.children : d.store.blocks).find((c) => c.id === id)
    if (!card) return null
    // 上一行自己也是卡：只带它的题目，答案留给它自己那一张
    const nameOf = (b: Block): string => docTitle(b.id) ?? labelOf({ ...b, content: [...contextRunsOf(b)] })
    const hung = parent !== undefined && parent.id !== row.home && !isJournal(parent) && path.length > 2
    const above = path.slice(0, hung ? -2 : -1).map(nameOf)
    if (row.notes) await d.ensureDoc(row.notes)
    const notes = (row.notes ?? []).map((n) => d.kb.get(n)).filter((n): n is Block => n !== undefined && !isDeleted(n))
    const browse = session?.mode === 'order' && row.memory !== undefined && dueFrom(row.memory) > now()
    return { card, row, path: [...folderPath(row.home), ...above].filter((x) => x !== ''), above: hung ? nameOf(parent) : null, notes, browse }
  }

  /** 资料库里的上级文档名（外 → 内，不含自己） */
  const folderPath = (home: string): string[] => {
    const hit = (nodes: readonly DocNode[], trail: string[]): string[] | null => {
      for (const n of nodes) {
        if (n.id === home) return trail
        const deep = hit(n.kids, [...trail, n.title])
        if (deep) return deep
      }
      return null
    }
    return hit(d.docs(), []) ?? []
  }

  /** 资料库的文档用资料库里的名字：没起名的那篇，别处叫「未命名文档」，这里不能又叫「无标题」 */
  const docTitle = (id: string): string | undefined => {
    const hit = (nodes: readonly DocNode[]): string | undefined => {
      for (const n of nodes) {
        const got = n.id === id ? n.title : hit(n.kids)
        if (got !== undefined) return got
      }
      return undefined
    }
    return hit(d.docs())
  }

  let loadSeq = 0
  /** 把眼前这张装好；卡已经不在了就跳到下一张 */
  const loadShown = async (): Promise<void> => {
    const seq = ++loadSeq
    if (session) session = reconcileSession(session, (id) => {
      const row = byId.get(id)
      return row !== undefined && !row.paused
    }, now())
    for (;;) {
      const id = session ? currentCard(session) : null
      if (id === null) {
        shown = null
        return
      }
      const got = await loadCard(id)
      if (seq !== loadSeq) return
      if (got) {
        shown = got
        return
      }
      session = reconcileSession(session!, (key) => key !== id, now())
    }
  }

  const go = async (next: Session): Promise<void> => {
    const same = session !== null && currentCard(session) === currentCard(next)
    session = next
    if (!same) shown = null
    await loadShown()
    face?.render()
  }

  const start = async (): Promise<void> => {
    const queue = queueOf(rows, { mode: conf().mode, now: now(), left: left(), env: env(), scopes })
    await go(startSession(conf().mode, queue.map((r) => r.id), now()))
  }

  /** 只换这几张的那几格，不等下一次全库清单 */
  const patchRows = (ids: readonly string[], change: (r: CardRow) => Partial<CardRow>): void => {
    const hit = new Set(ids)
    setRows(
      rows.map((r) => {
        if (!hit.has(r.id)) return r
        const next = { ...r, ...change(r) }
        for (const k of Object.keys(next) as (keyof CardRow)[]) if (next[k] === undefined) delete next[k]
        return next
      }),
    )
  }
  const syncRows = (ids: readonly string[]): void =>
    patchRows(ids, (r) => {
      const block = d.kb.get(r.block)
      if (!block) return {}
      const mine = reviewsOf(block).filter((x) => x.card === r.id)
      return { memory: undefined, at: undefined, first: undefined, ...learnStateOf(mine, conf().retention) }
    })

  const addNote = (): string | null => {
    if (!shown) return null
    const block = d.kb.get(shown.card.block.id)
    if (!block) return null
    const len = plainLen(block.content)
    const anno = len > 0 ? mkAnno(block.content, 0, len) : { id: uuidv7Hex(), range: { start: 0, end: 0 } }
    if (!anno) return null
    let id = ''
    d.runEdit((tx) => {
      tx.setAnnos(block.id, [...(block.annos ?? []), anno])
      id = ensureNoteInTx(d.store.blocks, [{ block: block.id, anno: anno.id }], tx).id
    })
    const note = d.kb.get(id)
    if (!note || !shown || shown.card.block.id !== block.id) return null
    shown = { ...shown, notes: [...shown.notes, note] }
    patchRows(rows.filter((r) => r.block === block.id).map((r) => r.id), (r) => ({ notes: [...(r.notes ?? []), note.id] }))
    return note.id
  }

  const grade = async (g: RecallGrade): Promise<void> => {
    if (grading || !session || !shown || session.face.t !== 'answer' || session.face.card !== shown.card.id) return
    const { card } = shown
    const before = session
    const block = d.kb.get(card.block.id)
    if (!block || !byId.has(card.id) || byId.get(card.id)?.paused) { await refresh(); return }
    const peers = d.kb.parentOf(block.id)?.children ?? d.store.blocks
    if (!cardsOf(block, peers).some((c) => c.id === card.id)) { await refresh(); return }
    const hasReview = (id: string): boolean => {
      const live = d.kb.get(block.id)
      return !!live && reviewsOf(live).some((r) => r.id === id)
    }
    grading = true
    face?.setGrading(true)
    try {
      let result = unconfirmed.get(card.id)
      if (!result || !hasReview(result.id)) {
        result = d.runQuiet((tx) => addReview(tx, block, card.id, g, now(), conf().retention)).result
        unconfirmed.set(card.id, result)
      } else if (result.grade !== g) {
        d.layers().toast(t('ui.card.saveRetry'), 'warn')
        return
      }
      // 宿主可能拒绝事务并回滚投影。写队列完成且原记录仍存在，才能走到下一张。
      if (!(await d.flushReview()) || !hasReview(result.id)) {
        d.layers().toast(t('ui.card.saveRetry'), 'warn')
        return
      }
      unconfirmed.delete(card.id)
      syncRows([card.id])
      const again = result.after && result.after.days < 1 ? result.after.due : null
      if (session === before) await go(graded(before, { card: card.id, review: result.id }, again, now()))
    } catch {
      d.layers().toast(t('ui.card.saveRetry'), 'warn')
    } finally {
      grading = false
      face?.setGrading(false)
    }
  }

  const undo = (): void => {
    const back = session ? stepBack(session) : null
    if (!back) return
    const row = back.graded && byId.get(back.graded.card)
    if (back.graded && row) {
      d.runQuiet((tx) => dropReview(tx, row.block, back.graded!.review))
      syncRows([row.id])
    }
    void go(back.session)
  }

  const setFlag = (list: readonly CardRow[], flag: CardSwitch, on: boolean): void => {
    d.runQuiet((tx) => {
      for (const r of list) setCardFlag(tx, r.block, r.id, flag, on)
    })
    patchRows(list.map((r) => r.id), () => ({ [flag]: on ? true : undefined }))
  }

  /** 在图上画遮挡。改完是一次普通编辑，按一次撤销整批退回 */
  const editMasks = (blockId: string): boolean => {
    const b = d.kb.get(blockId)
    const url = b ? d.imageOf(b) : null
    if (!b || url === null) return false
    const base = conf().maskRest
    openMaskEditor({
      url,
      label: labelOf(b),
      masks: masksOf(b),
      rest: quizRestOf(b) ?? base,
      captureEscape: (close) => d.layers().captureEscape(close),
      onDone: (masks, rest) => {
        d.runEdit((tx) => {
          if (masks.length > 0) tx.setProp(blockId, MASKS_PROP, masks)
          else tx.clearProp(blockId, MASKS_PROP)
          // 和设置一样就不单独记：以后改设置，这张图跟着变
          const quiz = patchQuiz(b, { rest: rest === base ? undefined : rest })
          if (quiz) tx.setProp(blockId, QUIZ_PROP, quiz)
          else tx.clearProp(blockId, QUIZ_PROP)
        })
        void refresh()
      },
    })
    return true
  }

  const setFix = (r: CardRow, why: string | null): void => {
    d.runQuiet((tx) => setCardFix(tx, r.block, r.id, why))
    patchRows([r.id], () => ({ fix: why ?? undefined }))
    void loadShown().then(() => face?.render())
  }

  const toggle = (flag: CardSwitch): void => {
    if (!session || !shown) return
    setFlag([shown.row], flag, shown.row[flag] !== true)
    if (flag === 'paused') {
      d.layers().toast(t('ui.card.pausedToast'))
    }
    void loadShown().then(() => face?.render())
  }

  /* ------------------------------------------------------------ 管理 */

  const batch = async (act: CardBatch, list: readonly CardRow[]): Promise<void> => {
    if (act === 'review') {
      scopes = [{ k: 'cards', ids: list.map((r) => r.id) }]
      patch({ mode: 'order' })
      page = 'review'
      face?.clearPicked()
      await start()
      return
    }
    await d.ensureDoc([...new Set(list.map((r) => r.home))])
    const live = list.filter((r) => d.kb.get(r.block))
    if (act === 'restart') {
      const at = now()
      d.runQuiet((tx) => {
        for (const r of live) if (r.memory) addReview(tx, d.kb.get(r.block)!, r.id, 0, at, conf().retention)
      })
      syncRows(live.map((r) => r.id))
    } else setFlag(live, act === 'mark' || act === 'unmark' ? 'marked' : 'paused', act === 'mark' || act === 'pause')
    face?.render()
  }

  /* ------------------------------------------------------------ 面 */

  const labelOf = (b: Block): string => blockLabel(b, (id) => d.kb.get(id))
  const groups = (list: readonly CardRow[], by: CardGroupBy): CardGroup[] => groupCards(list, by, { docs: d.docs(), tagName: d.tagName, now: now() })

  const scopeName = (s: CardScope): string => {
    if (s.k === 'all') return t('ui.card.all')
    if (s.k === 'tag') return `#${d.tagName(s.id) ?? ''}`
    if (s.k === 'cards') return t('ui.card.someCards', { n: s.ids.length })
    const walk = (list: readonly CardGroup[]): string | null => {
      for (const g of list) {
        if (sameScope(g.scope, s)) return g.label
        const deep = walk(g.kids)
        if (deep) return deep
      }
      return null
    }
    const hit = walk(groups(rows, 'doc'))
    if (hit) return hit
    if (s.k === 'doc') {
      const b = d.kb.get(s.id)
      return b ? labelOf(b) : t('ui.card.untitled')
    }
    return s.from === s.to ? journalDateLabel(s.from) : `${s.from} – ${s.to}`
  }

  const pickScopes = (next: readonly CardScope[]): void => {
    scopes = next
    face?.clearPicked()
    void start().then(() => face?.render())
  }

  const openOptions = (anchor: DOMRect, trigger: HTMLElement): void => {
    const opts: Row[] =
      page === 'review'
        ? (['due', 'order'] as const).map((m) => ({ id: m, label: t(m === 'due' ? 'ui.card.modeDue' : 'ui.card.modeOrder'), hint: t(m === 'due' ? 'ui.card.modeDueHint' : 'ui.card.modeOrderHint'), selected: conf().mode === m }))
        : CARD_GROUPS.map((g) => ({ id: g, label: t(GROUP_LABEL[g]), selected: conf().groupBy === g }))
    d.layers().openMenu({
      rows: opts,
      anchor,
      trigger,
      width: page === 'review' ? 'standard' : 'compact',
      searchable: false,
      onPick: (row) => {
        if (page === 'review') {
          patch({ mode: row.id as CardMode })
          void start()
        } else {
          patch({ groupBy: row.id as CardGroupBy })
          face?.render()
        }
      },
    })
  }

  const close = (): void => {
    openSeq++
    if (face?.floating) face.unfloat()
    else d.closeTab()
  }

  const openBlock = (id: string): void => {
    if (face?.floating) face.unfloat()
    d.openBlock(id)
  }

  const faceOf = (): CardFace =>
    (face ??= new CardFace({
      page: () => page,
      setPage: (p) => {
        page = p
        if (p === 'manage') face?.render()
        else if (!session || session.face.t === 'done') void start()
        else void loadShown().then(() => face?.render())
      },
      scopeLabel: () => scopes.map(scopeName).join(' + '),
      option: () =>
        page === 'review'
          ? { icon: conf().mode === 'due' ? 'lucide:arrow-up-down' : 'lucide:list-ordered', label: t(conf().mode === 'due' ? 'ui.card.modeDue' : 'ui.card.modeOrder') }
          : { icon: 'lucide:layers', label: t(GROUP_LABEL[conf().groupBy]) },
      frame: {
        read: () => d.prefs().cardWindow,
        save: (f) => {
          d.prefs().cardWindow = f
          d.scheduleDeviceSave()
        },
      },
      menuOpen: () => d.layers().menuOpen(),
      openOptions,
      toTab: () => {
        face?.unfloat(true)
        d.openTab()
      },
      close,
      captureEscape: (run) => {
        const layers = d.layers()
        return layers.captureEscape(() => (layers.menuOpen() ? layers.closeMenu() : run()))
      },
      review: {
        session: () => session,
        card: () => shown,
        gaps: () => {
          const m = shown?.row
          const at = now()
          return ([1, 2, 3, 4] as const).map((g) => {
            const after = gradeMemory(m?.memory, m?.at, g, at, conf().retention)
            return gapText(after.due - at, after.days)
          }) as unknown as readonly [string, string, string, string]
        },
        reveal: () => session && void go(reveal(session, shown?.row.stepped === true && shown.card.answer.blocks.length > 1)),
        more: (total) => session && void go(showMore(session, total)),
        grade,
        skip: () => session && void go(skip(session, now())),
        undo,
        toggle,
        setFix: (why) => shown && setFix(shown.row, why),
        fixes: () => rowsIn(rows, scopes, env()).filter((r) => r.fix !== undefined),
        clearFix: (r) => setFix(r, null),
        drawNoteRefs: (id, into, opened, remember) => d.drawNoteRefs(id, into, openBlock, opened, remember),
        addNote,
        notesWithAnswer: () => conf().notes === 'answer',
        rest: (card) => quizRestOf(card.block) ?? (card.kind === 'cloze' ? conf().clozeRest : conf().maskRest),
        imageOf: d.imageOf,
        editMasks: (id) => void editMasks(id),
        openSource: () => {
          const id = shown?.card.block.id
          if (face?.floating) face.unfloat()
          if (id) d.openBlock(id)
        },
        total: () => rowsIn(rows, scopes, env()).length,
        afterEdit: () => void refresh(),
        dueReady: () => countIn(scopes).due > 0,
        nextDue: () => {
          const at = now()
          const next = nextDue(rowsIn(rows, scopes, env()), at)
          return next ? dueText(next, at) : null
        },
        startDue: () => { patch({ mode: 'due' }); void start() },
        startOrder: () => {
          patch({ mode: 'order' })
          void start()
        },
        close,
        drawRuns: d.drawRuns,
        drawBlock: d.drawBlock,
        editBlock: d.editBlock,
        loadRef: async (id) => {
          await d.ensureDoc([id])
          const b = d.kb.get(id)
          return b && !isDeleted(b) && (b.content.length > 0 || hasLiveChildren(b) || labelOf(b) !== '') ? b : null
        },
        labelOf,
        openBlock,
      },
      manage: {
        rows: () => rowsIn(rows, scopes, env()),
        groups,
        groupBy: () => conf().groupBy,
        batch: (act, list) => void batch(act, list),
        open: (r) => {
          if (face?.floating) face.unfloat()
          d.openBlock(r.block)
        },
        now,
      },
      scope: {
        scopes: () => scopes,
        docs: () => groups(rows, 'doc'),
        tags: () => groups(rows, 'tag'),
        all: () => rows,
        due: dueOf,
        dueIn: (s) => {
          const c = countIn(s)
          return c.due + c.fresh
        },
        saved: () => d.prefs().cardPicks,
        pick: pickScopes,
        save: () => {
          const name = scopes.map(scopeName).join(' + ')
          const list = d.prefs().cardPicks.filter((p) => p.name !== name)
          d.prefs().cardPicks = [...list, { id: uuidv7Hex(), name, scopes: [...scopes] }]
          d.scheduleDeviceSave()
          face?.render()
        },
        unsave: (id) => {
          d.prefs().cardPicks = d.prefs().cardPicks.filter((p) => p.id !== id)
          d.scheduleDeviceSave()
          face?.render()
        },
      },
    }))

  const open = (o: CardsOpen = {}): void => {
    const f = faceOf()
    const place = o.place ?? conf().place
    const fresh = o.scopes !== undefined || session === null || session.face.t === 'done'
    if (o.scopes) scopes = o.scopes
    if (o.mode) patch({ mode: o.mode })
    page = o.page ?? 'review'
    if (place === 'tab') {
      f.unfloat(true)
      d.openTab()
    } else if (!f.shown) f.float()
    const seq = ++openSeq
    const opening = ready ??= refresh()
    void opening.then(async () => {
      if (seq !== openSeq) return
      if (fresh) await start()
      else await loadShown()
      if (seq === openSeq && !f.isEditing) f.render()
    }).finally(() => { if (ready === opening) ready = null })
  }

  return {
    open,
    editMasks,
    mount: (host: HTMLElement): void => {
      const f = faceOf()
      f.mount(host)
      if (session === null) open({ place: 'tab' })
    },
    park: (): void => face?.park(),
    /** 页签关掉：悬浮窗正开着就别动它 */
    closed: (): void => {
      if (!face?.floating) face?.park()
    },
    counts: (s: readonly CardScope[] = [{ k: 'all' }]): CardCounts => countIn(s),
    dueByHome: (): Map<string, number> => dueByHome(rows, d.docs(), left(), now()),
    totalByHome: (): Map<string, number> => totalByHome(rows, d.docs()),
    groups: (by: CardGroupBy): CardGroup[] => groups(rows, by),
    dueOf: (g: CardGroup): number => dueOf(rowsOfGroup(g)),
    /** 目标记住率变了：没连上的历史要按新值重算 */
    retune: (): void => {
      tag = null
      soon()
    },
    refresh: (): Promise<void> => refresh(),
  }
}
