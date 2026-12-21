/**
 * `#` / `##` 检索浮层的**展示层行投影**：原行序、原 `pick` 与命中高亮原样保留，
 * 只改显示所需的图标与逐行键位；查询/分组判据仍在 `triggers.ts`，这里不重排也不重分组。
 */
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../../ui/overlay/layers.ts'

export interface HashKeyLabels {
  enter: string
  alt: string
  shift: string
}

export type HashFooterMode = 'tag' | 'instance'

function hashRowIcon(row: Row): string | undefined {
  const pick = row.pick
  if (!pick) return row.icon
  switch (pick.kind) {
    case 'tag':
      return pick.promote ? 'lucide:file' : 'lucide:hash'
    case 'page':
      return 'lucide:file'
    case 'instance':
      return row.icon !== undefined && row.icon !== '' ? row.icon : 'lucide:square-dashed'
    case 'block':
      return 'lucide:square-dashed'
    case 'newTag':
    case 'newObj':
    case 'newPage':
      return 'lucide:plus'
    default:
      return row.icon
  }
}

/** 展示层去掉逐行重复的快捷键；其余字段（含 `parts`/`pick`/`group`）保持原形状 */
export function compactHashRows(rows: readonly Row[]): Row[] {
  return rows.map((row) => {
    const { keyHint: _keyHint, ...rest } = row
    const icon = hashRowIcon(row)
    return icon === undefined ? rest : { ...rest, icon }
  })
}

export function hashKeyHint(mode: HashFooterMode, keys: HashKeyLabels): string {
  return mode === 'instance'
    ? t('ui.retrieval.keys.instance', { enter: keys.enter, alt: keys.alt, shift: keys.shift })
    : t('ui.retrieval.keys.tag', { enter: keys.enter, alt: keys.alt, shift: keys.shift })
}

/** 底部共用一行：截断/未穷尽计数在前，键位提示只在同一行说一次 */
export function hashFooter(
  count: string | undefined,
  mode: HashFooterMode,
  keys: HashKeyLabels,
): string {
  const hint = hashKeyHint(mode, keys)
  return count ? `${count} · ${hint}` : hint
}
