import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

test('助手工具栏额度入口：模型选择旁的小仪表盘按钮，首开走弹窗并复用设置读取', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  assert.match(
    ui,
    /toolsRight\.append\(this\.modelPicker, this\.quotaBtn, this\.modelConfigBtn/,
    '仪表盘按钮紧邻模型选择',
  )
  assert.match(ui, /iconButton\('gauge', t\('ui\.ai\.assistant\.quota\.open'\)/, '小仪表盘按钮')
  assert.match(ui, /new AssistantQuotaPopover\(\{[\s\S]*?trigger: \(\) => this\.quotaBtn/, '锚定触发钮')
  assert.match(
    ui,
    /const sessionId = controls\.sessions\(\)\.activeId \?\? ''[\s\S]*?key: `\$\{sessionId\}\\u0000\$\{parsed\.configId\}\\u0000\$\{parsed\.model\}`/,
    '上下文键按会话 + 提供商实例 + 模型',
  )
  assert.match(ui, /this\.syncQuotaContext\(\)/, '模型/会话刷新时清上下文')
  assert.match(ui, /readQuota\?: \(configId: string\) => Promise<QuotaSnapshot>/, '读取来自宿主注入')
  const wiring = read('src/app/wiring/ai-batch.ts')
  assert.match(wiring, /readQuotaById[\s\S]*?d\.readQuota\(cfg\)/, '装配层透传同一读取函数')
  const main = read('src/main.ts')
  assert.match(main, /async function readQuotaForConfig\(cfg: AiConfig\)/, '单一读取函数')
  assert.match(main, /aiConfigBase[\s\S]*?readQuota: readQuotaForConfig/, '设置页复用同一读取')
  assert.match(main, /batchEntry\(\{[\s\S]*?readQuota: readQuotaForConfig/, '助手复用同一读取')
})

test('助手额度弹窗：过滤当前模型、遮蔽邮箱、分类短提示、锚定避边、外部/Esc 关闭与倒计时更新', () => {
  const popover = read('src/ui/overlay/assistant-quota-popover.ts')
  assert.match(popover, /filterQuotaWindowsForModel\(this\.snapshot, ctx\?\.model\)/, '按当前模型过滤窗口')
  assert.match(popover, /maskQuotaEmail\(account\.email\)/, '邮箱默认遮蔽')
  assert.match(popover, /quotaShortNotice\(filtered\)/, '无订阅/不支持/错误短提示共用分类')
  assert.match(popover, /resolveAssistantPickerPosition\(/, '复用锚定几何避边')
  assert.match(popover, /maxWidth: POPOVER_MAX_WIDTH/, '窄栏最大宽度')
  assert.match(popover, /pointerdown', this\.onDocPointerDown/, '点击外部关闭')
  assert.match(popover, /mousedown', this\.onDocPointerDown/, '点击外部关闭（兼容）')
  assert.match(popover, /e\.key !== 'Escape'[\s\S]*?this\.close\(true\)/, 'Esc 关闭并回焦')
  assert.match(popover, /quotaWindowTooltipText\(window\)/, '悬停精确时间与已用')
  assert.match(popover, /data-tip|dataset\.tip/, '悬停说明走提示层')
  assert.match(popover, /setInterval\(\(\) => this\.tick\(\), COUNTDOWN_TICK_MS\)/, '打开时倒计时更新')
  assert.match(popover, /quotaWindowCompactResetText\(item\.window, now\)/, '只更新倒计时文本')
  assert.match(popover, /syncContext\(\): void[\s\S]*?this\.snapshot = null/, '切换上下文清旧快照')
  assert.match(popover, /this\.planEl\.textContent = account\.plan/, '显示套餐')
  assert.match(popover, /this\.nameEl\.textContent = provider/, '显示提供商')
})

test('设置页额度与助手弹窗共用展示格式化与进度条（不各写一套）', () => {
  const settings = read('src/ui/settings/ai-quota.ts')
  const popover = read('src/ui/overlay/assistant-quota-popover.ts')
  for (const fn of ['createQuotaProgressBar', 'quotaWindowPeriodLabel']) {
    assert.match(settings, new RegExp(fn), `设置页使用共享 ${fn}`)
    assert.match(popover, new RegExp(fn), `弹窗使用共享 ${fn}`)
  }
  assert.match(settings, /from '\.\.\/quota-display\.ts'/, '设置页引用共享展示模块')
})

test('弹窗样式：固定锚定浮层、单行周期/剩余/进度条/倒计时、窄栏不溢出', () => {
  const css = read('src/styles/assistant-quota.css')
  assert.match(css, /\.ai-quota-popover\s*\{[\s\S]*?position: fixed/, '固定定位锚定')
  assert.match(css, /max-width: calc\(100vw - 16px\)/, '窄视口夹在边内')
  assert.match(css, /\.ai-quota-pop-row\s*\{[\s\S]*?display: grid/, '每个窗口一行')
  assert.match(css, /\.ai-quota-pop-row\s*\{[\s\S]*?grid-template-columns:/, '周期/进度/重置分列')
  assert.match(css, /\.batch-quota-btn\[data-open='1'\]/, '打开态按钮高亮')
})
