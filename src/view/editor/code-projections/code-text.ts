/**
 * 代码身体的**读态投影**（接口 ＋ 代码文本投影）。
 *
 * 源是事实、投影是呈现：`_code` 永不因读态而改写；投影只有 mount/update/dispose
 * 三个动作——新增一种可渲染的身体（图表、公式……）＝新增一个投影实现，不改壳。
 *
 * 语法色是**补色不是第二套机制**：先按纯文本画（语言包是异步 chunk，不能为色卡
 * 卡住挂载），parser 到位后按此刻的源重画一次；换语言重取 parser。没有 parser
 * 的语言与超长源保持纯文本——同一投影的降级，颜色与编辑器共用一份（`code-highlight`）。
 */
import { t } from '../../../core/infra/msg.ts'
import { canonicalLang, codeTextOf, LANG_PROP, prop, type Block, type CodeLang } from '../../../core/index.ts'
import { loadCodeParser } from '../code-island.ts'
import { paintHighlightedCode, shouldHighlight, type CodeParser } from '../code-highlight.ts'

export interface CodeProjection {
  /** 投影自己的 DOM（读态焦点件：可聚焦、可拖选；壳不往里画东西） */
  readonly el: HTMLElement
  /** 模型变了（外部写入／撤销／换语言）：按当前块重画 */
  update(block: Block): void
  /** 点它有自己的含义（表格行、按钮）：壳不把单击当成「要改源码」 */
  ownsClicks?(): boolean
  dispose(): void
}

/**
 * 空身体的读态：一句可点的占位。占位走 `data-ph`（与标题行同一套 CSS 契约），
 * 不进 `textContent`——它不是内容，被拖选/复制到就成假数据了。
 */
export function paintEmptyBody(el: HTMLElement, empty: boolean): void {
  if (empty) el.dataset.empty = '1'
  else delete el.dataset.empty
}

/**
 * 读态的代码文本投影。
 *
 * `wraps` 是**这一块此刻折不折行**（缺省折行）：读态与写态吃同一份判据——
 * 读态只把它写成 `data-wrap`（CSS 决定 `pre-wrap`／横滚），不在 JS 里算换行位置。
 */
export function mountCodeTextProjection(block: Block, wraps: () => boolean = () => true): CodeProjection {
  const pre = document.createElement('pre')
  pre.className = 'blk-code-read'
  pre.tabIndex = 0
  pre.dataset.ph = t('ui.code.clickToEdit')

  let disposed = false
  /** `undefined`＝加载中；`null`＝这门语言没有 parser（纯文本）；其余＝可补色 */
  let parser: CodeParser | null | undefined
  let parserLang: CodeLang | '' = ''
  // paint 一定先于 ensureParser 跑，这里的初值只是让类型不引空串分支
  let lastLang: CodeLang = 'plain'
  let lastText: string | null = null

  const paint = (b: Block) => {
    const lang = canonicalLang(prop<string>(b, LANG_PROP))
    lastLang = lang
    pre.dataset.codeLang = lang
    const text = codeTextOf(b)
    lastText = text
    // 折行是缺省：属性缺席就是折行，少一个 DOM 状态
    if (wraps()) delete pre.dataset.wrap
    else pre.dataset.wrap = '0'
    paintEmptyBody(pre, text === '')
    if (text === '') {
      pre.textContent = ''
      return
    }
    if (parser && shouldHighlight(text)) paintHighlightedCode(pre, text, parser)
    else pre.textContent = text
  }

  const ensureParser = (lang: CodeLang) => {
    // 同一门语言（无论加载中还是已就绪）不重复发车；换语言才重取
    if (parserLang === lang) return
    parserLang = lang
    parser = undefined
    void loadCodeParser(lang).then((p) => {
      if (disposed || parserLang !== lang) return
      parser = p
      // 到位后按**此刻**的源补色：只重画投影，不碰模型
      if (lastText !== null && lastLang === lang && p && shouldHighlight(lastText)) {
        paintHighlightedCode(pre, lastText, p)
      }
    })
  }

  paint(block)
  ensureParser(lastLang)

  return {
    el: pre,
    update(b: Block) {
      if (disposed) return
      const lang = canonicalLang(prop<string>(b, LANG_PROP))
      if (lang === lastLang && codeTextOf(b) === lastText) {
        // 只改块标题/属性时正文没变：换折行偏好才动 data-wrap，不重铺高亮
        if (wraps()) delete pre.dataset.wrap
        else pre.dataset.wrap = '0'
        return
      }
      paint(b)
      ensureParser(lastLang)
    },
    dispose() {
      disposed = true
      pre.remove()
    },
  }
}
