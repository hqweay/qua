/**
 * `qua:window-chrome` 载荷里主题档位的纯判据。
 *
 * 主进程靠它决定 `nativeTheme.themeSource`：坏值必须被挡住，档位变化不能被
 * preload 的发送去重吃掉（否则「亮」切「跟随系统」而颜色相同时，原生菜单留在旧档）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromePayloadKey, parseChromeTheme } from '../electron/window-chrome.ts'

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
