import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('助手右槽共享面板与中心标签页各自独立：同列切换内容面、不另造 fixed/z-index 浮层', () => {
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
  assert.match(overlays, /#center-surface\[data-face='assistant'\]\s*\{[^}]*overflow:\s*hidden;[^}]*padding:\s*var\(--ui-topbar-btn\)\s+0\s+0;/, '中心助手 tab 占满主区域表面宿主')
  assert.doesNotMatch(overlays, /--assistant-panel-width|\.ai-batch \.batch-resize|\.ai-batch\s*\{[^}]*position:\s*fixed/s, '助手不再用独立 fixed 浮层或自带的并排宽度变量/手柄')
  assert.doesNotMatch(rail, /body\.assistant-enabled #app/, '不再靠缩窄 #app 与右槽并排')
  assert.match(surface, /current\.face === 'assistant'/, '中心表面宿主接住助手工具面 tab')
  assert.match(surface, /deps\.mountAssistant\(host\)/, '中心助手 tab 挂载独立视图')
  assert.match(wiring, /let dockMode = false/, '右槽侧面展开状态独立存位')
  assert.match(wiring, /let tabCard: BatchCard \| null = null/, '中心助手标签页有独立视图实例')
  assert.match(wiring, /function expandSide[\s\S]*?function collapseSide/, '侧面展开/收起函数不关闭中心 tab')
  assert.match(wiring, /function backToSidebar[\s\S]*?d\.placement\.closeTab\(\)/, '返回侧栏才关闭中心助手 tab 并保留侧面会话')
  assert.match(wiring, /function createView[\s\S]*?card\.bindAssistant\(controls\)/, '两个落点共享同一会话控制器与规范快照')
  assert.match(main, /entry\.surface\?\.kind === 'utility' && entry\.surface\.face === 'assistant'/, '中心助手 tab 的开关与切回按表面身份定位')
})

test('入口/命令/右键提供标签页打开路径，配置模型不关闭助手标签页', () => {
  const main = read('src/main.ts')
  const decls = read('src/core/commands/decls.ts')
  const tags = read('src/app/handlers/tags.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const ui = read('src/ui/overlay/ai-batch.ts')

  assert.match(main, /toggle\.addEventListener\('contextmenu'/, '助手入口右键提供在标签页打开')
  assert.match(main, /assistant\.openInTab\(\)/, '右键/展开共用同一 openInTab 入口')
  assert.match(decls, /name: 'core\.ai\/batch-tab'/, '命令表提供在标签页打开助手')
  assert.match(decls, /name: 'core\.ai\/batch'[^\n]*args: \{ place: \{ type: 'string' \} \}/, '既有助手命令接受 place 参数复用同一路由')
  assert.match(tags, /app\.openAiBatch\('tab'\)/, '命令处理器把 tab 落点交给门面')
  assert.match(tags, /a\.place === 'tab' \|\| a\.place === 'center' \? 'tab' : 'dock'/, '命令带 place 时走标签页落点')
  assert.match(wiring, /configure: view => \{[\s\S]*?if \(view === 'dock'\) collapseSide\(false\)[\s\S]*?d\.configure\(\)/, '配置模型只收起来自右槽侧面的入口，不关闭中心助手 tab')
  assert.match(ui, /configure\(this\.root\.dataset\.view === 'tab' \? 'tab' : 'dock'\)/, '卡片按所在视图报告配置入口来源')
  assert.match(main, /configure: \(\) => app\.openSurface\(\{ kind: 'utility', id: 'settings' \}, \{ section: 'ai' \}\)/, '配置模型走独立设置标签页路由')
})

test('助手空态提示文案已清理，保留配置模型入口与真实错误反馈', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.doesNotMatch(ui, /ui\.ai\.batch\.noMaterial|batch-material-empty|ui\.ai\.noConfig|batch-config-guide|batch-guide-text/, '助手 UI 不再渲染无材料/无模型配置空态提示')
  assert.doesNotMatch(zh, /'ui\.ai\.batch\.(noMaterial|empty)'/, '中文字典清理无材料空态文案')
  assert.doesNotMatch(en, /'ui\.ai\.batch\.(noMaterial|empty)'/, '英文字典清理无材料空态文案')
  assert.doesNotMatch(read('src/app/wiring/ai-batch.ts'), /ui\.ai\.batch\.empty/, '空页不再写入 0 材料空态说明')
  assert.match(ui, /this\.materials\.hidden = chips\.length === 0/, '0 材料时隐藏材料区占位与计数')
  assert.match(ui, /if \(chips\.length > 0 && sourceCount > 0\)[\s\S]*?ui\.ai\.batch\.count/, '只有存在材料时才显示计数')
  assert.match(ui, /this\.modelConfigBtn = textIconButton\('settings', t\('ui\.ai\.batch\.config'\)/, '未配置模型仍保留「配置模型」按钮入口')
  assert.match(ui, /this\.status\.dataset\.tone = tone/, '真实错误/失败状态仍通过状态行显示')
})
