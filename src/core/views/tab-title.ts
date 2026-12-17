/**
 * 中心页签的自定义显示名：只改页签面上的字，不动底层块。
 *
 * 覆盖名优先于派生的默认名（页/块名、日记流、表面目录名）：底层块改名后
 * 覆盖名仍是用户起的那个名字；只有清空覆盖才回退默认名。
 */

/** 清洗自定义页签名：掐掉首尾空白；空串与全空白 ⇒ undefined（清除覆盖、回退默认名） */
export function cleanTabTitle(raw: string): string | undefined {
  const text = raw.trim()
  return text === '' ? undefined : text
}

/** 页签显示名：有自定义名（清洗后非空）用它，否则用调用方派生的默认名 */
export function resolveTabTitle(customTitle: string | undefined, fallback: string): string {
  return cleanTabTitle(customTitle ?? '') ?? fallback
}
