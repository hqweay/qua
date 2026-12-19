/**
 * **视觉判据机检**：把「一个面只用一种（满强度的）分离手段」与「悬停与选中必须分家」
 * 这几条可判定的判据变成能跑的东西。
 *
 * 为什么要有它：`设计-界面分层.md` 里的判据如果不跑，就只是形容词。这轮改动里
 * 同一个判据被实测修正过三次（「不许有边框」→「大面积留浅边」、「所有 hover 都中性」
 * →「只有和选中态冲突时才中性」），说明**判据本身会漂**；漂的时候得有人能立刻看见。
 *
 * 用法：
 *   node scripts/check-visual-invariants.mjs            # 只报告，不拦门（默认）
 *   node scripts/check-visual-invariants.mjs --strict   # 双框/悬停同色有命中就 exit 1
 *   node scripts/check-visual-invariants.mjs --strict-contrast  # 对比度有未达标对 exit 1（升格时用）
 *
 * 口径：
 *   · 只看 `src/styles/*.css`，注释先剥掉（注释里讨论判据不算违规）。
 *   · **不是「有边框就错」**：满强度边框（`--ui-border`）与中等以上影（mid/pop）同时出现才算双框。
 *     极淡边框（`--ui-border-subtle`）+ 三层影是**正解**，不报。
 *   · 分隔线（`border-top/bottom/left/right`）是「语义断开」，不算外壳分离，不报。
 *   · **对比度枚举**（与上面两条判据同脚本、不同门禁）：按下方 PAIRS 表枚举真实的
 *     「文字 × 底」组合，值现读 `tokens.css`（不抄色值，第二份会漂移）。文字 ≥4.5:1、
 *     图形 ≥3:1（WCAG AA）。半透明色按其下垫的表面混合后算。这一节**只报告、不进
 *     `--strict`**——改 token 后未达标对自然退场，攒齐后用 `--strict-contrast` 升格；
 *     合成/装饰性的边框与色块不在枚举内，元素级 `opacity` 也不建模（读取态是 hover 的 1.0）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../src/styles/', import.meta.url))
const STRICT = process.argv.includes('--strict')

/**
 * 明确豁免的命中：**每条都要写为什么**，否则这张表会长成「反正加上就不报了」。
 * 豁免不许改判据，只说明「这一处不是那个问题」。
 */
const EXEMPT = [
  { file: 'shell.css', sel: '.boot-notice', why: '启动期的常驻提示，不是浮层；边框是它的边，影只是压住身后的内容' },
  { file: 'badge.css', sel: '#state-menu-btn', why: '是控件不是浮层：它固定在角落、不会自己消失' },
  { file: 'overlays.css', sel: '.toast', why: '边框在传语义（--ui-ok / --ui-danger），不是分离手段' },
  {
    file: 'overlays.css',
    sel: '.dnd-hint',
    why: '跟随光标、面积很小、pointer-events:none —— 它没有「被谁压住」的关系要表达，硬边比影可靠',
  },
]

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')

/** 把一份 css 切成 `{sel, body, at}`；`at` 是规则在当前文件里的序号（给排序用） */
const rulesOf = (src) => {
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(src))) {
    const sel = m[1]
      .trim()
      .split('\n')
      .pop()
      .trim()
    if (!sel || sel.startsWith('@')) continue
    out.push({ sel, body: m[2], at: m.index })
  }
  return out
}

const files = readdirSync(ROOT).filter((f) => f.endsWith('.css'))
const hits = []

