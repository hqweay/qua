/**
 * **条件树的字段候选**：属性定义 ＋ 有明确人话入口的系统槽。
 *
 * 为什么单独一份：条件树的字段下拉、属性值的人话投影、看板分组的候选都要问
 * 「有哪些字段可以问」，而这三处各扫一遍 `propDefs` 就是三份判据。这里只答一次。
 *
 * ⚠️ **不是「所有能求值的 id」**：`{prop}` 的白名单（`core/props/fields.ts` 的
 *    `queryable`）比这宽——`_date`／`_kind`／`_tags`／`core/created`／`core/modified` 语言层认，
 *    但**没有字段级的控件能把它们问清楚**：
 *      · `_date` 的身份问 `{role:'journal'}`、值问日期行；
 *      · `_kind` 的值是内部 id，用户没有地方学到它；
 *      · `_tags` 只有 `exists`，直接归属问 `{tag}`；
 *      · `core/created`／`modified` 是毫秒，日期输入填进去对不上（它们走「时间」那一行）。
 *    它们仍可由 JSON 写成（条件树会如实显示），只是不进**字段**下拉。
 *
 * 系统槽的 label／kind／`open` 全部来自那一行**声明**（`fields.ts`），这里不再维护
 * 自己的值形表——「下拉里有但求值不认」这类错位在结构上消失。
 *
 * 引擎属性（`core/created`／`core/modified`）**不进这里的下拉**：它们有自己的一行
 * （`kind:'stamp'` 的时间范围行，值控件是「字段 ＋ 问法 ＋ 日期」，条件里落成毫秒区间）。
 * 混进字段下拉会得到一个「日期填进毫秒」的框——对不上，还不报错。
 */
import { allPropDefs, formatOf, propDisplayLabels, propKindOf, cardinalityOf } from '../props/props.ts'
import { isEngineProp, SYSTEM_FIELDS } from '../props/fields.ts'
import { t } from '../infra/msg.ts'
import type { PropKind } from '../props/props.ts'
import type { Cardinality } from '../props/props.ts'
import { aliasesOf, type Block } from '../model/model.ts'

export interface QueryFieldOption {
  id: string
  label: string
  /**
   * 定义块的**全部地址**（原始别名序）：显示名只是主名，字段目录按名字搜时
   * 副别名必须同样命中——搜索名与显示名是两格，混成一格就只剩主名能搜。
   * 系统槽没有地址，不产这一格。
   */
  names?: readonly string[]
  kind: PropKind
  /** 字段的格式槽（如 `asset` 的 `image`／`file`）；封面来源等按格式筛的入口读这一格 */
  format?: string
  cardinality?: Cardinality
  /**
   * **值域开放**：未知值照原文显示，不标「已删除」。
   *
   * `_lang` 的合法值可以来自插件/新版本（`zig`、`mermaid`），它不是「选项被删了」；
   * 条件树的值控件据此回落原文（`_type` 的未知 id 同一条读法——别的版本写进来的类型
   * 仍是「块类型＝那个 id」这一事实）。
   */
  open?: true
  /** 这批结果里多少块带着这一栏（只在给了覆盖率时出现；渲染端用 `withCoverage` 拼「（n／m）」标在选项上） */
  count?: number
  /** 覆盖率分母（与 `count` 成对出现） */
  total?: number
}

/**
 * 选项标签加覆盖率尾注：`名字（n／m）`。
 *
 * 只有这一处拼这个形状：条件树、排序候选、分组下拉都读它。三个面各拼一遍时，
 * 同一份覆盖率会出现两种写法，用户会以为它们数的不是同一件事。
 */
export function withCoverage(label: string, count?: number, total?: number): string {
  return count !== undefined && total !== undefined ? `${label}（${count}／${total}）` : label
}

/**
 * 一批结果上的字段覆盖率 —— **候选来自结果**（决策口径：字段下拉按覆盖率排序）在
 * 条件树这一面的分子与分母。「出现过」＝ 记录的属性袋里这一栏**有非空值**
 * （与分组候选 `groupChoicesOf` 同一份判据，两处各算一遍就会出现排位不同）。
 */
export interface FieldCoverage {
  /** 这批结果一共多少块（分母） */
  total: number
  counts: ReadonlyMap<string, number>
}

