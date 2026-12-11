/**
 * **计算流**（顺序菜单流）：左来源 → 运算 → 右来源 →（± 时）时间单位 → 一次写回。
 *
 * 逐步菜单而不是一屏表单：与面板既有的 picker 节奏一致，且每步 Esc 放弃整条、
 * 不产生半截表达式。已有表达式时各步预勾当前选择（深度一层；更深的照样画在标签上）。
 *
 * 这份流原先只长在自动化身体里（步骤参数的「计算…」）；属性公式编辑引用同一条流——
 * 表达式语言（`ValueExpr`）、类型过滤、字面量三段时长输入全是同一份，不为公式再造第二台编辑器。
 * 宿主差异（目标是谁、写回写到哪）全走 `CalcFlowDeps` + 回调，流本身不认识自动化步骤也不认识属性定义。
 */
import {
  cardinalityOf,
  exprResultKind,
  foldAccepts,
  opResultKind,
  sourceKindOf,
  type Block,
  type ValueExpr,
  type ValueKind,
  type ValueSource,
  type ValueUnit,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../overlay/layers.ts'

export interface CalcFlowDeps {
  /** 打开一个选择菜单（行由这里造；浮层归装配层） */
  openMenu(rows: Row[], onPick: (row: Row) => void, title: string): void
  /** 在锚点处开自由内容浮层（字面量输入贴值格浮） */
  openAnchoredPopover(anchorEl: HTMLElement, build: (host: HTMLElement, close: () => void) => void): void
  /** 类型不合时写回前拦下说一声 */
  toast(text: string, kind: 'info' | 'ok' | 'warn'): void
  /** 库里的属性定义（来源候选；按定义序） */
  propDefs(): readonly Block[]
  /** 属性 id → 显示名 */
  labelOfProp(propId: string): string
  /** 属性 id → kind（类型表过滤菜单用） */
  kindOfProp(propId: string): string | undefined
  /** `now` 来源在当前目标下的人话（date 目标读「今天」、其余读「执行时刻」） */
  nowLabel(kind: string | undefined, propId: string): string
}

const unitWordOf = (u: ValueUnit): string =>
  u === 'day' ? t('ui.automation.unitDay') : u === 'hour' ? t('ui.automation.unitHour') : t('ui.automation.unitMin')

/**
 * **时长的人话（复合分解）**：` +1天2小时`（天/小时/分钟各报非零段，符号只在最前面一次）；
 * 无时长为空串（标签不带）。存储是一份分钟数，这里的分解只是读法。
 */
export function offsetSuffix(minutes: number | undefined): string {
  if (!minutes) return ''
  const sign = minutes > 0 ? '+' : '-'
  const abs = Math.abs(minutes)
  const parts: string[] = []
  const d = Math.floor(abs / 1440)
  const h = Math.floor((abs % 1440) / 60)
  const m = abs % 60
  if (d) parts.push(t('ui.automation.offsetDays', { n: String(d) }))
  if (h) parts.push(t('ui.automation.offsetHours', { n: String(h) }))
  if (m) parts.push(t('ui.automation.offsetMinutes', { n: String(m) }))
  return ` ${sign}${parts.join('')}`
}

/**
 * **值表达式的人话**（标签显示）：递归一份，嵌套的运算子表达式加括号保住读序。
 * 自动化步骤参数与属性公式共用这一份拼法——同一表达式两处读法一致。
 */
export function exprLabelOf(
  e: ValueExpr,
  kind: string | undefined,
  propId: string,
  deps: Pick<CalcFlowDeps, 'labelOfProp' | 'nowLabel'>,
): string {
  const sourceLabel = (s: ValueSource): string =>
    s.from === 'now' ? deps.nowLabel(kind, propId)
      : s.from === 'prop' ? t('ui.automation.valueProp', { name: deps.labelOfProp(s.prop) })
        : String(s.value ?? '')
  const childLabel = (c: ValueExpr): string => ('op' in c ? `（${exprLabelOf(c, kind, propId, deps)}）` : sourceLabel(c))
  if (!('op' in e)) return sourceLabel(e)
  const glyph = e.op === '+' ? '+' : e.op === '-' ? '−' : e.op === '*' ? '×' : '÷'
  // 字面量右操作数按 unit 摊成人话（1440 分钟 → 1天），符号归 op、数字归量
  if ((e.op === '+' || e.op === '-') && 'from' in e.right && e.right.from === 'lit' && typeof e.right.value === 'number') {
    const mins = Math.abs(e.right.value) * (e.unit === 'day' ? 1440 : e.unit === 'hour' ? 60 : 1)
    const amount = offsetSuffix(mins).trim() || String(Math.abs(e.right.value))
    return `${childLabel(e.left)} ${glyph} ${amount}`
  }
  const unitNote = e.unit && e.unit !== 'minute' && (e.op === '+' || e.op === '-')
    ? `（${unitWordOf(e.unit)}）`
    : ''
  return `${childLabel(e.left)} ${glyph} ${childLabel(e.right)}${unitNote}`
}

/**
 * **时长三段输入**（天／小时／分钟，空着算 0）：「1天2小时」不需要先换算成分钟再填一个框。
 * 存储仍是分钟数一份——三段只是呈现，`minutes()` 求和成分钟。任一格回车即提交；全空不提交。
 */
export function durationSegments(initialMinutes: number): { el: HTMLElement; minutes: () => number; focus: () => void } {
  const wrap = document.createElement('div')
  wrap.className = 'blk-auto-inline'
  const units = [
    { f: 1440, label: t('ui.automation.unitDay') },
    { f: 60, label: t('ui.automation.unitHour') },
    { f: 1, label: t('ui.automation.unitMin') },
  ]
  const inputs = units.map((u) => {
    const inp = document.createElement('input')
    inp.type = 'number'
    inp.className = 'blk-auto-offset-num'
    inp.placeholder = '0'
    inp.title = u.label
    const lab = document.createElement('span')
    lab.className = 'blk-auto-unit-label'
    lab.textContent = u.label
    const cell = document.createElement('span')
    cell.className = 'blk-auto-offset-cell'
    cell.append(inp, lab)
    wrap.appendChild(cell)
    return { f: u.f, el: inp }
  })
  const abs = Math.abs(initialMinutes)
  const seed = [
    Math.trunc(abs / 1440),
    Math.trunc((abs % 1440) / 60),
    abs % 60,
  ]
  inputs.forEach((inp, i) => {
    if (seed[i]) inp.el.value = String((initialMinutes < 0 ? -1 : 1) * seed[i])
  })
  return {
    el: wrap,
    minutes: () => inputs.reduce((sum, inp) => sum + (Number(inp.el.value) || 0) * inp.f, 0),
    focus: () => inputs[0]?.el.focus(),
  }
}

/**
 * 计算流的字面量输入（贴值格浮层；纯数字文本解析成数、其余原文）。
 * `withUnit` 时（运算是 ± 且另一侧是时刻类来源）这个字面量本身就是一段时长：
 * 三格（天／小时／分钟）直接填、空着算 0，求和成分钟一份存储——
 * 时长是复合量，不该先换算成分钟或天数再填一个单选单位。
 */
function openLitInput(
  deps: CalcFlowDeps,
  anchorEl: HTMLElement,
  withUnit: boolean,
  onDone: (v: string | number, unit?: ValueUnit) => void,
): void {
  deps.openAnchoredPopover(anchorEl, (host, close) => {
    if (withUnit) {
      const seg = durationSegments(0)
      seg.el.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            const filled = [...seg.el.querySelectorAll('input')].some((i) => i.value.trim() !== '')
            if (!filled) return
            e.stopPropagation()
            close()
            onDone(Math.round(seg.minutes()), 'minute')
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
      return
    }
    const wrap = document.createElement('div')
    wrap.className = 'blk-auto-inline'
    const input = document.createElement('input')
    input.type = 'text'
    input.placeholder = t('ui.automation.valueInput')
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const txt = input.value.trim()
        if (txt === '') return
        e.stopPropagation()
        close()
        onDone(/^-?\d+(\.\d+)?$/.test(txt) ? Number(txt) : txt)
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

export interface CalcFlowOptions {
  /** 目标属性（来源候选里排除它自己；类型验收按它的 kind） */
  targetPropId: string
  targetKind: string
  /** 已有表达式（各步预勾；深层嵌套不在这条流里改，照样画在标签上） */
  current: ValueExpr | null
  anchorEl: HTMLElement
  /**
   * 单位给「自动」档（省略 unit）：结果落 number 且是时长时，规范值是分钟、显示层按量级选单位。
   * 只在属性公式这类读时派生面开（写时消费者如自动化保持必选单位——它落盘的是数、没有显示层选档）。
   */
  autoUnit?: boolean
  /** 完成：把最终表达式写到宿主声明的地方 */
  onDone: (expr: ValueExpr) => void
}

/**
 * 计算浮层（顺序菜单流）：左来源 → 运算 → 右来源 →（± 时）时间单位 → 一次回调。
 *
 * 来源菜单按类型表过滤：布尔不能当操作数；右侧还要满足「这条运算对这个类型成立」
 * （日期+日期那样的组合在菜单里根本选不到，不留到运行时抛错）。字面量行不滤——
 * 它输入成什么类型要输完才知道，写回前的结果验收兜底。
 */
export function openCalcFlow(deps: CalcFlowDeps, opts: CalcFlowOptions): void {
  const { anchorEl } = opts
  const cur = opts.current
  const defaultUnit: ValueUnit | undefined = opts.autoUnit ? undefined : 'minute'
  const draft: { left: ValueSource; op: '+' | '-' | '*' | '/'; right: ValueSource; unit: ValueUnit | undefined } =
    cur && 'op' in cur && 'from' in cur.left && 'from' in cur.right
      ? { left: cur.left, op: cur.op, right: cur.right, unit: opts.autoUnit ? cur.unit : (cur.unit ?? 'minute') }
      : cur && 'from' in cur
        ? { left: cur, op: '+', right: { from: 'lit', value: 0 }, unit: defaultUnit }
        : { left: { from: 'now' }, op: '+', right: { from: 'lit', value: 0 }, unit: defaultUnit }
  const sourceRows = (current: ValueSource, acceptKind: (k: ValueKind) => boolean): Row[] => [
    ...(acceptKind('moment')
      ? [{
          id: '__now__',
          label: deps.nowLabel(undefined, opts.targetPropId),
          group: 'autoDate/1',
          ...(current.from === 'now' ? { keyHint: '✓' } : {}),
        }]
      : []),
    ...deps.propDefs()
      .filter((d) => d.id !== opts.targetPropId && cardinalityOf(d) !== 'many')
      .filter((d) => acceptKind(sourceKindOf({ from: 'prop', prop: d.id }, deps.kindOfProp)))
      .map((d) => ({
        id: d.id,
        label: deps.labelOfProp(d.id),
        group: 'autoDate/1',
        ...(current.from === 'prop' && current.prop === d.id ? { keyHint: '✓' } : {}),
      })),
    {
      id: '__lit__',
      label: t('ui.automation.calcLiteral'),
      group: 'autoDate/1',
      ...(current.from === 'lit' ? { keyHint: '✓' } : {}),
    },
  ]
  /** 来源是不是时刻类（决定 ± 运算要不要问单位：纯数字运算没有单位可问） */
  const timeish = (s: ValueSource): boolean => sourceKindOf(s, deps.kindOfProp) === 'moment'
  const pickSource = (
    title: string,
    current: ValueSource,
    acceptKind: (k: ValueKind) => boolean,
    litWithUnit: boolean,
    done: (s: ValueSource, litUnit?: ValueUnit) => void,
  ): void => {
    deps.openMenu(sourceRows(current, acceptKind), (row) => {
      if (row.id === '__now__') done({ from: 'now' })
      else if (row.id === '__lit__') openLitInput(deps, anchorEl, litWithUnit, (v, u) => done({ from: 'lit', value: v }, u))
      else done({ from: 'prop', prop: row.id })
    }, title)
  }
  const finish = (): void => {
    const value: ValueExpr = draft.op === '+' || draft.op === '-'
      ? draft.unit
        ? { op: draft.op, left: draft.left, right: draft.right, unit: draft.unit }
        : { op: draft.op, left: draft.left, right: draft.right }
      : { op: draft.op, left: draft.left, right: draft.right }
    // 写回前最后一道静态验收：菜单已滤掉结构上不可能的组合，剩下只有「字面量输入的类型
    // 与预期不符」这一条路（某行输了文本）——在这里拦住说一声，不把错留到运行时。
    const rk = exprResultKind(value, deps.kindOfProp)
    if (!rk || !foldAccepts(rk, opts.targetKind)) {
      deps.toast(t('ui.automation.calcTypeError'), 'warn')
      return
    }
    opts.onDone(value)
  }
  const stepRight = (): void =>
    pickSource(
      t('ui.automation.calcRight'),
      draft.right,
      (k) => opResultKind(draft.op, sourceKindOf(draft.left, deps.kindOfProp), k) !== null,
      (draft.op === '+' || draft.op === '-') && timeish(draft.left),
      (s, litUnit) => {
        draft.right = s
        // 字面量自带单位时（浮层里已选）不再另开一问；其余 ± 运算只要有一侧是时刻类，
        // 就在写回前问单位归属（操作数是数字属性、或左侧是字面量的时候靠这一问定）
        if (litUnit) {
          draft.unit = litUnit
          finish()
          return
        }
        if ((draft.op === '+' || draft.op === '-') && (timeish(draft.left) || timeish(s))) {
          deps.openMenu([
            // 「自动」＝省略 unit：规范分钟 + 显示层按量级选档（只在开启 autoUnit 的宿主出现）
            ...(opts.autoUnit
              ? [{
                  id: '__auto__',
                  label: t('ui.automation.calcUnitAuto'),
                  group: 'autoDate/1',
                  ...(draft.unit === undefined ? { keyHint: '✓' } : {}),
                }]
              : []),
            ...(['minute', 'hour', 'day'] as ValueUnit[]).map((u) => ({
              id: u,
              label: unitWordOf(u),
              group: 'autoDate/1',
              ...(draft.unit === u ? { keyHint: '✓' } : {}),
            })),
          ], (row) => {
            draft.unit = row.id === '__auto__' ? undefined : (row.id as ValueUnit)
            finish()
          }, t('ui.automation.calcUnit'))
        } else {
          finish()
        }
      },
    )
  const stepOp = (): void => {
    // 运算菜单同样按左类型过滤：时刻只能 ±、文本只能 +（×/÷ 在表里对它恒 null，不上菜单）
    const leftKind = sourceKindOf(draft.left, deps.kindOfProp)
    const OPS = ([['+', '+'], ['-', '−'], ['*', '×'], ['/', '÷']] as const).filter(([id]) =>
      (['moment', 'duration', 'num', 'str', 'bool'] as ValueKind[]).some(
        (rk) => opResultKind(id, leftKind, rk) !== null,
      ))
    deps.openMenu(OPS.map(([id, label]) => ({
      id,
      label,
      group: 'autoDate/1',
      ...(draft.op === id ? { keyHint: '✓' } : {}),
    })), (row) => {
      draft.op = row.id as typeof draft.op
      stepRight()
    }, t('ui.automation.calcOp'))
  }
  pickSource(t('ui.automation.calcLeft'), draft.left, (k) => k !== 'bool', false, (s) => {
    draft.left = s
    stepOp()
  })
}
