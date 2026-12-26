/** 备注底下是真反链栏。只有展开才开行流；离开卡片时订阅和编辑器都必须一起释放。 */
import { t } from '../../core/infra/msg.ts'

export type CardNoteLinks = (
  id: string, into: HTMLElement, jump: (id: string) => void,
  opened?: boolean, remember?: (open: boolean) => void,
) => () => void

export function mountNoteLinks(
  into: HTMLElement, create: () => { root: HTMLElement; render(): void; dispose(): void },
  jump: (id: string) => void, opened = true, remember?: (open: boolean) => void,
): () => void {
  const details = document.createElement('details')
  details.className = 'card-note-links'
  const summary = document.createElement('summary')
  summary.textContent = t('ui.mount.refs')
  details.append(summary)
  into.append(details)
  let area: ReturnType<typeof create> | undefined
  const paint = (): void => {
    if (details.open && !area) {
      area = create()
      details.append(area.root)
      const mounted = area
      if (details.isConnected) mounted.render()
      else requestAnimationFrame(() => { if (area === mounted && details.isConnected) mounted.render() })
    }
    remember?.(details.open)
  }
  details.open = opened
  if (opened) paint()
  summary.addEventListener('click', (e) => {
    e.preventDefault()
    details.open = !details.open
    paint()
  })
  details.addEventListener('click', (e) => {
    const at = e.target instanceof Element ? e.target : null
    if (!area || !at || at.closest('button, input, a, [data-fold]')) return
    const row = at.closest<HTMLElement>('[data-block-id]')
    if (!row?.dataset.blockId || !area.root.contains(row)) return
    e.preventDefault()
    e.stopPropagation()
    jump(row.dataset.blockId)
  }, true)
  return () => { area?.dispose(); details.remove() }
}
