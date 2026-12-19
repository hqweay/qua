import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('助手改回右槽共享面板：同列切换内容面、复用右槽手柄、不再有独立 fixed/z-index 面板', () => {
  const overlays = read('src/styles/overlays.css')
  const rail = read('src/styles/assistant-rail.css')
  const surface = read('src/app/wiring/surface.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const main = read('src/main.ts')

  assert.match(
    overlays,
    /#dock-right\[data-assistant='1'\]\s*>\s*\.dock-tabs,\s*#dock-right\[data-assistant='1'\]\s*>\s*\.dock-stack\s*\{\s*display:\s*none;/,
    '助手打开时只隐藏右槽 tab/卡片内容，与右槽共用同一列',
  )
  assert.doesNotMatch(
    overlays,
    /#dock-right\[data-assistant='1'\]\s*>\s*\.dock-resize[^{]*\{\s*display:\s*none/,
    '右槽宽度手柄必须保留给助手调宽',
  )
  assert.match(overlays, /#center-surface\[data-face='assistant'\]\s*\{[^}]*overflow:\s*hidden;[^}]*padding:\s*0;/, '中心助手 tab 占满主区域表面宿主')
  assert.doesNotMatch(overlays, /--assistant-panel-width|\.ai-batch \.batch-resize|\.ai-batch\s*\{[^}]*position:\s*fixed/s, '助手不再用独立 fixed 浮层或自带的并排宽度变量/手柄')
  assert.doesNotMatch(rail, /body\.assistant-enabled #app/, '不再靠缩窄 #app 与右槽并排')
  assert.match(surface, /current\.face === 'assistant'/, '中心表面宿主接住助手工具面 tab')
  assert.match(surface, /deps\.mountAssistant\(host\)/, '中心助手 tab 复用同一会话视图挂载')
  assert.match(wiring, /mountTab\(/, '助手装配层提供中心 tab 挂载并把同一实例搬过去')
  assert.match(wiring, /setAssistantDom\('tab'\)/, 'tab 挂载有明确的落点状态而非第二会话')
  assert.match(main, /entry\.surface\?\.kind === 'utility' && entry\.surface\.face === 'assistant'/, '中心助手 tab 的开关与切回按表面身份定位')
})

test('入口/命令/右键提供标签页打开路径，并与右槽共享同一会话', () => {
  const main = read('src/main.ts')
  const decls = read('src/core/commands/decls.ts')
  const tags = read('src/app/handlers/tags.ts')

  assert.match(main, /toggle\.addEventListener\('contextmenu'/, '助手入口右键提供在标签页打开')
  assert.match(main, /assistant\.openInTab\(\)/, '右键/展开共用同一 openInTab 入口')
  assert.match(decls, /name: 'core\.ai\/batch-tab'/, '命令表提供在标签页打开助手')
  assert.match(decls, /name: 'core\.ai\/batch'[^\n]*args: \{ place: \{ type: 'string' \} \}/, '既有助手命令接受 place 参数复用同一路由')
  assert.match(tags, /app\.openAiBatch\('tab'\)/, '命令处理器把 tab 落点交给门面')
  assert.match(tags, /a\.place === 'tab' \|\| a\.place === 'center' \? 'tab' : 'dock'/, '命令带 place 时走标签页落点')
})
