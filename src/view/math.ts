/**
 * 数学式的**渲染端口**：TeX 源 → 一棵 DOM。
 *
 * 为什么是一层端口而不是各处直接 `import katex`：
 *   行内原子、数学块、编辑浮层的预览、将来的导出预览都问同一个问题
 *   「这段源此刻长什么样」。把渲染器钉在一个函数后面，将来若实测证明
 *   Temml（MathML、输出小 3–4 倍）更合适，换的是这一层，不是每个调用点。
 *
 * 选 KaTeX 的理由是**一致性**，不是体积：它自带字体与 CSS，Electron 与 web demo
 * 同一套度量；MathML 走 `htmlAndMathml` 输出，屏幕阅读器拿得到语义。
 * `trust:false` + `throwOnError:false` 是安全与坏公式的默认档：
 * 不执行用户给的命令、不因一条坏公式炸掉整行。
 */
import katex from 'katex'

export interface MathRenderOpts {
  display?: boolean
  /** 浮层预览用：错误也照常画（红字），不额外抛 */
  preview?: boolean
}

/**
 * 把 TeX 渲染进 `host`（会替换 host 的全部子节点）。
 *
 * 空源不画 KaTeX 的空壳：浮层/空数学块需要一个稳定的「还没写」占位，
 * 而不是一片看起来加载失败的空白。判据在调用方给的 `empty` 文案。
 */
/**
 * **渲染缓存**：同一段 `{tex, display}` 在整屏/卡片/预览里只跑一次 KaTeX。
 *
 * 为什么不是每次 `katex.render`：虚拟化滚进滚出、行重画、同一公式在正文与卡片
 * 两处露面，都会重复解析同一段源。KaTeX 输出只由 `tex`＋`display`＋固定选项决定
 * （颜色继承正文，不进缓存），所以按这两个键存 HTML 是纯收益。
 *
 * 上限 500 条：公式通常远少于这个数；超出后丢最早的一条，避免长会话无界增长。
 */
const MATH_CACHE_MAX = 500
const mathCache = new Map<string, string>()

function mathHtml(tex: string, display: boolean): string {
  const key = `${display ? 'D' : 'I'}:${tex}`
  const hit = mathCache.get(key)
  if (hit !== undefined) return hit
  const html = katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    maxExpand: 1000,
    output: 'htmlAndMathml',
  })
  if (mathCache.size >= MATH_CACHE_MAX) {
    const first = mathCache.keys().next()
    if (!first.done) mathCache.delete(first.value)
  }
  mathCache.set(key, html)
  return html
}

/**
 * 把 TeX 渲染进 `host`（会替换 host 的全部子节点）。
 *
 * 空源不画 KaTeX 的空壳：浮层/空数学块需要一个稳定的「还没写」占位，
 * 而不是一片看起来加载失败的空白。判据在调用方给的 `empty` 文案。
 */
export function renderMathInto(host: HTMLElement, tex: string, opts: MathRenderOpts = {}): void {
  host.replaceChildren()
  host.classList.toggle('math-display', opts.display === true)
  if (tex.trim() === '') {
    host.dataset.mathEmpty = '1'
    return
  }
  delete host.dataset.mathEmpty
  try {
    // KaTeX 输出是可信的：`trust:false` 禁掉了用户命令，错误也是 KaTeX 自己转义的。
    // 用 innerHTML 而不是 `katex.render` 是为了吃上面的字符串缓存；不要再往这里塞用户 HTML。
    host.innerHTML = mathHtml(tex, opts.display === true)
  } catch (err) {
    // `throwOnError:false` 已经兜住绝大多数坏源；这一支只防 KaTeX 自身的意外
    // （例如极大嵌套导致栈溢出）。让这一格显示错误，而不是把整行渲染带崩。
    const note = document.createElement('span')
    note.className = 'math-broken'
    note.dataset.tip = err instanceof Error ? err.message : String(err)
    note.textContent = tex
    host.append(note)
  }
}
