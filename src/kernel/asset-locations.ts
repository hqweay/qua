import { assetReferrerIds, indexPathOf, type Index } from '../core/infra/index-port.ts'
import { t } from '../core/infra/msg.ts'
import type { Block } from '../core/model/model.ts'
import { visitRuns } from '../core/model/runs.ts'
import { blockLabel, searchPathLabel } from '../core/relations/ref.ts'
import { ASSET_LOCATION_PAGE_SIZE, type AssetLocationRow } from '../core/sync/asset-gaps.ts'

function heading(label: string): string {
  return label.trim().split(/[\r\n]/, 1)[0]!.trimEnd() || t('ui.page.untitled')
}

function inlineTitle(block: Block, hash: string): string | undefined {
  // 行内附件只报自己的名字，缺名时也不能把整段上下文和别件的文件名当成它的标题。
  let title: string | undefined
  visitRuns(block.content, {
    asset(run) {
      if (!title && run.asset.toLowerCase() === hash) title = run.label?.split(/[\\/]/).at(-1)?.trim() ?? ''
    },
  })
  return title === '' ? t('ui.props.kind.asset') : title
}

export function assetLocations(index: Index, hashes: string[], offset: number): AssetLocationRow[] {
  const all = { ...index, blocks: index.all, parentOf: index.parentOfAll }
  const find = (id: string) => index.all.get(id)
  return hashes.map(hash => {
    // 索引增量摘挂会改变 Set 次序，续页不能因此跳过仍在引用的块。
    const ids = assetReferrerIds(index, hash).sort()
    const locations = ids.slice(offset, offset + ASSET_LOCATION_PAGE_SIZE).map(id => {
      const ancestors = indexPathOf(all, id)
      const block = ancestors.pop()
      if (!block) throw new Error('asset reference has no path')
      const path = ancestors.map(b => heading(searchPathLabel(b, find))).join(' › ')
      return {
        id,
        title: heading(inlineTitle(block, hash) ?? blockLabel(block, find)),
        path: path || t('ui.query.group.topLevel'),
        deleted: !index.blocks.has(id),
      }
    })
    return { hash, total: ids.length, locations }
  })
}
