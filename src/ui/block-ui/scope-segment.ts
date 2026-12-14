/**
 * 三态/二态范围选择行共用的一排按钮（染色范围与引用展开策略同形）。
 *
 * 几何由 `.ui-btn` 原语给，这里只负责 one-of 语义：当前档 `aria-pressed` ＋ `data-active`，
 * 点已选档不重写（避免一次无意义的落盘与重画）。
 */
export interface ScopeSegmentOption {
  value: string
  label: string
  active: boolean
  /** 悬停解释（例如「跟随源块：当前开」） */
  tip?: string
  /** 写到按钮上的 `data-*`（调用方的选择器契约） */
  data?: Record<string, string>
}

export function scopeSegment(
  base: string,
  ariaLabel: string,
  options: readonly ScopeSegmentOption[],
  onPick: (value: string) => void,
): HTMLElement {
  const seg = document.createElement('div')
  seg.className = `${base}-seg`
  seg.setAttribute('role', 'group')
  seg.setAttribute('aria-label', ariaLabel)
  for (const opt of options) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `ui-btn ${base}-btn`
    btn.textContent = opt.label
    btn.setAttribute('aria-pressed', opt.active ? 'true' : 'false')
    if (opt.active) btn.dataset.active = '1'
    if (opt.tip) btn.dataset.tip = opt.tip
    if (opt.data) {
      for (const [k, v] of Object.entries(opt.data)) btn.dataset[k] = v
    }
    btn.addEventListener('click', () => {
      if (opt.active) return
      onPick(opt.value)
    })
    seg.appendChild(btn)
  }
  return seg
}
