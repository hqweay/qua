import { t, type MsgId } from '../../core/infra/msg.ts'
import { ASSET_LOCATION_PAGE_SIZE, type AssetLocationRow } from '../../core/sync/asset-gaps.ts'

interface AssetLocationView {
  message: string
  hashes: readonly string[]
  active(): boolean
  read(hashes: readonly string[], offset: number): Promise<AssetLocationRow[]>
  locate(id: string, hash: string): Promise<MsgId | undefined>
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}

export function renderAssetLocations(host: HTMLElement, view: AssetLocationView): void {
  const body = element('div', 'sync-config')
  host.replaceChildren(element('p', 'sync-hint', view.message), body)
  host.tabIndex = -1
  host.focus({ preventScroll: true })

  function action(
    parent: HTMLElement, label: string, run: () => Promise<MsgId | void>, start = false,
  ): void {
    const slot = element('div', 'sync-row')
    const button = element('button', 'ui-btn')
    button.type = 'button'
    button.append(element('span', 'ui-ellipsis', label))
    button.title = label
    const note = element('div', 'sync-hint')
    note.setAttribute('role', 'status')
    slot.append(button, note)
    parent.append(slot)

    async function activate(): Promise<void> {
      if (!view.active() || !slot.isConnected || body.ariaBusy === 'true') return
      body.ariaBusy = 'true'
      button.ariaDisabled = 'true'
      note.textContent = start ? '' : t('ui.peek.loading')
      if (start) button.textContent = button.title = t('ui.peek.loading')
      let issue: MsgId | void
      try {
        issue = await run()
      } catch {
        issue = 'ui.sync.assetLocationsFailed'
      } finally {
        body.ariaBusy = 'false'
        button.ariaDisabled = 'false'
      }
      if (!view.active()) return
      if (issue) {
        note.textContent = t(issue)
        if (issue === 'ui.sync.assetLocationGone') {
          button.textContent = button.title = t('menu.item.reload')
          button.onclick = reset
        } else if (start) button.textContent = button.title = t('ui.asset.retry')
        return
      }
      if (button === document.activeElement) slot.nextElementSibling?.querySelector<HTMLElement>('button, summary')?.focus()
      slot.remove()
    }
    button.onclick = () => { void activate() }
    if (start) void activate()
  }

  function locations(section: HTMLElement, row: AssetLocationRow, seen: Set<string>): void {
    for (const item of row.locations) {
      seen.add(item.id)
      const label = [item.title || t('ui.page.untitled'), item.path].filter(Boolean).join(' · ')
      if (item.deleted) section.append(element('p', 'sync-hint', `${t('ui.dock.trash')} · ${label}`))
      else action(section, label, () => view.locate(item.id, row.hash))
    }
    if (row.total === 0) section.append(element('p', 'sync-hint', t('ui.sync.assetNoLocations')))
    if (seen.size === row.total) return
    const label = t('ui.refFilter.showMore', { shown: seen.size, total: row.total })
    action(section, label, async () => {
      const [page] = await view.read([row.hash], seen.size)
      if (!view.active()) return
      if (page.total !== row.total || page.locations.some(item => seen.has(item.id))) return 'ui.sync.assetLocationGone'
      locations(section, page, seen)
    })
  }

  function files(start: number): void {
    const hashes = view.hashes.slice(start, start + ASSET_LOCATION_PAGE_SIZE)
    const label = start === 0 ? t('ui.peek.loading') : t('ui.sync.assetMoreFiles', { shown: start, total: view.hashes.length })
    action(body, label, async () => {
      const rows = await view.read(hashes, 0)
      if (!view.active()) return
      for (const row of rows) {
        const section = element('section', 'sync-sec')
        const hash = element('details', 'sync-more')
        const summary = element('summary', '', t('ui.sync.assetReferenceCount', { n: row.total }))
        summary.append(element('span', 'mono', ` · ${row.hash.slice(0, 12)}…`))
        hash.append(summary, element('code', 'sync-folder-path', row.hash))
        section.append(hash)
        body.append(section)
        locations(section, row, new Set())
      }
      const next = start + hashes.length
      if (next < view.hashes.length) files(next)
    }, start === 0)
  }

  function reset(): void {
    if (!view.active() || body.ariaBusy === 'true') return
    body.replaceChildren()
    files(0)
  }
  reset()
}
