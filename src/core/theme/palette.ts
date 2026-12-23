/**
 * **自制主题的配色**（纯函数，零 DOM）：选一个底色、一个强调色，其余十格由它们推出来。
 *
 * 推导在 OKLCH 里做（明度与人眼一致），文字按对比度下限求明度 ⇒ 底色怎么选字都读得清。
 * 产物是主题 CSS 里带标记的一段：编辑器下次打开只认这一段，标记之外是用户自己写的样式。
 */
import type { ThemeVariant } from './definition.ts'

/** 编辑器管的颜色（顺序＝高级面板里的顺序） */
export const THEME_COLOR_TOKENS = [
  '--ui-surface',
  '--ui-surface-raised',
  '--ui-surface-sunken',
  '--ui-canvas',
  '--ui-text',
  '--ui-text-secondary',
  '--ui-text-tertiary',
  '--ui-border',
  '--ui-border-subtle',
  '--ui-accent',
] as const
export type ThemeColorToken = (typeof THEME_COLOR_TOKENS)[number]
export type ThemePalette = Record<ThemeColorToken, string>

type Rgb = readonly [number, number, number]
interface Oklch { l: number; c: number; h: number }

const HEX_RE = /^#([0-9a-f]{6})$/i
export const isHexColor = (v: unknown): v is string => typeof v === 'string' && HEX_RE.test(v)

const toRgb = (hex: string): Rgb => {
  const n = Number.parseInt(HEX_RE.exec(hex)![1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
export const rgbToHex = (rgb: Rgb): string =>
  '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const gamma = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)

function toOklch(hex: string): Oklch {
  const [r, g, b] = toRgb(hex).map((v) => linear(v / 255)) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(a, bb), h: Math.atan2(bb, a) }
}

/** 超出屏幕色域就降彩度，明度与色相不动 */
function toHex({ l, c, h }: Oklch): string {
  const L = Math.min(1, Math.max(0, l))
  for (let k = c; ; k = k < 0.002 ? 0 : k * 0.92) {
    const a = k * Math.cos(h)
    const b = k * Math.sin(h)
    const x = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const y = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const z = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
    const rgb = [
      4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
      -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
      -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
    ] as const
    if (k === 0 || rgb.every((v) => v >= -0.0005 && v <= 1.0005)) {
      return rgbToHex(rgb.map((v) => gamma(Math.max(0, v)) * 255) as unknown as Rgb)
    }
  }
}

const luminance = (hex: string): number => {
  const [r, g, b] = toRgb(hex).map((v) => linear(v / 255)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrastOf(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** 从 `from` 起朝远离底色的方向推明度，直到够清楚（或到头） */
function readable(from: Oklch, on: string, min: number, darker: boolean): string {
  let cur = from
  for (let i = 0; i < 60; i++) {
    const hex = toHex(cur)
    if (contrastOf(hex, on) >= min || (darker ? cur.l <= 0 : cur.l >= 1)) return hex
    cur = { ...cur, l: cur.l + (darker ? -0.02 : 0.02) }
  }
  return toHex(cur)
}

export function derivePalette(variant: ThemeVariant, background: string, accent: string): ThemePalette {
  const picked = toOklch(background)
  const light = variant === 'light'
  // 亮色主题的底不能太暗、暗色主题的底不能太亮：越界时留色相，明度拉回来
  const bg: Oklch = { ...picked, l: light ? Math.max(picked.l, 0.86) : Math.min(picked.l, 0.34) }
  const surface = toHex(bg)
  const shade = (dl: number, chroma = 1): string => toHex({ l: bg.l + dl, c: bg.c * chroma, h: bg.h })
  const ink = (l: number, min: number): string =>
    readable({ l, c: Math.min(bg.c * 1.2, 0.04), h: bg.h }, surface, min, light)
  const ac = toOklch(accent)
  return {
    '--ui-surface': surface,
    '--ui-surface-raised': light ? toHex({ l: Math.min(1, bg.l + 0.025), c: bg.c * 0.5, h: bg.h }) : shade(0.045),
    '--ui-surface-sunken': shade(-0.03, 1.15),
    '--ui-canvas': shade(-0.06, 1.3),
    '--ui-text': ink(light ? 0.25 : 0.94, 9),
    '--ui-text-secondary': ink(light ? 0.42 : 0.81, 6),
    '--ui-text-tertiary': ink(light ? 0.52 : 0.68, 4.5),
    '--ui-border': shade(light ? -0.13 : 0.12, light ? 1.5 : 1.2),
    '--ui-border-subtle': shade(light ? -0.07 : 0.06, 1.2),
    '--ui-accent': readable(ac, surface, 4.5, light),
  }
}

const OPEN = '/* qua:colors */'
const CLOSE = '/* /qua:colors */'
const DECL_RE = /(--ui-[a-z0-9-]+)\s*:\s*([^;}]+)/g

/** 配色 ＋ 自己写的样式 → 主题 CSS。配色放在最后：取色器里看到的就是生效的 */
export function paletteCss(variant: ThemeVariant, palette: ThemePalette, extra = ''): string {
  const alpha = variant === 'light' ? '1f' : '29'
  const lines = THEME_COLOR_TOKENS.map((k) => `  ${k}: ${palette[k]};`)
  lines.push(`  --ui-accent-soft: ${palette['--ui-accent']}${alpha};`, `  --ui-code-type: ${palette['--ui-accent']};`)
  const tail = extra.trim()
  return `${tail === '' ? '' : `${tail}\n\n`}${OPEN}\n:root {\n${lines.join('\n')}\n}\n${CLOSE}\n`
}

/** 主题 CSS → 编辑器能改的两半；没有配色段时 `palette` 为 null（手写的主题） */
export function splitPaletteCss(css: string): { palette: ThemePalette | null; extra: string } {
  const from = css.indexOf(OPEN)
  const to = css.indexOf(CLOSE)
  if (from < 0 || to < from) return { palette: null, extra: css }
  const got = themeColorsIn(css.slice(from, to))
  const full = THEME_COLOR_TOKENS.every((k) => isHexColor(got[k]))
  return { palette: full ? (got as ThemePalette) : null, extra: (css.slice(0, from) + css.slice(to + CLOSE.length)).trim() }
}

/** 主题 CSS 里写明的那几格颜色（给缩略图用；同名取最后一次） */
export function themeColorsIn(css: string): Partial<Record<ThemeColorToken, string>> {
  const out: Partial<Record<ThemeColorToken, string>> = {}
  const wanted: ReadonlySet<string> = new Set(THEME_COLOR_TOKENS)
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(DECL_RE)) {
    if (wanted.has(m[1]!)) out[m[1] as ThemeColorToken] = m[2]!.trim()
  }
  return out
}
