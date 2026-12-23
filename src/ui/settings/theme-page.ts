/**
 * **设置 · 主题页**：外观档位、主题卡片墙、自制主题的编辑器。
 *
 * 缩略图不是截图：它就是一小块真的界面骨架，颜色全走 `--ui-*`——内置主题靠
 * `data-theme-preset` 命中 `tokens.css` 的同一份预设，装来的主题把自己写明的颜色设在缩略图上。
 * 所以预设改了颜色，缩略图自己跟着变，这里没有第二份调色板。
 *
 * 能编辑、导出、删除的只有自己调的那些（库里的）；插件带来的只能选用或复制一份来改，
 * 装卸在插件页。
 */
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { themeIssueText } from '../../core/infra/theme.ts'
import { builtinThemesOf } from '../../core/theme/builtin.ts'
import { themeCssIssues, themeTokenValueOk } from '../../core/theme/css.ts'
import type { ThemeIssue, ThemeVariant } from '../../core/theme/definition.ts'
import {
  derivePalette,
  isHexColor,
  paletteCss,
  rgbToHex,
  splitPaletteCss,
  THEME_COLOR_TOKENS,
  type ThemeColorToken,
  type ThemePalette,
} from '../../core/theme/palette.ts'
import type { ThemeApi, ThemeItem, ThemeSnapshot } from '../../core/theme/api.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import '../../styles/settings-theme.css'

export interface ThemePageDeps {
  api: ThemeApi
  invoke: (name: string, args: Record<string, unknown>) => void
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  confirm?: (o: { title: string; body?: string; confirmLabel: string; danger?: boolean; onConfirm: () => void }) => void
  setLibraryThemeDefault?: (variant: ThemeVariant, themeId: string) => void
  followLibraryTheme?: (variant: ThemeVariant) => void
}

interface Draft {
  id?: string
  name: string
  variant: ThemeVariant
  /** null ＝ 手写的主题、还没动过取色器：保存时不往里塞配色段 */
  palette: ThemePalette | null
  /** 取色器显示用（手写主题从缩略图读出来的近似值） */
  seen: ThemePalette
  extra: string
  advanced: boolean
}

type Mode = 'system' | 'light' | 'dark'
const MODES: readonly { mode: Mode; label: MsgId }[] = [
  { mode: 'system', label: 'ui.theme.mode.system' },
  { mode: 'light', label: 'ui.theme.mode.light' },
  { mode: 'dark', label: 'ui.theme.mode.dark' },
]

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag)
  if (cls !== '') n.className = cls
  if (text !== '') n.textContent = text
  return n
}

export class ThemePage {
  readonly root = el('div', 'theme-page')
  private readonly deps: ThemePageDeps
  private draft: Draft | null = null
  private errors: ThemeIssue[] = []
  private readonly unsub: () => void
  private sig = ''

  constructor(deps: ThemePageDeps) {
    this.deps = deps
    this.unsub = deps.api.subscribe(() => this.onChange())
    this.render()
  }

  dispose(): void {
    this.unsub()
    this.deps.api.draft(null)
  }

  /** 编辑中不重画：会把正在拖的取色器和正在打的字冲掉 */
  private onChange(): void {
    if (this.draft) this.pushDraft()
    else if (JSON.stringify(this.deps.api.snapshot()) !== this.sig) this.render()
  }

  private render(): void {
    const snap = this.deps.api.snapshot()
    this.sig = JSON.stringify(snap)
    const body = this.root.closest<HTMLElement>('.settings-body')
    const keep = body?.scrollTop
    this.root.replaceChildren(this.modeTiles(snap), this.library(snap))
    if (body && keep !== undefined) body.scrollTop = keep
  }

  /* ---------------------------------------------------------- 缩略图 */

  /** `id` 给内置预设用；`colors` 给装来的主题用 */
  private wire(variant: ThemeVariant, id: string, colors?: Partial<Record<ThemeColorToken, string>>): HTMLElement {
    const w = el('span', 'theme-wire')
    w.setAttribute('aria-hidden', 'true')
    w.dataset.variant = variant
    w.dataset.themePreset = id
    if (colors) this.tint(w, colors)
    for (const part of ['side', 'side-row', 'side-row', 'side-row', 'title', 'line', 'line', 'line', 'accent']) {
      w.append(el('i', `theme-wire-${part}`))
    }
    return w
  }

