/**
 * **一行的卡**的装配：行尾小窗，和正文里按住 Ctrl/⌘ 点几处挖空来合并。
 */
import { ASKS_PROP, asksOf, putAsk } from '../../core/cards/asks.ts'
import { cardsOf, listItemsOf } from '../../core/cards/card.ts'
import { mergeClozes, splitCloze } from '../../core/cards/marker.ts'
import { QUIZ_PROP, masksOf, patchQuiz, quizOf, type QuizRest } from '../../core/cards/masks.ts'
import type { CardPrefs } from '../../core/cards/prefs.ts'
import { cardBackOf } from '../../core/cards/rows.ts'
import { t } from '../../core/infra/msg.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import { writeBlockContent, type Block } from '../../core/model/model.ts'
import { clozePartsOf, type Run } from '../../core/model/runs.ts'
import type { BlockStore } from '../../core/model/store.ts'
import type { TxRun } from '../commands/types.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import { CardPanel } from '../../ui/cards/card-panel.ts'

export interface CardPanelDeps {
  kb: MemoryKb
  store: BlockStore
  layers: () => Layers
  runEdit: (fn: Parameters<TxRun>[0]) => void
  prefs: () => CardPrefs
  isImage: (b: Block) => boolean
  /** 这一行（或行里某处挖空）此刻在屏幕上的位置；不在这一屏 ⇒ null */
  rowEl: (blockId: string) => HTMLElement | null
  editMasks: (blockId: string) => void
  note: (blockId: string) => void
  unmakeArrow: (blockId: string) => void
}

export function setupCardPanel(d: CardPanelDeps) {
  const siblingsOf = (id: string): readonly Block[] => {
    const path = d.kb.pathOf(id)
    return path[path.length - 2]?.children ?? d.store.blocks
  }
  const setContent = (id: string, next: Run[] | null): void => {
    if (next) d.runEdit((tx) => tx.patch(id, (b) => writeBlockContent(b, next)))
  }
  const setProp = (id: string, name: string, value: unknown): void =>
    d.runEdit((tx) => (value === null ? tx.clearProp(id, name) : tx.setProp(id, name, value)))

  const open = (id: string, focus: 'ask' | null = null, trigger?: HTMLElement): boolean => {
    if (!d.kb.get(id)) return false
    let panel: CardPanel | null = null
    const surface = trigger?.closest('[contenteditable="true"]')
    const row = () => trigger
      ? (trigger.isConnected ? trigger.closest('.blk') : surface?.querySelector(`.blk[data-block-id="${CSS.escape(id)}"]`))
      : d.rowEl(id)
    const chip = () => row()?.querySelector<HTMLElement>(':scope > .blk-cards')
    const then = (run: () => void) => (): void => {
      d.layers().closePopover()
      run()
    }
    const change = (run: (b: Block) => void): void => {
      const b = d.kb.get(id)
      if (b) run(b)
      panel?.render()
      d.layers().reflowPopover()
    }
    const find = (x: string): Block | undefined => d.kb.get(x)
    const defaultRest = (b: Block): QuizRest => (masksOf(b).length > 0 || quizOf(b).each ? d.prefs().maskRest : d.prefs().clozeRest)
    d.layers().openPopover(
      (host) => {
        panel = new CardPanel(host, {
          view: () => {
            const b = d.kb.get(id)
            if (!b) return null
            const peers = siblingsOf(id)
            const isList = listItemsOf(b, peers).length > 0
            return {
              cards: cardsOf(b, peers).map((card) => ({
                card,
                text: card.kind === 'mask' ? t('ui.mask.nth', { n: masksOf(b).findIndex((m) => m.id === card.id) + 1 }) : cardBackOf(card, find),
                parts: card.kind === 'cloze' ? clozePartsOf(b.content, card.id).length : 1,
              })),
              asks: asksOf(b),
              each: isList ? quizOf(b).each === true : null,
              rest: quizOf(b).rest ?? defaultRest(b),
              image: d.isImage(b),
              masked: masksOf(b).length > 0,
            }
          },
          merge: (ids) => change((b) => setContent(id, mergeClozes(b.content, ids))),
          split: (cloze) => change((b) => setContent(id, splitCloze(b.content, cloze))),
          unmakeArrow: then(() => d.unmakeArrow(id)),
          ask: (askId, q) =>
            change((b) => {
              const next = putAsk(asksOf(b), askId, q)
              setProp(id, ASKS_PROP, next.length > 0 ? next : null)
            }),
          setEach: (on) => change((b) => setProp(id, QUIZ_PROP, patchQuiz(b, { each: on ? true : undefined }))),
          setRest: (rest) => change((b) => setProp(id, QUIZ_PROP, patchQuiz(b, { rest: rest === defaultRest(b) ? undefined : rest }))),
          masks: then(() => d.editMasks(id)),
          note: then(() => d.note(id)),
        })
      },
      () => {
        const badge = chip()
        if (panel) badge?.setAttribute('aria-expanded', 'true')
        return (badge ?? row()?.querySelector('.asset-figure, .tx'))?.getBoundingClientRect() ?? null
      },
      () => { chip()?.setAttribute('aria-expanded', 'false'); panel = null },
      { key: `cards:${id}`, ...(trigger ? { el: trigger } : {}) },
      'below',
      { width: 340 },
    )
    if (focus === 'ask') (panel as CardPanel | null)?.focusAsk()
    return true
  }

  /* ---------------------------------------------- 按住 Ctrl/⌘ 点挖空 */

  let pick: { block: string; ids: Set<string> } | null = null
  const paint = (): void => {
    for (const el of document.querySelectorAll<HTMLElement>('.cloze[data-picked]')) delete el.dataset.picked
    if (!pick) return
    for (const el of d.rowEl(pick.block)?.querySelectorAll<HTMLElement>('.cloze') ?? []) if (pick.ids.has(el.dataset.cloze ?? '')) el.dataset.picked = '1'
  }
  const endPick = (): void => {
    if (!pick) return
    pick = null
    paint()
    d.layers().closeSelectionBar('cloze')
    window.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('keydown', onKey, true)
  }
  /** 不按着修饰键点了别处、或按了别的键：这一轮不合了 */
  const onDown = (e: PointerEvent): void => {
    if (!e.ctrlKey && !e.metaKey && !(e.target as HTMLElement).closest('.selbar')) endPick()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Control' && e.key !== 'Meta') endPick()
  }

  const pickCloze = (blockId: string, cloze: string): boolean => {
    if (pick?.block !== blockId) {
      endPick()
      pick = { block: blockId, ids: new Set() }
      window.addEventListener('pointerdown', onDown, true)
      window.addEventListener('keydown', onKey, true)
    }
    const { ids } = pick!
    if (!ids.delete(cloze)) ids.add(cloze)
    if (ids.size === 0) {
      endPick()
      return true
    }
    paint()
    const at = d.rowEl(blockId)?.querySelector(`.cloze[data-cloze="${CSS.escape(cloze)}"]`)?.getBoundingClientRect()
    if (!at) return true
    d.layers().openSelectionBar('cloze', {
      rows: [{ id: 'merge', label: ids.size > 1 ? t('ui.card.mergeN', { n: ids.size }) : t('ui.card.pickMore') }],
      anchor: at,
      activeMarks: new Set(),
      expandedAxis: null,
      onPick: () => {
        const b = d.kb.get(blockId)
        if (ids.size < 2 || !b) return
        const next = mergeClozes(b.content, [...ids])
        endPick()
        setContent(blockId, next)
      },
    })
    return true
  }

  return { open, pickCloze }
}
