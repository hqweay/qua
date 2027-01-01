#!/usr/bin/env node
/**
 * `scripts/arch-check.mjs` —— 架构断言（**现在就能静态查**的那些）。
 *
 * 纪律（这条脚本自己也要守）：
 *   1. **只报它真查到的东西**：每条都打印「检查方式／白名单／命中数」，命中数就是证据；
 *   2. **查不了的不假装在跑**：DbClient／SQL／派生索引这类要内核的，单独打 `等内核` 段，
 *      写清为什么，而不是用一条永远绿的正则冒充；
 *   3. **硬门禁只有三条口径**：命中数 ≤ 白名单允许数才绿。带 `欠账` 标记的是**如实记账但不拦门**的
 *      （写在 `docs/ARCH-断言.md` 里，不允许悄悄消失）。
 *
 * 用法：`node scripts/arch-check.mjs`（`pnpm arch:check`）；`pnpm gate` 里也跑它。
 * 扫描用的是 TypeScript 自带 parser（devDependency），不是手搓正则 —— 注释/模板串/`import type`
 * 的边界靠正则分不干净，上一版原型就在 `escapeHtml` 的 `/["]/` 正则上翻过车。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const rel = (p) => relative(ROOT, p).split(sep).join('/')

/* ═══════════════════════════════════════════════════════╗
   ║ 断言账本                                                ║
   ╚═══════════════════════════════════════════════════════ */

const results = []
let hardRed = 0

/** level: hard（不过就红）/ debt（如实记账，不拦门）/ kernel（等内核）/ convention（只能靠约定） */
function add(o) {
  const expect = o.expect ?? 0
  const ok = o.hits <= expect
  const rec = { level: 'hard', expect, ...o, ok }
  if (rec.level === 'hard' && !ok) hardRed++
  results.push(rec)
  return rec
}

/* ═══════════════════════════════════════════════════════╗
   ║ 文件 / 解析工具                                          ║
   ╚═══════════════════════════════════════════════════════ */

function walk(dir, exts) {
  const out = []
  if (!existsSync(dir)) return out
  const rec = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const p = join(d, e.name)
      if (e.isDirectory()) rec(p)
      else if (exts.some((x) => e.name.endsWith(x))) out.push(p)
    }
  }
  rec(dir)
  return out.sort()
}

const sfCache = new Map()
function tsFile(file) {
  if (!sfCache.has(file)) {
    const src = readFileSync(file, 'utf8')
    sfCache.set(file, {
      src,
      sf: ts.createSourceFile(file, src, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS),
    })
  }
  return sfCache.get(file)
}

const isStrLike = (n) =>
  ts.isStringLiteral(n) ||
  ts.isNoSubstitutionTemplateLiteral(n) ||
  n.kind === ts.SyntaxKind.TemplateHead ||
  n.kind === ts.SyntaxKind.TemplateMiddle ||
  n.kind === ts.SyntaxKind.TemplateTail

/**
 * 这个字符串是不是**判别键的值**（`t: 'image'` 那种）。
 *
 * 判据是「父节点是属性赋值、键名是 `t`」——只看字面量会把
 * `img.type = 'image/png'`、`t('…image…')` 之类一起算进来。
 */
function isDiscriminantValue(n) {
  const p = n.parent
  return (
    p &&
    ts.isPropertyAssignment(p) &&
    p.name &&
    ts.isIdentifier(p.name) &&
    p.name.text === 't'
  )
}

