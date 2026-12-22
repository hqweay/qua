/**
 * 菜单列表的溢出方向：只有这一侧还有内容时才亮边缘提示。
 *
 * 取 1px 容差：布局取整与 DPR 缩放会让「刚好装下」报成差 0.5px 的溢出，
 * 于是提示在两侧都不该出现时闪出来。
 */
export interface MenuScrollHint {
  above: boolean
  below: boolean
}

export function scrollHintState(scrollTop: number, clientHeight: number, scrollHeight: number): MenuScrollHint {
  const slack = 1
  const over = scrollHeight - clientHeight > slack
  return {
    above: over && scrollTop > slack,
    below: over && scrollTop + clientHeight < scrollHeight - slack,
  }
}
