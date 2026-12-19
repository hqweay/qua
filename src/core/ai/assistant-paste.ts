/**
 * 粘贴文本是否是本地文件路径：只接受整段文本都是绝对路径（可带成对引号、按行分隔），
 * 普通提问文本仍走原 textarea 插入。读取与校验在主进程/附件导入层完成，这里只做纯识别。
 */
const WINDOWS_ABS = /^[A-Za-z]:[\\/]/
const UNC_ABS = /^\\\\/
const POSIX_ABS = /^\//

function cleanPathLine(line: string): string | null {
  let text = line.trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      text = text.slice(1, -1).trim()
    }
  }
  if (text === '' || text.length > 4096 || /[\u0000-\u001F\u007F]/.test(text)) return null
  if (WINDOWS_ABS.test(text) || UNC_ABS.test(text) || POSIX_ABS.test(text)) return text
  return null
}

export function assistantLocalPathOf(text: string): string | null {
  if (/[\r\n]/.test(text.trim())) return null
  return cleanPathLine(text)
}

export function assistantLocalPathsFromPaste(text: string): string[] | null {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
  if (!lines.length) return null
  const paths: string[] = []
  for (const line of lines) {
    const path = cleanPathLine(line)
    if (!path) return null
    paths.push(path)
    if (paths.length >= 16) break
  }
  return paths
}
