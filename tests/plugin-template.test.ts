/** 插件模板与文档：真能装、真能跑；给编辑器看的类型说明和真实接口不许走样。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'
import { createPluginStore } from '../electron/plugins.ts'
import { API_COMMAND_OPS } from '../src/core/api/contract.ts'
import { isPluginFile, resolvePlugins } from '../src/core/plugin/manifest.ts'
import { PANEL_BRIDGE_SOURCE, PANEL_TOKENS } from '../src/core/plugin/panel.ts'
import { buildPluginWorkerSource, parsePluginMessage } from '../src/core/plugin/sandbox.ts'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const DIR = join(ROOT, 'examples/plugins/plugin-sample')
const read = (name: string): string => readFileSync(join(DIR, name), 'utf8')

test('仓库里的插件都是合格的包，声明的文件都在', async () => {
  const store = createPluginStore(join(ROOT, 'examples'), () => Promise.reject(new Error('no net')))
  const { plugins, broken } = resolvePlugins(await store.list())
  assert.deepEqual(broken, [])
  assert.deepEqual(plugins.map((p) => p.manifest.id), ['plugin-sample', 'theme-sample', 'word-count'])
  for (const { key, manifest } of plugins) {
    assert.equal(manifest.id, key)
    for (const p of manifest.panels) assert.ok(readFileSync(join(store.dir, key, p.file), 'utf8').length > 0)
    for (const f of readdirSync(join(store.dir, key))) assert.ok(isPluginFile(f), `${key}/${f} 打成 zip 会装不上`)
  }
})

test('模板启动时登记命令、菜单、斜杠命令，中英文都行', () => {
  for (const locale of ['zh-CN', 'en']) {
    const sent: unknown[] = []
    const self = { postMessage: (m: unknown) => void sent.push(structuredClone(m)) }
    vm.runInNewContext(buildPluginWorkerSource(read('index.js'), { id: 'x', version: '1', locale }), { self, addEventListener: () => {}, Promise })
    assert.deepEqual(sent.map((m) => { const x = parsePluginMessage(m); return x?.type === 'contribute' ? `${x.item.kind}:${x.item.id}` : x?.type }), [
      'command:open', 'menu:add', 'menu:journal', 'slash:now', 'ready',
    ])
  }
})

/** `qua.d.ts` 里 `QuaApi` 的每条命令 → 参数名（可省的带问号） */
function declaredArgs(src: ts.SourceFile): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const members = (n: ts.Node | undefined): ts.PropertySignature[] =>
    n && (ts.isTypeLiteralNode(n) || ts.isInterfaceDeclaration(n)) ? n.members.filter(ts.isPropertySignature) : []
  const nameOf = (p: ts.PropertySignature): string => (p.name as ts.Identifier | ts.StringLiteral).text
  const api = src.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === 'QuaApi')
  for (const op of members(api)) {
    const args = members(op.type).find((p) => nameOf(p) === 'args')
    out.set(nameOf(op), members(args?.type).map((p) => nameOf(p) + (p.questionToken ? '?' : '')).sort())
  }
  return out
}

test('类型说明的命令和参数与机器接口一一对应', () => {
  const declared = declaredArgs(ts.createSourceFile('qua.d.ts', read('qua.d.ts'), ts.ScriptTarget.ES2022, true))
  const real = new Map(API_COMMAND_OPS.map((op) => [
    op.command.replace('core.api/', ''),
    Object.keys(op.input.properties).map((k) => k + (op.input.required?.includes(k) ? '' : '?')).sort(),
  ]))
  assert.deepEqual([...declared].sort(), [...real].sort())
})

