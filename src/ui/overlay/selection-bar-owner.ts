/**
 * 划选气泡的**所有权**。
 *
 * 气泡是全局单例（同一时刻只有一条），但开它的面不止一个：正文编辑器与阅读面
 * 各自拥有一段选区。没有所有权时，「选区变了，更新我的气泡」会变成「关掉所有
 * 气泡再开我的」——另一个面的气泡被一个与它无关的事件关掉，而且不报错。
 *
 * 契约：`claim` 换主人（新主人顶掉旧的，仍是同一时刻一条）；`release` 只在
 * 自己还是主人时返回真 —— 调用方据此决定要不要真的拆 DOM。传 `undefined`
 * 表示强制释放（「关掉所有浮层」这一类收口用）。
 */
export class SelectionBarOwner {
  private current: string | null = null

  claim(owner: string): void {
    this.current = owner
  }

  /** 这一次 release 该不该动手（并顺手清掉主人） */
  release(owner?: string): boolean {
    if (owner !== undefined && this.current !== owner) return false
    this.current = null
    return true
  }

  owner(): string | null {
    return this.current
  }
}
