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
import type { AiStepCurrent } from '../../core/ai/step-current.ts'
import type { PropKind } from '../../core/props/props.ts'
import { t } from '../../core/infra/msg.ts'
import { createIcon, renderIcon } from '../../view/icons.ts'
import { renderIconPicker } from './icon-picker.ts'
import type { Layers } from './layers.ts'
import { dirPickButton, openDirMenu, setDirPickLabel, type DirOption } from '../chrome/dir-pick.ts'

/** 一条待审阅的步骤；`current` 只用在 hover 与对照，不再把正文重复一遍 */
export interface AiStepRow {
  step: AutomationStep
  text: string
  label: string
  current?: AiStepCurrent
  conflict: boolean
}

/** 参数编辑器的候选域——与产出步骤用的是同一份本地读面 */
export interface AiStepCandidates {
  tags: readonly { id: string; name: string }[]
  /** 每块现有标签：摘标签只能从这块挂着的里面挑 */
  blockTags: readonly { blockId: string; tags: readonly { id: string; name: string }[] }[]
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
  onApply: (steps: AutomationStep[], saveAsRule: boolean, approvedOverwrites: readonly number[]) => void
  onRetry?: () => void
}

export interface AiStepsPendingOpts {
  layers: Layers
  anchor: DOMRect | null
  trigger?: HTMLElement
  count: number
  /** 实际将发送的字符数（system + user）；让成本在调用那一刻可见 */
  chars: number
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
      renderPending(box, o.count, o.chars, o.layers)
    },
    o.anchor,
    () => {
      closed = true
      o.onCancel()
    },
    o.trigger ? { el: o.trigger } : undefined,
    undefined,
    // 参数格是开放目录（标签/字段/选项），菜单住在审阅浮层之上，不拆浮层
    { hostsMenus: true },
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