/**
 * 从一批记录现算覆盖率。空结果 ⇒ `undefined`：没有可数的答案就别假装知道——
 * 下拉回落全量平铺（现状），不发明一个「0 覆盖」的空推荐。
 *
 * 「有非空值」先看属性袋；给了候选键（`keys`）时再问记录的派生读面补数——
 * 公式／汇总的值不在袋里，只数袋会让它们在下拉里恒是 0 覆盖（排位靠后且分组候选里直接消失）。
 * 读面缺席时行为与旧版逐字一致。
 */
export function fieldCoverageOf(
  records: readonly { values: Readonly<Record<string, unknown>>; read?: (key: string) => unknown }[],
  keys?: readonly string[],
): FieldCoverage | undefined {
  if (records.length === 0) return undefined
  const counts = new Map<string, number>()
  const nonEmpty = (v: unknown): boolean =>
    !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))
  const wanted = keys ? [...new Set(keys)] : []
  for (const r of records) {
    const seen = new Set<string>()
    for (const [k, v] of Object.entries(r.values)) {
      if (!nonEmpty(v)) continue
      counts.set(k, (counts.get(k) ?? 0) + 1)
      seen.add(k)
    }
    if (wanted.length > 0 && r.read) {
      for (const k of wanted) {
        if (seen.has(k)) continue
        if (nonEmpty(r.read(k))) counts.set(k, (counts.get(k) ?? 0) + 1)
      }
    }
  }
  return { total: records.length, counts }
}

/** 按森林里的字段清单数覆盖率（下拉/分组候选的装配点用）：键集与 `queryFieldsOf` 的下拉同源。 */
export function fieldCoverageOfForest(
  forest: readonly Block[],
  records: readonly { values: Readonly<Record<string, unknown>>; read?: (key: string) => unknown }[],
): FieldCoverage | undefined {
  const keys = [...allPropDefs(forest).map((d) => d.id), ...EXPOSED_SYSTEM_SLOTS]
  return fieldCoverageOf(records, keys)
}

/**
 * 下拉里真正列出来的系统槽 ＝ 声明里 `exposed` 的那些。顺序＝声明序（固定殿后）。
 *
 * 加一项的前提写在声明上：**用户能不查文档就填出值**（有值控件，且值域可填）。
 * 这条不在这里重述——两处各写一遍判据，迟早只剩一处是对的。
 */
const EXPOSED_SYSTEM_SLOTS: ReadonlySet<string> = new Set(
  SYSTEM_FIELDS.filter((decl) => decl.exposed === true).map((decl) => decl.id),
)

/** 条件树字段下拉：属性定义（先序）＋ 系统槽；顺序＝前者按库、后者固定 */
export function queryFieldsOf(forest: readonly Block[], coverage?: FieldCoverage): QueryFieldOption[] {
  const labels = propDisplayLabels(forest)
  const defs: QueryFieldOption[] = []
  for (const def of allPropDefs(forest)) {
    if (isEngineProp(def.id)) continue
    const card = cardinalityOf(def)
    const aliases = aliasesOf(def)
    const format = formatOf(def)
    defs.push({
      id: def.id,
      label: labels.get(def.id) ?? def.id,
      ...(aliases.length > 0 ? { names: aliases } : {}),
      kind: propKindOf(def),
      ...(format !== undefined ? { format } : {}),
      ...(card === 'many' ? { cardinality: card } : {}),
    })
  }
  for (const decl of SYSTEM_FIELDS) {
    if (decl.exposed !== true) continue
    defs.push({ id: decl.id, label: t(decl.label), kind: decl.kind, ...(decl.open ? { open: decl.open } : {}) })
  }
  if (!coverage || coverage.total === 0) return defs
  /**
   * **候选来自结果**（与分组下拉同一条原则的条件树面）：这批结果里真有值的栏排前
   * （覆盖率降序，同数保持库序），没人有的栏殿后——**软排序，不禁选**：跨标签、
   * 临时属性仍是合法条件，只是要往下滚。系统槽不参与排序也不标注（它对任何一批
   * 结果都可问，覆盖率不携带信息）。空结果在入口就回落了，这里不会有 0 推荐假聪明。
   */
  const propDefs = defs.filter((f) => !EXPOSED_SYSTEM_SLOTS.has(f.id))
  const slots = defs.filter((f) => EXPOSED_SYSTEM_SLOTS.has(f.id))
  const withCoverage = propDefs
    .map((f, i) => ({ f, i, count: coverage.counts.get(f.id) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.i - b.i)
  return [
    ...withCoverage
      .filter((x) => x.count > 0)
      .map(({ f, count }) => ({ ...f, count, total: coverage.total })),
    ...withCoverage.filter((x) => x.count === 0).map(({ f }) => f),
    ...slots,
  ]
}
