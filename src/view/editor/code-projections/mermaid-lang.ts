/**
 * Mermaid 的最小写态语法：只认 `%%` 行注释。
 *
 * 为什么只有注释：Mermaid 的语法按图型分叉，一份「半个」解析器会把合法源错标成
 * 非法——注释是所有图型共用的唯一无歧义记号，宁可只给它上色，也不给错误的高亮。
 * 图表的**读态**不是高亮文本而是渲染结果（投影按语言挑），写态的纯文本不是降级，是本分。
 *
 * 导出的是**裸解析器**（与 legacy-modes 的加载点同一形状，包装归 `code-island`）。
 */
import type { StringStream } from '@codemirror/language'

export const mermaidParser = {
  token(stream: StringStream): string | null {
    if (stream.match('%%')) {
      stream.skipToEnd()
      return 'comment'
    }
    stream.next()
    return null
  },
}
