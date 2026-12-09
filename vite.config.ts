import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * 构建期版本号：关于页在 web 宿主（没有 `kb.shellInfo`）也要显示「我在跑哪一版」。
 * 桌面宿主同样用它——`app.getVersion()` 读的也是这份 `package.json`。
 */
const VERSION = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string })
  .version

/**
 * `.wasm?inline` → data URL 字符串。
 *
 * Vite 的 `?inline` 只对 CSS 等已知资源生效；WASM 会被当成 JS 去解析（二进制当场报错）。
 * 分词 WASM 必须内联：桌面端页面是 `file://`，Chromium 不允许 `fetch(file://…)`，
 * 而 `new URL(..., import.meta.url)` 在打包后会变成一个 fetch 不到的本地路径。
 */
function inlineWasm(): Plugin {
  return {
    name: 'qua-inline-wasm',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('.wasm?inline')) return null
      const file = id.slice(0, -'?inline'.length)
      const buf = await readFile(file)
      return `export default ${JSON.stringify(`data:application/wasm;base64,${buf.toString('base64')}`)}`
    },
  }
}

/**
 * PDF 引擎的**辅助文件**（cmaps／standard_fonts／wasm）不在代码里，是 pdf.js 用 `fetch`
 * 按需取的静态资源。两条宿主各给一条路：
 *
 *   · dev（页面在 `http://127.0.0.1:5180`）⇒ 中间件直接从 `node_modules/pdfjs-dist` 读；
 *   · 构建（页面在 `file://`）⇒ `closeBundle` 复制进 `dist/pdfjs`，由壳的 `qua-app://` 供。
 *
 * 为什么不在 `public/`：这三个目录约 4 MB 的第三方二进制，进仓没有意义；
 * 构建复制与 dev 直读是同一个来源（node_modules），不会出现「开发能开、打包丢了」。
 */
function pdfjsAssets(): Plugin {
  const pkgRoot = resolve(process.cwd(), 'node_modules/pdfjs-dist')
  const TYPES: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.bcmap': 'application/octet-stream',
    '.pfb': 'application/octet-stream',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.json': 'application/json',
  }
  return {
    name: 'qua-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/pdfjs/')) return next()
        const rel = decodeURIComponent(url.slice('/pdfjs/'.length).split('?')[0] ?? '')
        const file = resolve(pkgRoot, rel)
        if (file !== pkgRoot && !file.startsWith(pkgRoot + sep)) {
          res.statusCode = 403
          res.end()
          return
        }
        try {
          const ext = file.slice(file.lastIndexOf('.'))
          res.setHeader('content-type', TYPES[ext] ?? 'application/octet-stream')
          res.end(readFileSync(file))
        } catch {
          res.statusCode = 404
          res.end()
        }
      })
    },
    closeBundle() {
      if (!existsSync(pkgRoot)) return
      const out = resolve(process.cwd(), 'dist/pdfjs')
      mkdirSync(out, { recursive: true })
      for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
        cpSync(join(pkgRoot, dir), join(out, dir), { recursive: true })
      }
    },
  }
}

export default defineConfig(({ command }) => ({
  base: './',
  plugins: [inlineWasm(), pdfjsAssets()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        /**
         * 图标 path 数据（纯数据、约 1M 源文本）拆成独立 chunk：
         * 仍是静态 import，代码与类型安全零改动，只是让浏览器把「数据」和「代码」
         * 两条下载并行起来（主 chunk 因此小一半，桌面本地盘无感，web 端首屏受益）。
         * emoji 数据的懒加载走的是另一条路（动态 import，见 emoji-catalog）——
         * 它可以懒（只有选择器用）；图标 catalog 被 view 层同步查表，拆离不了主图。
         */
        manualChunks: { 'icon-catalog': ['src/view/icon-catalog.ts'] },
      },
    },
  },
  /**
   * 构建期常量：`true` ⇒ 带测试面（夹具命令 ＋ `window.__qua`）。
   *
   * 为什么不在运行期判 `import.meta.env.DEV`：验收跑在**构建产物**上，那里它恒为 false。
   * 反过来，产品构建不带这个 flag ⇒ 整个测试面在打包时就没了，不是「藏起来」而是不存在。
   */
  define: {
    __QUA_TEST__: JSON.stringify(process.env.VITE_QUA_TEST === '1'),
    __QUA_VERSION__: JSON.stringify(VERSION),
    /**
     * 「测试面在不在这次构建里」的**唯一**编译期判据：dev server（command === 'serve'）
     * 恒真，构建产物看 `VITE_QUA_TEST`。消费方就地写 `const DEV_SURFACE = __QUA_DEV_SURFACE__`
     * ——define 注入的是字面量，esbuild 折叠、rollup 把假分支整个摇出产物；
     * 经参数传布尔做不到这一点（运行时值不参与摇树）。
     */
    __QUA_DEV_SURFACE__: JSON.stringify(command === 'serve' || process.env.VITE_QUA_TEST === '1'),
  },
  /**
   * `jieba-wasm` 的 web 构建用 `new URL('…wasm', import.meta.url)` 延迟取 wasm。
   * dev 预打包会把这个相对 URL 改写掉，所以显式排除；worker 里用 `?inline` 直接
   * 取 wasm 字节（桌面端 `file://` 下不能 fetch 本地文件）。
   */
  optimizeDeps: { exclude: ['jieba-wasm'] },
  /**
   * worker 有自己的一份插件容器（Vite 6）；`?inline` 的 WASM 必须在**那一份**里也登记，
   * 否则 rollup 会把二进制当 JS 解析。
   */
  worker: { format: 'iife', plugins: () => [inlineWasm()] },
  // 固定端口 5180（README 写死的那个）
  server: { port: 5180, strictPort: true },
  preview: { port: 5180, strictPort: true },
}))
