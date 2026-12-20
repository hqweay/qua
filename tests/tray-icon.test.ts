/**
 * 托盘图标资源契约：
 *   · 打包后 build/ 不在 files 里，icon 必须由 extraResources 拷到 resources 根，代码才找得到；
 *   · Windows 候选优先 ico，并缩出 16/20/24/28/32 的 DPI 档，不把 256/512 大图直接交给系统缩放；
 *   · 开发目录与安装包 resources 两处路径都要在候选里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { trayIconCandidates, trayIconRepresentations } from '../electron/tray-icon.ts'

test('托盘图标候选：Windows 先 ico 后 png，开发目录与 resources 两处都覆盖', () => {
  const candidates = trayIconCandidates({
    platform: 'win32',
    appPath: 'C:/app',
    resourcesPath: 'C:/app/resources',
  })
  assert.deepEqual(candidates, [
    join('C:/app', 'build', 'icon.ico'),
    join('C:/app', 'build', 'icon.png'),
    join('C:/app/resources', 'icon.ico'),
    join('C:/app/resources', 'icon.png'),
  ])
})

test('托盘图标候选：非 Windows 优先 png；没有 resourcesPath 时只查开发目录', () => {
  const mac = trayIconCandidates({ platform: 'darwin', appPath: '/app', resourcesPath: '/app/Resources' })
  assert.deepEqual(mac, [
    join('/app', 'build', 'icon.png'),
    join('/app', 'build', 'icon.ico'),
    join('/app/Resources', 'icon.png'),
    join('/app/Resources', 'icon.ico'),
  ])
  const linux = trayIconCandidates({ platform: 'linux', appPath: '/app' })
  assert.deepEqual(linux, [join('/app', 'build', 'icon.png'), join('/app', 'build', 'icon.ico')])
})

test('托盘尺寸档：Windows 覆盖 100%–200% DPI，都是 16 逻辑像素的正整数缩放', () => {
  const reps = trayIconRepresentations('win32')
  assert.deepEqual(reps, [
    { size: 16, scaleFactor: 1 },
    { size: 20, scaleFactor: 1.25 },
    { size: 24, scaleFactor: 1.5 },
    { size: 28, scaleFactor: 1.75 },
    { size: 32, scaleFactor: 2 },
  ])
  for (const rep of reps) {
    assert.equal(rep.size, Math.round(16 * rep.scaleFactor))
  }
  assert.deepEqual(trayIconRepresentations('darwin'), [
    { size: 16, scaleFactor: 1 },
    { size: 32, scaleFactor: 2 },
  ])
})

test('打包配置把托盘图标资源放进 resources 根：与主进程 resourcesPath 候选对齐', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    build?: { extraResources?: Array<{ from?: string; to?: string }> }
  }
  const resources = pkg.build?.extraResources ?? []
  assert.ok(
    resources.some((r) => r.from === 'build/icon.ico' && r.to === 'icon.ico'),
    'Windows 托盘 ico 必须经 extraResources 落到 resources/icon.ico',
  )
  assert.ok(
    resources.some((r) => r.from === 'build/icon.png' && r.to === 'icon.png'),
    'macOS/回退托盘 png 必须经 extraResources 落到 resources/icon.png',
  )
})
