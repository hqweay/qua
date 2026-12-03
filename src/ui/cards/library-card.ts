/**
 * 左槽的**库卡**：抬头显示当前库名，正文列本机 `app.json` 里的库。
 * 当前库打勾；点一条切到那扇窗；抬头右侧的 `⋯` 管当前库。
 *
 * 三条口径：
 *   · 数据是**壳的事实**不是块：经桥只读地取名单，当前库取 `libraryInfo()`，
 *     不拿 `lastOpenedId` 冒充（多窗口下那不是「这一窗」）；
 *   · **持久卡壳**：重画槽只刷状态，不重建正在悬停／焦点里的 DOM；
 *   · 刷新点只有挂载／窗口回焦／管理动作回调，不轮询；异步回复带序号，卸载后不往旧 body 写。
 */
import { currentLibraryIdOf, libraryEntriesOf, type LibraryEntry } from '../../core/identity/library.ts'
import { t } from '../../core/infra/msg.ts'
import { createIcon, renderIcon } from '../../view/icons.ts'
import { cardList, cardNote } from '../chrome/card-parts.ts'
import { applyDockCardState, buildDockCard, type DockCardState } from '../dock/dock.ts'

export interface LibraryCardDeps {
  id: string
  title: string
  state: () => DockCardState
  onClose: () => void
  list(): Promise<unknown>
  info(): Promise<unknown>
  open(id: string): Promise<unknown>
  toast: (msg: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 抬头的 `⋯`：行与动作归装配层（它有 Layers 与主进程桥） */
  showMenu: (lib: LibraryEntry, anchor: DOMRect, trigger: HTMLElement, done: () => void) => void
}

/** 主进程回复里的 `status`；只认 ok，不把别的形状当成一种状态 */
function statusOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('status' in raw)) return null
  return typeof raw.status === 'string' ? raw.status : null
}

export class LibraryCard {
  readonly el: HTMLElement
  private readonly body: HTMLElement
  private readonly deps: LibraryCardDeps
  private readonly titleEl: HTMLElement | null
  private readonly more: HTMLButtonElement
  private readonly onFocus = (): void => { void this.refresh() }
  private current: LibraryEntry | null = null
  private generation = 0
  private disposed = false

  constructor(deps: LibraryCardDeps) {
    this.deps = deps
    this.body = document.createElement('div')
    this.el = buildDockCard(
      {
        id: deps.id,
        title: deps.title,
        body: this.body,
        close: { title: t('ui.dock.closeCard'), onClick: deps.onClose },
      },
      deps.state(),
    )
    this.titleEl = this.el.querySelector<HTMLElement>(':scope > .dock-card-head > .dock-card-title')
    this.more = document.createElement('button')
    this.more.type = 'button'
    this.more.className = 'dock-btn dock-card-btn library-more'
    this.more.hidden = true
    this.more.dataset.tip = t('ui.library.manage')
    this.more.setAttribute('aria-label', t('ui.library.manage'))
    renderIcon(this.more, 'lucide:ellipsis', 'ellipsis', 'sm')
    this.more.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!this.current) return
      this.deps.showMenu(this.current, this.more.getBoundingClientRect(), this.more, () => { void this.refresh() })
    })
    this.titleEl?.insertAdjacentElement('afterend', this.more)
    window.addEventListener('focus', this.onFocus)
    void this.refresh()
  }

  sync(): HTMLElement {
    applyDockCardState(this.el, this.deps.state())
    return this.el
  }

  dispose(): void {
    this.disposed = true
    window.removeEventListener('focus', this.onFocus)
    this.el.remove()
  }

  private setCurrent(lib: LibraryEntry | null): void {
    this.current = lib
    if (this.titleEl) this.titleEl.textContent = lib?.name ?? this.deps.title
    this.more.hidden = lib === null
  }

  private async refresh(): Promise<void> {
    const seq = ++this.generation
    const [listRaw, infoRaw] = await Promise.all([
      this.deps.list().catch(() => null),
      this.deps.info().catch(() => null),
    ])
    if (this.disposed || seq !== this.generation) return
    if (statusOf(listRaw) !== 'ok') {
      this.setCurrent(null)
      this.body.replaceChildren(cardNote(t(listRaw === null ? 'ui.library.desktopOnly' : 'ui.library.failed')))
      return
    }
    const libraries = libraryEntriesOf(listRaw)
    if (libraries.length === 0) {
      this.setCurrent(null)
      this.body.replaceChildren(cardNote(t('ui.library.empty')))
      return
    }

    const currentId = currentLibraryIdOf(infoRaw)
    const current = libraries.find((l) => l.id === currentId) ?? null
    this.setCurrent(current)

    const list = cardList()
    for (const lib of libraries) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'library-row'
      row.dataset.libraryId = lib.id
      if (lib.id === current?.id) row.setAttribute('aria-current', 'true')
      row.title = lib.id === current?.id ? t('ui.library.switchCurrent') : t('ui.library.switchTo')
      if (lib.id === current?.id) row.appendChild(createIcon('check', 'sm'))
      const name = document.createElement('span')
      name.className = 'library-name ui-ellipsis ui-ellipsis-grow'
      name.textContent = lib.name
      row.appendChild(name)
      row.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        void this.deps.open(lib.id).then((r) => {
          if (statusOf(r) === 'failed') this.deps.toast(t('ui.library.openFailed'), 'warn')
        }).catch(() => this.deps.toast(t('ui.library.openFailed'), 'warn'))
      })
      list.appendChild(row)
    }
    this.body.replaceChildren(list)
  }
}
