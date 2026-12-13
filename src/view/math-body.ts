/**
 * **数学块的身体**：`_math` → KaTeX 投影。
 *
 * 与行内 `MathRun` 是两种露面（同 inline code / code block）：行内那枚是正文里的
 * 1 格原子；这一块的身体是公式自己的面。行是标题，身体是源——源只在这里读。
 *
 * 没有编辑器实例：点击进源浮层由装配层在 `onEdit` 里接；静态投影不接就只读。
 */
import { mathBodyOf } from '../core/index.ts'
import type { Block } from '../core/index.ts'
import { t } from '../core/infra/msg.ts'
import { renderMathInto } from './math.ts'

export interface MathBodyOpts {
  /** 点击身体的去处（打开源浮层）；静态投影面不传 ⇒ 只读 */
  onEdit?: (blockId: string) => void
}

export function drawMathBody(b: Block, into: HTMLElement, opts: MathBodyOpts = {}): void {
  into.replaceChildren()
  const tex = mathBodyOf(b).trim()
  const render = document.createElement('div')
  render.className = 'math-body-render'
  renderMathInto(render, tex, { display: true })
  if (tex === '') {
    const empty = document.createElement('span')
    empty.className = 'atom-math-empty'
    empty.textContent = t('ui.math.add')
    render.append(empty)
  }
  into.append(render)
  if (tex === '') into.dataset.empty = '1'
  else delete into.dataset.empty
  // 属性赋值（不是 addEventListener）：同一宿主会被保留行重贴，监听器不能越积越多。
  into.onmousedown = opts.onEdit ? (e) => e.stopPropagation() : null
  into.onclick = opts.onEdit
    ? (e) => {
        e.preventDefault()
        e.stopPropagation()
        opts.onEdit!(b.id)
      }
    : null
}
