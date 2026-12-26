/**
 * 把 `electron/*.ts` 打成 Electron 能直接跑的 CJS（`dist-electron/*.cjs`）。
 *
 * 为什么是 CJS：`package.json` 里是 `"type": "module"`，而 Electron 的 **preload 在
 * `sandbox: true` 下必须是 CJS**（`.cjs` 后缀是最省事的确定性写法）。主进程跟着一起走 CJS，
 * 免得出现「一个 ESM 一个 CJS」的双份心智负担。
 *
 * ⚠️ `electron` 必须 external —— 它不是要打包进 bundle 的库，是运行时本体。
 */
import { build } from 'esbuild'
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const watch = process.argv.includes('--watch')

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22', // Electron 44 的内置 Node
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
  outdir: `${root}dist-electron`,
  outExtension: { '.js': '.cjs' },
}

// `qua-cli.ts` 进同一个 bundle，安装包里的 `dist-electron/qua-cli.cjs` 可由
// `ELECTRON_RUN_AS_NODE=1` 直接执行终端 CLI（见 docs/机器接口-API.md）。
const entries = [`${root}electron/main.ts`, `${root}electron/preload.ts`, `${root}electron/video-guest-preload.ts`, `${root}electron/widget-guest-preload.ts`, `${root}electron/qua-cli.ts`, `${root}electron/kernel.ts`, `${root}electron/sql-worker.ts`]

/** jieba 的 node wasm 与 kernel.cjs 同目录（`__dirname` 查找）；不随 bundle 内联。 */
const wasmCopy = [
  [`${root}node_modules/jieba-wasm/pkg/nodejs/jieba_rs_wasm_bg.wasm`, `${root}dist-electron/jieba_rs_wasm_bg.wasm`],
]
function copyKernelAssets() {
  mkdirSync(`${root}dist-electron`, { recursive: true })
  for (const [from, to] of wasmCopy) copyFileSync(from, to)
}

if (watch) {
  const { context } = await import('esbuild')
  copyKernelAssets()
  const ctx = await context({ ...common, entryPoints: entries })
  await ctx.watch()
  console.log('[build:electron] watching electron/*.ts（改了要手动重启 electron）')
} else {
  await build({ ...common, entryPoints: entries })
  copyKernelAssets()
}
