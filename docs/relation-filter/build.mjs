import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const template = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const entry = '<script type="module" src="./preview.ts"></script>'
if (!template.includes(entry)) throw new Error('Missing preview entry point')

const { outputFiles } = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['preview.ts'],
  bundle: true,
  write: false,
  minify: true,
  charset: 'utf8',
  target: 'es2022',
})
const html = template.replace(entry, () => `<script>${outputFiles[0].text}</script>`)
const dir = new URL('../../shots/', import.meta.url)
await mkdir(dir, { recursive: true })
await writeFile(new URL('qua-relation-filter.html', dir), html)
console.log('shots/qua-relation-filter.html', Buffer.byteLength(html), 'bytes')
