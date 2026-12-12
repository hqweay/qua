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

const ROOT = new URL('../src/styles/', import.meta.url).pathname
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

process.exit((STRICT && kept.length > 0) || (CONTRAST_STRICT && contrastFails.length > 0) ? 1 : 0)
