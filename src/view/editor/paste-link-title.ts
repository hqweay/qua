/**
 * 粘贴链接自动取标题的判据：只认纯文本粘贴生成的、显示文字仍为地址本身的外链。
 *
 * HTML/Markdown 解析出的链接自带作者写下的显示文字（浏览器复制的 `<a>`、`[名](url)`），
 * 不能被网页标题覆盖；判据留在独立纯模块，粘贴端与单测共用同一份。
 */
import type { Run } from '../../core/model/runs.ts'
import { linkDisplayIsUrl } from '../../core/relations/link.ts'

export type PastedLinkSource = 'plain' | 'markup'

export function pastedUrlLinkIds(runs: readonly Run[], source: PastedLinkSource): string[] {
  if (source !== 'plain') return []
  const ids: string[] = []
  for (const r of runs) {
    if (r.t === 'link' && linkDisplayIsUrl(r.url, r.v)) ids.push(r.id)
  }
  return ids
}