  private tint(w: HTMLElement, colors: Partial<Record<ThemeColorToken, string>>): void {
    for (const [k, v] of Object.entries(colors)) if (themeTokenValueOk(v)) w.style.setProperty(k, v)
  }

  private wireOf(snap: ThemeSnapshot, variant: ThemeVariant): HTMLElement {
    const id = variant === 'light' ? snap.lightTheme : snap.darkTheme
    return this.wire(variant, id, snap.themes.find((x) => x.id === id)?.colors)
  }

  /** 把一张缩略图**实际画出来的**十格颜色读成十六进制（变量、oklch、继承值都在浏览器那边算好） */
  private readPalette(w: HTMLElement): ThemePalette {
    const probe = w.appendChild(el('i'))
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
    const out = {} as ThemePalette
    for (const k of THEME_COLOR_TOKENS) {
      probe.style.setProperty('color', `var(${k})`)
      ctx!.fillStyle = getComputedStyle(probe).color
      ctx!.fillRect(0, 0, 1, 1)
      const [r, g, b] = ctx!.getImageData(0, 0, 1, 1).data
      out[k] = rgbToHex([r!, g!, b!])
    }
    probe.remove()
    return out
  }

  /* ---------------------------------------------------------- 外观档位 */

  private modeTiles(snap: ThemeSnapshot): HTMLElement {
    const sec = el('section', 'theme-modes')
    sec.dataset.settings = 'theme'
    sec.setAttribute('role', 'group')
    sec.setAttribute('aria-label', t('ui.settings.appearance'))
    for (const m of MODES) {
      const b = el('button', 'theme-tile')
      b.type = 'button'
      b.dataset.settingsTheme = m.mode
      b.setAttribute('aria-pressed', String(snap.mode === m.mode))
      const view = el('span', 'theme-tile-view')
      if (m.mode !== 'dark') view.append(this.wireOf(snap, 'light'))
      if (m.mode !== 'light') view.append(this.wireOf(snap, 'dark'))
      b.append(view, el('span', 'theme-tile-name', t(m.label)))
      b.addEventListener('click', () => {
        this.deps.invoke('core.view/set-theme', { mode: m.mode })
        this.render()
      })
      sec.append(b)
    }
    return sec
  }

  /* ---------------------------------------------------------- 卡片墙 */

  private button(label: MsgId, icon: IconName | null, onClick: () => void): HTMLButtonElement {
    const b = el('button', 'ui-btn')
    b.type = 'button'
    if (icon) renderIcon(b.appendChild(el('span', 'theme-btn-icon')), `lucide:${icon}`, icon, 'sm')
    b.append(t(label))
    b.addEventListener('click', onClick)
    return b
  }

  private iconButton(label: MsgId, icon: IconName, key: string, onClick: () => void): HTMLButtonElement {
    const b = el('button', 'theme-card-act')
    b.type = 'button'
    b.title = t(label)
    b.setAttribute('aria-label', t(label))
    b.dataset[key] = ''
    renderIcon(b, `lucide:${icon}`, icon, 'sm')
    b.addEventListener('click', onClick)
    return b
  }

  private hint(text: string, bad = false): HTMLElement {
    const p = el('p', 'settings-hint', text)
    if (bad) p.dataset.bad = '1'
    return p
  }

  private library(snap: ThemeSnapshot): HTMLElement {
    const sec = el('section', 'theme-library')
    sec.dataset.settings = 'theme-plugins'
    const bar = el('div', 'theme-bar')
    const file = el('input')
    file.type = 'file'
    file.accept = '.zip,.json'
    file.multiple = true
    file.hidden = true
    file.dataset.themeFile = ''
    file.addEventListener('change', () => void this.importFiles(file))
    const add = this.button('ui.theme.page.new', 'plus', () => this.startNew())
    add.dataset.themeNew = ''
    const load = this.button('ui.theme.page.import', 'download', () => file.click())
    load.dataset.themeImport = ''
    bar.append(add, load, file)
    sec.append(bar)
    if (snap.active.fallback) {
      const why = this.hint(t(`ui.theme.runtime.fallback.${snap.active.fallback}`), true)
      why.dataset.themeFallback = snap.active.fallback
      sec.append(why)
    }
    for (const issue of this.errors) sec.append(this.hint(themeIssueText(issue), true))
    if (this.draft) sec.append(this.editor(this.draft, snap))
    sec.append(this.shelf(snap, 'light'), this.shelf(snap, 'dark'))
    return sec
  }

