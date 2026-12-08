/**
 * **AI 步骤的审阅面**：「正在问模型」→「准备做的事」都在同一张浮层里就地换。
 *
 * 这里审的不是模型的话，而是**马上要执行的步骤**：块、命令、参数都已经解析好。
 * 用户可以直接改参数、取消某条，再选「执行」或「存成规则」——两者交出去的都是
 * 同一份 `AutomationStep[]`，执行仍归 `runAutomationSteps`，这里不碰数据库。
 *
 * 样式复用提案浮层那一族（`icon-proposals-*`）：几何与层级已经验过，不为一份
 * 新表另造一套类名；契约靠 `data-ai-steps-*` 区分。
 */
import type { AutomationStep } from '../../core/automation/automation.ts'
import type { PropKind } from '../../core/props/props.ts'
import { t } from '../../core/infra/msg.ts'
import type { Layers } from './layers.ts'

/** 一条待审阅的步骤（label 是命令契约给出的标题，不是模型的话） */
export interface AiStepRow {
  step: AutomationStep
  text: string
  label: string
}

/** 参数编辑器的候选域——与产出步骤用的是同一份本地读面 */
export interface AiStepCandidates {
  tags: readonly { id: string; name: string }[]
  propDefs: readonly {
    id: string
    label: string
    kind: PropKind
    choices: readonly { id: string; label: string }[]
  }[]
}

export interface AiStepsReady {
  rows: readonly AiStepRow[]
  drafts: readonly string[]
  skipped: number
  candidates: AiStepCandidates
  /** `saveAsRule`：存成普通自动化块，不执行；否则执行后清空 */
  onApply: (steps: AutomationStep[], saveAsRule: boolean) => void
  onRetry?: () => void
}

export interface AiStepsPendingOpts {
  layers: Layers
  anchor: DOMRect | null
  trigger?: HTMLElement
  count: number
  onCancel: () => void
}

export interface AiStepsPending {
  fill(ready: AiStepsReady): boolean
  fail(text: string, onRetry?: () => void): boolean
}

interface RowState {
  step: AutomationStep
  checked: boolean
}

/** 先开进度面，结果回来就在同一处换成步骤表——不用瞬时 toast 报一个长请求 */
export function openAiStepsPending(o: AiStepsPendingOpts): AiStepsPending {
  let host: HTMLElement | null = null
  let closed = false
  o.layers.openPopover(
    (box) => {
      host = box
      renderPending(box, o.count, o.layers)
    },
    o.anchor,
    () => {
      closed = true
      o.onCancel()
    },
    o.trigger ? { el: o.trigger } : undefined,
  )
  return {
    fill: (ready) => {
      if (closed || !host) return false
      host.removeAttribute('aria-busy')
      host.replaceChildren()
      renderSteps(host, ready, o.layers)
      return true
    },
    fail: (text, onRetry) => {
      if (closed || !host) return false
      host.removeAttribute('aria-busy')
      host.replaceChildren()
      renderFailure(host, text, onRetry, o.layers)
      return true
    },
  }
}

function renderPending(host: HTMLElement, count: number, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.setAttribute('aria-busy', 'true')
  host.dataset.aiStepsPending = ''
  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.steps.title')
  const status = document.createElement('p')
  status.className = 'icon-proposals-hint icon-proposals-status'
  status.textContent = t('ui.ai.steps.pending', { n: String(count) })
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'ui-btn'
  cancel.dataset.aiStepsCancel = ''
  cancel.textContent = t('ui.ai.steps.cancel')
  cancel.addEventListener('click', () => layers.closePopover())
  footer.append(cancel)
  host.append(title, status, footer)
}

function renderFailure(host: HTMLElement, text: string, onRetry: (() => void) | undefined, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.dataset.aiStepsFailure = ''
  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.steps.title')
  const hint = document.createElement('p')
  hint.className = 'icon-proposals-hint'
  hint.textContent = text
  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  if (onRetry) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'ui-btn'
    retry.dataset.aiStepsRetry = ''
    retry.textContent = t('ui.ai.steps.retry')
    retry.addEventListener('click', () => {
      layers.closePopover()
      onRetry()
    })
    footer.append(retry)
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'ui-btn'
  close.dataset.aiStepsClose = ''
  close.textContent = t('ui.ai.steps.close')
  close.addEventListener('click', () => layers.closePopover())
  footer.append(close)
  host.append(title, hint, footer)
}

