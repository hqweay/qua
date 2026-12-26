#!/usr/bin/env node
/**
 * 浮层锚点回测/lint：**打开时只许传实时锚点函数或 null，不许传 DOMRect 快照**。
 *
 * 为什么单独机检：快照记不住自己指向谁——正文/挂载区一滚，弹窗/菜单留在原地像钉在屏幕上，
 * 且不报错（实测滚动 300px 后锚点与浮层相距 308px）。`Layers.openPopover` 的类型已经
 * 只收 `() => DOMRect | null`，`Layers.openMenu` 在滚动时按触发元素实时重算（没触发元素就收起）。
 * 这里守住容易漂的几件事：
 *   1. 调用点别绕开类型（`getBoundingClientRect()`/`caretRect()`/`new DOMRect()` 直接当锚点）；
 *      `openMenu`／`showMenu` 若传矩形快照，必须同时给 `trigger` 供实时跟随；
 *   2. `openPopover` 的锚点形参别被悄悄改回 `DOMRect | ...` 的联合类型；
 *   3. 浮层/菜单两条滚动重定位链路（window scroll capture → reflow/onMenuScroll）别被删。
 *
 * 跑法：`node scripts/check-popover-anchors.mjs`（`pnpm lint` 已串上；`tests/popover-anchor-lint.test.ts` 也调）。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

/** 选项对象里带 `anchor` 且要求实时函数的弹窗打开入口 */
const OPTIONS_CALLS = new Set([
  'openLens',
  'openSpecPopover',
  'openIconPicker',
  'openAiReviewPending',
  'openAiTextPending',
  'openAiStepsPending',
  'openCalloutTypeCreator',
  'openCalloutTypesManager',
])

function walk(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out.sort()
}

const isFnLiteral = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n)
const isNull = (n) => n.kind === ts.SyntaxKind.NullKeyword
/** 打开那一刻量出来的矩形快照（滚动后即失效） */
const SNAPSHOT_RE = /(\.getBoundingClientRect\s*\(|\bcaretRect\s*\(|\banchorOf\s*\(|\bnew DOMRect\s*\()/

/** 枚举/条件里的锚点表达式：只许实时函数、null，或可递归验证的 `??`/`||` 合并 */
function isLiveAnchorExpr(n) {
  if (isNull(n) || isFnLiteral(n)) return true
  if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) return true
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)) return isLiveAnchorExpr(n.expression)
  if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
    return isLiveAnchorExpr(n.left) && isLiveAnchorExpr(n.right)
  }
  return false
}

/**
 * 扫描整个 `src/`：返回违规列表 `{ file, line, message }`；空数组＝通过。
 * 导出给单测做**回归**（任何人把锚点改回快照或删掉滚动监听都会让测试红）。
 */
