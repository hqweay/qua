/**
 * **属性公式**（`_formula`）：一个格子的值由**同一块自己的其他格子**算出，读时算、不落盘。
 *
 * 与 `_rollup`（`core/rollup.ts`：从一批块折叠）同在来源轴上、互斥——一条定义只有一个来源：
 *   · rollup 回答「这一批子块合起来是多少」（跨块，要森林读面，故求值器由装配层注入）；
 *   · formula 回答「这一块自己的格子算出来是多少」（同块、字段在宿主块上，故 `readField`
 *     直接现算、每个使用面自动同一份答案——查询／排序／分组／面板／表格都不需要再记得注入）。
 *
 * 表达式不是新语言：它就是自动化步骤参数用的 `ValueExpr`（`./value-expr.ts`），
 * 类型表、验形、求值、折算全是那一份。公式多出来的只有「众生平等」的一条：
 * 源属性经 **readField** 读（不是存在快照）——所以公式可以引用另一个公式／汇总派生值，
 * 组合（如父块汇总子块的「时长」公式）是自然长出来的，不需要特例；环是读时护栏挡掉的
 * 正常状态（见 `props.ts` 的公式分支），不是异常。
 */
import type { Block } from '../model/model.ts'
import {
  evaluateValueExpr,
  exprResultKind,
  foldTypedValue,
  valueExprOf,
  type ValueExpr,
  type ValueExprDeps,
} from './value-expr.ts'

/** 定义块上的**公式来源**槽：与 `ROLLUP_PROP` 同轴互斥（见文件头）；有 `_formula` 不配 `_default` */
export const FORMULA_PROP = '_formula'

/**
 * 时间差的画法格式：公式结果是「时长且未设 unit」时写侧盖这个格式（值仍是规范分钟数），
 * 显示层按量级自动选单位（不足小时按分钟、不足天按小时、其余按天）。
 * 它只影响画法：查询／排序比较的永远是分钟数一份，不随显示变。
 */
export const DURATION_FORMAT = 'duration'

/** 定义块上的 `_formula` → 表达式（坏形状返回 null，读侧降级为「不可用」） */
export function readFormula(def: Block): ValueExpr | null {
  return valueExprOf(def.props?.[FORMULA_PROP])
}

/** `_formula` 的形状判据（系统属性登记表用：能解析＝合法，坏形状在写侧就拒） */
export function isFormulaValue(v: unknown): boolean {
  return valueExprOf(v) !== null
}

/**
 * 这条公式的结果是不是**时长且未设 unit**（规范分钟）——显示层「自动单位」的派生信号：
 * 画法（条／环／点阵）与时长单位正交，选了环不该丢掉「这是分钟数」的语义，
 * 故时长不靠 `_format=duration` 一个格子独占，而由公式本身派生（格式格留给画法）。
 */
export function formulaIsDuration(
  expr: ValueExpr | null,
  kindOfProp: (propId: string) => string | undefined,
): boolean {
  if (!expr || !('op' in expr)) return false
  return expr.unit === undefined && exprResultKind(expr, kindOfProp) === 'duration'
}

export interface FormulaEvalDeps extends ValueExprDeps {
  /** 目标定义的 kind（输出形状由它决定——折算按这一份走） */
  targetKind?: string
  /** 目标定义的格式（时刻结果折成日期串时分 datetime／date 两档） */
  targetFormat?: string
}

/**
 * 求值一次公式到「这一格的值」：源头缺席／类型不合／除零都收敛为 `undefined`
 * （正常状态，不是错误——没填开始时间不等于时长 0，猜 0 会让排序把「没填」冒充最短）。
 * 求值器本身的类型抛错是写时消费者的语言（自动化预检要拦），读时消费者在这里捕获。
 */
export function evaluateFormulaValue(expr: ValueExpr, deps: FormulaEvalDeps): unknown {
  try {
    const tv = evaluateValueExpr(expr, deps)
    if (!tv) return undefined
    return foldTypedValue(tv, { kind: deps.targetKind, format: deps.targetFormat })
  } catch {
    return undefined
  }
}