/** 参数编辑器：模型给的只是起点，用户可以改到任何已有 id 或合法值 */
function argEditor(row: AiStepRow, st: RowState, candidates: AiStepCandidates, changed: () => void): HTMLElement {
  if (row.step.cmd === 'core.tags/add') {
    const sel = document.createElement('select')
    sel.dataset.aiStepsArg = 'tagId'
    for (const tag of candidates.tags) {
      const opt = document.createElement('option')
      opt.value = tag.id
      opt.textContent = tag.name
      sel.append(opt)
    }
    sel.value = String(st.step.args.tagId ?? '')
    sel.addEventListener('change', () => {
      st.step.args = { ...st.step.args, tagId: sel.value }
      changed()
    })
    return sel
  }
  if (row.step.cmd === 'core.props/set-value') {
    const propId = String(st.step.args.propId ?? '')
    const def = candidates.propDefs.find((d) => d.id === propId)
    if (def?.kind === 'select') {
      const sel = document.createElement('select')
      sel.dataset.aiStepsArg = 'value'
      for (const choice of def.choices) {
        const opt = document.createElement('option')
        opt.value = choice.id
        opt.textContent = choice.label
        sel.append(opt)
      }
      sel.value = String(st.step.args.value ?? '')
      sel.addEventListener('change', () => {
        st.step.args = { ...st.step.args, value: sel.value }
        changed()
      })
      return sel
    }
    const input = document.createElement('input')
    input.type = def?.kind === 'number' ? 'number' : 'text'
    input.dataset.aiStepsArg = 'value'
    input.value = String(st.step.args.value ?? '')
    input.addEventListener('change', () => {
      const raw = input.value
      const value = def?.kind === 'number' && raw.trim() !== '' ? Number(raw) : raw
      st.step.args = { ...st.step.args, value }
      changed()
    })
    return input
  }
  const input = document.createElement('input')
  input.type = 'text'
  input.dataset.aiStepsArg = 'icon'
  input.value = String(st.step.args.icon ?? '')
  input.addEventListener('change', () => {
    st.step.args = { ...st.step.args, icon: input.value.trim() }
    changed()
  })
  return input
}

function renderSteps(host: HTMLElement, o: AiStepsReady, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.dataset.aiStepsReady = ''
  const state: RowState[] = o.rows.map((r) => ({
    step: { cmd: r.step.cmd, args: { ...r.step.args } },
    checked: true,
  }))

  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.steps.title')
  const hint = document.createElement('p')
  hint.className = 'icon-proposals-hint'
  hint.textContent = t('ui.ai.steps.hint')
  host.append(title, hint)

  const list = document.createElement('div')
  list.className = 'icon-proposals-list'
  host.append(list)

  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const apply = document.createElement('button')
  apply.type = 'button'
  apply.className = 'ui-btn icon-proposals-apply'
  apply.dataset.aiStepsApply = ''
  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'ui-btn'
  save.dataset.aiStepsSave = ''
  save.textContent = t('ui.ai.steps.save')

  const picked = (): AutomationStep[] =>
    state.filter((s) => s.checked).map((s) => ({ cmd: s.step.cmd, args: { ...s.step.args } }))
  const repaint = (): void => {
    const n = picked().length
    apply.textContent = t('ui.ai.steps.apply', { n: String(n) })
    apply.disabled = n === 0
    save.disabled = n === 0
  }
  for (let i = 0; i < o.rows.length; i++) {
    const row = o.rows[i]!
    const st = state[i]!
    const line = document.createElement('label')
    line.className = 'icon-proposals-row'
    line.dataset.aiStepsRow = ''
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = st.checked
    box.addEventListener('change', () => {
      st.checked = box.checked
      repaint()
    })
    const text = document.createElement('span')
    text.className = 'icon-proposals-text'
    text.textContent = `${row.label} · ${row.text.trim() === '' ? t('ui.ai.steps.emptyBlock') : row.text}`
    line.append(box, text, argEditor(row, st, o.candidates, repaint))
    list.append(line)
  }
  if (o.drafts.length > 0) {
    const drafts = document.createElement('div')
    drafts.className = 'icon-proposals-hint'
    drafts.dataset.aiStepsDrafts = ''
    drafts.textContent = `${t('ui.ai.steps.drafts')}：${o.drafts.join('；')}`
    host.append(drafts)
  }
  if (o.skipped > 0) {
    const skipped = document.createElement('div')
    skipped.className = 'icon-proposals-hint'
    skipped.textContent = t('ui.ai.steps.skipped', { n: String(o.skipped) })
    host.append(skipped)
  }

  apply.addEventListener('click', () => {
    const steps = picked()
    if (steps.length === 0) return
    layers.closePopover()
    o.onApply(steps, false)
  })
  save.addEventListener('click', () => {
    const steps = picked()
    if (steps.length === 0) return
    layers.closePopover()
    o.onApply(steps, true)
  })
  footer.append(apply, save)
  if (o.onRetry) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'ui-btn'
    retry.dataset.aiStepsRetry = ''
    retry.textContent = t('ui.ai.steps.retry')
    retry.addEventListener('click', () => {
      layers.closePopover()
      o.onRetry?.()
    })
    footer.append(retry)
  }
  host.append(footer)
  repaint()
}
