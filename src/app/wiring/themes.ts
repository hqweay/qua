/**
 * **主题装配**：算出此刻用哪一套、把它的样式写进 `<style>`、给设置页一组动作。
 *
 * 主题从三处来（形状相同，见 `core/theme/definition.ts`）：内置预设、库里自己调的、插件带来的。
 * 选中的那套不在了（插件卸了、别的设备还没同步过来）⇒ 退回该亮暗的默认主题，界面不会坏。
 */
import type { ThemeApi, ThemeAppearance, ThemeItem } from '../../core/theme/api.ts'
import { DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from '../../core/theme/builtin.ts'
import { tameThemeCss, themeCssCosts, themeCssIssues } from '../../core/theme/css.ts'
import { customThemeIssues, CUSTOM_THEMES_MAX, themePackage, themesInFile, type CustomTheme } from '../../core/theme/custom.ts'
import { isThemeId, normalizeThemeName, type ThemeDefinition } from '../../core/theme/definition.ts'
import { themeColorsIn } from '../../core/theme/palette.ts'
import { effectiveThemeSelection, resolveActiveTheme } from '../../core/theme/resolve.ts'
import { darkQuery } from '../../core/infra/theme.ts'
import type { Prefs } from '../../core/storage/prefs.ts'

export interface ThemeWiringDeps {
  prefs: () => Prefs
  /** 插件带来的、此刻能用的主题 */
  pluginThemes: () => readonly ThemeDefinition[]
  save: () => void
  /** 主题或选择变了：重画界面 */
  afterChange: () => void
}

export interface ThemesController {
  api: ThemeApi
  appearance(): ThemeAppearance
  apply(appearance: ThemeAppearance): void
  /** 能选的主题变了（插件装卸、别的设备同步来一套） */
  refresh(): void
}

const THEME_STYLE_ID = 'qua-theme-css'
const DRAFT_STYLE_ID = 'qua-theme-draft-css'

/** 用 `textContent` 写，不经 HTML 解析；内容没变就不碰（写一次就是整页重算样式） */
function writeStyle(id: string, css: string): void {
  let el = document.getElementById(id)
  if (!el) {
    if (css === '') return
    el = document.head.appendChild(Object.assign(document.createElement('style'), { id }))
  }
  if (el.textContent !== css) el.textContent = css
}

const newId = (): string => `my-${crypto.randomUUID().slice(0, 8)}`

export function setupThemes(deps: ThemeWiringDeps): ThemesController {
  const listeners = new Set<() => void>()
  /** 一套主题只算一次（全文扫描最长二十万字，而界面会为各种原因反复重画） */
  const read = new Map<string, Pick<ThemeItem, 'colors' | 'costs'>>()

  const added = (): ThemeDefinition[] => {
    const mine = deps.prefs().customThemes
    return [...mine, ...deps.pluginThemes().filter((t) => !mine.some((m) => m.id === t.id))]
  }
  const readOf = (css: string): Pick<ThemeItem, 'colors' | 'costs'> => {
    let hit = read.get(css)
    if (!hit) read.set(css, (hit = { colors: themeColorsIn(tameThemeCss(css)), costs: themeCssCosts(css) }))
    return hit
  }
  const appearance = (): ThemeAppearance => resolveActiveTheme(effectiveThemeSelection(deps.prefs()), darkQuery.matches, added())

  const refresh = (): void => {
    const live = new Set(added().map((t) => t.css))
    for (const css of read.keys()) if (!live.has(css)) read.delete(css)
    deps.afterChange()
    for (const cb of [...listeners]) cb()
  }
  const setMine = (next: CustomTheme[]): void => {
    deps.prefs().customThemes = next
    deps.save()
    refresh()
  }

  const api: ThemeApi = {
    snapshot() {
      const prefs = deps.prefs()
      const { lightTheme, darkTheme } = effectiveThemeSelection(prefs)
      const { definition: _css, ...active } = appearance()
      return {
        mode: prefs.theme,
        lightTheme,
        darkTheme,
        libraryTheme: { ...prefs.libraryTheme },
        themeCustomized: { ...prefs.themeCustomized },
        themes: added().map((t) => ({ id: t.id, name: t.name, variant: t.variant, ...(t.plugin !== undefined ? { plugin: t.plugin } : {}), ...readOf(t.css) })),
        active,
      }
    },
    source(id) {
      const t = added().find((x) => x.id === id)
      return t ? { id: t.id, name: t.name, variant: t.variant, css: t.css } : null
    },
    save(source) {
      const mine = deps.prefs().customThemes
      const id = source.id ?? newId()
      const theme: CustomTheme = { id, name: normalizeThemeName(source.name), variant: source.variant, css: source.css }
      const issues = [...(isThemeId(id) ? [] : [{ code: 'id' as const }]), ...customThemeIssues(theme)]
      const known = mine.some((t) => t.id === id)
      if (!known && mine.length >= CUSTOM_THEMES_MAX) issues.push({ code: 'too-many' })
      if (issues.length > 0) return { ok: false, issues }
      setMine(known ? mine.map((t) => (t.id === id ? theme : t)) : [...mine, theme])
      return { ok: true, id, name: theme.name }
    },
    remove(id) {
      const prefs = deps.prefs()
      if (prefs.lightTheme === id) prefs.lightTheme = DEFAULT_LIGHT_THEME_ID
      if (prefs.darkTheme === id) prefs.darkTheme = DEFAULT_DARK_THEME_ID
      prefs.libraryTheme = Object.fromEntries(Object.entries(prefs.libraryTheme).filter(([, v]) => v !== id))
      setMine(prefs.customThemes.filter((t) => t.id !== id))
    },
    async importFile(bytes) {
      const found = await themesInFile(bytes)
      if (!found.ok) return { names: [], issues: found.issues }
      const mine = deps.prefs().customThemes
      const room = CUSTOM_THEMES_MAX - mine.length
      if (found.themes.length > room) return { names: [], issues: [{ code: 'too-many' }] }
      // 同一套再导一次不留两份
      const fresh = found.themes.filter((t) => !mine.some((m) => m.name === t.name && m.variant === t.variant && m.css === t.css))
      if (fresh.length > 0) setMine([...mine, ...fresh.map((t) => ({ ...t, id: newId() }))])
      return { names: found.themes.map((t) => t.name), issues: [] }
    },
    exportFile(id) {
      const t = deps.prefs().customThemes.find((x) => x.id === id)
      return t ? themePackage(t) : null
    },
    draft(css) {
      // 草稿要压过内置预设（它写在 body 上），所以同一段声明也落到 body
      const ok = css !== null && themeCssIssues(css).length === 0
      writeStyle(DRAFT_STYLE_ID, ok ? tameThemeCss(css).replace(/(^|[\s,}]):root(?=[\s,{])/g, '$1body[data-theme-preset]') : '')
    },
    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }

  return {
    api,
    appearance,
    // 进来的都校验过（库里的在归一化时、插件的在读清单时），这里只做减速处理
    apply: ({ definition }) => writeStyle(THEME_STYLE_ID, definition ? tameThemeCss(definition.css) : ''),
    refresh,
  }
}
