/**
 * **自己调的主题**：库的事实，跟着库同步——换设备、网页版都看得到。
 *
 * 分享出去就是一个主题插件（zip：`plugin.json` ＋ `theme.css`），别人在主题页导入或当插件装都行。
 * 旧的单文件包 `.qua-theme.json` 还读得进来，不再写出去。
 */
import { entryBytes, zipEntries, zipOf } from '../infra/zip.ts'
import { parsePluginManifest, pluginText } from '../plugin/manifest.ts'
import { themeCssIssues } from './css.ts'
import { isThemeId, isThemeVariant, normalizeThemeName, type ThemeIssue, type ThemeVariant } from './definition.ts'

export interface CustomTheme {
  id: string
  name: string
  variant: ThemeVariant
  css: string
}

export const CUSTOM_THEMES_MAX = 50
export const THEME_NAME_MAX = 80

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export function customThemeIssues(t: Pick<CustomTheme, 'name' | 'css'>): ThemeIssue[] {
  const name = normalizeThemeName(t.name)
  return [...(name === '' || name.length > THEME_NAME_MAX ? [{ code: 'name' as const }] : []), ...themeCssIssues(t.css)]
}

/** 库里读出来的（可能来自别的设备、别的版本）：坏的丢掉，不让它把界面拖垮 */
export function normalizeCustomThemes(raw: unknown): CustomTheme[] {
  const out: CustomTheme[] = []
  for (const v of Array.isArray(raw) ? (raw as unknown[]) : []) {
    if (!isRecord(v) || !isThemeId(v.id) || typeof v.name !== 'string' || !isThemeVariant(v.variant) || typeof v.css !== 'string') continue
    const t: CustomTheme = { id: v.id, name: normalizeThemeName(v.name), variant: v.variant, css: v.css }
    if (out.some((x) => x.id === t.id) || customThemeIssues(t).length > 0) continue
    out.push(t)
    if (out.length >= CUSTOM_THEMES_MAX) break
  }
  return out
}

type Found = { ok: true; themes: Omit<CustomTheme, 'id'>[] } | { ok: false; issues: ThemeIssue[] }

/** 从一个分享文件里取出主题：主题插件的 zip，或旧的 `.qua-theme.json` */
export async function themesInFile(bytes: Uint8Array): Promise<Found> {
  const themes: Omit<CustomTheme, 'id'>[] = []
  try {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const files = zipEntries(bytes)
      const at = [...files.keys()].filter((p) => p === 'plugin.json' || p.endsWith('/plugin.json')).sort((a, b) => a.length - b.length)[0]
      if (at === undefined) return { ok: false, issues: [{ code: 'file-no-theme' }] }
      const read = async (path: string): Promise<string> => new TextDecoder().decode(await entryBytes(files.get(path)))
      const m = parsePluginManifest(await read(at))
      if (!m.ok) return { ok: false, issues: [{ code: 'file' }] }
      const root = at.slice(0, -'plugin.json'.length)
      for (const x of m.manifest.themes) themes.push({ name: pluginText(x.name, 'zh'), variant: x.variant, css: await read(root + x.file) })
    } else {
      const v: unknown = JSON.parse(new TextDecoder().decode(bytes))
      const m = isRecord(v) ? v.manifest : undefined
      if (isRecord(v) && isRecord(m) && typeof m.name === 'string' && isThemeVariant(m.variant)) {
        themes.push({ name: m.name, variant: m.variant, css: typeof v.css === 'string' ? v.css : '' })
      }
    }
  } catch {
    return { ok: false, issues: [{ code: 'file' }] }
  }
  if (themes.length === 0) return { ok: false, issues: [{ code: 'file-no-theme' }] }
  const issues = themes.flatMap(customThemeIssues)
  return issues.length > 0 ? { ok: false, issues } : { ok: true, themes }
}

/** 打成一个主题插件 */
export function themePackage(t: CustomTheme): Uint8Array {
  const manifest = { api: 1, id: t.id, name: t.name, version: '1.0.0', icon: 'lucide:palette', themes: [{ id: t.id, name: t.name, variant: t.variant, file: 'theme.css' }] }
  const enc = new TextEncoder()
  return zipOf([{ path: 'plugin.json', data: enc.encode(`${JSON.stringify(manifest, null, 2)}\n`) }, { path: 'theme.css', data: enc.encode(t.css) }])
}
