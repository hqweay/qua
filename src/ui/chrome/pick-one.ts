/**
 * **行内单选原语**：从一组选项里挑一个值的原生 `<select>`。
 *
 * 这里只收**封闭词表**（有限、短、无搜索需求：升/降、比例、每行几张、粒度、是/否）：
 * 原生的键盘/输入法/无障碍/滚动行为由平台维护，没理由为三五项造浮层。
 * **开放目录**（随库增长、名字由人写：字段、分组键、日期列、封面列、选项值、已有定义）
 * 走 `dir-pick.ts` 的按钮 + 可搜索菜单——分工看候选集语义，不看当前长度，
 * 长度阈值会让同一个值因数量变成两种交互。两者的共同点：都是「当场改一格的值」。
 *
 * 收口的只是同一件事：选项表 → DOM → 值回写。原先每个调用点各写一遍
 * 于是新增「覆盖率标注」「禁用项」「统一输入壳」要改 N 处。现在这些形状只有这一份。
 *
 * 统一的壳是 `.ui-pick`（token 化的边框/底色/焦点环）；句子行里的词挂 `qt-*` 变体覆盖它，
 * 两种状态语言各归各家。
 */
export interface PickOption {
  value: string
  label: string
  disabled?: boolean
  /** 连续同组的选项落进一个原生 optgroup；不改值语义，只给长列表分组 */
  group?: string
  /** 选项上的额外标记（已删除、不可用…）；宿主行的判据由它带过来 */
  data?: Readonly<Record<string, string>>
}

export interface PickOneArgs {
  options: readonly PickOption[]
  value: string
  onChange?: (value: string) => void
  /** 宿主自己的语义类（行内词、排序字段、方向…）；原语不替它猜布局 */
  className?: string
  placeholder?: { value: string; label: string }
  disabled?: boolean
  ariaLabel?: string
}

export function pickOne(args: PickOneArgs): HTMLSelectElement {
  const el = document.createElement('select')
  el.className = args.className === undefined ? 'ui-pick' : `${args.className} ui-pick`
  if (args.ariaLabel) el.setAttribute('aria-label', args.ariaLabel)
  if (args.placeholder) {
    const p = document.createElement('option')
    p.value = args.placeholder.value
    p.textContent = args.placeholder.label
    el.append(p)
  }
  let group: HTMLOptGroupElement | undefined
  let groupName: string | undefined
  for (const o of args.options) {
    const option = document.createElement('option')
    option.value = o.value
    option.textContent = o.label
    option.disabled = o.disabled === true
    if (o.data) for (const [k, v] of Object.entries(o.data)) option.dataset[k] = v
    if (o.group !== undefined) {
      if (groupName !== o.group) {
        group = document.createElement('optgroup')
        group.label = o.group
        el.append(group)
        groupName = o.group
      }
      group!.append(option)
    } else {
      group = undefined
      groupName = undefined
      el.append(option)
    }
  }
  el.value = args.value
  // 选项还没进场时回落到占位项，不让浏览器随便挑第一项冒充当前值
  if (el.value !== args.value) el.value = args.placeholder?.value ?? ''
  el.disabled = args.disabled === true
  const onChange = args.onChange
  if (onChange) el.onchange = (): void => onChange(el.value)
  return el
}