  private shelf(snap: ThemeSnapshot, variant: ThemeVariant): HTMLElement {
    const light = variant === 'light'
    const current = light ? snap.lightTheme : snap.darkTheme
    const box = el('section', 'theme-shelf')
    box.dataset.settings = light ? 'theme-light' : 'theme-dark'
    const head = el('div', 'theme-shelf-head')
    head.append(el('h2', 'settings-sec-title', t(light ? 'ui.theme.page.light' : 'ui.theme.page.dark')))
    const lib = el('div', 'theme-shelf-lib')
    if (snap.libraryTheme[variant] !== current) {
      const set = this.button('ui.settings.themeSetLibraryDefault', null, () => {
        this.deps.setLibraryThemeDefault?.(variant, current)
        this.render()
      })
      set.title = t('ui.theme.page.libraryHint')
      set.dataset.themeLibraryDefault = variant
      lib.append(set)
    }
    if (snap.themeCustomized[variant] && snap.libraryTheme[variant] !== undefined) {
      const follow = this.button('ui.settings.themeFollowLibrary', null, () => {
        this.deps.followLibraryTheme?.(variant)
        this.render()
      })
      follow.dataset.themeFollowLibrary = variant
      lib.append(follow)
    }
    head.append(lib)
    const grid = el('div', 'theme-grid')
    grid.dataset.settingsThemeSlotButtons = variant
    grid.setAttribute('role', 'group')
    grid.setAttribute('aria-label', t(light ? 'ui.settings.themeLight' : 'ui.settings.themeDark'))
    for (const b of builtinThemesOf(variant)) grid.append(this.card({ id: b.id, name: t(b.nameKey), variant }, current))
    for (const x of snap.themes) if (x.variant === variant) grid.append(this.card(x, current, x))
    box.append(head, grid)
    return box
  }

  private card(theme: { id: string; name: string; variant: ThemeVariant }, current: string, item?: ThemeItem): HTMLElement {
    const card = el('div', 'theme-card')
    const mine = item !== undefined && item.plugin === undefined
    card.dataset.themeSource = item ? (mine ? 'mine' : 'plugin') : 'builtin'
    const use = el('button', 'theme-card-use')
    use.type = 'button'
    const wire = this.wire(theme.variant, theme.id, item?.colors)
    use.append(wire, el('span', 'theme-card-name ui-ellipsis', theme.name))
    use.dataset.themeOption = theme.id
    use.setAttribute('aria-pressed', String(theme.id === current))
    use.addEventListener('click', () => {
      this.deps.invoke('core.view/set-theme-preset', { variant: theme.variant, themeId: theme.id })
      this.render()
    })
    const acts = el('div', 'theme-card-acts')
    acts.append(this.iconButton('ui.theme.page.duplicate', 'copy', 'themeDuplicate', () => this.startFrom(theme, wire, true)))
    if (mine) {
      acts.append(
        this.iconButton('ui.theme.page.edit', 'pencil', 'themeEdit', () => this.startFrom(theme, wire, false)),
        this.iconButton('ui.theme.page.export', 'upload', 'themeExport', () => this.exportTheme(item)),
        this.iconButton('ui.theme.page.remove', 'trash-2', 'themeRemove', () => this.remove(item.id, item.name)),
      )
    }
    card.append(use, acts)
    if (item?.plugin !== undefined) card.append(this.hint(t('ui.theme.page.fromPlugin', { name: item.plugin })))
    for (const cost of item?.costs ?? []) card.append(this.hint(t(`ui.theme.cost.${cost}`)))
    return card
  }

  /* ---------------------------------------------------------- 编辑器 */

  private startNew(): void {
    const snap = this.deps.api.snapshot()
    const variant = snap.active.variant
    const wire = this.root.querySelector<HTMLElement>(`[data-settings-theme-slot-buttons="${variant}"] [aria-pressed="true"] .theme-wire`)
    const seen = this.readPalette(wire ?? this.root.querySelector<HTMLElement>(`.theme-wire[data-variant="${variant}"]`)!)
    this.open({ name: t('ui.theme.page.newName'), variant, palette: seen, seen, extra: '', advanced: false })
  }

