/**
 * **自动化块的身体**（三段式：当／如果／就 ＋ 运行）。
 *
 * 与查询体同一条分工：行的正文是名字（`.tx`），身体是另一格（`.blk-view-body`）；
 * 定义住 `_automation`，**画出来的一句话是渲染不是落盘**。
 *
 * 编辑面（v1 手动链）：
 *   · 「就」的步骤全量可编辑——加步骤的菜单来自**命令契约本身**（`automation: true`
 *     的声明），参数格的画法来自 args 的 `ref` 元数据（那两格是唯一来源，这里不硬编码）；
 *   · 「当」显示触发器 chips（事件引擎接上之前，事件触发器只是数据——显示不执行）；
 *   · 「如果」显示条件 chips（条件的编辑面随事件引擎一片来；机器形状已在）。
 *
 * 每次编辑＝整份 canonical 定义写回 `_automation`（一笔事务、一步撤销）；
 * 本组件订阅 store，外部改动（撤销/别的视图）就地重画，不依赖行重建。
 */
import {
  cardinalityOf,
  choicesOf,
  formatOf,
  isPropDefBlock,
  propKindOf,
  propLabel,
  uiPositionOf,
  queryNodeOfTree,
  treeOfSpec,
  type AutomationDef,
  type AutomationStep,
  type AutomationTrigger,
  type ArgRef,
  type Block,
} from '../../core/index.ts'
import { DECL_BY_NAME } from '../../core/commands/decls.ts'
import { STEP_COMMANDS } from '../../core/automation/run.ts'
import { mentionsContentAtoms } from '../../core/automation/automation.ts'
import {
  TEXT_TEMPLATE_TOKENS,
  renderTextTemplate,
  textTemplateIssue,
  type TextTemplateIssue,
} from '../../core/automation/text-template.ts'
import { intlLocale } from '../../core/infra/locale.ts'
import { buildTemplateBody } from '../../core/automation/template-insert.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { walkForest } from '../../core/model/walk.ts'
import { plainText } from '../../core/model/runs.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import { automationName, calcAvailable, canonicalAutomation, foldAccepts, followsRefs, isClickTrigger, isDirectOnly, readAutomation, sourceKindOf, valueExprOf, withBranchWhen, type ValueExpr } from '../../core/automation/automation.ts'
import { journalScopeOf, topUpOf, triggerQueryFromWhen, withUp } from '../../core/automation/trigger-query.ts'
import { displayNameOf } from '../../core/identity/alias.ts'
import { actionIdOf, keyLabel, onKeysChanged } from '../../core/infra/bindings.ts'
import type { QueryNode, QuerySpec } from '../../core/query/query.ts'
import { queryChips } from '../query/query-builder.ts'
import { durationSegments, exprLabelOf as exprLabelOfShared, openCalcFlow as openCalcFlowShared, type CalcFlowDeps } from '../block-ui/calc-flow.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import type { Row } from '../overlay/layers.ts'

/**
 * 写法说明的行（数据驱动）：新增令牌/规则时只加一行＋两条文案，
 * 不把说明书散在输入框旁边。令牌列是语法，描述列是人话。
 */
const TEMPLATE_HELP_ROWS: readonly { token: string; desc: MsgId }[] = [
  { token: '{{now}}', desc: 'ui.automation.insertTextHelp.now' },
  { token: '{{now:…}}', desc: 'ui.automation.insertTextHelp.nowPattern' },
  { token: '{{today}}', desc: 'ui.automation.insertTextHelp.today' },
  { token: '{{selection}}', desc: 'ui.automation.insertTextHelp.selection' },
  { token: '{{clipboard}}', desc: 'ui.automation.insertTextHelp.clipboard' },
  { token: '{{cursor}}', desc: 'ui.automation.insertTextHelp.cursor' },
  { token: '{{{{', desc: 'ui.automation.insertTextHelp.escape' },
]

/** 常开菜单的回执：逐项写回后刷新勾选态，不重建菜单 */
export interface MenuHandle {
  setRows(rows: Row[]): void
}

/** 步骤在定义里的稳定坐标：常开菜单里 step 对象会被 canonical 换掉，不能按身份找 */
interface StepAt {
  branchIndex: number
  stepIndex: number
}

/** 身体的宿主能力（装配层注入；组件自己不碰命令面与浮层） */
export interface AutomationBodyDeps {
  /** 候选清单的读面（步骤参数的 picker 数据；机器面同源，不另建清单） */
  kb: {
    propDefs(): readonly Block[]
    tags(): readonly Block[]
    pages(): readonly Block[]
    automations(): readonly Block[]
    get(id: string): Block | undefined
  }
  /** 本块的 id（重画时按 id 现取——undo 可能换块对象，活引用会过期） */
  blockId: string
  /** 本块此刻的样子（重画统一现取；行没了给 undefined） */
  getBlock(): Block | undefined
  /** store 订阅（外部改动 ⇒ sync）；返回退订函数 */
  subscribe(fn: (source?: unknown, ids?: readonly string[]) => void): () => void
  /** 打开一个选择菜单（行由组件造；浮层归装配层）；keepOpen 时回执可刷新勾选态 */
  openMenu(rows: Row[], onPick: (row: Row) => void, title: string, keepOpen?: boolean): MenuHandle
  /**
   * 图标选择器（装配层开网格浮层，与块的脸／选项图标同一份目录）。
   * 选到 `''` ＝ 「没配图标」；「设图标」步骤的 `icon` 参数按缺键处理。
   */
  pickIcon(anchor: DOMRect, current: string, onPick: (icon: string) => void, trigger?: HTMLElement): void
  /** 日期选择弹窗（装配层开浮层：月历网格，与斜杠菜单「日期」同一份原语）；锚点传元素本身，浮层跟着它走。`initial` 给当前值日期时从它所在月开窗 */
  pickDate(anchorEl: HTMLElement, onPick: (date: string) => void, initial?: string): void
  /**
   * 在锚点元素处开自由内容浮层（装配层只负责开/关与跟随，内容归这里造）：
   * 偏移与时刻这类「刚在值格上点的编辑」必须贴着值格浮，不能甩到面板底部行内铺。
   */
  openAnchoredPopover(anchorEl: HTMLElement, build: (host: HTMLElement, close: () => void) => void): void
  /** 报错提示（表达式类型不合时在写回前拦下说一声；装配层 toast，文本形状与属性区同源） */
  toast(text: string, kind: 'info' | 'ok' | 'warn'): void
  /** 运行（目标选择也在装配层）：打开的选择器**就是「如果」的命中集**——
   * 有条件列命中块（外加「全部运行」一行），没条件才是全库可搜（每块都算数）。 */
  onRun(): void
  /** 分支可选的配方（步骤配方出提案，文本配方审阅后插入；范围由配方自己带） */
  recipes(): readonly { id: string; name: string; output: 'steps' | 'text' }[]
  /** 切到 AI 模式时默认挂哪份配方（装配层按「整理」场景的现选算好，保证可用） */
  defaultRecipeId(): string
  onToggle(on: boolean): void
  /** 是否已固定到命令面板（库态偏好：跟库走；身体只读，写走 onPin） */
  pinned(): boolean
  onPin(on: boolean): void
  /** 是否已显式加入斜杠菜单（库态偏好：跟库走；身体只读，写走 onSlashPin） */
  slashPinned(): boolean
  onSlashPin(on: boolean): void
  /** 当前生效的快捷键（canonical 形；未绑=null）——键位覆盖住设置页，身体只读投影、点击深链过去改，不在这里捕获 */
  keyHint(): string | null
  /** 点键位格：去设置·快捷键页（装配层带查询词＋目标行深链过去） */
  onOpenKeySettings(): void
  /** 整份定义写回（canonical 之后的；装配层负责事务、撤销与重画） */
  writeDef(def: AutomationDef): void
  /** 打开指定分支的「如果」条件编辑弹层（应用写 `_automation.branches[i].when`） */
  editWhen(branchIndex: number): void
  /** 编辑「新建子块」触发器的**父块筛选**（同一台条件树；应用写 trigger.parent，清空＝任意父块） */
  editParentFilter(triggerIndex: number): void
  /** 全库挑一块（触发器父块等处的点名候选；空词列页/标签，打字全库搜） */
  pickBlock(title: string, onPick: (blockId: string) => void): void
}

export interface AutomationBody {
  root: HTMLElement
  dispose(): void
}