for (const file of files) {
  const src = stripComments(readFileSync(join(ROOT, file), 'utf8'))
  const rules = rulesOf(src)

  /* ---- 判据 2：满强度边框 ＋ 中等以上影 = 双框 ---- */
  for (const r of rules) {
    const fullBorder = /border:\s*[^;]*solid\s*var\(--ui-border\)/.test(r.body)
    const strongShadow = /box-shadow:\s*var\(--ui-shadow-(mid|pop)\)/.test(r.body)
    if (fullBorder && strongShadow) {
      hits.push({ file, sel: r.sel, kind: '双框', note: '满强度边框与中等以上影同时上' })
    }
  }

  /* ---- 判据 3：同一元素的 hover 与选中态同色 ---- */
  const accented = rules.filter((r) => /background:\s*var\(--ui-accent-soft\)/.test(r.body))
  for (const h of accented.filter((r) => /:hover/.test(r.sel))) {
    const base = h.sel.replace(/:hover/g, '')
    const twin = accented.find((r) => r !== h && !/:hover/.test(r.sel) && r.sel.startsWith(base))
    if (twin) hits.push({ file, sel: h.sel, kind: '悬停同色', note: `与 ${twin.sel} 同底色，指针位置与「已选中」分不清` })
  }
}

const kept = hits.filter((h) => !EXEMPT.some((e) => e.file === h.file && e.sel === h.sel))

/* ================================================================
 * 对比度枚举：值现读 tokens.css；PAIRS 是「文字 × 底」的真实组合表，
 * 不是全仓 token 笛卡尔积（组合不发生就量不到、量了也是假红）。
 * 半透明底（accent-soft / hit-bg / code-bg / tip-bg …）按 `over` 的表面混合。
 * ================================================================ */
const CONTRAST_STRICT = process.argv.includes('--strict-contrast')
const TEXT_MIN = 4.5
const GRAPHIC_MIN = 3.0

const tokenDefs = () => {
  const src = stripComments(readFileSync(join(ROOT, 'tokens.css'), 'utf8'))
  const defs = new Map()
  for (const m of src.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) defs.set(m[1], m[2].trim())
  return defs
}
const DEFS = tokenDefs()

const splitTop = (s) => {
  const out = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((x) => x.trim())
}

const parseHex = (hex) => {
  const h = hex.slice(1)
  if (h.length === 6) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]
  if (h.length === 8) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), parseInt(h.slice(6, 8), 16) / 255]
  return null
}