  private startFrom(theme: { id: string; name: string; variant: ThemeVariant }, wire: HTMLElement, copy: boolean): void {
    const src = this.deps.api.source(theme.id)
    const seen = this.readPalette(wire)
    const parts = src ? splitPaletteCss(src.css) : { palette: seen, extra: '' }
    this.open({
      ...(copy ? {} : { id: theme.id }),
      name: copy ? t('ui.theme.page.copyName', { name: theme.name }) : theme.name,
      variant: theme.variant,
      palette: parts.palette,
      seen: parts.palette ?? seen,
      extra: parts.extra,
      advanced: false,
    })
  }

  private open(draft: Draft): void {
    this.draft = draft
    this.errors = []
    this.render()
    this.pushDraft()
    const box = this.root.querySelector<HTMLElement>('.theme-editor')
    box?.scrollIntoView({ block: 'nearest' })
    box?.querySelector<HTMLInputElement>('[data-theme-draft-name]')?.select()
  }

  private close(): void {
    this.draft = null
    this.deps.api.draft(null)
    this.render()
  }

  private cssOf(d: Draft): string {
    return d.palette ? paletteCss(d.variant, d.palette, d.extra) : d.extra
  }

  /** 正在用的亮暗和这份主题一致时，整个界面跟着变 */
  private pushDraft(): void {
    const d = this.draft
    const live = d !== null && this.deps.api.snapshot().active.variant === d.variant
    this.deps.api.draft(live ? this.cssOf(d) : null)
  }

  private editor(d: Draft, snap: ThemeSnapshot): HTMLElement {
    const box = el('div', 'theme-editor')
    const wire = this.wire(d.variant, '', d.seen)
    const error = this.hint('', true)
    error.hidden = true
    const paint = (): void => {
      this.tint(wire, d.seen)
      this.pushDraft()
      const issue = themeCssIssues(this.cssOf(d))[0]
      error.hidden = issue === undefined
      error.textContent = issue ? themeIssueText(issue) : ''
    }

    const name = el('input', 'ui-field')
    name.type = 'text'
    name.maxLength = 80
    name.value = d.name
    name.dataset.themeDraftName = ''
    name.setAttribute('aria-label', t('ui.theme.page.name'))
    name.addEventListener('input', () => (d.name = name.value))

    const inputs = new Map<ThemeColorToken, () => void>()
    const colorRow = (token: ThemeColorToken, label: string, set: (hex: string) => void): HTMLElement => {
      const row = el('label', 'theme-color')
      const pick = el('input', 'theme-color-pick')
      pick.type = 'color'
      pick.dataset.themeColor = token
      const hex = el('input', 'ui-field theme-color-hex')
      hex.type = 'text'
      hex.spellcheck = false
      hex.setAttribute('aria-label', label)
      const sync = (): void => {
        pick.value = d.seen[token]
        if (document.activeElement !== hex) hex.value = d.seen[token]
      }
      const change = (v: string): void => {
        set(v)
        for (const f of inputs.values()) f()
        paint()
      }
      pick.addEventListener('input', () => change(pick.value))
      hex.addEventListener('input', () => {
        const v = hex.value.trim().toLowerCase()
        const full = v.startsWith('#') ? v : `#${v}`
        if (isHexColor(full)) change(full)
      })
      hex.addEventListener('blur', () => (hex.value = d.seen[token]))
      sync()
      inputs.set(token, sync)
      row.append(el('span', 'theme-color-name', label), pick, hex)
      return row
    }
    const setAll = (bg: string, accent: string): void => {
      d.seen = derivePalette(d.variant, bg, accent)
      d.palette = d.seen
    }

    const colors = el('div', 'theme-colors')
    if (d.advanced) {
      for (const k of THEME_COLOR_TOKENS) {
        colors.append(colorRow(k, t(`ui.theme.color.${k.slice(5)}` as MsgId), (v) => {
          d.seen = { ...d.seen, [k]: v }
          d.palette = d.seen
        }))
      }
    } else {
      colors.append(
        colorRow('--ui-surface', t('ui.theme.page.background'), (v) => setAll(v, d.seen['--ui-accent'])),
        colorRow('--ui-accent', t('ui.theme.color.accent'), (v) => setAll(d.seen['--ui-surface'], v)),
      )
    }
    const more = this.button(d.advanced ? 'ui.theme.page.simple' : 'ui.theme.page.advanced', null, () => {
      d.advanced = !d.advanced
      this.render()
    })
    more.dataset.themeAdvanced = ''

    const side = el('div', 'theme-editor-side')
    side.append(name)
    if (d.id === undefined) side.append(this.variantSwitch(d))
    side.append(colors, more)
    if (d.advanced) {
      const css = el('textarea', 'ui-field theme-editor-css')
      css.value = d.extra
      css.spellcheck = false
      css.placeholder = t('ui.theme.page.cssHint')
      css.setAttribute('aria-label', t('ui.theme.page.css'))
      css.addEventListener('input', () => {
        d.extra = css.value
        paint()
      })
      side.append(css)
    }
    side.append(error)
    if (snap.active.variant !== d.variant) side.append(this.hint(t('ui.theme.page.otherMode')))

    const save = this.button(d.id === undefined ? 'ui.theme.page.create' : 'ui.theme.page.save', null, () => this.save())
    save.dataset.themeSave = ''
    save.dataset.active = '1'
    const foot = el('div', 'theme-editor-foot')
    foot.append(save, this.button('ui.confirm.cancel', null, () => this.close()))
    side.append(foot)
    box.append(wire, side)
    return box
  }

