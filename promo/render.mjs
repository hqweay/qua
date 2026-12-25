import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.', import.meta.url))
const preview = process.argv.slice(2).map(Number)
const fps = 30
const browser = await chromium.launch({
  executablePath: process.env.QUA_CHROME,
  args: ['--disable-gpu', '--font-render-hinting=none', '--force-color-profile=srgb']
})
await mkdir(dir + 'dist', { recursive: true })
async function renderer() {
  const page = await browser.newPage()
  page.on('pageerror', err => console.error(err))
  await page.goto(new URL('index.html', import.meta.url).href)
  await page.evaluate(() => document.fonts.ready)
  return async time => {
    const data = await page.evaluate(t => {
      frame(t)
      return canvas.toDataURL('image/jpeg', .985).split(',')[1]
    }, time)
    return Buffer.from(data, 'base64')
  }
}
try {
  if (preview.length) {
    const draw = await renderer()
    for (const time of preview) await writeFile(dir + 'dist/' + time + '.jpg', await draw(time))
  } else {
    const pages = await Promise.all(Array.from({length: 4}, renderer))
    const ff = spawn('ffmpeg', [
      '-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
      '-i', 'mix.m4a', '-map', '0:v', '-map', '1:a', '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-threads', '10', '-colorspace', 'bt709',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:a', 'copy', '-movflags', '+faststart',
      '-metadata', 'title=相 Qua · 去湖边看日出', '-t', '30', 'dist/Qua-30s.mp4'
    ], {cwd: dir, stdio: ['pipe','inherit','inherit']})
    const done = once(ff, 'close')
    for (let i = 0; i < fps * 30; i += pages.length) {
      const frames = await Promise.all(pages.map((draw, j) => draw((i+j)/fps)))
      for (const jpg of frames) if (!ff.stdin.write(jpg)) await once(ff.stdin, 'drain')
      if (i % (fps * 2) === 0) console.log(i, '/', fps * 30)
    }
    ff.stdin.end()
    if ((await done)[0] !== 0) throw Error('FFmpeg export failed')
  }
} finally {
  await browser.close()
}
