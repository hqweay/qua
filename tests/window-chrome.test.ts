/**
 * 窗口 chrome：顶栏在页面缩放下反向补偿回固定 DIP，控件条高度不随缩放变化；
 * 图标档位统一走 --ui-icon-topbar；载荷还带主题档位供原生菜单跟随。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  TITLEBAR_H,
  chromePayloadKey,
  normalizePageZoom,
  pageZoomCssVars,
  parseChromeTheme,
} from '../electron/window-chrome.ts'

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('IPC 档位只认 system/light/dark：坏值一律丢弃，不让 nativeTheme.themeSource 被写进非法值', () => {
  for (const mode of ['system', 'light', 'dark']) assert.equal(parseChromeTheme(mode), mode)
  for (const bad of ['', 'auto', 'DARK', null, undefined, 1, {}, ['dark']]) {
    assert.equal(parseChromeTheme(bad), null)
  }
})

test('preload 去重键包含主题档位：颜色相同但档位从 light 换成 system 也必须再送一次', () => {
  const color = 'rgb(255, 255, 255)'
  const symbol = 'rgb(17, 17, 17)'
  assert.notEqual(
    chromePayloadKey(color, symbol, 'light'),
    chromePayloadKey(color, symbol, 'system'),
  )
  assert.equal(chromePayloadKey(color, symbol, 'dark'), chromePayloadKey(color, symbol, 'dark'))
})

test('100% 时顶栏基准高 42 DIP，页面缩放补偿变量都是 1', () => {
  assert.equal(TITLEBAR_H, 42)
  assert.equal(normalizePageZoom(1), 1)
  assert.deepEqual(pageZoomCssVars(1), { zoom: '1', inverse: '1' })
})

test('缩放系数收进 Electron 范围，反值用于把顶栏抵回固定物理尺寸', () => {
  assert.equal(normalizePageZoom(1.5), 1.5)
  assert.equal(normalizePageZoom(0.5), 0.5)
  const z15 = pageZoomCssVars(1.5)
  assert.equal(z15.zoom, '1.5')
  assert.ok(Math.abs(Number(z15.inverse) - 1 / 1.5) < 1e-9)
  const half = pageZoomCssVars(0.5)
  assert.equal(half.zoom, '0.5')
  assert.equal(half.inverse, '2')
})

test('非法或越界的缩放值退回 100% / 收进 0.25–5，不产生零或无穷', () => {
  for (const bad of [undefined, null, Number.NaN, Infinity, -1, 0, '1.5']) {
    assert.deepEqual(pageZoomCssVars(bad), { zoom: '1', inverse: '1' })
  }
  assert.equal(normalizePageZoom(0.01), 0.25)
  assert.equal(normalizePageZoom(10), 5)
})

test('主进程控件条高度固定为 TITLEBAR_H（不随 zoomFactor 放大）', () => {
  const main = read('../electron/main.ts')
  assert.match(main, /setTitleBarOverlay\(\{\s*height:\s*TITLEBAR_H,/, '窗口 chrome 回送应把控件条高度固定为 TITLEBAR_H')
  assert.doesNotMatch(main, /titlebarOverlayHeight|height:\s*Math\.(round|ceil)\(/, '控件条高度不应再按 zoomFactor 计算')
})

test('顶栏反向补偿与槽让位用同一对 zoom 变量：顶栏反向 zoom、宽度与槽列乘回 zoom、槽内容下移量除回', () => {
  const tokens = read('../src/styles/tokens.css')
  const shell = read('../src/styles/shell.css')
  const slots = read('../src/styles/slots.css')
  assert.match(tokens, /--ui-topbar-h:\s*42px;/, 'tokens.css 顶栏基准高应为 42px')
  assert.match(
    tokens,
    /body\s*\{\s*--ui-topbar-inset:\s*calc\(var\(--ui-topbar-h\)\s*\*\s*var\(--qua-page-zoom-inv,\s*1\)\)/,
    '槽内容应让出反向缩放后的顶栏高度，并在 body 上求值以跟随同步的缩放系数',
  )
  assert.match(shell, /zoom:\s*var\(--qua-page-zoom-inv,\s*1\);/, '顶栏应用反向 zoom 抵消页面缩放')
  assert.match(
    tokens,
    /--qua-page-zoom:\s*1;[\s\S]*--qua-page-zoom-inv:\s*1;/,
    '缩放补偿变量应有静态 1 兜底，运行时由 preload 写入精确 zoomFactor',
  )
  assert.doesNotMatch(
    shell,
    /--qua-page-zoom(?:-inv)?:\s*calc\([^;]*env\(titlebar-area-height/,
    '缩放比不得由 env(titlebar-area-height) 推导：env 按 CSS 像素取整，会让非整数缩放档顶栏尺寸漂移',
  )
  assert.match(
    shell,
    /inline-size:\s*calc\(100vw\s*\*\s*var\(--qua-page-zoom,\s*1\)\);/,
    '顶栏宽度应乘回 zoom 覆盖整个视口',
  )
  assert.match(
    shell,
    /minmax\(var\(--topbar-left-min\),\s*calc\(var\(--dock-left-w\)\s*\*\s*var\(--qua-page-zoom,\s*1\)\)\)/,
    '顶栏左列宽应跟随缩放后的左槽物理宽',
  )
  assert.match(
    shell,
    /minmax\(var\(--topbar-right-min\),\s*calc\(var\(--dock-right-w\)\s*\*\s*var\(--qua-page-zoom,\s*1\)\)\)/,
    '顶栏右列宽应跟随缩放后的右槽物理宽',
  )
  assert.match(shell, /env\(titlebar-area-x,\s*0px\)\s*\*\s*var\(--qua-page-zoom,\s*1\)/, '左让位 env 应换算回物理 DIP')
  assert.match(
    shell,
    /env\(titlebar-area-width,\s*100vw\)\)\s*\*\s*var\(--qua-page-zoom,\s*1\)/,
    '右让位 env 应换算回物理 DIP',
  )
  assert.match(shell, /#app > \.dock\s*\{\s*padding-top:\s*var\(--ui-topbar-inset\);/, '槽内容应从固定物理高的顶栏下面开始')
  assert.match(slots, /top:\s*var\(--ui-topbar-inset\);/, '槽宽度手柄同样从顶栏下缘开始')
  assert.match(
    shell,
    /body:not\(\[data-dock-right='closed'\]\)\s*#app\s*\{[^}]*--dock-right-fit-w:\s*max\(\s*var\(--dock-right-w\),\s*calc\(var\(--topbar-right-min\)\s*\*\s*var\(--qua-page-zoom-inv,\s*1\)\)/,
    '缩小时右槽列宽应不小于固定尺寸的右槽抬头，二者边界不错位',
  )
})

test('顶栏图标统一用 --ui-icon-topbar（20px），按钮命中区仍是 --ui-row-h', () => {
  const tokens = read('../src/styles/tokens.css')
  const shell = read('../src/styles/shell.css')
  assert.match(tokens, /--ui-icon-topbar:\s*20px;/, '应声明顶栏统一图标档 token')
  assert.match(
    shell,
    /#topbar \.ico\s*\{[^}]*inline-size:\s*var\(--ui-icon-topbar\);[^}]*block-size:\s*var\(--ui-icon-topbar\);/,
    '顶栏所有图标（含 data-size=sm 的入口条图标）统一放大到顶栏档',
  )
})

test('preload 用 webFrame zoom 写入补偿变量并在 resize（缩放触发）时同步', () => {
  const preload = read('../electron/preload.ts')
  assert.match(preload, /webFrame\.getZoomFactor\(\)/, 'preload 应读当前页面 zoomFactor')
  assert.match(preload, /setProperty\('--qua-page-zoom',\s*zoom\.zoom\)/, '应写入 --qua-page-zoom')
  assert.match(preload, /setProperty\('--qua-page-zoom-inv',\s*zoom\.inverse\)/, '应写入 --qua-page-zoom-inv')
  assert.match(preload, /addEventListener\('resize',\s*syncPageZoom\)/, '缩放触发 resize 时应刷新补偿变量')
})