test('模板的脚本通过类型检查；类型说明的返回值与真实返回对得上', () => {
  const check = join(DIR, '__check.ts')
  const types = join(ROOT, 'src/core/api/types.ts').replaceAll('\\', '/')
  const results: Record<string, string> = {
    'find-blocks': 'ApiFindResult', 'get-block': 'ApiGetBlockResult', 'insert-markdown': 'ApiInsertResult', 'update-block': 'ApiUpdateResult',
    'delete-block': 'ApiDeleteResult', 'move-block': 'ApiMoveBlockResult', 'create-page': 'ApiCreatePageResult', 'ensure-journal': 'ApiEnsureJournalResult',
    'ensure-tag': 'ApiEnsureTagResult', 'ensure-property': 'ApiEnsurePropertyResult', 'add-choice': 'ApiAddChoiceResult',
    'rename-property': 'ApiRenamePropertyResult', 'create-query': 'ApiCreateQueryResult', 'propose-run': 'ApiProposeRunResult',
    'render-markdown': 'ApiRenderMarkdownResult', 'read-asset': 'ApiReadAssetResult',
  }
  assert.equal(Object.keys(results).length, API_COMMAND_OPS.length)
  const virtual = `/// <reference path="./qua.d.ts" />
import type * as Real from '${types}'
type Fits<K extends keyof QuaApi, T extends QuaApi[K]['result']> = [K, T]
export type All = [${Object.entries(results).map(([k, v]) => `Fits<'${k}', Real.${v}>`).join(', ')}]
`
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [], strict: true, noEmit: true, skipLibCheck: true,
    allowJs: true, checkJs: true, allowImportingTsExtensions: true,
  }
  const host = ts.createCompilerHost(options)
  const { fileExists, getSourceFile } = host
  const same = (a: string): boolean => resolve(a) === check
  host.fileExists = (f) => same(f) || fileExists(f)
  host.getSourceFile = (f, v, ...rest) => (same(f) ? ts.createSourceFile(f, virtual, v) : getSourceFile(f, v, ...rest))
  const program = ts.createProgram([check, join(DIR, 'index.js'), join(DIR, 'panel.js')], options, host)
  const mine = [check, 'index.js', 'panel.js', 'qua.d.ts'].map((f) => resolve(DIR, f))
  const errors = program.getSourceFiles().filter((f) => mine.includes(resolve(f.fileName)))
    .flatMap((f) => [...program.getSyntacticDiagnostics(f), ...program.getSemanticDiagnostics(f)])
    .map((d) => `${d.file?.fileName.split('/').pop()}:${d.file!.getLineAndCharacterOfPosition(d.start!).line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`)
  assert.deepEqual(errors, [])
})

test('类型说明列的方法就是 qua 真有的方法', () => {
  const sent: { call?: { text?: string } }[] = []
  const self = { postMessage: (m: { call?: { text?: string } }) => void sent.push(m) }
  vm.runInNewContext(buildPluginWorkerSource('qua.toast([...Object.keys(qua), ...Object.keys(qua.data).map((k) => "data." + k)].sort().join())', { id: 'x', version: '1', locale: 'zh' }), {
    self, addEventListener: () => {}, Promise,
  })
  const src = ts.createSourceFile('qua.d.ts', read('qua.d.ts'), ts.ScriptTarget.ES2022, true)
  const qua = src.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === 'Qua')!
  const names = new Set<string>()
  for (const m of qua.members) {
    const name = (m.name as ts.Identifier).text
    names.add(name)
    if (name === 'data') for (const d of ((m as ts.PropertySignature).type as ts.TypeLiteralNode).members) names.add(`data.${(d.name as ts.Identifier).text}`)
  }
  assert.equal(sent[0]!.call!.text, [...names].sort().join())
})

test('文档里的代码照抄就能用', () => {
  const code = [...readFileSync(join(ROOT, 'docs/插件开发.md'), 'utf8').matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]!)
  assert.ok(code.length > 10)
  const files = new Map(code.map((c, i) => [join(DIR, `__doc${i}.ts`), `/// <reference path="./qua.d.ts" />\nexport {}\nexport const run = async (id: string, button: HTMLElement) => {\n${c}\n}\n`]))
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [], strict: true, noEmit: true, skipLibCheck: true,
  }
  const host = ts.createCompilerHost(options)
  const { fileExists, getSourceFile } = host
  const mine = (f: string): string | undefined => files.get(resolve(f))
  host.fileExists = (f) => mine(f) !== undefined || fileExists(f)
  host.getSourceFile = (f, v, ...rest) => { const src = mine(f); return src === undefined ? getSourceFile(f, v, ...rest) : ts.createSourceFile(f, src, v) }
  const program = ts.createProgram([...files.keys()], options, host)
  const errors = ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.split('/').pop()} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`)
  assert.deepEqual(errors, [])
})

test('文档写全了每条命令、每个方法和面板变量', () => {
  const doc = readFileSync(join(ROOT, 'docs/插件开发.md'), 'utf8')
  for (const op of API_COMMAND_OPS) {
    const name = op.command.replace('core.api/', '')
    assert.ok(doc.includes(`\`${name}\``), `文档缺命令 ${name}`)
    for (const arg of Object.keys(op.input.properties)) assert.ok(doc.includes(arg), `文档缺 ${name} 的参数 ${arg}`)
  }
  const tokens = readFileSync(join(ROOT, 'src/styles/tokens.css'), 'utf8')
  for (const token of PANEL_TOKENS) {
    assert.ok(tokens.includes(`${token}:`), `应用里没有 ${token}`)
    assert.ok(doc.includes(token), `文档缺面板变量 ${token}`)
  }
  // 面板基础样式和两个例子用到的变量都在名单里，否则面板里取不到值
  const styles = [PANEL_BRIDGE_SOURCE, read('panel.css'), readFileSync(join(ROOT, 'examples/plugins/word-count/panel.html'), 'utf8')].join('\n')
  for (const [, token] of styles.matchAll(/var\((--ui-[\w-]+)/g)) assert.ok(PANEL_TOKENS.includes(token!), `面板拿不到 ${token}`)
})
