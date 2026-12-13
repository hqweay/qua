/**
 * **筛选里指向一块的值，沿用正文行内替身的语法**（一份画法，三个宿主共用）。
 *
 * 正文里的行内标签是 `#名` token（`view` 的 `.atom-tag`：实底＋600，显式配色
 * 换 soft 底＋色字）。筛选面此前三处各画各的：候选 chip 是无修饰边框
 * （认不出是标签）、条件树值槽只有标签行有 pill 底且无身份色、收起态摘要里
 * `#名` 只是一串字符。值指向谁与它住在哪个容器无关——语法一份，容器各异。
 */
import { identityColorCss } from '../../core/index.ts'

/**
 * 一枚行内标签 token：形状／字重／配色全部复用编辑器 `.atom-tag` 规则，
 * 这里只补「显式 `_color` 才染」这一档（未配色随宿主，保持中性）。
 */
export function inlineTagEl(name: string, color?: string): HTMLSpanElement {
  const el = document.createElement('span')
  el.className = 'atom-tag'
  if (color !== undefined && color !== '') {
    el.style.color = identityColorCss(color)
    el.style.setProperty('--chip-bg', identityColorCss(color, 'soft'))
  }
  const label = document.createElement('span')
  label.className = 'atom-label'
  label.textContent = `#${name}`
  el.appendChild(label)
  return el
}

/** 给一枚已存在的值控件染身份色（读色字段的原值；缺席不染）。返回是否染上。 */
export function paintTargetColor(el: HTMLElement, color?: string): boolean {
  if (color === undefined || color === '') return false
  el.style.color = identityColorCss(color)
  el.style.setProperty('--chip-bg', identityColorCss(color, 'soft'))
  return true
}
