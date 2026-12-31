import type { Block } from '../../core/index.ts'

/** 一个行身体实例：`root` 是它的 DOM（搬家时整棵挪走），`dispose` 是真拆 */
export interface RowBody {
  root: HTMLElement
  dispose(): void
  /**
   * **搬家之后按外面那一刻的真相重画内容**（可选）。
   *
   * 什么时候需要它：内容里有「不经过 store 修订号、但会变」的投影。典型是资产地址——
   * 它在库的索引就绪时才出现，而那一刻只重画行、不推进块修订号。实例搬家时内容还在
   * 旧答案上，行脸就停在「图片不可用」，等用户下一次交互才变真图。
   * ⇒ 判据：**内容是投影还是缓存**。投影（行脸那一档）给 `refresh`，缓存（查询结果／
   * 镜像那颗子树）不给——它们的值就该跨重画活下来。
   */
  refresh?(): void
}

/**
 * **行身体的实例缓存**：同一块的行身体要跨「行重画」活下来。
 *
 * 为什么需要：任何外来编辑（右槽敲字、命令层的属性写入…）都会让编辑器
 * `reloadFromStore` → `renderAll` —— 整屏行重建，而行身体（查询体）的容器是
 * 行 DOM 的一部分 ⇒ 裸挂载会在每次外来编辑时把 ViewHost 销毁重建：
 * 冻结成员被静默重算（违反「成员只在刷新/条件变时重算」）、stale 提示清零、
 * 滚动位置丢失，而且每次敲字都是一整轮重建。
 *
 * 判据与段尾宿主时代同一条：**实例属于块，DOM 容器随表面换** —— 装配层当年
 * 靠「搬家不重建」幸免；身体搬进里之后，同一条判据搬到这里。
 *
 * 生命周期：编辑器在换 DOM 前调返回的 disposer —— 那可能是「真卸载」，也可能是
 * 「马上就要重新挂上」的前半步（行重建就是后者：先 disposeAll，再同一任务里
 * 逐行重新 open）。区分办法只有时间：**延后一拍**（microtask）再拆；同一任务里
 * 重新 `open` 的会取消这次拆卸。真卸载（块离开屏幕／换库）没有下一次 open，
 * 下一拍就拆 —— 订阅与编辑器不会泄漏。
 *
 * 契约：**首挂的落容器由 `mount` 工厂负责**（它自己把 root 放进 `into`）；
 * 缓存只管**搬家**（重画时把 root 挪进新容器）。
 */
export interface RowBodyCache {
  /** 同屏可重复的读态槽提供 preview，已有真身时只展示入口。编辑器不传，永远接管真身。 */
  (block: Block, into: HTMLElement, preview?: () => HTMLElement): () => void
  /** 缓存的主人拆台时调：所有活实例全拆（同一任务里被重新 open 的不在此列） */
  dispose(): void
}

export function createRowBodyCache(
  mount: (block: Block, into: HTMLElement) => RowBody | undefined,
  /** 缓存键（默认＝块 id）：身体的「形状」会变时把形状编进键里（如露面的镜像 ⇄ 投影） */
  keyOf: (block: Block) => string = (b) => b.id,
): RowBodyCache {
  interface Slot {
    into: HTMLElement
    preview?: () => HTMLElement
  }
  interface Entry {
    body: RowBody
    owner?: Slot
    waiting?: Map<Slot, HTMLElement>
  }

  const live = new Map<string, Entry>()
  const park = (entry: Entry, slot: Slot) => {
    if (!slot.preview) return
    const link = slot.preview()
    slot.into.appendChild(link)
    entry.waiting ??= new Map()
    entry.waiting.set(slot, link)
  }
  const open = (block: Block, into: HTMLElement, preview?: () => HTMLElement) => {
    const key = keyOf(block)
    const slot = { into, preview }
    let e = live.get(key)
    if (!e) {
      const body = mount(block, into)
      if (!body) return () => {}
      e = { body, owner: slot }
      live.set(key, e)
    } else if (e.owner && preview && e.owner.into !== into) {
      park(e, slot)
    } else {
      // 编辑岛优先拿真身；旧卡也可能在另一个组里，不能把它搬空。
      if (e.owner && e.owner.into !== into) park(e, e.owner)
      e.owner = slot
      moveBody(e.body, into)
    }
    const entry = e
    return () => {
      if (entry.owner !== slot) {
        entry.waiting?.get(slot)?.remove()
        entry.waiting?.delete(slot)
        return
      }
      entry.owner = undefined
      // 同一轮可能卸下整屏。等读态重画和岛接管结束再决定，避免依次搬过所有即将消失的组。
      queueMicrotask(() => {
        if (entry.owner || live.get(key) !== entry) return
        const next = entry.waiting?.entries().next().value
        if (next) {
          const [target, link] = next
          entry.waiting?.delete(target)
          link.remove()
          entry.owner = target
          moveBody(entry.body, target.into)
          return
        }
        live.delete(key)
        entry.body.dispose()
      })
    }
  }
  return Object.assign(open, {
    dispose: () => {
      for (const entry of live.values()) {
        for (const link of entry.waiting?.values() ?? []) link.remove()
        entry.body.dispose()
      }
      live.clear()
    },
  })
}

function moveBody(body: RowBody, into: HTMLElement): void {
  // 搬家是「摘下来再挂上去」：原生 date/datetime-local 每填完一段就写一次值，
  // 而每次写都会重画这一行。不把焦点一起搬，用户打一个数就掉到 body。
  // 焦点连格位（文本输入的选区）一起还给原来的控件，再让投影按新真相补画。
  const doc = typeof document === 'undefined' ? undefined : document
  const active = doc?.activeElement ?? null
  const focused = doc && active instanceof HTMLElement && body.root.contains(active) ? active : null
  const textFocus =
    focused !== null &&
    (focused instanceof HTMLTextAreaElement ||
      (focused instanceof HTMLInputElement &&
        ['text', 'search', 'url', 'tel', 'password'].includes(focused.type)))
  const caret =
    focused !== null && textFocus && (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
      ? { start: focused.selectionStart, end: focused.selectionEnd }
      : null
  // 整棵搬（连同滚动位置／冻结结果／焦点子树），不重建
  into.appendChild(body.root)
  // 这一刻身体可能还挂在待换上的游离行里：focus() 对游离节点是空操作。
  // 等同一任务把新行挂进文档后再还焦点（dispose 的延后一拍同理）。
  if (focused) {
    queueMicrotask(() => {
      /**
       * 这一拍之间焦点可能已有新落点（结构动作：先重排行、再把光标放进新块）。
       * 只有焦点真的随搬家掉到 body 时才还，否则会把刚落好的光标抢回旧控件。
       */
      const now = doc?.activeElement ?? null
      const unclaimed = now === null || now === doc?.body || now === focused
      if (focused.isConnected && unclaimed) {
        focused.focus({ preventScroll: true })
        if (caret && (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)) {
          focused.setSelectionRange(caret.start, caret.end)
        }
      }
      body.refresh?.()
    })
  } else {
    body.refresh?.()
  }
}
