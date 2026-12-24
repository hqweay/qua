/**
 * 本机字体族枚举（只读 IPC `qua:app/fonts`）：给设置 › 主题 › 界面/文档字体下拉用。
 * 失败/平台不支持时退回通用字体清单；结果按进程缓存，不落盘。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { COMMON_FONT_FAMILIES } from '../src/core/infra/font-family.ts'

const run = promisify(execFile)

let cache: Promise<string[]> | null = null

function clean(list: readonly string[]): string[] {
  const out = new Set<string>()
  for (const raw of list) {
    const name = raw.trim().replace(/\s+/g, ' ')
    if (name !== '' && name.length <= 80) out.add(name)
  }
  if (out.size === 0) for (const f of COMMON_FONT_FAMILIES) out.add(f)
  return [...out].sort((a, b) => a.localeCompare(b))
}

async function enumerate(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }',
        ],
        { timeout: 8000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      )
      return clean(stdout.split(/\r?\n/))
    }
    if (process.platform === 'linux') {
      const { stdout } = await run('fc-list', ['--format=%{family}\n'], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
      const names = stdout.split(/\r?\n/).flatMap((line) => line.split(','))
      return clean(names)
    }
  } catch {
    // 枚举失败/命令缺失：退回通用清单（不阻断设置页）
  }
  return clean([])
}

export function listSystemFonts(): Promise<string[]> {
  if (!cache) cache = enumerate()
  return cache
}
