/**
 * 写回之后的重画闸门：手还在输入控件里就不拆 DOM。
 *
 * 原生 date/datetime-local 的 change 在每个时间段填完就派发，不是等整格填完；
 * 写路径如果顺手 replaceChildren，正在填的那枚 input 当场被摘掉，焦点跟着掉——
 * 用户打一个数就失焦，剩下的时间段全落空。根因不是那条 change，是
 * 「写回即整面重画」：值已经进了模型，画可以等到焦点离开这一片再补一次。
 * 字段浮层、属性抽屉、行下管理档共用这一份判据。
 */
const EDIT_TAGS: Record<string, true> = { INPUT: true, TEXTAREA: true, SELECT: true }

function editingInside(root: HTMLElement): boolean {
  const active = document.activeElement
  return (
    active instanceof HTMLElement &&
    root.contains(active) &&
    (active.isContentEditable || EDIT_TAGS[active.tagName] === true)
  )
}

/**
 * 包一层重画：有控件持焦时只记下「欠一次画」，焦点离开 root 后补画；
 * 否则当场画。focusout 只挂一次，补画发生在宏任务里——让 same tick 的
 * change 写路径先落地，避免读到旧值。
 */
export function repaintGate(root: HTMLElement, paint: () => void): () => void {
  let pending = false
  root.addEventListener('focusout', () => {
    window.setTimeout(() => {
      if (!pending || !root.isConnected || editingInside(root)) return
      pending = false
      paint()
    }, 0)
  })
  return () => {
    if (editingInside(root)) {
      pending = true
      return
    }
    pending = false
    paint()
  }
}
