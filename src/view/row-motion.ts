/**
 * 行正在滑动吗。侧栏、月历这些「内容变了跟着重算」的活只要落在滑动中间，就是肉眼看得见的一顿；
 * 它们晚几百毫秒没人察觉，所以一律等行停稳再做。
 */
const moving = new Set<object>()
let waiting: (() => void)[] = []

/** 一直在动（连续拖动、弹簧没收住）也不能无限期不刷新 */
const MAX_WAIT_MS = 1000

/** 隔一拍再放行：松手会先清掉旧位移、紧接着起新的滑动，中间那一瞬不算停稳 */
function release(): void {
  setTimeout(() => {
    if (moving.size > 0) return
    const list = waiting
    waiting = []
    for (const fn of list) fn()
  }, 0)
}

export function setRowsMoving(owner: object, on: boolean): void {
  if (on) moving.add(owner)
  else if (moving.delete(owner) && moving.size === 0) release()
}

export function rowsMoving(): boolean {
  return moving.size > 0
}

/** 行停着就立刻做，动着就等停稳；返回取消函数 */
export function whenRowsStill(fn: () => void): () => void {
  if (moving.size === 0) {
    fn()
    return () => {}
  }
  let done = false
  const once = (): void => {
    if (done) return
    done = true
    clearTimeout(timer)
    fn()
  }
  const timer = setTimeout(once, MAX_WAIT_MS)
  waiting.push(once)
  return () => {
    done = true
    clearTimeout(timer)
  }
}