/** 把一个 token 表达式在某一主题下解析成 [r,g,b,a]；解不出来返回 null（枚举里报「无法解析」，不静默跳过） */
const resolveExpr = (expr, theme, seen = new Set()) => {
  const e = expr.trim()
  if (e.startsWith('light-dark(') && e.endsWith(')')) {
    const args = splitTop(e.slice('light-dark('.length, -1))
    if (args.length !== 2) return null
    return resolveExpr(theme === '亮' ? args[0] : args[1], theme, seen)
  }
  const v = e.match(/^var\((--[\w-]+)\)$/)
  if (v) {
    if (seen.has(v[1]) || !DEFS.has(v[1])) return null
    seen.add(v[1])
    return resolveExpr(DEFS.get(v[1]), theme, seen)
  }
  const mix = e.match(/color-mix\(in srgb,\s*(var\(--[\w-]+\)|#[0-9a-fA-F]{3,8}|rgba\([^)]*\))\s+(\d+(?:\.\d+)?)%,\s*transparent\)/)
  if (mix) {
    const c = resolveExpr(mix[1], theme, seen)
    return c ? [c[0], c[1], c[2], parseFloat(mix[2]) / 100] : null
  }
  const rgba = e.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/)
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), parseFloat(rgba[4])]
  /* `oklch(L C H)`：字面色（不参与推导的颜料、以及测试用的固定值） */
  const ok = e.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+|none)\s*\)$/)
  if (ok) return [...oklchToRgb(Number(ok[1]), Number(ok[2]), ok[3] === 'none' ? 0 : Number(ok[3])), 1]
  /* `oklch(from <色> clamp(下限, calc(l * 倍数), 上限) c h)`：暗色形式的**唯一**写法。
     解析的是「同一条变换」，不认死某组数值——数值本身由下面的漂移检查钉住。 */
  const rel = e.match(
    /^oklch\(\s*from\s+(.+?)\s+clamp\(\s*([\d.]+)\s*,\s*calc\(\s*l\s*\*\s*([\d.]+)\s*\)\s*,\s*([\d.]+)\s*\)\s+c\s+h\s*\)$/,
  )
  if (rel) {
    const origin = resolveExpr(rel[1], theme, seen)
    if (!origin) return null
    const { L, C, H } = oklchFromRgb(origin)
    const lifted = Math.min(Math.max(Number(rel[2]), L * Number(rel[3])), Number(rel[4]))
    return [...oklchToRgb(lifted, C, H), 1]
  }
  /* `oklch(from <色> l c h / <alpha>)`：**角色 alpha** 的派生写法（同一个颜色，只换不透明度）。
     色相/彩度/明度原样，所以它不会像掺白那样改色——只把 alpha 换掉。 */
  const relAlpha = e.match(/^oklch\(\s*from\s+(.+?)\s+l\s+c\s+h\s*\/\s*([\d.]+)(%?)\s*\)$/)
  if (relAlpha) {
    const origin = resolveExpr(relAlpha[1], theme, seen)
    if (!origin) return null
    const a = Number(relAlpha[2]) / (relAlpha[3] === '%' ? 100 : 1)
    return [origin[0], origin[1], origin[2], a]
  }
  /* `oklch(from <色> calc(l * 倍数) c h / <alpha>)`：提亮后的同色相软底（Tana 式标签底色）。 */
  const relLiftAlpha = e.match(
    /^oklch\(\s*from\s+(.+?)\s+calc\(\s*l\s*\*\s*([\d.]+)\s*\)\s+c\s+h\s*\/\s*([\d.]+)(%?)\s*\)$/,
  )
  if (relLiftAlpha) {
    const origin = resolveExpr(relLiftAlpha[1], theme, seen)
    if (!origin) return null
    const { L, C, H } = oklchFromRgb(origin)
    const lifted = Math.min(1, L * Number(relLiftAlpha[2]))
    const a = Number(relLiftAlpha[3]) / (relLiftAlpha[4] === '%' ? 100 : 1)
    return [...oklchToRgb(lifted, C, H), a]
  }
  if (/^#[0-9a-fA-F]{6}$/.test(e) || /^#[0-9a-fA-F]{8}$/.test(e)) return parseHex(e)
  return null
}
const resolveToken = (name, theme) => resolveExpr(`var(${name})`, theme)

/** [r,g,b,a] 压到不透明的 rgb 上（底色先各自压到 `over`，前景再压到底色上） */
const over = (fg, bgRgb) => fg.slice(0, 3).map((c, i) => fg[3] * c + (1 - fg[3]) * bgRgb[i])
const luminance = (rgb) => {
  const f = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2])
}
const contrastOf = (a, b) => {
  const [hi, lo] = [Math.max(a, b), Math.min(a, b)]
  return (hi + 0.05) / (lo + 0.05)
}

/* ---- OKLab：身份色板的推导判据用（与 CSS 无关的独立复算） ---- */
const srgbToLin = (c) => {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
const linToSrgb = (v) => {
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, s * 255))
}
const oklabFromRgb = ([r, g, b]) => {
  const [R, G, B] = [srgbToLin(r), srgbToLin(g), srgbToLin(b)]
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
const oklabToLin = ([L, a, b]) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}
const oklchFromRgb = (rgb) => {
  const [L, a, b] = oklabFromRgb(rgb)
  const H = (Math.atan2(b, a) * 180) / Math.PI
  return { L, C: Math.hypot(a, b), H: (H + 360) % 360 }
}
/** OKLCH → sRGB，色域外按**降彩度**收进来（浏览器同方向，不逐通道截断换色相） */
const oklchToRgb = (L, C, H) => {
  const a = Math.cos((H * Math.PI) / 180)
  const b = Math.sin((H * Math.PI) / 180)
  const inGamut = (c) => oklabToLin([L, a * c, b * c]).every((v) => v >= -1e-4 && v <= 1 + 1e-4)
  let c = C
  if (!inGamut(c)) {
    let lo = 0
    let hi = c
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2
      if (inGamut(mid)) lo = mid
      else hi = mid
    }
    c = lo
  }
  return oklabToLin([L, a * c, b * c]).map(linToSrgb)
}
/** 某明度/色相下 sRGB 能给到的最大彩度：判「这个色是不是已经顶到墙」 */
const maxChroma = (L, H) => {
  const a = Math.cos((H * Math.PI) / 180)
  const b = Math.sin((H * Math.PI) / 180)
  const fits = (c) => oklabToLin([L, a * c, b * c]).every((v) => v >= -1e-4 && v <= 1 + 1e-4)
  let lo = 0
  let hi = 0.45
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return lo
}
/** OKLab 里的欧氏距离：两色在感知空间里离得有多远（ΔE 的 OKLab 版） */
const deltaE = (x, y) => {
  const [L1, a1, b1] = oklabFromRgb(x)
  const [L2, a2, b2] = oklabFromRgb(y)
  return Math.hypot(L1 - L2, a1 - a2, b1 - b2)
}