export function scanPopoverAnchors(root = ROOT) {
  const violations = []
  const fileOf = (p) => relative(root, p).split(sep).join('/')

  for (const file of walk(join(root, 'src'))) {
    const src = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const expr = n.expression
        const name = ts.isPropertyAccessExpression(expr)
          ? expr.name.text
          : ts.isIdentifier(expr)
            ? expr.text
            : ''
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        if (name === 'openPopover') {
          const arg = n.arguments[1]
          if (arg && !isLiveAnchorExpr(arg)) {
            violations.push({
              file: fileOf(file),
              line,
              message: `openPopover 锚点必须是实时函数或 null，不能传快照：${arg.getText(sf).replace(/\s+/g, ' ').slice(0, 80)}`,
            })
          }
        } else if (OPTIONS_CALLS.has(name)) {
          const first = n.arguments[0]
          if (first && ts.isObjectLiteralExpression(first)) {
            for (const prop of first.properties) {
              if (!ts.isPropertyAssignment(prop) || !prop.name || prop.name.getText(sf) !== 'anchor') continue
              if (!isLiveAnchorExpr(prop.initializer)) {
                violations.push({
                  file: fileOf(file),
                  line: sf.getLineAndCharacterOfPosition(prop.getStart(sf)).line + 1,
                  message: `${name} 的 anchor 必须是实时函数或 null，不能传快照：${prop.initializer.getText(sf).replace(/\s+/g, ' ').slice(0, 80)}`,
                })
              }
            }
          }
        } else if (name === 'openMenu' || name === 'showMenu') {
          const first = n.arguments[0]
          if (first && ts.isObjectLiteralExpression(first)) {
            const anchorProp = first.properties.find(
              (p) => ts.isPropertyAssignment(p) && p.name && p.name.getText(sf) === 'anchor',
            )
            const hasTrigger = first.properties.some(
              (p) => p.name && p.name.getText(sf) === 'trigger',
            )
            if (anchorProp && ts.isPropertyAssignment(anchorProp)) {
              const text = anchorProp.initializer.getText(sf)
              if (!isFnLiteral(anchorProp.initializer) && (SNAPSHOT_RE.test(text) || !isLiveAnchorExpr(anchorProp.initializer)) && !hasTrigger) {
                violations.push({
                  file: fileOf(file),
                  line: sf.getLineAndCharacterOfPosition(anchorProp.getStart(sf)).line + 1,
                  message: `${name} 传了矩形快照却没有 trigger，滚动时菜单会钉在屏幕上：${text.replace(/\s+/g, ' ').slice(0, 80)}`,
                })
              }
            }
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }

  // 守卫 1：Layers.openPopover 的锚点形参只能接受函数或 null —— 挡住 DOMRect 快照合法化
  const layersFile = join(root, 'src/ui/overlay/layers.ts')
  const layersSrc = readFileSync(layersFile, 'utf8')
  const lsf = ts.createSourceFile(layersFile, layersSrc, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
  let openPopoverParam = null
  const findOpenPopover = (n) => {
    if (
      ts.isMethodDeclaration(n) &&
      n.name &&
      ts.isIdentifier(n.name) &&
      n.name.text === 'openPopover' &&
      n.parameters.length > 1
    ) {
      openPopoverParam = n.parameters[1]
    }
    ts.forEachChild(n, findOpenPopover)
  }
  findOpenPopover(lsf)
  const typeOf = (p) => p?.type
  const isNullType = (x) =>
    x.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isLiteralTypeNode(x) && x.literal.kind === ts.SyntaxKind.NullKeyword) ||
    x.kind === ts.SyntaxKind.UndefinedKeyword
  const isFnType = (x) => ts.isFunctionTypeNode(x) || (ts.isParenthesizedTypeNode(x) && isFnType(x.type))
  const typeAllowsFunctionOnly = (t) => {
    if (!t) return false
    if (isFnType(t)) return true
    if (ts.isUnionTypeNode(t)) {
      const nonNull = t.types.filter((x) => !isNullType(x))
      return nonNull.length > 0 && nonNull.every(isFnType)
    }
    return false
  }
  if (!openPopoverParam || !typeAllowsFunctionOnly(typeOf(openPopoverParam))) {
    violations.push({
      file: 'src/ui/overlay/layers.ts',
      line: openPopoverParam ? lsf.getLineAndCharacterOfPosition(openPopoverParam.getStart(lsf)).line + 1 : 1,
      message: 'openPopover 的 anchor 形参必须是 (() => DOMRect | null) | null，不能重新接受 DOMRect 快照',
    })
  }

  // 守卫 2：滚动重定位链路必须还在（scroll capture → reflow → placePopover）
  if (!/window\.addEventListener\('scroll',\s*this\.reflow,\s*true\)/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: 'openPopover 丢了滚动重定位监听：window scroll capture → this.reflow' })
  }
  if (!/const anchor = this\.popAnchor\?\.\(\) \?\? null/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: 'placePopover 不再按实时锚点函数求值' })
  }
  // 从旧浮层里打开新浮层（中心筛选 → 编辑条件…）：旧锚点要能继承，否则新面一开即关
  if (!/const inheritedAnchor = beforeAnchor !== null/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: 'openPopover 丢了旧浮层实时锚点继承，嵌套浮层会开不出来' })
  }
  if (!/private followBox\(/.test(layersSrc) || !/this\.menuFollow = this\.offsetOf\(/.test(layersSrc) || !/this\.popFollow = this\.offsetOf\(/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: '浮层/菜单滚动跟随没用打开时的固定偏移，出屏会被夹回视口边缘钉住' })
  }
  if (!/private liveAnchor\(/.test(layersSrc) || !/this\.beginAnchorFallback\(/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: '缺少虚拟化回收锚点的滚动净位移回落，滚出视口后浮层会直接关闭而不是裁切' })
  }

  // 守卫 3：菜单滚动重定位链路必须还在（scroll capture → onMenuScroll → place / closeMenu）
  if (!/window\.addEventListener\('scroll',\s*this\.onMenuScroll,\s*true\)/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: 'openMenu 丢了滚动重定位监听：window scroll capture → this.onMenuScroll' })
  }
  if (!/window\.removeEventListener\('scroll',\s*this\.onMenuScroll,\s*true\)/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: 'closeMenu 没有解绑 onMenuScroll' })
  }
  if (!/snapshot\.left - triggerRect\.left/.test(layersSrc)) {
    violations.push({ file: 'src/ui/overlay/layers.ts', line: 1, message: 'openMenu 不再按 trigger 实时合成锚点，右键菜单滚动仍会钉住' })
  }

  return violations
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const bad = scanPopoverAnchors()
  if (bad.length === 0) {
    console.log('popover 锚点检查通过：所有弹窗都走实时锚点，滚动重定位链路完整。')
  } else {
    console.error(`popover 锚点检查失败（${bad.length} 处）：`)
    for (const v of bad) console.error(`  ${v.file}:${v.line}  ${v.message}`)
    process.exitCode = 1
  }
}
