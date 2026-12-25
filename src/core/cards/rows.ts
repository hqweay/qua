/**
 * **全库的卡片清单**（可重建的派生表，不落盘）：复习排队、角标数字、管理页都只读它。
 *
 * 桌面由宿主进程现算（只有它手里有整库），浏览器端直接对内存里的森林算，两边同一个函数。
 */
import { hasList, type Block } from '../model/model.ts'
import { refEdgeIsTagMention } from '../model/ref-flavor.ts'
import { clozeOf, clozePartsOf, refRunsOf, type Run } from '../model/runs.ts'
import { walkForest } from '../model/walk.ts'
import { journalDate, isJournal } from '../identity/journal.ts'
import { tagIdsOf } from '../identity/tags.ts'
import { annotatesPairsOf } from '../relations/annotates.ts'
import { summaryText } from '../relations/ref.ts'
import { t } from '../infra/msg.ts'
import { cardSidesOf, cardsOf, type Card, type CardKind } from './card.ts'
import { masksOf } from './masks.ts'
import { cardFlagsOf, reviewsOf, type CardFlags, type MemoryState, type Review } from './record.ts'
import { progressOf } from './schedule.ts'

export interface CardRow {
  id: string
  block: string
  kind: CardKind
  /** 题目的一行字（管理页显示、搜索） */
  front: string
  /** 答案的一行字；写在下级的只说有几段 */
  back: string
  /** 所在的页面／文档；没有就是最上层那一块 */
  home: string
  homeTitle: string
  /** 写在哪天的日记里 */
  day?: string
  /** 块标签 ＋ 所在页面的标签 */
  tags: string[]
  /** 只靠行内 `#标签` 对上的 */
  inlineTags: string[]
  created: number
  /** 文章顺序 */
  seq: number
  /** 没有 ＝ 还没学 */
  memory?: MemoryState
  /** 上一次评分的时刻 */
  at?: number
  /** 第一次学它的时刻（每天新卡上限按它数） */
  first?: number
  marked?: true
  paused?: true
  stepped?: true
  /** 待改；值是哪里不对 */
  fix?: string
  /** 写在这一块上的备注（备注块 id，按写下的先后） */
  notes?: string[]
}

/** 一张卡的历史 → 清单上的那三格 */
export function learnStateOf(history: readonly Review[], retention: number): Pick<CardRow, 'memory' | 'at' | 'first'> {
  const { last, memory } = progressOf(history, retention)
  const restart = Math.max(-1, ...history.filter((r) => r.grade === 0).map((r) => r.at))
  const learned = history.filter((r) => r.grade !== 0 && r.at > restart).map((r) => r.at)
  return {
    ...(memory ? { memory } : {}),
    ...(last ? { at: last.at } : {}),
    ...(learned.length > 0 ? { first: Math.min(...learned) } : {}),
  }
}

export const CLOZE_GAP = '［…］'

/** 题目那一行的 run：挖空题把自己那处换成空格，别处照常露着 */
export function questionRunsOf(card: Pick<Card, 'id' | 'kind'>, block: Block): Run[] {
  if (card.kind === 'mask') return [...block.content]
  if (card.kind !== 'cloze') {
    const sides = cardSidesOf(block.content)
    return sides ? (card.kind === 'back' ? sides.right : sides.left) : []
  }
  const out: Run[] = []
  let hidden = false
  for (const r of block.content) {
    if (clozeOf(r) !== card.id) {
      out.push(r)
      hidden = false
    } else if (!hidden) {
      out.push({ t: 'text', v: CLOZE_GAP })
      hidden = true
    }
  }
  return out
}