/**
 * 枚举表：[标签, 前景 token, 底 token, 门槛]。底为半透明时下垫 `--ui-surface`。
 * 身份色作图标描边/圆点（旁有文字名）按图形 3:1；行内墨色与代码色是真文字，按 4.5。
 * 身份色压同名软底同理按图形档：chip 文字与图标同色，压到文字档 4.5 需要把八色
 * 一律加深到 ×0.56–0.67（黄变橄榄、橘变棕），色相区分度（身份色唯一的职责）先报废——
 * 「信号有信息量才上屏」的收益落在区分上，不在字面对比这一个数上。
 * 冲突徽章的数字走中性字压同色底（同色实字只有约 2.2:1），进表为「警告底中性字」。
 */
const PAIRS = [
  ['正文', '--ui-text', '--ui-surface', TEXT_MIN],
  ['正文／沉降底', '--ui-text', '--ui-surface-sunken', TEXT_MIN],
  ['正文／画布底', '--ui-text', '--ui-canvas', TEXT_MIN],
  ['次级字', '--ui-text-secondary', '--ui-surface', TEXT_MIN],
  ['次级字／沉降底', '--ui-text-secondary', '--ui-surface-sunken', TEXT_MIN],
  ['次级字／画布底', '--ui-text-secondary', '--ui-canvas', TEXT_MIN],
  ['三级字', '--ui-text-tertiary', '--ui-surface', TEXT_MIN],
  ['三级字／沉降底', '--ui-text-tertiary', '--ui-surface-sunken', TEXT_MIN],
  ['三级字／画布底（定义页组标题）', '--ui-text-tertiary', '--ui-canvas', TEXT_MIN],
  ['强调字', '--ui-accent', '--ui-surface', TEXT_MIN],
  ['激活钮字', '--ui-accent', '--ui-accent-soft', TEXT_MIN],
  ['选中行字', '--ui-text', '--ui-accent-soft', TEXT_MIN],
  ['主按钮字', '--ui-surface-raised', '--ui-accent', TEXT_MIN],
  ['命中时正文', '--ui-text', '--ui-hit-bg', TEXT_MIN],
  ['悬停时正文', '--ui-text', '--ui-bg-hover', TEXT_MIN],
  ['悬停时次级字', '--ui-text-secondary', '--ui-bg-hover', TEXT_MIN],
  ['危险字', '--ui-danger', '--ui-surface', TEXT_MIN],
  ['警告字', '--ui-warn', '--ui-surface', TEXT_MIN],
  ['成功字', '--ui-ok', '--ui-surface', TEXT_MIN],
  ['年格数字', '--ui-text', '--ui-heat-3', TEXT_MIN],
  ['警告底中性字（冲突徽章数字）', '--ui-text', '--ui-warn-border', TEXT_MIN],
  ...['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'gray'].map((k) => [
    `行内墨/${k}`,
    `--ui-ink-${k}`,
    '--ui-surface',
    TEXT_MIN,
  ]),
  ...['keyword', 'string', 'comment', 'number', 'function', 'type'].map((k) => [
    `代码/${k}`,
    `--ui-code-${k}`,
    '--ui-code-bg',
    TEXT_MIN,
  ]),
  ['代码底正文', '--ui-text', '--ui-code-bg', TEXT_MIN],
  ['说明字', '--ui-text-inverse', '--ui-tip-bg', TEXT_MIN],
  ['全屏字', '--ui-text-inverse', '--ui-scrim', TEXT_MIN],
  ['全屏副字', '--ui-text-inverse-dim', '--ui-scrim', TEXT_MIN],
  ...['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'].flatMap((k) => [
    [`身份色/${k}（图形）`, `--ui-identity-${k}`, '--ui-surface', GRAPHIC_MIN],
    [`身份色/${k}／同名软底（图形）`, `--ui-identity-${k}`, `--ui-identity-${k}-soft`, GRAPHIC_MIN],
  ]),
]

