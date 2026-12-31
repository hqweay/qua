import { COLOR_PROP, hasList, prop, refCandidates, refFilterLabel, refFilterTarget, type RefCandidate, type RefFilter } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { renderRefFilter } from './ref-filter.ts'

const EMPTY: RefFilter = new Map()

export interface RefPage {
  key: unknown
  ids: () => Iterable<string>
  shown: number
  total?: number
  more?: () => void
}

interface RefFilterHost {
  kb: KbClient
  omitId?: string
  source: () => RefPage | null
  sync: () => void
  close: () => void
}

/** 临时选择只属于这台宿主的这一张视图。条件树重画时复用按钮，保住浮层锚点。 */
export class RefFilterTool {
  readonly button = document.createElement('button')
  private readonly selections = new Map<string, RefFilter>()
  private readonly scope: () => string

  constructor(scope: () => string, open: (btn: HTMLButtonElement) => void) {
    this.scope = scope
    const btn = this.button
    btn.type = 'button'
    btn.className = 'qt-word'
    btn.dataset.qt = 'refFilter'
    btn.setAttribute('aria-haspopup', 'dialog')
    btn.addEventListener('click', () => open(btn))
  }

  get current(): RefFilter {
    return this.selections.size ? this.selections.get(this.scope()) ?? EMPTY : EMPTY
  }

  clear(): void {
    this.selections.delete(this.scope())
  }

  paint(): number {
    const count = this.current.size
    const label = t('ui.refFilter.title') + (count ? ` (${count})` : '')
    if (this.button.textContent !== label) {
      this.button.textContent = label
      this.button.dataset.on = count ? '1' : '0'
    }
    return count
  }

  mount(box: HTMLElement, host: RefFilterHost): () => void {
    const scope = this.scope()
    let candidates: RefCandidate[] | null = null
    let source: RefPage | null = null
    const visible = (): boolean => box.isConnected && this.button.isConnected && this.scope() === scope
    const refresh = renderRefFilter(box, {
      read: () => ({
        filter: this.current,
        candidates,
        shown: source?.shown ?? 0,
        total: source?.total,
        more: source?.more && (() => {
          if (!visible() || !source?.more || !candidates) return
          candidates = null
          refresh()
          source.more()
        }),
      }),
      labelOf: (id) => refFilterLabel(id, host.kb),
      isTag: (id) => hasList(refFilterTarget(id, host.kb), 'tag'),
      colorOf: (id) => {
        const b = refFilterTarget(id, host.kb)
        return b ? prop<string>(b, COLOR_PROP) : undefined
      },
      write: (next) => {
        if (!visible()) return
        if (next.size) this.selections.set(scope, next)
        else this.clear()
        source = null
        candidates = null
        refresh()
        host.sync()
      },
      close: host.close,
    })
    // 浮层先绘后挂，行窗在通知订阅者之后才退出 loading。
    const repaint = (): void => queueMicrotask(() => {
      if (!box.isConnected) return
      if (!visible()) return host.close()
      const next = host.source()
      if (!next) return
      if (!candidates || !source || source.key !== next.key || source.shown !== next.shown) {
        candidates = refCandidates(next.ids(), host.kb, host.omitId)
      } else if (source.total === next.total && Boolean(source.more) === Boolean(next.more)) return
      source = next
      refresh()
    })
    repaint()
    return repaint
  }
}
