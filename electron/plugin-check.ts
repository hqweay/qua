/**
 * 插件目录检查的主进程入口：只读文件，判据全在 core 的 `checkPluginPackage`（与宿主同源）。
 * 供 `qua plugin check <dir>` 与外部 AI 使用；不装载插件，也不启动库。
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { checkPluginPackage, PLUGIN_FILES_MAX, type PluginCheckFile, type PluginCheckResult, type PluginIssue } from '../src/core/plugin/manifest.ts'

export const PLUGIN_ISSUE_TEXT: Record<PluginIssue, string> = {
  'manifest-missing': 'plugin.json is missing',
  'manifest-json': 'plugin.json is not valid JSON',
  id: 'id may only use lowercase letters, digits and hyphens (2-64 characters)',
  name: 'name is missing or too long',
  version: 'version is missing or has an invalid shape',
  api: 'api must be 1',
  permissions: 'permissions may only contain read, write and network',
  hosts: 'network permission and hosts must match; hosts must be https origins',
  panels: 'panels is malformed (id, title, html file)',
  settings: 'settings is malformed',
  themes: 'themes is malformed',
  'theme-css': 'a theme CSS file is missing, empty, or has forbidden CSS',
  'js-missing': 'index.js is required when there are no panels or themes',
  'js-too-long': 'index.js is too large (2 MB at most)',
  'js-syntax': 'index.js brackets or quotes do not balance',
  'js-import': 'index.js cannot use import; bundle it into one file',
  duplicate: 'another plugin uses this id',
  read: 'a file could not be read',
  'file-name': 'file names may only use letters, digits, ".", "-" and "_" (no spaces or Chinese)',
  'too-many-files': `too many files (${PLUGIN_FILES_MAX} at most)`,
  'too-large': 'the package is too large (30 MB at most)',
  'file-missing': 'a file declared in plugin.json is missing',
}

async function walk(base: string): Promise<string[]> {
  const out: string[] = []
  const step = async (at: string): Promise<void> => {
    const entries = await readdir(at, { withFileTypes: true })
    // 文件在前：即使目录里文件过多，根目录的 plugin.json/index.js 也已经被收进来
    entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const p = join(at, e.name)
      if (e.isDirectory()) await step(p)
      else if (e.isFile()) out.push(relative(base, p).split(sep).join('/'))
      if (out.length > PLUGIN_FILES_MAX) return
    }
  }
  await step(base)
  return out.sort()
}

export async function checkPluginDir(dir: string): Promise<PluginCheckResult> {
  const paths = await walk(dir)
  const files: PluginCheckFile[] = []
  for (const path of paths) {
    const full = join(dir, path)
    const st = await stat(full)
    const text =
      path === 'plugin.json' || path === 'index.js' || path.endsWith('.css')
        ? await readFile(full, 'utf8')
        : undefined
    files.push({ path, size: st.size, ...(text !== undefined ? { text } : {}) })
  }
  return checkPluginPackage(files)
}