const contrastRows = []
for (const [label, fgTok, bgTok, min] of PAIRS) {
  for (const theme of ['亮', '暗']) {
    const surf = resolveToken('--ui-surface', theme)
    const fg = resolveToken(fgTok, theme)
    const bg = resolveToken(bgTok, theme)
    if (!surf || !fg || !bg) {
      contrastRows.push({ label, theme, ratio: null, min, note: `无法解析 ${!fg ? fgTok : bgTok}` })
      continue
    }
    const bgRgb = over(bg, surf.slice(0, 3))
    const fgRgb = over(fg, bgRgb)
    contrastRows.push({ label, theme, ratio: contrastOf(luminance(fgRgb), luminance(bgRgb)), min })
  }
}
const contrastFails = contrastRows.filter((r) => r.ratio === null || r.ratio < r.min)

const group = (list) => {
  const by = new Map()
  for (const h of list) {
    const k = `${h.file} :: ${h.kind}`
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(h)
  }
  return by
}

const report = (title, list) => {
  if (list.length === 0) return
  console.log(`\n${title}`)
  for (const [k, rows] of group(list)) {
    console.log(`  ${k}`)
    for (const r of rows) console.log(`    · ${r.sel}  —— ${r.note}`)
  }
}

if (kept.length > 0) {
  report('✘ 判据命中（新组件不该添新的，老的等轮到再改）', kept)
}
const exemptUsed = hits.filter((h) => !kept.includes(h))
if (exemptUsed.length > 0) {
  report('· 已豁免（表在脚本顶部，每条都写了为什么）', exemptUsed)
}

if (kept.length === 0) {
  console.log('✔ 视觉判据：无新增命中')
} else {
  console.log(`\n共 ${kept.length} 处。默认只报告、不拦门；\`--strict\` 时有命中即 exit 1。`)
}

/* 对比度一节恒打印全表；未达标只报告，不进 --strict（存量先逐对改 token，升格走 --strict-contrast） */
console.log(`\n· 对比度枚举（文字 ≥${TEXT_MIN}:1、图形 ≥${GRAPHIC_MIN}:1；值现读 tokens.css）：`)
for (const r of contrastRows) {
  const mark = r.ratio === null ? '✘ 脚本问题' : r.ratio < r.min ? '✘ 未达标' : '✔'
  const val = r.ratio === null ? '  —  ' : `${r.ratio.toFixed(2)}:1`
  console.log(`    ${mark} ${r.theme} ${r.label.padEnd(28)} ${val}（@${r.min}:1）${r.note ? ` —— ${r.note}` : ''}`)
}
console.log(
  `对比度：${contrastRows.length - contrastFails.length}/${contrastRows.length} 对达线` +
    (contrastFails.length > 0
      ? `，${contrastFails.length} 对未达标（报告档，改 token 后自然退场；\`--strict-contrast\` 时 exit 1）。`
      : '。')
)