export function createAutomationBody(deps: AutomationBodyDeps): AutomationBody {
  const root = document.createElement('div')
  root.className = 'blk-auto'
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  let off: (() => void) | null = null
  let disposed = false

  /** 替换指定分支的步骤（整份定义写回；不碰其他分支） */
  const withBranchSteps = (def: AutomationDef, index: number, steps: readonly AutomationStep[]): AutomationDef => {
    const branches = def.branches.map((b, i) => (i === index ? { ...b, steps: [...steps] } : b))
    return { ...def, branches }
  }

  /** 交换两分支后仍满足「无 when 的兜底只能在末位」——兜底支不参与换序 */
  const canSwap = (def: AutomationDef, a: number, b: number): boolean => {
    if (a < 0 || b < 0 || a >= def.branches.length || b >= def.branches.length) return false
    const last = def.branches.length - 1
    if (def.branches[a]!.when === undefined && b !== last) return false
    if (def.branches[b]!.when === undefined && a !== last) return false
    return true
  }

  /** 分支头：序号 ＋ ↑↓／末支的兜底开关／×（兜底支不参与换序；仅剩一支时不能删） */
  const branchHead = (def: AutomationDef, index: number): HTMLElement => {
    const head = document.createElement('div')
    head.className = 'blk-auto-branch-head'
    head.contentEditable = 'false'
    const label = document.createElement('span')
    label.className = 'blk-auto-branch-label'
    label.textContent = t('ui.automation.branchLabel', { n: String(index + 1) })
    head.appendChild(label)
    const act = (id: string, glyph: string, hint: string, disabled: boolean, run: () => void, icon?: IconName): void => {
      if (disabled) return
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'blk-auto-branch-act'
      b.dataset.act = id
      if (icon) renderIcon(b, `lucide:${icon}`, icon)
      else b.textContent = glyph
      b.dataset.tip = hint
      b.setAttribute('aria-label', hint)
      b.addEventListener('click', run)
      head.appendChild(b)
    }
    act('up', '↑', t('ui.automation.branchUp'), !canSwap(def, index, index - 1), () => moveBranch(def, index, -1))
    act('down', '↓', t('ui.automation.branchDown'), !canSwap(def, index, index + 1), () => moveBranch(def, index, 1))
    // 兜底只认「末条 + 无 when」这个结构状态；开关只长在末支上，不新增角色字段
    if (index === def.branches.length - 1) {
      if (def.branches[index]!.when === undefined) {
        act('fallback-off', t('ui.automation.branchSetCondition'), t('ui.automation.branchSetConditionHint'), false, () => deps.editWhen(index), 'filter')
      } else {
        act('fallback-on', t('ui.automation.branchSetFallback'), t('ui.automation.branchSetFallbackHint'), false, () => write(withBranchWhen(def, index, undefined)), 'chevrons-down')
      }
    }
    act('del', '×', t('ui.automation.branchRemove'), def.branches.length <= 1, () => {
      write({ ...def, branches: def.branches.filter((_, i) => i !== index) })
    })
    return head
  }

  const moveBranch = (def: AutomationDef, index: number, dir: -1 | 1): void => {
    const to = index + dir
    if (!canSwap(def, index, to)) return
    const branches = [...def.branches]
    const a = branches[index]!
    branches[index] = branches[to]!
    branches[to] = a
    write({ ...def, branches })
  }

  /** 加分支：插在末条兜底之前（无兜底则追加末尾），新支以空条件占位并立即开条件树 */
  const addBranch = (def: AutomationDef): void => {
    const last = def.branches.length - 1
    const at = def.branches[last]!.when === undefined ? last : def.branches.length
    const branches = [...def.branches]
    branches.splice(at, 0, { when: { any: [] }, steps: [] })
    write({ ...def, branches })
    deps.editWhen(at)
  }

  /** 现取当前定义：渲染时拿到的 `def` 可能在一次撤销后已过期 */
  const currentDef = (): AutomationDef | null => {
    const b = deps.getBlock()
    return b ? readAutomation(b) : null
  }

  /** 改单条分支的配方（不动别的分支）；`undefined` ＝ 这一支改回按步骤执行 */
  const withBranchRecipe = (
    def: AutomationDef,
    index: number,
    recipeId: string | undefined,
  ): AutomationDef => {
    const branches = def.branches.map((b, i) => {
      if (i !== index) return b
      const next = { ...b }
      if (recipeId === undefined) delete next.recipeId
      else next.recipeId = recipeId
      return next
    })
    return { ...def, branches }
  }

  /** 「就」的动作二选一：这一支按步骤跑，或让 AI 现场出步骤（挂了配方才算 AI） */
  const setBranchMode = (index: number, ai: boolean): void => {
    const def = currentDef()
    const branch = def?.branches[index]
    if (!def || !branch) return
    if (ai) {
      if (branch.recipeId !== undefined) return
      const id = deps.defaultRecipeId()
      if (id === '') return
      write(withBranchRecipe(def, index, id))
      return
    }
    if (branch.recipeId === undefined) return
    write(withBranchRecipe(def, index, undefined))
  }

  const openRecipeMenu = (index: number): void => {
    const rows: Row[] = deps.recipes().map((r) => ({ id: r.id, label: r.name }))
    deps.openMenu(
      rows,
      (row) => {
        const def = currentDef()
        if (!def) return
        write(withBranchRecipe(def, index, row.id))
      },
      t('ui.automation.recipe'),
    )
  }

  /** 「就」的第一行：两种动作 ＋（AI 时）当前配方 */
  const thenHead = (def: AutomationDef, index: number): HTMLElement => {
    const branch = def.branches[index]
    const ai = branch?.recipeId !== undefined
    const found = ai ? deps.recipes().find((r) => r.id === branch.recipeId) : undefined
    const aiText = found?.output === 'text'
    const row = document.createElement('div')
    row.className = 'blk-auto-chips'
    const opt = (on: boolean, label: string, run: () => void): HTMLElement => {
      const c = chip(label, on ? '' : 'is-muted', on ? undefined : run)
      if (on) c.dataset.on = '1'
      return c
    }
    row.append(
      opt(!ai, t('ui.automation.modeSteps'), () => setBranchMode(index, false)),
      opt(ai, t(aiText ? 'ui.automation.modeAiText' : 'ui.automation.modeAi'), () => setBranchMode(index, true)),
    )
    if (ai) {
      row.appendChild(
        chip(
          found?.name ?? t('ui.automation.recipeMissing'),
          found ? '' : 'is-empty',
          () => openRecipeMenu(index),
          found ? t('ui.automation.recipeChange') : t('ui.automation.recipeMissingHint'),
        ),
      )
    }
    return row
  }

  /** 「就」的内容：AI 分支只有一句提示，步骤分支是步骤表 */
  const thenRows = (def: AutomationDef, index: number): HTMLElement[] => {
    const rows: HTMLElement[] = [thenHead(def, index)]
    const branch = def.branches[index]
    if (branch?.recipeId !== undefined) {
      const found = deps.recipes().find((r) => r.id === branch.recipeId)
      const note = document.createElement('p')
      note.className = 'blk-auto-note'
      note.textContent = t(found?.output === 'text' ? 'ui.automation.aiTextHint' : 'ui.automation.aiHint')
      rows.push(note)
    } else {
      rows.push(...stepRows(def, index))
    }
    return rows
  }

  const render = (): void => {
    if (disposed) return
    const block = deps.getBlock()
    if (!block) return
    const def = readAutomation(block)
    root.replaceChildren()

    /* ---- 抬头：启停开关 ＋ 运行 ---- */
    const head = document.createElement('div')
    head.className = 'blk-auto-head'
    head.contentEditable = 'false'
    const enabled = def?.enabled === true
    const manual = def?.triggers.some((tr) => tr === 'manual') ?? false
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'blk-auto-toggle'
    toggle.dataset.on = enabled ? '1' : '0'
    toggle.textContent = enabled ? t('ui.automation.on') : t('ui.automation.off')
    toggle.addEventListener('click', () => deps.onToggle(!enabled))
    const run = document.createElement('button')
    run.type = 'button'
    run.className = 'blk-auto-run'
    if (enabled) run.dataset.enabled = '1'
    run.textContent = t('ui.automation.run')
    run.title = manual ? t('ui.automation.runHint') : t('ui.automation.noManualHint')
    // 没有手动触发 ⇒ 这条只能由事件跑；运行按钮是手动入口，置灰并说明
    run.disabled = !manual
    run.addEventListener('click', () => deps.onRun())
    // 固定到命令面板：库态偏好（跟库同步），只有手动动作才有意义
    const pinned = deps.pinned()
    const pin = document.createElement('button')
    pin.type = 'button'
    pin.className = 'blk-auto-pin'
    pin.setAttribute('aria-pressed', pinned ? 'true' : 'false')
    const pinTip = manual ? (pinned ? t('ui.automation.unpinFromPalette') : t('ui.automation.pinToPalette')) : t('ui.automation.pinNeedsManual')
    pin.dataset.tip = pinTip
    pin.setAttribute('aria-label', pinTip)
    // 停用时规则不跑：两枚到达方式一起退到禁用色，不再亮 accent
    pin.disabled = !manual || !enabled
    renderIcon(pin, pinned ? 'lucide:pin' : 'lucide:pin-off', 'pin')
    pin.addEventListener('click', () => {
      deps.onPin(!pinned)
      render()
    })
    // 加入斜杠菜单：显式登记才出现在 `/` 里（与面板固定同一排版、一枚开关一行不占地）；
    // 与 pin 一样给两副脸：加入＝斜杠、未加入＝ban——「没加入」不靠颜色单独承载
    const slashPinned = deps.slashPinned()
    const slashPin = document.createElement('button')
    slashPin.type = 'button'
    slashPin.className = 'blk-auto-pin'
    slashPin.setAttribute('aria-pressed', slashPinned ? 'true' : 'false')
    const slashTip = manual
      ? slashPinned
        ? t('ui.automation.removeFromSlash')
        : t('ui.automation.addToSlash')
      : t('ui.automation.slashNeedsManual')
    slashPin.dataset.tip = slashTip
    slashPin.setAttribute('aria-label', slashTip)
    slashPin.disabled = !manual || !enabled
    renderIcon(slashPin, slashPinned ? 'lucide:slash' : 'lucide:ban', 'slash')
    slashPin.addEventListener('click', () => {
      deps.onSlashPin(!slashPinned)
      render()
    })
    // 快捷键格：与 pin 同属「到达方式」——读态显当前 chord，点它深链到设置页捕获（不在身体里绑，见 deps.keyHint 注）
    const chord = deps.keyHint()
    const keyBtn = document.createElement('button')
    keyBtn.type = 'button'
    keyBtn.className = 'blk-auto-key'
    keyBtn.textContent = chord !== null ? keyLabel(chord, isMac) : '—'
    const keyTip = !manual
      ? t('ui.automation.keyNeedsManual')
      : chord !== null
        ? t('ui.automation.keyTipBound', { key: keyLabel(chord, isMac) })
        : t('ui.automation.keyTipUnbound')
    keyBtn.dataset.tip = keyTip
    keyBtn.setAttribute('aria-label', keyTip)
    keyBtn.disabled = !manual
    keyBtn.addEventListener('click', () => deps.onOpenKeySettings())
    head.append(toggle, run, pin, slashPin, keyBtn)
    root.appendChild(head)

    // 坏形状：一句话指到定义（修复面＝打开那一块改 `_automation`；不静默消失）
    if (!def) {
      const broken = document.createElement('div')
      broken.className = 'blk-auto-broken'
      broken.textContent = t('ui.automation.broken')
      root.appendChild(broken)
      return
    }
    root.appendChild(section('when', t('ui.automation.secWhen'), whenRows(def)))
    def.branches.forEach((_branch, i) => {
      const wrap = document.createElement('div')
      wrap.className = 'blk-auto-branch'
      wrap.dataset.branch = String(i)
      wrap.appendChild(branchHead(def, i))
      wrap.appendChild(section('cond', t('ui.automation.secIf'), condRows(def, i)))
      // 「就」的动作按分支选：这一支跑固定步骤，或让 AI 现场出步骤（挂了配方才算 AI）
      wrap.appendChild(section('steps', t('ui.automation.secThen'), thenRows(def, i)))
      root.appendChild(wrap)
    })
    const footer = document.createElement('div')
    footer.className = 'blk-auto-footer'
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'blk-auto-branch-add'
    add.textContent = t('ui.automation.branchAdd')
    add.addEventListener('click', () => addBranch(def))
    footer.appendChild(add)
    root.appendChild(footer)
  }

  /* ------------------------------------------------------------ 三段 */

  const section = (kind: string, title: string, rows: HTMLElement[]): HTMLElement => {
    const sec = document.createElement('div')
    sec.className = 'blk-auto-sec'
    sec.dataset.sec = kind
    const label = document.createElement('span')
    label.className = 'blk-auto-sec-label'
    label.textContent = title
    sec.appendChild(label)
    // 行容器纵向堆：多行（多步骤／长条件换行）不与标签水平挤成一排
    const body = document.createElement('div')
    body.className = 'blk-auto-rows'
    for (const r of rows) body.appendChild(r)
    sec.appendChild(body)
    return sec
  }

  /**
   * 一枚 chip（只读；点击行为由调用方接）。
   *
   * 本体 inline-flex（图标与文字**同轴居中**，不再和 inline 基线搏斗）；
   * 文字包进内层 label——省略号是 label 的职责（flex 容器自己省略不了裸文本节点）。
   */
  const chip = (text: string, cls: string, onClick?: () => void, hint?: string): HTMLElement => {
    const c = document.createElement(onClick ? 'button' : 'span')
    if (onClick) {
      ;(c as HTMLButtonElement).type = 'button'
      c.addEventListener('click', onClick)
    }
    c.className = `blk-auto-chip ${cls}`
    if (hint) {
      c.dataset.tip = hint
      c.setAttribute('aria-label', hint)
    }
    const label = document.createElement('span')
    label.className = 'blk-auto-chip-label ui-ellipsis'
    label.textContent = text
    c.appendChild(label)
    return c
  }

  /** 一条触发器的人话（chip 显示；与引擎的触发键同一份形状来源） */
  const triggerText = (tr: AutomationTrigger): string => {
    const base = triggerBaseText(tr)
    // 穿不穿引用是这条触发器的**态**，不是条件的措辞：同一个父块条件，开与关的
    // 判定面差一整层，行上不写出来就只剩「跑不跑」一个信号
    const withRefs = followsRefs(tr) ? base + t('ui.automation.trigger.refsSuffix') : base
    return isDirectOnly(tr) ? withRefs + t('ui.automation.trigger.directSuffix') : withRefs
  }

  const triggerBaseText = (tr: AutomationTrigger): string => {
    if (tr === 'manual') return t('ui.automation.trigger.manual')
    if (isClickTrigger(tr)) return t('ui.automation.trigger.clickIcon', { prop: labelOfProp(tr.propId) })
    // 日记时间口径：`{today}`（指定日）／`_date ≥ 今天`（今天及以后，未来日记提前建也算）
    const scope = tr.birth === true ? journalScopeOf(tr.query) : null
    if (scope === 'today') return t('ui.automation.trigger.todayJournal')
    if (scope === 'fromToday') return t('ui.automation.trigger.journalSinceToday')
    // 常见形状给专句；其余按事件轴走通用句式（收纳重排时再按「当/如果/就」统一）
    const cond = (): string => parentCondChips(tr.query).join(' ')
    // 「在 X 下新建子块时」：容纳链上的 {is} 保持点名句式，其余条件走人话投影
    if (tr.birth === true) {
      const inner = topUpOf(tr.query)
      if (inner !== undefined) {
        if ('is' in inner && typeof inner.is === 'string') {
          return t('ui.automation.trigger.childAddedUnder', { parent: labelOfBlock(inner.is) })
        }
        return t('ui.automation.trigger.childAddedQuery', { cond: parentCondChips(inner).join(' ') })
      }
    }
    if (tr.on === 'entered' || tr.on === 'left' || tr.on === 'changed') {
      const q = tr.query
      if ('prop' in q && 'exists' in q.prop && q.prop.exists === true) {
        const name = labelOfProp(q.prop.id)
        if (tr.on === 'entered') return t('ui.automation.trigger.propAny', { prop: name })
        if (tr.on === 'left') return t('ui.automation.trigger.propCleared', { prop: name })
        return t('ui.automation.trigger.propChanged', { prop: name })
      }
      if ('prop' in q && 'eq' in q.prop) {
        const name = labelOfProp(q.prop.id)
        const to = q.prop.eq
        // checkbox 的值位是布尔：人话用勾选两态，不走选项名解析
        const toText = typeof to === 'boolean' ? t(to ? 'ui.automation.valueChecked' : 'ui.automation.valueUnchecked') : choiceLabelOf(q.prop.id, to as string)
        return t('ui.automation.trigger.propTo', { prop: name, to: toText })
      }
      if ('tag' in q) {
        const tag = typeof q.tag === 'string' ? q.tag : q.tag.id
        if (tr.on === 'entered') return t('ui.automation.trigger.tagOn', { tag: labelOfTag(tag) })
        if (tr.on === 'left') return t('ui.automation.trigger.tagOff', { tag: labelOfTag(tag) })
      }
    }
    const key = tr.birth === true
      ? 'ui.automation.trigger.edgeBirth'
      : tr.on === 'entered'
        ? 'ui.automation.trigger.edgeEntered'
        : tr.on === 'left'
          ? 'ui.automation.trigger.edgeLeft'
          : 'ui.automation.trigger.edgeChanged'
    return t(key, { cond: cond() })
  }

  /** 父块筛选条件的人话（与「如果」同一份投影，fields/choices 同源） */
  const parentCondChips = (when: QueryNode): string[] => {
    try {
      return queryChips({ where: when }, deps.kb.propDefs().map((d) => ({ id: d.id, label: propLabel(d) || d.id, kind: propKindOf(d) })), (propId) => {
        const def = deps.kb.propDefs().find((x) => x.id === propId)
        return def ? choicesOf(def).map((c) => ({ id: c.id, label: c.label })) : []
      }, (id) => labelOfBlock(id), (id) => labelOfTag(id))
    } catch {
      return [t('ui.automation.complexCond')]
    }
  }

  const whenRows = (def: AutomationDef): HTMLElement[] => {
    const rows: HTMLElement[] = []
    const line = document.createElement('div')
    line.className = 'blk-auto-chips'
    // 多触发是 OR：连接词显形（muted 文本，不是 chip）——与条件树 chip 的「或」同族
    let first = true
    def.triggers.forEach((tr, i) => {
      if (!first) {
        const or = document.createElement('span')
        or.className = 'blk-auto-or'
        or.textContent = t('ui.automation.trigger.or')
        line.appendChild(or)
      }
      first = false
      // 点已有的触发器 ⇒ 改／删它（菜单在装配层）。手动是触发器之一，不是隐含底：
      // 它在，就说明「这块是手动动作」（块菜单/面板可列）；摘掉它，就只剩事件/点击。
      const clickHint = isClickTrigger(tr) ? clickTriggerHint(tr.propId) : undefined
      const c = chip(
        triggerText(tr),
        'is-trigger',
        () => openTriggerMenu(def, i),
        clickHint ??
          (!isClickTrigger(tr) && tr !== 'manual' && tr.birth === true
            ? journalScopeOf(tr.query) === 'fromToday'
              ? t('ui.automation.trigger.journalSinceTodayHint')
              : journalScopeOf(tr.query) === 'today'
                ? t('ui.automation.trigger.todayJournalHint')
                : undefined
            : undefined),
      )
      c.dataset.trigger = tr === 'manual' ? 'manual' : isClickTrigger(tr) ? 'click' : 'event'
      line.appendChild(c)
    })
    line.appendChild(chip(t('ui.automation.addTrigger'), 'is-edit', () => openTriggerAddMenu(def)))
    rows.push(line)
    return rows
  }

  const clickTriggerHint = (propId: string): string | undefined => {
    const propDef = deps.kb.propDefs().find((d) => d.id === propId)
    if (!propDef) return t('ui.automation.trigger.clickPropMissing')
    if (propKindOf(propDef) !== 'select' || uiPositionOf(propDef) !== 'block-left') {
      return t('ui.automation.trigger.clickPropHidden')
    }
    return undefined
  }

  /** 已有触发器的菜单：删除；`child.added` 另给「改父块筛选」与「引用窗口」开关 */
  const openTriggerMenu = (def: AutomationDef, at: number): void => {
    const tr = def.triggers[at]
    if (tr === undefined) return
    if (isClickTrigger(tr)) {
      const only = def.triggers.length <= 1
      deps.openMenu(
        [
          { id: 'trigger/change-click-prop', label: t('ui.automation.trigger.changeClickProp'), group: 'trigger/1' },
          {
            id: 'trigger/remove',
            label: t('ui.automation.removeTrigger'),
            hint: only ? t('ui.automation.trigger.keepOne') : '',
            group: 'trigger/1',
            disabled: only,
          },
        ],
        (row) => {
          if (row.id === 'trigger/change-click-prop') {
            pickPropForClickTrigger(def, at)
            return
          }
          if (row.id !== 'trigger/remove' || only) return
          write({ ...def, triggers: def.triggers.filter((_, i) => i !== at) })
        },
        triggerText(tr),
      )
      return
    }
    if (tr === 'manual') {
      // 手动是语义「是不是手动动作」的控制：摘掉它 = 块菜单/面板不再列这条。
      // 但定义至少要有一个触发（形状判据），只剩它时不给摘。
      const only = def.triggers.length <= 1
      deps.openMenu(
        [
          {
            id: 'trigger/remove-manual',
            label: t('ui.automation.removeManual'),
            hint: only ? t('ui.automation.trigger.keepOne') : '',
            group: 'trigger/1',
            disabled: only,
          },
        ],
        (row) => {
          if (row.id !== 'trigger/remove-manual' || only) return
          write({ ...def, triggers: def.triggers.filter((x) => x !== 'manual') })
        },
        t('ui.automation.trigger.manual'),
      )
      return
    }
    const rows: Row[] = [{ id: 'trigger/remove', label: t('ui.automation.removeTrigger'), group: 'trigger/1' }]
    // 父块条件槽：一个槽，三种填法是它的编辑动作（点名／条件筛／清空＝任意父块）——不是并列模式
    if (tr.birth === true && topUpOf(tr.query) !== undefined) {
      rows.push({ id: 'trigger/reparent', label: t('ui.automation.reparent'), group: 'trigger/1' })
      rows.push({ id: 'trigger/pickparent', label: t('ui.automation.trigger.pickParent'), group: 'trigger/1' })
      const whenQuery = def.branches[0]?.when !== undefined ? triggerQueryFromWhen(def.branches[0].when) : null
      if (whenQuery) {
        rows.push({ id: 'trigger/clearparent', label: t('ui.automation.trigger.clearParent'), hint: t('ui.automation.trigger.anyParentWhenHint'), group: 'trigger/1' })
      }
      // 容纳链怎么走：这一格只说「这一跳算不算」，不动条件本身
      rows.push({
        id: 'trigger/followrefs',
        label: t('ui.automation.trigger.followRefsToggle', { on: t(followsRefs(tr) ? 'ui.automation.on' : 'ui.automation.off') }),
        hint: t('ui.automation.trigger.followRefsHint'),
        group: 'trigger/2',
      })
      rows.push({
        id: 'trigger/directonly',
        label: t('ui.automation.trigger.directOnlyToggle', { on: t(isDirectOnly(tr) ? 'ui.automation.on' : 'ui.automation.off') }),
        hint: t('ui.automation.trigger.directOnlyToggleHint'),
        group: 'trigger/2',
      })
    }
    deps.openMenu(rows, (row) => {
      if (row.id === 'trigger/remove') {
        write({ ...def, triggers: def.triggers.filter((_, i) => i !== at) })
        return
      }
      if (row.id === 'trigger/reparent') {
        deps.editParentFilter(at)
        return
      }
      if (row.id === 'trigger/pickparent') {
        deps.pickBlock(t('ui.automation.trigger.pickParentTitle'), (parentId) => {
          write({ ...def, triggers: def.triggers.map((x, i) => (i === at && x !== 'manual' && !isClickTrigger(x) && x.birth === true ? { ...x, query: withUp(x.query, { is: parentId }) } : x)) })
        })
        return
      }
      if (row.id === 'trigger/clearparent') {
        const whenQuery = def.branches[0]?.when !== undefined ? triggerQueryFromWhen(def.branches[0].when) : null
        if (!whenQuery) return
        write({ ...def, triggers: def.triggers.map((x, i) => (i === at && x !== 'manual' && !isClickTrigger(x) && x.birth === true ? { ...x, query: whenQuery } : x)) })
        return
      }
      if (row.id === 'trigger/followrefs') {
        const next = !followsRefs(tr)
        write({
          ...def,
          triggers: def.triggers.map((x, i) => {
            if (i !== at || x === 'manual' || isClickTrigger(x) || x.birth !== true) return x
            // 关＝删键（与「开回默认＝删格」同口径：只有打开才落盘）
            const { followRefs: _drop, ...rest } = x
            return next ? { ...rest, followRefs: true as const } : rest
          }),
        })
        return
      }
      if (row.id === 'trigger/directonly') {
        const next = !isDirectOnly(tr)
        write({
          ...def,
          triggers: def.triggers.map((x, i): AutomationTrigger => {
            if (i !== at || x === 'manual' || isClickTrigger(x) || x.birth !== true) return x
            const { directOnly: _drop, ...rest } = x
            return next ? { ...rest, directOnly: true as const } : rest
          }),
        })
        return
      }
    }, triggerText(tr))
  }

  /** 加触发器：手动（出生默认，可摘后可再加回）＋四种事件（属性变化／打标签／摘标签／新建子块） */
  const openTriggerAddMenu = (def: AutomationDef): void => {
    const rows: Row[] = []
    if (!def.triggers.some((tr) => tr === 'manual')) {
      rows.push({
        id: 'add/manual',
        label: t('ui.automation.trigger.manual'),
        hint: t('ui.automation.trigger.manualAddHint'),
        group: 'trigger/1',
      })
    }
    rows.push(
      { id: 'add/prop', label: t('ui.automation.trigger.addProp'), group: 'trigger/1' },
      { id: 'add/tagOn', label: t('ui.automation.trigger.addTagOn'), group: 'trigger/1' },
      { id: 'add/tagOff', label: t('ui.automation.trigger.addTagOff'), group: 'trigger/1' },
      { id: 'add/child', label: t('ui.automation.trigger.addChild'), group: 'trigger/1' },
    )
    if (!def.triggers.some(isClickTrigger)) {
      rows.push({
        id: 'add/click',
        label: t('ui.automation.trigger.addClickIcon'),
        hint: t('ui.automation.trigger.addClickIconHint'),
        group: 'trigger/1',
      })
    }
    // 「今天及以后的日记出现时」＝一次点击的最佳实践，不是新事件种类：机器形状就是
    // birth ＋ `_date ≥ 今天`（相对日期界）；未来提前建的日记因此也算。已经有一条就不重复列。
    if (!def.triggers.some((tr) => !isClickTrigger(tr) && tr !== 'manual' && tr.birth === true && journalScopeOf(tr.query) !== null)) {
      rows.push({
        id: 'add/journalFromToday',
        label: t('ui.automation.trigger.addJournalSinceToday'),
        hint: t('ui.automation.trigger.journalSinceTodayHint'),
        group: 'trigger/1',
      })
    }
    deps.openMenu(rows, (row) => {
      if (row.id === 'add/manual') {
        write({ ...def, triggers: [...def.triggers, 'manual'] })
        return
      }
      if (row.id === 'add/journalFromToday') {
        write({
          ...def,
          triggers: [
            ...def.triggers,
            { on: 'entered', birth: true, query: { prop: { id: '_date', gte: { rel: { days: 0 } } } } },
          ],
        })
        return
      }
      if (row.id === 'add/click') {
        pickPropForClickTrigger(def)
        return
      }
      if (row.id === 'add/prop') {
        pickPropForTrigger(def)
        return
      }
      if (row.id === 'add/tagOn' || row.id === 'add/tagOff') {
        const on: 'added' | 'removed' = row.id === 'add/tagOn' ? 'added' : 'removed'
        pickTagForTrigger(def, on)
        return
      }
      if (row.id === 'add/child') {
        pickParentForTrigger(def)
        return
      }
    }, t('ui.automation.addTriggerTitle'))
  }

  /** 点击状态图标触发器：目标必须是当前显示块标旁图标的单值/多值 select 属性定义 */
  const pickPropForClickTrigger = (def: AutomationDef, replaceAt?: number): void => {
    const candidates = deps.kb.propDefs().filter((d) => propKindOf(d) === 'select' && uiPositionOf(d) === 'block-left')
    if (candidates.length === 0) {
      deps.toast(t('ui.automation.trigger.noClickProps'), 'warn')
      return
    }
    const usedBy = new Map<string, string>()
    for (const auto of deps.kb.automations()) {
      if (auto.id === deps.blockId) continue
      const other = readAutomation(auto)
      if (!other?.enabled) continue
      const click = other.triggers.find(isClickTrigger)
      if (click) usedBy.set(click.propId, automationName(auto) || auto.id)
    }
    deps.openMenu(
      candidates.map((d) => {
        const owner = usedBy.get(d.id)
        return {
          id: d.id,
          label: propLabel(d) || d.id,
          group: 'trigger/clickProp',
          ...(owner ? { disabled: true, hint: t('ui.automation.trigger.clickPropInUse', { name: owner }) } : {}),
        }
      }),
      (row) => {
        if (usedBy.has(row.id)) return
        const trigger: AutomationTrigger = { on: 'click', propId: row.id }
        const triggers = replaceAt === undefined
          ? [...def.triggers, trigger]
          : def.triggers.map((tr, i) => (i === replaceAt ? trigger : tr))
        write({ ...def, triggers })
      },
      t('ui.automation.trigger.pickClickPropTitle'),
    )
  }

  /** 属性变化触发器：先选字段，再选「变成什么」（select 给选项，checkbox 给两态，其余＝任何变化） */
  const pickPropForTrigger = (def: AutomationDef): void => {
    deps.openMenu(
      deps.kb.propDefs().map((d) => ({ id: d.id, label: propLabel(d) || d.id, group: 'trigger/prop', icon: 'lucide:tag' })),
      (row) => {
        const propId = row.id
        const defBlock = deps.kb.propDefs().find((x) => x.id === propId)
        const kind = defBlock ? propKindOf(defBlock) : undefined
        if (kind === 'select') {
          deps.openMenu(
            [{ id: '', label: t('ui.automation.trigger.propAnyValue'), group: 'trigger/val' }, ...choicesOf(defBlock!).map((c) => ({ id: c.id, label: c.label, group: 'trigger/val' }))],
            (vrow) => {
              // 「任何变化」＝三支边沿（进入／离开／期间有变）——同规则去重使同笔变更只跑一次
              const triggers: AutomationTrigger[] = [...def.triggers, ...(vrow.id === '' ? propAnyTriggers(propId) : [propToTrigger(propId, vrow.id)])]
              write({ ...def, triggers })
            },
            t('ui.automation.pickValueTitle'),
          )
          return
        }
        if (kind === 'checkbox') {
          deps.openMenu(
            [
              { id: 'any', label: t('ui.automation.trigger.propAnyValue'), group: 'trigger/val' },
              { id: 'on', label: t('ui.automation.valueChecked'), group: 'trigger/val' },
              { id: 'off', label: t('ui.automation.valueUnchecked'), group: 'trigger/val' },
            ],
            (vrow) => {
              const triggers: AutomationTrigger[] = [
                ...def.triggers,
                ...(vrow.id === 'any' ? propAnyTriggers(propId) : [propToTrigger(propId, vrow.id === 'on')]),
              ]
              write({ ...def, triggers })
            },
            t('ui.automation.pickValueTitle'),
          )
          return
        }
        write({ ...def, triggers: [...def.triggers, ...propAnyTriggers(propId)] })
      },
      t('ui.automation.trigger.addPropTitle'),
    )
  }

  /** 「{prop} 变了」的统一形状：三支边沿各一条，同笔变更靠 (规则,目标) 去重只跑一次 */
  const propAnyTriggers = (propId: string): AutomationTrigger[] => [
    { on: 'entered', query: { prop: { id: propId, exists: true } } },
    { on: 'left', query: { prop: { id: propId, exists: true } } },
    { on: 'changed', query: { prop: { id: propId, exists: true } } },
  ]

  const propToTrigger = (propId: string, to: string | boolean): AutomationTrigger => ({
    on: 'entered',
    query: { prop: { id: propId, eq: to } },
  })

  const pickTagForTrigger = (def: AutomationDef, on: 'added' | 'removed'): void => {
    deps.openMenu(
      deps.kb.tags().map((tag) => ({ id: tag.id, label: `#${displayNameOf(tag)}`, group: 'trigger/tag' })),
      (row) => {
        write({ ...def, triggers: [...def.triggers, { on: on === 'added' ? 'entered' : 'left', query: { tag: row.id } }] })
      },
      t('ui.automation.pickTagTitle'),
    )
  }

  /**
   * 建「新建子块」触发器的第二、三问：父块定了，紧接着问「沿不沿引用」与「管不管孙块」。
   *
   * 为什么挪到创建流程里：这两格不点开触发器菜单就永远看不见（行上只有后缀），
   * 而它们决定规则按谁判定——藏在二级菜单里等于默认没人配。创建是低频动作，
   * 多两次二选一比「半年后才发现规则把备注写成了任务」便宜。缺省项排第一个，回车即过。
   */
  const addChildTrigger = (def: AutomationDef, query: QueryNode, after?: () => void): void => {
    deps.openMenu(
      [
        { id: 'off', label: t('ui.automation.trigger.followRefsOff'), hint: t('ui.automation.trigger.followRefsOffHint'), group: 'trigger/refs' },
        { id: 'on', label: t('ui.automation.trigger.followRefsOn'), hint: t('ui.automation.trigger.followRefsHint'), group: 'trigger/refs' },
      ],
      (refRow) => {
        deps.openMenu(
          [
            { id: 'subtree', label: t('ui.automation.trigger.directSubtree'), hint: t('ui.automation.trigger.directSubtreeHint'), group: 'trigger/depth' },
            { id: 'direct', label: t('ui.automation.trigger.directOnly'), hint: t('ui.automation.trigger.directOnlyHint'), group: 'trigger/depth' },
          ],
          (depthRow) => {
            const base = { on: 'entered' as const, query, birth: true as const }
            const withRefs = refRow.id === 'on' ? { ...base, followRefs: true as const } : base
            const trigger: AutomationTrigger = depthRow.id === 'direct' ? { ...withRefs, directOnly: true as const } : withRefs
            write({ ...def, triggers: [...def.triggers, trigger] })
            after?.()
          },
          t('ui.automation.trigger.directOnlyTitle'),
        )
      },
      t('ui.automation.trigger.followRefsTitle'),
    )
  }

  /** 新建子块触发器：一个父块条件槽的三种填法——空（＝任意父块，条件即「如果」）／点名／条件筛 */
  const pickParentForTrigger = (def: AutomationDef): void => {
    const whenQuery = def.branches[0]?.when !== undefined ? triggerQueryFromWhen(def.branches[0].when) : null
    deps.openMenu(
      [
        ...(whenQuery
          ? [{ id: '', label: t('ui.automation.trigger.anyParent'), hint: t('ui.automation.trigger.anyParentWhenHint'), group: 'trigger/parent' }]
          : []),
        { id: 'pick', label: t('ui.automation.trigger.pickParent'), group: 'trigger/parent' },
        { id: 'query', label: t('ui.automation.trigger.queryParent'), hint: t('ui.automation.trigger.queryParentHint'), group: 'trigger/parent' },
      ],
      (row) => {
        if (row.id === '') {
          // 槽空态＝任意父块：条件跟着「如果」走（「任意父块＋无条件」＝每笔新建都触发，保护性拒绝）
          addChildTrigger(def, whenQuery!)
          return
        }
        if (row.id === 'query') {
          // 加触发器时还没有下标：先落一条占位父条件，随即开条件树改它
          addChildTrigger(def, { up: { any: [] } }, () => deps.editParentFilter(def.triggers.length))
          return
        }
        pickParent((parentId) => {
          addChildTrigger(def, { up: { is: parentId } })
        })
      },
      t('ui.automation.trigger.addChildTitle'),
    )
  }

  const pickParent = (onPick: (parentId: string) => void): void => {
    deps.pickBlock(t('ui.automation.trigger.pickParentTitle'), onPick)
  }
  const condRows = (def: AutomationDef, branchIndex: number): HTMLElement[] => {
    const rows: HTMLElement[] = []
    const line = document.createElement('div')
    line.className = 'blk-auto-chips'
    // 主语显式化：条件说的是「目标块」——手动时是你选的那块，批量时是每一块，事件时是变化的块
    line.appendChild(chip(t('ui.automation.condSubject'), 'is-subject'))
    const when = def.branches[branchIndex]?.when
    const edit = (): void => deps.editWhen(branchIndex)
    if (when === undefined) {
      // 兜底：只读 chip 说清它是什么；没有可点条件时才留一枚编辑入口
      line.appendChild(chip(t('ui.automation.branchFallback'), 'is-muted', undefined, t('ui.automation.branchFallbackHint')))
      line.appendChild(chip(t('ui.automation.editCond'), 'is-edit', edit, t('ui.automation.editCondHint')))
    } else if (JSON.stringify(when) === '{"any":[]}') {
      // 新加分支的空条件占位：查询层匹配不到任何块，提示去设条件而不是声称「不加限制」
      line.appendChild(chip(t('ui.automation.branchPending'), 'is-empty', edit, t('ui.automation.branchPendingHint')))
    } else {
      const warns = condWarnOf(when)
      const hasFresh = def.triggers.some((tr) => !isClickTrigger(tr) && tr !== 'manual' && tr.birth === true)
      const texts = condChips(when)
      texts.forEach((text, i) => {
        const c = chip(text, 'is-cond', edit, t('ui.automation.condChipHint'))
        // 错配提示走记号＋悬停：内容依赖的条件在「新建子块」触发下出生即不命中；
        // 解释挂在图标上，chip 自己的悬停继续回答「点它干什么」
        if (hasFresh && warns[i] === true) {
          c.dataset.severity = 'warn'
          const ico = document.createElement('span')
          ico.dataset.tip = t('ui.automation.freshContentHint')
          renderIcon(ico, 'lucide:alert-triangle', 'circle-help', 'sm')
          c.prepend(ico)
        }
        line.appendChild(c)
      })
      // 条件拆不出 chip 时仍留一个编辑入口，避免这一支改不了条件
      if (texts.length === 0) line.appendChild(chip(t('ui.automation.editCond'), 'is-edit', edit, t('ui.automation.editCondHint')))
    }
    rows.push(line)
    return rows
  }

  /**
   * 每一枚条件 chip 要不要带警告（与 condChips 的拆分同一顺序）：
   * 顶层未挂修饰 ⇒ 逐项判；整棵树一条 ⇒ 按整体判。{up} 子树说的是祖先，豁免。
   */
  const condWarnOf = (when: NonNullable<QuerySpec['where']>): boolean[] => {
    const draft = treeOfSpec({ where: when })
    if (!draft) return [mentionsContentAtoms(when)]
    if (draft.root.dir !== undefined || draft.root.not) return [mentionsContentAtoms(when)]
    return draft.root.items.map((item) => mentionsContentAtoms(queryNodeOfTree(item) ?? when))
  }

  const condChips = (when: NonNullable<QuerySpec['where']>): string[] => {
    try {
      return queryChips({ where: when }, deps.kb.propDefs().map((d) => ({ id: d.id, label: propLabel(d) || d.id, kind: propKindOf(d) })), (propId) => {
        const def = deps.kb.propDefs().find((x) => x.id === propId)
        return def ? choicesOf(def).map((c) => ({ id: c.id, label: c.label })) : []
      }, (id) => labelOfBlock(id), (id) => labelOfTag(id))
    } catch {
      return [t('ui.automation.complexCond')]
    }
  }

  /* ---- 步骤 ---- */

  const stepRows = (def: AutomationDef, branchIndex: number): HTMLElement[] => {
    const rows: HTMLElement[] = []
    const steps = def.branches[branchIndex]?.steps ?? []
    steps.forEach((step, i) => {
      rows.push(stepRow(step, i, branchIndex))
    })
    const add = document.createElement('button')
    add.className = 'blk-auto-add'
    add.type = 'button'
    add.addEventListener('click', () => openStepMenu(def, steps.length, branchIndex))
    add.textContent = t('ui.automation.addStep')
    // 空分支不是「还没加步骤」这么轻：它现在什么都不做，悬停要说清后果
    if (steps.length === 0) {
      add.dataset.tip = t('ui.automation.addStepEmptyHint')
      add.setAttribute('aria-label', `${t('ui.automation.addStep')}。${t('ui.automation.addStepEmptyHint')}`)
    }
    rows.push(add)
    return rows
  }

  const stepRow = (step: AutomationStep, index: number, branchIndex: number): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'blk-auto-step'
    const decl = DECL_BY_NAME.get(step.cmd)
    // 名字来自命令契约本身；契约里没有（别的版本写进来的）按 id 原样显示——读侧降级是设计
    const title = document.createElement('span')
    title.className = 'blk-auto-step-cmd'
    title.textContent = decl?.title ?? step.cmd
    row.appendChild(title)
    for (const cell of stepCells(step, { branchIndex, stepIndex: index })) row.appendChild(cell)
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'blk-auto-step-del'
    del.textContent = '×'
    del.title = t('ui.automation.removeStep')
    del.addEventListener('click', () => {
      const current = readAutomation(deps.getBlock() ?? ({} as Block))
      if (!current) return
      // 步骤对象来自渲染时的那条分支：按身份找到它，不假设总是首支
      write({
        ...current,
        branches: current.branches.map((b) =>
          b.steps.includes(step) ? { ...b, steps: b.steps.filter((_, i) => i !== index) } : b,
        ),
      })
    })
    row.appendChild(del)
    return row
  }

  /** 一个参数格：有值显示成 chip（点开重选），空显示成「待选」（必填格显式说） */
  const argCell = (key: string, current: string, placeholder: string, onPick: () => void): HTMLElement => {
    const filled = current !== ''
    const c = chip(filled ? current : placeholder, filled ? 'is-arg' : 'is-empty', onPick)
    c.dataset.arg = key
    return c
  }

  const stepCells = (step: AutomationStep, at: StepAt): HTMLElement[] => {
    const decl = DECL_BY_NAME.get(step.cmd)
    const required = (decl?.args?.required as string[] | undefined) ?? []
    const cells: HTMLElement[] = []
    switch (step.cmd) {
      case 'core.props/set-value': {
        cells.push(propCell(step, required.includes('propId')))
        cells.push(valueCell(step))
        break
      }
      case 'core.props/clear-value': {
        cells.push(propCell(step, required.includes('propId')))
        break
      }
      case 'core.props/cycle': {
        cells.push(propCell(step, required.includes('propId')))
        cells.push(cycleChoicesCell(step, at))
        break
      }
      case 'core.tags/add': {
        cells.push(tagCell(step))
        break
      }
      case 'core.tags/remove': {
        cells.push(tagCell(step))
        break
      }
      case 'core.tree/insert-child': {
        cells.push(textCell(step, 'text'))
        break
      }
      case 'core.editor/insert-text': {
        cells.push(templateCell(step))
        break
      }
      case 'core.tree/insert-template': {
        cells.push(templateCell(step))
        break
      }
      case 'core.tree/move': {
        cells.push(moveTargetCell(step))
        break
      }
      case 'core.block/set-icon': {
        cells.push(iconCell(step))
        break
      }
      default:
        break
    }
    return cells
  }

  /* ---- 各参数格（编辑动作＝打开选择菜单或行内输入） ---- */

  const withStep = (step: AutomationStep, mutate: (args: Record<string, ArgRef>) => Record<string, ArgRef>): void => {
    const def = readAutomation(deps.getBlock() ?? ({} as Block))
    if (!def) return
    const branches = def.branches.map((b) =>
      b.steps.includes(step)
        ? { ...b, steps: b.steps.map((s) => (s === step ? { cmd: s.cmd, args: mutate(s.args) } : s)) }
        : b,
    )
    write({ ...def, branches })
  }

  /** 常开菜单专用：按稳定坐标改当前定义里的那一步（canonical 会换掉旧 step 对象） */
  const withStepAt = (at: StepAt, mutate: (args: Record<string, ArgRef>) => Record<string, ArgRef>): void => {
    const def = readAutomation(deps.getBlock() ?? ({} as Block))
    if (!def) return
    const branches = def.branches.map((b, bi) =>
      bi === at.branchIndex
        ? { ...b, steps: b.steps.map((s, si) => (si === at.stepIndex ? { cmd: s.cmd, args: mutate(s.args) } : s)) }
        : b,
    )
    write({ ...def, branches })
  }

  const propCell = (step: AutomationStep, required: boolean): HTMLElement => {
    const propId = typeof step.args.propId === 'string' ? step.args.propId : ''
    return argCell('propId', labelOfProp(propId), t(required ? 'ui.automation.pickProp' : 'ui.automation.pickPropAny'), () => {
      deps.openMenu(
        deps.kb.propDefs().map((d) => ({
          id: d.id,
          label: propLabel(d) || d.id,
          group: 'pick/props',
          icon: 'lucide:tag',
        })),
        (row) => withStep(step, (args) => ({ ...args, propId: row.id })),
        t('ui.automation.pickPropTitle'),
      )

    })
  }
  /**
   * cycle 步骤的选项白名单：按 `_choices` 定义序显示子集；没给＝全部活选项。
   * 删/摘选项后这里按活选项现算，子集静默收缩且配置面看得见。
   */
  const cycleChoicesCell = (step: AutomationStep, at: StepAt): HTMLElement => {
    const propId = typeof step.args.propId === 'string' ? step.args.propId : ''
    const def = deps.kb.propDefs().find((x) => x.id === propId)
    const choices = def ? choicesOf(def) : []
    /** 每次从当前定义现取：常开菜单里连点多项时，args 已不是打开那一刻的 step */
    const currentIds = (): readonly string[] | undefined => {
      const raw = readAutomation(deps.getBlock() ?? ({} as Block))?.branches[at.branchIndex]?.steps[at.stepIndex]?.args.choiceIds
      return Array.isArray(raw) ? (raw as readonly string[]) : undefined
    }
    const shown = (): string => {
      const ids = currentIds()
      return ids === undefined
        ? t('ui.automation.cycleAllChoices')
        : choices.filter((c) => ids.includes(c.id)).map((c) => c.label).join('、') || t('ui.automation.cycleNoChoices')
    }
    return argCell('choiceIds', shown(), t('ui.automation.cyclePickChoices'), () => {
      if (!def || choices.length === 0) return
      const rowsOf = (): Row[] => {
        const ids = currentIds()
        return [
          { id: '__all', label: t('ui.automation.cycleAllChoices'), group: 'cycle/all' },
          ...choices.map((c) => ({
            id: c.id,
            label: c.label,
            group: 'cycle/choices',
            ...(ids === undefined || ids.includes(c.id) ? { keyHint: '✓' } : {}),
          })),
        ]
      }
      let handle: MenuHandle | undefined = undefined
      handle = deps.openMenu(
        rowsOf(),
        (row) => {
          withStepAt(at, (args) => {
            if (row.id === '__all') {
              const { choiceIds: _drop, ...rest } = args
              return rest
            }
            const next = new Set(currentIds() ?? choices.map((c) => c.id))
            if (next.has(row.id)) next.delete(row.id)
            else next.add(row.id)
            return { ...args, choiceIds: choices.filter((c) => next.has(c.id)).map((c) => c.id) }
          })
          handle?.setRows(rowsOf())
        },
        t('ui.automation.cyclePickChoicesTitle'),
        true,
      )
    })
  }

  /** 值格：按 propId 现解 kind 再定画法（契约文档写明的分工） */
  const valueCell = (step: AutomationStep): HTMLElement => {
    const propId = typeof step.args.propId === 'string' ? step.args.propId : ''
    const def = deps.kb.propDefs().find((x) => x.id === propId)
    const kind = def ? propKindOf(def) : undefined
    const shown = valueShown(step.args.value, kind, propId)
    let cellEl: HTMLElement
    cellEl = argCell('value', shown, t('ui.automation.pickValue'), () => {
      if (!def || kind === undefined) {
        // 还没选字段：先选字段（值格的画法由 kind 定，没有 kind 就没有画法）
        return
      }
      openValueSource(step, def, kind, cellEl)
    })
    if (kind === 'checkbox' && typeof step.args.value === 'boolean') {
      cellEl.textContent = t(step.args.value ? 'ui.automation.valueChecked' : 'ui.automation.valueUnchecked')
    }
    return cellEl
  }

  /** 执行时刻的人话：date 格式目标读作「今天」、其余读作「执行时刻」（同一个 now 来源、两种折算） */
  const nowLabelOf = (kind: string | undefined, propId: string): string => {
    const def = deps.kb.propDefs().find((x) => x.id === propId)
    return kind === 'date' && (!def || formatOf(def) !== 'datetime')
      ? t('ui.automation.valueToday')
      : t('ui.automation.valueNow')
  }

  /**
   * 值表达式人话／时长三段输入／计算流住在共享件 `../block-ui/calc-flow.ts`
   * （属性公式编辑引用同一条流）；这里只留 `calcDeps()` 适配（在 kindOfProp 附近定义），
   * 调用点直接用共享实现，不再栈里留第二份。
   */

  /**
   * 值来源菜单（所有 kind 共用一张）：值从哪来不按 kind 分家——
   * 字面量入口按 kind 保留原来的画法（选项列表／块列表／日期弹窗／行内输入），
   * 动态来源行接在同一张菜单下面：执行时刻（date/number 目标）、偏移（当前值是来源时）、
   * 计算（四则浮层）、别的属性（抄目标块自己的值；date 目标只列 date 属性，类型不合的
   * 组合由运行前的类型闸拦）。checkbox 同样走这张菜单（字面量两行＋布尔属性行），
   * 不再是「点一下翻转」——统一入口的代价是多一次点击，换全 kind 同一套来源语义。
   */
  const openValueSource = (step: AutomationStep, def: Block, kind: string, anchorEl: HTMLElement): void => {
    const fmt = formatOf(def)
    const curExpr = valueExprOf(step.args.value)
    const rows: Row[] = []
    if (kind === 'select') {
      for (const c of choicesOf(def)) {
        rows.push({ id: c.id, label: c.label, group: 'pick/choices', ...(c.icon ? { icon: c.icon } : {}) })
      }
    } else if (kind === 'ref') {
      for (const b of refTargets()) rows.push({ id: b.id, label: displayNameOf(b), group: 'pick/refs' })
    } else if (kind === 'date') {
      rows.push({ id: '__pick__', label: t('ui.automation.pickDate'), group: 'autoDate/1' })
    } else if (kind === 'checkbox') {
      rows.push(
        { id: '__check__', label: t('ui.automation.valueChecked'), group: 'autoDate/1' },
        { id: '__uncheck__', label: t('ui.automation.valueUnchecked'), group: 'autoDate/1' },
      )
    } else {
      rows.push({
        id: '__literal__',
        label: kind === 'number' ? t('ui.automation.literalNumber') : t('ui.automation.enterText'),
        group: 'autoDate/1',
      })
    }
    if (kind === 'date' || kind === 'number') {
      rows.push({ id: '__now__', label: nowLabelOf(kind, def.id), group: 'autoDate/1' })
    }
    if (
      curExpr && 'from' in curExpr && curExpr.from !== 'lit' &&
      (sourceKindOf(curExpr, kindOfProp) === 'moment' || sourceKindOf(curExpr, kindOfProp) === 'num')
    ) {
      rows.push({ id: '__offset__', label: t('ui.automation.offset'), group: 'autoDate/1' })
    }
    if (calcAvailable(kind)) {
      rows.push({ id: '__calc__', label: t('ui.automation.calc'), group: 'autoDate/1' })
    }
    for (const d of deps.kb.propDefs()) {
      if (d.id === def.id) continue
      // 多值属性没有标量读法，当不了来源（运行时也会跳过）；目标多值照常按单值写入（读侧按列表兼容）
      if (cardinalityOf(d) === 'many') continue
      // 抄来的值要落得进目标格：date 目标只列日期属性（类型表之外的语义收窄），
      // 其余按折算接受表过滤——菜单里列出来的每一行都该能写进去
      if (kind === 'date') {
        if (propKindOf(d) !== 'date') continue
      } else if (!foldAccepts(sourceKindOf({ from: 'prop', prop: d.id }, kindOfProp), kind)) {
        continue
      }
      rows.push({ id: d.id, label: labelOfProp(d.id), group: 'autoDate/1' })
    }
    deps.openMenu(rows, (row) => {
      if (row.group === 'pick/choices' || row.group === 'pick/refs') {
        withStep(step, (args) => ({ ...args, value: row.id }))
      } else if (row.id === '__now__') {
        withStep(step, (args) => ({ ...args, value: { from: 'now' } }))
      } else if (row.id === '__pick__') {
        // 当前值本身是日期字面量时从它所在月开窗（改日期先看现值在哪个月）；表达式/引用来源没有日期可依
        const cur = typeof step.args.value === 'string' ? step.args.value : ''
        const initial = /^\d{4}-\d{2}-\d{2}/.test(cur) ? cur.slice(0, 10) : undefined
        deps.pickDate(
          anchorEl,
          (date) => {
            // datetime 目标日期只是形状的一半：时刻要用户给，不许默认零点（那是编造）
            if (fmt === 'datetime') openTimeInput(step, date, anchorEl)
            else withStep(step, (args) => ({ ...args, value: date }))
          },
          initial,
        )
      } else if (row.id === '__literal__') {
        openValueInput(step, kind === 'number' ? 'number' : 'text')
      } else if (row.id === '__check__') {
        withStep(step, (args) => ({ ...args, value: true }))
      } else if (row.id === '__uncheck__') {
        withStep(step, (args) => ({ ...args, value: false }))
      } else if (row.id === '__offset__') {
        openOffsetInput(step, anchorEl)
      } else if (row.id === '__calc__') {
        openCalcFlow(step, anchorEl)
      } else {
        withStep(step, (args) => ({ ...args, value: { from: 'prop', prop: row.id } }))
      }
    }, t('ui.automation.pickValueTitle'))
  }

  /**
   * 计算浮层（顺序菜单流）：实现住在共享件 `../block-ui/calc-flow.ts`（属性公式共用同一条流），
   * 这里只留宿主适配：目标属性由步骤参数定，写回走整份定义写回。
   * 逐步菜单而不是一屏表单：与这块面板既有的 picker 节奏一致，且每步 Esc 放弃整条、
   * 不产生半截表达式。已有表达式时各步预勾当前选择（深度一层；更深的照样画在 chip 上）。
   */
  const openCalcFlow = (step: AutomationStep, anchorEl: HTMLElement): void => {
    const targetPropId = typeof step.args.propId === 'string' ? step.args.propId : ''
    openCalcFlowShared(calcDeps(), {
      targetPropId,
      targetKind: kindOfProp(targetPropId) ?? '',
      current: valueExprOf(step.args.value),
      anchorEl,
      onDone: (value) => withStep(step, (args) => ({ ...args, value })),
    })
  }

  /**
   * datetime 字面量的后半截：日期已在弹窗里选定，这里只收时刻（空着不写）。
   * 浮层贴着值格开（与日期弹窗同一锚点），不甩到面板底部行内铺——刚点的值格在眼前，
   * 编辑面就该在眼前；回车先关浮层再写（写会触发整面重画，锚点元素会被换掉）。
   */
  const openTimeInput = (step: AutomationStep, date: string, anchorEl: HTMLElement): void => {
    deps.openAnchoredPopover(anchorEl, (host, close) => {
      const wrap = document.createElement('div')
      wrap.className = 'blk-auto-inline'
      const input = document.createElement('input')
      input.type = 'time'
      input.title = t('ui.automation.pickTime')
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          if (input.value === '') return
          e.stopPropagation()
          close()
          withStep(step, (args) => ({ ...args, value: `${date}T${input.value}` }))
        } else if (e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      })
      wrap.appendChild(input)
      host.appendChild(wrap)
      requestAnimationFrame(() => {
        if (input.isConnected) input.focus()
      })
    })
  }

  /**
   * 动态值的快捷偏移：当前值是裸来源（now／prop）时的一行快捷方式——
   * 本质是把表达式写成 `来源 ± 字面量`（unit=minute），与「计算…」流写的是同一份形状，
   * 时长入口也是同一份三段输入。已是运算表达式的值不在这里改（走计算流），旧形状归一后同理。
   */
  const openOffsetInput = (step: AutomationStep, anchorEl: HTMLElement): void => {
    const cur = valueExprOf(step.args.value)
    if (!cur || !('from' in cur) || cur.from === 'lit') return
    deps.openAnchoredPopover(anchorEl, (host, close) => {
      const seg = durationSegments(0)
      seg.el.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            const filled = [...seg.el.querySelectorAll('input')].some((i) => i.value.trim() !== '')
            if (!filled) return
            const minutes = Math.round(seg.minutes())
            e.stopPropagation()
            close()
            withStep(step, (args) => {
              const v = valueExprOf(args.value)
              if (!v || !('from' in v)) return args
              if (minutes === 0) return { ...args, value: v }
              const value: ValueExpr = {
                op: minutes > 0 ? '+' : '-',
                left: v,
                right: { from: 'lit', value: Math.abs(minutes) },
                unit: 'minute',
              }
              return { ...args, value }
            })
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
        })
      })
      host.appendChild(seg.el)
      requestAnimationFrame(() => {
        if (seg.el.isConnected) seg.focus()
      })
    })
  }

  const openValueInput = (step: AutomationStep, type: 'text' | 'number'): void => {
    const input = document.createElement('input')
    input.type = type
    input.placeholder = t('ui.automation.valueInput')
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.stopPropagation()
      const v = type === 'number' ? Number(input.value) : input.value
      if (input.value === '' || (type === 'number' && !Number.isFinite(v))) return
      withStep(step, (args) => ({ ...args, value: v }))
    })
    showInline(input)
  }

  const tagCell = (step: AutomationStep): HTMLElement => {
    const tagId = typeof step.args.tagId === 'string' ? step.args.tagId : ''
    return argCell('tagId', labelOfTag(tagId), t('ui.automation.pickTag'), () => {
      deps.openMenu(
        deps.kb.tags().map((tag) => ({ id: tag.id, label: `#${displayNameOf(tag)}`, group: 'pick/tags' })),
        (row) => withStep(step, (args) => ({ ...args, tagId: row.id })),
        t('ui.automation.pickTagTitle'),
      )
    })
  }

  const textCell = (step: AutomationStep, key: string): HTMLElement => {
    const cur = typeof step.args[key] === 'string' ? (step.args[key] as string) : ''
    const cell = argCell(key, cur, t('ui.automation.enterText'), () => openValueInput(step, 'text'))
    return cell
  }

  /** 模板问题的一句话（编辑面与保存闸同一份映射，保存闸在 app 层再拦一次） */
  const templateIssueText = (issue: TextTemplateIssue): string => {
    switch (issue.code) {
      case 'unterminated':
      case 'empty-token':
        return t('ui.automation.insertTextBadTemplate')
      case 'unknown-token':
        return t('ui.automation.insertTextBadToken', { token: issue.token })
      case 'bad-pattern':
      case 'unexpected-pattern':
        return t('ui.automation.insertTextBadPattern', { token: issue.token })
    }
  }

  /**
   * 块预览：按**与运行时同一份建树判据**把示例渲染结果摆成行（层级、空位、光标的落点都看得见）。
   * 预览若另写一套「大概长这样」，它就会在 Markdown 与落点上先骗人一步。
   */
  const paintTemplatePreview = (host: HTMLElement, title: HTMLElement, sample: string, marker: string): void => {
    const body = buildTemplateBody(sample, Date.now(), {
      deps: { find: () => undefined },
      cursorMarker: marker,
    })
    host.replaceChildren()
    let blocks = 0
    let fills = 0
    const landing = body.cursor?.blockId ?? null
    const rows: HTMLElement[] = []
    walkForest(body.roots, (node, ctx) => {
      blocks++
      const empty = plainText(node.content).trim() === ''
      if (empty) fills++
      const row = document.createElement('div')
      row.className = 'blk-auto-preview-row'
      row.dataset.depth = String(Math.min(ctx.path.length - 1, 6))
      if (empty) {
        row.dataset.fill = '1'
        row.textContent = t('ui.automation.insertTextPreviewFill')
      } else {
        row.textContent = plainText(node.content)
      }
      if (landing === null || node.id === landing) row.dataset.cursor = '1'
      rows.push(row)
    })
    host.append(...rows)
    title.textContent = `${t('ui.automation.insertTextPreview')}${t('ui.automation.insertTextPreviewBlocks', {
      count: String(blocks),
      fill: String(fills),
    })}`
  }

  /**
   * 文本动作的编辑面：**贴着值格开的浮层**，不是甩到身体底部的行内输入。
   *
   * 结构回答三件事：写什么（多行框）、怎么写得快（令牌 chip ＋ 完整时间戳示例）、
   * 写出来长成什么样（按示例输入渲染**块预览**：层级与待填空位都看得见）。
   * 格式说明不再藏在悬停里——`{{now}}` 默认只到分钟，完整时间戳就在旁边一枚可点的令牌。
   */
  const openTemplateInput = (step: AutomationStep, anchorEl: HTMLElement): void => {
    deps.openAnchoredPopover(anchorEl, (host, close) => {
      host.classList.add('blk-auto-template-pop')
      const wrap = document.createElement('div')
      wrap.className = 'blk-auto-template'
      const input = document.createElement('textarea')
      input.classList.add('blk-auto-template-input')
      input.rows = 4
      input.spellcheck = false
      input.autocomplete = 'off'
      input.value = typeof step.args.text === 'string' ? step.args.text : ''
      input.placeholder = t('ui.automation.insertTextPlaceholder')
      input.setAttribute('aria-label', t('ui.automation.insertTextPlaceholder'))

      const head = document.createElement('div')
      head.className = 'blk-auto-template-head'
      const title = document.createElement('span')
      title.className = 'blk-auto-template-title'
      title.textContent = t('ui.automation.insertTextTitle')
      const help = document.createElement('button')
      help.type = 'button'
      help.className = 'blk-auto-help'
      help.setAttribute('aria-expanded', 'false')
      const helpLabel = document.createElement('span')
      helpLabel.textContent = t('ui.automation.insertTextHelpOpen')
      // 点击展开用披露箭头，不用 ⓘ——ⓘ 在本仓是「悬停/聚焦出提示」的语法。
      const caret = document.createElement('span')
      caret.className = 'blk-auto-help-caret'
      renderIcon(caret, 'lucide:chevron-down', 'chevron-down', 'sm')
      help.append(helpLabel, caret)
      head.append(title, help)

      const rules = document.createElement('div')
      rules.className = 'blk-auto-rules'
      rules.id = 'blk-auto-rules'
      rules.hidden = true
      help.setAttribute('aria-controls', rules.id)
      for (const row of TEMPLATE_HELP_ROWS) {
        const line = document.createElement('div')
        line.className = 'blk-auto-rule'
        const token = document.createElement('code')
        token.textContent = row.token
        const desc = document.createElement('span')
        desc.className = 'blk-auto-rule-desc'
        desc.textContent = t(row.desc)
        line.append(token, desc)
        rules.append(line)
      }
      const patterns = document.createElement('p')
      patterns.className = 'blk-auto-rule-note'
      patterns.textContent = t('ui.automation.insertTextHelp.patterns')
      const structure = document.createElement('p')
      structure.className = 'blk-auto-rule-note'
      structure.textContent = t('ui.automation.insertTextHelp.structure')
      rules.append(patterns, structure)
      help.addEventListener('click', () => {
        const open = rules.hidden
        rules.hidden = !open
        help.setAttribute('aria-expanded', String(open))
      })

      const fullStamp = '{{now:yyyy-MM-dd HH:mm}}'
      const tokens = document.createElement('div')
      tokens.className = 'blk-auto-tokens'
      const note = document.createElement('p')
      note.className = 'blk-auto-note'
      note.setAttribute('aria-live', 'polite')
      const previewTitle = document.createElement('p')
      previewTitle.className = 'blk-auto-template-preview-title'
      const preview = document.createElement('div')
      preview.className = 'blk-auto-template-preview'
      preview.setAttribute('aria-live', 'polite')
      const footer = document.createElement('div')
      footer.className = 'blk-auto-template-footer'
      const keys = document.createElement('span')
      keys.className = 'blk-auto-template-keys'
      keys.textContent = t('ui.automation.insertTextKeysHint')
      const done = document.createElement('button')
      done.type = 'button'
      done.className = 'ui-btn'
      done.textContent = t('ui.automation.insertTextDone')
      footer.append(keys, done)

      const insertToken = (token: string): void => {
        const at = input.selectionStart ?? input.value.length
        const end = input.selectionEnd ?? at
        input.value = input.value.slice(0, at) + token + input.value.slice(end)
        input.setSelectionRange(at + token.length, at + token.length)
        input.focus()
        paint()
      }
      for (const token of TEXT_TEMPLATE_TOKENS) {
        tokens.appendChild(chip(token, 'is-arg', () => insertToken(token), t('ui.automation.insertTextTokenHint')))
      }
      tokens.appendChild(
        chip(
          t('ui.automation.insertTextFullStamp'),
          'is-arg',
          () => insertToken(fullStamp),
          t('ui.automation.insertTextFullStampHint'),
        ),
      )

      const paint = (): void => {
        const issue = textTemplateIssue(input.value)
        if (issue) {
          note.hidden = false
          note.dataset.bad = '1'
          note.textContent = templateIssueText(issue)
          preview.hidden = true
          previewTitle.hidden = true
          done.disabled = true
          return
        }
        note.hidden = true
        note.textContent = ''
        delete note.dataset.bad
        done.disabled = false
        if (input.value === '') {
          preview.hidden = true
          previewTitle.hidden = true
          return
        }
        try {
          // 预览的记号与运行时同一个形状（一次性 uuid）：`{{cursor}}` 在建树时被抹掉，
          // 预览只把落点画在那一行上——与真正落笔用同一份实现。
          const marker = uuidv7Hex()
          const sample = renderTextTemplate(input.value, {
            nowMs: Date.now(),
            selectionText: t('ui.automation.insertTextSampleSelection'),
            clipboardText: t('ui.automation.insertTextSampleClipboard'),
            locale: intlLocale(),
            cursor: marker,
          })
          paintTemplatePreview(preview, previewTitle, sample, marker)
          preview.hidden = false
          previewTitle.hidden = false
        } catch {
          note.hidden = false
          note.dataset.bad = '1'
          note.textContent = t('ui.automation.insertTextEmpty')
          preview.hidden = true
          previewTitle.hidden = true
          done.disabled = true
        }
      }

      const commit = (): void => {
        if (textTemplateIssue(input.value)) return
        // 先关浮层再写：写回会重画定义身体，锚点元素会被换掉
        close()
        withStep(step, (args) => ({ ...args, text: input.value }))
      }
      input.addEventListener('input', paint)
      const indent = (dir: 1 | -1): void => {
        const v = input.value
        const s = input.selectionStart ?? 0
        const e = input.selectionEnd ?? s
        const from = v.lastIndexOf('\n', Math.max(0, s - 1)) + 1
        let to = v.indexOf('\n', e)
        if (to < 0) to = v.length
        const seg = v.slice(from, to)
        // Markdown 的列表层级按两个空格一级（CommonMark 的 `- ` 项宽）
        const next = seg
          .split('\n')
          .map((line) => (dir > 0 ? `  ${line}` : line.replace(/^ {1,2}/, '')))
          .join('\n')
        input.value = v.slice(0, from) + next + v.slice(to)
        const delta = next.length - seg.length
        const caret = dir > 0 ? s + 2 : Math.max(from, s - 2)
        input.setSelectionRange(caret, Math.max(caret, e + delta))
        paint()
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          indent(e.shiftKey ? -1 : 1)
          return
        }
        // Enter 是**换行**（Markdown 的母语）；完成走 Ctrl/⌘+Enter。
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          e.stopPropagation()
          commit()
          return
        }
        if (e.key === 'Escape') {
          e.stopPropagation()
          close()
          return
        }
        // 不让行内键位命令抢走输入框里的按键（否则 ↵ 会落到编辑器）
        if (e.key === 'Enter') e.stopPropagation()
      })
      done.addEventListener('click', commit)

      wrap.append(head, input, tokens, rules, note, previewTitle, preview, footer)
      host.appendChild(wrap)
      paint()
      requestAnimationFrame(() => {
        if (!input.isConnected) return
        input.focus()
        const at = input.value.length
        input.setSelectionRange(at, at)
      })
    })
  }

  /** 文本动作的展示格：点击贴着这一格打开模板浮层（不在身体底部铺输入）。
   *  多行时格子里只画首行＋块数——行列高不动，全文留在浮层里。 */
  const templateCell = (step: AutomationStep): HTMLElement => {
    const cur = typeof step.args.text === 'string' ? step.args.text : ''
    const lines = cur === '' ? [] : cur.replace(/\r\n?/g, '\n').split('\n')
    const count = t('ui.automation.insertTextLineCount', { n: String(lines.length) })
    const head = lines[0]?.trim() ?? ''
    const shown = lines.length > 1 ? (head === '' ? count : `${head} · ${count}`) : cur
    let cell: HTMLElement | null = null
    cell = argCell('text', shown, t('ui.automation.insertTextPlaceholder'), () => {
      if (cell) openTemplateInput(step, cell)
    })
    cell.dataset.tip = t('ui.automation.insertTextHint')
    return cell
  }

  const moveTargetCell = (step: AutomationStep): HTMLElement => {
    const parentId = typeof step.args.parentId === 'string' ? step.args.parentId : ''
    return argCell('parentId', labelOfBlock(parentId), t('ui.automation.pickMoveTo'), () => {
      deps.openMenu(
        deps.kb.pages().map((p) => ({ id: p.id, label: displayNameOf(p), group: 'pick/pages' })),
        (row) => withStep(step, (args) => ({ ...args, parentId: row.id })),
        t('ui.automation.pickMoveTitle'),
      )
    })
  }

  /**
   * 「设图标」的图标格：选完写 `args.icon`；⊘ 摘掉键（＝ 还没配，run 时会被守卫拒）。
   * 图标名表与块脸共用同一份目录，这里只负责「点的是哪一步、选完写哪一格」。
   * 格子里只画图标本身（名字不进 UI：图标就是它的脸，名字只是选择器的检索词）。
   */
  const iconCell = (step: AutomationStep): HTMLElement => {
    const raw = typeof step.args.icon === 'string' ? step.args.icon.trim() : ''
    const filled = raw !== ''
    const cell = chip(filled ? '' : t('ui.automation.pickIcon'), filled ? 'is-arg' : 'is-empty', () => {
      deps.pickIcon(cell.getBoundingClientRect(), raw, (next) => {
        withStep(step, (args) => {
          const { icon: _drop, ...rest } = args
          return next === '' ? rest : { ...rest, icon: next }
        })
      }, cell)
    }, t('ui.automation.pickIcon'))
    cell.dataset.arg = 'icon'
    if (filled) {
      const ico = document.createElement('span')
      ico.className = 'blk-auto-chip-ico'
      renderIcon(ico, raw, 'image', 'sm')
      cell.insertBefore(ico, cell.firstChild)
    }
    return cell
  }

  /* ---- 加步骤：菜单来自命令契约（automation 标记 ＋ title），不在这里硬编码第二份 ---- */
  const openStepMenu = (def: AutomationDef, at: number, branchIndex: number): void => {
    const rows: Row[] = STEP_COMMANDS.map((cmd) => {
      const decl = DECL_BY_NAME.get(cmd)
      return {
        id: cmd,
        label: decl?.title ?? cmd,
        group: 'pick/steps',
        icon: 'lucide:zap',
      }
    })
    deps.openMenu(rows, (row) => {
      const decl = DECL_BY_NAME.get(row.id)
      if (!decl) return
      const args: Record<string, ArgRef> = {}
      // 默认档：move 默认「移到页的末尾」；文本动作先给空模板（格子里显示「待填」），
      // 不会因为 args.text 缺席被保存闸当成坏形状拒绝。
      if (row.id === 'core.tree/move') args.parentId = ''
      if (row.id === 'core.editor/insert-text') args.text = ''
      const steps = [...(def.branches[branchIndex]?.steps ?? [])]
      steps.splice(Math.min(at, steps.length), 0, { cmd: row.id, args })
      write(withBranchSteps(def, branchIndex, steps))
    }, t('ui.automation.addStepTitle'))
  }

  /* ------------------------------------------------------------ 公用 */

  /** ref 值的候选：页 ＋ 标签块（与「移动到…」的候选集合同一份口径） */
  const refTargets = (): Block[] => [...deps.kb.pages(), ...deps.kb.tags()]

  /** 一个 arg 引用的人话（chip 显示）：字面量按 kind 翻名字，引用值带标记 */
  const valueShown = (v: ArgRef, kind: string | undefined, propId: string): string => {
    if (v === null || v === undefined) return ''
    if (typeof v === 'object' && 'ref' in v && v.ref === 'target') return t('ui.automation.valueTarget')
    const expr = valueExprOf(v)
    if (expr) return exprLabelOfShared(expr, kind, propId, calcDeps())
    if (typeof v !== 'string') return String(v)
    if (kind === 'select') return choiceLabelOf(propId, v)
    if (kind === 'ref') return labelOfBlock(v)
    return v
  }

  /** 共享计算流的宿主适配（菜单／浮层／toast 归装配层，清单与名字归本身体的读面） */
  const calcDeps = (): CalcFlowDeps => ({
    openMenu: (rows, onPick, title) => {
      deps.openMenu(rows, onPick, title)
    },
    openAnchoredPopover: (anchorEl, build) => deps.openAnchoredPopover(anchorEl, build),
    toast: (text, kind) => deps.toast(text, kind),
    propDefs: () => deps.kb.propDefs(),
    labelOfProp,
    kindOfProp,
    nowLabel: (kind, propId) => nowLabelOf(kind, propId),
  })

  /** 属性 id → kind（类型表过滤菜单用；查不到按缺席处理，与 labelOfProp 同一找不到口径） */
  const kindOfProp = (propId: string): string | undefined => {
    const def = deps.kb.propDefs().find((x) => x.id === propId)
    return def ? propKindOf(def) : undefined
  }

  const labelOfProp = (propId: string): string => {
    if (propId === '') return ''
    const def = deps.kb.propDefs().find((x) => x.id === propId)
    if (def && isPropDefBlock(def)) return propLabel(def) || def.id
    return propId === '_date' ? t('ui.automation.propDate') : propId
  }

  const labelOfTag = (tagId: string): string => {
    if (tagId === '') return ''
    const b = deps.kb.get(tagId)
    return b ? `#${displayNameOf(b)}` : t('ui.automation.gone')
  }

  const labelOfBlock = (id: string): string => {
    if (id === '') return ''
    const b = deps.kb.get(id)
    return b ? displayNameOf(b) : t('ui.automation.gone')
  }

  const choiceLabelOf = (propId: string, choiceId: string): string => {
    const def = deps.kb.propDefs().find((x) => x.id === propId)
    const c = def ? choicesOf(def).find((x) => x.id === choiceId) : undefined
    return c?.label ?? t('ui.automation.gone')
  }

  /** 行内输入（值格点了之后当场给一个输入框；Enter 写回、Esc 收起） */
  const showInline = (el: HTMLElement): void => {
    root.querySelector('.blk-auto-inline')?.remove()
    el.classList.add('blk-auto-inline')
    root.appendChild(el)
    const input = el instanceof HTMLInputElement ? el : el.querySelector('input')
    input?.focus()
  }

  const write = (def: AutomationDef): void => {
    deps.writeDef(canonicalAutomation(def))
  }

  /* ---- 订阅：外部改动（撤销／别的视图）就地重画 ---- */

  off = deps.subscribe((_source, ids) => {
    // undefined ＝ 全量通知（换库等）；带了 ids 就只认自己的那一块
    if (ids !== undefined && !ids.includes(deps.blockId)) return
    render()
  })
  const keyActionId = actionIdOf('core.automation/run', { automationId: deps.blockId })
  const offKeys = onKeysChanged((ids) => {
    if (ids.has(keyActionId)) render()
  })

  render()

  return {
    root,
    dispose: () => {
      disposed = true
      off?.()
      off = null
      offKeys()
    },
  }
}
