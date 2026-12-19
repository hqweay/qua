/**
 * 主题插件的**桌面宿主存储**：约定目录 `<数据根>/themes/<插件目录>/`。
 *
 * 只做通用文件 IO（列出/写入/删除/读取原始文本），**不解读 manifest 语义**：
 *   · 一个插件＝一个子目录：`manifest.json`、`theme.css`、可选 `theme.js`；
 *   · 支持用户直接把插件文件夹丢进目录，再由渲染层/核心校验并注册到主题切换器；
 *   · 安装/删除只接受安全目录名（小写字母/数字/连字符），不跟随目录外的路径；
 *   · 读取有单文件大小上限；坏目录保留为一条带 `readError` 的条目，由界面隔离列出并允许移除。
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

export const THEME_PLUGIN_KEY_RE = /^[a-z0-9][a-z0-9-]{1,63}$/
export const THEME_PLUGIN_FILE_MAX = 512 * 1024

export interface ThemePluginRawEntry {
  sourceKey: string
  origin: 'folder'
  label: string
  manifestText?: string
  cssText?: string
  jsText?: string
  readError?: string
}

export interface ThemePluginInstallInput {
  id: string
  manifestText: string
  cssText: string
  jsText?: string
}

export interface ThemePluginStore {
  readonly dir: string
  ensureDir(): Promise<void>
  list(): Promise<ThemePluginRawEntry[]>
  install(input: unknown): Promise<{ ok: true } | { ok: false; reason: string }>
  remove(sourceKey: unknown): Promise<{ ok: boolean; reason?: string }>
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

type ReadResult = { ok: true; text?: string } | { ok: false; reason: string }

async function readLimited(path: string): Promise<ReadResult> {
  let st
  try {
    st = await stat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { ok: true }
    return { ok: false, reason: 'io' }
  }
  if (!st.isFile()) return { ok: false, reason: 'not-file' }
  if (st.size > THEME_PLUGIN_FILE_MAX) return { ok: false, reason: 'too-large' }
  try {
    return { ok: true, text: await readFile(path, 'utf8') }
  } catch {
    return { ok: false, reason: 'io' }
  }
}

export function createThemePluginStore(dir: string): ThemePluginStore {
  const ensureDir = async (): Promise<void> => {
    await mkdir(dir, { recursive: true })
  }

  return {
    dir,
    ensureDir,

    async list(): Promise<ThemePluginRawEntry[]> {
      await ensureDir()
      let names: string[]
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        names = entries
          .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b))
      } catch {
        return []
      }
      const out: ThemePluginRawEntry[] = []
      for (const name of names) {
        const base = join(dir, name)
        const manifest = await readLimited(join(base, 'manifest.json'))
        if (!manifest.ok) {
          out.push({ sourceKey: name, origin: 'folder', label: name, readError: `manifest:${manifest.reason}` })
          continue
        }
        const css = await readLimited(join(base, 'theme.css'))
        if (!css.ok) {
          out.push({ sourceKey: name, origin: 'folder', label: name, readError: `css:${css.reason}` })
          continue
        }
        const js = await readLimited(join(base, 'theme.js'))
        if (!js.ok) {
          out.push({ sourceKey: name, origin: 'folder', label: name, readError: `js:${js.reason}` })
          continue
        }
        out.push({
          sourceKey: name,
          origin: 'folder',
          label: name,
          ...(manifest.text !== undefined ? { manifestText: manifest.text } : {}),
          ...(css.text !== undefined ? { cssText: css.text } : {}),
          ...(js.text !== undefined ? { jsText: js.text } : {}),
        })
      }
      return out
    },

    async install(input: unknown): Promise<{ ok: true } | { ok: false; reason: string }> {
      if (!isRecord(input)) return { ok: false, reason: 'bad-input' }
      const id = input.id
      const manifestText = input.manifestText
      const cssText = input.cssText
      const jsText = input.jsText
      if (typeof id !== 'string' || !THEME_PLUGIN_KEY_RE.test(id)) return { ok: false, reason: 'bad-id' }
      if (typeof manifestText !== 'string' || manifestText.length > THEME_PLUGIN_FILE_MAX) return { ok: false, reason: 'bad-manifest' }
      if (typeof cssText !== 'string' || cssText.length > THEME_PLUGIN_FILE_MAX) return { ok: false, reason: 'bad-css' }
      if (jsText !== undefined && (typeof jsText !== 'string' || jsText.length > THEME_PLUGIN_FILE_MAX)) {
        return { ok: false, reason: 'bad-js' }
      }
      await ensureDir()
      const target = join(dir, id)
      if (existsSync(target)) return { ok: false, reason: 'exists' }
      const temp = join(dir, `.tmp-${id}-${randomBytes(4).toString('hex')}`)
      try {
        await mkdir(temp, { recursive: true })
        await writeFile(join(temp, 'manifest.json'), manifestText, 'utf8')
        await writeFile(join(temp, 'theme.css'), cssText, 'utf8')
        if (typeof jsText === 'string' && jsText !== '') await writeFile(join(temp, 'theme.js'), jsText, 'utf8')
        if (existsSync(target)) {
          await rm(temp, { recursive: true, force: true }).catch(() => {})
          return { ok: false, reason: 'exists' }
        }
        await rename(temp, target)
        return { ok: true }
      } catch {
        await rm(temp, { recursive: true, force: true }).catch(() => {})
        return { ok: false, reason: 'io' }
      }
    },

    async remove(sourceKey: unknown): Promise<{ ok: boolean; reason?: string }> {
      if (typeof sourceKey !== 'string' || !THEME_PLUGIN_KEY_RE.test(sourceKey)) return { ok: false, reason: 'bad-key' }
      const target = join(dir, sourceKey)
      if (!existsSync(target)) return { ok: false, reason: 'not-found' }
      try {
        await rm(target, { recursive: true, force: true })
        return { ok: true }
      } catch {
        return { ok: false, reason: 'io' }
      }
    },
  }
}