/* ================================================================
 * 颜料：**暗色形式是亮色形式的同一条变换**（不是第二套手调值）
 *
 * 判据键在**颜料**（`--p-*`）上，不键在某个消费方的键名上——加一个新颜料时它自动被管到。
 * 四条，都可复算：
 *   ① 明度：L_暗 = clamp(下限, L_亮 × 倍数, 上限)——中段等比提亮，两端接住纯黑与近白；
 *   ② 色相：|ΔH| ≤ 2°（彩度 <0.02 的灰不参与：近无彩色的色相是 powerless，见 tokens.css）；
 *   ③ 分离：暗色最近一对的 ΔE 不小于亮色板自身最紧的那一对——暗色不许比亮色更难分；
 *   ④ 可读：暗色压 surface ≥4.5:1（下限的由来；亮色的 chip 字只按图形档）。
 * 另有两条结构性判据：
 *   ⑤ 覆盖：每个颜料都有暗色形式，且**有彩颜料必须从自己的源色派生**（钉「一条规则」这个
 *      事实，不钉通道表达式的写法；数值由 ①–④ 钉）；
 *   ⑥ 规则漂移：CSS 里的 clamp 三数 == faces.ts 导出的常量（规则只写一份、出现两处拼写）。
 * 数值现读 tokens.css；规则常量读 faces.ts。
 * ================================================================ */
const PALETTE_STRICT = process.argv.includes('--strict-palette')
const PALETTE_MIN_CONTRAST = TEXT_MIN
/** 无彩色颜料：色相是 powerless，暗色手调一对，不参与「明度＝clamp 规则」与推导覆盖 */
const ACHROMATIC_PIGMENTS = new Set(['gray'])
const paletteFails = []
const paletteRows = []

let INK_RULE = null
try {
  INK_RULE = await import(new URL('../src/core/identity/faces.ts', import.meta.url).href)
} catch {
  INK_RULE = null
}
const RULE = INK_RULE
  ? { floor: INK_RULE.INK_L_FLOOR, scale: INK_RULE.INK_L_SCALE, ceiling: INK_RULE.INK_L_CEILING }
  : null

