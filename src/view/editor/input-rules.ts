/**
 * **输入规则的落点**：几个边界（空格／Enter／分割线的第三笔）各自问一句
 * 「这一行是不是一枚记号」，是就吃掉记号、把这一行换成对应的骨架。
 *
 * 判据（哪段字算记号）住在 `core/markdown/input-rule.ts`；这里只管判据之外的处境
 * 与一次写入：
 *
 *   1. **记号处境干净**——改骨架的记号（引述）要求整行只有记号；行样式记号要求
 *      光标前只有记号（记号前只有空白），记号后可有原文。有东西混在记号前不吃：
 *      用户打的可能是正文里的 `>`（在笔记里写 markdown 语法时就是这样），转它改的
 *      就不是「刚敲下的一个记号」了。子块不算「混在记号前」：它跟着这一行走，
 *      不拦行样式与改骨架记号（只有不收子块的分割线另挡）。
 *   2. **这一行换得了骨架**（`canConvertBlockType`；行样式另问 `styleBlockReason`）。
 *      页与标签也是普通骨架，只在露面上不同——放过去的话，在页的描述行里打 `>`
 *      会把**那个页**换成引述。判据与块菜单「转为 ▸ / 行样式」共用一份：
 *      菜单里转不了的东西，打字也变不了；菜单里转得了的（含带子块的标题/列表），
 *      打字不该多一道闸。
 *   3. **光标在行尾**（只约束 Enter 边界的围栏／分割线）。行中间按 Enter 是
 *      「在这里拆」，不是「把整行换成代码」；空格边界的行样式记号恰恰问光标前的子串，
 *      行首敲记号时光标不在行尾。
 *
 * ⚠️ 两个记号的动作**不复用** `applyBlockType`（装配层）与 `insertQuoteAfter`（插入协作对象）：
 *    那两处搬的是「作者写下的正文」，而这里被吃掉的记号本身就是要丢弃的东西
 *    （`>` 不该变成引述首行里的一个 `>`）。形状看起来像，语义不同，别合成一支。
 */
import {
  CODE_TYPE,
  DEFAULT_BLOCK_TYPE,
  DIVIDER_TYPE,
  LANG_PROP,
  QUOTE_TYPE,
  START_PROP,
  applyDefaultStyle,
  blockTypeOf,
  canConvertBlockType,
  dividerMarkerOf,
  fenceMarkerOf,
  immediateDividerMarkerOf,
  insertSiteOf,
  hasLiveChildren,
  presentedHeadingLevelAt,
  headingMarkerOf,
  listMarkerOf,
  locate,
  mkBlock,
  normalizeStoredLang,
  quoteMarkerOf,
  setBlockStyle,
  setBlockType,
  styleBlockReason,
  styleOf,
  unfoldBlock,
  writeBlockContent,
  type Block,
} from '../../core/index.ts'
import { plainLen, plainText, spliceRuns } from '../../core/model/runs.ts'
import { openCodeEdit } from './code-body.ts'
import type { BlockEditor } from './editor.ts'

/**
 * **这一行还能不能吃记号**，拿到的就是这一行的**真块**（后续写入要用同一个对象来源）。
 *
 * 判据与块菜单同一条：普通正文骨架、换得了类型（`canConvertBlockType`）。
 * **不拦子块/身体**：子块跟着这一行走（行样式与引述/代码块都有子块位）；
 * 只有不收子块的分割线在 `convertToDivider` 里另挡。以前这里一刀切
 * 「有子块不吃」，于是带子块的标题/列表块敲 `# `、`1. ` 全被静默忽略。
 *
 * 用 `locate(doc)` 而不是 `store.find`：装载进来的子树未必在 store 的索引里，
 * 只认 store 会让那些块上的输入规则**静默不生效**（与 `commitEdit` 同一条教训）。
 */
function markerHostOf(ed: BlockEditor, id: string): Block | null {
  const b = locate(ed.doc, id)?.block ?? ed.store.find(id)
  if (!b) return null
  if (blockTypeOf(b) !== DEFAULT_BLOCK_TYPE) return null
  if (!canConvertBlockType(b)) return null
  return b
}

/**
 * 空格边界：这一行恰好是一枚引述记号 ⇒ 吃掉它、换成引述容器，光标进首行。
 *
 * 为什么边界是**空格**：`> ` 之后写什么都还是这条引述，语法在空格处就完整了。
 * 等到 Enter 再转就晚了——那时正文里已经有话了，按「整行只有记号」的判据就不该转。
 *
 * @returns 接管了才 `true`（调用方要吃掉这一笔空格输入）
 */
