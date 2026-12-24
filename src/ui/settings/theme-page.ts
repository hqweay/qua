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
import { pickOne } from '../chrome/pick-one.ts'
import { COMMON_FONT_FAMILIES } from '../../core/infra/font-family.ts'
import type { LibraryDocPrefs, UiFontSizePref } from '../../core/storage/prefs.ts'
import { settingGroup, settingRow } from './setting-row.ts'
import '../../styles/settings-theme.css'

/** 主题页里「界面 / 文档」两组的设备偏好（字段与 core/storage/prefs 同形） */
export interface AppearanceState {
  uiFontFamily: string
  uiFontSize: UiFontSizePref
  docFontFamily: string
  codeFontFamily: string
  docFallbackFont: string
  docFontSize: number
  docLineHeight: number
  docParaGap: number
  docShowInfo: boolean
  libraryDoc: LibraryDocPrefs
}

type TypeState = Pick<LibraryDocPrefs, 'fontSize' | 'lineHeight' | 'paraGap'>

export interface ThemePageDeps {
  api: ThemeApi
  invoke: (name: string, args: Record<string, unknown>) => void
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  confirm?: (o: { title: string; body?: string; confirmLabel: string; danger?: boolean; onConfirm: () => void }) => void
  setLibraryThemeDefault?: (variant: ThemeVariant, themeId: string) => void
  followLibraryTheme?: (variant: ThemeVariant) => void
  /** 当前动效档位（设备偏好；系统减动效时呈现仍按克制，这里回显用户自己的选择） */
  motion: () => 'low' | 'high'
  patchMotion: (motion: 'low' | 'high') => void
  /** 界面 / 文档外观偏好（设备态） */
  appearance: () => AppearanceState
  patchAppearance: (patch: Partial<AppearanceState>) => void
  /** 桌面壳枚举到的本机字体族（只读 IPC）；缺席＝只用通用清单 */
  listFonts?: () => Promise<string[]>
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
const MOTIONS: readonly { value: 'low' | 'high'; label: MsgId }[] = [
  { value: 'low', label: 'ui.settings.motionLow' },
  { value: 'high', label: 'ui.settings.motionHigh' },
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
  private parked = false
  private fonts: string[] = [...COMMON_FONT_FAMILIES]
  private fontsLoaded = false
  private fontsRequested = false

  constructor(deps: ThemePageDeps) {
    this.deps = deps
    this.unsub = deps.api.subscribe(() => this.onChange())
    this.loadFonts()
    this.render()
  }

  private loadFonts(): void {
    if (this.fontsRequested || !this.deps.listFonts) return
    this.fontsRequested = true
    void this.deps
      .listFonts()
      .then((list) => {
        const names = [...new Set([...list, ...COMMON_FONT_FAMILIES].filter((x) => typeof x === 'string' && x.trim() !== ''))]
        names.sort((a, b) => a.localeCompare(b))
        this.fonts = names
        this.fontsLoaded = true
        this.render()
      })
      .catch(() => {
        this.fontsLoaded = true
        this.render()
      })
  }

  dispose(): void {
    this.unsub()
    this.deps.api.draft(null)
  }

  /** 切走时草稿留着，但界面恢复成真正在用的主题 */
  park(): void {
    this.parked = true
    this.deps.api.draft(null)
  }

  resume(): void {
    if (!this.parked) return
    this.parked = false
    if (this.draft) this.pushDraft()
    else this.render()
  }

  /** 编辑中不重画：会把正在拖的取色器和正在打的字冲掉 */
  private onChange(): void {
    if (this.parked) return
    if (this.draft) this.pushDraft()
    else if (JSON.stringify(this.deps.api.snapshot()) !== this.sig) this.render()
  }

  private render(): void {
    const snap = this.deps.api.snapshot()
    this.sig = JSON.stringify(snap)
    const body = this.root.closest<HTMLElement>('.settings-body')
    const keep = body?.scrollTop
    this.root.replaceChildren(this.appearanceCard(snap), this.interfaceCard(), this.documentCard(), this.libraryDocCard(), this.library(snap))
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

  /** 把一张缩略图**实际画出来的**十格颜色读成十六进制（变量、oklch、继承值都在浏览器那边算好） */
  private readPalette(w: HTMLElement): ThemePalette {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
    const out = {} as ThemePalette
    for (const k of THEME_COLOR_TOKENS) {
      // 每格换一颗新探针：实测 Chromium 里反复改同一颗元素的 `color: var(--k)` 会读到上一格的颜色（新建主题变全白）
      const probe = w.appendChild(el('i'))
      probe.style.setProperty('color', `var(${k})`)
      ctx!.fillStyle = getComputedStyle(probe).color
      ctx!.fillRect(0, 0, 1, 1)
      const [r, g, b] = ctx!.getImageData(0, 0, 1, 1).data
      probe.remove()
      out[k] = rgbToHex([r!, g!, b!])
    }
    return out
  }

  /* ---------------------------------------------------------- 外观卡片 */

  /**
   * 「外观」卡片：外观模式（实时双色块 + 三档分段）与动效（克制 / 丰富）收在同一张卡里。
   * 双色块就是两块真的 `.theme-wire`：当前亮/暗主题各一块，预设或自定义颜色都走同一份 token。
   */
  private appearanceCard(snap: ThemeSnapshot): HTMLElement {
    const swatch = el('span', 'theme-swatch')
    swatch.setAttribute('aria-hidden', 'true')
    for (const variant of ['light', 'dark'] as const) {
      const half = el('span', 'theme-wire')
      half.dataset.variant = variant
      half.dataset.themePreset = variant === 'light' ? snap.lightTheme : snap.darkTheme
      swatch.append(half)
    }
    const modeSeg = el('div', 'settings-theme')
    modeSeg.setAttribute('role', 'group')
    modeSeg.setAttribute('aria-label', t('ui.settings.appearanceMode'))
    for (const m of MODES) {
      const b = el('button', 'settings-theme-opt', t(m.label))
      b.type = 'button'
      b.dataset.settingsTheme = m.mode
      const on = snap.mode === m.mode
      b.setAttribute('aria-pressed', String(on))
      if (on) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        this.deps.invoke('core.view/set-theme', { mode: m.mode })
        this.render()
      })
      modeSeg.append(b)
    }
    const modeCtl = el('div', 'theme-ctl')
    modeCtl.append(swatch, modeSeg)
    const modeRow = settingRow({
      title: 'ui.settings.appearanceMode',
      desc: 'ui.settings.appearanceModeHint',
      control: modeCtl,
      settings: 'appearance-mode',
    })

    const current = this.deps.motion()
    const motionSeg = el('div', 'settings-theme')
    motionSeg.setAttribute('role', 'group')
    motionSeg.setAttribute('aria-label', t('ui.settings.motion'))
    for (const m of MOTIONS) {
      const b = el('button', 'settings-theme-opt', t(m.label))
      b.type = 'button'
      b.dataset.settingsMotion = m.value
      const on = current === m.value
      b.setAttribute('aria-pressed', String(on))
      if (on) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        if (current === m.value) return
        this.deps.patchMotion(m.value)
        this.render()
      })
      motionSeg.append(b)
    }
    const motionRow = settingRow({
      title: 'ui.settings.motion',
      desc: 'ui.settings.motionHint',
      control: motionSeg,
      settings: 'motion',
    })
    return settingGroup({ title: 'ui.settings.appearanceCard', name: 'appearance' }, [modeRow, motionRow])
  }

  /* ---------------------------------------------------------- 界面 / 文档外观 */

  private seg<T extends string>(
    attr: string,
    opts: readonly { value: T; label: MsgId }[],
    current: T | null,
    onPick: (value: T) => void,
  ): HTMLElement {
    const control = el('div', 'settings-theme')
    control.setAttribute('role', 'group')
    for (const opt of opts) {
      const b = el('button', 'settings-theme-opt', t(opt.label))
      b.type = 'button'
      b.dataset[attr] = opt.value
      const on = current === opt.value
      b.setAttribute('aria-pressed', String(on))
      if (on) b.classList.add('settings-theme-opt--on')
      b.addEventListener('click', () => {
        if (on) return
        onPick(opt.value)
      })
      control.append(b)
    }
    return control
  }

  private fontRow(
    title: MsgId,
    desc: MsgId,
    settings: string,
    value: string,
    defaultLabel: MsgId,
    pick: (value: string) => void,
  ): HTMLElement {
    const families = value !== '' && !this.fonts.includes(value) ? [value, ...this.fonts] : this.fonts
    const options = [
      { value: '', label: t(defaultLabel) },
      ...families.map((f) => ({ value: f, label: f })),
    ]
    const select = pickOne({
      options,
      value,
      className: 'theme-font-pick',
      ariaLabel: t(title),
      onChange: (v) => {
        pick(v)
        this.render()
      },
    })
    select.dataset.settingsFont = settings
    const row = settingRow({ title, desc, control: select, settings })
    if (value !== '' && this.fontsLoaded && !this.fonts.includes(value)) {
      const main = row.querySelector<HTMLElement>('.settings-row-main')
      if (main) main.append(this.hint(t('ui.settings.fontMissing'), true))
    }
    return row
  }

  private numInput(
    settings: string,
    value: number,
    min: number,
    max: number,
    step: number,
    ariaLabel: string,
    pick: (value: number) => void,
  ): HTMLInputElement {
    const input = el('input', 'ui-field theme-num')
    input.type = 'number'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(value)
    input.setAttribute('aria-label', ariaLabel)
    input.dataset.settingsNum = settings
    input.addEventListener('change', () => {
      const n = Number.parseFloat(input.value)
      if (!Number.isFinite(n)) {
        input.value = String(value)
        return
      }
      pick(n)
      this.render()
    })
    return input
  }

  private interfaceCard(): HTMLElement {
    const a = this.deps.appearance()
    const uiFont = this.fontRow(
      'ui.settings.uiFont',
      'ui.settings.uiFontHint',
      'ui-font',
      a.uiFontFamily,
      'ui.settings.uiFontSystem',
      (v) => this.deps.patchAppearance({ uiFontFamily: v }),
    )
    const uiSize = this.seg<'small' | 'default' | 'large'>(
      'settingsUiFontSize',
      [
        { value: 'small', label: 'ui.settings.fontSizeSmall' },
        { value: 'default', label: 'ui.settings.fontSizeDefault' },
        { value: 'large', label: 'ui.settings.fontSizeLarge' },
      ],
      a.uiFontSize,
      (v) => {
        this.deps.patchAppearance({ uiFontSize: v })
        this.render()
      },
    )
    const uiSizeRow = settingRow({
      title: 'ui.settings.uiFontSize',
      desc: 'ui.settings.uiFontSizeHint',
      control: uiSize,
      settings: 'ui-font-size',
    })
    return settingGroup({ title: 'ui.settings.appearanceUiGroup', name: 'interface-appearance' }, [uiFont, uiSizeRow])
  }

  /** 字号／行高／段间距三行：「文档」与「资料库」两组同一份 */
  private typeRows(kind: 'doc' | 'lib', now: TypeState, patch: (v: Partial<TypeState>) => void): HTMLElement[] {
    const attr = kind === 'doc' ? 'settingsDoc' : 'settingsLib'
    const sizePresets: readonly { value: number; label: MsgId }[] = [
      { value: 13, label: 'ui.settings.fontSizeSmall' },
      { value: 14.5, label: 'ui.settings.fontSizeDefault' },
      { value: 16, label: 'ui.settings.fontSizeLarge' },
      { value: 18, label: 'ui.settings.fontSizeXLarge' },
    ]
    const sizeVal = sizePresets.find((p) => Math.abs(p.value - now.fontSize) < 0.001)?.value
    const sizeCtl = el('div', 'theme-ctl')
    sizeCtl.append(
      this.seg(
        `${attr}FontSize`,
        sizePresets.map((p) => ({ value: String(p.value), label: p.label })),
        sizeVal !== undefined ? String(sizeVal) : null,
        (v) => patch({ fontSize: Number(v) }),
      ),
      this.numInput(`${kind}-font-size`, now.fontSize, 12, 20, 0.5, t('ui.settings.docFontSize'), (v) => patch({ fontSize: v })),
    )
    const sizeRow = settingRow({
      title: 'ui.settings.docFontSize',
      desc: 'ui.settings.docFontSizeHint',
      control: sizeCtl,
      settings: `${kind}-font-size`,
    })

    const lhPresets: readonly { value: number; label: MsgId }[] = [
      { value: 1.6, label: 'ui.settings.sizeCompact' },
      { value: 1.85, label: 'ui.settings.fontSizeDefault' },
      { value: 2.1, label: 'ui.settings.sizeRelaxed' },
    ]
    const lhVal = lhPresets.find((p) => Math.abs(p.value - now.lineHeight) < 0.001)?.value
    const lhCtl = el('div', 'theme-ctl')
    lhCtl.append(
      this.seg(
        `${attr}LineHeight`,
        lhPresets.map((p) => ({ value: String(p.value), label: p.label })),
        lhVal !== undefined ? String(lhVal) : null,
        (v) => patch({ lineHeight: Number(v) }),
      ),
      this.numInput(`${kind}-line-height`, now.lineHeight, 1.4, 2.4, 0.05, t('ui.settings.docLineHeight'), (v) => patch({ lineHeight: v })),
    )
    const lhRow = settingRow({
      title: 'ui.settings.docLineHeight',
      desc: 'ui.settings.docLineHeightHint',
      control: lhCtl,
      settings: `${kind}-line-height`,
    })

    const gapPresets: readonly { value: number; label: MsgId }[] = [
      { value: 0, label: 'ui.settings.sizeCompact' },
      { value: 6, label: 'ui.settings.fontSizeDefault' },
      { value: 12, label: 'ui.settings.sizeRelaxed' },
    ]
    const gapVal = gapPresets.find((p) => Math.abs(p.value - now.paraGap) < 0.001)?.value
    const gapCtl = el('div', 'theme-ctl')
    gapCtl.append(
      this.seg(
        `${attr}ParaGap`,
        gapPresets.map((p) => ({ value: String(p.value), label: p.label })),
        gapVal !== undefined ? String(gapVal) : null,
        (v) => patch({ paraGap: Number(v) }),
      ),
      this.numInput(`${kind}-para-gap`, now.paraGap, 0, 24, 2, t('ui.settings.docParaGap'), (v) => patch({ paraGap: v })),
    )
    const gapRow = settingRow({
      title: 'ui.settings.docParaGap',
      desc: 'ui.settings.docParaGapHint',
      control: gapCtl,
      settings: `${kind}-para-gap`,
    })
    return [sizeRow, lhRow, gapRow]
  }

  private documentCard(): HTMLElement {
    const a = this.deps.appearance()
    const patch = (p: Partial<AppearanceState>): void => {
      this.deps.patchAppearance(p)
      this.render()
    }
    const docFont = this.fontRow(
      'ui.settings.docFont',
      'ui.settings.docFontHint',
      'doc-font',
      a.docFontFamily,
      'ui.settings.docFontFollowUi',
      (v) => this.deps.patchAppearance({ docFontFamily: v }),
    )
    const codeFont = this.fontRow(
      'ui.settings.codeFont',
      'ui.settings.codeFontHint',
      'code-font',
      a.codeFontFamily,
      'ui.settings.codeFontDefault',
      (v) => this.deps.patchAppearance({ codeFontFamily: v }),
    )
    const fallbackFont = this.fontRow(
      'ui.settings.docFallbackFont',
      'ui.settings.docFallbackFontHint',
      'doc-fallback-font',
      a.docFallbackFont,
      'ui.settings.docFallbackFontNone',
      (v) => this.deps.patchAppearance({ docFallbackFont: v }),
    )

    const rows = this.typeRows('doc', { fontSize: a.docFontSize, lineHeight: a.docLineHeight, paraGap: a.docParaGap }, (v) =>
      patch({
        ...(v.fontSize !== undefined ? { docFontSize: v.fontSize } : {}),
        ...(v.lineHeight !== undefined ? { docLineHeight: v.lineHeight } : {}),
        ...(v.paraGap !== undefined ? { docParaGap: v.paraGap } : {}),
      }),
    )

    const label = el('label', 'settings-toggle')
    const box = el('input')
    box.type = 'checkbox'
    box.checked = a.docShowInfo
    box.dataset.settingsDocShowInfo = ''
    box.setAttribute('aria-label', t('ui.settings.docShowInfo'))
    box.addEventListener('change', () => patch({ docShowInfo: box.checked }))
    label.append(box)
    const infoRow = settingRow({
      title: 'ui.settings.docShowInfo',
      desc: 'ui.settings.docShowInfoHint',
      control: label,
      settings: 'doc-show-info',
    })

    return settingGroup({ title: 'ui.settings.appearanceDocGroup', name: 'document-appearance' }, [
      docFont,
      codeFont,
      fallbackFont,
      ...rows,
      infoRow,
    ])
  }

  private libraryDocCard(): HTMLElement {
    const now = this.deps.appearance().libraryDoc
    const patch = (p: Partial<LibraryDocPrefs>): void => {
      this.deps.patchAppearance({ libraryDoc: { ...this.deps.appearance().libraryDoc, ...p } })
      this.render()
    }
    const label = el('label', 'settings-toggle')
    const box = el('input')
    box.type = 'checkbox'
    box.checked = now.own
    box.dataset.settingsLibOwn = ''
    box.setAttribute('aria-label', t('ui.settings.libOwn'))
    box.addEventListener('change', () => patch({ own: box.checked }))
    label.append(box)
    return settingGroup({ title: 'ui.settings.appearanceLibGroup', name: 'library-appearance' }, [
      settingRow({
        title: 'ui.settings.libCards',
        desc: 'ui.settings.libCardsHint',
        control: this.seg(
          'settingsLibCards',
          [
            { value: 'below', label: 'ui.settings.libCardsBelow' },
            { value: 'above', label: 'ui.settings.libCardsAbove' },
          ],
          now.cards,
          (cards) => patch({ cards }),
        ),
        settings: 'lib-cards',
      }),
      settingRow({ title: 'ui.settings.libOwn', desc: 'ui.settings.libOwnHint', control: label, settings: 'lib-own' }),
      ...(now.own
        ? [
            this.fontRow('ui.settings.docFont', 'ui.settings.libFontHint', 'lib-font', now.fontFamily, 'ui.settings.docFontFollowUi', (v) => patch({ fontFamily: v })),
            ...this.typeRows('lib', now, patch),
          ]
        : []),
    ])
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
    const head = el('div', 'theme-library-head')
    head.append(el('h2', 'settings-sec-title', t('ui.settings.themeGroup')))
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
    head.append(bar)
    sec.append(head)
    if (snap.active.fallback) {
      const why = this.hint(t(`ui.theme.runtime.fallback.${snap.active.fallback}`), true)
      why.dataset.themeFallback = snap.active.fallback
      sec.append(why)
    }
    for (const issue of this.errors) sec.append(this.hint(themeIssueText(issue), true))
    if (this.draft) sec.append(this.editor(this.draft, snap))
    const shelves = el('div', 'theme-shelves')
    shelves.append(this.shelf(snap, 'light'), this.shelf(snap, 'dark'))
    sec.append(shelves)
    return sec
  }

  private shelf(snap: ThemeSnapshot, variant: ThemeVariant): HTMLElement {
    const light = variant === 'light'
    const current = light ? snap.lightTheme : snap.darkTheme
    const box = el('section', 'theme-shelf')
    box.dataset.settings = light ? 'theme-light' : 'theme-dark'
    const head = el('div', 'theme-shelf-head')
    head.append(el('h3', 'theme-shelf-title', t(light ? 'ui.theme.page.light' : 'ui.theme.page.dark')))
    head.append(el('span', 'theme-shelf-hint', t('ui.settings.themeWallHint')))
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
    if (lib.childElementCount > 0) head.append(lib)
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
