/**
 * Markdown 文件开头的 YAML frontmatter：**标题与正文的分界**只有这一份判据。
 *
 * 阅读面不能把 frontmatter 当正文渲染（`---\n title: X\n---` 在 CommonMark 里会变成
 * 水平线＋setext 标题），标题提取也不能另写一套扫描。同一个切分结果喂两边：
 * `data` 给书名/元信息，`body` 给阅读器解析，`bodyOffset` 保留原始字符偏移。
 *
 * 只收简单 `key: value` 行（标量）；嵌套 YAML／列表不解析成值——阅读器要的是正文
 * 边界，书名要的是 `title`，超出这一格的元信息不能猜。
 */

export interface Frontmatter {
  /** 开头是不是一份闭合的 frontmatter（未闭合 ⇒ false，整份都算正文） */
  present: boolean
  /** 顶层标量键值（去引号、去首尾空白；只认简单单行值） */
  data: Record<string, string>
  /** 去掉 frontmatter 后的正文（原样保留换行） */
  body: string
  /** `body` 在输入里的起点（字符偏移；没有 frontmatter 时为 0） */
  bodyOffset: number
}

function unquote(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    return s.slice(1, -1).trim()
  }
  return s
}

/**
 * 切出开头的 YAML frontmatter。
 *
 * 闭区间必须以 `---` / `...` 独占一行结束；没闭合按「不是 frontmatter」处理，
 * 不吞掉正文（坏 YAML 不该让整篇文档打不开，也不该静默少一段）。
 */
export function splitFrontmatter(source: string): Frontmatter {
  const bom = source.startsWith('\uFEFF') ? 1 : 0
  const first = lineOf(source, bom)
  if (first.text.trim() !== '---') {
    return { present: false, data: {}, body: source, bodyOffset: 0 }
  }
  const data: Record<string, string> = {}
  let pos = first.next
  while (pos < source.length) {
    const line = lineOf(source, pos)
    const trimmed = line.text.trim()
    if (trimmed === '---' || trimmed === '...') {
      return {
        present: true,
        data,
        body: source.slice(line.next),
        bodyOffset: line.next,
      }
    }
    // 顶层键只有零缩进；缩进行（嵌套对象/列表）不是阅读器要的值，跳过
    if (/^[^\s#]/.test(line.text)) {
      const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.text)
      if (m) {
        const value = unquote(m[2] ?? '')
        if (value !== '') data[m[1]!] = value
      }
    }
    pos = line.next
  }
  return { present: false, data: {}, body: source, bodyOffset: 0 }
}

function lineOf(source: string, from: number): { text: string; next: number } {
  const nl = source.indexOf('\n', from)
  if (nl < 0) return { text: source.slice(from), next: source.length }
  const raw = source.slice(from, nl)
  return { text: raw.endsWith('\r') ? raw.slice(0, -1) : raw, next: nl + 1 }
}