const tokensSrc = stripComments(readFileSync(join(ROOT, 'tokens.css'), 'utf8'))
const basePigments = new Map(
  [...tokensSrc.matchAll(/^\s*--p-([a-z]+):\s*(#[0-9a-fA-F]{3,8})\s*;/gm)].map((m) => [m[1], m[2]]),
)
const darkPigments = new Map(
  [...tokensSrc.matchAll(/^\s*--p-([a-z]+)-dark:\s*([^;]+);/gm)].map((m) => [m[1], m[2].trim()]),
)

/* ⑤ 覆盖：暗色形式不许缺、不许悬空、有彩的必须从自己的源色派生 */
for (const hue of basePigments.keys()) {
  if (!darkPigments.has(hue)) {
    paletteFails.push(`颜料 ${hue} 没有 --p-${hue}-dark：暗色下 light-dark() 整条失效，颜色回落成继承色`)
  }
}
for (const [hue, expr] of darkPigments) {
  if (!basePigments.has(hue)) {
    paletteFails.push(`--p-${hue}-dark 没有源色 --p-${hue}（悬空的暗色形式）`)
  } else if (!ACHROMATIC_PIGMENTS.has(hue) && !new RegExp(`^oklch\\(\\s*from\\s+var\\(--p-${hue}\\)`).test(expr)) {
    paletteFails.push(`颜料 ${hue} 的暗色形式不是从自己的源色派生的：${expr.slice(0, 48)}…（两套手调值必漂）`)
  }
}

/* ⑥ 规则漂移：CSS 的每条推导 与 faces.ts 的常量 */
const cssRules = [...tokensSrc.matchAll(/clamp\(\s*([\d.]+)\s*,\s*calc\(\s*l\s*\*\s*([\d.]+)\s*\)\s*,\s*([\d.]+)\s*\)/g)].map(
  (m) => [Number(m[1]), Number(m[2]), Number(m[3])],
)
if (!RULE) {
  paletteFails.push('规则漂移：读不到 core/identity/faces.ts 的 INK_L_* 常量')
} else if (cssRules.length === 0) {
  paletteFails.push('规则漂移：tokens.css 里没有 `oklch(from … clamp(…))` 形式的暗色推导')
} else {
  for (const [floor, scale, ceiling] of cssRules) {
    if (floor !== RULE.floor || scale !== RULE.scale || ceiling !== RULE.ceiling) {
      paletteFails.push(
        `规则漂移：tokens.css 的 clamp(${floor}, l×${scale}, ${ceiling})` +
          ` ≠ faces.ts 的 clamp(${RULE.floor}, l×${RULE.scale}, ${RULE.ceiling})`,
      )
    }
  }
}

/* ①–④ 数值契约（颜料级） */
const PIGMENTS = [...basePigments.keys()]
const surfaceOf = { 亮: resolveToken('--ui-surface', '亮'), 暗: resolveToken('--ui-surface', '暗') }
const resolved = { 亮: {}, 暗: {} }
for (const hue of PIGMENTS) {
  const l = resolveToken(`--p-${hue}`, '亮')
  const d = resolveToken(`--p-${hue}-dark`, '亮')
  if (l) resolved.亮[hue] = l
  if (d) resolved.暗[hue] = d
}

const minPair = (pal) => {
  let best = { d: Infinity, a: '', b: '' }
  for (let i = 0; i < PIGMENTS.length; i++) {
    for (let j = i + 1; j < PIGMENTS.length; j++) {
      const x = pal[PIGMENTS[i]]
      const y = pal[PIGMENTS[j]]
      if (!x || !y) continue
      const d = deltaE(x, y)
      if (d < best.d) best = { d, a: PIGMENTS[i], b: PIGMENTS[j] }
    }
  }
  return best
}
const spread = { 亮: minPair(resolved.亮), 暗: minPair(resolved.暗) }

for (const hue of PIGMENTS) {
  const l = resolved.亮[hue]
  const d = resolved.暗[hue]
  if (!l || !d) {
    paletteRows.push({ hue, note: '解析不出来' })
    paletteFails.push(`${hue}：颜料解析不出来（token 缺失或写法不认识）`)
    continue
  }
  const a = oklchFromRgb(l)
  const b = oklchFromRgb(d)
  const handTuned = ACHROMATIC_PIGMENTS.has(hue)
  const want = RULE && !handTuned ? Math.min(Math.max(RULE.floor, a.L * RULE.scale), RULE.ceiling) : null
  const dL = want === null ? null : b.L - want
  const dH = a.C < 0.02 ? null : Math.abs(((b.H - a.H + 540) % 360) - 180)
  const onSurf = surfaceOf.暗 ? contrastOf(luminance(d), luminance(surfaceOf.暗)) : null
  paletteRows.push({ hue, a, b, dL, dH, onSurf, handTuned })
  if (dL === null) {
    if (!handTuned) paletteFails.push(`${hue}：没有规则常量，算不出该落在哪一档明度`)
  } else if (Math.abs(dL) > 0.012) {
    paletteFails.push(`${hue}：暗色明度 ${b.L.toFixed(3)}，规则要求 ${want.toFixed(3)}（差 ${dL > 0 ? '+' : ''}${dL.toFixed(3)}）`)
  }
  if (dH !== null && dH > 2) paletteFails.push(`${hue}：暗色色相偏了 ${dH.toFixed(1)}°（>2°）`)
  if (onSurf !== null && onSurf < PALETTE_MIN_CONTRAST) {
    paletteFails.push(`${hue}：暗色压 surface 只有 ${onSurf.toFixed(2)}:1（<${PALETTE_MIN_CONTRAST}）`)
  }
}
if (spread.暗.d < spread.亮.d - 0.006) {
  paletteFails.push(
    `分离倒退：暗色最近一对 ${spread.暗.a}/${spread.暗.b} ΔE ${spread.暗.d.toFixed(3)}` +
      ` < 亮色 ${spread.亮.a}/${spread.亮.b} ΔE ${spread.亮.d.toFixed(3)}`,
  )
}

console.log(`\n· 颜料（暗色＝亮色的同一条 OKLCH 变换；判据键在颜料上，加新颜料自动纳管）：`)
for (const r of paletteRows) {
  if (!r.a) {
    console.log(`    ✘ 未算 ${r.hue.padEnd(7)} ${r.note}`)
    continue
  }
  const l = `${r.a.L.toFixed(3)} ${r.a.C.toFixed(3)} ${r.a.H.toFixed(1).padStart(5)}`
  const d = `${r.b.L.toFixed(3)} ${r.b.C.toFixed(3)} ${r.b.H.toFixed(1).padStart(5)}`
  const dh = r.dH === null ? '  —（无彩色）' : `ΔH ${r.dH.toFixed(1)}°`.padEnd(9)
  const dl = r.dL === null ? '  —（手调）' : `${r.dL >= 0 ? '+' : ''}${r.dL.toFixed(3)}`.padEnd(9)
  const cs = r.onSurf === null ? '—' : `${r.onSurf.toFixed(2)}:1`
  console.log(`    ${r.hue.padEnd(7)} 亮 L C H ${l} → 暗 L C H ${d}   ΔL ${dl} ${dh}  surface ${cs}`)
}
console.log(
  `    分离：亮色最近 ${spread.亮.a}/${spread.亮.b} ΔE ${spread.亮.d.toFixed(3)}` +
    ` → 暗色最近 ${spread.暗.a}/${spread.暗.b} ΔE ${spread.暗.d.toFixed(3)}`,
)
/*
 * 彩度带是**调色板的设计事实**（报告档，不拦门）。只报绝对彩度会误导：同一明度下各色相的
 * 色域体积差别很大（黄/青在那个明度已顶到墙，红/蓝/紫/粉还留三成余量）——「把彩度拉齐」
 * 对前者不可行（出不了色域）、对后者是降饱和，两种都不叫「同等在场」。所以同时报 headroom。
 */
const bands = PIGMENTS.map((hue) => {
  if (!resolved.亮[hue] || ACHROMATIC_PIGMENTS.has(hue)) return null
  const { L, C, H } = oklchFromRgb(resolved.亮[hue])
  return { hue, L, C, H, headroom: C / maxChroma(L, H) }
}).filter(Boolean)
if (bands.length > 0) {
  const lo = bands.reduce((m, x) => (x.C < m.C ? x : m))
  const hi = bands.reduce((m, x) => (x.C > m.C ? x : m))
  const tight = bands.reduce((m, x) => (x.headroom > m.headroom ? x : m))
  const loose = bands.reduce((m, x) => (x.headroom < m.headroom ? x : m))
  console.log(
    `    彩度带：${lo.C.toFixed(3)}（${lo.hue}）– ${hi.C.toFixed(3)}（${hi.hue}）＝ ${(hi.C / lo.C).toFixed(2)}×；` +
      `离色域墙最近 ${tight.hue} ${tight.headroom.toFixed(2)}、余量最大 ${loose.hue} ${loose.headroom.toFixed(2)}`,
  )
  console.log(
    '      —— 绝对彩度的差来自「同一明度下各色相的色域体积」，不是有人漏调：拉齐对贴墙的色不可行、对留余量的是降饱和。',
  )
}
if (paletteFails.length > 0) {
  console.log(`  ✘ 颜料：${paletteFails.length} 处不合规则（\`--strict-palette\` 时 exit 1）：`)
  for (const f of paletteFails) console.log(`    · ${f}`)
} else {
  console.log('  ✔ 颜料：暗色形式与亮色形式同一条变换（明度／色相／分离／可读／覆盖／同源六条都成立）')
}

process.exit(
  (STRICT && kept.length > 0) ||
    (CONTRAST_STRICT && contrastFails.length > 0) ||
    (PALETTE_STRICT && paletteFails.length > 0)
    ? 1
    : 0,
)
