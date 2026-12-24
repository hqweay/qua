/**
 * 字体族名的归一与 CSS 栈拼装（纯函数）：界面 / 文档 / 代码三处字体设置共用一份判据。
 *
 * 只允许安全的族名：空白折叠、剥掉首尾引号、拒绝分号/花括号/反斜杠/控制字符。
 * 落盘的旧字体名在别的机器不存在时由 CSS 栈自然回退（排在同族系统栈之前）。
 */
export function normalizeFontFamily(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim()
  if (s === '' || s.length > 80) return ''
  if (/[;{}\\]/.test(s)) return ''
  return s.replace(/\s+/g, ' ')
}

/** 一个族名 → 合法的 CSS 字符串（双引号包裹，转义反斜杠与双引号） */
export function quoteFontFamily(family: string): string {
  return `"${family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function uiFontStackOf(family: string): string {
  const f = normalizeFontFamily(family)
  return f === '' ? '' : `${quoteFontFamily(f)}, var(--ui-font-system-stack)`
}

export function docFontStackOf(family: string, fallback: string): string {
  const f = normalizeFontFamily(family)
  const fb = normalizeFontFamily(fallback)
  const parts: string[] = []
  if (f !== '') parts.push(quoteFontFamily(f))
  if (fb !== '') parts.push(quoteFontFamily(fb))
  if (parts.length === 0) return ''
  parts.push('var(--ui-font-system-stack)')
  return parts.join(', ')
}

export function docCodeFontStackOf(family: string, fallback: string): string {
  const f = normalizeFontFamily(family)
  const fb = normalizeFontFamily(fallback)
  const parts: string[] = []
  if (f !== '') parts.push(quoteFontFamily(f))
  if (fb !== '') parts.push(quoteFontFamily(fb))
  if (parts.length === 0) return ''
  parts.push('var(--ui-font-mono)')
  return parts.join(', ')
}

/** 网页版（无主进程枚举）也能挑的常用字体；桌面壳会把本机已装 family 并进来 */
export const COMMON_FONT_FAMILIES: readonly string[] = [
  'Microsoft YaHei',
  'Microsoft YaHei UI',
  'SimSun',
  'SimHei',
  'KaiTi',
  'FangSong',
  'DengXian',
  'PingFang SC',
  'Hiragino Sans GB',
  'Noto Sans SC',
  'Noto Serif SC',
  'Source Han Sans SC',
  'Source Han Serif SC',
  'Segoe UI',
  'Arial',
  'Helvetica Neue',
  'Georgia',
  'Times New Roman',
  'Inter',
  'Consolas',
  'Cascadia Code',
  'Cascadia Mono',
  'JetBrains Mono',
  'Fira Code',
  'SF Mono',
  'Menlo',
  'Courier New',
  'monospace',
]
