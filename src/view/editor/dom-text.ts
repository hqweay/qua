/**
 * **DOM → 模型**：把 contenteditable 里看到的字，读回「run 序列 ＋ 偏移」。
 *
 * 这是从 `view.ts` 抽出来的纯函数层。判据：它**只依赖 DOM 与既有内容**，不持有编辑器状态，
 * 所以能单独测（这正是「状态层可脱离 DOM 断言」的反面 —— 它是「DOM 可脱离状态断言」）。
 *
 * ⚠️ 与 `block-dom.ts` 是一对：那边**模型 → DOM**，这边**DOM → 模型**。
 *   两条方向都必须认同一套契约：原子元素带 `data-atom-id`、占 **1 格**、
 *   `.left`（gutter）与标签 chip（`data-tag-id`）**永远不参与读数**。
 * ⚠️ 这条不变量是选区与光标能活下来的前提：读数与渲染对不上，偏移就会当场错位。
 */
import {
  MARK_KINDS,
  MARK_VALUE_KINDS,
  isColorMarkValue,
  isHexColor,
  normalizeRuns,
  textRuns,
  type ColorMarkValue,
  type Marks,
  type RefRun,
  type Run,
  type RunWithId,
} from '../../core/model/runs.ts'

/**
 * 一个包装元素身上带的格式（**渲染与读回共用 `mk-${kind}` 这份契约**，键表来自 core）。
 *
 * ⚠️ 值轴的值住在 `data-slot` 上（槽名或 hex）：class 名固定是 `mk-ink`／`mk-bg`，只读 class
 *    会把颜色**读回即丢**，且不报错（保存后重开颜色没了）。
 */
export function markOfEl(el: HTMLElement): Marks {
  const out: Record<string, true | ColorMarkValue> = {}
  for (const k of MARK_KINDS) {
    if (!el.classList.contains(`mk-${k}`)) continue
    if (MARK_VALUE_KINDS.includes(k)) {
      const slot = el.dataset.slot
      if (isColorMarkValue(slot)) out[k] = isHexColor(slot) ? slot.toLowerCase() : slot
    } else {
      out[k] = true
    }
  }
  return out as Marks
}

/**
 * 这个元素是不是**标签 chip**（`view/block-dom.ts` 的 `makeTagChipEl`）。
 *
 * 标签是块级归属，chip 只是把归属显示出来 —— 它不属于正文，所以：
 *   · 读数跳过它（否则每打一个标签，正文就凭空多出 `#名字` 几个字）；
 *   · 偏移计算跳过它（否则光标位置与模型偏移整体错位）；
 *   · 落光标跳过它（否则会落进一个 `contenteditable=false` 的子树里，一打字就丢）。
 * 三条必须一起做：任何一条漏掉，另外两条都会得到「看起来对、偶尔差一格」的结果。
 */
export function isTagChip(n: Node): boolean {
  return n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).dataset.tagId !== undefined
}

/**
 * 这个文本节点是不是**光标锚**的内容（`block-dom.ts` 的 `tx-caret-anchor`）。
 * 锚里住着一个零宽空格——它给行缘光标一个真文本盒（竖线才有文字度量可取），
 * 但对模型必须不存在。三条读路径一起扣（同 isTagChip 的纪律，缺一条就是
 * 「看起来对、偶尔差一格」）：`nodeLen`／`offsetIn` 扣长度与偏移，`readRuns` 剥字符。
 */
export function isCaretAnchorText(n: Node): boolean {
  return n.nodeType === Node.TEXT_NODE && (n.parentElement as HTMLElement | null)?.dataset?.caretAnchor === '1'
}

/** 锚文本的模型长度：扣掉锚自己那一个零宽空格（用户打进来的字照常算） */
function anchorModelLen(text: string): number {
  return Math.max(0, text.length - 1)
}

/** 锚文本内的 DOM 偏移 → 模型偏移：位置之前若含那个零宽空格则扣一格 */
function anchorModelOff(text: string, off: number): number {
  const i = text.indexOf('\u200B')
  return i >= 0 && i < off ? off - 1 : off
}

/** DOM 子树长度：文本节点＝字符数，原子元素＝1，标签 chip＝0，其余递归 */
export function nodeLen(n: Node): number {
  if (n.nodeType === Node.TEXT_NODE) {
    const v = n.textContent ?? ''
    return isCaretAnchorText(n) ? anchorModelLen(v) : v.length
  }
  if (n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).dataset.atomId) return 1
  if (isTagChip(n)) return 0
  let sum = 0
  for (const c of Array.from(n.childNodes)) sum += nodeLen(c)
  return sum
}

/** 某个 DOM 位置（node + offset）在 `.tx` 里等于第几个字符 */
export function offsetIn(root: HTMLElement, node: Node, off: number): number {
  /**
   * 选区端点常落在 `.tx` 外的行边界（`.blk` / `.blk-flow` / `.sec`）：
   * 包含本槽的祖先按「边界在槽前还是槽后」算；槽外节点按文档序分前后。
   * 停在槽外不能一律回落到 `nodeLen(root)`（`.blk` offset0 会被读成正文末尾）。
   */
  if (node !== root && !root.contains(node)) {
    let cur: Node = root
    while (cur.parentNode && cur.parentNode !== node) cur = cur.parentNode
    if (cur.parentNode === node) {
      const idx = Array.prototype.indexOf.call(node.childNodes, cur)
      return off <= idx ? 0 : nodeLen(root)
    }
    return node.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : nodeLen(root)
  }
  let count = 0
  const walk = (n: Node): boolean => {
    if (n === node) {
      if (n.nodeType === Node.TEXT_NODE) {
        count += isCaretAnchorText(n) ? anchorModelOff(n.textContent ?? '', off) : off
        return true
      }
      for (let i = 0; i < off; i++) count += nodeLen(n.childNodes[i]!)
      return true
    }
    if (n.nodeType === Node.TEXT_NODE) {
      count += nodeLen(n)
      return false
    }
    if (n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).dataset.atomId) {
      count += 1
      return false
    }
    if (isTagChip(n)) return false
    for (const c of Array.from(n.childNodes)) if (walk(c)) return true
    return false
  }
  walk(root)
  return count
}

