import { t } from '../../core/infra/msg.ts'
import { isDeleted, type Block } from '../../core/model/model.ts'
import { ASSET_LOCATION_PAGE_SIZE, type AssetGapNotice, type AssetLocationRow } from '../../core/sync/asset-gaps.ts'
import { assetRefsOfBlock } from '../../core/sync/asset-refs.ts'
import type { Layers, Row } from '../../ui/overlay/layers.ts'
import { renderAssetLocations } from '../../ui/sync/asset-locations.ts'

interface AssetLocationDeps {
  layers: Pick<Layers, 'toast' | 'openDrawer' | 'closeDrawer'>
  libraryKey(): string
  read(hashes: readonly string[], offset: number): Promise<unknown>
  load(ids: readonly string[]): Promise<void>
  pathOf(id: string): readonly Block[]
  isAssetProp(name: string): boolean
  openParent(id: string): boolean
}

/** 失败、漏回一件、缺页均不能解释为没有引用。 */
function pageOf(reply: unknown, hashes: readonly string[], offset: number): AssetLocationRow[] {
  const page = reply as { status?: string; rows?: AssetLocationRow[] } | undefined
  const rows = page?.rows
  if (page?.status !== 'ok' || !Array.isArray(rows) || rows.length !== hashes.length ||
      !rows.every((row, i) => row?.hash === hashes[i] && Number.isSafeInteger(row.total) && row.total >= 0 &&
        Array.isArray(row.locations) && row.locations.length === Math.min(ASSET_LOCATION_PAGE_SIZE, Math.max(0, row.total - offset)) &&
        row.locations.every(x => typeof x?.id === 'string' && x.id !== '' && typeof x.title === 'string' &&
          typeof x.path === 'string' && typeof x.deleted === 'boolean') &&
        new Set(row.locations.map(x => x.id)).size === row.locations.length)) {
    throw new Error('Incomplete asset location page')
  }
  return rows
}

export type AssetGapAction = (notice: Extract<AssetGapNotice, { hashes: readonly string[] }>) => () => void

const menuLabels = {
  'ui.sync.assetsMissing': 'ui.sync.menu.assetsMissing',
  'ui.sync.assetsUnreadable': 'ui.sync.menu.assetsUnreadable',
  'ui.sync.assetsDeferred': 'ui.sync.menu.assetsDeferred',
} as const

export function assetGapMenuRows(notices: readonly AssetGapNotice[], open: AssetGapAction) {
  return notices.map(notice => ({
    id: notice.key,
    label: t(menuLabels[notice.key], notice.args),
    ...('hashes' in notice ? { onActivate: open(notice) } : { disabled: true }),
  })) satisfies Row[]
}

export function setupAssetLocations(deps: AssetLocationDeps) {
  const { layers } = deps
  const open: AssetGapAction = notice => {
    const key = deps.libraryKey()
    let root: HTMLElement | undefined
    return () => {
      if (key !== deps.libraryKey() || root?.isConnected) return
      layers.openDrawer(t('ui.sync.assetLocations'), el => { root = el }, { onClose: () => { root = undefined } })
      if (!root) return
      // 替换抽屉时不触发 onClose；正常关闭则会先回调、再等退出动画移除节点。
      const host = root
      const active = (): boolean => root === host && host.isConnected && key === deps.libraryKey()
      renderAssetLocations(host, {
        message: t(notice.key, notice.args), hashes: notice.hashes, active,
        read: async (hashes, offset) => pageOf(await deps.read(hashes, offset), hashes, offset),
        locate: async (id, hash) => {
          await deps.load([id])
          if (!active()) return
          const path = deps.pathOf(id)
          const block = path.at(-1)
          if (!block || block.id !== id) return 'ui.toast.openIncomplete'
          if (path.some(isDeleted) || !assetRefsOfBlock(block, { isAssetProp: deps.isAssetProp }).includes(hash)) {
            return 'ui.sync.assetLocationGone'
          }
          if (!deps.openParent(id)) return 'ui.toast.openIncomplete'
          if (active()) layers.closeDrawer()
        },
      })
    }
  }
  return {
    open,
    toast(notices: readonly AssetGapNotice[]): void {
      for (const notice of notices) {
        layers.toast(t(notice.key, notice.args), 'warn', 'hashes' in notice ? {
          label: t('ui.sync.assetLocate'), run: open(notice),
        } : undefined)
      }
    },
  }
}