function frontOf(card: Card, find: (id: string) => Block | undefined): string {
  if (card.ask !== undefined) return card.ask
  if (card.kind === 'mask') {
    const n = masksOf(card.block).findIndex((m) => m.id === card.id) + 1
    return t('ui.mask.front', { name: summaryText(card.block.content, find) || t('ui.mask.image'), n })
  }
  const line = summaryText(questionRunsOf(card, card.block), find)
  if (card.items) return t('ui.card.itemFront', { name: line, n: card.items.indexOf(card.answer.blocks[0]!) + 1 })
  if (line !== '') return line
  // 反向卡的答案在下级时，题目就是那几行
  return card.answer.blocks.map((b) => summaryText(b.content, find)).join(' / ')
}

/** 答案的一行字（管理页、行尾小窗同一份） */
export function cardBackOf(card: Card, find: (id: string) => Block | undefined): string {
  // 盖住的是图，说不成一行字
  if (card.kind === 'mask') return ''
  if (card.kind === 'item') return summaryText(card.answer.blocks[0]!.content, find)
  if (card.kind === 'cloze') return clozePartsOf(card.block.content, card.id).map((runs) => summaryText(runs, find)).join('、')
  if (card.kind === 'back') return summaryText(cardSidesOf(card.block.content)!.left, find)
  if (card.answer.inline.length > 0) return summaryText(card.answer.inline, find)
  return t('ui.card.parts', { n: card.answer.blocks.length })
}

/** 清单只给人扫一眼，整段正文不必跟着它在进程间来回搬 */
const clip = (s: string): string => (s.length > 120 ? `${s.slice(0, 120)}…` : s)

const isHome = (b: Block): boolean => isJournal(b) || hasList(b, 'page') || hasList(b, 'doc')

export function cardRowsOf(
  roots: readonly Block[],
  retention: number,
  find: (id: string) => Block | undefined,
  titleOf: (b: Block) => string,
): CardRow[] {
  const reviews = new Map<string, Review[]>()
  const flags = new Map<string, CardFlags>()
  const notes = new Map<string, Block[]>()
  walkForest(roots, (b) => {
    for (const host of new Set(annotatesPairsOf(b).map((p) => p.block))) notes.set(host, [...(notes.get(host) ?? []), b])
    for (const r of reviewsOf(b)) {
      const list = reviews.get(r.card)
      if (list) list.push(r)
      else reviews.set(r.card, [r])
    }
    for (const f of cardFlagsOf(b)) flags.set(f.id, { ...flags.get(f.id), ...f })
  })

  const out: CardRow[] = []
  walkForest(roots, (b, ctx) => {
    const cards = cardsOf(b, ctx.parent ? ctx.parent.children : roots)
    if (cards.length === 0) return
    const home = ctx.path.filter(isHome).at(-1) ?? ctx.path[0]!
    const day = ctx.path.find(isJournal)
    const tags = new Set([...tagIdsOf(b), ...tagIdsOf(home)])
    const inlineTags = new Set<string>()
    for (const r of refRunsOf(b.content)) {
      if (r.to && refEdgeIsTagMention(r) && !tags.has(r.to)) inlineTags.add(r.to)
    }
    const mine = notes.get(b.id)?.sort((x, y) => x.created - y.created).map((n) => n.id)
    for (const card of cards) {
      const f = flags.get(card.id)
      out.push({
        id: card.id,
        block: b.id,
        kind: card.kind,
        front: clip(frontOf(card, find)),
        back: clip(cardBackOf(card, find)),
        home: home.id,
        homeTitle: titleOf(home),
        ...(day ? { day: journalDate(day) } : {}),
        tags: [...tags],
        inlineTags: [...inlineTags],
        created: b.created,
        seq: out.length,
        ...learnStateOf(reviews.get(card.id) ?? [], retention),
        ...(f?.marked ? { marked: true as const } : {}),
        ...(f?.paused ? { paused: true as const } : {}),
        ...(f?.stepped ? { stepped: true as const } : {}),
        ...(f?.fix !== undefined ? { fix: f.fix } : {}),
        ...(mine ? { notes: mine } : {}),
      })
    }
  })
  return out
}
