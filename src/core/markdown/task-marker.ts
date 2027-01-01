/** GFM 任务项记号 `[ ] `／`[x] ` 的唯一判据：解析面与阅读面共用。 */
export interface TaskMarker {
  checked: boolean
  /** 记号（连同记号后的空白）占的字符数 */
  length: number
}

export function taskMarkerOf(text: string): TaskMarker | null {
  const m = /^\[([ xX])\](?:[ \t]+|(?=\n|$))/.exec(text)
  if (!m) return null
  return { checked: m[1] !== ' ', length: m[0].length }
}
