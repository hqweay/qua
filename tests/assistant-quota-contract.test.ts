import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

test('助手工具栏额度入口：移到附件按钮紧右边并移除模型旁重复入口，复用设置读取', () => {
  const ui = read('src/ui/overlay/ai-batch.ts')
  assert.match(
    ui,
    /toolsLeft\.append\(this\.attachmentSlot, this\.quotaBtn, this\.noteWriter\.button\)/,
    '仪表盘按钮紧跟附件按钮',
  )
  assert.doesNotMatch(
    ui,
    /toolsRight\.append\([^)]*this\.quotaBtn/,
    '模型选择旁不再有重复额度入口',
  )
  assert.match(ui, /iconButton\('gauge', t\('ui\.ai\.assistant\.quota\.open'\)/, '小仪表盘按钮')
  assert.match(ui, /new AssistantQuotaPopover\(\{[\s\S]*?trigger: \(\) => this\.quotaBtn/, '锚定触发钮')
  assert.match(ui, /targets: \(\) => this\.controls\?\.quotaTargets\?\.\(\) \?\? \[\]/, '读取全部已配置目标')
  assert.match(ui, /currentConfigId: \(\) => this\.quotaCurrentConfigId\(\)/, '仅传当前配置用于优先排序')
  assert.match(
    ui,
    /parseAssistantModelValue\(controls\.selected\(\)\)[\s\S]*?return parsed\?\.configId \?\? null/,
    '当前组由选中模型配置推出',
  )
  assert.match(ui, /readQuota\?: \(configId: string\) => Promise<QuotaSnapshot>/, '读取来自宿主注入')
  const wiring = read('src/app/wiring/ai-batch.ts')
  assert.match(wiring, /const quotaTargets = \(\): readonly QuotaProviderTarget\[\] =>[\s\S]*?d\.ai\(\)\.configs\.map/, '目标清单来自全部已配置提供商')
  assert.match(wiring, /readQuotaById[\s\S]*?d\.readQuota\(cfg\)/, '装配层透传同一读取函数')
  assert.match(wiring, /readQuota: readQuotaById,\s*\n\s*quotaTargets,/, '入口与侧聊共用全部目标')
  const main = read('src/main.ts')
  assert.match(main, /async function readQuotaForConfig\(cfg: AiConfig\)/, '单一读取函数')
  assert.match(main, /aiConfigBase[\s\S]*?readQuota: readQuotaForConfig/, '设置页复用同一读取')
  assert.match(main, /batchEntry\(\{[\s\S]*?readQuota: readQuotaForConfig/, '助手复用同一读取')
})

test('额度弹窗：汇总全部提供商、不按模型过滤、分组独立加载失败、并发去重与丢弃过期响应', () => {
  const popover = read('src/ui/overlay/assistant-quota-popover.ts')
  assert.match(popover, /aggregateQuotaGroups\([\s\S]*?this\.deps\.currentConfigId\(\)/, '按全部目标汇总并传当前组')
  assert.match(popover, /new QuotaLoadQueue\(\{[\s\S]*?limit: MAX_CONCURRENT_QUOTA_READS/, '读取限制并发')
  assert.match(popover, /this\.queue\.ensureLoaded\(\)/, '首开读取全部')
  assert.match(popover, /refreshAll\(\): void[\s\S]*?this\.queue\.refreshAll\(\)/, '标题刷新重读')
  assert.equal(popover.includes('filterQuotaWindowsForModel'), false, '不按当前模型过滤额度')
  const aggregate = read('src/core/ai/quota-aggregate.ts')
  assert.match(aggregate, /aggregateQuotaGroups/) /* exported pure */
  assert.match(aggregate, /confirmedAccountGroupKey[\s\S]*?quotaAccountKey\(snapshot\)/, '只按已确认账户合并')
  assert.match(aggregate, /mergeGroupWindows/, '同账户相同窗口去重')
  assert.match(aggregate, /Number\(right\.current\) - Number\(left\.current\)[\s\S]*?firstIndex/, '当前组优先，其余稳定')
  assert.match(aggregate, /QuotaLoadQueue[\s\S]*?entry\.token === token/, '过期响应令牌校验')
  assert.match(popover, /quotaShortNotice\(snapshot\)/, '短提示分类共用')
  assert.match(popover, /maskQuotaEmail\(account\.email\)/, '账号邮箱默认遮蔽')
  assert.match(popover, /el\('span', 'ai-quota-pop-scope ui-ellipsis', scope\)/, '模型作用域单独标明')
  assert.match(popover, /quotaWindowTooltipText\(window\)/, '悬停精确时间与已用')
  assert.match(popover, /setInterval\(\(\) => this\.tick\(\), COUNTDOWN_TICK_MS\)/, '打开时倒计时更新')
  assert.match(popover, /pointerdown', this\.onDocPointerDown/, '点击外部关闭')
  assert.match(popover, /e\.key !== 'Escape'[\s\S]*?this\.close\(true\)/, 'Esc 关闭并回焦')
  assert.match(popover, /closeBtn\.addEventListener\('click', \(\) => this\.close\(true\)\)/, '关闭按钮回焦入口')
  assert.match(popover, /noProviders/, '空配置空态')
})

test('设置页额度与助手弹窗共用展示格式化、进度条与短提示/读取', () => {
  const settings = read('src/ui/settings/ai-quota.ts')
  const popover = read('src/ui/overlay/assistant-quota-popover.ts')
  for (const fn of ['createQuotaProgressBar', 'quotaWindowPeriodBaseLabel', 'quotaWindowCompactResetText']) {
    assert.match(popover, new RegExp(fn), `弹窗使用共享 ${fn}`)
  }
  for (const fn of ['createQuotaProgressBar', 'quotaWindowPeriodLabel']) {
    assert.match(settings, new RegExp(fn), `设置页使用共享 ${fn}`)
  }
  assert.match(settings, /from '\.\.\/quota-display\.ts'/, '设置页引用共享展示模块')
  assert.match(popover, /from '\.\.\/quota-display\.ts'/, '弹窗引用共享展示模块')
})

test('弹窗样式：标题固定、限高滚动、分组与当前组、窄屏避边', () => {
  const css = read('src/styles/assistant-quota.css')
  const popup = /\.ai-quota-popover\s*\{([^}]+)\}/.exec(css)?.[1] ?? ''
  assert.match(popup, /position: fixed;[^}]*inset: 0;[^}]*margin: auto;/, '总览以视口为定位容器并居中')
  assert.match(popup, /max-height: 88(?:dvh|%);/, '总览最多占视口高度的 88%')
  assert.match(popup, /max-width: calc\(100(?:vw|%) - 16px\);/, '窄视口左右至少各留 8px')
  assert.match(css, /\.ai-quota-popover\s*\{[\s\S]*?overflow: hidden/, '外框裁剪')
  assert.match(css, /\.ai-quota-pop-body\s*\{[\s\S]*?overflow-y: auto/, '内容区限高滚动')
  assert.match(css, /\.ai-quota-pop-group\[data-current='1'\]/, '当前组高亮')
  assert.match(css, /\.ai-quota-pop-row\s*\{[\s\S]*?display: grid/, '每窗口一行')
  assert.match(css, /\.ai-quota-pop-scope/, '作用域徽标')
  assert.match(css, /\.batch-quota-btn\[data-open='1'\]/, '打开态按钮高亮')
})
