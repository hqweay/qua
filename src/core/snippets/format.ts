/**
 * 代码片段格式化（纯逻辑、零依赖）：统一换行、去行尾空白、按括号层级整理缩进。
 *
 * 刻意保守：不重排/合并语句、不补分号、不改写字符串/模板/块注释内部文本（多行模板与块注释
 * 行原样保留，避免改变字面量内容）。这不是 Prettier 的完整重写，只保证缩进与空白可读。
 */
import type { SnippetType } from './snippet.ts'

function formatCssOrJs(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let depth = 0
  let inBlockComment = false
  let inTemplate = false
  let blank = 0

  const scan = (line: string): void => {
    let i = 0
    while (i < line.length) {
      const ch = line[i]!
      if (inBlockComment) {
        if (ch === '*' && line[i + 1] === '/') {
          inBlockComment = false
          i += 2
        } else i++
        continue
      }
      if (inTemplate) {
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === '`') {
          inTemplate = false
          i++
          continue
        }
        i++
        continue
      }
      if (ch === '/' && line[i + 1] === '/') break
      if (ch === '/' && line[i + 1] === '*') {
        inBlockComment = true
        i += 2
        continue
      }
      if (ch === '"' || ch === "'") {
        const quote = ch
        i++
        while (i < line.length) {
          if (line[i] === '\\') {
            i += 2
            continue
          }
          if (line[i] === quote) {
            i++
            break
          }
          i++
        }
        continue
      }
      if (ch === '`') {
        inTemplate = true
        i++
        continue
      }
      if (ch === '{' || ch === '(' || ch === '[') depth++
      else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
      i++
    }
  }

  for (const raw of lines) {
    if (inBlockComment || inTemplate) {
      out.push(raw.trimEnd())
      scan(raw)
      continue
    }
    const trimmed = raw.trim()
    if (trimmed === '') {
      if (blank === 0 && out.length > 0) out.push('')
      blank++
      continue
    }
    blank = 0
    let leading = 0
    while (leading < trimmed.length && /[}\])]/.test(trimmed[leading]!)) leading++
    const indent = Math.max(0, depth - leading)
    out.push(`${'  '.repeat(indent)}${trimmed}`)
    scan(trimmed)
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

export function formatSnippetContent(type: SnippetType, source: string): string {
  void type
  if (source.trim() === '') return ''
  return formatCssOrJs(source)
}
