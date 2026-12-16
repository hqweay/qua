/**
 * 页内查找条：只画控件与转发输入；匹配、滚动、高亮都归装配层的查找控制器。
 *
 * 不挂 `role="dialog"` 的模态语义：查找条不是模态，焦点可以回到正文继续编辑，
 * 高亮也留在页上（Esc 或关闭钮才收）。键盘口径与浏览器查找一致：↵ 下一处、
 * ⇧↵ 上一处、⌘G/⇧⌘G 同义；输入法组合期不把拼音中间态当查询词提交。
 */
import { t } from '../../core/infra/msg.ts'
import type { FindFlags } from '../../core/search/in-page-find.ts'
import { renderIcon } from '../../view/icons.ts'

export type FindFlagKey = keyof FindFlags

export interface FindBarUiState {
  /** 当前命中下标（0 起）；没有命中时 -1 */
  index: number
  total: number
  error: 'invalid-regex' | null
  hasQuery: boolean
  /** 当前视图的图内文字仍在装入/识别：不能用「无结果」冒充最终状态 */
  ocrPending?: boolean
}

export interface FindBarDeps {
  onTerm: (term: string) => void
  onToggle: (key: FindFlagKey) => void
  onNext: () => void
  onPrev: () => void
  onClose: () => void
}

export class FindBar {
  readonly root: HTMLDivElement
  readonly input: HTMLInputElement
  private readonly count: HTMLSpanElement
  private readonly prevBtn: HTMLButtonElement
  private readonly nextBtn: HTMLButtonElement

  constructor(
    private readonly deps: FindBarDeps,
    init: { term: string; flags: FindFlags },
  ) {
    this.root = document.createElement('div')
    this.root.className = 'find-bar'
    this.root.setAttribute('role', 'search')
    this.root.setAttribute('aria-label', t('ui.find.label'))

    this.input = document.createElement('input')
    this.input.className = 'find-bar-input'
    this.input.type = 'text'
    this.input.value = init.term
    this.input.placeholder = t('ui.find.placeholder')
    this.input.spellcheck = false
    this.input.autocomplete = 'off'
    this.input.setAttribute('aria-label', t('ui.find.label'))

    this.count = document.createElement('span')
    this.count.className = 'find-bar-count'
    this.count.setAttribute('role', 'status')
    this.count.setAttribute('aria-live', 'polite')

    const actions = document.createElement('div')
    actions.className = 'find-bar-actions'

    const makeBtn = (className: string, icon: string, label: string): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = className
      btn.dataset.tip = label
      btn.setAttribute('aria-label', label)
      renderIcon(btn, icon, 'search', 'sm')
      return btn
    }

    const toggleSpecs: readonly [FindFlagKey, string, string][] = [
      ['caseSensitive', 'lucide:case-sensitive', t('ui.find.case')],
      ['wholeWord', 'lucide:whole-word', t('ui.find.whole')],
      ['regex', 'lucide:regex', t('ui.find.regex')],
    ]
    for (const [key, icon, label] of toggleSpecs) {
      const btn = makeBtn('find-bar-toggle', icon, label)
      btn.dataset.opt = key
      btn.setAttribute('aria-pressed', String(init.flags[key]))
      btn.addEventListener('click', () => {
        btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-pressed') !== 'true'))
        this.deps.onToggle(key)
        this.focusInput()
      })
      actions.appendChild(btn)
    }

    const sep = document.createElement('span')
    sep.className = 'find-bar-sep'
    actions.appendChild(sep)

    this.prevBtn = makeBtn('find-bar-nav', 'lucide:chevron-up', t('ui.find.prev'))
    this.nextBtn = makeBtn('find-bar-nav', 'lucide:chevron-down', t('ui.find.next'))
    this.prevBtn.dataset.action = 'prev'
    this.nextBtn.dataset.action = 'next'
    this.prevBtn.addEventListener('click', () => {
      this.deps.onPrev()
      this.focusInput()
    })
    this.nextBtn.addEventListener('click', () => {
      this.deps.onNext()
      this.focusInput()
    })
    const closeBtn = makeBtn('find-bar-close', 'lucide:x', t('ui.find.close'))
    closeBtn.dataset.action = 'close'
    closeBtn.addEventListener('click', () => this.deps.onClose())
    actions.append(this.prevBtn, this.nextBtn, closeBtn)

    this.root.append(this.input, this.count, actions)

    let composing = false
    this.input.addEventListener('compositionstart', () => {
      composing = true
    })
    this.input.addEventListener('compositionend', () => {
      composing = false
      this.deps.onTerm(this.input.value)
    })
    this.input.addEventListener('input', (e) => {
      if (composing || (e as InputEvent).isComposing === true) return
      this.deps.onTerm(this.input.value)
    })
    this.input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.deps.onClose()
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) this.deps.onPrev()
        else this.deps.onNext()
        return
      }
      const mod = e.metaKey || e.ctrlKey
      if (mod && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        e.stopPropagation()
        this.input.select()
        return
      }
      if (mod && !e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) this.deps.onPrev()
        else this.deps.onNext()
      }
    })
  }

  focusAndSelect(): void {
    this.focusInput()
    this.input.select()
  }

  focusInput(): void {
    this.input.focus({ preventScroll: true })
  }

  setState(state: FindBarUiState): void {
    const invalid = state.error !== null
    const pending = state.ocrPending === true
    this.input.setAttribute('aria-invalid', String(invalid))
    this.count.removeAttribute('title')
    if (state.error !== null) {
      this.count.textContent = t('ui.find.invalidRegex')
      this.count.dataset.state = 'error'
      this.count.hidden = false
    } else if (!state.hasQuery) {
      this.count.textContent = ''
      this.count.removeAttribute('data-state')
      this.count.hidden = true
    } else if (pending && state.total === 0) {
      this.count.textContent = t('ui.ocr.recognizing')
      this.count.title = t('ui.ocr.recognizing')
      this.count.dataset.state = 'pending'
      this.count.hidden = false
    } else if (state.total === 0) {
      this.count.textContent = t('ui.find.noResults')
      this.count.dataset.state = 'empty'
      this.count.hidden = false
    } else {
      const count = t('ui.find.count', { n: state.index + 1, total: state.total })
      this.count.textContent = pending ? `${count} · …` : count
      if (pending) this.count.title = t('ui.ocr.recognizing')
      this.count.dataset.state = pending ? 'pending' : 'ok'
      this.count.hidden = false
    }
    const navDisabled = invalid || state.total === 0
    this.prevBtn.disabled = navDisabled
    this.nextBtn.disabled = navDisabled
  }
}