/**
 * 把 `.tx` 读回**行内内容**（run 序列）。
 *
 * - 文本节点 ⇒ 文本段，格式来自祖先上的 `mk-*` 包装元素（映射语义）；
 * - 原子元素 ⇒ 按 `data-atom-id` 从**既有内容**里原样带回（id/目标/资产不重生——
 *   DOM 上只有显示名，模型数据得从模型拿）；
 * - **模型里没有这一格时按 `data-atom-kind` 还原**：DOM 上带着种类与地址（`data-asset-hash`），
 *   资产能整枚重建；别的种类只能造一枚悬空引用兜底（它们的载荷不在 DOM 上）。
 *   为什么不能一律造引用：一张图会静默变成「指向不存在页面的引用」，
 *   而用户看到的还是那张图 —— 分歧要等下一次重渲染才显形。
 * - `.left`（gutter）与标签 chip 不参与读数（它们不在正文里）。
 *
 * 产出经归一化：相邻同形文本段合并 ⇒ 同一屏内容只有一种模型形状，
 * 「碰过但没改」能被 `sameRuns` 识别出来（不发空转的写）。
 */
export function readRuns(tx: HTMLElement, prev: readonly Run[]): Run[] {
  const segs: (
    | { text: string; marks: Marks; cloze?: string }
    | { atomId: string; label: string; kind?: string; hash?: string }
  )[] = []
  const byId = new Map<string, RunWithId>()
  for (const r of prev) if (r.t !== 'text') byId.set(r.id, r)

  const walk = (n: Node, marks: Marks, cloze?: string): void => {
    if (isTagChip(n)) return
    if (n.nodeType === Node.TEXT_NODE) {
      let v = n.textContent ?? ''
      // 锚里那一个零宽空格是光标的站位件，不进模型；打进锚里的字照常读回
      if (isCaretAnchorText(n)) v = v.replace('\u200B', '')
      if (v !== '') segs.push({ text: v, marks: { ...marks }, ...(cloze !== undefined ? { cloze } : {}) })
      return
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return
    const el = n as HTMLElement
    if (el.classList.contains('left')) return
    if (el.dataset.atomId) {
      segs.push({
        atomId: el.dataset.atomId,
        label: el.dataset.refLabel ?? el.textContent?.trim() ?? '',
        ...(el.dataset.atomKind ? { kind: el.dataset.atomKind } : {}),
        ...(el.dataset.assetHash ? { hash: el.dataset.assetHash } : {}),
      })
      return
    }
    const next: Marks = { ...marks, ...markOfEl(el) }
    for (const c of Array.from(el.childNodes)) walk(c, next, el.dataset.cloze ?? cloze)
  }
  for (const c of Array.from(tx.childNodes)) walk(c, {})

  const out: Run[] = []
  for (const seg of segs) {
    if ('atomId' in seg) {
      const known = byId.get(seg.atomId)
      if (known) out.push(known)
      else if (seg.kind === 'asset' && seg.hash) {
        // 资产能整枚还原：种类与地址都在 DOM 上，缺的只有快照名（DOM 上有 `data-ref-label`）
        out.push({ id: seg.atomId, t: 'asset', asset: seg.hash, ...(seg.label ? { label: seg.label } : {}) })
      } else {
        // 其余种类还原不出载荷（目标 id / url 不在 DOM 上）⇒ 悬空引用，可恢复、不静默吞格
        const run: RefRun = { id: seg.atomId, t: 'ref', ...(seg.label ? { label: seg.label } : {}) }
        out.push(run)
      }
      continue
    }
    if (seg.text === '') continue
    out.push(...textRuns(seg.text, seg.marks, seg.cloze))
  }
  return normalizeRuns(out)
}

/**
 * 正文末尾在 `.tx` 里的**子节点下标**：第一个「不占正文的东西」的位置（没有就是末尾）。
 *
 * 为什么需要它：模型偏移走到正文末尾时，DOM 里紧跟其后的还有那些**无位点**的元素
 * （标签 chip）。直接落到 `childNodes.length` 会把光标放到它们**之后**，
 * 下次打字就排在它们后面 —— 模型里那仍是正文末尾，显示上却跑到了标签后面。
 * 落在它们之前才是同一个位置。
 *
 * ⚠️ 判据是「无位点」，不是枚举类名：将来再有第二种「住在正文槽里却不占正文」的东西，
 *    漏了它就会得到一个「看起来对、偶尔差一格」的落点（同 `nodeLen` 的口径）。
 */
export function textEndOff(tx: HTMLElement): number {
  const children = Array.from(tx.childNodes)
  const i = children.findIndex((n) => isTagChip(n))
  return i < 0 ? children.length : i
}

/** 某个 DOM 节点属于哪个块（向上找到带 `data-block-id` 的祖先）*/export function blockIdOf(node: Node | null, stopAt: HTMLElement): string | null {
  let n: Node | null = node
  while (n && n !== stopAt) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      const id = (n as HTMLElement).dataset.blockId
      if (id) return id
    }
    n = n.parentNode
  }
  return null
}
