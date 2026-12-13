/**
 * 左槽的**库卡**：抬头显示当前库名，正文列本机 `app.json` 里的库。
 * 当前库打勾；点一行切到那扇窗；每行右侧 `⋯` 只操作那一行。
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
  /** 某一行的 `⋯`：动作与菜单归装配层（它有 Layers 与主进程桥） */
  showMenu: (lib: LibraryEntry, anchor: DOMRect, trigger: HTMLElement, done: () => void) => void
  /** 列表末尾的「加入已有库…」：全局动作，不属于任何一行 */
  addExisting: (done: () => void) => void
  /** 列表末尾的「新建库…」：只问名字，固定数据根下建 */
  createNew: (anchor: DOMRect, done: () => void) => void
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
  private readonly onFocus = (): void => { void this.refresh() }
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

  private async refresh(): Promise<void> {
    const seq = ++this.generation
    const [listRaw, infoRaw] = await Promise.all([
      this.deps.list().catch(() => null),
      this.deps.info().catch(() => null),
    ])
    if (this.disposed || seq !== this.generation) return
    if (statusOf(listRaw) !== 'ok') {
      this.setTitle(null)
      this.body.replaceChildren(cardNote(t(listRaw === null ? 'ui.library.desktopOnly' : 'ui.library.failed')))
      return
    }
    const libraries = libraryEntriesOf(listRaw)
    if (libraries.length === 0) {
      this.setTitle(null)
      this.body.replaceChildren(cardNote(t('ui.library.empty')))
      return
    }

    const currentId = currentLibraryIdOf(infoRaw)
    const current = libraries.find((l) => l.id === currentId) ?? null
    this.setTitle(current)

    const list = cardList()
    for (const lib of libraries) {
      const row = document.createElement('div')
      row.className = 'library-row'
      row.dataset.libraryId = lib.id
      if (lib.id === current?.id) row.setAttribute('aria-current', 'true')

      const main = document.createElement('button')
      main.type = 'button'
      main.className = 'library-main'
      main.title = lib.id === current?.id ? t('ui.library.switchCurrent') : t('ui.library.switchTo')
      if (lib.id === current?.id) main.appendChild(createIcon('check', 'sm'))
      if (lib.pathZone === 'too-deep' || lib.pathZone === 'tight') {
        const warn = createIcon('triangle-alert', 'sm')
        warn.classList.add('library-path-warn')
        const tip = document.createElementNS('http://www.w3.org/2000/svg', 'title')
        tip.textContent = t(lib.pathZone === 'too-deep' ? 'ui.library.pathTooDeepHint' : 'ui.library.pathTightHint')
        warn.appendChild(tip)
        main.appendChild(warn)
      }
      const name = document.createElement('span')
      name.className = 'library-name ui-ellipsis ui-ellipsis-grow'
      name.textContent = lib.name
      main.appendChild(name)
      main.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        void this.deps.open(lib.id).then((r) => {
          if (statusOf(r) === 'failed') this.deps.toast(t('ui.library.openFailed'), 'warn')
        }).catch(() => this.deps.toast(t('ui.library.openFailed'), 'warn'))
      })

      const more = document.createElement('button')
      more.type = 'button'
      more.className = 'library-more'
      more.title = t('ui.library.manage')
      more.setAttribute('aria-label', t('ui.library.manage'))
      renderIcon(more, 'lucide:ellipsis', 'ellipsis', 'sm')
      more.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        this.deps.showMenu(lib, more.getBoundingClientRect(), more, () => { void this.refresh() })
      })

      row.append(main, more)
      list.appendChild(row)
    }

    const create = document.createElement('button')
    create.type = 'button'
    create.className = 'library-add'
    create.dataset.libraryAction = 'new'
    create.appendChild(createIcon('plus', 'sm'))
    const createText = document.createElement('span')
    createText.textContent = t('ui.library.new')
    create.appendChild(createText)
    create.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.createNew(create.getBoundingClientRect(), () => { void this.refresh() })
    })
    list.appendChild(create)

    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'library-add'
    add.dataset.libraryAction = 'add-existing'
    add.appendChild(createIcon('plus', 'sm'))
    const addText = document.createElement('span')
    addText.textContent = t('ui.library.addExisting')
    add.appendChild(addText)
    add.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.deps.addExisting(() => { void this.refresh() })
    })
    list.appendChild(add)
    this.body.replaceChildren(list)
  }

  private setTitle(current: LibraryEntry | null): void {
    if (this.titleEl) this.titleEl.textContent = current?.name ?? this.deps.title
  }
}
