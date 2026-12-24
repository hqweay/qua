/**
 * **封面来源**（块配置弹窗与属性面板共用的一行）：从这一块已有的图片 asset 属性里
 * 选一格当封面来源，或不设封面。媒体块改用 `_poster` 直接选一张图片作封面（覆盖
 * 解析/站点封面），两条来源各管一种块，不混在同一行里。
 *
 * 判据：来源只认属性定义块 id（`_cover.prop`），值里的第一枚合法 ref 就是封面；
 * 多图只提示「第一张用作封面」，不另造选图状态。候选来自块自己的
 * 字段派生（`kb.fieldsOf`），与属性面板看到的是同一批栏；原来源被删时保留一枚
 * 可见的失效选项，方便直接改选或选「不设封面」。
 */
import {
  ASSET_TYPE,
  applyCoverPatch,
  assetSourceOf,
  blockTypeOf,
  coverConfigOf,
  coverSourceChoices,
  isJournalBlock,
  posterOf,
  remoteUrlOf,
  type Block,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { assetViewUsable, isImageMime, mediaKindOfMime } from '../../core/infra/assets.ts'
import { assetMetaOf, assetRefView } from '../../view/asset-views.ts'
import { labeledRow } from './props-chrome.ts'
import { scopeSegment, type ScopeSegmentOption } from './scope-segment.ts'
import type { ConfigSectionsCtx } from './config-sections.ts'

function hintSpan(text: string, className: string): HTMLElement {
  const el = document.createElement('span')
  el.className = className
  el.textContent = text
  return el
}

function isPosterMediaBlock(b: Block): boolean {
  if (blockTypeOf(b) !== ASSET_TYPE) return false
  if (remoteUrlOf(b) !== '') return true
  const source = assetSourceOf(b)
  if (!source) return false
  const mime = source.kind === 'external' ? source.ref.mime : assetMetaOf(source.hash)?.mime
  return mediaKindOfMime(mime) !== null
}

function posterRow(ctx: ConfigSectionsCtx, b: Block): HTMLElement | null {
  if (!ctx.pickPoster || !isPosterMediaBlock(b)) return null
  const ref = posterOf(b)
  const value = document.createElement('span')
  value.className = 'poster-control'
  if (ref === '') {
    const empty = document.createElement('span')
    empty.className = 'prop-cover-empty'
    empty.textContent = t('ui.poster.empty')
    value.appendChild(empty)
  } else {
    const view = assetRefView(ref)
    if (assetViewUsable(view) && (view.mime === undefined || isImageMime(view.mime))) {
      const img = document.createElement('img')
      img.className = 'poster-thumb'
      img.src = view.url
      img.alt = ''
      img.draggable = false
      value.appendChild(img)
    } else {
      const missing = document.createElement('span')
      missing.className = 'prop-cover-empty'
      missing.textContent = t('ui.poster.missing')
      value.appendChild(missing)
    }
  }
  const pick = document.createElement('button')
  pick.type = 'button'
  pick.className = 'ui-btn poster-pick'
  pick.dataset.posterAction = 'pick'
  pick.textContent = t(ref === '' ? 'ui.poster.pick' : 'ui.poster.replace')
  pick.addEventListener('click', () => ctx.pickPoster?.())
  value.appendChild(pick)
  if (ref !== '') {
    const clear = document.createElement('button')
    clear.type = 'button'
    clear.className = 'ui-btn poster-clear'
    clear.dataset.posterAction = 'clear'
    clear.textContent = t('ui.cover.clear')
    clear.addEventListener('click', () => ctx.clearPoster?.())
    value.appendChild(clear)
  }
  const row = labeledRow('prop-poster', t('ui.poster.row'), value, 'lucide:image')
  row.dataset.mediaPoster = '1'
  return row
}

export function coverRows(ctx: ConfigSectionsCtx): HTMLElement[] {
  const b = ctx.block()
  if (!b || isJournalBlock(b)) return []
  const poster = posterRow(ctx, b)
  if (poster) return [poster]
  const cfg = coverConfigOf(b)
  const current = cfg?.prop ?? ''
  const choices = coverSourceChoices(b, ctx.kb.fieldsOf(b.id))

  if (choices.length === 0 && current === '') {
    const row = labeledRow(
      'prop-cover',
      t('ui.cover.source'),
      hintSpan(t('ui.cover.noImageProp'), 'prop-cover-empty'),
      'lucide:image',
    )
    row.dataset.coverSource = '1'
    return [row]
  }

  const options: ScopeSegmentOption[] = [
    {
      value: '',
      label: t('ui.cover.none'),
      active: current === '',
      data: { coverChoice: 'none' },
    },
    ...choices.map((c) => ({
      value: c.propId,
      label: c.label,
      active: current === c.propId,
      tip: c.count > 0 ? t('ui.cover.choiceTip', { count: c.count }) : t('ui.cover.choiceEmptyTip'),
      data: { coverChoice: c.propId },
    })),
  ]
  if (current !== '' && !choices.some((c) => c.propId === current)) {
    options.push({
      value: current,
      label: t('ui.cover.sourceMissing'),
      active: true,
      tip: t('ui.cover.sourceMissingHint'),
      data: { coverChoice: current },
    })
  }

  const seg = scopeSegment('cover-source', t('ui.cover.source'), options, (picked) => {
    const live = ctx.block()
    if (!live) return
    const next = picked === '' ? null : picked
    if ((coverConfigOf(live)?.prop ?? '') === (next ?? '')) return
    ctx.write(() => {
      applyCoverPatch(live, { prop: next })
    })
  })
  const row = labeledRow('prop-cover', t('ui.cover.source'), seg, 'lucide:image')
  row.dataset.coverSource = '1'
  const out: HTMLElement[] = [row]

  const activeChoice = choices.find((c) => c.propId === current)
  if (cfg && activeChoice && activeChoice.count > 1) {
    const hint = document.createElement('div')
    hint.className = 'prop-cover-hint'
    hint.dataset.coverHint = 'multi'
    hint.textContent = t('ui.cover.multiHint', { count: activeChoice.count })
    out.push(hint)
  }
  return out
}

export function coverConfigContent(ctx: ConfigSectionsCtx): HTMLElement {
  const box = document.createElement('div')
  box.className = 'cover-config'
  box.append(...coverRows(ctx))
  return box
}
