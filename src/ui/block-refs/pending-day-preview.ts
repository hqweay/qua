/**
 * **未创建日期的启动头**：日期头 ＋「还没写」状态 ＋ 写作入口。
 *
 * 这块只画只读头与显式写作入口：hover／关面不写任何东西。点击写作入口后由外层物化
 * 这一天并换成真正的可编辑块预览；反链与其它查询栏由真实的 `MountArea` 承担，
 * 这里不维护第二份静态列表。
 */
import { journalDateLabel } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'

export class PendingDayPreview {
  readonly el: HTMLDivElement
  private readonly dateEl: HTMLDivElement
  private readonly writeEl: HTMLButtonElement
  private readonly loadingEl: HTMLDivElement
  private activate: (() => void) | null = null

  constructor() {
    this.el = document.createElement('div')
    this.el.className = 'block-peek-pending'
    this.el.hidden = true

    const head = document.createElement('div')
    head.className = 'block-peek-pending-head'
    this.dateEl = document.createElement('div')
    this.dateEl.className = 'block-peek-pending-date'
    const statusEl = document.createElement('div')
    statusEl.className = 'block-peek-pending-status'
    statusEl.textContent = t('ui.peek.pendingStatus')
    head.append(this.dateEl, statusEl)

    this.writeEl = document.createElement('button')
    this.writeEl.type = 'button'
    this.writeEl.className = 'block-peek-pending-write'
    const writeHint = document.createElement('span')
    writeHint.className = 'block-peek-pending-write-hint'
    writeHint.textContent = t('ui.feed.shellHint')
    this.writeEl.appendChild(writeHint)
    // 指针按下即进入真实编辑器：preventDefault 防止按钮的默认聚焦抢走新编辑器焦点
    this.writeEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      this.activate?.()
    })
    this.writeEl.addEventListener('click', () => {
      if (this.el.hidden) return
      this.activate?.()
    })

    this.loadingEl = document.createElement('div')
    this.loadingEl.className = 'block-peek-pending-note'
    this.loadingEl.textContent = t('ui.peek.loading')
    this.loadingEl.hidden = true

    this.el.append(head, this.writeEl, this.loadingEl)
  }

  /** 写作入口被明确触发（点击/键盘）：外层负责物化并把预览换成真实编辑器 */
  setOnActivate(fn: () => void): void {
    this.activate = fn
  }

  render(date: string, loading: boolean): void {
    this.dateEl.textContent = journalDateLabel(date)
    this.loadingEl.hidden = !loading
    this.el.hidden = false
  }

  setLoading(loading: boolean): void {
    this.loadingEl.hidden = !loading
  }

  hide(): void {
    this.el.hidden = true
  }
}
