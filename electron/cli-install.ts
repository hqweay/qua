/**
 * 已打包应用的一键命令行入口安装（不依赖系统 Node）：
 * - macOS/Linux：在 PATH 目录建 symlink，指向 app 内的 `cli/qua`（它用 Electron-as-node 跑
 *   `app.asar/dist-electron/qua-cli.cjs`）；
 * - Windows：把安装目录里的 `resources/cli`（含 `qua.cmd`）加入用户 PATH。
 */
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)

export interface CliInstallOptions {
  packaged?: boolean
  platform?: NodeJS.Platform
  /** 应用 Resources 目录（生产：app.getAppPath() 的 dirname；内含 cli/qua 或 cli/qua.cmd） */
  resourcesDir: string
  home?: string
  /** 测试可覆盖 POSIX 目标目录；产品缺省 macOS 为 /usr/local/bin，其它为 ~/.local/bin */
  targetDir?: string
}

export type CliInstallResult =
  | { ok: true; path: string }
  | { ok: false; error: string; cancelled?: boolean }

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function installPosixLink(source: string, targetDir: string, targetFile: string): void {
  mkdirSync(targetDir, { recursive: true })
  if (existsSync(targetFile) || lstatExists(targetFile)) {
    let st
    try {
      st = lstatSync(targetFile)
    } catch {
      st = null
    }
    if (st && !st.isSymbolicLink()) throw new Error(`target exists and is not a symlink: ${targetFile}`)
    try {
      unlinkSync(targetFile)
    } catch {
      // 目标刚被清除
    }
  }
  symlinkSync(source, targetFile)
}

function lstatExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

async function installMacWithAdmin(source: string): Promise<CliInstallResult> {
  const tempDir = mkdtempSync(join(tmpdir(), 'qua-cli-install-'))
  const script = join(tempDir, 'install.sh')
  try {
    writeFileSync(
      script,
      [
        '#!/bin/sh',
        'set -e',
        'mkdir -p /usr/local/bin',
        'if [ -e /usr/local/bin/qua ] && [ ! -L /usr/local/bin/qua ]; then echo "target exists" >&2; exit 3; fi',
        `ln -sfn ${shQuote(source)} /usr/local/bin/qua`,
        '',
      ].join('\n'),
      { mode: 0o700 },
    )
    const apple = `do shell script "sh ${script.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" with administrator privileges`
    await execFileP('osascript', ['-e', apple])
    return { ok: true, path: '/usr/local/bin/qua' }
  } catch (e) {
    if (/User canceled|User cancelled/i.test(String((e as { stderr?: string }).stderr ?? ''))) {
      return { ok: false, error: 'cancelled', cancelled: true }
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

async function addWindowsPath(dir: string): Promise<CliInstallResult> {
  const ps = [
    `$dir = '${dir.replace(/'/g, "''")}'`,
    `$cur = [Environment]::GetEnvironmentVariable('Path', 'User')`,
    `$parts = @()`,
    `if ($cur) { $parts = @($cur -split ';' | Where-Object { $_ -and ($_.TrimEnd('\\') -ne $dir.TrimEnd('\\')) }) }`,
    `$parts += $dir`,
    `[Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')`,
    `Add-Type -Namespace QuaCli -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.IntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.IntPtr lpdwResult);'`,
    `$out = [System.IntPtr]::Zero`,
    `[QuaCli.Native]::SendMessageTimeout([System.IntPtr]0xffff, 0x001A, [System.IntPtr]::Zero, 'Environment', 2, 1000, [ref]$out) | Out-Null`,
  ].join('\n')
  try {
    await execFileP('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(ps, 'utf16le').toString('base64'),
    ])
    return { ok: true, path: join(dir, 'qua.cmd') }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function installCliCommand(options: CliInstallOptions): Promise<CliInstallResult> {
  if (options.packaged === false) return { ok: false, error: 'developer checkout: use node bin/qua.mjs' }
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  if (platform === 'win32') {
    const dir = join(options.resourcesDir, 'cli')
    if (!existsSync(join(dir, 'qua.cmd'))) return { ok: false, error: `missing launcher: ${join(dir, 'qua.cmd')}` }
    return addWindowsPath(dir)
  }
  const source = join(options.resourcesDir, 'cli', 'qua')
  if (!existsSync(source)) return { ok: false, error: `missing launcher: ${source}` }
  try {
    chmodSync(source, 0o755)
  } catch {
    // 应用目录只读时由 symlink 目标执行位决定；失败留给真正执行暴露
  }
  const defaultDir = platform === 'darwin' ? '/usr/local/bin' : join(home, '.local', 'bin')
  const targetDir = options.targetDir ?? defaultDir
  const targetFile = join(targetDir, 'qua')
  try {
    installPosixLink(source, targetDir, targetFile)
    return { ok: true, path: targetFile }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (platform === 'darwin' && options.targetDir === undefined && (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')) {
      return installMacWithAdmin(source)
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
