/** Build Windows, macOS and web icons from the transparent light-background master.
 * node scripts/make-icon.mjs (Playwright Chromium, system Chrome/Edge, or QUA_CHROME).
 * No font, macOS-only utilities, or image-converter package is required.
 */
import { chromium } from 'playwright-core'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = (path, bytes) => writeFileSync(join(root, path), bytes)
const light = readFileSync(join(root, 'site/assets/qua-mark.svg'), 'utf8')
const dark = light.replace('#101010', '#F5F5F7').replace('#C8C8C8', '#3F3F41')
const tile = dark.replace('<g ', '<rect x="28.5" y="14.5" width="100" height="100" rx="22" fill="#0B0A0F"/>\n  <g ')
const systemBrowsers = {
  win32: [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).flatMap((dir) => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map((p) => join(dir, p))),
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'],
}
const executablePath = process.env.QUA_CHROME || [chromium.executablePath(), ...(systemBrowsers[process.platform] ?? [])].find(existsSync)
const browser = await chromium.launch({ executablePath, headless: true })
const sizes = [16, 32, 48, 64, 128, 256, 512, 1024]
const png = new Map()
const rgba = new Map()
try {
  const page = await browser.newPage()
  // Sample the vector at 2× the destination size before downscaling tiny glyphs.
  for (const size of sizes) {
    const result = await page.evaluate(async ({ svg, size }) => {
      const source = new Image()
      source.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replaceAll('"512"', '"' + size * 2 + '"'))
      await source.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(source, 0, 0, size, size)
      return {
        png: canvas.toDataURL('image/png').split(',')[1],
        rgba: size <= 32 ? Array.from(ctx.getImageData(0, 0, size, size).data) : null,
      }
    }, { svg: tile, size })
    png.set(size, Buffer.from(result.png, 'base64'))
    if (result.rgba) rgba.set(size, result.rgba)
  }
} finally {
  await browser.close()
}

// PNG-embedded ICO (Vista+).
const icoSizes = [16, 32, 48, 64, 128, 256]
const icoDir = Buffer.alloc(6 + 16 * icoSizes.length)
icoDir.writeUInt16LE(1, 2)
icoDir.writeUInt16LE(icoSizes.length, 4)
let offset = icoDir.length
for (const [i, size] of icoSizes.entries()) {
  const at = 6 + i * 16
  icoDir[at] = icoDir[at + 1] = size % 256
  icoDir.writeUInt16LE(1, at + 4)
  icoDir.writeUInt16LE(32, at + 6)
  icoDir.writeUInt32LE(png.get(size).length, at + 8)
  icoDir.writeUInt32LE(offset, at + 12)
  offset += png.get(size).length
}
// Native macOS ic04/ic05 ARGB planes. Literal RLE runs must stay within each plane.
function argb(size) {
  const data = rgba.get(size)
  const parts = [Buffer.from('ARGB')]
  for (const channel of [3, 0, 1, 2]) {
    for (let i = 0; i < size * size; i += 128) {
      const count = Math.min(128, size * size - i)
      const run = Buffer.alloc(1 + count)
      run[0] = count - 1
      for (let j = 0; j < count; j++) run[1 + j] = data[4 * (i + j) + channel]
      parts.push(run)
    }
  }
  return Buffer.concat(parts)
}
function chunk(id, body) {
  const head = Buffer.alloc(8)
  head.write(id, 0, 4, 'ascii')
  head.writeUInt32BE(8 + body.length, 4)
  return Buffer.concat([head, body])
}
const icns = Object.entries({ ic04: 16, ic05: 32, ic07: 128, ic08: 256, ic09: 512, ic10: 1024,
  ic11: 32, ic12: 64, ic13: 256, ic14: 512 }).map(([id, size]) =>
  chunk(id, id === 'ic04' || id === 'ic05' ? argb(size) : png.get(size)))
out('build/icon.ico', Buffer.concat([icoDir, ...icoSizes.map((size) => png.get(size))]))
out('build/icon.icns', chunk('icns', Buffer.concat(icns)))
out('build/icon.png', png.get(512))
out('site/assets/icon.png', png.get(512))
out('site/assets/qua-mark-dark.svg', dark)
console.log('Built Qua icons: Windows ICO (6), macOS ICNS (10), desktop/site PNG, dark SVG.')
