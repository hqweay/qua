#!/usr/bin/env node
/**
 * 浮层锚点回测/lint：**打开时只许传实时锚点函数或 null，不许传 DOMRect 快照**。
 *
 * 为什么单独机检：快照记不住自己指向谁——正文/挂载区一滚，弹窗留在原地像钉在屏幕上，
 * 且不报错（实测滚动 300px 后锚点与浮层相距 308px）。`Layers.openPopover` 的类型已经
 * 只收 `() => DOMRect | null`，这里再守两件容易漂的事：
 *   1. 调用点别绕开类型（`getBoundingClientRect()`/`caretRect()`/`new DOMRect()` 直接当锚点）；
 *   2. `openPopover` 的锚点形参别被悄悄改回 `DOMRect | ...` 的联合类型；
 *   3. 滚动重定位（window scroll capture → reflow → placePopover）别被删。
 *
 * 跑法：`node scripts/check-popover-anchors.mjs`（`pnpm lint` 已串上；`tests/popover-anchor-lint.test.ts` 也调）。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

/** 选项对象里带 `anchor` 的弹窗打开入口（菜单 openMenu 的锚点是另一套，不在此列） */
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
