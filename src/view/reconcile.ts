/**
 * **对账原语**：重画不重建——按稳定 key 复用节点，按期望序列就地对账。
 *
 * 为什么需要它（第一性原理）：界面上一个节点如果同时携带**瞬态**——指针悬停的
 * 底色与过渡（全局 `button` 的 120ms 淡入）、说明层（`data-tip`，按住的目标元素
 * 身份认人）、焦点——那么「摘下再挂」和「整片重建」在观感上没有区别：摘下那一刻
 * 样式按「不再 hover／不再聚焦」重算，挂回去再淡一遍，说明层淡出后又按新目标
 * 的身份重新排程。于是任何一次「整片重画」都会让指针下那颗按钮闪一下，
 * 与数据变没变无关。壳缓存（卡头）、小卡、盘 band、编辑器行……此前这一类闪烁
 * 是逐个面手写「复用」修掉的，每修一处漏下一处；收成原语之后，**复用成为默认形状**：
 *
 *   · 内容有稳定 key（块 id／日期／命令）⇒ 节点从 keyed pool 取，key 在就复用，
 *     内容变了就地更新那一个节点（改字、改 dataset、插一个子盒）；
 *   · 容器每次重画只调 `syncChildren` 把子序列对账成期望的样子：**同序时一个
 *     节点不动、零 DOM 操作**；顺序真变了只搬该搬的；不在期望里的才退场。
 *
 * 不是原语的地方不要手写 `replaceChildren` 全量重建或 `appendChild` 无条件搬运：
 * 前者换节点身份（闪），后者把已在文档里的节点摘下重挂（同样闪），代码里看到
 * 这两种形状就应先问「这一列有没有稳定 key 可认」。
 *
 * ⚠️ 搬运只在同一同步任务内发生：节点在两次绘制之间没有离过文档，
 *    样式不会按「中途态」结算过渡——这正是「同序不动、变序才搬」能免闪的依据。
 *    跨任务地先摘下、隔一帧再挂回去不算对账，hover 照样掉。
 */

/**
 * 把 `container` 的子节点对账成 `desired` 的序列。
 *
 * 同序时一个节点不动、零 DOM 操作。顺序或成员变化时：
 *   1. **先摘掉不在期望里的旧节点**——否则它们卡在序列里会让后面的 insertBefore
 *      把本来不该动的节点（例如段尾 `.sec-mount`）搬去搬来，祖先 removedNodes 也
 *      跟着响（同一次任务内搬回也照样丢 hover／重播过渡）；
 *   2. 再逐位用 `insertBefore` 把期望节点归位（已在位的节点不碰）；
 *   3. 收尾只清理意外的多余节点（正常在第 1 步已经清完）。
 */
export function syncChildren(container: HTMLElement, desired: readonly Node[]): void {
  const kids = container.childNodes
  let identical = kids.length === desired.length
  if (identical) {
    for (let i = 0; i < desired.length; i++) {
      if (kids[i] !== desired[i]) {
        identical = false
        break
      }
    }
  }
  if (identical) return
  const want = new Set<Node>(desired)
  for (const old of [...kids]) if (!want.has(old)) old.parentNode?.removeChild(old)
  for (let i = 0; i < desired.length; i++) {
    const at = container.childNodes[i] ?? null
    if (at !== desired[i]) container.insertBefore(desired[i], at)
  }
  while (container.childNodes.length > desired.length) container.lastChild?.remove()
}

/**
 * 按稳定 key 的节点池：key 在场期间同一个 key 永远返回同一个节点。
 *
 * `take` 只在 key 第一次出现时调用 `create`；之后调用方拿到的都是同一颗，
 * 往上写变化（改字／dataset／子节点对账）即可，**不要**因为「这一帧数据新」
 * 就另造一颗。`retain` 在每次对账后清掉已退场的 key（池只留此刻在场的那批，
 * 不随数据长尾积压）；退场后同一 key 再回来是一颗新节点——它在退场期间没有
 * 指针／焦点压在上面（压得住的 key 不会退场），重新淡入不构成闪烁。
 */
export class KeyedNodes<K extends string, V> {
  private readonly pool = new Map<K, V>()

  take(key: K, create: () => V): V {
    const hit = this.pool.get(key)
    if (hit) return hit
    const made = create()
    this.pool.set(key, made)
    return made
  }

  peek(key: K): V | undefined {
    return this.pool.get(key)
  }

  /** 只留 `live` 里的 key，其余退场（节点留在调用方手里摘，这里只管池的账） */
  retain(live: Iterable<K>, release?: (value: V) => void): void {
    const keep = live instanceof Set ? live : new Set(live)
    for (const [key, value] of this.pool) {
      if (keep.has(key)) continue
      release?.(value)
      this.pool.delete(key)
    }
  }

  get size(): number {
    return this.pool.size
  }
}
