/** 闪卡命令：写卡走编辑器，复习与管理走 `App` 门面。 */
import type { Handler } from '../../core/infra/ports.ts'
import { t } from '../../core/infra/msg.ts'
import { clozeSelection, cycleArrow, makeCard, mergeSelected, unmakeCard } from '../../view/editor/card-ops.ts'
import { S, targetBlock } from './shared.ts'

export const CARD_HANDLERS: Record<string, Handler> = {
  'core.card/make': (a, app) => {
    const id = targetBlock(a, app)
    if (!id) return false
    if (makeCard(app.ed, id)) return true
    app.toast(t('ui.card.cannotMake'), 'warn')
    return false
  },
  'core.card/unmake': (a, app) => {
    const id = targetBlock(a, app)
    return id ? unmakeCard(app.ed, id) : false
  },
  'core.card/cloze': (_a, app) => {
    if (clozeSelection(app.ed)) return true
    app.toast(t('ui.card.cannotCloze'), 'warn')
    return false
  },
  'core.card/panel': (a, app) => {
    const id = targetBlock(a, app)
    return id ? app.openCardPanel(id, a.ask === true) : false
  },
  'core.card/pick-cloze': (a, app) => app.pickCloze(S(a.blockId), S(a.cloze)),
  'core.card/merge-clozes': (_a, app) => mergeSelected(app.ed),
  'core.card/masks': (a, app) => {
    const id = targetBlock(a, app)
    if (id && app.openMasks(id)) return true
    app.toast(t('ui.mask.cannot'), 'warn')
    return false
  },
  'core.card/open': (a, app) =>
    app.openCards({
      ...(a.blockId === undefined ? {} : { blockId: S(a.blockId) }),
      ...(a.tagId === undefined ? {} : { tagId: S(a.tagId) }),
      ...(a.order === true ? { order: true } : {}),
      ...(a.place === 'tab' || a.place === 'float' ? { place: a.place } : {}),
    }),
  'core.card/manage': (a, app) => app.openCards({ page: 'manage', ...(a.blockId === undefined ? {} : { blockId: S(a.blockId) }) }),
  'core.card/cycle': (a, app) => cycleArrow(app.ed, S(a.atomId)),
}