  private variantSwitch(d: Draft): HTMLElement {
    const seg = el('div', 'settings-theme')
    for (const v of ['light', 'dark'] as const) {
      const b = el('button', 'ui-btn settings-theme-opt', t(v === 'light' ? 'ui.theme.mode.light' : 'ui.theme.mode.dark'))
      b.type = 'button'
      b.dataset.themeDraftVariant = v
      if (d.variant === v) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        if (d.variant === v) return
        d.variant = v
        d.seen = derivePalette(v, d.seen['--ui-surface'], d.seen['--ui-accent'])
        d.palette = d.seen
        this.render()
        this.pushDraft()
      })
      seg.append(b)
    }
    return seg
  }

  private save(): void {
    const d = this.draft
    if (!d) return
    const r = this.deps.api.save({ ...(d.id !== undefined ? { id: d.id } : {}), name: d.name, variant: d.variant, css: this.cssOf(d) })
    if (!r.ok) {
      this.errors = r.issues
      this.render()
      return
    }
    this.errors = []
    this.draft = null
    // 新做的主题直接用上：做它就是为了用它
    if (d.id === undefined) this.deps.invoke('core.view/set-theme-preset', { variant: d.variant, themeId: r.id })
    this.deps.api.draft(null)
    this.deps.toast?.(t('ui.theme.page.saved', { name: r.name }), 'ok')
    this.render()
  }

  /* ---------------------------------------------------------- 收发 */

  private exportTheme(item: ThemeItem): void {
    const zip = this.deps.api.exportFile(item.id)
    if (!zip) return
    const url = createBlobUrl(new Blob([zip], { type: 'application/zip' }))
    const a = el('a')
    a.href = url
    a.download = `${item.name.replace(/[\\/:*?"<>|]/g, '-')}.zip`
    a.click()
    window.setTimeout(() => revokeBlobUrl(url), 30_000)
  }

  private async importFiles(input: HTMLInputElement): Promise<void> {
    const files = [...(input.files ?? [])]
    input.value = ''
    if (files.length === 0) return
    this.errors = []
    const names: string[] = []
    for (const f of files) {
      const r = await this.deps.api.importFile(new Uint8Array(await f.arrayBuffer()))
      names.push(...r.names)
      this.errors.push(...r.issues)
    }
    if (names.length > 0) this.deps.toast?.(t('ui.theme.page.imported', { names: names.join('、') }), 'ok')
    this.render()
  }

  private remove(id: string, name: string): void {
    const run = (): void => {
      if (this.draft?.id === id) this.close()
      this.deps.api.remove(id)
    }
    if (!this.deps.confirm) return run()
    this.deps.confirm({
      title: t('ui.theme.page.removeTitle', { name }),
      body: t('ui.theme.page.removeBody'),
      confirmLabel: t('ui.theme.page.remove'),
      danger: true,
      onConfirm: run,
    })
  }
}