/** 全部字符串/模板片段（注释不进 AST ⇒ 天然豁免） */
function literalsOf(sf) {
  const out = []
  const visit = (node) => {
    if (isStrLike(node)) {
      const pos = node.getStart(sf)
      out.push({
        node,
        text: node.text ?? '',
        line: sf.getLineAndCharacterOfPosition(pos).line + 1,
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** `console.*(...)` 实参里的字面量位置 —— 开发者日志不是用户文案 */
function consoleArgPositions(sf) {
  const set = new Set()
  const isConsole = (n) =>
    ts.isCallExpression(n) &&
    ts.isPropertyAccessExpression(n.expression) &&
    n.expression.expression.getText(sf) === 'console'
  const visit = (node) => {
    if (isConsole(node)) {
      for (const a of node.arguments) {
        const rec = (n) => {
          if (isStrLike(n)) set.add(n.getStart(sf))
          ts.forEachChild(n, rec)
        }
        rec(a)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return set
}

/** import / export … from '…'（含 `import type`） */
function importsOf(sf) {
  const out = []
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const m = node.moduleSpecifier
      if (m && ts.isStringLiteral(m)) {
        out.push({
          spec: m.text,
          typeOnly: Boolean(node.importClause?.isTypeOnly) || Boolean(node.isTypeOnly),
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** 去注释：CSS / HTML 用（TS 走 AST，不需要） */
const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const stripHtmlComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '')

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
// 颜色字面量：hex 必须**恰好** 3/4/6/8 位且后面不是词字符（否则 `#badge` 这类 id 选择器会误伤）
const COLOR_LIT = /(#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(|\bcolor-mix\s*\()/
const LENGTH_LIT = /(?<![\w-])\d+(?:\.\d+)?(?:px|rem|em|pt|vh|vw)\b/

const srcFiles = walk(join(ROOT, 'src'), ['.ts'])
const electronFiles = walk(join(ROOT, 'electron'), ['.ts'])
const codeFiles = [...srcFiles, ...electronFiles]
const cssFiles = walk(join(ROOT, 'src'), ['.css'])
const INDEX_HTML = join(ROOT, 'index.html')

/* ═══════════════════════════════════════════════════════╗
   ║ 11 · 禁裸中文字面量               ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 假数据按**目录前缀**豁免：种子内容拆到 `fixtures/` 下的多个文件之后，逐文件登记会
  // 在下一次拆分时静默失效（新文件立刻变成裸中文命中）。`bootstrap.ts` 是首屏那几行内容，
  // 不属于夹具目录，所以单列。两个 `*-catalog.ts` 是**生成产物**（脚本从上游数据集读出来的
  // 数据表：图标 path／emoji 中文标注）——数据不是文案，文案的产地在 msg.ts 与上游数据集。
  const WL_FILES = new Set([
    'src/core/infra/msg.ts',
    'src/core/infra/bootstrap.ts',
    'src/view/icon-catalog.ts',
    'src/ui/overlay/emoji-catalog.ts',
  ])
  const WL_PREFIXES = ['src/core/fixtures/']
  const hits = []
  let whitelisted = 0
  for (const f of codeFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const consolePos = consoleArgPositions(sf)
    for (const lit of literalsOf(sf)) {
      if (!CJK.test(lit.text)) continue
      if (WL_FILES.has(r) || WL_PREFIXES.some((p) => r.startsWith(p))) continue
      if (consolePos.has(lit.node.getStart(sf))) {
        whitelisted++
        continue
      }
      hits.push(`${r}:${lit.line}  ${JSON.stringify(lit.text).slice(0, 80)}`)
    }
  }
  // CSS（去注释后）+ index.html（去注释后）
  for (const f of cssFiles) {
    const r = rel(f)
    const body = stripCssComments(readFileSync(f, 'utf8'))
    body.split('\n').forEach((line, i) => {
      if (CJK.test(line)) hits.push(`${r}:${i + 1}  ${line.trim().slice(0, 80)}`)
    })
  }
  if (existsSync(INDEX_HTML)) {
    const body = stripHtmlComments(readFileSync(INDEX_HTML, 'utf8'))
    body.split('\n').forEach((line, i) => {
      if (CJK.test(line)) hits.push(`index.html:${i + 1}  ${line.trim().slice(0, 80)}`)
    })
  }
  add({
    id: 11,
    title: '不得有裸中文字符串字面量（文案一律走 msg.ts）',
    method: 'TypeScript AST 遍历 StringLiteral / 模板片段（注释不进 AST）；CSS 与 index.html 去注释后逐行扫',
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件）· src/**/*.css（${cssFiles.length} 个）· index.html`, 
    whitelist: `注释 · src/core/infra/msg.ts（字典本身）· src/core/fixtures/** ＋ src/core/infra/bootstrap.ts（假数据与首屏内容）· console.* 日志实参（本仓命中 ${whitelisted} 处，开发者日志不是用户文案）· checks/** + scripts/**（测试与脚本，不在扫描范围）`,
    hits: hits.length,
    detail: hits,
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 13 · 层级依赖方向                 ║
   ╚═══════════════════════════════════════════════════════ */

// 层**按目录推导**，不再维护「文件 → 层」的手工映射：新增文件自动落入所在层，
// 忘记登记也不会静默失效（上一版是显式表，拆目录后新文件只会进 note，门禁形同虚设）。
const LAYER_BY_DIR = [
  ['src/core/', 'core'],
  ['src/view/', 'view'],
  ['src/ui/', 'ui'],
  ['src/app/', 'app'],
  ['src/kernel/', 'host'],
  ['electron/', 'host'],
]
/** `app` 是 renderer 装配入口（index.html 的脚本），四层里没有它，单列。 */
function layerOf(r) {
  if (r === 'src/main.ts') return 'app'
  for (const [prefix, layer] of LAYER_BY_DIR) if (r.startsWith(prefix)) return layer
  return undefined
}
const ORDER = ['core', 'view', 'ui', 'app', 'host']

{
  const hits = []
  const typeOnlyEdges = []
  const reactInView = []
  const unknown = []
  for (const f of codeFiles) {
    const r = rel(f)
    const from = layerOf(r)
    if (!from) {
      /** 未覆盖＝逃检：新文件不进任何层目录，这条断言对它就不存在。只进 note 的话，
       *  拆分产生的新文件可以全部无声漂在层外（实测踩过）。环境声明文件除外。 */
      if (r === 'src/vite-env.d.ts') unknown.push(r)
      else hits.push(`${r}（不在任何层目录里——新文件必须落进 core/view/ui/app/host（src/kernel 为宿主），或显式加入本断言）`)
      continue
    }
    const { sf } = tsFile(f)
    for (const imp of importsOf(sf)) {
      if (!imp.spec.startsWith('.')) {
        if (from === 'view' && /^react(-dom)?$/.test(imp.spec)) reactInView.push(`${r}:${imp.line} → ${imp.spec}`)
        continue
      }
      // 相对路径 → 目标文件（只关心 .ts；`.css` 之类的资源导入不是层级边）
      if (!/\.ts$/.test(imp.spec) && !/\.tsx$/.test(imp.spec) && imp.spec.includes('.')) continue
      const target = rel(fileURLToPath(new URL(imp.spec.endsWith('.ts') ? imp.spec : `${imp.spec}.ts`, pathToFileURL(f))))
      const to = layerOf(target)
      if (!to) {
        unknown.push(`${r}:${imp.line} → ${target}`)
        continue
      }
      if (ORDER.indexOf(to) > ORDER.indexOf(from)) {
        const edge = `${r}:${imp.line} → ${target}（${from} → ${to}）`
        if (imp.typeOnly) typeOnlyEdges.push(edge)
        else hits.push(edge)
      }
    }
  }
  add({
    id: 13,
    title: '层级依赖方向 core ← view ← ui ← app ← host（单向）；view 不得 import React',
    method: 'AST 遍历 import/export-from：目标层序高于来源层序＝违规；`react` 只允许出现在 ui/app 层',
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件的 import 图；${srcFiles.length} 个 src 文件逐条查方向）`,
    whitelist: `类型导入（\`import type\`，运行时被擦除；本仓 ${typeOnlyEdges.length} 条：${typeOnlyEdges.join('；') || '无'}）· 非相对路径按外部依赖处理（只查 react）`,
    hits: hits.length + reactInView.length,
    detail: [...hits, ...reactInView],
    note: unknown.length ? `目录未覆盖（顶层只允许 main.ts）：${unknown.join(' / ')}` : '',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 14 · 原生模块白名单（只允许 better-sqlite3）             ║
   ╚═══════════════════════════════════════════════════════ */

{
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const prod = Object.keys(pkg.dependencies ?? {})
  const WHITELIST = new Set(['better-sqlite3'])
  const isNative = (name) => {
    const dir = join(ROOT, 'node_modules', name)
    if (!existsSync(dir)) return false
    if (existsSync(join(dir, 'binding.gyp'))) return true
    try {
      if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).gypfile) return true
    } catch {
      /* ignore */
    }
    try {
      return readdirSync(dir).some((n) => n.endsWith('.node'))
    } catch {
      return false
    }
  }
  const nativeDeps = prod.filter(isNative)
  const bad = nativeDeps.filter((d) => !WHITELIST.has(d))
  // 源码里 import 到的裸模块（运行时依赖面的第二道闸）
  const bareImports = new Set()
  for (const f of codeFiles) {
    const { sf } = tsFile(f)
    for (const imp of importsOf(sf)) {
      if (!imp.spec.startsWith('.') && !imp.spec.startsWith('node:')) bareImports.add(imp.spec)
    }
  }
  const nativeImports = [...bareImports].filter((m) => m !== 'electron' && isNative(m))
  const badImports = nativeImports.filter((m) => !WHITELIST.has(m))
  add({
    id: 14,
    title: '原生模块白名单：只允许 better-sqlite3',
    method: '①package.json 的 dependencies 逐个探 binding.gyp / gypfile / *.node；②源码 import 的裸模块同上（electron 是壳本体，豁免）',
    scope: `package.json dependencies · src/**/*.ts ＋ electron/**/*.ts 的裸 import（${codeFiles.length} 个文件，${bareImports.size} 个不同模块）`,
    whitelist: 'better-sqlite3（白名单）· electron（壳本体，不是数据层原生模块）· devDependencies（esbuild/electron 等工具链，不在约束内）',
    hits: bad.length + badImports.length,
    detail: [...bad, ...badImports],
    note: `生产依赖 ${prod.length} 个（其中原生 ${nativeDeps.filter((d) => WHITELIST.has(d)).length} 个）· 源码裸 import：${[...bareImports].join(', ') || '无'}（本轮期望 0 命中：better-sqlite3 还没接）`,
    expect: 0,
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 15 · 命令 decl 不得含 context / host / key（声明是纯语义，落点归绑定表）  ║
   ╚═══════════════════════════════════════════════════════ */

/** 从 AST 里取命令声明数组的字面量：`COMMANDS`（基表）＋ `DEV_COMMANDS`（测试面声明） */
function commandDecls() {
  const { sf } = tsFile(join(ROOT, 'src/core/commands/decls.ts'))
  const arrays = []
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      (node.name.text === 'COMMANDS' || node.name.text === 'DEV_COMMANDS') &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      arrays.push(node.initializer)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (arrays.length === 0) return { sf, decls: [] }
  const decls = arrays.flatMap((arr) =>
    arr.elements.filter(ts.isObjectLiteralExpression).map((o) => {
      const props = new Map()
      for (const p of o.properties) {
        if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
          props.set(p.name.text, p.initializer)
        }
      }
      return { obj: o, props, line: sf.getLineAndCharacterOfPosition(o.getStart(sf)).line + 1 }
    }),
  )
  return { sf, decls }
}

{
  const { sf, decls } = commandDecls()
  const FORBIDDEN = ['context', 'host', 'key']
  const hits = []
  const notViaT = []
  for (const d of decls) {
    for (const k of FORBIDDEN) {
      if (d.props.has(k)) hits.push(`src/core/commands/decls.ts:${d.line} 命令 decl 含禁止字段 \`${k}\``)
    }
    const title = d.props.get('title')
    const viaT = title && ts.isCallExpression(title) && title.expression.getText(sf) === 't'
    if (!viaT) {
      notViaT.push(`src/core/commands/decls.ts:${d.line} title=${title ? title.getText(sf).slice(0, 40) : '(缺)'}`)
    }
  }
  add({
    id: 15,
    title: '命令 decl 不得含 `context` / `host` / `key`，且 `title` 必须走 `t()`',
    method: 'AST 定位 `COMMANDS` 数组，逐条 ObjectLiteral 查字段名；title 必须是 `t(...)` 调用（文案收敛点）',
    scope: `src/core/commands/decls.ts（${decls.length} 条命令）`,
    whitelist: '无（这三个字段在命令面上不该存在；`keywords:` 里的 key 不会误伤——按属性名精确匹配）',
    hits: hits.length + notViaT.length,
    detail: [...hits, ...notViaT],
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 9 · 机器面契约单源：core.api/* 只在契约表声明且全部走 HTTP ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 机器接口的唯一契约表：命令声明由它投影生成（decls.ts 不再手写 core.api/*），
  // 传输与 MCP 工具列表都从它读。本条钉住「唯一源」不退化：契约里的每条命令操作必须是
  // core.api/*、有 http 暴露与 input schema；decls.ts 的字面量里不许再出现 core.api/*。
  const contract = await import(pathToFileURL(join(ROOT, 'src/core/api/contract.ts')).href)
  const ops = contract.API_COMMAND_OPS
  const hostTools = contract.API_HOST_TOOLS
  const hits = []
  const seenCommands = new Set()
  let exposed = 0
  for (const op of ops) {
    if (op.kind !== 'command') hits.push(`contract: 命令操作 kind 不是 command：${op.command ?? '(missing)'}`)
    if (typeof op.command !== 'string' || !op.command.startsWith('core.api/')) {
      hits.push(`contract: 命令操作不在 core.api/* 命名空间：${op.command ?? '(missing)'}`)
    }
    if (seenCommands.has(op.command)) hits.push(`contract: 命令名重复：${op.command}`)
    seenCommands.add(op.command)
    if (op.expose?.http === true) exposed += 1
    else hits.push(`contract: 命令操作 ${op.command} 没有 expose.http（core.api/* 必须走 HTTP 白名单）`)
    if (typeof op.version !== 'string' || op.version === '') hits.push(`contract: ${op.command} 缺 version`)
    if (typeof op.description !== 'string' || op.description === '') hits.push(`contract: ${op.command} 缺 description`)
    if (!op.input || op.input.type !== 'object' || typeof op.input.properties !== 'object') {
      hits.push(`contract: ${op.command} 缺 input JSON Schema（type:object + properties）`)
    }
  }
  const seenTools = new Set()
  for (const tool of hostTools) {
    if (tool.kind !== 'host') hits.push(`contract: 宿主工具 kind 不是 host：${tool.tool ?? '(missing)'}`)
    if (typeof tool.tool !== 'string' || tool.tool === '') hits.push('contract: 宿主工具缺 tool 名')
    if (seenTools.has(tool.tool)) hits.push(`contract: 宿主工具名重复：${tool.tool}`)
    seenTools.add(tool.tool)
    if (tool.expose?.http === true) hits.push(`contract: 宿主工具 ${tool.tool} 不应带 expose.http`)
    if (!tool.input || tool.input.type !== 'object' || typeof tool.input.properties !== 'object') {
      hits.push(`contract: 宿主工具 ${tool.tool} 缺 input JSON Schema`)
    }
  }
  const { decls } = commandDecls()
  for (const d of decls) {
    const nameNode = d.props.get('name')
    const name = nameNode && ts.isStringLiteral(nameNode) ? nameNode.text : '?'
    if (name.startsWith('core.api/')) {
      hits.push(`src/core/commands/decls.ts:${d.line} 手写了 ${name}——core.api/* 命令声明只能由契约表投影`)
    }
  }
  add({
    id: 9,
    title: '机器面契约单源：`core.api/*` 只在 `src/core/api/contract.ts` 声明且带 input schema/http 暴露（decls 不手写）',
    method:
      '动态 import 契约表核对每条命令操作（kind/命名空间/唯一名/version/description/input schema/expose.http）与宿主工具；再 AST 扫 `COMMANDS` 字面量确认没有手写 core.api/* 声明',
    scope: `src/core/api/contract.ts（${ops.length} 条命令操作，其中 ${exposed} 条带 expose.http；${hostTools.length} 个宿主工具）＋ src/core/commands/decls.ts 字面量（${decls.length} 条手写声明）`,
    whitelist: '无——新增机器能力只改契约表；decls.ts 里的 core.api/* 声明全部由 `API_COMMAND_OPS` 投影生成',
    hits: hits.length,
    detail: hits,
    note: '反证两向：在 decls.ts 手写一条 core.api/* 声明必红；从契约里摘掉一条操作的 expose.http 或 input schema 同样红并报名字',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 19 · 组件不得直接引用基础色 --c-*              ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 来由：主题机制要求「第三方主题只填 --ui-*」。
  // 一旦某个组件直连 --c-*，主题改语义槽就改不动它 —— **主题机制当场失效**。
  // 这比门禁 4（禁字面量）更关键：门禁 4 防「写死颜色」，这条防「绕过语义层」。
  const hits = []
  const cssFiles = walk(join(ROOT, 'src'), ['.css'])
  for (const f of cssFiles) {
    const r = rel(f)
    const src = readFileSync(f, 'utf8')
    const end = src.indexOf('/* @token:end */')
    // token 段内是**定义处**，允许出现（`--ui-surface: var(--c-n-0)`）
    const body = end >= 0 ? src.slice(end) : src
    body.split('\n').forEach((line, i) => {
      if (!/var\(--c-[a-z0-9-]+\)/.test(line)) return
      const lineNo = end >= 0 ? src.slice(0, end).split('\n').length + i : i + 1
      hits.push(`${r}:${lineNo}  ${line.trim().slice(0, 70)}`)
    })
  }
  add({
    id: 19,
    title: '组件不得直接引用基础色 `--c-*`（只能走语义槽 `--ui-*`）',
    method: '扫 src/**/*.css 的 **token 段之外**，找 `var(--c-*)`；token 段内是定义处，豁免',
    scope: `src/**/*.css 的非 token 段（${cssFiles.length} 个文件）`,
    whitelist: 'token 段（`/* @token:begin */`…`/* @token:end */`）—— 那是 `--ui-*` 指向 `--c-*` 的唯一合法处',
    hits: hits.length,
    detail: hits,
    note: '本条与 `[18]`（命令 handler 不得碰 DOM）是两件事，别看混：`[18]` 是「命令不许碰 DOM」，本条是「组件只能引语义 token」',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 28 · 层叠层级只能走 --ui-z-*                             ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：`z-index` 此前是 11 个裸数字（1 / 4 / 55 / 56 / 60 / 65 / 70 / 72 / 80 / 85 / 90）。
   * 谁比谁高只能靠「我记得那个数字更大」；加一层新浮层时唯一可用的办法是猜一个更大的数字，
   * 而猜错的形态是**静默被盖住**——不报错、不红、只有人眼能发现。
   *
   * ⇒ 层级改成**语义排序**（`--ui-z-menu` / `--ui-z-popover` / …），这条断言禁裸数字回潮。
   * 与 `[19]` 同一条纪律：token 段是唯一定义处，段外只许引用。
   */
  const hits = []
  for (const f of cssFiles) {
    const r = rel(f)
    const src = readFileSync(f, 'utf8')
    const end = src.indexOf('/* @token:end */')
    const head = end >= 0 ? src.slice(0, end) : ''
    const body = end >= 0 ? src.slice(end) : src
    body.split('\n').forEach((line, i) => {
      /**
       * 只查**声明值**：`z-index: 70;` 这种裸数字。
       *
       * ⚠️ 必须先剥掉注释再判：注释里写「旧写法是 `z-index: 70;`」是**说明**，不是声明。
       *    实测：不剥注释时，一条解释这条断言本身的注释会让它自己变红（假阳性）——
       *    而假阳性的代价比漏报更贵：它教会人「这条断言会误报，忽略它」。
       */
      const code = line.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/, '')
      if (!/z-index\s*:\s*[0-9]/.test(code)) return
      const lineNo = end >= 0 ? head.split('\n').length + i : i + 1
      hits.push(`${r}:${lineNo}  ${line.trim().slice(0, 70)}`)
    })
  }
  add({
    id: 28,
    title: '层叠层级只能走 `--ui-z-*`（不许再出现裸 `z-index: <数字>`）',
    method: '扫 src/**/*.css 的非 token 段，找 `z-index:` 后面直接跟数字的行',
    scope: `src/**/*.css 的非 token 段（${cssFiles.length} 个文件）`,
    whitelist: 'token 段（`/* @token:begin */`…`/* @token:end */`，`--ui-z-*` 的唯一定义处）',
    hits: hits.length,
    detail: hits,
    note: '判据是**语义排序**不是数值排序：读 `--ui-z-popover` 的人知道它是「浮层」，不需要知道它比谁大',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 29 · 原语的几何不许在组件里再写一份                    ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：`primitives.css` 立起四条原语（`.ui-field` / `.ui-btn` / `.ui-row` /
   * `.ui-ellipsis`）之前，同一套完整几何在 3–4 处逐字重复：
   *   · 输入框（padding + border + radius + 背景）4 套；
   *   · 按钮（逐字相同的 4 条声明）3 处；
   *   · 「一行：标签 ＋ 控件」4 套（于是行距各自漂移）；
   *   · 「单行省略」5 条声明 4 处（漏 `min-width: 0` 就撑破容器）。
   *
   * ⇒ 这条断言的判据落在**声明的去处**，不是语法形状：只要某个非原语规则里
   *   又出现了「原语那份几何的整组」，就是有人把原语抄回去了一份。
   *
   * ⚠️ 为什么用「整组声明逐字相同」而不是关键词：关键词会把「碰巧用了同一个 token」
   *    也判成重复（`--ui-gap-2` 到处都在用）。整组相同才是「同一套形状」。
   */
  const PRIMITIVES = 'src/styles/primitives.css'
  const GEOMETRY_SETS = [
    {
      name: '输入字段',
      decls: [
        'padding: var(--ui-gap-2) var(--ui-gap-3)',
        'border: var(--ui-sep) solid var(--ui-border)',
        'border-radius: var(--ui-radius-sm)',
        'background: var(--ui-surface)',
      ],
    },
    {
      name: '小按钮',
      decls: [
        'padding: var(--ui-gap-2) var(--ui-gap-3)',
        'border: var(--ui-sep) solid var(--ui-border)',
        'border-radius: var(--ui-radius-sm)',
        'color: var(--ui-text-secondary)',
      ],
    },
    {
      name: '单行省略',
      decls: ['overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap'],
    },
  ]
  const hits = []
  for (const f of cssFiles) {
    const r = rel(f)
    if (r === PRIMITIVES) continue // 原语自己的定义处，豁免
    const src = readFileSync(f, 'utf8')
    // 粗解析成规则块：`选择器 { 声明 }`（本仓 CSS 没有嵌套，够用）
    const re = /([^{}]+)\{([^{}]*)\}/g
    let m
    while ((m = re.exec(src))) {
      const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/\s+/g, ' ')
      if (!sel || sel.startsWith('@')) continue
      const decls = m[2]
        .split(';')
        .map((x) => x.trim())
        .filter(Boolean)
      for (const set of GEOMETRY_SETS) {
        const all = set.decls.every((d) => decls.includes(d))
        if (!all) continue
        const lineNo = src.slice(0, m.index).split('\n').length
        hits.push(`${r}:${lineNo}  ${sel}  ← 这套几何属于「${set.name}」原语`)
      }
    }
  }
  add({
    id: 29,
    title: '原语的几何不许在组件里再写一份（改形状只改 `styles/primitives.css`）',
    method: '扫 src/**/*.css（除 primitives.css 自己），找**整组逐字相同**的几何声明',
    scope: `src/**/*.css（${cssFiles.length} 个文件，原语自身豁免）`,
    whitelist: `${PRIMITIVES} —— 原语的唯一定义处`,
    hits: hits.length,
    detail: hits,
    note: '判据落在**声明的去处**：整组相同才算「同一套形状」；只共用一个 token 不算（那到处都在用）',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 30 · 被引用的 CSS 变量必须有定义                        ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：`var(--ui-bg-hover)` 被三处引用却从未定义过——回收站行与空天格的
   * hover 反馈、资产「不可用」态的颜色**静默失效**：声明回退成初始值，
   * 不报错、不红、类型与单测都拦不住，只有把那行悬停上去的人眼能发现。
   *
   * 判据：`var(--x)` 的每一处引用，都能对应到一个定义——
   *   · CSS 里的 `--x:`（token 段或组件自己的局部变量都算）；
   *   · TS 里的 `setProperty('--x', …)`（运行时定义）。只在引号里提到不算——曾因此放过插件面板
   *     名单里一个不存在的 `--ui-font`，面板字体一直没生效。
   * 两边都对不上 ⇒ 这条引用是悬空的。
   *
   * ⚠️ 必须先剥注释再判（与 `[28]` 同一条教训）：说明文字里提到变量名是**讲解**，
   *    不是声明也不是引用；不剥的话，解释这条断言的注释会让它自己变红。
   */
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  const defined = new Set()
  /** 引号里提到的 `--ui-*`：[文件, 名字] */
  const listed = []
  for (const f of cssFiles) {
    const src = stripComments(readFileSync(f, 'utf8'))
    for (const m of src.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g)) defined.add(m[1])
  }
  for (const f of srcFiles) {
    const src = stripComments(tsFile(f).src)
    // 内联 `style="--x: …"` / cssText
    for (const m of src.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g)) defined.add(m[1])
    // `setProperty('--x', …)`，或先存进常量再 `setProperty(常量, …)`
    for (const m of src.matchAll(/(?:setProperty|\w*CssVar)\(\s*['"`](--[a-zA-Z][\w-]*)['"`]/g)) defined.add(m[1])
    for (const m of src.matchAll(/(\w+)\s*=\s*['"`](--[a-zA-Z][\w-]*)['"`]/g)) if (new RegExp(`setProperty\\(\\s*${m[1]}\\b`).test(src)) defined.add(m[2])
    // 其余的引号写法只是「提到名字」：名单、白名单、校验表。提到不等于定义，自己也要对得上
    for (const m of src.matchAll(/['"`](--ui-[a-z0-9]+(?:-[a-z0-9]+)*)['"`]/g)) listed.push([f, m[1]])
  }

  const hits = []
  for (const f of cssFiles) {
    const src = stripComments(readFileSync(f, 'utf8'))
    for (const m of src.matchAll(/var\(\s*(--[a-zA-Z][\w-]*)/g)) {
      if (!defined.has(m[1])) hits.push(`${rel(f)}  引用了未定义的 ${m[1]}`)
    }
  }
  for (const f of srcFiles) {
    const src = stripComments(tsFile(f).src)
    for (const m of src.matchAll(/var\(\s*(--[a-zA-Z][\w-]*)/g)) {
      if (!defined.has(m[1])) hits.push(`${rel(f)}  引用了未定义的 ${m[1]}`)
    }
  }

  for (const [f, name] of listed) if (!defined.has(name)) hits.push(`${rel(f)}  名单里的 ${name} 不存在`)

  add({
    id: 30,
    title: '被引用的 `var(--…)` 必须有定义（悬空引用＝声明静默失效）',
    method: '①收集定义（`--x:` 与 `setProperty`）；②收集 `var(--x` 引用与引号里点名的 `--ui-*`；③（引用 ∪ 点名）∩ ¬定义 ＝命中',
    scope: `src/**/*.css ＋ src/**/*.ts（共 ${cssFiles.length + srcFiles.length} 个文件）`,
    whitelist: '定义可以是 CSS 局部变量或 TS 的运行时 `setProperty`；两处都没有才算悬空',
    hits: hits.length,
    detail: [...new Set(hits)],
    note: '教训：`var(--x, fallback)` 里的 fallback 未定义时整个声明失效——回退不是保险，是同一颗雷',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 额外（里能静态查的）                          ║
   ║   4  同名命令不可二次注册                                ║
   ║   2  主进程不得 import 数据层                            ║
   ╚═══════════════════════════════════════════════════════ */

{
  const { decls } = commandDecls()
  const seen = new Map()
  const dups = []
  for (const d of decls) {
    const n = d.props.get('name')
    if (!n || !ts.isStringLiteral(n)) continue
    if (seen.has(n.text)) dups.push(`${n.text}（${seen.get(n.text)} 与 ${d.line} 行重复）`)
    else seen.set(n.text, d.line)
  }
  add({
    id: '4+',
    title: '同名命令不可二次注册（含跨 host）',
    method: 'AST 收集 `COMMANDS[].name` 字面量，查重',
    scope: `src/core/commands/decls.ts（${decls.length} 条命令 / ${seen.size} 个唯一名）`,
    whitelist: '无',
    hits: dups.length,
    detail: dups,
  })
}

{
  /**
   * 主进程准入 —— **白名单**，不是黑名单。
   *
   * 为什么改成白名单（原先是一条禁 `workspace|seed|core|commands` 的正则）：
   * 那条正则实测**放行** `core/query/query.ts`、`core/kb/types.ts`、`view/editor.ts`、`app/handlers.ts`
   * —— 也就是说「块语义搬进主进程」这件事，门禁不会红。而 `[13]` 对 `electron/` 零约束
   * （它被映射成 `host`，是层序最后一层 ⇒ 什么都不算越界）。两条加起来等于**主进程没有任何边界**。
   *
   * 判据不是「哪些 import 危险」（黑名单永远列不全），而是**主进程该做什么**：
   * 窗口／会话／DB／fs／路径／菜单。块语义、查询、渲染一律不许。
   * ⇒ 白名单只放三样：`node:*`（fs/sqlite/path）、`electron`（壳本体）、
   *   以及几个**零依赖叶子**：`src/core/infra/msg.ts`（纯文案字典）、`src/core/identity/library.ts`
   *   （库身份/版本判据，两个进程共读同一份口径）、`src/core/identity/address-key.ts`
   *   （地址归一化键，库里的键列与内存表必须同解），故都必须零依赖。
   */
  const ALLOWED = [
    /^node:/,
    /^electron$/,
    // 主进程**自己目录内**的相对 import（`./assets.ts`／`./library/session.ts`）不是跨层边。
    // ⚠️ 必须排除 `..`：`../../src/core/model/walk.ts` 也能被「允许任意相对路径」的正则放过，
    //    那样这条断言就形同虚设（实测踩到过）。
    /**
     * 主进程**自己目录内**的相对 import（`./assets.ts`／`./library/session.ts`／`../sync/service.ts`）。
     *
     * ⚠️ 必须排除 `..` 越出 `electron/`：`../../src/core/model/walk.ts` 也能被
     * 「允许任意相对路径」的正则放过，那样这条断言就形同虚设（实测踩到过）。
     * 所以只放 `./…` 与**一层** `../x`（`electron/library/` → `electron/sync/` 这种同层搬家）。
     */
    /^\.\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+(\.ts)?$/,
    /^\.\.\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+(\.ts)?$/,
    /^(\.\.\/)+src\/core\/infra\/msg(\.ts)?$/,
    /^(\.\.\/)+src\/core\/identity\/library(\.ts)?$/,
    /**
     * `src/core/infra/assets.ts` 是第三个零依赖叶子：只有「字节 → 类型／后缀／地址」的纯函数
     * （嗅探、`extOf`、`sha256Hex`、`assetUrl`），没有块语义、没有 DOM、没有存储。
     * 主进程需要它是因为**同一条协议的两端必须用同一份判据**：
     * 后缀由入库那侧算、地址由协议那侧认，各写一份就是「两份答案」。
     */
    /^(\.\.\/)+src\/core\/infra\/assets(\.ts)?$/,
    /** `safe-path.ts` 是外部引用的纯路径形状判据（无块语义） */
    /^(\.\.\/)+src\/core\/infra\/safe-path(\.ts)?$/,
    /**
     * `src/core/infra/diag-events.ts` 是诊断词汇的零依赖叶子：渲染层算错误族、
     * 主进程校验同一份封闭枚举。判据必须只有一份，否则同一错误在两进程会被分成两族。
     */
    /^(\.\.\/)+src\/core\/infra\/diag-events(\.ts)?$/,
    /**
     * `src/core/infra/boss-key.ts` 是老板键的纯判据：canonical 键位归一/合法性、转 Electron 加速键、
     * 以及隐藏/恢复窗口计划。两进程共用同一份——偏好形状校验在渲染层，globalShortcut 注册在主进程；
     * 各写一份就会在「设置显示合法、主进程却拒注册」或「隐藏了却恢复错窗口」处分叉。
     */
    /^(\.\.\/)+src\/core\/infra\/boss-key(\.ts)?$/,
    /**
     * `src/core/storage/library-reads.ts` 是**纯查询计划**：只有具名 SQL 与类型，
     * 没有块模型、没有渲染、没有存储实现。工作集装载要主进程执行 core 定义的只读查询计划，
     * 这个叶子就必须进来——运行时只拖进 SQL 字符串与表名常量；「哪些列算页/标签/日记」
     * 仍住在 core，主进程不解释它们。
     */
    /^(\.\.\/)+src\/core\/storage\/library-reads(\.ts)?$/,
    /**
     * `src/core/storage/derived-plans.ts` 是**纯写计划**：三种派生表的整片改写
     * （前缀改写／清除／hidden 重算）的 SQL 文本与形状校验。主进程执行它——因为
     * `recomputeHidden` 里「自己或祖先被软删 ⇒ hidden」是派生格的**定义**（块语义），
     * 只能由 core 写成 SQL、主进程照跑；参数只有前缀串／块 id／0-1 位。
     */
    /^(\.\.\/)+src\/core\/storage\/derived-plans(\.ts)?$/,
    /**
     * `src/core/storage/ord-keys.ts` 是**纯值生成**：只把 `fractional-indexing` 包成
     * 「给 n 个同层块 → n 个递增 key」，没有块模型／树／渲染。主进程需要它是因为
     * v18→v19 的迁移要把旧 `left` 链折成 `ord`——迁移在主进程里跑，而它不能 import 块模型
     * （`core/model/order.ts` 拖着 `walkForest` 与 `Block`）。
     */
    /^(\.\.\/)+src\/core\/storage\/ord-keys(\.ts)?$/,
    /**
     * `src/core/migrations/ref-flavor-legacy.ts` 承载历史 `flavor:'#'` 的纯兼容/数据合并判据：
     * 主进程 v31 迁移需要把内容里的旧风味改写成显式 `tag`/`obj`，与渲染层工作区迁移
     * 共用同一份规则；零依赖、无块模型，正式版删迁移步时整体退场。
     */
    /^(\.\.\/)+src\/core\/migrations\/ref-flavor-legacy(\.ts)?$/,
    /**
     * `src/core/storage/sync-order.ts` 是**纯结构序**：只吃 `(id, parent)` 行，
     * 产出「父先于子」的 id 序列（环／孤儿当顶层补在末尾），没有块模型／内容／渲染。
     * 首同步与快照要把整库拆成多包发，收端造块要求父先到——这个顺序必须只有一份，
     * 主进程不能自己再写一棵树的遍历。
     */
    /^(\.\.\/)+src\/core\/storage\/sync-order(\.ts)?$/,
    /**
     * `src/core/sync/s3-config.ts` 是**库级 S3 配置的纯判据**（零依赖）：
     * 字段声明、必填/URL/值域校验、密钥与非密钥的拆分、库设置 JSON 的解析。
     * 两进程都要同一份判据：主进程保存/同步前要验，渲染层表单要就地标错——
     * 各写一份就会在「保存通过、同步报缺字段」处分叉。
     */
    /^(\.\.\/)+src\/core\/sync\/s3-config(\.ts)?$/,
    /**
     * `src/core/sync/pending-assets.ts` 是**资产重试列表的纯字符串判据**（零依赖）：
     * 设置值的解析、本轮引用与上轮缺口的并集、持久化上限。
     * 主进程要读写库设置里的这个列表，而收集引用的 `asset-refs.ts` 拖着块模型——
     * 判据必须单列在叶子上，两进程共用同一份。
     */
    /^(\.\.\/)+src\/core\/sync\/pending-assets(\.ts)?$/,
    /**
     * `src/core/identity/address-key.ts` 是**存储键的派生**：只有一个纯字符串函数
     * （地址的归一化，无块模型／无 DOM／无存储）。库里那一列键（`BlockAlias.norm`，
     * 迁移回填与按名查询的索引）与内存里的地址表必须逐字同解 —— 两处各写一份
     * lower/trim 就会在分段与大小写上分叉，而分叉的后果是同一个名字出现两个身份。
     */
    /^(\.\.\/)+src\/core\/identity\/address-key(\.ts)?$/,
    /**
     * `libsodium-wrappers-sumo` 是**加密实现**，不是块语义。
     *
     * 主进程的判据是「窗口／会话／DB／fs／路径／菜单，块语义／查询／渲染一律不许」；
     * 密钥与加解密属于**主进程的合法职责**——「密钥不进渲染层」是同步的一条安全边界，
     * 把加解密放渲染层就等于把它交出去。它是 WASM：无 DOM、无块模型，
     * 与 `node:crypto` 同一类能力，只是补齐 WebCrypto 缺的 Argon2id 与 AEAD。
     */
    /^libsodium-wrappers-sumo$/,
  ]
  const hits = []
  for (const f of electronFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    for (const imp of importsOf(sf)) {
      if (ALLOWED.some((re) => re.test(imp.spec))) continue
      /**
       * **类型导入可以进 `src/core/`**：`verbatimModuleSyntax: true` 保证它写成 `import type`，
       * 运行时被擦除（esbuild 也照样剥掉）⇒ 它拖不进任何运行时代码。
       * 主进程要的正是「共享形状但不共享实现」：端口的类型来自 core，实现留在主进程。
       */
      if (imp.typeOnly && /^(\.\.\/)+src\/core\//.test(imp.spec)) continue
      hits.push(`${r}:${imp.line} → ${imp.spec}（主进程只许 node:* / electron / 白名单叶子，以及 core 的**类型**）`)
    }
  }
  add({
    id: '2+',
    title: '主进程准入白名单：只许 node:* / electron / core/infra/msg / core/infra/diag-events / core/infra/boss-key / core/identity/library / core/identity/address-key / core/infra/assets / core/storage/library-reads（纯查询计划）/ core/storage/derived-plans（纯写计划）/core/storage/ord-keys（纯序 key 生成）/ core/migrations/ref-flavor-legacy（迁移数据合并）/ core/sync/s3-config（库级 S3 配置判据）（块语义、查询、渲染一律不许）',
    method:
      'AST 遍历 electron/**/*.ts 的 import/export-from，**白名单**逐条比：`node:*`／`electron`／`src/core/infra/msg`／`src/core/infra/diag-events`／`src/core/infra/boss-key`／`src/core/identity/library`／`src/core/identity/address-key`／`src/core/infra/assets`／`src/core/storage/library-reads`（纯 SQL 计划）／`src/core/storage/derived-plans`（纯写计划）／`src/core/storage/ord-keys`（纯序 key 生成）／`src/core/migrations/ref-flavor-legacy`（迁移数据合并）／`src/core/sync/s3-config`（库级 S3 配置判据）；其余一律命中',
    scope: `electron/**/*.ts（${electronFiles.length} 个文件：${electronFiles.map(rel).join(' · ')}）`,
    whitelist:
      '`node:*`（fs／sqlite／path）· `electron`（壳本体）· `./x.ts`（主进程自己目录内）· `src/core/infra/msg`（纯文案字典）· `src/core/infra/diag-events`（错误族/落点的封闭词汇，两进程共读）· `src/core/infra/boss-key`（老板键：canonical 键位判据、Electron 加速键转换与隐藏/恢复窗口计划，零依赖、两进程共读）· `src/core/identity/library`（库身份与版本判据，零依赖、两进程共读）· `src/core/identity/address-key`（地址的归一化键：库里的键列与内存表必须同解）· `src/core/infra/assets`（字节→类型/后缀/地址的纯函数，同一份判据给协议两端）· `src/core/storage/library-reads`（只读查询计划：具名 SQL＋类型，无块模型/渲染/存储实现）· `src/core/storage/derived-plans`（派生表写计划：SQL 文本＋形状校验，参数只有前缀串／块 id／0-1 位）· `src/core/storage/ord-keys`（纯序 key 生成：fractional-indexing 的包装，无块模型）· `src/core/migrations/ref-flavor-legacy`（历史 `#` 的迁移数据合并判据，零依赖）· `src/core/sync/s3-config`（库级 S3 配置判据：字段/校验/拆分/解析，零依赖，两进程共读）',
    hits: hits.length,
    detail: hits,
    note: '为什么是白名单：黑名单版本实测放行 core/query、core/kb/types、view/editor、app/handlers —— 「块语义搬进主进程」时门禁不会红，而那时块语义已经有两个实现',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 额外 · 不可逆项：localStorage 键名（硬纪律）              ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 换键 ＝ 用户已存的库静默消失。把值钉死在这里：真要换，必须先改这条断言并写迁移。
  // 2026-10-20：`STORAGE_KEY` 随 StoragePort 拆分留在导出面 `src/core/infra/workspace.ts`，断言路径不变。
  // 2026-10-20 公开整理：旧键是内部阶段的值，公开版定为 `qua.workspace`（原型不做旧数据迁移，旧库显式作废重 seed）。
  const FROZEN = 'qua.workspace'
  const ws = readFileSync(join(ROOT, 'src/core/infra/workspace.ts'), 'utf8')
  const m = /export const STORAGE_KEY = '([^']+)'/.exec(ws)
  const got = m ? m[1] : '(没找到 STORAGE_KEY)'
  add({
    id: 'key',
    title: '不可逆项：localStorage 键名固定为 `qua.workspace`（换键＝静默丢数据）',
    method: '正则取 `src/core/infra/workspace.ts` 的 `STORAGE_KEY` 字面量，与钉死的值逐字比较',
    scope: 'src/core/infra/workspace.ts 的 `STORAGE_KEY` 声明（1 处，逐字比对字面量）',
    whitelist: '无 —— 要换键必须先改这条断言并写迁移（不许悄悄改）',
    hits: got === FROZEN ? 0 : 1,
    detail: got === FROZEN ? [] : [`STORAGE_KEY = ${got} ≠ ${FROZEN}`],
  })
}


/* ═══════════════════════════════════════════════════════╗
   ║ 12 · 颜色 / 间距字面量（门禁 4 + 三层判据）   ║
   ╚═══════════════════════════════════════════════════════ */

{
  // ① TS/组件代码：颜色 + 长度都不许有
  const TS_WL_FILES = new Set(['src/core/infra/msg.ts', 'src/core/infra/bootstrap.ts'])
  const TS_WL_PREFIXES = ['src/core/fixtures/']
  const hits = []
  const wl = []
  for (const f of codeFiles) {
    const r = rel(f)
    if (TS_WL_FILES.has(r) || TS_WL_PREFIXES.some((p) => r.startsWith(p))) continue
    const { sf, src } = tsFile(f)
    const lines = src.split('\n')
    for (const lit of literalsOf(sf)) {
      if (!COLOR_LIT.test(lit.text) && !LENGTH_LIT.test(lit.text)) continue
      // `identityColorCss` 的拼装串：颜色值来自**数据**（`_color` 的板 key／用户 hex），
      // 这里是「数据 → CSS 值」的唯一翻译点（soft 现算、暗色提亮都在这一处）——
      // 串里没有设计 token，出现 color-mix／light-dark／`oklch(from …)` 只是推导语法
      const inIdentity =
        r === 'src/core/identity/faces.ts' && /color-mix\(|light-dark\(|oklch\(from /.test(lit.text)
      // 主进程不是渲染层：没有 CSS、也 import 不到 token ⇒ 窗口底色只能由 shell 给
      const inShellBg = r === 'electron/main.ts' && /backgroundColor\s*:/.test(lines[lit.line - 1] ?? '')
      // 原生 titleBarOverlay 透明背景同样在主进程/preload 侧，没有 CSS 变量可读
      const inOverlayColor =
        r === 'electron/window-chrome.ts' && /TITLEBAR_OVERLAY_COLOR\s*=/.test(lines[lit.line - 1] ?? '')
      const row = `${r}:${lit.line}  ${JSON.stringify(lit.text.slice(0, 60))}`
      if (inShellBg || inIdentity || inOverlayColor) wl.push(row)
      else hits.push(row)
    }
  }
  // ② 样式分片：**只有 `styles/tokens.css` 持有 token 段**，其它分片整份按「非 token 段」扫。
  //    标记段必须放在**唯一定义处**，否则「段内豁免」会被复制到多个文件、门禁 4 就失效了。
  const TOKEN_CSS = 'src/styles/tokens.css'
  const cssHits = []
  const cssDebt = []
  let tokenLines = 0
  for (const f of cssFiles) {
    const r = rel(f)
    const src = readFileSync(f, 'utf8')
    const begin = src.indexOf('/* @token:begin */')
    const end = src.indexOf('/* @token:end */')
    let bodies
    if (r === TOKEN_CSS) {
      if (begin < 0 || end < 0) {
        cssHits.push(`${r} 缺少 /* @token:begin */ ~ /* @token:end */ 标记段`)
        continue
      }
      tokenLines = src.slice(begin, end).split('\n').length
      // 段前 / 段后分开扫；base 是该段第一行在原文件里的行号（1-based）
      bodies = [
        [src.slice(0, begin), 0],
        [src.slice(end), src.slice(0, end).split('\n').length - 1],
      ]
    } else {
      bodies = [[src, 0]]
    }
    for (const [body, base] of bodies) {
      stripCssComments(body)
        .split('\n')
        .forEach((line, i) => {
          if (!line.trim()) return
          if (COLOR_LIT.test(line)) cssHits.push(`${r}:${base + i + 1}  ${line.trim().slice(0, 70)}`)
          if (LENGTH_LIT.test(line)) cssDebt.push(`${r}:${base + i + 1}`)
        })
    }
  }
  add({
    id: 12,
    title: '禁颜色 / 间距字面量（TS 组件代码里一个都不许有；styles/tokens.css 的 token 段是唯一允许处）',
    method: `①AST 扫 TS 字符串与模板片段里的 #hex／rgb()/hsl() 与 px/rem/em/pt/vh/vw；②styles/tokens.css 按 /* @token:begin */…/* @token:end */ 切段，其它分片整份扫，段外只查颜色字面量（门禁 4 的口径）`,
    scope: `src/**/*.ts · electron/**/*.ts（${codeFiles.length} 个文件）· src/**/*.css 的非 token 段（token 段 ${tokenLines} 行，仅 styles/tokens.css）`,
    whitelist: `src/core/infra/msg.ts · src/core/fixtures/** ＋ src/core/infra/bootstrap.ts（假数据口袋里没有样式）· electron/main.ts 的 \`BrowserWindow.backgroundColor\`（${wl.filter((x) => x.startsWith('electron/main.ts')).length} 处：主进程没有 CSS，首帧前的窗口底色只能由 shell 给）· electron/window-chrome.ts 的 \`TITLEBAR_OVERLAY_COLOR\`（${wl.filter((x) => x.startsWith('electron/window-chrome.ts')).length} 处：原生控件条透明底色壳侧常量，没有 CSS 变量可读）`,
    hits: hits.length + cssHits.length,
    detail: [...hits, ...cssHits],
    note: wl.length ? `白名单明细：${wl.join('｜')}` : '',
  })
  add({
    id: '12b',
    title: '（欠账·不拦门）样式分片非 token 段的**长度**字面量',
    method: '同一套长度正则扫 token 段之外；只统计行数、不判红',
    scope: `src/styles/**/*.css 的非 token 段（${cssFiles.length} 个文件）`,
    whitelist: 'token 段（* @token:begin */…/* @token:end */，仅 styles/tokens.css）',
    level: 'debt',
    hits: cssDebt.length,
    detail: [],
    note: `已知欠账 ${cssDebt.length} 行（多为 1px 描边、100vh、calc 里的 6px/8px 缩进几何）。清零＝重写整份 CSS 并逐个复核视觉，**不在本轮**（本轮口径：TS/组件里的字面量必须清零；CSS 里只硬卡颜色）。见 docs/ARCH-断言.md §12b`,
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 16 · 换肤不得改 DOM 形状（66 / 门禁 5）                  ║
   ╚═══════════════════════════════════════════════════════ */

{
  const smoke = join(ROOT, 'checks/smoke.mjs')
  const src = existsSync(smoke) ? readFileSync(smoke, 'utf8') : ''
  // 2026-10-20：**三皮肤已删**，「换肤不改 DOM 形状」这条失去对象。
  // 保留的不变量改为「**换主题不改 DOM 形状**」——同一套 token 的两次取值，
  // DOM 形状必须逐行一致（这条才是 66 的契约，与皮肤无关）。
  const need = [
    ['主题切换序列', /setTheme\('light'\)[\s\S]*setTheme\('dark'\)/],
    ['data-depth 序列一致性断言', /a\.domShape === light\.domShape && light\.domShape === dark\.domShape/],
    ['皮肤已删的否定断言（body 无 data-skin）', /hasSkin/],
  ]
  const missing = need.filter(([, re]) => !re.test(src)).map(([n]) => n)
  add({
    id: 16,
    title: '换外观不改 DOM 形状（`data-depth` 序列一致）；皮肤已删',
    method: '静态确认 checks/smoke.mjs 里那条断言还在（含亮/暗切换与 domShape 比较，以及「body 无 data-skin」的否定式断言）；**真跑**由同一条 `pnpm gate` 里的 `pnpm check`（T11，真 Chrome）执行',
    scope: 'checks/smoke.mjs（T11）',
    whitelist: '无',
    hits: missing.length,
    detail: missing.map((m) => `smoke.mjs 少了：${m}`),
    note: '静态这半只防「断言被删掉」；DOM 形状本身只有真浏览器说了算 ⇒ 所以在同一条 gate 里跑 checks/smoke.mjs',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 17 · 组件不得直改 KB 状态（59  / 60 B）           ║
   ╚═══════════════════════════════════════════════════════ */

{
  const COMPONENTS = codeFiles.map(rel).filter((r) => r.startsWith('src/ui/') || r.startsWith('src/view/'))
  const hits = []
  // 用 AST 找**标识符**而不是行内正则：面板里 `'localStorage'` 只是一个标签字符串，
  // 行内扫会把标签当成访问（[17] 扩到整个 ui/ 时真踩到）。
  for (const r of COMPONENTS) {
    const f = join(ROOT, r)
    if (!existsSync(f)) continue
    const { sf } = tsFile(f)
    for (const imp of importsOf(sf)) {
      if (/workspace\.ts$|seed\.ts$/.test(imp.spec)) hits.push(`${r}:${imp.line} 组件 import 了持久化/假数据层：${imp.spec}`)
    }
    const visit = (n) => {
      if (ts.isIdentifier(n)) {
        const name = n.text
        if (name === 'localStorage' || name === 'saveWorkspace' || name === 'clearWorkspace' || name === 'loadWorkspace' || name === 'createWorkspaceStore' || name === 'createLocalStorageAdapter') {
          // 属性名（`x.localStorage`）不算；字符串标签天然不在这里
          const isPropName = ts.isPropertyAccessExpression(n.parent) && n.parent.name === n
          const isDeclName = (ts.isFunctionDeclaration(n.parent) || ts.isVariableDeclaration(n.parent)) && n.parent.name === n
          if (!isPropName && !isDeclName) {
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
            hits.push(`${r}:${line} 组件直接碰 ${name}`)
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  add({
    id: 17,
    title: '组件不得直改 KB 状态（只经命令）',
    method: '静态查 `src/ui/**`、`src/view/**` 是否 import 持久化层，AST 查 localStorage / saveWorkspace / clearWorkspace / loadWorkspace / createWorkspaceStore / createLocalStorageAdapter 标识符（字符串标签与属性名不算）',
    scope: `src/ui/** · src/view/**（${COMPONENTS.length} 个组件文件）`,
    whitelist: 'src/main.ts（renderer **装配层**，不是组件：它是唯一允许持有 workspace/seed 的地方）· view 层改内存里的 `doc/marks/atoms`（本 demo 它就是模型持有者，见 note）',
    hits: hits.length,
    detail: hits,
    note: '**只能查到这里**：「经命令 vs 直改」在 demo 里分不开——view 层就是内存文档的持有者，命令最终也落到它的 tx() 上。kernel 到位后这条要升级成「写路径只有 DbClient 事务」，见 等内核 段',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 20 · StoragePort：持久化收口       ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 「localStorage 只允许出现在**一个适配器文件**里」。
  // 上一版就是散在 `core/infra/workspace.ts` 里，于是上层顺手把「同步全量 save」当成了契约。
  const ADAPTER = 'src/core/storage/local-storage.ts'
  const hits = []
  for (const f of srcFiles) {
    const r = rel(f)
    if (r === ADAPTER) continue
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (ts.isIdentifier(n) && n.text === 'localStorage') {
        const isPropName = ts.isPropertyAccessExpression(n.parent) && n.parent.name === n
        const isDeclName = (ts.isFunctionDeclaration(n.parent) || ts.isVariableDeclaration(n.parent)) && n.parent.name === n
        if (!isPropName && !isDeclName) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${r}:${line} 适配器之外直接碰 localStorage`)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  // 上层不得再 import 已删掉的同步 API（迁移期真踩过：`clearWorkspace` 被 commands 用着）
  const GONE = ['loadWorkspace', 'saveWorkspace', 'clearWorkspace']
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    for (const imp of importsOf(sf)) {
      if (!/workspace\.ts$/.test(imp.spec)) continue
      const decl = sf.statements.find(
        (s) => ts.isImportDeclaration(s) && s.moduleSpecifier.text === imp.spec,
      )
      const named = decl?.importClause?.namedBindings
      if (!named || !ts.isNamedImports(named)) continue
      for (const el of named.elements) {
        const name = el.propertyName?.text ?? el.name.text
        if (GONE.includes(name)) hits.push(`${r}:${imp.line} 还在 import 已删除的同步 API：${name}`)
      }
    }
  }
  add({
    id: 20,
    title: '持久化收口：`localStorage` 只出现在一个适配器文件里；上层不再 import 同步 save/load',
    method: `AST 扫 src/**/*.ts（除适配器）里的 localStorage 标识符；再查所有 \`import … from '*workspace.ts'\` 里的具名导入是否含 loadWorkspace／saveWorkspace／clearWorkspace`,
    scope: `src/**/*.ts（${srcFiles.length} 个文件；适配器 ${ADAPTER} 豁免）`,
    whitelist: `${ADAPTER}（唯一实现）· src/main.ts（装配层持有 StoragePort 实例，但不直接碰 localStorage）`,
    hits: hits.length,
    detail: hits,
    note: '这条只保证「换实现时改一处」。**异步 + 批次**这条契约由 `tests/storage.test.ts` 真跑（串行、失败如实返回、往返）——静态查不出「上层有没有偷偷依赖同步返回」',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 21 · 列表判定只能走 hasList（禁读 `.role` / `.roles`）    ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 来由：露面从单值 `role` 改成可兼位的集合（现在叫 `props._lists`）之后，
  // 任何残留的 `b.role === 'x'` 都**不会报错**——字段不存在，比较恒为 false，
  // 表现是「页不再是页」「日记不再是日记」，而且类型检查也抓不到（属性访问在 any 上合法）。
  // ⇒ 把「读单个 role 字段」这件事本身禁掉：判定只有 `hasList` 一个入口。
  //
  // 载体换到属性袋（`props._lists`）之后，同一条理由对 `.roles` 也成立，而且更凶：
  // 裸读拿到的是 `undefined`，`(b.roles?.length ?? 0) === 0` 这种写法会静默恒真
  // ⇒ **所有块都成了「无露面」**，页/标签/日记的每一条身份判据同时翻转，一个红灯都没有。
  // 查询条件的实现与序列化：这几处读的 `.role` 是条件原子的键，不是块的列表判定
  const QUERY_LANG = new Set([
    'src/core/query/query.ts',
    'src/core/query/query-tree.ts',
    'src/core/query/candidates.ts',
    // 条件树 → SQL 候选计划：读的 `.role` 同样是条件原子的键（计划形状不是块的列表判定）
    'src/core/storage/query-candidates.ts',
    'src/ui/query/query-tree.ts',
    'src/ui/query/query-builder.ts',
    // 条件形状迁移与筛选 chip 投影：读写的 `role` 同样是条件原子（不是块列表）
    'src/core/migrations/query-conditions.ts',
    'src/core/views/quick-filter.ts',
  ])
  const hits = []
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const push = (n, what) => {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
      hits.push(`${r}:${line}  ${what}  ${n.getText(sf).slice(0, 60)}`)
    }
    const visit = (n) => {
      // ① `x.role`
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'role') {
        // DOM 的 `el.dataset.role` 是对外 CSS 契约（`[data-role~='journal']`），不是块角色判定
        const isDataset = ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'dataset'
        // 查询语言自己的 `role` 键（条件原子 `{ role: 'journal' }`）也不是块角色判定：
        // 它读的是 QueryNode 联合类型的条件形状，与 `props._lists` 无关
        const isQueryLang = QUERY_LANG.has(r)
        if (!isDataset && !isQueryLang) push(n, '读了单值 `.role`')
      }
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'roles') {
        push(n, '读了裸 `.roles`（走 hasList／listsOf／identityTags）')
      }
      // ② `x['role']`
      if (
        ts.isElementAccessExpression(n) &&
        n.argumentExpression &&
        ts.isStringLiteral(n.argumentExpression) &&
        n.argumentExpression.text === 'role'
      ) {
        push(n, '读了单值 `["role"]`')
      }
      // ③ `const { role } = b`
      if (ts.isBindingElement(n) && !n.propertyName && ts.isIdentifier(n.name) && n.name.text === 'role') {
        push(n, '解构出单值 `role`')
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  add({
    id: 21,
    title: '列表判定只走 `hasList`（禁读单值 `.role` 与裸 `.roles`）',
    method: `AST 扫 src/**/*.ts 的 \`x.role\`／\`x.roles\` 属性访问、\`x["role"]\` 元素访问、\`const { role } = …\` 解构；\`el.dataset.role\` 豁免（DOM 属性，不是块的列表判定）`,
    scope: `src/**/*.ts（${srcFiles.length} 个文件）`,
    whitelist: `el.dataset.role 供 CSS 读取身份。查询条件的 role 原子只在 ${[...QUERY_LANG].join('、')} 解析。`,
    hits: hits.length,
    detail: hits,
    note: '为什么必须机检：列表住进属性袋之后，裸读 `.roles` 恒 `undefined`，表现是「所有块都成了无露面」——页、标签、日记的身份判据同时翻转，类型检查也看不出来',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 22 · 块树遍历只有一个入口（禁自写递归）                   ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 来由：全仓十几条读路径都要「把块走一遍」—— 找一个块、列全部块、算路径、算层级、
  // 算可见行、找子树、建索引、按角色筛块……各自写一遍递归时，
  // 「哪些块算活着、按什么顺序走」就有了十几份答案。任何一处改变走法（回收站、软删、
  // 可见性、顺序）都要同时改十几处，漏一处就是**静默的**「有的地方找得到、有的地方找不到」。
  // 实测过一次：日记流只看顶层、索引走整片森林 ⇒ 同一天两个答案。
  // ⇒ 递归只许出现在 `core/walk.ts` 的 `walkForest` 里，其余读路径由它派生。
  const ONLY = 'src/core/model/walk.ts'
  /**
   * Markdown 的**行内 token 树**不是块树：`==…==`／强调／链接的内侧要递归解析成子节点，
   * 那是解析器的文法结构，不是「哪些块算活着」的第二份答案。
   */
  const INLINE_TREE = 'src/core/markdown/decode.ts'
  const hits = []
  for (const f of srcFiles) {
    const r = rel(f)
    if (r === ONLY || r === INLINE_TREE) continue
    const { sf } = tsFile(f)
    /** **造树**不是**走树**：`children: f(x.children)` / `b.children = f(x.children)` 是在造新节点 */
    const isConstruction = (call) => {
      const p = call.parent
      if (!p) return false
      if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'children') return true
      return (
        ts.isBinaryExpression(p) &&
        p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        /\.children$/.test(p.left.getText(sf))
      )
    }
    /** 一个函数是不是「自己递归走 children」 */
    const checkFn = (name, body) => {
      let recursesOverChildren = false
      let callsSelf = false
      let iteratesChildren = false
      const visit = (n) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) {
          callsSelf = true
          // `walk(b.children)` —— 直接把 children 递归下去（造树的那支不算）
          if (!isConstruction(n) && n.arguments.some((a) => /\.children\b/.test(a.getText(sf)))) {
            recursesOverChildren = true
          }
        }
        // `for (const c of b.children) walk(c)` —— children 出现在循环上
        if (ts.isForOfStatement(n) && /\.children\b/.test(n.expression.getText(sf))) iteratesChildren = true
        ts.forEachChild(n, visit)
      }
      visit(body)
      if (!recursesOverChildren && !(iteratesChildren && callsSelf)) return
      const line = sf.getLineAndCharacterOfPosition(body.getStart(sf)).line + 1
      hits.push(`${r}:${line}  \`${name}\` 自己递归走 \`children\``)
    }
    const top = (n) => {
      if (ts.isFunctionDeclaration(n) && n.name && n.body) checkFn(n.name.text, n.body)
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer &&
        (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
      ) {
        checkFn(n.name.text, n.initializer.body)
      }
      ts.forEachChild(n, top)
    }
    top(sf)
  }
  add({
    id: 22,
    title: '块树遍历只有一个入口（禁自写递归）',
    method:
      'AST 扫 src/**/*.ts 的函数（声明与 `const f = () => …`），命中条件是「自己递归走 children」：' +
      '① 自调用 `f(… .children …)`，或 ② `for (const x of ….children)` 且同函数里调用了自己',
    scope: `src/**/*.ts（${srcFiles.length} 个文件）`,
    whitelist:
      '`src/core/model/walk.ts`（唯一入口 `walkForest`）· `src/core/markdown/decode.ts`（行内 token 树不是块树）· DOM 遍历（走 `childNodes`，不是块树）· `cloneSubtree` 的 `cp`（那是**造树**不是**走树**，且用的是 `.map` 不是循环）',
    hits: hits.length,
    detail: hits,
    note: '为什么必须机检：多写一处递归**不会报错**，只会让「哪些块算活着」多一份答案；分歧那天没人知道，直到某处功能静默失效（日记流与索引对同一天给出两个答案就是这么来的）',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 23 · 块存储只有一个持有层（app/ui 不拿整库）             ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 块森林的持有者是 view/ 的编辑器与装配层（main.ts）。app/（命令）与 ui/（组件）
  // 只经注入的依赖面 / 读门面取数据——一旦它们直接 import 块存储，「换实现只改一个
  // 构造参数」就变成「重写每个调用方」。
  const FORBIDDEN = /core\/(model\/store|kb\/memory|kb\/index)\.ts$/
  const hits = []
  /** 真扫到的 app/ui 文件数（装配层分片另算）——scope 里报它，扫描面坏了才看得出来 */
  let scanned = 0
  for (const f of codeFiles) {
    const r = rel(f)
    if (!(r.startsWith('src/app/') || r.startsWith('src/ui/'))) continue
    // 装配层的分片（wiring）与 main.ts 同一角色：store 实例只在这里创建并注入
    if (r.startsWith('src/app/wiring/')) continue
    scanned++
    const { sf } = tsFile(f)
    for (const imp of importsOf(sf)) {
      if (FORBIDDEN.test(imp.spec)) hits.push(`${r}:${imp.line} import 了块存储：${imp.spec}`)
    }
  }
  add({
    id: 23,
    title: 'app／ui 不得 import 块存储（BlockStore／MemoryKb）——数据只经注入的依赖面与读门面',
    method: `静态扫 src/app/**、src/ui/** 的 import，禁 core/model/store.ts、core/kb/memory.ts、core/kb/index.ts`,
    scope: `src/app/** ＋ src/ui/**（真扫 ${scanned} 个文件的 import；装配层分片不计）`,
    whitelist: 'src/view/**（编辑器就是 store 的持有者）· src/main.ts ＋ src/app/wiring/**（renderer 装配层：store 实例只在这里创建并注入）· core 内部自用',
    hits: hits.length,
    detail: hits,
    note: '依赖接口里的整库口子由 [24] 看',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 24 · 依赖接口不注入整片森林（调用方写不出「遍历全库」）  ║
   ╚═══════════════════════════════════════════════════════ */

{
  // import 断言（[23]）拦不住「装配层把森林当能力注入」：app/ui 拿到 `blocks: () => Block[]`
  // 之后照样能扫全库、能直写树，P5 换懒加载实现时每个这样的调用方都得重写。
  // 读面只许经 `KbClient` 的窄方法（按 id／按名／按清单取数）；
  // 全库派生（成环检查、日记流天数这类）由装配层算好再注入答案。
  const INJECTED_FOREST = /blocks\??\s*:\s*(?:\(\)\s*=>|Readonly<\(\) =>)/
  const hits = []
  /** 真扫到的 app/ui 文件数——scope 里报它 */
  let scanned = 0
  for (const f of codeFiles) {
    const r = rel(f)
    if (!(r.startsWith('src/app/') || r.startsWith('src/ui/'))) continue
    scanned++
    const lines = readFileSync(f, 'utf8').split('\n')
    lines.forEach((line, i) => {
      if (INJECTED_FOREST.test(line)) hits.push(`${r}:${i + 1} 依赖接口注入了整片森林：${line.trim()}`)
    })
  }
  add({
    id: 24,
    title: 'app／ui 的依赖接口不得注入「整片森林」——读走 KbClient 窄方法，全库派生由装配层算好注入',
    method: '静态扫 src/app/**、src/ui/** 的 `blocks: () =>` 形态（把森林当能力注入的口子）',
    scope: `src/app/** ＋ src/ui/**（真扫 ${scanned} 个文件）`,
    whitelist: 'src/main.ts（装配层是森林的持有者，它**收窄后**再注入）· src/view/**（编辑器持 store）',
    hits: hits.length,
    detail: hits,
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 25 · 行内内容只有 run 序列一套（禁旧形状复活）           ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 来由：正文曾经是「一个字符串 ＋ 库级扁平锚点数组」，靠**占位符字符**让原子在字符串里
  // 占一格，再靠逐端粘性映射让锚点跟着文本走。那套形状的每个零件都自洽，所以它坏起来
  // 是**静默**的：删字顺手吃掉原子、插入点恰好落在端点时多吞一个字。
  // 换成 run 序列之后，那些零件全部没有存在的理由（原子是流节点、格式是 run 属性）。
  // ⇒ 一旦有人把它们写回来（哪怕是「先留着以防万一」），两套形状就会同时成立，
  //    而分歧只会在某次编辑之后显形。这条断言的作用是让「写回来」当场变红。
  const BANNED = [
    'ATOM_PLACEHOLDER',
    'writeBlockText',
    'setAnnotations',
    'normalizeMarks',
    'mapAtoms',
    'mapMarks',
    'syncAnchors',
    'ImageRun',
    'thumbUri',
  ]
  const hits = []
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const visit = (n) => {
      // 标识符与属性名都算：`mapAtoms(...)` 与 `x.mapAtoms` 是同一次复活
      if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) {
        const name = ts.isIdentifier(n) ? n.text : n.name.text
        if (BANNED.includes(name)) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${r}:${line} 旧行内形状的零件复活：\`${name}\``)
        }
      }
      // `t: 'image'` 是**另一种**复活方式：不需要标识符，写个字面量就成立了，
      // 而它会让形状校验把整份库判成 corrupt（比静默错更糟：打不开）。
      if (ts.isStringLiteral(n) && n.text === 'image' && isDiscriminantValue(n)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        hits.push(`${r}:${line} 旧 run 种类复活：\`t: 'image'\`（资产用 \`t: 'asset'\`）`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  add({
    id: 25,
    title: '行内内容只有 run 序列一套（禁旧形状的零件复活）',
    method:
      'AST 扫 src/**/*.ts 的标识符与属性名，命中即复活：' +
      BANNED.map((n) => `\`${n}\``).join('／') +
      '；另扫「`t:` 的值是 `\'image\'`」这种形状复活（注释不进 AST ⇒ 讲「为什么不用它」不算命中）',
    scope: `src/**/*.ts（${srcFiles.length} 个文件）`,
    whitelist: '无——这些名字对应的机制已被 run 序列与资产对象取代，没有正当用途',
    hits: hits.length,
    detail: hits,
    note: '为什么必须机检：旧形状自带一套自洽的解释（原子在字符串里占一格、锚点靠粘性映射跟随、图片带一份内联 state），写回来时类型与单测都不会喊，只有真编辑几轮之后才会显形',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 26 · 资产库：indexedDB 与对象 URL 各自只有一个产地        ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 两条不可逆/易漏的口径：
   *
   * ① **`indexedDB` 只许出现在一个适配器文件里**。与 `localStorage` 同一条理由：
   *    散出去之后「换存储只改一处」就变成重写每个调用方；而且 IDB 的库名是**不可逆契约**
   *    （换名＝已有资产静默消失），必须只有一处能碰它。
   * ② **`URL.createObjectURL` 只许从一个薄产地出生**。每次渲染都建一个 URL 会一直泄漏
   *    （浏览器不回收，直到文档卸载），而泄漏不报错、只是越来越占内存。
   *    收口到 `core/infra/blob-url.ts` 之后，资产缓存与 EPUB 临时资源都走同一处，
   *    谁建谁还的责任留在各自生命周期里，视图层不再有机会顺手建一个不回收的地址。
   *
   * 为什么是 hard：两条都不是风格问题——一条是数据静默消失，一条是慢性泄漏。
   */
  const IDB_ADAPTER = 'src/core/storage/asset-idb.ts'
  /**
   * 对象 URL 的产地是那层薄封装（EPUB 适配器接进来后从适配器自己移到公共产地）。
   *
   * 上一版它在 `view/asset-views.ts`，再前一版收在资产适配器自己：
   * 「渲染层拿到字节就自己建 URL」会漏 revoke，而「谁建谁还」散在两处也守不住。
   * 现在资产缓存与 EPUB 资源都经 `blob-url.ts`，归还责任仍归各自的生命周期。
   */
  const URL_HOME = 'src/core/infra/blob-url.ts'
  const idbHits = []
  const urlHits = []
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (ts.isIdentifier(n) && n.text === 'indexedDB' && r !== IDB_ADAPTER) {
        const isPropName = ts.isPropertyAccessExpression(n.parent) && n.parent.name === n
        if (!isPropName) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          idbHits.push(`${r}:${line} 适配器之外直接碰 indexedDB`)
        }
      }
      if (
        ts.isPropertyAccessExpression(n) &&
        n.name.text === 'createObjectURL' &&
        r !== URL_HOME
      ) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        urlHits.push(`${r}:${line} 对象 URL 在唯一产地之外创建（会漏 revoke）`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  add({
    id: 26,
    title: '资产库：`indexedDB` 只在一个适配器里；`URL.createObjectURL` 只在唯一产地',
    method: 'AST 扫 src/**/*.ts 的 `indexedDB` 标识符与 `.createObjectURL` 属性访问',
    scope: `src/**/*.ts（${srcFiles.length} 个文件；资产适配器 ${IDB_ADAPTER}、URL 产地 ${URL_HOME} 豁免）`,
    whitelist: `${IDB_ADAPTER}（唯一资产实现）· ${URL_HOME}（对象 URL 唯一创建处；回收责任仍归调用方的生命周期）`,
    hits: idbHits.length + urlHits.length,
    detail: [...idbHits, ...urlHits],
    note: '库名 `qua.assets` 是新的不可逆契约（换名＝资产静默消失），与 `qua.workspace` 同级；对象 URL 的产地收在薄封装里，调用方仍须自己归还',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 额外 · 主题双轨静态面                       ║
   ╚═══════════════════════════════════════════════════════ */

{
  // ⚠️ 主题逻辑已从 main.ts 抽到 `src/theme.ts`：断言按**整个 src** 找，不绑死在某个文件上
  const srcText = codeFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
  const html = existsSync(INDEX_HTML) ? readFileSync(INDEX_HTML, 'utf8') : ''
  const checks = [
    ['src 里有 prefers-color-scheme', /prefers-color-scheme/.test(srcText)],
    ['src 里有 matchMedia 监听', /matchMedia\([^)]*prefers-color-scheme/.test(srcText)],
    ['index.html 有首屏 color-scheme 兜底', /color-scheme/.test(html)],
    ['不做 JS 切类（没有按主题 toggle class）', !/classList\.(add|remove|toggle)\(\s*['"](dark|light|theme)['"]/.test(srcText)],
  ]
  const bad = checks.filter(([, ok]) => !ok).map(([n]) => n)
  add({
    id: '3+',
    title: '主题三档＝CSS 自定义属性 ＋ color-scheme 双轨（prefers-color-scheme ＋ data-theme），不做 JS 切类，首屏有兜底',
    method: '静态查 src/main.ts 是否有 prefers-color-scheme 的 matchMedia 监听、index.html 是否有 color-scheme 首屏兜底、JS 是否按主题切 class',
    scope: `src/main.ts · index.html · src/styles.css（${checks.length} 项逐条查：自定义属性、color-scheme 双轨、首屏兜底）`,
    whitelist: '无',
    hits: bad.length,
    detail: bad.map((n) => `缺：${n}`),
    note: '「跟随系统真的变色」是渲染行为，静态查不了 ⇒ 由 checks/smoke.mjs T11 用 Playwright emulateMedia(colorScheme) 真跑',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 18 · 命令 handler 不得碰 DOM（命令不知道 UI）  ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 来由：曾经有个「页重命名」的 handler 里直接 `document.getElementById('page-title')`
  // ——命令面是机器接口（HTTP／MCP／CLI 都会走到它），碰 DOM 会让这些传输在非渲染环境里直接炸。
  // 判据：`COMMANDS` 的 handler 只许经 `app.*` 改状态；DOM 焦点/选区归装配层（`src/main.ts`）。
  //
  // 2026-10-23：handlers 拆到 `src/app/handlers/*.ts` 后，旧的「只扫 handlers.ts」会数到 0
  // 却仍然报过 —— 断言空转比红更危险。现在扫合并面 + 各域文件（排除 shared.ts 的小工具）。
  const files = [
    join(ROOT, 'src/app/handlers.ts'),
    ...walk(join(ROOT, 'src/app/handlers'), ['.ts']).filter((p) => !p.endsWith('/shared.ts')),
  ]
  const hits = []
  const has = new Map()
  for (const file of files) {
    const { sf } = tsFile(file)
    const path = rel(file)
    for (const b of sf.statements) {
      // 形如 `'core.x/y': (a, app) => {...}` 的对象字面量属性
      if (!ts.isVariableStatement(b)) continue
      for (const d of b.declarationList.declarations) {
        if (!d.initializer || !ts.isObjectLiteralExpression(d.initializer)) continue
        for (const p of d.initializer.properties) {
          if (!ts.isPropertyAssignment(p) || !ts.isStringLiteral(p.name)) continue
          const name = p.name.text
          if (!name.includes('/')) continue // 只挑 `core.*/*` 形状的 handler（跳过 tooltip 之类的杂项）
          has.set(name, true)
          const walkNode = (n) => {
            if (ts.isIdentifier(n) && (n.text === 'document' || n.text === 'window')) {
              const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
              hits.push(`${path}:${line} \`${name}\` 的 handler 用了 \`${n.text}\``)
              return
            }
            ts.forEachChild(n, walkNode)
          }
          walkNode(p.initializer)
        }
      }
    }
  }
  add({
    id: 18,
    title: '命令 handler 不得碰 DOM（`document` / `window`）',
    method:
      'AST 定位 `src/app/handlers.ts` ＋ `src/app/handlers/*.ts`（排除 `shared.ts`）里形如 `\'core.*/x\': (args, app) => …` 的属性，遍历其函数体查 `document` / `window` 标识符（注释与字符串不计）',
    scope: `src/app/handlers.ts ＋ src/app/handlers/*.ts（${has.size} 个 handler）`,
    whitelist: '无 —— 焦点/选区/滚动一律走 `App` 门面（例：`app.focusTitle()`）',
    hits: hits.length,
    detail: hits,
    note: '只查这两个全局：`navigator`/`localStorage` 在原型里偶尔有正当用途，先不拦；内核到位后升级成「handler 只能调 app.*」',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 额外 · 块形状：四个内容槽                               ║
   ╚═══════════════════════════════════════════════════════ */

{
  // 父子关系只能有一份。`parent`／`left` 一旦进了 `Block`，就与 `children` 并列成第二份真相：
  // 移动／复制／撤销／软删每处都要维护，漏一处就静默分叉；取路径改走派生索引 `Index.parentOf`。
  // 白名单 ＝ 四个内容槽 ＋ 两个必填时间戳（创建／改动时刻，不可能缺席）＋ 按需物化的 `annos`
  // ＋ **`ord`**（同一层的顺序键：它是值、不是父指针；`children` 是它的物化序）。
  // 加任何新字段都要先改这里 —— 那正是本条存在的意义：让「顺手加个字段」变成一次显式动作。
  const MODEL = join(ROOT, 'src/core/model/model.ts')
  const ALLOWED = new Set(['id', 'content', 'children', 'created', 'modified', 'annos', 'props', 'ord'])
  const hits = []
  let seen = 0
  if (!existsSync(MODEL)) hits.push('src/core/model/model.ts 不存在（本条断言的锚点丢了）')
  else {
    const { sf } = tsFile(MODEL)
    for (const st of sf.statements) {
      if (!ts.isInterfaceDeclaration(st) || st.name.text !== 'Block') continue
      for (const m of st.members) {
        if (m.name === undefined) continue
        const name = m.name.getText(sf)
        seen++
        if (!ALLOWED.has(name)) {
          const line = sf.getLineAndCharacterOfPosition(m.getStart(sf)).line + 1
          hits.push(`src/core/model/model.ts:${line} \`Block.${name}\` 不在白名单 —— 父/序/正文只能是派生的第二份答案`)
        }
      }
    }
  }
  add({
    id: 27,
    title: '块只有四个内容槽＋顺序键：`Block` 不得长出 `parent` / `left` / `text` 这类第二份真相',
    method:
      'AST 定位 `src/core/model/model.ts` 的 `interface Block`，逐个成员名对白名单（`id`/`content`/`children`/`created`/`modified`/`annos`/`props`/`ord`）',
    scope: `src/core/model/model.ts（${seen} 个成员）`,
    whitelist: 'id / content / children / created / modified / annos / props / ord —— 加字段＝改这条白名单的一次显式动作',
    hits: hits.length,
    detail: hits,
    note: '父子关系只有 `children` 一份，取路径走派生索引 `Index.parentOf`；`ord` 是同一层的顺序值（不是父指针），`children` 是它的物化序；`parent`／`left`／`text` 仍禁止',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 32 · 拥有者模型：被删掉的旧形状不得复活                    ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * **一次破坏性重构之后，旧形状最容易以三种方式回来**，而这三种都不报错：
   *   ① 有人「顺手加个缓存」把冻结结果又写回块上（`_queryResult`）——
   *      于是「刷新」开始进撤销栈，而同一个查询在不同设备上结果能不一样；
   *   ② 有人为了「日记也挂一栏」再造一个隐藏配置块（`journalMountsId`）——
   *      那个块不可寻址、不进回收站，删了没有入口、备份里却多一块；
   *   ③ 有人拿数组下标当 tab 的键（`user:<index>`）——摘掉第一栏之后，
   *      激活项与冻结缓存全体漂到别一栏上。
   *
   * 判据走 AST（注释不算命中）：`_queryResult` / `journalMountsId` 是**字符串与标识符**，
   * 而讲「为什么不用它」的注释必须留得住（被推翻的想法要留痕）。
   */
  const hits = []
  const scan = (files) => {
    for (const f of files) {
      const r = rel(f)
      const { sf } = tsFile(f)
      const visit = (n) => {
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)) {
          if (n.text === '_queryResult' || n.text.startsWith('user:')) {
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
            hits.push(`${r}:${line} 旧形状 \`${n.text.slice(0, 24)}\``)
          }
        }
        if (ts.isIdentifier(n) && (n.text === 'QUERY_RESULT_PROP' || n.text === 'journalMountsId')) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${r}:${line} 旧符号 \`${n.text}\``)
        }
        // `spec.todo`：顶层 todo 与 `where:{todo}` 是同一件事的第二份表示
        if (ts.isPropertyAccessExpression(n) && n.name.text === 'todo' && ts.isIdentifier(n.expression) && n.expression.text === 'spec') {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${r}:${line} \`spec.todo\`（三态只由 where:{todo} 表达）`)
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
  }
  scan([...srcFiles, ...walk(join(ROOT, 'tests'), ['.ts']), ...walk(join(ROOT, 'checks'), ['.mjs'])])
  add({
    id: 32,
    title: '拥有者模型：`_queryResult` / `journalMountsId` / `user:<index>` / `spec.todo` 都不得复活',
    method:
      'AST 扫 src/**/*.ts ＋ tests/**/*.ts ＋ checks/**/*.mjs 的字符串字面量（`_queryResult`／`user:` 前缀）、标识符（`QUERY_RESULT_PROP`／`journalMountsId`）、属性访问（`spec.todo`）',
    scope: `src ＋ tests ＋ checks（${srcFiles.length} 个源文件 ＋ 测试与冒烟）`,
    whitelist: '无 —— 结果按表面实例冻结、日记的栏住设备状态、tab 的键是稳定 id',
    hits: hits.length,
    detail: hits,
    note: '注释不在 AST 里 ⇒ 讲「为什么删掉它」的记录不会被这条拦住',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 33 · 视图配置的写路径唯一                                  ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 「配置住哪」必须只有一个答案。
   *
   * 允许碰 `_views`／`_activeView`／`_mounts` 的只有三处：
   *   · `core/views/view-owner.ts`（拥有者/绑定的纯函数）；
   *   · `core/views/mount.ts`（栏的编解码）；
   *   · `app/wiring/owners.ts`（唯一实现：一笔事务或一次设备保存）。
   * 其余地方（命令、UI、装配）都经 `ViewOwnerStore`。
   *
   * 为什么是 hard：第二处写路径不会「明显坏掉」——它会在读到 `_mounts` 是
   * 日记宿主（设备状态）时静默写一个不存在的块，或者把 `_views` 写到 target 以外的块上。
   */
  const ALLOW = new Set(['src/core/views/view-owner.ts', 'src/core/views/mount.ts', 'src/app/wiring/owners.ts', 'src/core/model/model.ts', 'src/core/views/view.ts'])
  const PROPS = new Set(['_views', '_activeView', '_mounts'])
  const hits = []
  for (const f of srcFiles) {
    const r = rel(f)
    if (ALLOW.has(r)) continue
    const { sf } = tsFile(f)
    const visit = (n) => {
      // `x.props._views` 形状：属性访问链里出现被保护的键
      if (ts.isPropertyAccessExpression(n) && PROPS.has(n.name.text)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        hits.push(`${r}:${line} 直接碰 \`${n.name.text}\` —— 走 ViewOwnerStore`)
      }
      // `props['_mounts']` 形状
      if (ts.isElementAccessExpression(n) && n.argumentExpression && ts.isStringLiteral(n.argumentExpression) && PROPS.has(n.argumentExpression.text)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        hits.push(`${r}:${line} 直接碰 \`${n.argumentExpression.text}\` —— 走 ViewOwnerStore`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  add({
    id: 33,
    title: '视图配置的写路径唯一（`_views` / `_activeView` / `_mounts` 只经 ViewOwnerStore）',
    method: 'AST 扫 src/**/*.ts 的属性访问与元素访问，命中被保护的三个键就记账（白名单按文件）',
    scope: `src/**/*.ts（${srcFiles.length} 个文件）`,
    whitelist: [...ALLOW].join(' · '),
    hits: hits.length,
    detail: hits,
    note: '「配置住哪」有两个答案时不会报错：改一处、另一处不动，用户看到的是「点了没生效」',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 34 · 源 × kind 的兼容表只有一份                            ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 哪些 kind 能落在哪种源上，只在 `core/views/view.ts` 的 `STORED_KINDS_BY_SOURCE` 里有一份。
   *
   * 渲染器各写一份分支的下场是「命令能写、读回来被丢掉」——也就是**点了没生效**，
   * 而它看起来只是「这个视图不支持」。判据：`STORED_KINDS_BY_SOURCE` 这个声明只许出现一次。
   */
  const hits = []
  let decls = 0
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (ts.isVariableDeclaration(n) && n.name.getText(sf) === 'STORED_KINDS_BY_SOURCE') {
        decls++
        if (r !== 'src/core/views/view.ts') {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${r}:${line} 第二份兼容表`)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  if (decls === 0) hits.push('src/core/views/view.ts 里找不到 `STORED_KINDS_BY_SOURCE`（本条断言的锚点丢了）')
  add({
    id: 34,
    title: '源 × kind 的兼容表只有一份（`STORED_KINDS_BY_SOURCE`）',
    method: 'AST 数 `STORED_KINDS_BY_SOURCE` 的变量声明，且只许在 `src/core/views/view.ts`',
    scope: `src/**/*.ts（${srcFiles.length} 个文件；找到 ${decls} 处声明）`,
    whitelist: 'src/core/views/view.ts（唯一一份）',
    hits: hits.length,
    detail: hits,
    note: 'UI 的「能切哪几种」读同一张表：分两处写会得到「菜单里有、切过去空屏」',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 35 · 页的「字段声明」入口不存在                            ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 页曾经能声明 `_fieldDefs`，但那一格**没有任何消费方**（子块不会因此获得那些字段）。
   * v29 起：页不画那一段，`declareField(page)` 返回 false。
   *
   * 判据（两条，都是「这一格还能不能写」的直接体现）：
   *   · `ui/properties.ts` 不再用页版本的标题（`ui.props.pageFieldsTitle`）；
   *   · `core/props/props.ts` 的 `declareField` 里不再出现 `'page'` 这个列表值。
   */
  const hits = []
  /** 真存在的锚点文件数——scope 里报它；文件被搬走时这个数会掉，断言才不会假装在跑 */
  let probed = 0
  for (const [file, needle] of [
    ['src/ui/block-ui/properties.ts', 'ui.props.pageFieldsTitle'],
    ['src/core/props/props.ts', 'page'],
  ]) {
    const f = join(ROOT, file)
    if (!existsSync(f)) {
      hits.push(`${file} 不存在（本条断言的锚点丢了）`)
      continue
    }
    probed++
    const { sf, src } = tsFile(f)
    const at = src.indexOf(needle)
    if (at < 0) continue
    if (file.endsWith('props.ts')) {
      // 只关心 `declareField` 函数体：别处（注释/其它函数）提 page 是正当的
      const fn = src.indexOf('export function declareField')
      const end = src.indexOf('\n}', fn)
      if (fn >= 0 && at > fn && at < end) {
        const line = sf.getLineAndCharacterOfPosition(at).line + 1
        hits.push(`${file}:${line} \`declareField\` 里还有页分支`)
      }
      continue
    }
    const line = sf.getLineAndCharacterOfPosition(at).line + 1
    hits.push(`${file}:${line} 还在渲染页的字段声明段`)
  }
  add({
    id: 35,
    title: '页的「字段声明」入口不存在（能写没人读的值不许留着）',
    method: '文本查 `ui/properties.ts` 的页版标题、`core/props/props.ts` 的 `declareField` 里是否还有 page 分支',
    scope: `src/ui/block-ui/properties.ts ＋ src/core/props/props.ts（锚点文件真存在 ${probed}／2）`,
    whitelist: '无 —— 页的子块不会继承声明，所以那一格不该可写',
    hits: hits.length,
    detail: hits,
    note: '继承是另一个设计（要先定「页的子块」与「标签的成员」谁说了算）；在那之前这一格不可写',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 36 · 系统键登记表：`SystemPropId` 与判据表一一对应          ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * **系统键总清单没有第二份答案**：`model.ts` 的 `SystemPropId` 联合与
   * `core/props/system-props.ts` 的 `SYSTEM_PROP_CHECKS` 必须是同一个集合。
   * 这张表是「键 → 常量 → 判据」的唯一入口——漏登记的键会掉进 `BlockProperty`
   * 行还能跑（更难发现），漏判据的键在收端等于不设防。
   *
   * 判据走 AST（注释不算命中）：联合成员收字符串字面量与 `typeof X_PROP`
   * （后者在 core 全域解析常量的字符串初值）；登记表的键收字面量与计算键
   * （计算键用同一张常量表解析）。两侧都对这份白名单——加键＝改这里的一次显式动作，
   * 与 [27] 的四槽白名单同一性质。
   */
  const MODEL = join(ROOT, 'src/core/model/model.ts')
  const REGISTRY = join(ROOT, 'src/core/props/system-props.ts')
  const EXPECTED = new Set([
    '_type', '_lang', '_callout', '_calloutTypes', '_cards', '_reviews', '_masks', '_quiz', '_asks', '_docTree', '_code', '_math', '_remote', '_poster', '_asset', '_ref', '_w', '_align', '_icon', '_color', '_date', '_aliases', '_lists', '_display', '_query', '_views', '_activeView', '_defaultFilter', '_defaultDisplayProps', '_defaultShowPaths', '_defaultGroup',
    '_look', '_kind', '_format', '_rollup', '_formula', '_target', '_targetProp', '_unit', '_fieldDefs', '_fieldHidden', '_exclusiveTo', '_choices', '_use', '_cardinality', '_ownProps', '_uiPosition', '_default', '_html', '_htmlH',
    '_belongsTo', '_tags', '_mounts', '_conflicts', '_deletedAt', '_childProps', '_refDisplayFollow', '_refDisplayInherit', '_annotates', '_cite', '_refTags', '_refView', '_refDomain', '_representative', '_automation',
    '_style', '_start', '_docMode', '_fill', '_dye', '_cover',
  ])
  const hits = []
  const unionKeys = new Set()
  const registryKeys = new Set()
  if (!existsSync(MODEL) || !existsSync(REGISTRY)) {
    hits.push('锚点文件丢了：`src/core/model/model.ts` 或 `src/core/props/system-props.ts` 不存在')
  } else {
    // 常量名 → 字符串初值：core 全域的 `export const X_PROP = '_x'`（登记表的计算键跨模块取值）
    const consts = new Map()
    for (const f of srcFiles) {
      if (!f.endsWith('.ts')) continue
      const body = readFileSync(f, 'utf8')
      for (const m of body.matchAll(/export const (\w+_PROP)\s*=\s*'(_\w+)'/g)) consts.set(m[1], m[2])
    }

    const { sf } = tsFile(MODEL)
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer || !ts.isStringLiteral(d.initializer)) continue
        consts.set(d.name.text, d.initializer.text)
      }
    }
    for (const st of sf.statements) {
      if (!ts.isTypeAliasDeclaration(st) || st.name.text !== 'SystemPropId') continue
      if (!ts.isUnionTypeNode(st.type)) {
        hits.push('`SystemPropId` 不再是联合类型——本条断言的解析前提没了')
        break
      }
      for (const m of st.type.types) {
        if (ts.isLiteralTypeNode(m) && ts.isStringLiteral(m.literal)) {
          unionKeys.add(m.literal.text)
        } else if (ts.isTypeQueryNode(m) && ts.isIdentifier(m.exprName)) {
          // `typeof X_PROP` 在类型位是 TypeQuery，不是 TypeReference
          const name = m.exprName.getText(sf)
          const v = consts.get(name)
          if (v === undefined) hits.push(`\`SystemPropId\` 的 \`typeof ${name}\` 解析不到字符串初值`)
          else unionKeys.add(v)
        } else {
          hits.push(`\`SystemPropId\` 出现解析不了的成员形状：\`${m.getText(sf)}\``)
        }
      }
    }

    const { sf: rsf } = tsFile(REGISTRY)
    for (const st of rsf.statements) {
      if (!ts.isVariableStatement(st)) continue
      const decl = st.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === 'SYSTEM_PROP_CHECKS')
      if (!decl?.initializer || !ts.isObjectLiteralExpression(decl.initializer)) continue
      for (const p of decl.initializer.properties) {
        if (!ts.isPropertyAssignment(p)) continue
        if (ts.isStringLiteral(p.name)) {
          registryKeys.add(p.name.text)
        } else if (ts.isIdentifier(p.name)) {
          // `_type`／`_date` 这类键名本身就是合法标识符，解析成 Identifier 而不是字符串字面量
          registryKeys.add(p.name.text)
        } else if (ts.isComputedPropertyName(p.name) && ts.isIdentifier(p.name.expression)) {
          const v = consts.get(p.name.expression.text)
          if (v === undefined) hits.push(`登记表的计算键 \`${p.name.expression.text}\` 解析不到字符串初值`)
          else registryKeys.add(v)
        } else {
          hits.push(`登记表出现解析不了的键形状：\`${p.name.getText(rsf)}\``)
        }
      }
    }

    for (const k of unionKeys) if (!EXPECTED.has(k)) hits.push(`\`SystemPropId\` 多出未登记的键 \`${k}\` —— 加键要先过 system-props.ts 与本条白名单`)
    for (const k of EXPECTED) if (!unionKeys.has(k)) hits.push(`\`SystemPropId\` 少了登记的键 \`${k}\``)
    for (const k of registryKeys) if (!EXPECTED.has(k)) hits.push(`登记表多出未登记的键 \`${k}\``)
    for (const k of EXPECTED) if (!registryKeys.has(k)) hits.push(`登记表少了键 \`${k}\`（收端对它不设防）`)
  }
  add({
    id: 36,
    title: '系统键登记表：`SystemPropId` 与 `SYSTEM_PROP_CHECKS` 一一对应，键只有这一份清单',
    method:
      'AST 提取 `model.ts` 的 `SystemPropId` 联合（`typeof X` 经 core 全域常量表解析）与 `system-props.ts` 登记表的对象键，对同一份白名单双向比对',
    scope: `src/core/model/model.ts（${unionKeys.size} 个成员） · src/core/props/system-props.ts（${registryKeys.size} 格）`,
    whitelist: `${[...EXPECTED].sort().join(' / ')} —— 加键＝改这份白名单的一次显式动作`,
    hits: hits.length,
    detail: hits,
    note: '判据本体在各领域模块；登记表是「键 → 判据」的唯一入口，收端与落盘闸都吃它——漏登记的键在收端等于不设防',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 37 · 搜索面右列的唯一拥有者：`preview-pane.ts`              ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * **预览的整组状态只有一份拥有者**。
   *
   * 搜索面分「左列只读结果行 / 右列可编辑预览」之后，右列那一台编辑器
   * （懒建、跨选中复用、折叠表、命中高亮、关面时先 flush 再拆）整组住在
   * `src/ui/search/preview-pane.ts`。若同一目录别的文件又 `new EditableBlock`，
   * 就会长出第二份同样的状态机：两份折叠表、谁先 flush 各说一套，
   * 而两套在空态/单条结果这些分支上只会在某些时机分叉（平时都像对的）。
   */
  const OWNER = 'src/ui/search/preview-pane.ts'
  const hits = []
  for (const f of srcFiles) {
    const relPath = rel(f)
    if (!relPath.startsWith('src/ui/search/') || !relPath.endsWith('.ts')) continue
    if (relPath === OWNER) continue
    if (/new\s+EditableBlock\s*\(/.test(readFileSync(f, 'utf8'))) {
      hits.push(`${relPath} 自己造了 EditableBlock —— 右列的预览只由 ${OWNER} 拥有`)
    }
  }
  add({
    id: 37,
    title: '搜索面的预览只有一台编辑器：`ui/search/` 下 `new EditableBlock` 只许出现在 `preview-pane.ts`',
    method:
      '正则扫 `src/ui/search/**/*.ts` 的构造点（`new EditableBlock(`），除拥有者外一处都不许有',
    scope: `src/ui/search/**/*.ts（拥有者 ${OWNER}）`,
    whitelist: '只有 `preview-pane.ts` 一个文件 —— 第二个构造点＝第二份状态机，不是「顺手多建一个」',
    hits: hits.length,
    detail: hits,
    note: '别的目录（正文 / 挂载区 / 查询结果 / 侧槽窗口）照旧各自建自己那台，本条只收搜索面这一组',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 38 · 图标引用只许指向 vendor 表里已有的名字              ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * **`lucide:<name>` 的 name 必须能在 `view/icon-catalog.ts` 的 `ICON_PATHS` 查到。**
   *
   * 查不到的引用运行时会降级成问号占位（不静默消失），但界面上一排问号＝静默劣化：
   * 搜索卡、视图菜单整批出现过「代码里写了 `lucide:search`、表里没有 search」的事故。
   * ⇒ 静态对账：源码里所有 `lucide:…` 字面量 ∪ `createIcon('…')` 调用点，
   *   都必须落在 vendor 表的键集合里。表是生成的全量 catalog（脚本读 vendor 生成、随源码提交），
   *   所以这条拦的是**引用拼错**（typo），不再是「表里还没有这个名字」。
   */
  const iconsSrc = readFileSync(join(ROOT, 'src/view/icon-catalog.ts'), 'utf8')
  const tableKeys = new Set([...iconsSrc.matchAll(/^\s*"([a-z0-9-]+)":/gm)].map((m) => m[1]))
  const hits = []
  for (const f of srcFiles) {
    if (rel(f) === 'src/view/icons.ts') continue
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/lucide:([a-z0-9-]+)/g)) {
      if (!tableKeys.has(m[1])) hits.push(`${rel(f)}  lucide:${m[1]} 不在 vendor 表`)
    }
    for (const m of src.matchAll(/createIcon\(\s*['"]([a-z0-9-]+)['"]/g)) {
      if (!tableKeys.has(m[1])) hits.push(`${rel(f)}  createIcon('${m[1]}') 不在 vendor 表`)
    }
  }
  add({
    id: 38,
    title: '图标引用对账：源码里的每个 `lucide:<name>` 与 `createIcon(<name>)` 都能在 `ICON_PATHS` 查到',
    method: '正则收源码里的图标引用字面量，与 `src/view/icon-catalog.ts` 的表键做集合差',
    scope: `src/**/*.ts（vendor 表 ${tableKeys.size} 个键）`,
    whitelist: '`icon-catalog.ts` 自身；未知名字的运行时降级（问号占位）保留——本条拦的是引用拼错',
    hits: hits.length,
    detail: hits,
    note: '查不到的引用会显示成问号占位（不静默消失），但一排问号＝静默劣化；全量 catalog 下这条拦的是 typo，不是范围',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 39 · 内容写入只许走唯一入口（anno 映射的维护点）          ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * `anno.range` 的维护点住在 `writeBlockContent`（全仓唯一内容写入口）。
   * 绕过它写 `.content` ⇒ 那一处的区间锚悄悄漂了，且不报错。
   *
   * ⚠️ 三类恒等式**必须豁免**：op 重放（kb/diff.ts 三处）、事务回滚（kb/memory.ts）、
   *    op → 行编码（storage/db-rows.ts，写的是 values 对象不是 Block）。把重放也拦下来，
   *    会逼着给 replay 加一次映射，`replay == state` 当场破 —— 假约束比没有约束更糟。
   */
  const ALLOWED = new Set([
    'src/core/kb/diff.ts',
    'src/core/kb/memory.ts',
    'src/core/storage/db-rows.ts',
    'src/core/model/model.ts',
    // markdown-it 的 token.content（解析器内部 token），不是 Block 内容
    'src/core/markdown/decode.ts',
  ])
  const hits = []
  for (const f of codeFiles) {
    const r = rel(f)
    if (ALLOWED.has(r)) continue
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        n.left.name.text === 'content'
      ) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        hits.push(`${r}:${line}  ${n.getText(sf).replace(/\s+/g, ' ').slice(0, 90)}`)
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 39,
    title: '内容写入只许走 `writeBlockContent`（anno 区间映射的唯一维护点）',
    method: 'TypeScript AST 找 `.content = …` 赋值，按文件豁免重放／回滚／落盘编码三类恒等式与入口自身',
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件，排除白名单）`,
    whitelist: 'kb/diff.ts（op 重放是恒等式，再映射一次 replay==state 会破）· kb/memory.ts（回滚恢复改前快照，含 annos 一起回）· storage/db-rows.ts（op → 行的编码，写的是 values 不是 Block）· model/model.ts（入口自身）· markdown/decode.ts（markdown-it token.content，不是 Block）',
    hits: hits.length,
    detail: hits,
    note: '漏一处内容写入＝anno.range 悄悄漂了且不报错；Esc 取消写回与改选项名两处真绕过已收进唯一入口',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 40 · 命令调用面的参数键对账                              ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * **调用点写出的参数键必须与声明表对得上。**
   *
   * 两次真事故（属性定义把属性名按 `propId` 传、归属把子块按 `blockId` 传，而命令读
   * `label`／`childId`）同时满足：typecheck 全绿（两个 id 空间都是 `string`）、handler 早退、
   * 零写入零报错。契约一直写在 `decls.ts`（`args` 的键与 `required`），只是没人对账。
   *
   * 判据：源码里 `('core.x', { … })` 形态的调用（第一条实参是命令名字面量、第二条是对象字面量）——
   *   · 提供的键 ⊆ 声明的键：不认识的键＝调用方在用另一个 id 空间说话；
   *   · 声明的 `required` ⊆ 提供的键（有 `...spread` 时跳过这一半：推不出展开里有什么）。
   * `invokeGroup([{ name, args }])` 与持久化的自动化步骤不是这个形状——运行时由
   * `Registry.invoke` 的 required 闸兜底。动态载荷（第二条实参不是对象字面量）也归运行时。
   */
  const declFile = tsFile(join(ROOT, 'src/core/commands/decls.ts'))
  let commandsArr = null
  for (const st of declFile.sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === 'COMMANDS' && d.initializer && ts.isArrayLiteralExpression(d.initializer)) {
        commandsArr = d.initializer
      }
    }
  }
  const keyName = (p) => {
    const n = p.name
    return ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : undefined
  }
  const contractOf = (argsNode) => {
    const keys = new Set()
    let required = []
    let spread = false
    for (const p of argsNode.properties) {
      if (ts.isSpreadAssignment(p)) {
        spread = true
        continue
      }
      const k = keyName(p)
      if (k === undefined) {
        spread = true
        continue
      }
      if (k === 'required' && ts.isPropertyAssignment(p) && ts.isArrayLiteralExpression(p.initializer)) {
        required = p.initializer.elements.filter(ts.isStringLiteral).map((e) => e.text)
        continue
      }
      keys.add(k)
    }
    return { keys, required, spread }
  }
  const contracts = new Map()
  for (const el of commandsArr?.elements ?? []) {
    if (!ts.isObjectLiteralExpression(el)) continue
    const nameProp = el.properties.find(
      (p) => ts.isPropertyAssignment(p) && keyName(p) === 'name' && ts.isStringLiteral(p.initializer),
    )
    if (!nameProp) continue
    const argsProp = el.properties.find(
      (p) => ts.isPropertyAssignment(p) && keyName(p) === 'args' && ts.isObjectLiteralExpression(p.initializer),
    )
    contracts.set(
      nameProp.initializer.text,
      argsProp ? contractOf(argsProp.initializer) : { keys: new Set(), required: [], spread: false },
    )
  }

  const hits = []
  let checked = 0
  for (const f of srcFiles) {
    const r = rel(f)
    if (r === 'src/core/commands/decls.ts') continue
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (ts.isCallExpression(n) && n.arguments.length > 0) {
        // 只认**转发命令的调用点**：`invoke` / 面板薄包装 `run` / 属性写 `propWrite`。
        // 不按「首参是 core.* 字面量」一刀切——`startsWith('core.anno/toggle-')` 那种
        // 字符串判断会被误收（真踩过一次）。
        const callee = n.expression
        const calleeName = ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : ts.isIdentifier(callee)
            ? callee.text
            : ''
        const forwards = calleeName === 'invoke' || calleeName === 'propWrite' || calleeName === 'run'
        const first = n.arguments[0]
        const cmd =
          ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first) ? first.text : ''
        if (forwards && cmd.startsWith('core.')) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          const contract = contracts.get(cmd)
          const second = n.arguments[1]
          if (!contract) hits.push(`${r}:${line}  ${cmd} 不在声明表里`)
          else if (!second) {
            checked++
            if (contract.required.length > 0) {
              hits.push(`${r}:${line}  ${cmd} 缺少必需参数 ${contract.required.join(', ')}`)
            }
          } else if (ts.isObjectLiteralExpression(second)) {
            checked++
            const call = contractOf(second)
            for (const k of call.keys) {
              if (!contract.keys.has(k)) hits.push(`${r}:${line}  ${cmd} 传了未声明的参数 ${k}`)
            }
            if (!call.spread) {
              const miss = contract.required.filter((k) => !call.keys.has(k))
              if (miss.length > 0) hits.push(`${r}:${line}  ${cmd} 缺少必需参数 ${miss.join(', ')}`)
            }
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }

  add({
    id: 40,
    title: '命令调用的参数键与声明表对账：不多传未声明的键、不缺声明的必需键',
    method: 'TypeScript AST 读 `COMMANDS` 的 `args` 键与 `required`，再扫转发器（`invoke`／`run`／`propWrite`）里第一个实参是 `core.*` 字面量、第二个是对象字面量的调用',
    scope: `src/**/*.ts（命令名是字面量的调用 ${checked} 处；动态载荷与 \`invokeGroup\` 的数组步骤不在静态面）`,
    whitelist:
      '动态载荷（第二条实参不是对象字面量，含 `...spread` 里可能带的必需键）留给 `Registry.invoke` 的运行时闸；持久化的自动化步骤同理',
    hits: hits.length,
    detail: hits,
    note:
      '两次真事故（`propId` vs `label`、`blockId` vs `childId`）都是「键名对不上 ⇒ handler 静默早退」；契约在声明表里，这条只负责对账，不教新写法',
  })
}

{
  /**
   * 拖拽的 `dropEffect` 必须被载荷的 `effectAllowed` 允许（卡片与标签两种载荷）。
   *
   * 真事故两起同形：侧槽 tab 落点声明 `effect:'copy'` 而 `setDragCard` 只允许 `move`；
   * 行尾标签重排在 dragover 里设 `dropEffect='move'` 而 `setDragTag` 只许 `copy`。
   * 合成 `DragEvent` 探针照样绿，真鼠标拖拽却连 `drop` 都不触发（只有 dragend）——
   * Chrome 的 HTML5 DnD 协商：dropEffect 必须落在 effectAllowed 里。静默失败，零报错。
   * 判据是静态的：载荷的 effectAllowed 与落点的 effect（`bindDropTarget` 的声明、
   * 或同函数里对 `hasTagPayload` 守卫的 `dataTransfer.dropEffect =` 字面量赋值）都是字面量，
   * 两条一比就知道哪一处会被浏览器拒掉；`effect` 是函数的落点留给运行时。
   */
  const dnd = tsFile(join(ROOT, 'src/view/dnd.ts'))
  const allowedOf = (fnName) => {
    let allowed = null
    const findAllowed = (n) => {
      if (ts.isFunctionDeclaration(n) && n.name?.text === fnName) {
        const inside = (m) => {
          if (
            ts.isBinaryExpression(m) &&
            m.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(m.left) &&
            m.left.name.text === 'effectAllowed' &&
            isStrLike(m.right)
          ) allowed = m.right.text
          ts.forEachChild(m, inside)
        }
        ts.forEachChild(n, inside)
      }
      ts.forEachChild(n, findAllowed)
    }
    ts.forEachChild(dnd.sf, findAllowed)
    return allowed
  }
  const allowedByKind = { card: allowedOf('setDragCard'), tag: allowedOf('setDragTag') }

  const PERMITS = {
    all: ['none', 'copy', 'copyMove', 'link', 'linkMove', 'move'],
    copy: ['copy'], link: ['link'], move: ['move'], none: ['none'],
    copyMove: ['copy', 'move'], copyLink: ['copy', 'link'], linkMove: ['link', 'move'],
  }
  const hits = []
  let checked = 0
  const reconcile = (where, kind, effectText, setter) => {
    const allowed = allowedByKind[kind]
    if (allowed === null || allowed === undefined) hits.push(`${where}  读不到 ${setter} 的 effectAllowed（规则本身失效）`)
    else if (!(PERMITS[allowed] ?? []).includes(effectText))
      hits.push(`${where}  ${kind} 落点 effect=${effectText} 不在载荷 effectAllowed=${allowed} 里，真拖不会 drop`)
  }
  for (const f of srcFiles) {
    const { sf } = tsFile(f)
    const visit = (n) => {
      const second = n.arguments?.[1]
      if (ts.isCallExpression(n) && n.expression.getText(sf) === 'bindDropTarget' && second && ts.isObjectLiteralExpression(second)) {
        const prop = (k) => second.properties.find(
          (p) => ts.isPropertyAssignment(p) && p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === k,
        )
        const kind = prop('kind')
        const kindText = kind && isStrLike(kind.initializer) ? kind.initializer.text : 'block'
        if (kindText === 'card' || kindText === 'tag') {
          const effect = prop('effect')
          const effectText = effect ? (isStrLike(effect.initializer) ? effect.initializer.text : null) : 'move'
          // effect 是函数的落点：含义随悬停变，静态推不出，留给运行时协商
          if (effectText !== null) {
            checked++
            reconcile(`${rel(f)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`, kindText, effectText, kindText === 'card' ? 'setDragCard' : 'setDragTag')
          }
        }
      }
      // 手写 dragover（标签重排两面）：守护函数里出现 hasTagPayload 时，其中的 dropEffect 字面量赋值对 tag 载荷对账
      if (ts.isFunctionLike(n)) {
        let guarded = false
        let assigned = null
        const scan = (m) => {
          if (ts.isCallExpression(m) && m.expression.getText(sf) === 'hasTagPayload') guarded = true
          if (
            ts.isBinaryExpression(m) &&
            m.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(m.left) &&
            m.left.name.text === 'dropEffect' &&
            isStrLike(m.right)
          ) assigned = m.right.text
          ts.forEachChild(m, scan)
        }
        ts.forEachChild(n, scan)
        if (guarded && assigned !== null) {
          checked++
          reconcile(`${rel(f)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`, 'tag', assigned, 'setDragTag')
        }
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 41,
    title: '落点的 dropEffect 与载荷的 effectAllowed 对账（卡片＋标签；失配时真拖不 drop，合成事件照样绿）',
    method: 'TypeScript AST 读 `setDragCard`／`setDragTag` 里 `effectAllowed` 的字面量，再扫 `bindDropTarget` 的 `kind:\'card\'|\'tag\'` 落点与 `hasTagPayload` 守卫函数里的 `dropEffect` 字面量赋值，逐条比是否被允许',
    scope: `src/**/*.ts（落点 ${checked} 处；effect 是函数的落点不在静态面）`,
    whitelist: '`effect` 不是字面量（动态协商）与载荷 effectAllowed 不是字面量的落点不判；block/tab 载荷不判',
    hits: hits.length,
    detail: hits,
    note: '这是 HTML5 DnD 的协商契约，不是写法偏好：改载荷或改落点都应先过这里；`copyMove` 这类等价写法照样过',
  })
}

{
  /**
   * 指针 → 行的映射只许走 `row-hit.ts`。
   *
   * 这一族已经用三轮真机修复暴露过分叉：事件层按 DOM 扫一遍、块选区按模型扫一遍，
   * 属性块身体里的查询行与日记/定义标题各自长出特例。判据不是「某个函数名叫什么」，
   * 而是「有没有入口绕过统一解析、自己拿 `.blk[data-block-id]` 当行表」。
   */
  const files = [
    join(ROOT, 'src/view/editor/editor-events.ts'),
    join(ROOT, 'src/view/editor/block-selection.ts'),
  ]
  const hits = []
  for (const f of files) {
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'querySelectorAll'
      ) {
        const arg = n.arguments[0]
        const text = arg ? arg.getText(sf) : ''
        if (text.includes('.blk[data-block-id]')) {
          hits.push(`${rel(f)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  自己扫行表`)
        }
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 42,
    title: '指针→行映射只走 row-hit（事件层与块选区不再各自扫 `.blk[data-block-id]`）',
    method: 'TypeScript AST 扫 `editor-events.ts` / `block-selection.ts` 里 `querySelectorAll(".blk[data-block-id]")`',
    scope: `两个指针入口文件（${files.length} 个）；行元素本身的 closest/身份查找不在静态面（那是在问「点到了谁」，不是按 y 找行）`,
    whitelist:
      '`row-hit.ts` 自己——它是「按 y 找行」的唯一实现处。另有 `querySelector(...)` 单点查找与 `.closest(...)` 身份查找不算命中：那些问的是「点到了谁」，不是「按坐标找行」',
    hits: hits.length,
    detail: hits,
    note:
      '同一族已修三次（属性块身体缝隙、日记/定义标题、末行越界）。row-hit 统一模型行与最近行；再加特例时先改它，不要改这两个文件',
  })
}

{
  /**
   * **TS 里写 z-index 同样只能走 `--ui-z-*`**（`[28]` 只扫 CSS，这是它漏掉的那半边）。
   *
   * 来由是真事故：浮面栈把 `style.zIndex` 写成 `String(1000 + n)`，越过全部语义层级；
   * 从浮面里开出的菜单、确认框、说明、提示条全被它盖住——菜单「看得到点不到」，
   * 确认框被盖住等于那道闸没了。`[28]` 当时是绿的，因为它只读 `.css`：**层叠逃逸到
   * TS 就是它的盲区**，而失败形态同样是静默被盖住、没有报错。
   *
   * 判据不是「不许碰 zIndex」——浮面栈按位次排是正当需求，正确写法是从 token 读起点
   * （`getComputedStyle(...).getPropertyValue('--ui-z-*')`）再叠位次。所以这里只拦
   * **数字字面量**：`zIndex = 1000`、`zIndex = String(70 + n)`、`style.setProperty('z-index', '70')`、
   * 以及 `cssText` 里写 `z-index: <数字>`。读 token 的写法一个都不命中。
   */
  const hits = []
  /** 一个表达式里有没有「直接出现的层级数字」（不是读 token 得来的） */
  const hasBareLevel = (n) => {
    if (!n) return false
    let bad = false
    const visit = (x) => {
      if (bad) return
      // 数字字面量／纯数字串 ⇒ 裸层级；读 token 得来的是变量，不会是字面量
      if (ts.isNumericLiteral(x) || (ts.isStringLiteral(x) && /^\s*\d+\s*$/.test(x.text))) {
        bad = true
        return
      }
      ts.forEachChild(x, visit)
    }
    visit(n)
    return bad
  }
  for (const f of codeFiles) {
    const { sf } = tsFile(f)
    const path = rel(f)
    const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
    const visit = (n) => {
      // ① `style.zIndex = <数字>`
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = n.left
        if (ts.isPropertyAccessExpression(left) && left.name.text === 'zIndex' && hasBareLevel(n.right)) {
          hits.push(`${path}:${lineOf(n)}  \`zIndex\` 直接写数字`)
        }
      }
      // ② `setProperty('z-index', <数字>)`
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'setProperty'
      ) {
        const key = n.arguments[0]
        if (key && ts.isStringLiteral(key) && key.text === 'z-index' && hasBareLevel(n.arguments[1])) {
          hits.push(`${path}:${lineOf(n)}  \`setProperty('z-index', …)\` 直接写数字`)
        }
      }
      // ③ 字符串里写 `z-index: 70`（cssText、模板串）
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) {
        if (/z-index\s*:\s*\d/.test(n.getText(sf))) hits.push(`${path}:${lineOf(n)}  字符串里写 \`z-index: <数字>\``)
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 43,
    title: 'TS 里的层级也走 `--ui-z-*`（不许 `zIndex = <数字>`／字符串里的 `z-index: <数字>`）',
    method: 'TypeScript AST 扫 src/**+electron/**：`zIndex` 赋值、`setProperty("z-index", …)`、字符串字面量里的 `z-index: <数字>`',
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件）`,
    whitelist: '从 token 读起点再叠位次的写法（`getComputedStyle(...).getPropertyValue("--ui-z-*")`）不命中——那是唯一正确形状',
    hits: hits.length,
    detail: hits,
    note:
      '[28] 只扫 CSS，层叠逃逸到 TS 是它的盲区；失败形态同样静默（被盖住不报错）。判据是「层级数字只能来自 token」，不是「不许碰 zIndex」',
  })
}

{
  /**
   * **阅读引擎的包只许住 `view/reader/`**。
   *
   * 引擎拿 DOM、拿字节，还各带一份生命周期（pdf.js 的 worker／cmaps、foliate 的解析器）。
   * 放在别处（比如 ui 直接 `import { getDocument }`）不会报错，只会多出第二份文档与缓存；
   * 阅读面却只认一份 `ReaderEngine`，两份之间靠猜。判据同 Pele 的层级断言：一个包只能从一个目录进。
   */
  const OWNER_DIR = 'src/view/reader/'
  const ENGINES = ['pdfjs-dist', 'foliate-js']
  const hits = []
  for (const f of codeFiles) {
    const r = rel(f)
    if (r.startsWith(OWNER_DIR)) continue
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isImportDeclaration(n) &&
        ts.isStringLiteral(n.moduleSpecifier) &&
        ENGINES.some((pkg) => n.moduleSpecifier.text.startsWith(pkg))
      ) {
        hits.push(`${r}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  import ${n.moduleSpecifier.text}`)
      }
      if (
        ts.isCallExpression(n) &&
        n.expression.kind === ts.SyntaxKind.ImportKeyword &&
        n.arguments[0] &&
        ts.isStringLiteral(n.arguments[0]) &&
        ENGINES.some((pkg) => n.arguments[0].text.startsWith(pkg))
      ) {
        hits.push(`${r}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  import(${n.arguments[0].text})`)
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 45,
    title: '阅读引擎的包（`pdfjs-dist`／`foliate-js`）只许从 `src/view/reader/` import',
    method: `AST 扫 \`src/**/*.ts ＋ electron/**/*.ts\` 的静态 import 与 \`import()\`：模块名以 ${ENGINES.join('／')} 开头且文件不在 \`${OWNER_DIR}\` ⇒ 命中`,
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件，${ENGINES.length} 个引擎包）`,
    whitelist: `只有 \`${OWNER_DIR}\`（适配器自己）；别的层要用引擎，走 \`view/reader/index.ts\` 的分派`,
    hits: hits.length,
    detail: hits,
    note: '失败形态是静默的：第二个 import 点不会报错，只会多出一份 worker／解析器与一套文档生命周期',
  })
}

{
  /**
   * **原生 `<select>` 只许从 `pick-one.ts` 出生**。
   *
   * 控件形状由候选集语义定：封闭词表走 `pickOne` 的原生下拉，开放目录（随库增长、
   * 名字由人写）走 `dir-pick` 的按钮＋可搜索菜单。两条路都收在原语里；
   * 绕过原语手写 select 不报错，只会让同一个目录在不同面长出两种交互
   * （AI 步骤审阅面曾有三个裸 select 绕过 pick-one 存在，标签/字段目录在那里退回原生）。
   * 判据是「出生点唯一」，不是「不许用 select」——pickOne 本身就是原生下拉的唯一正确出生点。
   */
  const OWNER = 'src/ui/chrome/pick-one.ts'
  const hits = []
  for (const f of codeFiles) {
    const r = rel(f)
    if (r === OWNER) continue
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.expression.getText(sf) === 'document' &&
        n.expression.name.text === 'createElement' &&
        n.arguments[0] &&
        ts.isStringLiteral(n.arguments[0]) &&
        n.arguments[0].text === 'select'
      ) {
        hits.push(
          `${r}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  \`document.createElement('select')\`（走 pickOne／dir-pick 原语）`,
        )
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 46,
    title: '原生 `<select>` 只许从 `pick-one.ts` 出生（封闭词表走 pickOne、开放目录走 dir-pick）',
    method:
      "TypeScript AST 扫 `src/**/*.ts ＋ electron/**/*.ts`：`document.createElement('select')` 只能出现在 `src/ui/chrome/pick-one.ts`",
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件）`,
    whitelist: '只有 `src/ui/chrome/pick-one.ts`（原生下拉的唯一工厂）；开放目录用 `dir-pick.ts` 的按钮＋菜单，不在消费方另造 select',
    hits: hits.length,
    detail: hits,
    note: '失败形态是静默的：裸 select 不报错，只会让同一个目录在不同面长出两种交互，且绕过覆盖率标注、禁用项与统一皮肤',
  })
}

{
  /**
   * **资产能力判定只有一个家**：`image/*` 与书的 mime 是资产表的事实，不是每个渲染点
   * 自己认识的字面量。
   *
   * 失败形态是静默的：某处写 `mime === 'application/pdf'` 而漏了 epub，或某处用
   * `startsWith('image/')` 判图；换一条 mime 规则时只改了一处 ⇒ 同一个块在书卡、
   * 块标、阅读面、查询里的「是不是图／书」出现两个答案，屏幕上只是「这里不对」，
   * 没有任何线索指向哪一处。
   *
   * 判据落在**去处**：问「这是不是图／书」走 `core/infra/assets.ts` 的
   * `isImageMime`／`bookKindOf`／`isBookMime`；需要精确格式时也用它返回的 kind。
   */
  const BOOK_MIMES = new Set(['application/pdf', 'application/epub+zip'])
  const MIME_HOME = 'src/core/infra/assets.ts'
  const isFixtureData = (r) => r.startsWith('src/core/fixtures/')
  const hits = []
  for (const file of codeFiles) {
    const r = rel(file)
    if (r === MIME_HOME || isFixtureData(r)) continue
    const { sf } = tsFile(file)
    const visit = (n) => {
      if (isStrLike(n) && BOOK_MIMES.has(n.text)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        hits.push(`${r}:${line}  书 mime 字面量 \`${n.text}\`（走 isBookMime／bookKindOf）`)
      }
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === 'startsWith' &&
        n.arguments[0] &&
        isStrLike(n.arguments[0]) &&
        n.arguments[0].text === 'image/'
      ) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
        hits.push(`${r}:${line}  \`.startsWith('image/')\`（走 isImageMime）`)
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }
  add({
    id: 47,
    title: '资产能力判定只有一个家：`image/*` 前缀与书 mime 只许住在 `core/infra/assets.ts`',
    method:
      "TypeScript AST 扫 `src/**/*.ts ＋ electron/**/*.ts`：字符串/模板字面量等于书 mime，或调用 `.startsWith('image/')`，都只许出现在 `src/core/infra/assets.ts`（`isImageMime`／`bookKindOf`／`isBookMime` 是唯一判定面）",
    scope: `src/**/*.ts ＋ electron/**/*.ts（${codeFiles.length} 个文件；豁免判定家与 fixtures 数据）`,
    whitelist:
      '`src/core/infra/assets.ts`（mime → 能力的唯一定义处）· `src/core/fixtures/**`（种子/假数据的 mime 是数据，不是判定）。需要精确格式时用 `bookKindOf(mime) === \'pdf\'`，不要回到字面量',
    hits: hits.length,
    detail: hits,
    note:
      '失败形态是静默的：书卡/块标/阅读面/查询各认一次 mime，改规则时漏一处就出现两个答案。反证两向：临时文件写书 mime 字面量与 `.startsWith(\'image/\')` ⇒ 本条红并报行号；改用 `isBookMime(m)`／`isImageMime(m)` ⇒ 绿',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 48 · 圆角只能走 --ui-radius-*（不许裸像素圆角回潮）      ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：圆角是形状语言（与颜色/间距同一族 token 纪律 [19]）：已有按角色命名的语义 token
   * （xs 微件 / sm 行内 / md 卡片 / lg 容器 / float 浮层 / pill 胶囊），组件里却还散着
   * 字面量像素圆角（2px 热力格、4px 色板格…）——改一档圆角时它们不跟，读起来像另一副面孔，
   * 且没有任何断言会红。与 [28] 同一条纪律：token 段是唯一定义处，段外只许引用。
   *
   * 合法值：`var(--ui-radius-…)`、`0`（直角是形状选择）、`50%`（正圆：点/头像）、
   * `inherit`（跟宿主圆角）；多值简写逐项判（`0 var(--ui-radius-sm) …`）。
   * `!important` 是优先级修饰而非档位，先剥掉再逐项判（修主题/宿主层叠时要用）。
   */
  const hits = []
  for (const f of cssFiles) {
    const r = rel(f)
    const src = readFileSync(f, 'utf8')
    const end = src.indexOf('/* @token:end */')
    const head = end >= 0 ? src.slice(0, end) : ''
    const body = end >= 0 ? src.slice(end) : src
    body.split('\n').forEach((line, i) => {
      // 先剥注释再判（同 [28]）：注释里写旧写法是说明不是声明
      const code = line.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/, '')
      const m = code.match(/border-radius\s*:\s*([^;]+);?/)
      if (!m) return
      const bad = m[1]
        .replace(/\s*!\s*important\s*$/i, '')
        .trim()
        .split(/\s+/)
        .filter((tok) => tok !== '' && tok !== '0' && tok !== '50%' && tok !== 'inherit' && !tok.startsWith('var(--ui-radius-'))
      if (bad.length === 0) return
      const lineNo = end >= 0 ? head.split('\n').length + i : i + 1
      hits.push(`${r}:${lineNo}  ${line.trim().slice(0, 70)}`)
    })
  }
  add({
    id: 48,
    title: '圆角只能走 `--ui-radius-*`（不许裸像素圆角；`0`/`50%`/`inherit` 除外）',
    method: '扫 src/**/*.css 的非 token 段，找 `border-radius:` 声明：先剥末尾 `!important`，值里每一项必须是 `var(--ui-radius-…)`、`0`、`50%` 或 `inherit`（先剥注释再判，同 [28]）',
    scope: `src/**/*.css 的非 token 段（${cssFiles.length} 个文件）`,
    whitelist: 'token 段（`/* @token:begin */`…`/* @token:end */`，`--ui-radius-*` 的唯一定义处）；`0`（直角）/`50%`（正圆）/`inherit`（跟宿主）是几何而非圆角档位；`!important` 是优先级修饰，先剥再判',
    hits: hits.length,
    detail: hits,
    note: '档位按角色定（xs 微件/sm 行内/md 卡片/lg 容器/float 浮层/pill 胶囊），不按当前像素抄近路；新尺寸先进 tokens 再引用。反证两向：临时样式写 `border-radius: 7px`、`border-radius: 7px !important` 都 ⇒ 本条红并报行号；`var(--ui-radius-sm)`、`0`、`50%`、`0 var(--ui-radius-sm) var(--ui-radius-sm) 0`、`0 !important` 并排放 ⇒ 不命中',
  })
}

{
  /**
   * **断言自己的形状**：每条 `add({...})` 都要能失败，且失败时说得清扫了什么。
   *
   * 来由：一条断言的判据写错（模块搬了目录、glob 不匹配）时 `hits` 恒 0、**永远绿**——
   * 空转比红更危险：红会有人来看，空转不会。它也要付每次门禁的时间，还让人以为覆盖了。
   * 这一条把「断言自身」也变成可机检的契约，而不是只写在维护手册里。
   *
   * 三条判据（都是静态可判的）：
   *   ① `hits` 必须是**算出来的表达式**——字面量 `0` 永远不会红（这条是空转的直接形态）；
   *   ② `method`／`scope`／`whitelist` 必填——缺 `whitelist` 意味着「命中了都算错」，
   *      而多数规则都有合法写法（读 token 的 z-index 就是），缺它等于把契约写成「只许一种写法」；
   *   ③ `scope` 要报**集合人数**——人数靠扫出来的地方，扫描面一坏就归零，
   *      报出人数让人一眼看出「这次扫到了东西没有」。
   *
   * ⚠️ ③ 只在 `scope` 是**模板串**（带 `${…}`）或字面量里**出现数字**时算达标：字符串拼接
   *    出来的动态人数（`codeFiles.map(rel).join(' · ')`）读不出数，也是真实缺口，不豁免。
   */
  const { sf } = tsFile(fileURLToPath(import.meta.url))
  const missing = []
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const visit = (n) => {
    // `add({...})` 与 `add({...})` 两种写法都认：调用名必须是 add，第一个实参必须是对象字面量
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'add' &&
      n.arguments[0] &&
      ts.isObjectLiteralExpression(n.arguments[0])
    ) {
      const props = new Map()
      for (const p of n.arguments[0].properties) {
        if (!ts.isPropertyAssignment(p) || !p.name) continue
        props.set(p.name.getText(sf).replace(/^['"]|['"]$/g, ''), p.initializer)
      }
      const id = props.has('id') ? props.get('id').getText(sf).replace(/^['"]|['"]$/g, '') : '?'
      const where = `[${id}]（arch-check.mjs:${lineOf(n)}）`
      const hitsNode = props.get('hits')
      if (!hitsNode) missing.push(`${where} 缺 hits`)
      else if (ts.isNumericLiteral(hitsNode)) missing.push(`${where} hits 是字面量 ${hitsNode.getText(sf)}（永不失败）`)
      for (const k of ['method', 'scope', 'whitelist']) {
        if (!props.has(k)) missing.push(`${where} 缺 ${k}`)
      }
      const scopeNode = props.get('scope')
      if (scopeNode) {
        const hasPopulation =
          (ts.isTemplateExpression(scopeNode) && scopeNode.templateSpans.length > 0) ||
          /\d/.test(scopeNode.getText(sf))
        if (!hasPopulation) missing.push(`${where} scope 没报集合人数（扫描面坏了会静默归零）`)
      }
    }
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(sf, visit)
  add({
    id: 44,
    title: '断言自身要能失败：`hits` 非字面量、三件套齐、`scope` 报人数',
    method: 'TypeScript AST 扫 `scripts/arch-check.mjs` 自己的每条 `add({...})`：`hits` 是字面量 0 ⇒ 空转；缺 `method`／`scope`／`whitelist` ⇒ 契约没写全；`scope` 无人数量 ⇒ 扫描面坏了看不出来',
    scope: `scripts/arch-check.mjs（${results.length} 条断言，本检查是第 ${results.length + 1} 条）`,
    whitelist:
      '无 —— 「空转」「缺件」没有合法形态。等内核那 6 条走 `KERNEL_TODO`，不走 `add()`，不在本检查的面里',
    hits: missing.length,
    detail: missing,
    note:
      '判据是「有能力失败」：红会有人来看，空转不会。反证两向——把一条的 hits 改成 0、再删掉一条的 whitelist，两处都会红；改回来即绿',
  })
}

{
  /**
   * 反链候选「齐了没有」曾经在两个 hover 面各判一遍，其中一个漏判 ⇒ 冷启动弹窗后刷一次。
   * 判据与补装已经收进 `ui/block-refs/refs-ready.ts`，两面各领一份代次；
   * 这一层禁止再出现旧的两函数形状或直接摸 store 的 readiness，否则又会长出第二个答案。
   */
  const OWNER = 'src/ui/block-refs/refs-ready.ts'
  const BANNED = /\b(refsSettled|ensureRefsSettled|derivedSettled|kickDerivedLoaded)\b/
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/, '')
  const blockRefs = srcFiles.filter((f) => rel(f).startsWith('src/ui/block-refs/') && rel(f).endsWith('.ts'))
  const hits = []
  for (const f of blockRefs) {
    const r = rel(f)
    if (r === OWNER) continue
    const lines = readFileSync(f, 'utf8').split('\n')
    lines.forEach((line, i) => {
      if (BANNED.test(strip(line))) hits.push(`${r}:${i + 1} 又写了一份反链 readiness —— 用 refs-ready 的 RefsReadyOwner`)
    })
  }
  add({
    id: 49,
    title: '反链 readiness 只有一份：ui/block-refs 下不许再声明/直读那道闸',
    method:
      '正则扫 `src/ui/block-refs/**/*.ts`（去掉注释）里的 `refsSettled`／`ensureRefsSettled`／`derivedSettled`／`kickDerivedLoaded`；除 `refs-ready.ts` 外一处都不许有',
    scope: `src/ui/block-refs/**/*.ts（${blockRefs.length} 个文件；闸在 ${OWNER}）`,
    whitelist:
      '只有 `refs-ready.ts` —— 它是唯一允许知道 readiness 从哪来的地方；装配层 main.ts 注入，两个面只收 RefsReadyOwner',
    hits: hits.length,
    detail: hits,
    note: '反证两向：在任一消费面补一行旧 deps、或写一次 `store.derivedSettled(`，本条必红；改回即绿',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 50 · 源码不许躺字面控制字符（转义只能写成转义序列）     ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：编辑工具/脚本把一处转义序列落成真实控制字节时，失败是静默三连：
   * git 把文件当二进制（diff 不可读）、grep 失明（搜不到那行）、编译却可能照常绿。
   * 等价正确写法（六字符的转义源文本）天然不命中——判的是「真控制字节躺在源码里」，
   * 不是某种正则的形状。
   */
  const hits = []
  const files = [
    ...walk(join(ROOT, 'src'), ['.ts', '.css']),
    ...walk(join(ROOT, 'electron'), ['.ts']),
    ...walk(join(ROOT, 'tests'), ['.ts']),
    ...walk(join(ROOT, 'checks'), ['.mjs']),
    ...walk(join(ROOT, 'scripts'), ['.mjs']),
  ]
  for (const f of files) {
    const r = rel(f)
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        for (const ch of line) {
          const c = ch.charCodeAt(0)
          if ((c < 32 && c !== 9 && c !== 13) || c === 127) {
            hits.push(`${r}:${i + 1}  字面控制字符 U+${c.toString(16).toUpperCase().padStart(4, '0')}`)
            break
          }
        }
      })
  }
  add({
    id: 50,
    title: '源码不许躺字面控制字符：转义只能写成转义序列（制表/回车/换行除外）',
    method: '逐行按码点扫 `src/**/*.ts|css`、`electron/**/*.ts`、`tests/**/*.ts`、`checks|scripts/**/*.mjs`：码点小于 32（制表符 9 与回车 13 除外，换行是行分隔不逐字计）或等于 127 即命中',
    scope: `src/**/*.ts|css + electron/**/*.ts + tests/**/*.ts + checks|scripts/**/*.mjs（${files.length} 个文件）`,
    whitelist: '制表符、回车、换行是文本结构字符；unicode 转义写成源文本里的反斜杠序列不命中——那是唯一许的写法。二进制夹具不在扫描扩展名内',
    hits: hits.length,
    detail: hits,
    note: '失败形态是静默的：真控制字节进文件后 git 当二进制、grep 失明、diff 不可读，编译可能照常绿。反证两向：临时文件写一个真控制字节 ⇒ 本条红并报行号；同位置改写成转义序列 ⇒ 绿',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 51 · 行末空格保真的反规范偏离只许模板一处开启             ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：`preserveTrailingSpaces` 按规范本该是关的——CommonMark 把行末空格当语法
   * （软换行消失、2+ 空格是硬换行记号、段尾丢弃）。强行保真只在字面输入面成立：
   * 自动化模板是「作者打什么、运行后就是什么」，粘贴与导入则必须走规范行为。
   * 偏离从哪一处开启必须静态可查：下一个入口顺手打开，等于全体静默改默认，
   * 而且没有任何报错——硬换行语法变双空格、未建模提示消失都发生在别处。
   */
  const PRESERVE_HOME = 'src/core/automation/template-insert.ts'
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/, '')
  const hits = []
  for (const f of walk(join(ROOT, 'src'), ['.ts'])) {
    const r = rel(f)
    if (r === PRESERVE_HOME) continue
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/preserveTrailingSpaces\s*:\s*true/.test(strip(line)))
          hits.push(`${r}:${i + 1} 行末空格保真只许在模板编译器开启（粘贴/导入走规范）`)
      })
  }
  add({
    id: 51,
    title: 'Markdown 行末空格保真只许一处开启：反规范偏离收在模板面',
    method:
      '正则扫 `src/**/*.ts`（去掉注释）：`preserveTrailingSpaces: true` 只许出现在模板编译器打开处，`decode` 的开关判定与 `parse` 的透传不算开启',
    scope: `src/**/*.ts（开启处在 ${PRESERVE_HOME}）`,
    whitelist: `只有 ${PRESERVE_HOME} —— 模板是字面输入面，空格逐字进块是它的合同；粘贴/机器/导入默认关（规范行为）`,
    hits: hits.length,
    detail: hits,
    note: '偏离的代价是别处的静默改样（硬换行变双空格、段尾多尾空格、CJK 软换行被塞空格），静态查只能钉「从哪开启」；开着时的逐字行为由 markdown-contract 的开关组测试钉。反证两向：在任一其它文件写一处 `preserveTrailingSpaces: true` ⇒ 本条红；删掉该行 ⇒ 绿',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 52 · storage 串行队列只有一份实现                          ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：tail 串行链（入队 `then(run, run)` ＋ settle 等静止）曾在门面/设备态/两份
   * 端口里抄了四遍——等待合同改口径要改四处，漏一处就是某一层在卸载时先放行、
   * 批次随后被杀（失败无声、无报错）。机制收进 `queue.ts` 的 `createSerialQueue`
   * 后，这里只许它一份实现：谁再在 storage 层手搓 tail 链，本条当场红。
   * OCR 的 commitChain 是另一域的串行（不在 storage 层），不在本条范围。
   */
  const QUEUE_HOME = 'src/core/storage/queue.ts'
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/, '')
  const hits = []
  for (const f of walk(join(ROOT, 'src/core/storage'), ['.ts'])) {
    const r = rel(f)
    if (r === QUEUE_HOME) continue
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const s = strip(line)
        if (/let tail: Promise/.test(s)) hits.push(`${r}:${i + 1} 又手搓了一条 tail 队列 —— 用 createSerialQueue`)
        if (/\.then\(run,\s*run\)/.test(s)) hits.push(`${r}:${i + 1} 又手搓了一条 tail 队列 —— 用 createSerialQueue`)
      })
  }
  add({
    id: 52,
    title: 'storage 串行队列只有一份实现：tail 链只许在 `queue.ts`',
    method:
      '正则扫 `src/core/storage/**/*.ts`（去掉注释）：`let tail: Promise` 与 `.then(run, run)` 入队惯用法除 `queue.ts` 外一处都不许有',
    scope: `src/core/storage/**/*.ts（实现在 ${QUEUE_HOME}）`,
    whitelist: `只有 ${QUEUE_HOME} —— 入队串行与 settle 等静止的合同只定义一遍，四层各持一个实例并逐层委托`,
    hits: hits.length,
    detail: hits,
    note: '队列的逐字行为（串行序、跨微任务入队的 settle、失败不堵后批）由 serial-queue 单测钉，本条只钉「机制不许再长第二份」。反证两向：在任一 storage 文件写一行 `let tail: Promise<unknown>` ⇒ 本条红；删掉 ⇒ 绿',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 53 · click 认领只有一份实现                                ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：mousedown→click 的一次认领（{目标 id, 盖章时刻}）曾在编辑器事件层手搓两份：
   * 时间窗在两个消费点各写一遍、消费后不清、重置散在多个 mousedown 路径——
   * 新加一条认领路径忘写复位，就是一枚陈年认领静默吞掉后来某次本该导航的点击。
   * 合同（set / take 命中消费 / clear / 过期清除）收进 `click-claim.ts` 后，
   * 编辑器目录里不许再出现手搓盖章形状。
   */
  const CLAIM_HOME = 'src/view/editor/click-claim.ts'
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/, '')
  const hits = []
  for (const f of walk(join(ROOT, 'src/view/editor'), ['.ts'])) {
    const r = rel(f)
    if (r === CLAIM_HOME) continue
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/at:\s*performance\.now\(\)/.test(strip(line)))
          hits.push(`${r}:${i + 1} 又手搓了一枚认领 —— 用 createClickClaim`)
      })
  }
  add({
    id: 53,
    title: 'click 认领只有一份实现：编辑器里不许再手搓盖章记录',
    method:
      '正则扫 `src/view/editor/**/*.ts`（去掉注释）：`at: performance.now()` 盖章形状除 `click-claim.ts` 外一处都不许有',
    scope: `src/view/editor/**/*.ts（实现在 ${CLAIM_HOME}）`,
    whitelist: `只有 ${CLAIM_HOME} —— 一次认领的 set/take/clear 与时间窗合同只定义一遍，编辑器只持有实例`,
    hits: hits.length,
    detail: hits,
    note: '认领的逐项行为（命中消费、未命中保留、过期清除）由 click-claim 单测钉，本条只钉「机制不许再长第二份」。反证两向：在任一编辑器文件写一行 `{ id, at: performance.now() }` ⇒ 本条红；改走 createClickClaim ⇒ 绿',
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 54 · 共用判据只有一份实现                                  ║
   ╚═══════════════════════════════════════════════════════ */

{
  /**
   * 来由：结构化相等（sameValue / sameJsonValue）与严格 http(s) 端点解析
   * （parseStrictHttpUrl / parseHttpBaseUrl / isHttpUrl）各在仓里散过好几份——
   * 键序、undefined 键、query/fragment/userinfo 各认一个，同一个问题有两个答案且不报错。
   * 判据收进叶子模块后，第二份定义必须当场失败。
   */
  const SAME_HOME = 'src/core/infra/same-value.ts'
  const URL_HOME = 'src/core/infra/url.ts'
  const hits = []
  for (const f of walk(join(ROOT, 'src'), ['.ts'])) {
    const r = rel(f)
    if (r === SAME_HOME || r === URL_HOME) continue
    const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    code.split('\n').forEach((line, i) => {
      const m = /^\s*(?:export\s+)?(?:function|const|let)\s+(sameValue|sameJsonValue|parseStrictHttpUrl|parseHttpBaseUrl|isHttpUrl)\b/.exec(
        line,
      )
      if (!m) return
      const home = m[1] === 'sameValue' || m[1] === 'sameJsonValue' ? SAME_HOME : URL_HOME
      hits.push(`${r}:${i + 1} 又定义了一份 ${m[1]} —— 改用 ${home}`)
    })
  }
  add({
    id: 54,
    title: '共用判据只有一份实现：结构化相等与严格端点 URL 不另起炉灶',
    method:
      '正则扫 `src/**/*.ts`（去掉注释）：定义 `sameValue`／`sameJsonValue`／`parseStrictHttpUrl`／`parseHttpBaseUrl`／`isHttpUrl` 除两个叶子外一处都不许有',
    scope: `src/**/*.ts（实现在 ${SAME_HOME}、${URL_HOME}；扫描 ${walk(join(ROOT, 'src'), ['.ts']).length} 个文件）`,
    whitelist: `只有 ${SAME_HOME} 与 ${URL_HOME} —— 值是否相等、端点是否严格 http(s) 各只有一份答案，调用点各写一份会静默分叉（键序／query／userinfo 各认一个）`,
    hits: hits.length,
    detail: hits,
    note: '逐项行为由 props/sync/ai-config 相关单测钉，本条只钉「机制不许再长第二份」。反证两向：在其它 src 文件写 `const sameValue = (a, b) => a === b` ⇒ 报一行；写 `function isHttpUrl(s) { return true }` ⇒ 报一行；删掉即绿；改走 import 仍绿',
  })
}

{
  const SHELL = new Set([
    'electron/external/covers.ts',
    'electron/external/roots.ts',
    'electron/kernel-registry.ts',
    'electron/sql-runner.ts',
    'electron/library/windows.ts',
    'electron/main.ts',
    'electron/preload.ts',
    'electron/sync/key-store.ts',
    'electron/updates/index.ts',
    'electron/quick-note.ts',
    'electron/video.ts',
    'electron/widget.ts',
    'electron/video-guest-preload.ts',
  ])
  const hits = []
  for (const f of electronFiles) {
    const r = rel(f)
    if (SHELL.has(r)) continue
    for (const imp of importsOf(tsFile(f).sf)) {
      if (imp.spec === 'electron' && !imp.typeOnly) hits.push(`${r}:${imp.line} 运行时 import electron`)
    }
  }
  add({
    id: 55,
    title: 'electron 只有明确壳模块可依赖 Electron：机器面/无窗/适配层保持纯 Node',
    method: 'TypeScript AST 扫全部 electron/**/*.ts：除白名单壳模块外只允许 `import type` 引 electron',
    scope: `electron/**/*.ts（${electronFiles.length} 个文件；${SHELL.size} 个壳模块白名单）`,
    whitelist: [...SHELL].join('、') + '；类型-only 永远放行（编译期消失的端口类型）。其余 electron 模块（HTTP/MCP/网关/无窗/路径/数据适配）引运行时 electron 会无法独立 Node 运行',
    hits: hits.length,
    detail: hits,
    note: '反证：在 `electron/api-server.ts` 或任意非壳文件加 `import "electron"` ⇒ 报一行；改回 import type 或删掉即绿',
  })
}

{
  const OWNERS = new Map([
    ['KernelHost', { kind: 'class', file: 'src/kernel/host.ts' }],
    ['MachineGateway', { kind: 'class', file: 'electron/machine-gateway.ts' }],
    ['listenKernelSocket', { kind: 'function', file: 'src/kernel/socket.ts' }],
    ['createApiServer', { kind: 'function', file: 'electron/api-server.ts' }],
  ])
  const hits = []
  for (const f of [...srcFiles, ...electronFiles]) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const hit = (name, rule, node) => {
      if (rule.file === r) return
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      hits.push(`${r}:${line} 又定义 ${rule.kind === 'class' ? 'class' : 'function'} ${name} —— 只能定义在 ${rule.file}`)
    }
    const visit = (node) => {
      if (ts.isClassDeclaration(node) && node.name) {
        const rule = OWNERS.get(node.name.text)
        if (rule?.kind === 'class') hit(node.name.text, rule, node)
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        const rule = OWNERS.get(node.name.text)
        if (rule?.kind === 'function') hit(node.name.text, rule, node)
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        const rule = OWNERS.get(node.name.text)
        if (rule?.kind === 'function') hit(node.name.text, rule, node)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  add({
    id: 56,
    title: '宿主/网关/HTTP 核心实现只有一份定义：调用点与实例不设限',
    method: 'TypeScript AST 扫 src+electron 的 ClassDeclaration/FunctionDeclaration/VariableDeclaration：`KernelHost`、`MachineGateway`、`listenKernelSocket`、`createApiServer` 只许在各自规范文件定义',
    scope: `src/**/*.ts + electron/**/*.ts（${srcFiles.length + electronFiles.length} 个文件；排除 tests）`,
    whitelist:
      'KernelHost→src/kernel/host.ts；MachineGateway→electron/machine-gateway.ts；listenKernelSocket→src/kernel/socket.ts；createApiServer→electron/api-server.ts。调用点/进程实例不设限：多库宿主、App/CLI/daemon 各自实例化同一实现是合法复用；每库唯一写者由 socket bind + 运行时测试保证',
    hits: hits.length,
    detail: hits,
    note: '反证：在任意其它 src/electron 文件定义 `class MachineGateway {}` 或 `function createApiServer() {}` ⇒ 报一行；在别处调用 `new MachineGateway(...)` 不报（调用点不是不变量）',
  })
}

{
  /**
   * 写库之后「换几行」还是「整屏重画」只能看 op 形状。自己挑着重画的出口漏了这一问，
   * 多出来的行（转成引述插出的正文）就永远不上屏，刷新才出现。
   */
  const PASS = new Set(['src/app/wiring/persistence.ts'])
  const hits = []
  let sites = 0
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    /** 只有一句 `tx.patch(...)`：改的是一块自己的字段，行数不会变 */
    const singlePatch = (fn) => {
      if (!fn || !ts.isArrowFunction(fn)) return false
      const b = fn.body
      return ts.isCallExpression(b) && ts.isPropertyAccessExpression(b.expression) && b.expression.name.text === 'patch'
    }
    const visit = (n, owner) => {
      const next = ts.isFunctionLike(n) && n.body && !ts.isArrowFunction(n) ? n : owner
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'txRun') {
        sites++
        let asks = false
        const look = (m) => {
          if (ts.isCallExpression(m) && ts.isIdentifier(m.expression) && m.expression.text === 'structuralOf') asks = true
          ts.forEachChild(m, look)
        }
        if (owner) look(owner)
        if (!PASS.has(r) && !singlePatch(n.arguments[0]) && !asks) {
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${r}:${line}  写完库没问 structuralOf(r.ops)：多了、少了、挪了行时屏幕跟不上`)
        }
      }
      ts.forEachChild(n, (c) => visit(c, next))
    }
    visit(sf, null)
  }
  add({
    id: 57,
    title: '写库出口必须按 op 形状决定重画范围（`structuralOf`），不许自己挑几行换',
    method: 'TypeScript AST 找每个 `txRun(…)` 调用，所在具名函数里必须也调用 `structuralOf(…)`；回调只有一句 `tx.patch(…)` 的放行',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，${sites} 个 txRun 调用点）`,
    whitelist: 'persistence.ts（`run` 只转交结果，重画由调用方负责）；单句 tx.patch（只改一块自己的字段，行数不变）',
    hits: sites === 0 ? 1 : hits.length,
    detail: sites === 0 ? ['一个 txRun 调用点都没扫到：函数改名了，本条在空转'] : hits,
    note: '反证：删掉 block-props.ts `commitBlockEdits` 里的 structuralOf 判断 ⇒ 报一行；还原即绿。行为由 checks/probe-row-parity.mjs 守',
  })
}

/* [58] 拖行：落点归哪台编辑器写，由「一整屏」答，不由指针底下那台自己答 */
{
  const hits = []
  let calls = 0
  const LANDING = new Set(['acceptDrag', 'dropRefused', 'showDropTarget', 'dropDrag', 'dropTrashDrag'])
  /** 房间只有这两处可以按「一台编辑器」取行：起拖时量源行、逐屏量行 */
  const PER_EDITOR = new Set(['open', 'measure'])
  const parse = (f) => ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true)
  const line = (sf, n) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1
  /** 拖文件进来是写进指针底下那一行，不开缝 */
  const forFiles = (n) => {
    for (let up = n.parent; up; up = up.parent) if (ts.isArrowFunction(up)) return /^\{\s*if \(!filesOnly\(e\)\) return/.test(up.body.getText())
    return false
  }
  for (const f of srcFiles) {
    const name = rel(f)
    const sf = parse(f)
    const visit = (n, method) => {
      const next = ts.isMethodDeclaration(n) && ts.isIdentifier(n.name) ? n.name.text : method
      if (name === 'src/view/editor/editor-events.ts' && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && LANDING.has(n.expression.name.text)) {
        calls++
        if (ts.isIdentifier(n.expression.expression) && !forFiles(n)) hits.push(`${name}:${line(sf, n)} ${n.expression.getText()}：落点要走 dropAt(e).to，镜像与正文是两台编辑器`)
      }
      if (name === 'src/view/editor/drag-room.ts' && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['rows', 'rowPosition', 'blockEl'].includes(n.expression.name.text) && !PER_EDITOR.has(next ?? '')) {
        hits.push(`${name}:${line(sf, n)} ${n.expression.getText()}：按一台编辑器取行会漏掉镜像里的行，用 this.rows／this.items`)
      }
      if (name !== 'src/view/editor/drag.ts' && name !== 'src/view/editor/drag-room.ts' && ((ts.isNewExpression(n) && n.expression.getText() === 'DragRoom') || (ts.isCallExpression(n) && /^DragRoom\./.test(n.expression.getText())))) {
        hits.push(`${name}:${line(sf, n)} 房间只由 drag.ts 开：同一时刻只有一次拖拽`)
      }
      if (ts.isObjectLiteralExpression(n)) {
        // `...(x ? { mirrorBody: true } : {})`：宿主写在外面那一层
        let whole = n
        for (let up = n.parent; up && (ts.isParenthesizedExpression(up) || ts.isConditionalExpression(up) || ts.isSpreadAssignment(up)); up = up.parent) if (ts.isSpreadAssignment(up)) whole = up.parent
        const has = (key) => whole.properties.some((p) => (ts.isSpreadAssignment(p) ? new RegExp(`\\b${key}\\b`).test(p.getText()) : p.name?.getText() === key))
        const body = n.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'mirrorBody' && p.initializer.kind === ts.SyntaxKind.TrueKeyword)
        if (body && !(has('embedOwner') && has('embedHostId'))) hits.push(`${name}:${line(sf, body)} 镜像编辑器没报宿主（embedOwner／embedHostId）：拖行时它会自成一屏，退回旧指示线`)
      }
      ts.forEachChild(n, (c) => visit(c, next))
    }
    visit(sf, null)
  }
  add({
    id: 58,
    title: '拖行只有一套：落点经 `dropAt(e).to`，让位按「一整屏」取行，镜像必须报宿主',
    method: 'TypeScript AST：editor-events 里落点类调用不许直接挂在 `br` 上；drag-room 除 open／measure 外不许按单台编辑器取行；`DragRoom` 只由 drag.ts 开；`mirrorBody: true` 的装载必须带 embedOwner 与 embedHostId',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，${calls} 处落点调用）`,
    whitelist: '拖文件的处理器（开头就是 `if (!filesOnly(e)) return`）：写进指针底下那一行，不开缝',
    hits: calls === 0 ? 1 : hits.length,
    detail: calls === 0 ? ['一处落点调用都没扫到：函数改名了，本条在空转'] : hits,
    note: '反证：把 at.to.dropDrag 改回 br.dropDrag ⇒ 报一行；还原即绿。行为由 checks/probe-mirror-drag-room.mjs 守',
  })
}

/* [59] 逐帧动画按真实时间走：长帧不许截短，每帧过了多久只问 FrameClock */
{
  const hits = []
  let loops = 0
  const STEPS = new Set(['stepOffset', 'stepUnit', 'advanceSpring', 'glideStep'])
  const HOME = 'src/core/infra/spring.ts'
  /** 只在量「多久到位」，不逐帧画 */
  const MEASURE = 'src/core/library-proto/motion.ts'
  for (const f of srcFiles) {
    const name = rel(f)
    if (name === HOME) continue
    const text = readFileSync(f, 'utf8')
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true)
    const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1
    let steps = false
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const callee = n.expression.getText()
        if (STEPS.has(callee)) steps = true
        if (callee === 'stepSpring' && name !== MEASURE) hits.push(`${name}:${line(n)} 直接调 stepSpring：一步太长会发散，用 advanceSpring／stepOffset／stepUnit`)
        if (callee === 'Math.min' && n.arguments.some((a) => ts.isNumericLiteral(a)) && n.arguments.some((a) => /\b(dt|dtSec|elapsed)\b|\bnow\b[^,]*-|-\s*(this\.)?last\b/.test(a.getText()))) {
          hits.push(`${name}:${line(n)} ${n.getText().slice(0, 60)}：把长帧截短，动画就按帧数走，电脑一忙拖成慢镜头`)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
    if (!steps || !/requestAnimationFrame\(/.test(text)) continue
    loops++
    if (!/new FrameClock\(\)/.test(text)) hits.push(`${name} 自己算每帧过了多久：用 FrameClock（头一帧与离开很久都在那里处理）`)
  }
  add({
    id: 59,
    title: '逐帧动画按真实时间走：不许把长帧截短，时间只问 `FrameClock`',
    method: 'TypeScript AST：`Math.min(数字, …dt／now - last…)`、spring.ts 之外直接调 `stepSpring` ⇒ 命中；用了弹簧步进又有 requestAnimationFrame 的文件必须 `new FrameClock()`',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，${loops} 处弹簧循环）`,
    whitelist: '`core/infra/spring.ts`（唯一定义处）· `core/library-proto/motion.ts` 的 `springReachMs`（1ms 步长量到位时间，不画）',
    hits: loops === 0 ? 1 : hits.length,
    detail: loops === 0 ? ['一处弹簧循环都没扫到：函数改名了，本条在空转'] : hits,
    note: '反证：offsets.ts 里写回 `Math.min((now - this.last) / 1000, 0.032)` ⇒ 报该行；还原即绿。行为由 tests/motion-springs.test.ts 守',
  })
}

/* [63] 提示要有收场：常驻的能关或会自己收，「只说一次」的开关要有地方复位 */
{
  const hits = []
  let notices = 0
  let onces = 0
  /** 这件事确实要重启才会好，这次打开期间说一次就够 */
  const ONCE_OK = new Set(['src/app/wiring/ai-batch.ts:nativeMetadataWarned'])
  const SAYS = /\b(toast|warn|showNotice|showHint)\w*\(/
  for (const f of srcFiles) {
    const name = rel(f)
    const text = readFileSync(f, 'utf8')
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true)
    const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1
    const visit = (n) => {
      if (ts.isCallExpression(n) && /(^|\.)showNotice$/.test(n.expression.getText())) {
        notices++
        const [what, close] = n.arguments
        const clears = what?.kind === ts.SyntaxKind.NullKeyword
        // 只读还在生效时才留着、不再只读就收起：这一种本来就不许关
        const whileReadOnly = what && ts.isConditionalExpression(what) && /readOnly/i.test(what.condition.getText()) && what.whenFalse.kind === ts.SyntaxKind.NullKeyword
        if (!clears && !whileReadOnly && !close) hits.push(`${name}:${line(n)} ${n.getText().slice(0, 60)}：没给关闭的办法，会一直挂着`)
      }
      if (ts.isBlock(n) && n.statements.length > 2) {
        const [first, second] = n.statements
        const flag = ts.isIfStatement(first) && /^\{?\s*return;?\s*\}?$/.test(first.thenStatement.getText()) ? first.expression.getText() : ''
        if (/^(this\.)?\w+$/.test(flag) && second.getText().replace(/;$/, '') === `${flag} = true` && n.statements.slice(2).some((s) => SAYS.test(s.getText()))) {
          onces++
          const bare = flag.replace('this.', '')
          // 声明那一处不算复位
          const resets = [...text.matchAll(new RegExp(`(let |const |private |[\\w.]*)\\b${bare}\\b(: boolean)? = false`, 'g'))].filter((m) => !/^(let|const|private) /.test(m[0]))
          if (resets.length === 0 && !ONCE_OK.has(`${name}:${bare}`)) hits.push(`${name}:${line(first)} ${bare}：说过一次就再也不说，后面的失败会被瞒住`)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  add({
    id: 63,
    title: '提示要有收场：常驻提示能关或会自己收；「只说一次」的开关要有地方复位',
    method: 'TypeScript AST：① `showNotice(文字)` 没给第二个参数（关闭），又不是 `readOnly ? … : null` ⇒ 命中；② `if (flag) return; flag = true` 之后弹提示，而 flag 全文件没有一处写回 false ⇒ 命中',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，${notices} 处常驻提示，${onces} 处只说一次）`,
    whitelist: '`ai-batch.ts` 的 `nativeMetadataWarned`：要重启才会好，本次打开说一次就够',
    hits: notices === 0 ? 1 : hits.length,
    detail: notices === 0 ? ['一处 showNotice 都没扫到：函数改名了，本条在空转'] : hits,
    note: '反证：persistence.ts 去掉 showNotice 的关闭回调、或写回 `if (saveFailureShown) return` ⇒ 各报一行；还原即绿。行为由 tests/persistence-queue.test.ts 守',
  })
}

/* [60] 资料库的位置表：上级指文档。大纲目录那套（上级指那一行）的改法不许用到它身上 */
{
  const hits = []
  const OUTLINE = /\b(addDocTreeEntry|moveDocTreeEntry|removeDocTreeEntry|docTreeRefusal|setDocTreeRule|pinDocTreeEntry)\b/
  let writers = 0
  for (const f of srcFiles) {
    const name = rel(f)
    const text = readFileSync(f, 'utf8')
    if (!/\b(placeInLibrary|moveInLibrary|takeFromLibrary|buildLibraryTree)\b/.test(text)) continue
    writers++
    text.split('\n').forEach((l, i) => {
      if (OUTLINE.test(l)) hits.push(`${name}:${i + 1} ${l.trim().slice(0, 80)}`)
    })
  }
  add({
    id: 60,
    title: '资料库的位置表只走 `core/library` 的改法（`parent` 指文档，不指那一行）',
    method: '凡用到 placeInLibrary／moveInLibrary／takeFromLibrary／buildLibraryTree 的文件，不许再出现大纲目录的改法（addDocTreeEntry 等六个）',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，其中 ${writers} 个碰资料库的位置表）`,
    whitelist: '无',
    hits: writers === 0 ? 1 : hits.length,
    detail: writers === 0 ? ['没有文件碰资料库的位置表：函数改名了，本条在空转'] : hits,
    note: '两张表的记录同形、类型也通得过，混用时不报错，只是镜像的那一处下面少东西。反证：在 wiring/library.ts 里引回 moveDocTreeEntry ⇒ 报该行',
  })
}

/* [61] 大范围 `:has()`：挂在外层容器上，插一行就让整页的行重算样式 */
{
  const hits = []
  let seen = 0
  const WIDE = /(^|[^\w-])(html|body|:root|#dock-center|#center-surface|#scroll|#editor|\.sec|\.dock-window-editor)(?![\w-])/
  for (const f of cssFiles) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    for (let at = src.indexOf(':has('); at !== -1; at = src.indexOf(':has(', at + 1)) {
      seen++
      // 它挂在哪一节上：往回走到括号外的组合符
      let from = at
      for (let depth = 0; from > 0; from--) {
        const c = src[from - 1]
        if (c === ')' || c === ']') depth++
        else if (c === '(' || c === '[') {
          if (depth === 0) {
            // 还在 `:not(`／`:is(` 里面：继续往外认主体
            continue
          }
          depth--
        } else if (depth === 0 && /[\s>+~,{};]/.test(c)) break
      }
      let to = at + 5
      for (let depth = 1; depth > 0 && to < src.length; to++) depth += src[to] === '(' ? 1 : src[to] === ')' ? -1 : 0
      const host = src.slice(from, at)
      const arg = src.slice(at + 5, to - 1)
      const why = WIDE.test(host) ? '挂在外层容器上' : /^\s*[~+]/.test(arg) ? '往后面的兄弟里找' : ''
      if (why) hits.push(`${rel(f)}:${src.slice(0, at).split('\n').length} ${src.slice(from, to).trim().slice(0, 80)}：${why}`)
    }
  }
  add({
    id: 61,
    title: '不许大范围 `:has()`：外层容器、往后找兄弟都不行，改由代码写一个属性',
    method: '扫 src/**/*.css 每个 `:has(`：它挂的那一节是 html／body／:root／#dock-center／#center-surface／#scroll／#editor／.sec／.dock-window-editor，或参数以 `~`／`+` 起头 ⇒ 命中',
    scope: `src/**/*.css（${cssFiles.length} 个文件，${seen} 处 :has）`,
    whitelist: '无。小部件自己身上的 `:has()`（一张卡、一行设置）照用',
    hits: seen === 0 ? 1 : hits.length,
    detail: seen === 0 ? ['一处 :has 都没扫到：扫描坏了，本条在空转'] : hits,
    note: '反证：shell.css 写回 `body:has(#center-surface[data-face=…])` ⇒ 报该行；还原即绿。行为由 checks/probe-many-blocks.mjs 守（插一行只动几个元素）',
  })
}

/* [62] 编辑器的视口只问 `port`：嵌入面的 blankArea 是它自己，高度等于内容高 */
{
  const hits = []
  let uses = 0
  for (const f of srcFiles) {
    const name = rel(f)
    if (!name.startsWith('src/view/editor/')) continue
    readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
      if (/\bport\.(height|box|shown)\b/.test(l)) uses++
      if (/\bblankArea\.(clientHeight|offsetHeight|getBoundingClientRect)\b/.test(l)) hits.push(`${name}:${i + 1} ${l.trim().slice(0, 80)}`)
    })
  }
  add({
    id: 62,
    title: '编辑器的视口只问 `ed.port`，不拿 `blankArea` 的高度当视口',
    method: 'src/view/editor/** 里出现 `blankArea.clientHeight`／`offsetHeight`／`getBoundingClientRect` ⇒ 命中',
    scope: `src/view/editor/**（port 用了 ${uses} 处）`,
    whitelist: '`view/scroll-port.ts`（唯一定义处，不在扫描范围里）',
    hits: uses === 0 ? 1 : hits.length,
    detail: uses === 0 ? ['没有一处用 port：改名了，本条在空转'] : hits,
    note: '查询结果、镜像、侧槽窗口的 blankArea 就是内容本身：拿它当视口，几百行一次挂满。反证：render-ops.ts 写回 `viewport: this.ed.blankArea.clientHeight` ⇒ 报该行',
  })
}

/* [64] 复习数据：一个写入口，一处排期 */
{
  const RULES = [
    { what: '写复习数据', re: /\bput(?:Reviews|CardFlags)\(/, home: ['src/core/cards/record.ts', 'src/core/cards/write.ts', 'src/core/cards/follow.ts'] },
    { what: '自己拼复习数据的键', re: /['"]_(?:reviews|cards)['"]/, home: ['src/core/cards/record.ts', 'src/core/model/model.ts'] },
    { what: '绕开装配层记评分', re: /\b(?:addReview|dropReview|setCardFlag)\(/, home: ['src/core/cards/write.ts', 'src/app/wiring/cards.ts'] },
    { what: '直接用排期算法库', re: /from ['"]ts-fsrs['"]/, home: ['src/core/cards/schedule.ts'] },
  ]
  const hits = []
  const seen = new Set()
  for (const f of srcFiles) {
    const name = rel(f)
    readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
      for (const r of RULES) {
        if (!r.re.test(l)) continue
        seen.add(r.what)
        if (!r.home.includes(name)) hits.push(`${name}:${i + 1} ${r.what}：${l.trim().slice(0, 80)}`)
      }
    })
  }
  const idle = RULES.filter((r) => !seen.has(r.what)).map((r) => `「${r.what}」一处都没找到：函数改名了，本条在空转`)
  add({
    id: 64,
    title: '复习数据只有一个写入口，排期算法只有一处引用',
    method: '逐行扫四种写法：putReviews／putCardFlags、键名字面量、addReview／dropReview／setCardFlag、import ts-fsrs，各自只许出现在名单里的文件',
    scope: `src/**/*.ts（${srcFiles.length} 个文件）`,
    whitelist: RULES.map((r) => `${r.what}：${r.home.join('、')}`).join('；'),
    hits: hits.length + idle.length,
    detail: [...hits, ...idle],
    note: '绕开入口写 `_reviews` 不报错，坏法是刷一遍卡把笔记全顶到「最近修改」，或 Ctrl+Z 退掉昨晚的复习。反证：在 wiring/library.ts 里调 addReview ⇒ 报该行',
  })
}

/* [65] 盖满全屏的浮层：进退场和不参与拖窗，漏一条都不报错，只是手感坏了 */
{
  const hits = []
  let veils = 0
  let exits = 0
  const css = cssFiles.map((f) => ({ name: rel(f), text: readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')) }))
  const rules = css.flatMap(({ name, text }) =>
    [...text.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({ name, line: text.slice(0, m.index + m[0].indexOf(m[1].trim())).split('\n').length, sels: m[1].split(',').map((s) => s.trim()), body: m[2] })),
  )
  const noDrag = new Set(rules.filter((r) => /(^|[^-])app-region:\s*no-drag/.test(r.body)).flatMap((r) => r.sels))
  for (const r of rules) {
    if (!/position:\s*fixed/.test(r.body) || !/inset:\s*0\s*;/.test(r.body) || !/background:\s*var\(--ui-[\w-]*(?:scrim|veil)/.test(r.body)) continue
    for (const sel of r.sels) {
      veils++
      if (!/animation:\s*overlay-in\b/.test(r.body)) hits.push(`${r.name}:${r.line} ${sel} 没有统一的进场（animation: overlay-in …）`)
      if (!noDrag.has(sel)) hits.push(`${r.name}:${r.line} ${sel} 没登记 app-region: no-drag：压在顶栏上的那一条点了没反应`)
    }
  }
  if (!rules.some((r) => r.sels.includes('.is-out') && /animation:/.test(r.body))) hits.push('没有 `.is-out` 的默认退场：新浮层忘了写就会一下子消失')
  for (const f of srcFiles) {
    const name = rel(f)
    const text = readFileSync(f, 'utf8')
    if (name === 'src/ui/overlay/overlay-dismiss.ts') {
      exits++
      if (!text.includes('getAnimations()')) hits.push(`${name} 摘节点前没问「有没有动画可等」：漏写退场的浮层会卡满兜底时限`)
    } else if (/classList\.add\([^)]*['"]is-out['"]/.test(text)) hits.push(`${name} 自己挂 is-out：退场只走 dismissFloating`)
  }
  add({
    id: 65,
    title: '盖满全屏的浮层：统一进场、默认退场、不参与拖窗',
    method: '扫 CSS：`position: fixed`＋`inset: 0`＋遮罩色（--ui-*scrim／--ui-*veil）的规则，必须有 overlay-in 进场，且选择器在 app-region: no-drag 名单里；必须有 `.is-out` 默认退场；TS 里只有 overlay-dismiss.ts 能挂 is-out，且要先问 getAnimations()',
    scope: `src/**/*.css（${cssFiles.length} 个文件，${veils} 个全屏浮层）· src/**/*.ts`,
    whitelist: '透明的拖动挡板、截图窗不铺遮罩色，不在此列',
    hits: veils === 0 || exits === 0 ? 1 : hits.length,
    detail: veils === 0 || exits === 0 ? ['一个全屏浮层或 overlay-dismiss.ts 都没找到：扫描坏了，本条在空转'] : hits,
    note: '漏写不报错：退场会卡 400ms，顶栏那一条点不动。反证：删掉 .card-veil 的进场或 no-drag 登记 ⇒ 各报一条',
  })
}

/* [66] 焦点框离控件多远只问 --ui-focus-offset：写死往外几像素，放进贴边的窄条就被切掉一截 */
{
  const hits = []
  let rings = 0
  for (const f of cssFiles) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    for (const m of src.matchAll(/\{[^{}]*\}/g)) {
      const line = src.slice(0, m.index).split('\n').length
      const selector = src.slice(0, m.index).split(/[{};]/).at(-1).trim().replace(/\s+/g, ' ').slice(0, 70)
      const ring = /[{;\s]outline(?:-color)?:\s*([^;}]+)/.exec(m[0])?.[1].trim() ?? 'none'
      if (/:focus/.test(selector) && !/^(none|0)$/.test(ring) && !/--ui-focus-ring-color|--ui-text-inverse/.test(ring)) hits.push(`${rel(f)}:${line} ${selector}：outline: ${ring}，颜色该用 --ui-focus-ring-color`)
      if (!ring.includes('--ui-focus-ring-color')) continue
      rings++
      const offset = /outline-offset:\s*([^;}]+)/.exec(m[0])?.[1].trim()
      if (offset && /^\+?(\d*\.)?\d*[1-9]/.test(offset)) hits.push(`${rel(f)}:${line} ${selector}：outline-offset: ${offset}`)
    }
  }
  add({
    id: 66,
    title: '焦点框一种颜色、一个距离：`--ui-focus-ring-color` 与 `--ui-focus-offset`',
    method: '扫 src/**/*.css：声明块里 outline 用了 `--ui-focus-ring-color`，而 `outline-offset` 是正的字面长度 ⇒ 命中（0 与负值画在控件边上或里面，不会被裁）；`:focus` 规则里 outline 用了别的颜色 ⇒ 命中',
    scope: `src/**/*.css（${cssFiles.length} 个文件，${rings} 处焦点框）`,
    whitelist: '`--ui-text-inverse`：看图浮层是黑底，灰环看不清',
    hits: rings === 0 ? 1 : hits.length,
    detail: rings === 0 ? ['一处焦点框都没扫到：token 改名了，本条在空转'] : hits,
    note: '贴边又裁切的窄条在 primitives.css 登记一次，里面的控件全部改成往里画；写死的那一处收不到。反证：primitives.css 写回 `outline-offset: 2px` ⇒ 报该行；还原即绿。有没有真被裁由 checks/probe-focus-ring.mjs 逐面量',
  })
}

/** 注释换成等长空白：命中的行号还要对得上 */
const blankComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, (c) => c.replace(/[^\n]/g, ' '))

/* [67] 用户写的 SQL 只有一条路：只读、要授权、在能整个杀掉的进程里跑 */
{
  const RUN = 'src/kernel/library/sql-run.ts'
  const WORKER = 'electron/sql-worker.ts'
  const hits = []
  let importers = 0
  for (const f of [...srcFiles, ...electronFiles]) {
    const r = rel(f)
    if (r === RUN) continue
    for (const imp of importsOf(tsFile(f).sf)) {
      if (!/library\/sql-run\.ts$/.test(imp.spec)) continue
      importers++
      if (r !== WORKER) hits.push(`${r}:${imp.line} 引了 sql-run：它同步执行，死循环会冻住这个进程`)
    }
  }
  const { sf } = tsFile(join(ROOT, RUN))
  let opens = 0
  let authorized = 0
  const visit = (node) => {
    if (ts.isNewExpression(node) && node.expression.getText(sf) === 'DatabaseSync') {
      opens++
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      if (!/\breadOnly:\s*true\b/.test(node.arguments?.[1]?.getText(sf) ?? '')) hits.push(`${RUN}:${line} 打开库没写 readOnly: true`)
    }
    if (ts.isCallExpression(node) && /\.setAuthorizer$/.test(node.expression.getText(sf))) authorized++
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (authorized === 0) hits.push(`${RUN} 没有 setAuthorizer：用户能读到底表`)
  const idle = opens === 0 || importers === 0
  add({
    id: 67,
    title: '用户写的 SQL 只有一条路：只读打开、过授权、只在 `electron/sql-worker.ts` 那个能杀掉的进程里跑',
    method: 'TypeScript AST：扫 src+electron 谁 import `library/sql-run.ts`（只许 sql-worker）；sql-run 里每个 `new DatabaseSync` 的选项含 `readOnly: true`，且调用过 `setAuthorizer`',
    scope: `src/**＋electron/**（${srcFiles.length + electronFiles.length} 个文件，${importers} 处引用，${opens} 处打开）`,
    whitelist: '无（单测直接调用不在扫描范围）',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到执行器或它的引用者：文件改名了，本条在空转'] : hits,
    note: '漏了都不报错：放错进程平时一切正常，只有写出死循环那天窗口冻死或存不了盘。反证：windows.ts 引 runUserSql ⇒ 报该行；删 readOnly 或 setAuthorizer ⇒ 各报一条；还原即绿。绕过手法由 tests/sql-run.test.ts 钉',
  })
}

/* [84] 查询结果只当文字画：每一格都可能是用户贴进笔记的标签 */
{
  const dir = 'src/ui/query'
  const files = srcFiles.filter((f) => /\/ui\/query\/sql[^/]*\.ts$/.test(`/${rel(f)}`))
  const RAW = /^(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment|parseFromString|srcdoc)$/
  const hits = []
  let texts = 0
  for (const f of files) {
    const { sf } = tsFile(f)
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const name = ts.isPropertyAccessExpression(node) ? node.name.text : node.argumentExpression.getText(sf).replace(/['"`]/g, '')
        if (name === 'textContent') texts++
        if (RAW.test(name)) hits.push(`${rel(f)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 用了 ${name}：笔记里的标签会真的跑起来`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  const idle = files.length === 0 || texts === 0
  add({
    id: 84,
    title: '查询结果只当文字画，不拼 HTML',
    method: 'TypeScript AST：`ui/query/sql*.ts` 里不许访问 innerHTML／outerHTML／insertAdjacentHTML／setHTMLUnsafe／createContextualFragment／parseFromString／srcdoc',
    scope: `${dir}/sql*.ts（${files.length} 个文件，${texts} 处 textContent）`,
    whitelist: '无（图标走 createIcon，不在这几个文件里拼）',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到画结果的文件或 textContent：改名了，本条在空转'] : hits,
    note: '结果的每一格都来自笔记正文，剪藏来的网页片段拼成 HTML 就会执行。反证：sql-result.ts 把 textContent 换成 innerHTML ⇒ 报该行；还原即绿',
  })
}

/* [86] 图表只有一条路：引擎按需加载，配置先过名单 */
{
  const ENGINE = 'src/ui/query/sql-chart-engine.ts'
  const DRAW = 'src/ui/query/sql-chart.ts'
  const READ = 'src/core/query/sql-chart.ts'
  const hits = []
  let imports = 0
  let sets = 0
  for (const f of srcFiles) {
    const r = rel(f)
    const { sf } = tsFile(f)
    const at = (node) => `${r}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
    const visit = (node) => {
      const spec = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier ? node.moduleSpecifier.text : null
      const lazy = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? (node.arguments[0]?.text ?? '') : null
      const from = spec ?? lazy
      if (from !== null && /^echarts(\/|$)/.test(from)) {
        imports++
        if (r !== ENGINE) hits.push(`${at(node)} 直接引了 ${from}：只许 ${ENGINE} 引`)
      }
      if (from !== null && /sql-chart-engine\.ts$/.test(from) && (r !== DRAW || spec !== null)) hits.push(`${at(node)} 静态引了图表引擎：半兆代码会进首屏`)
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'setOption') {
        sets++
        if (r !== DRAW || node.arguments[0]?.getText(sf) !== 'full.option') hits.push(`${at(node)} 配置没过 chartOptionOf 就交给了引擎`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  const reader = blankComments(readFileSync(join(ROOT, READ), 'utf8'))
  if (!/\brenderMode: 'richText'/.test(reader)) hits.push(`${READ} 没写死 renderMode: 'richText'：浮窗提示会按 HTML 拼笔记里的字`)
  const drawer = blankComments(readFileSync(join(ROOT, DRAW), 'utf8'))
  if (!/const full = chartOptionOf\(/.test(drawer)) hits.push(`${DRAW} 的 full 不是 chartOptionOf 给的`)
  const resizes = drawer.match(/\.resize\(/g)?.length ?? 0
  const guarded = /if \([^)]*\bwidth === drawnWidth\) return\s+drawnWidth = width\s+engine\?\.resize\(/.test(drawer) && /engine = mountEngine\(el\)\s+drawnWidth = el\.clientWidth/.test(drawer)
  if (!/\bstill: matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches,/.test(drawer)) hits.push(`${DRAW} 的 still 没只看系统的减少动态效果：动效档位默认就是「克制」，拿它判断等于谁都看不到动画`)
  if (resizes !== 1 || !guarded) hits.push(`${DRAW} 重画前没先比宽度：观察器一挂上就会叫一次，入场动画会被截掉`)
  const idle = imports === 0 || sets === 0
  add({
    id: 86,
    title: '图表只有一条路：引擎按需加载，配置先过 `chartOptionOf`，浮窗不拼 HTML，入场动画不被截掉',
    method: 'TypeScript AST：echarts 只许 sql-chart-engine.ts 引，它只许被 sql-chart.ts 用 `import()` 加载；`setOption` 只许在 sql-chart.ts 里吃 chartOptionOf 的结果；core 里写死 richText；sql-chart.ts 唯一的 `.resize()` 前先比画过的宽度，动不动只看系统设置',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，${imports} 处引用，${sets} 处 setOption）`,
    whitelist: '无',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到 echarts 引用或 setOption：改名了，本条在空转'] : hits,
    note: '配置写在笔记里，可能来自别人：不过名单就能带进联网图片与 HTML。反证：sql-chart.ts 改静态引、setOption 直接吃 option、richText 改 html、去掉宽度比较、挂引擎后不记宽度 ⇒ 各报一条；还原即绿',
  })
}

/* [87] 让 AI 写代码的那几个模块碰不到笔记内容与查询结果 */
{
  const files = srcFiles.filter((f) => /^src\/core\/ai\/[a-z]+-writer\.ts$/.test(rel(f)))
  const hits = []
  let asks = 0
  for (const f of files) {
    const { sf } = tsFile(f)
    const at = (node) => `${rel(f)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
    for (const imp of importsOf(sf)) if (/\/(?:model|kb|storage|search)\//.test(imp.spec)) hits.push(`${rel(f)}:${imp.line} 引了 ${imp.spec}：这里能拿到笔记内容`)
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node)) {
        if (/^(?:rows|columns)$/.test(node.name.text)) hits.push(`${at(node)} 读了查询结果的 ${node.name.text}：试跑只看成没成`)
        if (node.name.text === 'ask') asks++
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  const idle = files.length === 0 || asks === 0
  add({
    id: 87,
    title: '让 AI 写代码时，笔记内容与查询结果不进提示词',
    method: 'TypeScript AST：`src/core/ai/*-writer.ts` 不许引 model／kb／storage／search，也不许读查询回复的 rows／columns',
    scope: `src/core/ai/*-writer.ts（${files.length} 个文件，${asks} 处提问）`,
    whitelist: '无：标签名与字段名由装配层挑好递进来',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到 writer 或提问：改名了，本条在空转'] : hits,
    note: '界面上写着「不发笔记内容」。试跑的结果就在手边，顺手拼进提示词不会报错，却让那句话变成假的。反证：把 reply.rows 拼进失败原因、或引 model.ts ⇒ 各报一行；还原即绿',
  })
}

/* [88] HTML 块：一个 iframe 文档框 + 自定义协议 + 一条 postMessage 桥，不许回到 <webview> */
{
  const read = (p) => blankComments(readFileSync(join(ROOT, p), 'utf8'))
  const main = read('electron/main.ts')
  const widget = read('electron/widget.ts')
  const shared = read('src/core/widget/widget.ts')
  const projection = read('src/view/editor/code-projections/widget.ts')
  const gates = [
    [widget, /protocol\.handle\(WIDGET_SCHEME/, 'electron/widget.ts 没注册 HTML 块协议'],
    [widget, /ipcMain\.handle\('qua:widget\/put'/, 'electron/widget.ts 没收代码页'],
    [widget, /ipcMain\.handle\('qua:widget\/file'/, 'electron/widget.ts 没收文件来源'],
    [widget, /ipcMain\.handle\('qua:widget\/fetch'/, 'electron/widget.ts 没接网络桥'],
    [main, /registerWidget\(\)/, 'electron/main.ts 没注册 HTML 块协议与 IPC'],
    [shared, /window\.qua/, 'core/widget/widget.ts 没注入 window.qua 运行时'],
    [projection, /createElement\('iframe'\)/, 'HTML 块没用 iframe 文档框'],
    [projection, /postMessage/, 'HTML 块桥没走 postMessage'],
    [projection, /blk-widget-allow/, 'HTML 块没有显式信任提示'],
  ]
  const banned = [
    [projection, /createElement\('webview'\)/, 'HTML 块投影又回去了 <webview>'],
    [main, /guardWidgetGuests/, 'electron/main.ts 还挂着旧的 webview HTML 块闸'],
    [widget, /session\.fromPartition|WIDGET_PARTITION/, 'electron/widget.ts 又给 webview 开会话'],
  ]
  const hits = [
    ...gates.filter(([src, re]) => !re.test(src)).map(([, , why]) => why),
    ...banned.filter(([src, re]) => re.test(src)).map(([, , why]) => why),
  ]
  add({
    id: 88,
    title: 'HTML 块：iframe 文档框、自定义协议与显式信任提示，不许回到 <webview>',
    method: '去注释后逐条核对 electron/{main,widget}.ts、core/widget 与 code-projections/widget.ts 的接线与禁令',
    scope: 'electron/{main,widget}.ts＋src/core/widget/widget.ts＋src/view/editor/code-projections/widget.ts（4 个文件）',
    whitelist: '无',
    hits: hits.length,
    detail: hits,
    note: 'HTML 块从 webview 收敛成 iframe 文档框，能力由 postMessage 桥与显式提醒承担。少一条协议/IPC/提示或偷回 webview 会让「原生感」与提示形状静默退化。反证：把 iframe 改回 webview、删掉 put 的 IPC handler ⇒ 各报一条；还原即绿',
  })
}

/* [89] 行表读只有一个入口：blockEl 自带回退，其他代码只许调它 */
{
  const file = 'src/view/editor/editor.ts'
  const { sf } = tsFile(join(ROOT, file))
  let blockEl = null
  const collect = (node) => {
    if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name) && node.name.text === 'blockEl') blockEl = node
    ts.forEachChild(node, collect)
  }
  collect(sf)
  let reads = 0
  let inBlockEl = 0
  const hits = []
  const scan = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text
      const obj = node.expression.expression
      if ((method === 'get' || method === 'has') && ts.isPropertyAccessExpression(obj) && obj.name.text === 'rowEls') {
        reads++
        const inside = blockEl !== null && node.pos >= blockEl.pos && node.end <= blockEl.end
        if (inside) inBlockEl++
        else {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          hits.push(`${file}:${line} 直接读 rowEls：改用 blockEl（行表未登记时它会按本编辑岛判据回退）`)
        }
      }
    }
    ts.forEachChild(node, scan)
  }
  scan(sf)
  if (blockEl === null || reads === 0 || inBlockEl === 0) hits.push('没扫到 blockEl 里的行表读取：函数改名或回退被删，本条在空转')
  add({
    id: 89,
    title: '行表只有 blockEl 一个读入口：未登记时按本编辑岛判据回退',
    method: 'TS AST 扫 editor.ts 里所有 rowEls.get／rowEls.has 调用，只许出现在 blockEl 方法体内；并确认 blockEl 真读行表、文件里真读到',
    scope: `${file}（${reads} 处行表读取，blockEl 内 ${inBlockEl} 处）`,
    whitelist: 'blockEl 内；写侧 resetRowEls／setRowEl／dropRowEl 与 scanRowEls 不在扫描面',
    hits: hits.length,
    detail: hits,
    note: '侧槽窗口先建编辑器后挂 DOM，行表可为空而 DOM 里已有行；另写一个只读行表的查找会让标签传播静默跳过、等防抖重载才补，用户看到首笔编辑整块刷新。反证：另加一句 this.rowEls?.get(id) ⇒ 报该处；等价改写成 this.blockEl(id) ⇒ 绿；还原即绿',
  })
}

/* [90] 显示名传播只做原地补丁：不重建行/身体宿主 */
{
  const targets = ['patchLabels', 'renderLabelSources', 'renderLabelTargets']
  const forbidden = new Set([
    'renderBlock',
    'renderAll',
    'applyWindow',
    'refreshWindow',
    'reloadFromStore',
    'adoptRowContent',
    'makeBlockEl',
    'renderRows',
    'replaceWith',
  ])
  const found = new Map()
  let calls = 0
  const hits = []
  for (const f of walk(join(ROOT, 'src'), ['.ts'])) {
    const { sf } = tsFile(f)
    const scan = (node) => {
      if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name) && targets.includes(node.name.text) && node.body) {
        const name = node.name.text
        found.set(name, (found.get(name) ?? 0) + 1)
        const body = (child) => {
          if (ts.isCallExpression(child)) {
            calls++
            const callee = ts.isIdentifier(child.expression)
              ? child.expression.text
              : ts.isPropertyAccessExpression(child.expression)
                ? child.expression.name.text
                : ''
            if (forbidden.has(callee)) {
              const line = sf.getLineAndCharacterOfPosition(child.getStart(sf)).line + 1
              hits.push(`${rel(f)}:${line} ${name} 调了 ${callee}：显示名传播只许原地补丁，整行重建会搬身体宿主并重载 iframe`)
            }
          }
          ts.forEachChild(child, body)
        }
        ts.forEachChild(node.body, body)
      }
      ts.forEachChild(node, scan)
    }
    scan(sf)
  }
  for (const t of targets) if ((found.get(t) ?? 0) === 0) hits.push(`没扫到 ${t}：改名后本条在空转`)
  add({
    id: 90,
    title: '显示名传播只做原地补丁：不重建行与身体宿主',
    method: `TS AST 扫 ${targets.join('／')} 方法体的所有调用，禁止 ${[...forbidden].join('／')}`,
    scope: `src/**/*.ts（${found.size}/${targets.length} 个入口，扫到 ${calls} 次调用）`,
    whitelist: '无；原地补丁 patchRowLabelsInPlace／patchRowText 与常规对账不在禁令里',
    hits: hits.length,
    detail: hits,
    note: '改标题/改名在别的视图里曾走整行重建：缓存 iframe 身体搬家（父节点变化 ⇒ 重新加载），查询体/媒体体也白搬。传播只补标签/正文，属性与结构交给常规 reconcileRows。反证：patchLabels 里加 if (false) this.renderBlock(id) ⇒ 报该处；换成 this.patchRowText(...) ⇒ 绿；还原即绿',
  })
}

/* [91] AI 提示词/技能正文里点名的命令必须是命令表里注册的 */
{
  const commandNames = new Set()
  const collectCommandNames = (file, varName, prop) => {
    const { sf } = tsFile(join(ROOT, file))
    const visit = (n) => {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === varName &&
        n.initializer &&
        ts.isArrayLiteralExpression(n.initializer)
      ) {
        for (const el of n.initializer.elements) {
          if (!ts.isObjectLiteralExpression(el)) continue
          for (const p of el.properties) {
            if (!ts.isPropertyAssignment(p)) continue
            const pn = p.name
            const key = ts.isIdentifier(pn) || ts.isStringLiteral(pn) || ts.isNoSubstitutionTemplateLiteral(pn) ? pn.text : ''
            if (key === prop && ts.isStringLiteral(p.initializer) && p.initializer.text.startsWith('core.')) {
              commandNames.add(p.initializer.text)
            }
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  collectCommandNames('src/core/commands/decls.ts', 'COMMANDS', 'name')
  collectCommandNames('src/core/commands/decls.ts', 'DEV_COMMANDS', 'name')
  collectCommandNames('src/core/api/contract.ts', 'API_COMMAND_OPS', 'command')

  const compatFiles = new Map([
    ['src/core/views/dock.ts', '退役命令 id 过滤清单（兼容旧布局，不是提示词）'],
    ['src/ui/overlay/layers.ts', '动态拼命令前缀 core.anno/set- 与 core.anno/toggle-（不是完整命令名）'],
  ])
  const promptFiles = [
    ...walk(join(ROOT, 'src'), ['.ts']),
    ...walk(join(ROOT, 'electron'), ['.ts']),
  ].filter((f) => !compatFiles.has(rel(f)))
  const tokenRe = /\bcore\.[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*/g
  const hits = []
  let tokens = 0
  for (const f of promptFiles) {
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateHead(n) ||
        ts.isTemplateMiddle(n) ||
        ts.isTemplateTail(n)
      ) {
        const text = n.text
        for (const m of text.matchAll(tokenRe)) {
          tokens++
          if (!commandNames.has(m[0])) {
            const before = text.slice(0, m.index)
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 + (before.match(/\n/g)?.length ?? 0)
            hits.push(`${rel(f)}:${line} 提示词点名「${m[0]}」，但命令表里没有注册它`)
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  if (commandNames.size === 0 || promptFiles.length === 0 || tokens === 0) {
    hits.push(`没扫到命令声明或提示词命令 token：${commandNames.size} 条命令／${promptFiles.length} 个文件／${tokens} 个 token（本条在空转）`)
  }
  add({
    id: 91,
    title: '源码中的命令字面量都必须是命令表里注册的命令（含 AI 提示词/技能正文）',
    method: 'TS AST 扫 src/**/*.ts 与 electron/**/*.ts 的字符串与模板字面量里的 core.<命名空间>/<命令> token，对照 COMMANDS／DEV_COMMANDS／API_COMMAND_OPS 的注册名',
    scope: `${promptFiles.length} 个源码文件（排除 ${compatFiles.size} 个兼容/动态前缀文件：${[...compatFiles.keys()].join('、')}），${commandNames.size} 条已注册命令，扫到 ${tokens} 个命令 token`,
    whitelist: `${[...compatFiles].map(([f, why]) => `${f}：${why}`).join('；')}`,
    hits: hits.length,
    detail: hits,
    note: 'HTML 技能曾把 core.editor/insert-block 写成 core.block/insert-block，模型照着写、qua.run 才在运行时报未注册。范围放到全部源码字符串（不只提示词目录）：能力表单、契约描述、内置技能、错误文案与代码里的命令字面量都认同一份命令表。反证：把示例改回 core.block/insert-block ⇒ 报该行；写成已注册的 core.block/delete ⇒ 绿；还原即绿',
  })
}

/* [92] HTML 块的网页/请求地址只用通用 http(s) 判据，不用严格端点判据 */
{
  const widgetFiles = [
    'src/core/widget/widget.ts',
    'src/app/wiring/widget-blocks.ts',
    'src/core/infra/media-input.ts',
    'src/core/infra/remote-media.ts',
    'src/core/infra/video-link.ts',
    'src/core/markdown/map.ts',
    'src/view/editor/clipboard-html.ts',
    'src/view/editor/code-projections/widget.ts',
    'src/view/link-favicons.ts',
    'src/app/wiring/assets.ts',
    'electron/widget.ts',
    'electron/main.ts',
    'electron/video.ts',
    'electron/link-title.ts',
    'electron/link-favicon.ts',
    'electron/updates/pick.ts',
  ]
  const forbidden = new Set(['isHttpUrl', 'parseStrictHttpUrl'])
  const allowed = new Set(['isHttpUrlAddress', 'parseHttpUrl', 'checkExternalUrl'])
  const hits = []
  const seenAllowed = new Set()
  let allowedRefs = 0
  let forbiddenRefs = 0
  for (const file of widgetFiles) {
    const { sf } = tsFile(join(ROOT, file))
    const visit = (n) => {
      if (ts.isIdentifier(n) && (allowed.has(n.text) || forbidden.has(n.text))) {
        if (allowed.has(n.text)) {
          allowedRefs++
          seenAllowed.add(file)
        } else {
          forbiddenRefs++
          const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
          hits.push(`${file}:${line} 用了严格端点判据 ${n.text}：网页/请求地址要允许路径、查询参数与片段，改用 isHttpUrlAddress（或 parseHttpUrl）`)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  for (const file of widgetFiles) {
    if (!seenAllowed.has(file)) hits.push(`${file} 没走通用 http(s) 地址判据（isHttpUrlAddress／parseHttpUrl）：不要另写宽容或严格的判断`)
  }
  add({
    id: 92,
    title: '网页/请求地址只用通用 http(s) 判据，不用严格端点判据',
    method: 'TS AST 扫网页与请求地址消费面（HTML 块、媒体输入、链接粘贴/Markdown、外链打开、标题/图标抓取、更新包等）的 URL 判据标识符：禁止 isHttpUrl／parseStrictHttpUrl，要求出现 isHttpUrlAddress／parseHttpUrl／checkExternalUrl',
    scope: `${widgetFiles.length} 个文件，通用判据引用 ${allowedRefs} 处，严格端点判据引用 ${forbiddenRefs} 处`,
    whitelist: '无；严格端点判据 parseStrictHttpUrl 只留给 base URL／端点配置，不用于 fetch、网页来源或外链打开',
    hits: hits.length,
    detail: hits,
    note: 'qua.fetch 与 HTML 网址来源曾误用严格端点判据：https://api.example.com/items?limit=10 被判成「url 必须是 http(s) 地址」，AI 生成的请求直接失败；同类的网页打开、媒体输入、链接粘贴、标题/图标抓取、更新包、卡片来源输入也都只许走通用判据或 checkExternalUrl。反证：把任一文件的通用判据换回 isHttpUrl ⇒ 报该处；换成 parseHttpUrl(...) !== null ⇒ 绿；还原即绿',
  })
}

/* [93] 源码与提示词里点名的 window.qua 方法必须在客户端 API 目录里 */
{
  const { sf: widgetSf } = tsFile(join(ROOT, 'src/core/widget/widget.ts'))
  const apiNames = new Set()
  const collectApi = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'WIDGET_API_METHODS' && n.initializer) {
      let init = n.initializer
      if (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) init = init.expression
      if (ts.isArrayLiteralExpression(init)) {
        for (const el of init.elements) {
          if (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)) apiNames.add(el.text)
        }
      }
    }
    ts.forEachChild(n, collectApi)
  }
  collectApi(widgetSf)
  const scanFiles = [...walk(join(ROOT, 'src'), ['.ts']), ...walk(join(ROOT, 'electron'), ['.ts'])]
  const tokenRe = /\bqua\.([a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)?)\(/g
  const hits = []
  let tokens = 0
  for (const f of scanFiles) {
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateHead(n) ||
        ts.isTemplateMiddle(n) ||
        ts.isTemplateTail(n)
      ) {
        const text = n.text
        for (const m of text.matchAll(tokenRe)) {
          tokens++
          if (!apiNames.has(m[1])) {
            const before = text.slice(0, m.index)
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 + (before.match(/\n/g)?.length ?? 0)
            hits.push(`${rel(f)}:${line} 点名的 qua.${m[1]}( 不在 WIDGET_API_METHODS 里`)
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  if (apiNames.size === 0 || tokens === 0) hits.push(`没扫到 WIDGET_API_METHODS 或 qua 调用 token：${apiNames.size} 个方法／${tokens} 个 token（本条在空转）`)
  add({
    id: 93,
    title: '提示词与错误文案里点名的 window.qua 方法必须在客户端 API 目录里',
    method: 'TS AST 读取 WIDGET_API_METHODS，再扫 src/electron 的字符串与模板字面量里的 qua.<方法>( token',
    scope: `${scanFiles.length} 个源码文件，${apiNames.size} 个客户端 API 方法，扫到 ${tokens} 个 qua 调用 token`,
    whitelist: '无；提示词/错误文案里写出来的方法名必须是客户端真实有的方法',
    hits: hits.length,
    detail: hits,
    note: 'HTML 技能的 window.qua 说明与错误文案是 AI 与用户的接口文档；写错方法名与写错命令名同类（模型会照抄，运行时才报错）。新增客户端方法时同步 WIDGET_API_METHODS 与 runtimeScript。反证：把提示词里 qua.fetch 改成 qua.missing ⇒ 报该行；改回真实方法 qua.query ⇒ 绿；还原即绿',
  })
}

/* [94] 隔离页面（HTML 块/插件面板）提示词与基础样式里的 --ui-* 变量必须在 PANEL_TOKENS 里 */
{
  const { sf: panelSf } = tsFile(join(ROOT, 'src/core/plugin/panel.ts'))
  const panelTokens = new Set()
  const collectTokens = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'PANEL_TOKENS' && n.initializer) {
      let init = n.initializer
      if (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) init = init.expression
      if (ts.isArrayLiteralExpression(init)) {
        for (const el of init.elements) if (ts.isStringLiteral(el)) panelTokens.add(el.text)
      }
    }
    ts.forEachChild(n, collectTokens)
  }
  collectTokens(panelSf)
  const scanFiles = [
    ...walk(join(ROOT, 'src/core/fixtures'), ['.ts']),
    ...walk(join(ROOT, 'src/core/ai'), ['.ts']),
    join(ROOT, 'src/core/widget/widget.ts'),
  ]
  const tokenRe = /--ui-[a-z0-9-]+/g
  const hits = []
  let tokens = 0
  for (const f of scanFiles) {
    const { sf } = tsFile(f)
    const visit = (n) => {
      if (
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateHead(n) ||
        ts.isTemplateMiddle(n) ||
        ts.isTemplateTail(n)
      ) {
        const text = n.text
        for (const m of text.matchAll(tokenRe)) {
          tokens++
          if (!panelTokens.has(m[0])) {
            const before = text.slice(0, m.index)
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 + (before.match(/\n/g)?.length ?? 0)
            hits.push(`${rel(f)}:${line} 提到 ${m[0]}，但 PANEL_TOKENS 没注入给隔离页面`)
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  if (panelTokens.size === 0 || tokens === 0) hits.push(`没扫到 PANEL_TOKENS 或 --ui-* token：${panelTokens.size} 个变量／${tokens} 个 token（本条在空转）`)
  add({
    id: 94,
    title: '隔离页面（HTML 块/插件面板）提示词与基础样式里的 --ui-* 变量必须在 PANEL_TOKENS 里',
    method: 'TS AST 读 PANEL_TOKENS，再扫 AI 提示词/技能与 widget.ts 基础样式字符串里的 --ui-* token',
    scope: `${scanFiles.length} 个隔离页面相关文件，${panelTokens.size} 个注入变量，扫到 ${tokens} 个 --ui-* token`,
    whitelist: '无；提示词承诺的变量必须真的由宿主注入，否则页面里 var(--ui-*) 是空值',
    hits: hits.length,
    detail: hits,
    note: 'HTML 技能曾列了 --ui-canvas／--ui-radius-lg／--ui-line-h，但 PANEL_TOKENS 没注入；页面里 var(--ui-radius-lg) 直接失效且不报错。变量契约只有 PANEL_TOKENS 一份，提示词和基础样式都对齐它。反证：从 PANEL_TOKENS 临时删 --ui-canvas ⇒ 报 html-skill 该行；加回 ⇒ 绿；换成等价的既有变量写法不命中',
  })
}

/* [68] 结果面的批量选择只有一套手势：整条点选走 bindRowPick，渲染器只读选中态 */
{
  const hits = []
  let binds = 0
  const files = walk(join(ROOT, 'src'), ['.ts']).filter((f) => !f.endsWith('row-pick.ts') && !f.endsWith('view-selection.ts'))
  for (const f of files) {
    const src = blankComments(readFileSync(f, 'utf8'))
    binds += [...src.matchAll(/\bbindRowPick\(/g)].length
    if (/\/src\/(view|ui\/views)\//.test(f.replaceAll('\\', '/'))) {
      for (const m of src.matchAll(/\b(?:rowSelection|selection)\??!?\.(?:pick|toggle|extendTo)\(/g))
        hits.push(`${rel(f)}:${src.slice(0, m.index).split('\n').length} 渲染器自己改选择：${m[0]}`)
    }
  }
  for (const f of cssFiles) {
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/\.(?:blk-sel|tv-sel|vcard-sel)\b/g))
      hits.push(`${rel(f)}:${src.slice(0, m.index).split('\n').length} 逐行复选框的样式：${m[0]}`)
  }
  add({
    id: 68,
    title: '反链与查询结果不画逐行复选框；批量点选只走 `bindRowPick`',
    method: '扫 src/view、src/ui/views 里对选择态的写（pick／toggle／extendTo），以及全部 css 里旧的逐行勾选类名',
    scope: `src/**/*.ts（${files.length} 个文件，${binds} 处 bindRowPick）＋ ${cssFiles.length} 个 css`,
    whitelist: '无（row-pick.ts 与 view-selection.ts 是手势与状态本身）',
    hits: binds < 2 ? 1 : hits.length,
    detail: binds < 2 ? ['bindRowPick 的接入点少于两处：反链面板或查询宿主脱了钩，本条在空转'] : hits,
    note: '大纲、表格、卡片曾各画一颗复选框、各写一套点选；反证：给 view-table.ts 加一句 `this.deps.selection?.pick(id)`、给 css 加 `.tv-sel {}` ⇒ 各报一行；还原即绿',
  })
}

/* [69] 看得见结果的条件编辑改了就生效：写筛选／查询条件的那几处必须是 live */
{
  const hits = []
  let sites = 0
  for (const f of walk(join(ROOT, 'src'), ['.ts'])) {
    const src = blankComments(readFileSync(f, 'utf8'))
    for (const m of src.matchAll(/\b(?:new QueryTree|openSpecPopover)\(/g)) {
      const open = m.index + m[0].length - 1
      let depth = 0
      let end = open
      for (; end < src.length; end++) {
        if (src[end] === '(') depth++
        if (src[end] === ')' && --depth === 0) break
      }
      const body = src.slice(open, end)
      // 界面层自己开的条件编辑都挨着结果；装配层的弹层看它写哪条命令
      const beside = m[0].startsWith('new') && /\/src\/ui\//.test(f.replaceAll('\\', '/'))
      if (!beside && !/'core\.(?:query\/set-spec|view\/set-filter|mount\/set-derived-lens)'/.test(body)) continue
      sites++
      if (!/\blive: true\b/.test(body)) hits.push(`${rel(f)}:${src.slice(0, m.index).split('\n').length} 写了条件却还要按「应用」`)
    }
  }
  add({
    id: 69,
    title: '看得见结果的条件编辑改了就生效，不另设「应用」',
    method: '扫每一处 `new QueryTree(`／`openSpecPopover(` 的实参：在界面层开的、或里面写了 set-spec／set-filter／set-derived-lens 的，必须带 `live: true`',
    scope: `src/**/*.ts（${sites} 处写筛选或查询条件）`,
    whitelist: '自动化条件与中心大纲筛选不写这三条命令：半套自动化条件会真的跑起来，仍按「应用」',
    hits: sites === 0 ? 1 : hits.length,
    detail: sites === 0 ? ['一处都没扫到：命令改名了，本条在空转'] : hits,
    note: '同一张面板里有的点了就变、有的要再按一次「应用」，用户会以为没生效。反证：删掉 openViewSlice 的 `live: true` ⇒ 报该处；还原即绿',
  })
}

/* [72] 拖拽与侧槽的动效各只有一份：跟手走 Follower，侧槽开合走 withDockMotion，时长取 token */
{
  const hits = []
  const ts = walk(join(ROOT, 'src'), ['.ts'])
  const at = (src, i) => src.slice(0, i).split('\n').length
  // 手上拿着东西的几处：少一处接上，就又有一种贴死在指针上的拖法
  const HELD = ['src/view/editor/drag-room.ts', 'src/view/editor/drag-ghost.ts', 'src/ui/doctree/doc-tree-face.ts', 'src/ui/query/row-drag.ts', 'src/ui/library/folder-face.ts']
  for (const p of HELD) {
    const f = join(ROOT, p)
    if (!existsSync(f) || !/new Follower\(/.test(blankComments(readFileSync(f, 'utf8')))) hits.push(`${p} 没有接 Follower：手上的东西会贴死在指针上`)
  }
  // 块要更跟手；卡片盒保持原来的分量
  for (const p of ['src/view/editor/drag-room.ts', 'src/view/editor/drag-ghost.ts']) if (!/new Follower\([\s\S]{0,200}?HAND_SPRING\)/.test(readFileSync(join(ROOT, p), 'utf8'))) hits.push(`${p} 的 Follower 没用 HAND_SPRING：拖块会掉回慢的那根弹簧`)
  if (/HAND_SPRING/.test(readFileSync(join(ROOT, 'src/ui/library/folder-face.ts'), 'utf8'))) hits.push('src/ui/library/folder-face.ts 用了 HAND_SPRING：卡片盒的手感不该跟着块变')
  let docks = 0
  for (const f of ts) {
    const src = blankComments(readFileSync(f, 'utf8'))
    for (const m of src.matchAll(/\.style\.(?:transform|translate)\s*=[^\n]*\bclient[XY]\b/g)) hits.push(`${rel(f)}:${at(src, m.index)} 位移直接写成指针坐标，该走 Follower`)
    for (const m of src.matchAll(/(?<!function )\bapplyDockVisibility\(/g)) {
      docks++
      const open = src.lastIndexOf('withDockMotion(', m.index)
      if (open < 0 || /\n {2}\}/.test(src.slice(open, m.index))) hits.push(`${rel(f)}:${at(src, m.index)} 改侧槽开合没包在 withDockMotion 里：会直切`)
    }
  }
  let rules = 0
  for (const f of cssFiles) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    for (const m of src.matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
      if (!/drag-(?!shield)|dragging|-ghost|libf-(?:fly|away|incoming)|data-lifted|#dock-(?:left|right)\b|\.dock\[data-moving/.test(m[1])) continue
      rules++
      const raw = /(?:transition|animation)[^:;]*:[^;]*?\b(\d+(?:\.\d+)?m?s)\b/.exec(m[2])
      if (raw) hits.push(`${rel(f)}:${at(src, m.index + m[1].length)} ${m[1].trim().replace(/\s+/g, ' ').slice(0, 60)}：时长写死 ${raw[1]}，该用 --ui-dur-*`)
    }
  }
  const idle = docks === 0 || rules < 10
  add({
    id: 72,
    title: '拖拽与侧槽的动效各只有一份：跟手走 `Follower`，开合走 `withDockMotion`，时长取 `--ui-dur-*`',
    method: '五处拖拽必须 `new Follower(`；`style.transform` 不许直接写 clientX／clientY；`applyDockVisibility(` 只在 `withDockMotion(` 里调；拖拽与侧槽选择器的 transition／animation 不许写死时长',
    scope: `src/**/*.ts（${ts.length} 个文件，${docks} 处改侧槽开合）＋ ${cssFiles.length} 个 css（${rules} 条相关规则）`,
    whitelist: '系统拖影（页签、文件、入口按钮）由操作系统画，管不到；落定高亮 data-drop-land 是提示停留多久，不是动作时长',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到侧槽开合或相关样式：改名了，本条在空转'] : hits,
    note: '块曾贴死在指针上，资料库的卡却用弹簧追，停手时一个晃一个不晃',
  })
}

/* [73] 入口按钮的角标不伸出按钮：装它的入口条会裁切 */
{
  const hits = []
  let badges = 0
  for (const f of cssFiles) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    for (const m of src.matchAll(/([^{};]*\.(?:pin-btn|topbar-btn)[^{};]*::(?:before|after)[^{};]*)\{([^{}]*)\}/g)) {
      badges++
      const out = /(?:^|[;\s])(?:top|right|bottom|left|inset[a-z-]*):\s*[^;]*-(?:\d|\.)/.exec(m[2])
      if (out) hits.push(`${rel(f)}:${src.slice(0, m.index + m[1].length).split('\n').length} ${m[1].trim()}：${out[0].trim()}`)
    }
  }
  add({
    id: 73,
    title: '顶栏入口按钮的角标不伸出按钮',
    method: '`.pin-btn`／`.topbar-btn` 的伪元素里，top／right／bottom／left／inset 出现负值 ⇒ 命中',
    scope: `src/**/*.css（${cssFiles.length} 个文件，${badges} 处伪元素）`,
    whitelist: '无',
    hits: badges === 0 ? 1 : hits.length,
    detail: badges === 0 ? ['一处角标都没扫到：类名改了，本条在空转'] : hits,
    note: '入口条 overflow: hidden，伸出去的那一截看不见',
  })
}

/* [74] 窗口外框推不动；右槽换面孔不和滑动叠在一起 */
{
  const hits = []
  let shells = 0
  for (const f of cssFiles) {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    for (const m of src.matchAll(/(?:^|\})\s*#app\s*\{([^{}]*)\}/g)) {
      const flow = /overflow(?:-x)?:\s*([a-z]+)/.exec(m[1])
      if (!flow) continue
      shells++
      if (flow[1] !== 'clip') hits.push(`${rel(f)}:${src.slice(0, m.index + m[0].indexOf(flow[0])).split('\n').length} #app 的 overflow 是 ${flow[1]}：里面一抢焦点，整个窗口会被横着推走`)
    }
  }
  const p = 'src/app/wiring/docks.ts'
  const src = blankComments(readFileSync(join(ROOT, p), 'utf8'))
  const bodyOf = (name) => new RegExp(`\\n  function ${name}\\([^\\n]*\\{\\n([\\s\\S]*?)\\n  \\}\\n`).exec(src)?.[1] ?? null
  let surfaces = 0
  const open = bodyOf('openAssistantDock')
  if (open !== null) {
    surfaces++
    const face = open.indexOf('slot.surface =')
    const slot = open.indexOf("deps.setDockOpen('right', true)")
    if (face < 0 || slot < 0 || face > slot) hits.push(`${p} openAssistantDock：先开槽后挂系统面，入场量到的是原来的卡片`)
  }
  const close = bodyOf('closeAssistantDock')
  if (close !== null) {
    surfaces++
    const slot = close.indexOf("deps.setDockOpen('right', false)")
    const face = close.indexOf('delete slot.surface')
    if (face >= 0 && (slot < 0 || face < slot)) hits.push(`${p} closeAssistantDock：关槽前先摘系统面，滑走的那一刻露出的是卡片`)
  }
  const after = bodyOf('clearDockSurfaceAfterSlide')
  if (after !== null) {
    surfaces++
    if (!/\bwhenDockStill\(/.test(after)) hits.push(`${p} clearDockSurfaceAfterSlide：关槽时当场撤系统面，滑走的不会是助手`)
  }
  const ap = 'src/app/wiring/ai-batch.ts'
  const ab = blankComments(readFileSync(join(ROOT, ap), 'utf8'))
  const collapse = /\n  function collapseSide\([^\n]*\{\n([\s\S]*?)\n  \}\n/.exec(ab)?.[1] ?? ''
  if (collapse === '') hits.push(`${ap} collapseSide：找不到关助手的函数，本条在空转`)
  else {
    const slot = collapse.indexOf('.closeDock()')
    const park = collapse.indexOf('parkHidden(')
    if (slot < 0 || (park >= 0 && park < slot)) hits.push(`${ap} collapseSide：先收起卡片再关槽，滑走的那一下是空面`)
  }
  const idle = shells === 0 || surfaces < 3
  add({
    id: 74,
    title: '窗口外框推不动；右槽换面孔不和槽的滑动叠在一起',
    method: '`#app` 的 overflow 必须是 clip；docks.ts 的 openAssistantDock 先挂系统面再开槽、closeAssistantDock 不在关槽前摘系统面、clearDockSurfaceAfterSlide 走 whenDockStill；ai-batch.ts 的 collapseSide 先关槽再 parkHidden',
    scope: `src/**/*.css（${shells} 处外框）＋ ${p}（${surfaces} 处系统面动作）＋ ${ap}`,
    whitelist: '无',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到外框或系统面动作：改名了，本条在空转'] : hits,
    note: '打开助手时整个窗口曾往左窜 349px 再弹回来；收起时滑走的该是助手不是卡片',
  })
}

/* [75] 行里的位移动画要把那一行挪到最后画：不然后面所有行的字一起变灰 */
{
  const hits = []
  let moves = 0
  const css = cssFiles.map((f) => ({ f, src: readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')) }))
  const all = css.map((c) => c.src).join('\n')
  const moving = new Set([...all.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)].filter((m) => /\b(?:transform|translate|scale|rotate)\s*:/.test(m[2])).map((m) => m[1]))
  for (const { f, src } of css) {
    for (const m of src.matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
      const name = /animation(?:-name)?:\s*([\w-]+)/.exec(m[2])?.[1]
      const row = /\.blk(\[data-[\w-]+(?:='[^']*')?\])\s*>/.exec(m[1])?.[1]
      if (!name || !row || !moving.has(name)) continue
      moves++
      const raised = [...all.matchAll(/([^{};]*)\{([^{}]*)\}/g)].some((r) => r[1].trim() === `.blk${row}` && /z-index:\s*var\(--ui-z-(?!plate|rail)/.test(r[2]))
      if (!raised) hits.push(`${rel(f)}:${src.slice(0, m.index + m[1].length).split('\n').length} .blk${row} 里播位移动画 ${name}，但这一行没有抬高 z-index`)
    }
  }
  add({
    id: 75,
    title: '一行里播位移动画，别的行不许跟着变色',
    method: '选择器是 `.blk[data-x] > …`、keyframes 里有 transform 的动画，必须另有一条 `.blk[data-x] { z-index: … }`（高于底板与导轨）',
    scope: `src/**/*.css（${cssFiles.length} 个文件，${moves} 处行内位移动画）`,
    whitelist: '无',
    hits: moves === 0 ? 1 : hits.length,
    detail: moves === 0 ? ['一处行内位移动画都没扫到：选择器写法变了，本条在空转'] : hits,
    note: '动画那一格自成图层，排在它后面画的文字会丢掉彩色平滑；复制一块，下面 25 行一起变灰',
  })
}

/* [77] 换页动效只有一个出口 */
{
  const hits = []
  const p = 'src/app/wiring/pages.ts'
  const src = blankComments(readFileSync(join(ROOT, p), 'utf8'))
  let loads = 0
  for (const m of src.matchAll(/\n  function (\w+)\([^\n]*\{\n([\s\S]*?)\n  \}\n/g)) {
    if (!/\bmainEd\.loadPage\(/.test(m[2])) continue
    loads++
    if (!/\bsettleIn\(\)/.test(m[2])) hits.push(`${p} ${m[1]}：装了一屏新内容却没走 settleIn，这条路换页会直切`)
  }
  const OK = new Set(['src/ui/motion.ts', p, 'src/app/wiring/split.ts', 'src/app/wiring/ai-batch.ts'])
  for (const f of walk(join(ROOT, 'src'), ['.ts'])) if (!OK.has(rel(f)) && /(?<![\w.])arrive\(/.test(blankComments(readFileSync(f, 'utf8')))) hits.push(`${rel(f)} 自己播换页动效：编辑、刷新也会跟着闪`)
  add({
    id: 77,
    title: '换页动效只有一个出口',
    method: 'pages.ts 里调 `mainEd.loadPage(` 的函数必须调 `settleIn()`；`arrive(` 只许出现在 pages／split／ai-batch',
    scope: `src/**/*.ts（${loads} 处装一屏）`,
    whitelist: 'split.ts 是副面板换页签，ai-batch.ts 是右槽已经开着时换成助手',
    hits: loads < 2 ? 1 : hits.length,
    detail: loads < 2 ? ['装一屏的函数少于两处：改名了，本条在空转'] : hits,
    note: '以前只有切页签、且滚动位变了才淡入；点目录、点引用、前进后退都是直切',
  })
}

/* [78] 引述的行不画自己的底，分屏的格子不重复铺纸 */
{
  const hits = []
  const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  const guard = /\n\.blk\[data-quote\] \{([^{}]*)\}/.exec(read('src/styles/blocks.css').replace(/,\n\.blk\[data-quote\] \{/g, ''))
  for (const k of ['background: none', 'border: 0', 'border-radius: 0']) if (!guard?.[1].includes(`${k} !important`)) hits.push(`src/styles/blocks.css .blk[data-quote] 缺 ${k} !important：主题的整行卡片会只框住引述抬头`)
  let panes = 0
  for (const f of cssFiles) {
    for (const m of read(rel(f)).matchAll(/(?:^|[}\n])\s*\.split-pane\s*\{([^{}]*)\}/g)) {
      panes++
      if (/\bbackground(?:-color)?:/.test(m[1])) hits.push(`${rel(f)} .split-pane 又铺了一层底：底下已经是同一张纸，主题的背景会被它盖住`)
    }
  }
  add({
    id: 78,
    title: '引述的行不画自己的底，分屏的格子不重复铺纸',
    method: '`.blk[data-quote]` 必须用 !important 撤掉 background／border／border-radius；`.split-pane` 不许写 background',
    scope: `src/styles/blocks.css ＋ src/**/*.css（${panes} 处 .split-pane）`,
    whitelist: '无',
    hits: panes === 0 ? 1 : hits.length,
    detail: panes === 0 ? ['没扫到 .split-pane：改名了，本条在空转'] : hits,
    note: '引述的抬头与正文是分开的行，整行卡片只框得住抬头，还从最左边压过层级线',
  })
}

/* [70] 结果抬头的刷新不数结果、不扫字段：它跟着每一次按键走 */
{
  const hits = []
  let heads = 0
  const HEAVY = /\b(?:arrangeAxes|lensFields|filterMaterial|conditionSuggest|queryFieldsOf|fieldCoverageOf\w*|groupChoicesOf|displayedDerivedRecords|records|fields)\(/g
  for (const f of walk(join(ROOT, 'src/ui'), ['.ts'])) {
    const src = blankComments(readFileSync(f, 'utf8').replaceAll('\r\n', '\n'))
    for (const m of src.matchAll(/\bprivate paintTools\(\): void \{/g)) {
      heads++
      const end = src.indexOf('\n  }\n', m.index)
      if (end < 0) { hits.push(`${rel(f)}: paintTools end not found`); continue }
      const body = src.slice(m.index, end)
      for (const h of body.matchAll(HEAVY)) hits.push(`${rel(f)}:${src.slice(0, m.index + h.index).split('\n').length} 抬头刷新里全量统计：${h[0]}`)
    }
  }
  add({
    id: 70,
    title: '结果抬头的刷新不数结果、不扫字段',
    method: '扫 src/ui 里每个 `paintTools()` 的函数体：出现取全部结果、字段覆盖率、分组候选的调用 ⇒ 命中',
    scope: `src/ui/**/*.ts（${heads} 处抬头）`,
    whitelist: '无：候选与条数只在面板打开那一刻算',
    hits: heads < 2 ? 1 : hits.length,
    detail: heads < 2 ? ['抬头少于两处：反链面板或查询宿主改名了，本条在空转'] : hits,
    note: '抬头每条库通知都刷新，打字也算一条；为一句悬停提示重算全部结果，库大了每个字都卡。反证：在 paintTools 里调一次 this.arrangeAxes() ⇒ 报该行；还原即绿',
  })
}

/* [71] 设置面板开着时，画面一重画它就跟着重画 */
{
  const hits = []
  const HOSTS = [
    ['src/ui/query/query-view.ts', 'private paintChrome('],
    ['src/ui/chrome/mount-area.ts', 'render(focusHint?: string): void {'],
  ]
  for (const [file, head] of HOSTS) {
    const src = blankComments(readFileSync(join(ROOT, file), 'utf8').replaceAll('\r\n', '\n'))
    const at = src.indexOf(head)
    const end = at < 0 ? -1 : src.indexOf('\n  }\n', at)
    const body = at < 0 || end < 0 ? '' : src.slice(at, end)
    if (body === '') hits.push(`${file} 找不到 ${head}：改名了，本条在空转`)
    else if (!/\bthis\.repaintPanels\(\)/.test(body)) hits.push(`${file}:${src.slice(0, at).split('\n').length} 重画后没有刷新开着的面板`)
  }
  add({
    id: 71,
    title: '设置面板开着时，画面一重画它就跟着重画',
    method: '查询宿主的 `paintChrome` 与反链面板的 `render` 里必须调 `this.repaintPanels()`',
    scope: `${HOSTS.map(([f]) => f).join('、')}（${HOSTS.length} 处宿主）`,
    whitelist: '无',
    hits: hits.length,
    detail: hits,
    note: '漏掉时面板停在旧视图上：从卡片切到表格，「标签」那一项仍按卡片的规矩灰着点不了。反证：删掉 paintChrome 里那一行 ⇒ 报该处；还原即绿',
  })
}

/* [79] 点「筛选」只展开条件，不替用户弹窗、不抢焦点 */
{
  const hits = []
  let sites = 0
  for (const f of walk(join(ROOT, 'src/ui'), ['.ts'])) {
    const src = blankComments(readFileSync(f, 'utf8').replaceAll('\r\n', '\n'))
    for (const m of src.matchAll(/\bprivate toggleConditions\(\): void \{/g)) {
      sites++
      const end = src.indexOf('\n  }\n', m.index)
      if (end < 0) { hits.push(`${rel(f)}: toggleConditions end not found`); continue }
      const body = src.slice(m.index, end)
      for (const h of body.matchAll(/\b(?:startAdd|openAdd|openDirMenu|openPopover|openLens|focus)\(/g)) {
        hits.push(`${rel(f)}:${src.slice(0, m.index + h.index).split('\n').length} 展开条件时顺手弹窗或抢焦点：${h[0]}`)
      }
    }
  }
  add({
    id: 79,
    title: '点「筛选」只展开条件，不弹窗、不抢焦点',
    method: '扫 src/ui 里每个 `toggleConditions()` 的函数体：出现打开浮层、开始添加、移焦点的调用 ⇒ 命中',
    scope: `src/ui/**/*.ts（${sites} 处）`,
    whitelist: '无：要加条件，用户自己点搜索那一行',
    hits: sites < 2 ? 1 : hits.length,
    detail: sites < 2 ? ['少于两处：反链面板或查询宿主改名了，本条在空转'] : hits,
    note: '想看一眼现在按什么筛的，却先被弹窗挡住。反证：在 toggleConditions 末尾加一句 `this.baseTree?.startAdd()` ⇒ 报该行；还原即绿',
  })
}

/* [80] 派生栏的规则只有一个出口：用户改过的规则不能在某条路上被默认规则盖回去 */
{
  const hits = []
  let users = 0
  for (const f of walk(join(ROOT, 'src'), ['.ts'])) {
    const path = rel(f).replaceAll('\\', '/')
    const src = blankComments(readFileSync(f, 'utf8'))
    if (/\bderived(?:BaseOf|QuerySpecOf|RuleOf)\(/.test(src)) users++
    if (path === 'src/core/views/mount.ts') continue
    for (const m of src.matchAll(/\bderivedSpecOf\b/g)) hits.push(`${path}:${src.slice(0, m.index).split('\n').length} 直接读默认规则，漏掉用户改过的那份`)
  }
  add({
    id: 80,
    title: '底部各栏的规则只从 derivedBaseOf／derivedQuerySpecOf 取',
    method: '扫 src：`core/views/mount.ts` 之外出现 `derivedSpecOf` ⇒ 命中',
    scope: `src/**/*.ts（${users} 个文件在取规则）`,
    whitelist: 'src/core/views/mount.ts（默认规则自己的家）',
    hits: users < 3 ? 1 : hits.length,
    detail: users < 3 ? ['取规则的文件少于三个：函数改名了，本条在空转'] : hits,
    note: '结果、分页候选、计数各取一次规则，漏一处就是「条件改了，结果还是旧的」。反证：把 derived-stream 的 derivedBaseOf 换成 derivedSpecOf ⇒ 报该行；还原即绿',
  })
}

/* [81] 栏名后面不写条数；排序面板里不塞别的动作 */
{
  const hits = []
  const mount = blankComments(readFileSync(join(ROOT, 'src/ui/chrome/mount-area.ts'), 'utf8'))
  const panel = blankComments(readFileSync(join(ROOT, 'src/ui/views/arrange-panel.ts'), 'utf8'))
  const lineOf = (src, at) => src.slice(0, at).split('\n').length
  const label = mount.match(/private labelOf\([^)]*\)[^{]*\{([\s\S]*?)\n  \}/)?.[1]
  if (!label || /\b(count|total|length|snapshot)\b/i.test(label) || !/btn\.textContent = this\.labelOf\(entry\)\s*\n/.test(mount)) {
    hits.push('src/ui/chrome/mount-area.ts 栏名只显示标签，进度放独立工具区')
  }
  if (!/this\.toolsEl\.append\(\s*this\.countEl,\s*this\.filterTool,[^)]*this\.refreshTool\s*\)/.test(mount) || /this\.countEl\.hidden\s*=/.test(mount)) {
    hits.push('src/ui/chrome/mount-area.ts 各派生栏的计数都在筛选前，刷新放在工具栏末尾')
  }
  for (const m of mount.matchAll(/^.*\.fetchCount\(.*$/gm)) {
    if (!/entry\.source === 'refs' && /.test(m[0])) hits.push(`src/ui/chrome/mount-area.ts:${lineOf(mount, m.index)} 只有反链主动取总数，避免为提及扫全库`)
  }
  const progress = mount.match(/private paintProgress\([^)]*\)[^{]*\{([\s\S]*?)\n  \}/)?.[1]
  if (!progress || !/const total = count\?\.kind === 'exact' \? count\.value : undefined\s*\n/.test(progress)) {
    hits.push('src/ui/chrome/mount-area.ts 总数只取行流确认的 exact，不得回落到已装载或已渲染行数')
  }
  const model = panel.match(/export interface ArrangeModel \{([\s\S]*?)\n\}/)?.[1] ?? ''
  const keys = [...model.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1])
  for (const k of keys) if (!['group', 'sort', 'limit'].includes(k)) hits.push(`src/ui/views/arrange-panel.ts 分组排序面板多了一格：${k}`)
  add({
    id: 81,
    title: '栏名后面不写条数，分组排序面板只管分组和排序',
    method: '页签只写栏名。计数在筛选前，刷新在工具栏末尾。只有 refs 主动计数，总数只认 exact。`ArrangeModel` 只许有 group／sort／limit',
    scope: `src/ui/chrome/mount-area.ts、src/ui/views/arrange-panel.ts（${keys.length} 格）`,
    whitelist: '无：折叠在组标题上，显示内容在视图菜单，多选在右键，改指向在选中后的操作条',
    hits: keys.length === 0 ? 1 : hits.length,
    detail: keys.length === 0 ? ['读不到 ArrangeModel：改名了，本条在空转'] : hits,
    note: '一排不相干的图标挤在排序面板底下，没人猜得到哪颗干什么；条数还要为「提及」扫一遍全库。反证：给 ArrangeModel 加一格 actions ⇒ 报该处；还原即绿',
  })
}

/* [82] 换排序不许丢掉结果窗口重来 */
{
  const hits = []
  const file = 'src/ui/chrome/mount-area.ts'
  const src = blankComments(readFileSync(join(ROOT, file), 'utf8'))
  const at = src.indexOf('private derivedWindowFor(')
  const body = at < 0 ? '' : src.slice(at, src.indexOf('\n  }\n', at))
  const swap = body.indexOf('.swap(')
  const drop = body.indexOf('this.disposeDerivedWindow()')
  if (body === '') hits.push(`${file} 找不到 derivedWindowFor：改名了，本条在空转`)
  else if (swap < 0 || (drop >= 0 && drop < swap)) hits.push(`${file}:${src.slice(0, at).split('\n').length} 同一栏换条件或排序要走 swap，不能先丢窗口`)
  const editor = blankComments(readFileSync(join(ROOT, 'src/view/editor/editor.ts'), 'utf8'))
  for (const m of editor.matchAll(/sameRoots\) this\.render\.invalidateHeights\(\)/g)) {
    hits.push(`src/view/editor/editor.ts:${editor.slice(0, m.index).split('\n').length} 换一批行时清空了全部行高`)
  }
  add({
    id: 82,
    title: '换排序时旧结果与量过的行高都留着',
    method: '`derivedWindowFor` 对同一栏必须先走 `.swap(`；`loadPage` 不许在换根时整表 `invalidateHeights()`',
    scope: `${file}、src/view/editor/editor.ts（2 处）`,
    whitelist: '换页、换栏：那是另一批东西',
    hits: hits.length,
    detail: hits,
    note: '丢掉重来的话，列表先塌到一页高、再一页页长回来，看着就是闪。反证：删掉 swap 那一支 ⇒ 报该处；还原即绿',
  })
}

/* [85] 视图宿主里每种身体都登记在拆卸表里，拆卸只走 dropBodies */
{
  const file = 'src/ui/query/query-view.ts'
  const src = blankComments(readFileSync(join(ROOT, file), 'utf8'))
  const line = (i) => src.slice(0, i).split('\n').length
  const table = /const BODY_OF_KIND = \{([\s\S]*?)\}/.exec(src)?.[1] ?? ''
  const listed = new Set([...table.matchAll(/:\s*'(\w+)'/g)].map((m) => m[1]).concat('grouped'))
  const from = src.indexOf('private dropBodies(')
  const to = from < 0 ? -1 : src.indexOf('\n  }\n', from)
  const fields = [...src.matchAll(/\bprivate (\w+): (View\w+) \| null/g)].filter((m) => m[2] !== 'ViewOptionsPanel' && m[2] !== 'ViewSelection')
  const hits = []
  for (const m of fields) {
    if (!listed.has(m[1])) hits.push(`${file}:${line(m.index)} ${m[1]} 没登记进 BODY_OF_KIND：切走时不会拆`)
    for (const d of src.matchAll(new RegExp(`this\\.${m[1]}\\??\\.dispose\\(`, 'g')))
      if (d.index < from || d.index > to) hits.push(`${file}:${line(d.index)} 单独拆 ${m[1]}：拆卸清单又抄了一份`)
  }
  const idle = from < 0 || fields.length < 2 || listed.size < 2
  add({
    id: 85,
    title: '视图宿主里每种身体都登记在一张拆卸表里，拆卸只走 `dropBodies`',
    method: `${file} 里类型为 View… | null 的字段都要出现在 BODY_OF_KIND（或 grouped）；\`this.<字段>.dispose()\` 不许写在 dropBodies 以外`,
    scope: `${file}（${fields.length} 种身体）`,
    whitelist: 'ViewOptionsPanel 是浮层面板、ViewSelection 是选择状态，都不是身体',
    hits: idle ? 1 : hits.length,
    detail: idle ? ['没扫到身体字段或 dropBodies：改名了，本条在空转'] : hits,
    note: '拆卸清单曾手抄四份，整体拆掉时漏了页签与分组表格：它们的编辑器一直在后台听整库的改动，不报错。反证：BODY_OF_KIND 删掉 tabs、或在 dispose 里补一句 this.cards?.dispose() ⇒ 各报一行；还原即绿',
  })
}

/* [83] 真实悬浮预览只有一个控制器、每个显示入口都留下真实目标 */
{
  const hits = []
  const used = new Map()
  for (const file of srcFiles) {
    const name = rel(file)
    const { sf } = tsFile(file)
    const walkNode = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const key = node.expression.text
        if (key === 'createBlockPeek' || key === 'createPeekSurface' || key === 'peekTargetOf') {
          const list = used.get(key) ?? []
          list.push(name)
          used.set(key, list)
        }
      }
      ts.forEachChild(node, walkNode)
    }
    walkNode(sf)
  }
  const owners = used.get('createBlockPeek') ?? []
  if (owners.length !== 1 || owners[0] !== 'src/main.ts') hits.push('块预览控制器只许由 main 装一次：' + owners.join(', '))
  const shells = used.get('createPeekSurface') ?? []
  if (shells.length !== 2 || !shells.includes('src/ui/block-refs/block-peek.ts') || !shells.includes('src/ui/block-refs/popover.ts')) hits.push('两种阅读浮面必须共用既有浮面壳：' + shells.join(', '))
  const resolvers = used.get('peekTargetOf') ?? []
  for (const file of ['src/ui/block-refs/block-peek.ts', 'src/ui/overlay/tip.ts']) if (!resolvers.includes(file)) hits.push(file + ' 未走唯一目标判据')
  const entries = [
    ['src/view/editor/run-dom.ts', /el\.dataset\.refTo\s*=\s*r\.to/, '正文引用和行内标签/实例'],
    ['src/view/editor/run-dom.ts', /el\.dataset\.refTo\s*=\s*tagId/, '块标签'],
    ['src/view/crumb.ts', /el\.dataset\.crumbFor\s*=\s*b\.id/, '面包屑'],
    ['src/ui/cards/belongs-tree.ts', /wrap\.dataset\.peekTo\s*=\s*row\.block\.id/, '目录普通标签'],
    ['src/ui/block-ui/config-sections.ts', /text\.dataset\.refTo\s*=\s*tag\.id/, '属性标签'],
    ['src/ui/block-ui/fields-section.ts', /item\.dataset\.peekTo\s*=\s*tag\.id/, '属性来源标签'],
    ['src/ui/chrome/quick-filter.ts', /name\.dataset\.peekTo\s*=\s*id/, '筛选标签'],
  ]
  for (const [file, predicate, label] of entries) if (!predicate.test(blankComments(readFileSync(join(ROOT, file), 'utf8')))) hits.push(file + ' 缺 ' + label + ' 真实目标标识')
  add({
    id: 83,
    title: '悬浮块预览统一控制器与目标入口',
    method: 'AST 统计控制器/浮面壳真实调用与共享判据调用；检查七类显示入口的真实目标标识赋值（去注释）',
    scope: `src/**/*.ts（${srcFiles.length} 个文件）与 ${entries.length} 类目标入口`,
    whitelist: 'main 一次装配；块预览与反链徽标共用一个浮面壳；tooltip 与块预览用同一个解析器',
    hits: hits.length,
    detail: hits,
    note: '反证：去掉面包屑目标赋值，或在其它面另建预览控制器，必报具体来源；交互由 block-peek 单测及隔离 UI 回归守',
  })
}

/* [95] 页面缩放只在窗口 chrome（顶栏／路径栏／快捷录入窗抬头）里反向补偿。 */
{
  const headers = new Set(['#topbar', '.center-head', '.split-head', '.capture-head'])
  const detail = []
  for (const file of cssFiles) {
    const css = stripCssComments(readFileSync(file, 'utf8'))
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (headers.has(selector.trim())) continue
      const zoom = body.match(/(?:^|;)\s*(zoom\s*:[^;]*var\(\s*--(?:qua-page-zoom(?:-inv)?|ui-chrome-scale)\b[^;]*)/i)
      if (zoom) detail.push(`${rel(file)}  ${selector.trim()}  ${zoom[1]}`)
    }
  }
  add({
    id: 95,
    title: '菜单、面板与内容跟随页面缩放',
    method: '检查 CSS zoom 声明，防止重新引入页面缩放的反向补偿',
    scope: `src/**/*.css（${cssFiles.length} 个文件）`,
    whitelist: [...headers].join('、'),
    hits: detail.length,
    detail,
  })
}

/* ═══════════════════════════════════════════════════════╗
   ║ 等内核（不假装在跑）                                     ║
   ╚═══════════════════════════════════════════════════════ */

/* [96] 批量判定不得在循环/批量回调里逐块 matchesSpec：一次建 env/matcher 走 matchIds。 */
{
  const hits = []
  const isMatchesSpec = (n) =>
    ts.isCallExpression(n) &&
    ((ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'matchesSpec') ||
      (ts.isIdentifier(n.expression) && n.expression.text === 'matchesSpec'))
  const isLoop = (n) =>
    ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)
  const isBatchCallback = (fn) => {
    const call = fn.parent
    if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false
    return ['filter', 'map', 'forEach', 'flatMap', 'reduce'].includes(call.expression.name.text)
  }
  const batchFiles = srcFiles.filter((f) => {
    const r = `/${rel(f)}`
    return /\/(?:app|core\/views|core\/kb|core\/storage|ui\/query)\//.test(r)
  })
  let calls = 0
  for (const file of batchFiles) {
    const { sf } = tsFile(file)
    const visit = (node, loop, callback) => {
      const inLoop = loop || isLoop(node)
      const inCallback = callback || ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && isBatchCallback(node))
      if (isMatchesSpec(node)) {
        calls += 1
        if (inLoop || inCallback) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          hits.push(`${rel(file)}:${line} 在循环/批量回调里逐块 matchesSpec（批量判定请用 matchIds）`)
        }
      }
      ts.forEachChild(node, (c) => visit(c, inLoop, inCallback))
    }
    visit(sf, false, false)
  }
  add({
    id: 96,
    title: '批量判定收敛到 matchIds：循环内不得逐块 matchesSpec',
    method: 'TS AST 扫批量判定面（app／core/views／core/kb／core/storage／ui/query）的 matchesSpec 调用：祖先有 for/while 循环或 filter/map/forEach/flatMap/reduce 回调即命中；事件/单候选的单块判定不在扫描面',
    scope: `批量判定面（app／core/views／core/kb／core/storage／ui/query，${batchFiles.length} 个文件，${calls} 处 matchesSpec 调用）`,
    whitelist: '无白名单：批量场景用 matchIds；单块判定留在事件与单候选入口',
    hits: hits.length,
    detail: hits,
    note: '反证：循环内临时加 matchesSpec ⇒ 报该行；换成 matchIds 或在循环外调一次 matchesSpec ⇒ 绿',
  })
}

/* [97] 查询门面不得绕过会话直接重建 queryByIndex*：每页一次 env 会退化成查询会话缺失。 */
{
  const hits = []
  let calls = 0
  const direct = new Set(['queryByIndex', 'queryByIndexIds', 'matchByIndexIds', 'queryPageByIndex', 'queryByIndexCandidates'])
  for (const file of srcFiles) {
    const r = rel(file)
    if (r === 'src/core/infra/index-port.ts') continue
    const { sf } = tsFile(file)
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const name = ts.isIdentifier(node.expression)
          ? node.expression.text
          : ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name.text
            : ''
        if (direct.has(name)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          hits.push(`${r}:${line} 直接调用 ${name}（查询门面请走 openQuerySession/QuerySession）`)
        }
        calls += 1
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  const memory = srcFiles.find((f) => rel(f) === 'src/core/kb/memory.ts')
  const memoryHasSession = memory ? /openQuerySession\s*\(/.test(blankComments(readFileSync(memory, 'utf8'))) : false
  if (!memoryHasSession) hits.push('src/core/kb/memory.ts 未使用 openQuerySession（查询门面未走会话复用）')
  add({
    id: 97,
    title: '查询门面走 QuerySession，不绕过会话直调 queryByIndex*',
    method: 'AST 扫 src/**/*.ts 的 queryByIndex/queryByIndexIds/matchByIndexIds/queryPageByIndex 调用（低层实现文件除外），并确认 MemoryKb 接入 openQuerySession',
    scope: `src/**/*.ts（${srcFiles.length} 个文件，${calls} 个调用点）`,
    whitelist: 'src/core/infra/index-port.ts（低层实现自身）',
    hits: hits.length,
    detail: hits,
    note: '反证：给 MemoryKb 临时加一处 queryByIndex 调用 ⇒ 报该行；恢复 openQuerySession ⇒ 绿',
  })
}

/* [98] 查询执行收敛：内核分页只走共享 QueryPaginator；会话批量判定严格失败；死分页实现不得回来。 */
{
  const hits = []
  let hostCalls = 0
  let hostHasSession = false
  let hostHasCandidates = false
  let hostHasPaginator = false
  let hostHasDrain = false
  let hostHasPage = false
  let hostHasCursorCatch = false
  let readCandidatesCalls = 0
  const kernelFiles = srcFiles.filter((f) => rel(f).startsWith('src/kernel/'))
  const callName = (node) =>
    ts.isIdentifier(node.expression)
      ? node.expression.text
      : ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : ''
  for (const file of kernelFiles) {
    const r = rel(file)
    const { sf } = tsFile(file)
    const visit = (node) => {
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && r === 'src/kernel/host.ts') {
        if (node.expression.text === 'QueryPaginator') hostHasPaginator = true
      }
      if (ts.isCallExpression(node)) {
        const name = callName(node)
        if (
          name === 'queryByIndexCandidates' ||
          name === 'queryPageFromFull' ||
          name === 'queryPageUnindexed' ||
          name === 'queryStreamPage' ||
          name === 'querySortedPage' ||
          name === 'decodeStreamCursor' ||
          name === 'decodeSortedCursor'
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          hits.push(`${r}:${line} 内核查询重复/回退入口 ${name}（分页必须只走 QueryPaginator）`)
        }
        if (r === 'src/kernel/host.ts') {
          hostCalls += 1
          if (name === 'openQuerySession') hostHasSession = true
          if (name === 'readCandidatesWithPaths') {
            hostHasCandidates = true
            readCandidatesCalls += 1
          }
          if (name === 'drain') hostHasDrain = true
          if (name === 'page') hostHasPage = true
        }
      }
      if (
        ts.isIfStatement(node) &&
        ts.isBinaryExpression(node.expression) &&
        node.expression.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
        ts.isIdentifier(node.expression.right) &&
        node.expression.right.text === 'QueryCursorError' &&
        /['"]bad-args['"]/.test(node.thenStatement.getText(sf))
      ) {
        hostHasCursorCatch = true
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  if (!hostHasSession) hits.push('src/kernel/host.ts 未调用 openQuerySession（内核查询未复用会话）')
  const hostTextForInv = readFileSync(srcFiles.find((f) => rel(f) === 'src/kernel/host.ts'), 'utf8')
  if (!/private invalidateQueryState\(\)/.test(hostTextForInv) || !/private advanceModelRevision\(\)/.test(hostTextForInv)) {
    hits.push('src/kernel/host.ts 查询状态失效与模型修订推进未收成唯一入口（invalidateQueryState/advanceModelRevision）')
  }
  {
    const { sf } = tsFile(srcFiles.find((f) => rel(f) === 'src/kernel/host.ts'))
    let revBumps = 0
    const countRev = (node) => {
      if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        node.operator === ts.SyntaxKind.PlusPlusToken &&
        ts.isPropertyAccessExpression(node.operand) &&
        node.operand.getText(sf) === 'this.model.rev'
      ) {
        revBumps += 1
      }
      ts.forEachChild(node, countRev)
    }
    countRev(sf)
    if (revBumps !== 1) hits.push(`src/kernel/host.ts 存在 ${revBumps} 处 this.model.rev++（只允许在 advanceModelRevision 内）`)
  }
  const memoryFile = srcFiles.find((f) => rel(f) === 'src/core/kb/memory.ts')
  if (memoryFile) {
    const memoryText = readFileSync(memoryFile, 'utf8')
    for (const [need, msg] of [
      ['querySessionKey(', 'MemoryKb 未复用共享 querySessionKey（与内核键口径分叉）'],
      ['touchQueryLru(', 'MemoryKb 未复用共享 LRU 会话淘汰（FIFO/无 touch）'],
      ['queryBaseSpec(', 'MemoryKb 未按 base spec 复用会话（limit 进键导致重复建会话）'],
    ]) {
      if (!memoryText.includes(need)) hits.push(msg)
    }
    if (!/this\.querySessions\.clear\(\)/.test(memoryText)) hits.push('MemoryKb 写边界/资产事实换代未清查询会话（旧会话状态滞留）')
  }
  const sessionKeyFile = srcFiles.find((f) => rel(f) === 'src/core/query/session-key.ts')
  if (!sessionKeyFile) hits.push('缺少 src/core/query/session-key.ts（共享会话键/LRU）')
  if (!hostHasCandidates || readCandidatesCalls !== 1) {
    hits.push('src/kernel/host.ts 应有且仅有一处 readCandidatesWithPaths 候选源适配（不得再写第二套扫描循环）')
  }
  if (!hostHasPaginator) hits.push('src/kernel/host.ts 未构造 QueryPaginator（分页执行引擎未收敛）')
  if (!hostHasDrain) hits.push('src/kernel/host.ts 完整 query 未走 QueryPaginator.drain')
  if (!hostHasPage) hits.push('src/kernel/host.ts queryPage 未走 QueryPaginator.page')
  if (!hostHasCursorCatch) hits.push('src/kernel/host.ts 未把 QueryCursorError 映射为 bad-args（游标失效不得静默重扫）')
  const hostText = readFileSync(srcFiles.find((f) => rel(f) === 'src/kernel/host.ts'), 'utf8')
  if (!/if \(!this\.candidatePagingReady\(\)\) await this\.ensureDerived\(\)/.test(hostText)) {
    hits.push('src/kernel/host.ts 候选索引未就绪时未显式等待派生索引（不得整集求值）')
  }
  if (!/query candidate index unavailable/.test(hostText)) {
    hits.push('src/kernel/host.ts 候选索引不可用时未显式报错')
  }
  const stream = srcFiles.find((f) => rel(f) === 'src/core/query/stream.ts')
  if (stream === undefined) {
    hits.push('缺少 src/core/query/stream.ts（查询分页统一引擎）')
  } else {
    const { sf } = tsFile(stream)
    const seen = new Set()
    const visit = (node) => {
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        if (node.expression.text === 'QueryCursorError') seen.add('cursorError')
      }
      if (ts.isCallExpression(node)) {
        const name = callName(node)
        if (name === 'matchIds') seen.add('matchIds')
        if (name === 'matchIdsRaw') seen.add('matchIdsRaw')
        if (name === 'sortKey') seen.add('sortKey')
        if (name === 'compareSortKeys') seen.add('compareSortKeys')
        if (name === 'compareHits') seen.add('compareHits')
        if (name === 'retainTop') seen.add('retainTop')
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    for (const need of ['matchIds', 'matchIdsRaw', 'sortKey', 'compareSortKeys', 'compareHits', 'retainTop', 'cursorError']) {
      if (!seen.has(need)) hits.push(`src/core/query/stream.ts 缺少 ${need}（统一执行引擎契约不完整）`)
    }
    const streamText = readFileSync(stream, 'utf8')
    if (!/this\.readBudget/.test(streamText)) hits.push('src/core/query/stream.ts 未使用候选页预算（readBudget）')
    if (!/this\.scans\.delete\(token\)/.test(streamText)) hits.push('src/core/query/stream.ts 终页/失效排序扫描未释放状态')
    if (!/this\.streams\.delete\(token\)/.test(streamText)) hits.push('src/core/query/stream.ts 终页/失效文档序扫描未释放状态')
    if (!/stale sorted query cursor/.test(streamText)) hits.push('src/core/query/stream.ts 排序游标失效未显式报错')
    if (!/stale query stream cursor/.test(streamText)) hits.push('src/core/query/stream.ts 文档序游标未绑定查询作用域（过期未显式报错）')
    if (!/found\.scopeKey !== scopeKey/.test(streamText)) hits.push('src/core/query/stream.ts 文档序游标未校验 scopeKey')
  }
  const ipFile = srcFiles.find((f) => rel(f) === 'src/core/infra/index-port.ts')
  if (ipFile === undefined) {
    hits.push('缺少 src/core/infra/index-port.ts')
  } else {
    const r = rel(ipFile)
    const { sf } = tsFile(ipFile)
    const forbidden = new Set(['queryPageByIndex', 'matchByIndexIds', 'runPage'])
    let matchStrictNode = null
    let hasPaginatorPage = false
    const visit = (node) => {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      if (ts.isFunctionDeclaration(node) && node.name && forbidden.has(node.name.text)) {
        hits.push(`${r}:${line} 死分页/批量回退实现 ${node.name.text} 不得回来`)
      }
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        (forbidden.has(node.name.text) || ['locatedCache', 'projectionCache', 'orderedCandidates', 'orderedCache'].includes(node.name.text))
      ) {
        hits.push(`${r}:${line} 逐候选无界缓存/全量预排序实现 ${node.name.text} 不得回来（会话只缓存查询无关派生表，候选按页惰性消费）`)
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'candidateState') {
        const text = node.getText(sf)
        if (/byId/.test(text)) hits.push(`${r}:${line} 候选源不得预建全量 byId 表`)
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'matchStrict' && node.initializer) {
        matchStrictNode = node.initializer
      }
      if (ts.isCallExpression(node)) {
        const name = callName(node)
        if (name === 'evaluateQueryPage' || name === 'evaluateQueryPageIds') {
          hits.push(`${r}:${line} 仍调用 ${name}（分页策略已收敛到 QueryPaginator）`)
        }
        if (name === 'orderSequenceOf' && r === 'src/core/infra/index-port.ts') {
          hits.push(`${r}:${line} 内存候选源不得走 orderSequenceOf 全量排序（按页惰性遍历森林）`)
        }
        if (name === 'matchByIndexIds' || name === 'queryPageByIndex') {
          hits.push(`${r}:${line} 调用已删除的旧查询入口 ${name}`)
        }
        if (
          name === 'page' &&
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'paginator'
        ) {
          hasPaginatorPage = true
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    if (!hasPaginatorPage) hits.push('QuerySession.page 未委托共享 QueryPaginator.page')
    if (matchStrictNode === null) {
      hits.push('QuerySession 缺少严格批量判定入口 matchStrict')
    } else {
      const bodyText = matchStrictNode.getText(sf)
      let callsEvaluateIds = false
      let throwsOnUndefined = false
      let hasBadFallback = /\bfilter\s*\(/.test(bodyText) || bodyText.includes('?? []')
      const walk = (node) => {
        if (ts.isCallExpression(node)) {
          const name = callName(node)
          if (name === 'evaluateQueryIds') callsEvaluateIds = true
          if (name === 'evaluateQuery' || name === 'filter') hasBadFallback = true
        }
        if (ts.isThrowStatement(node)) throwsOnUndefined = true
        ts.forEachChild(node, walk)
      }
      walk(matchStrictNode)
      if (!callsEvaluateIds || !throwsOnUndefined || hasBadFallback) {
        hits.push('QuerySession.matchStrict 必须走 evaluateQueryIds，并在定位不到时显式抛错（不得回退整林/静默空）')
      }
    }
    const walkMethods = (node) => {
      if (
        ts.isMethodDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        (node.name.text === 'matchIds' || node.name.text === 'matchIdsRaw') &&
        node.body
      ) {
        const bodyText = node.body.getText(sf)
        if (/\bevaluateQuery\s*\(/.test(bodyText) || /\bfilter\s*\(/.test(bodyText) || bodyText.includes('?? []')) {
          hits.push(`${r}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${node.name.text} 出现整林回退/静默空收口`)
        }
        let callsStrict = false
        const walk = (n) => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'matchStrict') callsStrict = true
          ts.forEachChild(n, walk)
        }
        walk(node.body)
        if (!callsStrict) hits.push(`${r}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${node.name.text} 未复用严格判定 matchStrict`)
      }
      ts.forEachChild(node, walkMethods)
    }
    walkMethods(sf)
  }
  for (const file of srcFiles) {
    const r = rel(file)
    if (!r.startsWith('src/')) continue
    const { sf } = tsFile(file)
    const visit = (node) => {
      if ((ts.isFunctionDeclaration(node) && node.name) || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))) {
        const name = ts.isFunctionDeclaration(node) ? node.name.text : node.name.text
        if (name === 'queryPageByIndex' || name === 'matchByIndexIds') {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          hits.push(`${r}:${line} 已删除的旧查询入口 ${name} 不得回来`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  const derived = srcFiles.find((f) => rel(f) === 'src/app/boot/derived-stream.ts')
  if (derived) {
    const derivedText = readFileSync(derived, 'utf8')
    if (!/deps\.queryPage/.test(derivedText)) hits.push('src/app/boot/derived-stream.ts 未使用注入的 queryPage（内存派生流绕过了内核精确命中）')
    if (!/derived row stream requires queryPage when kernel is active/.test(derivedText)) {
      hits.push('src/app/boot/derived-stream.ts 缺少内核模式缺失 queryPage 的显式拒绝')
    }
    if (!/derived row stream requires queryPage for workset candidate stream/.test(derivedText)) {
      hits.push('src/app/boot/derived-stream.ts 工作集候选流缺少 queryPage 时未显式拒绝（不得静默退回本地求值）')
    }
  }
  const queryView = srcFiles.find((f) => rel(f) === 'src/ui/query/query-view.ts')
  if (queryView) {
    const queryViewText = readFileSync(queryView, 'utf8')
    if (!/kb\.matchIds\(/.test(queryViewText)) hits.push('src/ui/query/query-view.ts 逐页增量判定未走严格 matchIds')
    if (/kb\.queryIds\(/.test(queryViewText)) hits.push('src/ui/query/query-view.ts 仍使用已删除的 queryIds 可选契约')
  }
  const main = srcFiles.find((f) => rel(f) === 'src/main.ts')
  if (main) {
    const mainText = readFileSync(main, 'utf8')
    if (!/queryPage:\s*derivedQueryPage/.test(mainText)) hits.push('src/main.ts 未把 derivedQueryPage 注入派生流/候选装载')
    if (!/const derivedQueryPage = kernelQueryPage \?\? localQueryPage/.test(mainText)) {
      hits.push('src/main.ts 未给 derivedQueryPage 装配统一内核/内存权威查询分页')
    }
    if (!/kernel:\s*kernelClient !== null/.test(mainText)) hits.push('src/main.ts 未声明派生流的 kernel 模式')
  }
  for (const file of srcFiles) {
    const { sf } = tsFile(file)
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const name = ts.isIdentifier(node.expression)
          ? node.expression.text
          : ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name.text
            : ''
        if (name === 'queryIds') {
          hits.push(`${rel(file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 仍调用已删除的可选 queryIds 契约（批量判定统一走 matchIds）`)
        }
        if (name === 'evaluateQueryPage' || name === 'evaluateQueryPageIds') {
          hits.push(`${rel(file)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 生产路径仍调用旧页求值 ${name}（分页只走 QueryPaginator）`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  add({
    id: 98,
    title: '查询执行收敛：共享 QueryPaginator、严格批量判定、无死分页/静默回退',
    method: 'AST 扫 src/kernel/**/*.ts 与 src/core/infra/index-port.ts / stream.ts / session-key.ts：禁止旧分页/全林回退入口与可选 queryIds 契约；host 必须构造 QueryPaginator、只走 drain/page、单处 SQL 候选源适配、显式等待派生索引、QueryCursorError→bad-args、model.rev++ 只在 advanceModelRevision 且同步失效；stream 必须具备 matchIds/matchIdsRaw/sortKey/compareSortKeys/compareHits/retainTop/预算/双游标 scope 与 epoch/终页释放；index-port 禁止 evaluateQueryPage(s)、逐候选缓存、全量预排序与死入口，matchIds/matchIdsRaw 必须严格 matchStrict；MemoryKb 必须复用 querySessionKey/queryBaseSpec/touchQueryLru 并在写边界清会话；渲染层不得回退 queryIds，工作集派生流缺 queryPage 必须显式拒绝；全仓禁止复活 queryPageByIndex/matchByIndexIds',
    scope: `src/kernel/**/*.ts（${kernelFiles.length} 个文件，${hostCalls} 个 host 调用点）、stream.ts、index-port.ts、session-key.ts、memory.ts、query-view.ts 与 derived-stream.ts / main.ts`,
    whitelist: '无白名单：唯一执行引擎是 core/query/stream.ts；内核与内存后端只提供 CandidateSource；完整 query 只走 drain，分页只走 page；会话只缓存查询无关派生表',
    hits: hits.length,
    detail: hits,
    note: '反证：host 加回 queryStreamPage/第二处 readCandidatesWithPaths 或直接 model.rev++、index-port 加回逐候选缓存/?? []、stream 去掉 scope 校验或 retainTop、MemoryKb 改回 JSON.stringify 键、query-view 调用 queryIds ⇒ 均报具体文件与行号；恢复后绿',
  })
}

const KERNEL_TODO = [
  ['1', '不得绕过 `DbClient`；不得写 SQL', '**等内核，不在本轮**：仓里根本没有 DbClient／驱动／SQL，静态扫 SQL 关键词只能扫到 `core.editor/insert-block` 这类英文命令名 ⇒ 是假阳性工厂，不写。内核落地后这条改成「新增 import 只允许 db/client.ts」＋ SQL 关键词扫描。'],
  ['7', '三寄存器存在、无单一 `hlc` 列', '**等内核，不在本轮**：寄存器是 SQLite 表结构（migration）里的事实，现在没有库、没有 migration。'],
  ['10', '派生索引可全量重建且与增量结果逐字节一致', '**等内核，不在本轮**：派生索引（FTS 等）还没建；这条本质是集成测试，不是静态检查。'],
  ['6', 'ID 同型（32-hex UUIDv7）', '**等内核，不在本轮**：这是运行时/单测口径（uuidv7Hex 的形状），静态只能证明函数在，证明不了每个落库 id 同型。'],
]

/* ═══════════════════════════════════════════════════════╗
   ║ 输出                                                     ║
   ╚═══════════════════════════════════════════════════════ */

const C = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
}

console.log(`\n${C.bold('架构断言')} ${C.dim(`（scripts/arch-check.mjs ・ 根 ${rel(ROOT) || '.'} ・ node ${process.version}）`)}\n`)

for (const r of results) {
  const tag =
    r.level === 'kernel'
      ? C.cyan('等内核')
      : r.level === 'debt'
        ? C.yellow('欠账')
        : r.level === 'convention'
          ? C.cyan('约定')
          : r.ok
            ? C.green('过')
            : C.red('红')
  console.log(`${tag}  ${C.bold(`[${r.id}]`)} ${r.title}`)
  console.log(`      检查方式：${r.method}`)
  console.log(`      扫描范围：${r.scope}`)
  console.log(`      白名单：${r.whitelist}`)
  const hitTail = !r.ok && r.level === 'hard' ? '  ← 红' : r.level === 'debt' ? '（不拦门，只记账）' : ''
  console.log(`      命中数：${r.hits}${r.expect ? `（允许 ≤ ${r.expect}）` : ''}${hitTail}`)
  if (r.note) console.log(`      ${C.dim(`注：${r.note}`)}`)
  for (const d of r.detail.slice(0, 20)) console.log(`      ${C.red('·')} ${d}`)
  if (r.detail.length > 20) console.log(`      ${C.dim(`… 还有 ${r.detail.length - 20} 条`)}`)
  console.log('')
}

console.log(C.cyan(`${C.bold('等内核（本轮明确不查）')}`))
for (const [id, title, why] of KERNEL_TODO) {
  console.log(`  ${C.cyan(`[${id}]`)} ${title}`)
  console.log(`      ${why}`)
}
console.log('')

const hard = results.filter((r) => r.level === 'hard')
const hardOk = hard.filter((r) => r.ok).length
const debt = results.filter((r) => r.level === 'debt')
console.log(
  `${hardOk === hard.length ? C.green('✔') : C.red('✘')} 硬断言 ${hardOk}/${hard.length} 过` +
    `　· ${C.yellow(`欠账 ${debt.length} 条（不拦门）`)}　· ${C.cyan(`等内核 ${KERNEL_TODO.length} 条`)}`,
)
if (hardRed) {
  console.log(C.red(`\n${hardRed} 条硬断言红了 —— 先把命中列出来源再改代码。\n`))
  process.exit(1)
}
console.log('')

/* 大文件报告（**不拦门，只送信号**）：判据是「缝」——消费方／生命周期／领域语义——不是长度。
 * 长了自己先问「这段代码的家对吗」；给行数上限反而会把单一职责的正经体量逼成假拆
 * （「按职责切，不按行数切」）。这份清单的作用是让「巨头回涨」出现在**每次交付的眼前**，
 * 而不是等开工前的盘点才知道。 */
{
  const sizes = [...srcFiles, ...electronFiles]
    .map((f) => ({ f: relative(ROOT, f).split(sep).join('/'), n: readFileSync(f, 'utf8').split('\n').length }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
  console.log(C.cyan(`${C.bold('大文件 top-5')}（判据是缝不是长度；长了自己先问「家对吗」）`))
  for (const s of sizes) console.log(`  ${String(s.n).padStart(5)}  ${s.f}`)
  console.log('')
}

/* 顺带当作一次「文件真的存在」的体检：这三个是 msg / 主题 / token 段的落点 */
for (const p of ['src/core/infra/msg.ts', 'src/styles.css', 'index.html']) {
  if (!existsSync(join(ROOT, p))) {
    console.log(C.red(`缺少 ${p}`))
    process.exit(1)
  }
}
void statSync