export function tryQuoteMarker(ed: BlockEditor): boolean {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
  const b = markerHostOf(ed, s.aBlock)
  if (!b) return false
  if (!quoteMarkerOf(plainText(b.content))) return false
  if (s.aOff !== plainLen(b.content)) return false
  ed.beginUndoEntry()
  const line = mkBlock('')
  const ok = ed.write((tx) => {
    tx.patch(b.id, (x) => {
      writeBlockContent(x, [])
      setBlockType(x, QUOTE_TYPE)
    })
    // 引述是行容器：抬头只画徽章，正文住首个子块 ⇒ 和 `insertQuoteAfter` 同一个形状
    tx.insert(line, b.id, 0)
    return true
  })
  if (!ok) {
    ed.abortUndoEntry()
    return false
  }
  unfoldBlock(ed.doc, b.id)
  ed.structTail({ id: line.id, off: 0 })
  return true
}

/**
 * 空格边界：行首的 `# `～`###### `／`1. `／`1) `／`- `／`* `／`+ ` ⇒ 把这一行换成对应的行样式。
 *
 * 问的是**光标前的子串**，不是整行：已有文字的行里，光标挪到行首敲记号 + 空格，
 * 记号前的子串恰好是记号（那之前只有空白）就转，记号后的原文原样留下（粘贴路径
 * 的前缀列表认同一件事，打字不认就是两套口径）。整行只有记号是其退化情形，
 * 同一条 splice 路径：删掉 `[0, aOff)`、光标落到原文起点。行中间敲记号时
 * 子串里必然混着正文，不转。
 *
 * 与引述记号同闸（可换骨架、行样式可设），但**不改骨架**：`#` 只表示
 * 「这一行是标题」，级别由位置派生；井号数与派生级别不一致时只提示一次，
 * 不落级别。列表记号把段落或标题转回列表。子块不拦（标题/列表都有子块位），
 * 只有转 `p` 才受叶子闸约束——那是 `styleBlockReason` 的事。
 *
 * ⚠️ `#` 本身会弹标签浮层：记号被吃掉后显式收一次触发词（`emitTrigger`）。
 *    读码保证「触发词在此结束」；真机上浮层是否在空格落下这一拍收起，是本轮手测项。
 */
export function tryStyleMarker(ed: BlockEditor): boolean {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
  const b = markerHostOf(ed, s.aBlock)
  if (!b) return false
  const before = plainText(b.content).slice(0, s.aOff)
  const heading = headingMarkerOf(before)
  const found = heading ? null : listMarkerOf(before)
  const style = heading ? 'h' : found?.style
  if (!style) return false
  // 与命令面 / 行样式菜单共用同一份准入：子块能留在标题/列表上，不能转成叶子 p
  if (styleBlockReason(b, style) !== null) return false
  const rest = spliceRuns(b.content, 0, s.aOff, '')
  /**
   * 提示要用**转换之后**的呈现级别；祖先样式与这一行自己的样式无关，转换前算就准。
   * 正文最高从 H2 起（聚焦根自己成为标题时才是 H1），根有没有标题不参与。
   */
  const presented = heading ? presentedHeadingLevelAt(ed.doc, b.id) : 0
  ed.beginUndoEntry()
  const ok = ed.write((tx) => {
    tx.patch(b.id, (x) => {
      writeBlockContent(x, rest)
      setBlockStyle(x, style)
      // 有序记号的起始数照写（全角/任意数字与粘贴同判据）：`_start` 只被段首项读，
      // 写在中间项上派生会忽略——这里只补「自己就是段首」的那一格，1 表示从头数
      if (found?.style === 'ol' && styleOf(x) === 'ol') {
        const props = { ...(x.props ?? {}) }
        if (found.start === 1) delete props[START_PROP]
        else props[START_PROP] = found.start
        if (Object.keys(props).length === 0) delete x.props
        else x.props = props
      }
    })
    return true
  })
  if (!ok) {
    ed.abortUndoEntry()
    return false
  }
  ed.structTail({ id: b.id, off: 0 })
  // `#` 的触发浮层：记号已吃掉 ⇒ 明确收一次；`-`／`1.` 没有浮层，同一条调用无害
  ed.triggers.emitTrigger(b.id)
  /**
   * **少打不提示**：位置是级别，`# ` 在正文里只是「这是标题」；只有井号数多于
   * 位置派生级别（例如正文顶层打 `### `）才说一句「级别由位置决定」。
   */
  if (heading && heading.hashes > presented) ed.events.styleNotice?.('heading-level-mismatch', presented)
  return true
}

/**
 * Enter 边界：这一行恰好是一段围栏开头 ⇒ 换成代码块，光标进 CM6 岛。
 *
 * 为什么边界是 **Enter**：` ``` ` 后面还能跟语言，空格之后照样能补 `js`，
 * 只有 Enter 才宣告「语言到此为止」。这与引述记号不同，是记号本身的语法长度不同。
 *
 * @param offset 光标在这一行里的位置——只有行尾才转（行中 Enter 是拆块）
 * @returns 接管了才 `true`（调用方不再拆块）
 */
