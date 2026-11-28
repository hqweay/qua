/**
 * 代码身体的**读态投影**（接口 ＋ 纯文本投影）。
 *
 * 源是事实、投影是呈现：`_code` 永不因读态而改写；投影只有 mount/update/dispose
 * 三个动作——新增一种可渲染的身体（图表、公式……）＝新增一个投影实现，不改壳。
 * 纯文本不是「另一套机制」，是高亮缺席时同一投影的形状；静态高亮落地后这里
 * 只换画法，接口与壳都不动。
 */
import { t } from '../../../core/infra/msg.ts'
import { canonicalLang, codeTextOf, LANG_PROP, prop, type Block } from '../../../core/index.ts'

export interface CodeProjection {
  /** 投影自己的 DOM（读态焦点件：可聚焦、可拖选；壳不往里画东西） */
  readonly el: HTMLElement
  /** 模型变了（外部写入／撤销／换语言）：按当前块重画 */
  update(block: Block): void
  dispose(): void
}

/** 语言 → 投影的**纯判据**：图表语言给图表投影，其余一律代码文本（含未知语言） */
export function projectionIdFor(lang: string): 'mermaid' | 'text' {
  return canonicalLang(lang) === 'mermaid' ? 'mermaid' : 'text'
}

/**
 * 空身体的读态：一句可点的占位。占位走 `data-ph`（与标题行同一套 CSS 契约），
 * 不进 `textContent`——它不是内容，被拖选/复制到就成假数据了。
 */
export function paintEmptyBody(el: HTMLElement, empty: boolean): void {
  if (empty) el.dataset.empty = '1'
  else delete el.dataset.empty
}

export function mountCodeTextProjection(block: Block): CodeProjection {
  const pre = document.createElement('pre')
  pre.className = 'blk-code-read'
  pre.tabIndex = 0
  pre.dataset.ph = t('ui.code.clickToEdit')

  const paint = (b: Block) => {
    pre.dataset.codeLang = canonicalLang(prop<string>(b, LANG_PROP))
    const text = codeTextOf(b)
    paintEmptyBody(pre, text === '')
    pre.textContent = text
  }
  paint(block)

  return {
    el: pre,
    update: paint,
    dispose() {
      pre.remove()
    },
  }
}
