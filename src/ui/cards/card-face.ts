/**
 * **闪卡的那一面**：抬头（范围、复习／管理、顺序）＋ 身体。
 *
 * 全应用只有一台。悬浮窗和页签是它的两个落脚处，搬家不重建，所以「在页签打开」不丢进度。
 */
import { t } from '../../core/infra/msg.ts'
import { createIcon } from '../../view/icons.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { dismissFloating } from '../overlay/overlay-dismiss.ts'
import { ManageView, type ManageDeps } from './manage-view.ts'
import { ReviewView, type ReviewDeps } from './review-view.ts'
import { renderScopePicker, type ScopePickerDeps } from './scope-picker.ts'

export type CardPage = 'review' | 'manage'

export interface CardFaceDeps {
  review: ReviewDeps
  manage: ManageDeps
  scope: ScopePickerDeps
  page: () => CardPage
  setPage: (p: CardPage) => void
  scopeLabel: () => string
  /** 右上角那颗：复习页换顺序，管理页换分组 */
  optionLabel: () => string
  openOptions: (anchor: DOMRect, trigger: HTMLElement) => void
  toTab: () => void
  close: () => void
  /** 登记一次 Esc；返回解除函数 */
  captureEscape: (close: () => void) => () => void
}

export class CardFace {
  readonly root = document.createElement('div')
  private readonly deps: CardFaceDeps
  private readonly head = document.createElement('div')
  private readonly body = document.createElement('div')
  private readonly review: ReviewView
  private readonly manage: ManageView
  private picker: HTMLElement | null = null
  private veil: HTMLElement | null = null
  private offEsc: (() => void) | null = null

  constructor(deps: CardFaceDeps) {
    this.deps = deps
    this.review = new ReviewView(deps.review)
    this.manage = new ManageView(deps.manage)
    this.root.className = 'card-face'
    this.head.className = 'card-head'
    this.body.className = 'card-page'
    this.root.append(this.head, this.body)
    this.root.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || this.deps.page() !== 'review') return
      const at = e.target as HTMLElement
      const typing = at.closest('input, textarea, select, [contenteditable="true"]') !== null
      // 焦点在某颗按钮上时，空格和回车归那颗按钮
      const onButton = at.closest('button') !== null && (e.key === ' ' || e.key === 'Enter')
      if ((typing || onButton) && !this.review.isEditing) return
      if (!this.review.key(e)) return
      e.preventDefault()
      e.stopPropagation()
    })
    this.root.addEventListener('pointerdown', (e) => {
      if (this.picker && !this.picker.contains(e.target as Node) && !(e.target as HTMLElement).closest('.card-scope-btn')) this.closePicker()
    })
  }

  get floating(): boolean {
    return this.veil !== null
  }

  get shown(): boolean {
    return this.root.isConnected
  }

  get isEditing(): boolean {
    return this.review.isEditing
  }

  render(): void {
    this.renderHead()
    const page = this.deps.page()
    this.root.dataset.page = page
    const view = page === 'review' ? this.review : this.manage
    if (view.root.parentElement !== this.body) this.body.replaceChildren(view.root)
    view.render()
    if (this.picker) this.renderPicker()
    if (this.shown && !this.root.contains(document.activeElement)) this.focus()
  }

  /** 库变了：正在就地改的那张不重画，免得打断输入 */
  refresh(): void {
    if (this.shown && !this.review.isEditing) this.render()
  }

  focus(): void {
    ;(this.deps.page() === 'review' ? this.review.root : this.manage.root).focus({ preventScroll: true })
  }

  clearPicked(): void {
    this.manage.clearPicked()
  }

  private renderHead(): void {
    const page = this.deps.page()
    const scope = document.createElement('button')
    scope.type = 'button'
    scope.className = 'card-scope-btn'
    scope.append(this.deps.scopeLabel(), createIcon('chevron-down', 'sm'))
    scope.addEventListener('click', () => (this.picker ? this.closePicker() : this.openPicker()))
    const seg = document.createElement('div')
    seg.className = 'card-seg'
    for (const p of ['review', 'manage'] as const) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = t(p === 'review' ? 'ui.card.review' : 'ui.card.manage')
      b.setAttribute('aria-pressed', String(page === p))
      b.addEventListener('click', () => this.deps.setPage(p))
      seg.append(b)
    }
    const gap = document.createElement('span')
    gap.className = 'card-head-gap'
    const option = document.createElement('button')
    option.type = 'button'
    option.className = 'card-head-btn'
    option.append(this.deps.optionLabel(), createIcon('chevron-down', 'sm'))
    option.addEventListener('click', () => this.deps.openOptions(option.getBoundingClientRect(), option))
    const plain = (label: string, run: () => void): HTMLElement => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'card-head-btn'
      b.textContent = label
      b.addEventListener('click', run)
      return b
    }
    this.head.replaceChildren(scope, seg, gap, option)
    if (this.floating) this.head.append(plain(t('ui.card.toTab'), () => this.deps.toTab()), plain(t('ui.card.close'), () => this.deps.close()))
  }

  private openPicker(): void {
    this.picker = document.createElement('div')
    this.picker.className = 'card-picker'
    this.root.append(this.picker)
    this.renderPicker()
  }

  private renderPicker(): void {
    const top = this.picker!.querySelector('.card-scope-list')?.scrollTop ?? 0
    renderScopePicker(this.picker!, {
      ...this.deps.scope,
      pick: (scopes, close) => {
        if (close) this.closePicker()
        this.deps.scope.pick(scopes, close)
      },
    })
    const list = this.picker!.querySelector('.card-scope-list')
    if (list) list.scrollTop = top
  }

  private closePicker(): void {
    this.picker?.remove()
    this.picker = null
  }

  /* ------------------------------------------------------------ 落脚处 */

  /** 悬浮：背后整个界面模糊，点背后不关（评分点偏一下不该丢掉这一屏） */
  float(): void {
    if (this.veil) return
    const veil = document.createElement('div')
    veil.className = 'card-veil'
    const win = document.createElement('div')
    win.className = 'card-window'
    win.setAttribute('role', 'dialog')
    win.setAttribute('aria-modal', 'true')
    win.setAttribute('aria-label', t('ui.card.review'))
    win.append(this.root)
    veil.append(win)
    document.body.append(veil)
    registerOverlayRoot(veil)
    this.veil = veil
    this.offEsc = this.deps.captureEscape(() => {
      if (this.picker) this.closePicker()
      else if (this.review.isEditing) this.review.endEdit()
      else this.deps.close()
    })
    this.render()
    this.focus()
  }

  /** 收起悬浮窗；`keep` ＝ 根节点要搬去页签，不淡出 */
  unfloat(keep = false): void {
    const veil = this.veil
    if (!veil) return
    this.veil = null
    this.offEsc?.()
    this.offEsc = null
    this.closePicker()
    if (keep) {
      this.root.remove()
      veil.remove()
    } else dismissFloating(veil, () => this.root.remove())
  }

  mount(host: HTMLElement): void {
    this.unfloat(true)
    if (this.root.parentElement !== host) host.replaceChildren(this.root)
    this.render()
    this.focus()
  }

  /** 页签切走：根节点摘下来，进度留着 */
  park(): void {
    if (!this.veil) this.root.remove()
  }

  dispose(): void {
    this.unfloat(true)
    this.review.dispose()
    this.root.remove()
  }
}