function renderPending(host: HTMLElement, count: number, chars: number, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.setAttribute('aria-busy', 'true')
  host.dataset.aiStepsPending = ''
  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.steps.title')
  const status = document.createElement('p')
  status.className = 'icon-proposals-hint icon-proposals-status'
  status.textContent = t('ui.ai.steps.pendingChars', { n: String(count), chars: String(chars) })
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

/**
 * 开放目录的参数格（全库标签／全部属性定义／选项值，都随库增长）：
 * 按钮显示当前项的人话，点开可搜索菜单；挑完就地换标签，整表不重画。
 */
function dirArgButton(o: {
  arg: string
  layers: Layers
  options: readonly DirOption[]
  current: string
  apply: (id: string) => void
}): HTMLButtonElement {
  let current = o.current
  const labelOf = (id: string): string => o.options.find((x) => x.id === id)?.label ?? o.options[0]?.label ?? ''
  const btn = dirPickButton({
    className: 'ui-field',
    label: labelOf(current),
    chevron: true,
    onOpen: (trigger) => {
      openDirMenu(o.layers, {
        trigger,
        current,
        options: o.options,
        onPick: (id) => {
          current = id
          o.apply(id)
          btn.value = id
          setDirPickLabel(btn, labelOf(id))
        },
      })
    },
  })
  btn.dataset.aiStepsArg = o.arg
  // 值同步到 .value：读方按控件取值时与原生下拉同一契约
  btn.value = current
  return btn
}

/** 参数编辑器：模型给的只是起点，用户可以改到任何已有 id 或合法值 */
function argEditor(
  row: AiStepRow,
  st: RowState,
  candidates: AiStepCandidates,
  layers: Layers,
  changed: () => void,
): HTMLElement {
  if (row.step.cmd === 'core.tags/add' || row.step.cmd === 'core.tags/remove') {
    // 摘标签只能挑这块现在挂着的；加标签从全库标签表挑
    const options =
      row.step.cmd === 'core.tags/remove'
        ? (candidates.blockTags.find((b) => b.blockId === String(st.step.args.blockId ?? ''))?.tags ?? [])
        : candidates.tags
    return dirArgButton({
      arg: 'tagId',
      layers,
      options: options.map((tag) => ({ id: tag.id, label: tag.name })),
      current: String(st.step.args.tagId ?? ''),
      apply: (tagId) => {
        st.step.args = { ...st.step.args, tagId }
        changed()
      },
    })
  }
  if (row.step.cmd === 'core.props/clear-value') {
    return dirArgButton({
      arg: 'propId',
      layers,
      options: candidates.propDefs.map((d) => ({ id: d.id, label: d.label })),
      current: String(st.step.args.propId ?? ''),
      apply: (propId) => {
        st.step.args = { ...st.step.args, propId }
        changed()
      },
    })
  }
  const propId = String(st.step.args.propId ?? '')
  const def = candidates.propDefs.find((d) => d.id === propId)
  if (def?.kind === 'select') {
    return dirArgButton({
      arg: 'value',
      layers,
      options: def.choices.map((choice) => ({ id: choice.id, label: choice.label })),
      current: String(st.step.args.value ?? ''),
      apply: (value) => {
        st.step.args = { ...st.step.args, value }
        changed()
      },
    })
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

/** 动作的“是什么”靠图标说，名字退到 hover——一行里不再重复正文 */
function kindIcon(row: AiStepRow): HTMLElement {
  const icon = document.createElement('span')
  icon.className = 'ai-steps-kind'
  const tag = row.step.cmd.startsWith('core.tags/')
  icon.dataset.aiStepsKind = tag ? 'tag' : 'prop'
  icon.dataset.tip = row.label
  renderIcon(icon, tag ? 'lucide:tag' : 'lucide:list', 'circle', 'sm')
  return icon
}

/**
 * 图标提案：画的是**图标本身**，点它就地开选择器（不另开浮层顶掉宿主）。
 * 选完只改这一步的参数，整张表重画——与图标提案面同一条纪律。
 */
function iconStepEditor(
  st: RowState,
  label: string,
  list: HTMLElement,
  layers: Layers,
  repaint: () => void,
): HTMLElement {
  const face = document.createElement('button')
  face.type = 'button'
  face.className = 'icon-proposals-face ai-steps-icon'
  face.dataset.aiStepsIcon = ''
  face.dataset.tip = `${label} · ${t('ui.ai.steps.change')}`
  renderIcon(face, String(st.step.args.icon ?? ''), 'sparkles', 'md')
  face.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const swap = document.createElement('div')
    swap.className = 'icon-proposals-picker'
    renderIconPicker(swap, {
      layers,
      anchor: null,
      current: String(st.step.args.icon ?? ''),
      keepOpen: true,
      onPick: (icon) => {
        st.step.args = { ...st.step.args, icon }
        repaint()
      },
    })
    list.replaceChildren(swap)
  })
  return face
}

function renderSteps(host: HTMLElement, o: AiStepsReady, layers: Layers): void {
  host.classList.add('icon-proposals')
  host.dataset.aiStepsReady = ''
  const state: RowState[] = o.rows.map((r) => ({
    step: { cmd: r.step.cmd, args: { ...r.step.args } },
    checked: !r.conflict,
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

  const picked = (): { steps: AutomationStep[]; overwrites: number[] } => {
    const steps: AutomationStep[] = []
    const overwrites: number[] = []
    for (let i = 0; i < state.length; i++) {
      if (!state[i]!.checked) continue
      if (o.rows[i]!.conflict) overwrites.push(steps.length)
      steps.push({ cmd: state[i]!.step.cmd, args: { ...state[i]!.step.args } })
    }
    return { steps, overwrites }
  }
  const repaint = (): void => {
    const n = picked().steps.length
    apply.textContent = t('ui.ai.steps.apply', { n: String(n) })
    apply.disabled = n === 0
    save.disabled = n === 0
  }
  const paintRows = (): void => {
    list.replaceChildren()
    let lastTarget = ''
    let targetNo = 0
    for (let i = 0; i < o.rows.length; i++) {
      const row = o.rows[i]!
      const st = state[i]!
      const target = String(row.step.args.blockId ?? '')
      if (target !== lastTarget) {
        lastTarget = target
        targetNo++
        const head = document.createElement('div')
        head.className = 'ai-steps-group'
        const mark = document.createElement('span')
        mark.className = 'ai-steps-target'
        mark.textContent = String(targetNo)
        mark.dataset.tip = t('ui.ai.steps.targetTip', {
          text: row.text.trim() === '' ? t('ui.ai.steps.emptyBlock') : row.text.trim().slice(0, 80),
        })
        head.append(mark)
        list.append(head)
      }
      const line = document.createElement('div')
      line.className = 'icon-proposals-row ai-steps-row'
      line.dataset.aiStepsRow = ''
      line.dataset.conflict = row.conflict ? '1' : '0'
      line.dataset.keep = st.checked ? '0' : '1'
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = st.checked
      box.dataset.tip = st.checked ? t('ui.ai.steps.overwriteTip') : t('ui.ai.steps.keepTip')
      box.addEventListener('change', () => {
        st.checked = box.checked
        line.dataset.keep = box.checked ? '0' : '1'
        box.dataset.tip = box.checked ? t('ui.ai.steps.overwriteTip') : t('ui.ai.steps.keepTip')
        repaint()
      })
      line.append(box)
      if (row.current) {
        const current = document.createElement('span')
        current.className = 'ai-steps-current ui-ellipsis'
        current.dataset.aiStepsCurrent = ''
        if (row.current.kind === 'icon') {
          renderIcon(current, row.current.value, 'circle', 'sm')
          current.dataset.tip = t('ui.ai.steps.currentIcon')
        } else {
          current.textContent = row.current.display
          current.dataset.tip = t('ui.ai.steps.currentTip', { text: row.current.display })
        }
        const arrow = document.createElement('span')
        arrow.className = 'ai-steps-arrow'
        arrow.append(createIcon('arrow-right', 'sm'))
        line.append(current, arrow)
      }
      const proposed = document.createElement('span')
      proposed.className = 'ai-steps-proposed'
      if (row.step.cmd === 'core.block/set-icon') {
        proposed.append(iconStepEditor(st, row.label, list, layers, paintRows))
      } else {
        proposed.append(kindIcon(row), argEditor(row, st, o.candidates, layers, repaint))
      }
      line.append(proposed)
      list.append(line)
    }
    repaint()
  }
  paintRows()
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
    const { steps, overwrites } = picked()
    if (steps.length === 0) return
    layers.closePopover()
    o.onApply(steps, false, overwrites)
  })
  save.addEventListener('click', () => {
    const { steps, overwrites } = picked()
    if (steps.length === 0) return
    layers.closePopover()
    o.onApply(steps, true, overwrites)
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