export function tryFenceMarker(ed: BlockEditor, id: string, offset: number): boolean {
  const b = markerHostOf(ed, id)
  if (!b) return false
  const marker = fenceMarkerOf(plainText(b.content))
  if (!marker) return false
  if (offset !== plainLen(b.content)) return false
  ed.beginUndoEntry()
  const ok = ed.write((tx) => {
    tx.patch(b.id, (x) => {
      // 围栏那一行是记号，不是标题：清掉它，代码文档从空开始；语言落在 `_lang`
      writeBlockContent(x, [])
      setBlockType(x, CODE_TYPE)
      const lang = normalizeStoredLang(marker.lang)
      if (lang !== undefined) x.props = { ...(x.props ?? {}), [LANG_PROP]: lang }
    })
    return true
  })
  if (!ok) {
    ed.abortUndoEntry()
    return false
  }
  ed.structTail(null, [b.id])
  /**
   * 转完立刻进写态：Enter 在代码块语境里长着「换行」的脸，光标留在标题行上时
   * 用户再按一次 Enter 会拆出新块（那一行是标题，不是代码）。
   * 「就地进 / 留给挂载」的判据只在 `openCodeEdit` 里写一份（斜杠插入也走它）。
   */
  openCodeEdit(b.id, ed)
  return true
}

/**
 * 把这一行换成分割线、下面补一个空块接光标（Enter 兜底与逐字第三笔共用这一笔写入）。
 *
 * 打一枚分割线记号是「这里分隔一下」，不是「给这条线起名」⇒ 光标不该留在说明格里，
 * 所以落点要自己留：原行换成分割线、下面补一个空块接光标——与 `insertTypedAfter`
 * 的「有内容」那一支同形（两笔写入共用一笔撤销）。
 *
 * section 根没有兄弟位（`insertSiteOf` 只给首子位），而分割线不收子块 ⇒ 不转，
 * 返回 `false`——转过去光标就没有落点了。有子块的块也不转：分割线 `children:'none'`，
 * 收走会把子树藏进一条线后面（与行样式里 `p` 的叶子闸同一条道理）。
 */
function convertToDivider(ed: BlockEditor, b: Block): boolean {
  if (hasLiveChildren(b)) return false
  const loc = locate(ed.doc, b.id)
  if (!loc) return false
  const site = insertSiteOf(loc, { blank: false })
  if (!site || site.kind !== 'after') return false
  const empty = mkBlock('')
  applyDefaultStyle(empty, { op: 'insert', current: b, document: ed.presentation === 'document' })
  ed.beginUndoEntry()
  const ok = ed.write((tx) => {
    tx.patch(b.id, (x) => {
      writeBlockContent(x, [])
      setBlockType(x, DIVIDER_TYPE)
    })
    tx.insert(empty, site.parentId, site.index)
    return true
  })
  if (!ok) {
    ed.abortUndoEntry()
    return false
  }
  ed.structTail({ id: empty.id, off: 0 })
  return true
}

/**
 * Enter 兜底：这一行恰好是一枚分割线记号（≥3）⇒ 换成分割线，光标落到它下面的空行。
 *
 * 逐字打的路径上第三笔已被 `tryImmediateDividerMarker` 吃掉；走到这里的只剩
 * 整串一次到达的行（一次插入多字符、或更长的连写已在行里）。
 */
export function tryDividerMarker(ed: BlockEditor, id: string, offset: number): boolean {
  const b = markerHostOf(ed, id)
  if (!b) return false
  if (!dividerMarkerOf(plainText(b.content))) return false
  if (offset !== plainLen(b.content)) return false
  return convertToDivider(ed, b)
}

/**
 * 逐字第三笔：这一笔落下去整行恰好是三枚同种分割线字符 ⇒ 吃掉这一笔、
 * 把这一行换成分割线，光标落到它下面的空块（与 Enter 兜底同一笔写入）。
 *
 * 问的是**预期文本**（现有正文＋这一笔）：这一笔还没进模型，问模型里的
 * `--` 永远答不上。光标必须在行尾且选区折叠——行中间补第三笔不是在写记号。
 *
 * @param data 这一笔 `beforeinput` 的文本（调用方已过滤为单字符）
 * @returns 接管了才 `true`（调用方要吃掉这一笔输入）
 */
export function tryImmediateDividerMarker(ed: BlockEditor, data: string): boolean {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
  const b = markerHostOf(ed, s.aBlock)
  if (!b) return false
  if (s.aOff !== plainLen(b.content)) return false
  if (!immediateDividerMarkerOf(plainText(b.content) + data)) return false
  return convertToDivider(ed, b)
}
