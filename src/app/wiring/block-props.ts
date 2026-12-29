/**
 * **块的角色与属性写入**：一次「改块自己的属性」＝写模型＋重画这一行（`writeProps`）、
 * 行重画（`repaintBlock`）、显示名（`blockName`）、页/标签四件（加列表／设色／设脸／摘列表）、
 * 类型写入，以及块下属性行的「这一块怎么排」三态（`propsLineModeOf`／`openPropsLineMenu`）。
 *
 * 为什么「写」与「重画」必须同住：属性里有一族是**外观的输入**（`_aliases`/`_lists`/`_type`/
 * gutter 标记），而 `tx` 的发起者收不到自己的通知——只写不重画，屏幕就停在旧样子。
 *
 * `scheduleDrawer` 由装配层注入（面板晚于本片装配，闭包现取）；
 * `getEd`/`getMainEd`/三个 app 委托同为闭包——运行期才会调。
 */
import {
  ASSET_ALIGN_PROP,
  ASSET_PROP,
  ASSET_TYPE,
  ASSET_W_PROP,
  MIN_ASSET_WIDTH,
  assetAlignOf,
  assetOnlyHashOf,
  assetWidthOf,
  type AssetAlign,
  type AssetRun,
  CALLOUT_PROP,
  mkBlock,
  descendants,
  DEFAULT_CALLOUT,
  QUOTE_TYPE,
  blockLabel,
  blockTypeOf,
  canBecomeMathBlock,
  canConvertBlockType,
  convertBlockToMath,
  CODE_TYPE,
  CODE_TEXT_PROP,
  MATH_TYPE,
  MATH_TEXT_PROP,
  mathBodyOf,
  mathRunOf,
  codeTextOf,
  assetOf,
  remoteUrlOf,
  uuidv7Hex,
  untitledAliasOf,
  claimAlias,
  declaredFieldIds,
  REFS_SETTLED_SOURCE,
  rollupDefIdsOf,
  rollupHostIdsOf,
  showsRollup,
  DISPLAY_PROP,
  findInForest,
  hasList,
  ICON_PROP,
  LANG_PROP,
  isColorValue,
  primaryAliasOf,
  prop,
  setBlockType,
  writeBlockContent,
  tagMemberIds,
  COLOR_PROP,
  DYE_PROP,
  FILL_PROP,
  canSetBlockStyle,
  type ColorSlot,
  dyeConfigOf,
  applyCoverPatch,
  applyAssetCover,
  isDyeScope,
  nextTransparentRef,
  walkForest,
  addAlias,
  addList,
  removeList,
  plainText,
  textRuns,
  type Block,
  type DyeConfig,
  type DyePatch,
  type CoverPatch,
  type Sel,
} from '../../core/index.ts'
import { structuralOf } from '../../core/kb/changes.ts'
import { isLibraryDoc } from '../../core/library/library.ts'
import { takenWhere } from '../../app/commands-impl.ts'
import { t } from '../../core/infra/msg.ts'
import type { KernelUndo } from '../../core/kernel/protocol.ts'
import type { App, BlockTarget } from '../../core/infra/ports.ts'
import { Layers, MENU_WIDTHS, type Row } from '../../ui/overlay/layers.ts'
import type { BlockStore } from '../../core/model/store.ts'
import { repaintBlockInLiveEditors } from '../../view/editor/editor.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Prefs, Workspace } from '../../core/infra/workspace.ts'
import type { Tx as KbTx, Op, Change } from '../../core/kb/types.ts'
import type { UndoCapture } from '../../core/kb/scoped.ts'
export interface BlockPropsDeps {
  ws: Workspace
  blocks: BlockStore
  kb: MemoryKb
  kbGet: (id: string) => Block | undefined
  /** 命令层事务入口（持久化片的那个：带撤销捕获与变更清单；直接传值） */
  txRun: <R>(
    fn: (tx: KbTx) => R,
    source?: unknown,
    opts?: { capture?: (undo: UndoCapture) => void; undo?: KernelUndo },
  ) => { ops: Op[]; changes: Change[]; result: R; undo: UndoCapture }
  /** 内核模式：撤销条目由宿主账本记，本地不再收捕获 */
  remoteUndo?: boolean
  scheduleSave: () => void
  scheduleBadge: () => void
  /** 属性面板的重画排队（面板晚于本片装配 ⇒ 装配层给闭包） */
  scheduleDrawer: () => void
  openMenu: Layers['openMenu']
  prefs: () => Prefs
  getEd: () => BlockEditor
  getMainEd: () => BlockEditor
  toast: App['toast']
  openBlockConfig: App['openBlockConfig']
  setPropsLineMode: App['setPropsLineMode']
  /** 短 id（uuidv7 尾段）：装配层唯一一份，显示兜底共用 */
  shortId: (id: string) => string
}

export function setupBlockProps(deps: BlockPropsDeps) {
  const { ws, blocks, kb, kbGet, txRun, scheduleSave, scheduleBadge, scheduleDrawer, openMenu, prefs, getEd, getMainEd, toast, openBlockConfig, setPropsLineMode, shortId } = deps

/* ------------------------------------------------------------ 属性写入 / 摘标签提示 */

/**
 * 一次「改块自己的属性」，**连带重画这一行**。
 *
 * 为什么重画是它的一部分，而不是调用方各自记得：这块的属性里有一族是**外观的输入** ——
 * `_aliases` / `_lists`（别名头与身份图标）、`_type`（类型外观）、
 * 以及 gutter 标记（待办方框、标签身份）所用的那些 prop。写完之后那一行的 DOM
 * 就已经过期了，而 `mainEd` 是 `tx` 的发起者、**收不到自己的通知**
 * （`store.touch(source)` 不回调发起者）—— 所以「写模型」与「重画这一行」
 * 必须同时发生，否则屏幕上留着一个旧样子，直到别的动作把那一行重画。
 *
 * ⚠️ 早先这里只有写、重画靠调用方各自补：`writeBlockProps` 补了，
 *    而属性命令那条路径（面板「添加块属性」）没补 —— 于是给块挂上「任务状态」之后，
 *    模型里已经有了、右侧卡里也有了，**块左边的待办方框却不出现**。
 *    加属性看似「只是一条数据的改动」，但它同时是这一行外观的输入。
 */
function writeProps(blockId: string, mutate: () => void): void {
  const sel = getEd().sel
  const r = txRun((tx) => tx.patch(blockId, mutate), getMainEd(), { undo: undoFor(sel) })
  recordBlockUndo(r.undo, sel)
  // 行自己：别名头 / 身份图标 / 类型外观 / gutter 标记都在这一行的 DOM 里
  repaintBlock(blockId)
  // 汇总是**子块状态的函数**：这一块改了，画着它的行（祖先 / 沿引用的宿主）都过期了
  repaintRollupDependents([blockId])
  // 块下行与抽屉：属性行与「来源」都变了
  scheduleDrawer()
  scheduleSave()
  scheduleBadge()
}

function undoFor(sel: Sel | null): KernelUndo | undefined {
  if (!deps.remoteUndo) return undefined
  const grouped = getEd().groupedRemoteAction()
  if (grouped) return { mode: 'action', action: grouped }
  return { mode: 'entry', kind: 'other', ...(sel ? { sel } : {}) }
}

function recordBlockUndo(u: UndoCapture, sel: Sel | null): void {
  if (deps.remoteUndo) return
  if (!getEd().absorbGroupedCapture(u)) blocks.record(u, sel, 'other', Date.now())
}

/** 单块与多选是同一件事的两种规模：目标统一归一成去重的非空 id 列表 */
const targetIdsOf = (target: BlockTarget): string[] =>
  typeof target === 'string' ? (target === '' ? [] : [target]) : [...new Set(target.filter((id) => id !== ''))]

/**
 * **一批块的写：一笔事务、一步撤销、一次收尾**。
 *
 * 单块操作也走它（列表长度为 1）：`writeProps` 是历史给单块留下的形状，而类型转换／
 * 样式这些会出现在多选菜单里的动作必须把整批放进同一笔，不然一次多选会拆成 N 步撤销。
 * `edit` 只在真要改这一块时才调 `tx.patch`／`tx.insert`，返回 false 的块既不产 op 也不重画。
 */
function commitBlockEdits(ids: readonly string[], edit: (tx: KbTx, b: Block) => boolean): string[] {
  const unique = [...new Set(ids)].filter((id) => id !== '')
  if (unique.length === 0) return []
  const sel = getEd().sel
  const changed: string[] = []
  const r = txRun((tx) => {
    for (const id of unique) {
      const b = findInForest(ws.blocks, id)
      if (!b) continue
      if (edit(tx, b)) changed.push(id)
    }
  }, getMainEd(), { undo: undoFor(sel) })
  if (changed.length === 0) return []
  recordBlockUndo(r.undo, sel)
  // 多了、少了、挪了行（转成引述会插出正文那一行）：只换这几行，新行永远挂不上
  if (structuralOf(r.ops)) getMainEd().reloadFromStore(true, undefined, true)
  else for (const id of changed) repaintBlock(id)
  repaintRollupDependents(changed)
  scheduleDrawer()
  scheduleSave()
  scheduleBadge()
  return changed
}

/**
 * **汇总的失效范围**（写侧与装载唤醒共用的唯一入口）：一次改动／装载会影响哪些画着汇总的行。
 *
 * 「影响谁」是纯判据（`rollupHostIdsOf`，core；祖先链＋门链、去重后清单），这里只管按清单重画。
 * 只重画**真有汇总行**的块：无条件沿链重画会连没关系的行一起换 DOM，正在输入的地方会丢焦点。
 */
function repaintRollupDependents(ids: readonly string[]): void {
  const hosts = rollupHostIdsOf(ids, {
    get: kbGet,
    parentOf: (id) => kb.parentOf(id),
    propDefs: () => kb.propDefs(),
  })
  for (const hostId of hosts) repaintBlock(hostId)
}

/**
 * 重画一个块所在的行（当前活动编辑器里的；不在视图里的块是 no-op）。
 *
 * ⚠️ 别名头、标签 chip、显示模式都在这行自己的 DOM 里 —— 少了这一步，
 *    改完要等下一次整页重渲染才看得见（用户读到的是「点了没反应」）。
 * 调用方：`writeProps`（每次写属性之后）与命令层的事务收尾（`PageDeps.run`／`PropsDeps.run`）。
 */
function repaintBlock(blockId: string): void {
  repaintBlockInLiveEditors(blockId)
  // 引用它的行由 store 事务出口的 labelSources 直接刷新（不再在这里重复扫入向表）
}

/**
 * 名称保留的理由（供日后 grep 到这里的调用方）：**不再有**「只写、不重画」的变体。
 *
 * 曾经有两个名字：`writeProps`（只写）与 `writeBlockProps`（写 ＋ 重画）。
 * 两次名字并存，第一次就选错了 —— 属性命令那条路径注入的是前者，
 * 于是「加属性」不刷新那一行。现在只有一个名字，且它**必然重画**：
 * 「改这一块的属性」与「这一行的样子变了」是同一件事的两面。
 */

/** 显示名：呈现摘要（日记日期 > 主名 > 逐 run 可读），兜底只有「无标题」（core 里唯一一份） */
function blockName(b: Block): string {
  return blockLabel(b, kbGet)
}

/**
 * 把一个块加进某个列表（页 / 标签）。
 *
 * 判据：列表是**露面**，不是「在两种东西之间转换」——所以这里只 append，
 * 不抹任何数据。页与标签可兼位：同一个块可以既是页、又能被 `#` 指向。
 *
 * ⚠️ **不变量：在列表里 ⇒ 至少有一个名字。** 加列表前没有地址时必须先补一个：
 *    · 正文非空 ⇒ 用它当主名（正文此刻还是用户写下的描述，语义上就是他想叫的名字）；
 *    · 正文为空 ⇒ 页生成类型感知的未命名地址（`untitledAliasOf`）；标签拒绝（没有名字的标签没有身份）。
 * ⚠️ **补名字就是占地址**，所以先查重：页与标签共用同一个地址空间，
 *    两个块共用一个地址 ⇒ 永远只能找到一个，另一个再也引用不到。
 *    撞车时**拒绝，一个字节都不写**——与改名同一套口径，只是入口不同。
 */
function addBlockRole(target: BlockTarget, role: 'page' | 'tag'): boolean {
  const ids = targetIdsOf(target)
  if (ids.length === 0) return false
  const added: { name: string }[] = []
  let needNameId: string | null = null
  let conflict: { name: string; where: string } | null = null
  commitBlockEdits(ids, (tx, b) => {
    // 资料库的东西不进大纲的页／标签清单
    if (hasList(b, role) || isLibraryDoc(b)) return false
    let name = primaryAliasOf(b).trim()
    if (name === '') {
      const text = plainText(b.content).trim()
      if (text !== '') {
        name = text
      } else if (role === 'tag') {
        // 标签的价值就是名字（`#未命名-abc` 没有意义），但拒绝不该是死路：
        // 起名是下一步，所以直接把别名编辑器打开、把光标放进输入框。
        needNameId ??= b.id
        return false
      } else {
        name = untitledAliasOf(b)
      }
      // 逐块检查时前一块已在本事务里写入别名 ⇒ 同名冲突在批内也被看见
      const claim = claimAlias(ws.blocks, b, name, true)
      if (!claim.ok) {
        conflict ??= { name, where: takenWhere(claim.conflict) }
        return false
      }
    }
    tx.patch(b.id, (x) => {
      if (primaryAliasOf(x).trim() === '') addAlias(x, name)
      addList(x, role)
      // 第一次获得身份 ⇒ 行头默认显示名字；用户显式设过的显示模式不动
      if (prop(x, DISPLAY_PROP) === undefined) x.props = { ...(x.props ?? {}), [DISPLAY_PROP]: 'alias' }
    })
    added.push({ name })
    return true
  })
  if (needNameId) {
    toast(t('ui.toast.roleNeedName'), 'warn')
    openBlockConfig(needNameId, { autofocus: true })
  }
  if (conflict) toast(t('ui.toast.nameTaken', conflict), 'warn')
  if (added.length === 0) return false
  if (ids.length === 1 && added.length === 1 && !needNameId && !conflict) {
    toast(t(role === 'page' ? 'ui.toast.pageRoleAdded' : 'ui.toast.tagRoleAdded', { name: added[0]!.name }))
  } else {
    toast(
      t(role === 'page' ? 'ui.toast.pageRoleAddedMany' : 'ui.toast.tagRoleAddedMany', { n: added.length }),
    )
  }
  return true
}

/**
 * **设身份色**（`_color`，色板封闭集）：空串/`null` ＝ 摘色——「无颜色」是合法态，
 * 摘色回落中性，不是错误。色板外的值不写（值域由判据登记表把守）。
 */
function setBlockColor(target: BlockTarget, color: string | null): boolean {
  const ids = targetIdsOf(target)
  const value = color?.trim() ?? ''
  if (value !== '' && !isColorValue(value)) return false
  const prev = new Map<string, DyeConfig>()
  const changed = commitBlockEdits(ids, (tx, b) => {
    prev.set(b.id, dyeConfigOf(b))
    tx.patch(b.id, (x) => {
      const props = { ...(x.props ?? {}) }
      if (value === '') {
        delete props[COLOR_PROP]
        // 无色 ⇒ 染色范围一起清掉，不留半截状态（与选择器「无色行消失」同一口径）
        delete props[DYE_PROP]
      } else props[COLOR_PROP] = value
      // 属性袋不留空壳（与摘标签同一口径）
      if (Object.keys(props).length === 0) delete x.props
      else x.props = props
    })
    return true
  })
  if (changed.length === 0) return false
  for (const id of changed) {
    const b = findInForest(ws.blocks, id)
    if (!b) continue
    repaintDyeDependents(id, prev.get(id) ?? {}, value === '' ? {} : dyeConfigOf(b))
  }
  return true
}

/**
 * **正文染色/颜色的受影响范围**：本块及其子树（旧或新开了 tree 才需要）、
 * 标签成员及其子树（成员的面与正文都读标签）、以及沿传递型引用的窗看进来的子块
 * （目标在受影响上下文里时，它的子块按有效上下文取色）。低频配置写，O(库规模) 扫一遍
 * 可接受；整库重画不做（大库会闪）。
 */
function repaintDyeDependents(sourceId: string, prev: DyeConfig, next: DyeConfig): void {
  const b = findInForest(ws.blocks, sourceId)
  if (!b) return
  const byId = new Map<string, Block>()
  walkForest(ws.blocks, (node) => {
    byId.set(node.id, node)
  })
  const hadTree = prev.self === 'tree' || prev.member === 'tree' || next.self === 'tree' || next.member === 'tree'
  const affected = new Set<string>([sourceId])
  const context = new Set<string>()
  const queue: Block[] = []
  const cover = (node: Block): void => {
    if (context.has(node.id)) return
    context.add(node.id)
    affected.add(node.id)
    queue.push(node)
    for (const d of descendants(node)) {
      if (context.has(d.id)) continue
      context.add(d.id)
      affected.add(d.id)
      queue.push(d)
    }
  }
  if (hadTree) cover(b)
  // 标签成员：面、chip 与正文染色都读这枚标签；开了成员子树时成员后代一起算
  if (hasList(b, 'tag')) {
    for (const mid of tagMemberIds(sourceId, ws.blocks)) {
      const m = byId.get(mid)
      if (!m) continue
      affected.add(m.id)
      if (hadTree) {
        for (const d of descendants(m)) affected.add(d.id)
        cover(m)
      }
    }
  }
  if (hadTree) {
    // 传递型引用窗：目标在受影响上下文里 ⇒ 窗下子块也受影响（含多跳）
    const refLookup = { get: (id: string) => byId.get(id) }
    const refsByTarget = new Map<string, Block[]>()
    for (const node of byId.values()) {
      const seen = new Set<string>()
      let cur: Block = node
      for (;;) {
        const t = nextTransparentRef(cur, refLookup, { seen })
        if (!t) break
        seen.add(t.id)
        const list = refsByTarget.get(t.id)
        if (list) list.push(node)
        else refsByTarget.set(t.id, [node])
        cur = t
      }
    }
    let i = 0
    while (i < queue.length) {
      const node = queue[i++]!
      const refs = refsByTarget.get(node.id)
      if (!refs) continue
      for (const ref of refs) {
        for (const child of ref.children) {
          if (child.props?._deletedAt !== undefined && child.props._deletedAt !== null) continue
          cover(child)
        }
      }
    }
  }
  for (const id of affected) {
    if (id === sourceId) continue
    repaintBlock(id)
  }
}

/**
 * **设正文染色范围**：patch 每项 `undefined` ＝ 不动、`null` ＝ 关（删键）、`line|tree` ＝ 开。
 * 不要求当前是标签：关系只在被当标签用时生效，提前配置不丢（块以后可成为标签）。
 * 没真的改动 ⇒ 不产事务（与 set-color 的幂等摘色同口径）。
 */
function setBlockDye(target: BlockTarget, patch: DyePatch): boolean {
  const ids = targetIdsOf(target)
  if (patch.self !== undefined && patch.self !== null && !isDyeScope(patch.self)) return false
  if (patch.member !== undefined && patch.member !== null && !isDyeScope(patch.member)) return false
  const prevs = new Map<string, { prev: DyeConfig; next: DyeConfig }>()
  const changed = commitBlockEdits(ids, (tx, b) => {
    const prev = dyeConfigOf(b)
    const next: DyeConfig = { ...prev }
    for (const key of ['self', 'member'] as const) {
      const v = patch[key]
      if (v === undefined) continue
      if (v === null) delete next[key]
      else next[key] = v
    }
    if (next.self === prev.self && next.member === prev.member) return false
    prevs.set(b.id, { prev, next })
    tx.patch(b.id, (x) => {
      const props = { ...(x.props ?? {}) }
      if (next.self === undefined && next.member === undefined) delete props[DYE_PROP]
      else {
        props[DYE_PROP] = {
          ...(next.self !== undefined ? { self: next.self } : {}),
          ...(next.member !== undefined ? { member: next.member } : {}),
        }
      }
      if (Object.keys(props).length === 0) delete x.props
      else x.props = props
    })
    return true
  })
  if (changed.length === 0) return false
  for (const id of changed) {
    const p = prevs.get(id)
    if (p) repaintDyeDependents(id, p.prev, p.next)
  }
  return true
}

/**
 * **设块封面**（`_cover`）：来源属性切换／清除与高度、垂直位置的固化都走这一口。
 * 用一份 props 浅拷探一次「有没有真变」——没变不产事务、不占撤销；真变则走
 * `commitBlockEdits` 的同一笔写（重画、落盘排期、抽屉刷新都在那条路上）。
 */
function setBlockCover(target: BlockTarget, patch: CoverPatch): boolean {
  const ids = targetIdsOf(target)
  return (
    commitBlockEdits(ids, (tx, b) => {
      const probe: Block = { ...b, ...(b.props ? { props: { ...b.props } } : {}) }
      if (!applyCoverPatch(probe, patch)) return false
      tx.patch(b.id, (x) => {
        applyCoverPatch(x, patch)
      })
      return true
    }).length > 0
  )
}

/** 将已选中的图片设为封面：多值属性首图重排与来源钉选在一笔撤销内提交。 */
function setAssetCover(blockId: string, propId: string, ref: string): boolean {
  if (!propId || !ref) return false
  return commitBlockEdits([blockId], (tx, b) => {
    const probe: Block = { ...b, ...(b.props ? { props: { ...b.props } } : {}) }
    if (!applyAssetCover(probe, propId, ref)) return false
    tx.patch(b.id, (x) => {
      applyAssetCover(x, propId, ref)
    })
    return true
  }).length > 0
}

/** 设脸（`_icon`）：空串/`null` ＝ 摘（回落角色默认）；值域宽松（lucide 名或字面文本） */
function setBlockIcon(target: BlockTarget, icon: string | null): boolean {
  const ids = targetIdsOf(target)
  const value = icon?.trim() ?? ''
  return (
    commitBlockEdits(ids, (tx, b) => {
      tx.patch(b.id, (x) => {
        const props = { ...(x.props ?? {}) }
        if (value === '') delete props[ICON_PROP]
        else props[ICON_PROP] = value
        if (Object.keys(props).length === 0) delete x.props
        else x.props = props
      })
      return true
    }).length > 0
  )
}

/** 整块底色：几块一起改算一步撤销；本来就是这个颜色的不产生改动 */
function setBlockFill(target: BlockTarget, fill: ColorSlot | null): boolean {
  return (
    commitBlockEdits(targetIdsOf(target), (tx, b) => {
      if ((fill !== null && !canSetBlockStyle(b)) || (b.props?.[FILL_PROP] ?? null) === fill) return false
      if (fill === null) tx.clearProp(b.id, FILL_PROP)
      else tx.setProp(b.id, FILL_PROP, fill)
      return true
    }).length > 0
  )
}

/**
 * 设引述类型（`_callout`）：缺省类型＝摘键，盘上不留「引述」这个说了等于没说的值。
 * 值域是类型表的记录 id（开放）；「存在且未删」的闸在命令层，这里只写。
 * 与设脸同一条写路径（属性写＋重画这一行），徽章当场跟着变。
 */
function setCalloutVariant(target: BlockTarget, variant: string): boolean {
  const ids = targetIdsOf(target)
  const changed = commitBlockEdits(ids, (tx, b) => {
    if (blockTypeOf(b) !== QUOTE_TYPE) return false
    // 与盘上的值比（不做规范化）：未知 id 也该能被换掉，而不是被当成缺省而静默早退
    const current = prop<string>(b, CALLOUT_PROP) || DEFAULT_CALLOUT
    if (current === variant) return false
    tx.patch(b.id, (x) => {
      const props = { ...(x.props ?? {}) }
      if (variant === DEFAULT_CALLOUT) delete props[CALLOUT_PROP]
      else props[CALLOUT_PROP] = variant
      if (Object.keys(props).length === 0) delete x.props
      else x.props = props
    })
    return true
  })
  if (changed.length === 0) return false
  // 变体色是按最近祖先算到**每一行**上的（`data-quote`）：只重画抬头，子行会停在旧色
  // ⇒ 整组一起重画，竖线颜色才一起切。
  for (const id of changed) {
    const b = findInForest(ws.blocks, id)
    if (b) for (const d of descendants(b)) repaintBlock(d.id)
  }
  return true
}

/**
 * 把一个块从某个列表里摘掉。
 *
 * 摘 `tag` 时**提示不阻止**（与删标签同一套形状）：成员与声明会失效，但**值一个字节不动**
 * （落回「本块自有」），重新加进 `tag` 列表后声明与成员关系自动恢复。
 * ⚠️ 名字不跟着删：地址是身份，去掉露面不等于抹掉它是谁（要删名字走别名编辑器）。
 */
function removeBlockRole(target: BlockTarget, role: 'page' | 'tag'): boolean {
  const ids = targetIdsOf(target)
  const blocks = ids
    .map((id) => findInForest(ws.blocks, id))
    .filter((b): b is Block => b !== undefined && hasList(b, role))
  if (blocks.length === 0) return false
  const drop = (targets: readonly Block[]): void => {
    const changed = commitBlockEdits(
      targets.map((b) => b.id),
      (tx, b) => {
        if (!hasList(b, role)) return false
        tx.patch(b.id, (x) => removeList(x, role))
        return true
      },
    )
    if (changed.length === 0) return
    if (blocks.length === 1 && changed.length === 1) {
      toast(
        t(role === 'page' ? 'ui.toast.pageRoleRemoved' : 'ui.toast.tagRoleRemoved', { name: blockName(blocks[0]!) }),
        'info',
      )
    } else {
      toast(
        t(role === 'page' ? 'ui.toast.pageRoleRemovedMany' : 'ui.toast.tagRoleRemovedMany', { n: changed.length }),
        'info',
      )
    }
  }
  if (role === 'tag') {
    const risky = blocks.filter((b) => tagMemberIds(b.id, ws.blocks).size > 0 || declaredFieldIds(b).length > 0)
    if (risky.length > 0) {
      if (blocks.length === 1) {
        const b = blocks[0]!
        const members = tagMemberIds(b.id, ws.blocks).size
        const declarations = declaredFieldIds(b).length
        openMenu({
          title: t('ui.role.removeTagTitle', { tag: blockName(b), members }),
          width: MENU_WIDTHS.standard,
          rows: [
            {
              id: 'role/remove',
              label: t('ui.role.removeTagContinue'),
              hint: declarations > 0 ? t('ui.role.declarations', { count: declarations }) : '',
              group: 'role/1',
            },
            { id: 'role/cancel', label: t('ui.role.cancel'), group: 'role/2' },
          ],
          anchor: getEd().caretRect(),
          searchable: false,
          focusSearch: false,
          onPick: (row) => {
            if (row.id === 'role/remove') drop(blocks)
          },
        })
      } else {
        openMenu({
          title: t('ui.role.removeTagsTitle', { count: blocks.length }),
          width: MENU_WIDTHS.standard,
          rows: [
            {
              id: 'role/remove',
              label: t('ui.role.removeTagContinue'),
              hint: t('ui.role.removeTagsHint', { risky: risky.length }),
              group: 'role/1',
            },
            { id: 'role/cancel', label: t('ui.role.cancel'), group: 'role/2' },
          ],
          anchor: getEd().caretRect(),
          searchable: false,
          focusSearch: false,
          onPick: (row) => {
            if (row.id === 'role/remove') drop(blocks)
          },
        })
      }
      return true
    }
  }
  drop(blocks)
  return true
}

/**
 * **图片块的显示宽度**（`_w`）：拖把手松手时写一次，或由「铺满」恢复。
 *
 * `≥ 0.99` 当作铺满 ⇒ **摘键**（缺键＝铺满）：不落一个「说了等于没说」的值，
 * 与「换语言选纯文本＝摘 `_lang`」同一条口径。步进取整到千分位，
 * 免得一次拖拽写出 0.7319999999 这种噪声值。
 */
function setAssetWidth(target: BlockTarget, w: number): boolean {
  if (!Number.isFinite(w)) return false
  const next = Math.min(1, Math.max(MIN_ASSET_WIDTH, w))
  return (
    commitBlockEdits(targetIdsOf(target), (tx, b) => {
      if (blockTypeOf(b) !== ASSET_TYPE) return false
      if (Math.abs(next - assetWidthOf(b)) < 0.005) return false
      tx.patch(b.id, (x) => {
        const props = { ...(x.props ?? {}) }
        if (next >= 0.99) delete props[ASSET_W_PROP]
        else props[ASSET_W_PROP] = Math.round(next * 1000) / 1000
        if (Object.keys(props).length === 0) delete x.props
        else x.props = props
      })
      return true
    }).length > 0
  )
}

/** **图片块的对齐**（`_align`）：只在窄于铺满时看得出来，所以缺键＝左、不落 `l` */
function setAssetAlign(target: BlockTarget, align: AssetAlign): boolean {
  return (
    commitBlockEdits(targetIdsOf(target), (tx, b) => {
      if (blockTypeOf(b) !== ASSET_TYPE) return false
      if (assetAlignOf(b) === align) return false
      tx.patch(b.id, (x) => {
        const props = { ...(x.props ?? {}) }
        if (align === 'l') delete props[ASSET_ALIGN_PROP]
        else props[ASSET_ALIGN_PROP] = align
        if (Object.keys(props).length === 0) delete x.props
        else x.props = props
      })
      return true
    }).length > 0
  )
}

/**
 * 写块的类型（`_type`）。
 *
 * 一次属性写入就够：类型值住在块的属性袋里，撤销、落盘、重画都走同一条路。
 * 幂等检查放在写之前 —— 否则「设成它已经是的东西」也会占掉一格撤销。
 */
function applyBlockTypeTx(tx: KbTx, b: Block, typeId: string, lang?: string): boolean {
  if (!canConvertBlockType(b)) return false
  const nextLang = typeId === CODE_TYPE && lang ? lang.trim() : undefined
  if (blockTypeOf(b) === typeId && prop<string>(b, LANG_PROP) === nextLang) return false
  const wasCode = blockTypeOf(b) === CODE_TYPE
  const willCode = typeId === CODE_TYPE
  const wasAsset = blockTypeOf(b) === ASSET_TYPE
  const willAsset = typeId === ASSET_TYPE
  const wasMath = blockTypeOf(b) === MATH_TYPE
  const willMath = typeId === MATH_TYPE
  /**
   * **转入数学块**：搬运规则只在 `core` 的 `convertBlockToMath` 一处——行留作标题、
   * 代码正文搬进公式源、整行一枚数学 run 时升成公式；图片身体没处放 ⇒ 不转。
   * 准入先问同一份判据，免得「菜单里没有、命令面却说行」或反过来。
   */
  if (willMath && !wasMath) {
    if (!canBecomeMathBlock(b)) return false
    tx.patch(b.id, (x) => void convertBlockToMath(x))
    return true
  }
  /** 数学块出：源搬回一枚行内 MathRun，接在标题后面；标题就是标题，不丢。 */
  if (wasMath && !willMath) {
    const source = mathBodyOf(b).trim()
    tx.patch(b.id, (x) => {
      setBlockType(x, typeId)
      const props = { ...(x.props ?? {}) }
      delete props[MATH_TEXT_PROP]
      if (Object.keys(props).length === 0) delete x.props
      else x.props = props
      writeBlockContent(x, [...x.content, ...(source === '' ? [] : [mathRunOf(source, false)])])
    })
    return true
  }
  /**
   * **整行只有一张图** ⇒ 可以把它提成图片块（hash 从行里搬到 `_asset`，
   * 行上的文件名快照搬成说明）。这是「空行贴图变图片块」的逆动作。
   */
  const loneHash = willAsset && !wasAsset ? assetOnlyHashOf(b.content) : null
  const loneRun = loneHash === null ? undefined : (b.content.find((r) => r.t === 'asset') as AssetRun | undefined)
  /**
   * **变不成图片块**：`_type` 换不出字节 —— 没有 hash 就没有图。
   * 入口只有「贴图／选文件／把行里那张图提上来」，命令面不该凭空造一个空图片块。
   */
  if (willAsset && assetOf(b) === '') {
    if (loneHash === null) return false
  }
  tx.patch(b.id, (x) => {
    /**
     * **行里那张图升成身体**：说明取它的文件名快照（行清空——图没有别的字）。
     * 反过来（图片块 → 正文）见下面那一支：图回到行里当一枚原子。
     */
    if (willAsset && !wasAsset) {
      setBlockType(x, typeId)
      writeBlockContent(x, loneRun?.label ? textRuns(loneRun.label) : [])
      x.props = { ...(x.props ?? {}), [ASSET_PROP]: loneHash ?? assetOf(x) }
      return
    }
    /**
     * **图回到行里**：图片块换走骨架时把它变回一枚行内原子（与「空行贴图变图片块」
     * 互为逆动作）。不搬的话，用户从块菜单选「正文」＝那张图静默消失，
     * 而撤销一次才能救回来 —— 那是「换骨架」不该有的代价。
     */
    if (wasAsset && !willAsset) {
      const hash = assetOf(x)
      const remote = remoteUrlOf(x)
      const title = plainText(x.content).trim()
      setBlockType(x, typeId)
      if (remote !== '') {
        // 远程媒体换回正文：地址变回普通链接（不静默把用户贴的地址丢掉）
        writeBlockContent(x, [{ id: uuidv7Hex(), t: 'link', v: title === '' ? remote : title, url: remote }])
      } else if (hash !== '') {
        writeBlockContent(x, [...x.content, { id: uuidv7Hex(), t: 'asset', asset: hash }])
      }
    } else if (!wasCode && willCode) {
      /**
       * **行文本与代码文档换家**（判定见 `CODE_TEXT_PROP`）：转成代码 ⇒ 这一行的字
       * 变成代码文档、标题留空；转回普通骨架 ⇒ 代码文档回到行上。
       * 不搬的话，两个方向各丢一次用户的字（正文留在被隐藏的槽里 / 文档留在没人读的属性里）。
       */
      const line = plainText(x.content)
      setBlockType(x, typeId)
      if (line !== '') {
        writeBlockContent(x, [])
        x.props = { ...(x.props ?? {}), [CODE_TEXT_PROP]: line }
      }
    } else if (wasCode && !willCode) {
      const code = codeTextOf(x)
      setBlockType(x, typeId)
      if (code !== '') writeBlockContent(x, textRuns(code))
    } else {
      setBlockType(x, typeId)
    }
    /**
     * **语言是「换掉」不是「加上」**：选「纯文本」＝把 `_lang` 摘掉，
     * 盘上不留一个「说了等于没说」的值（读侧把空串当坏值，落一个空壳只是脏数据）。
     *
     * ⚠️ 必须换一个新 props 对象：事务的改前快照持有的是**同一个引用**，
     *    就地 `delete` 会让「改前／改后」读到同一份东西 ⇒ 一条 op 都不产生
     *    （表现为「点了纯文本，徽章还写着 Rust」）。
     */
    if (willCode) {
      const props = { ...(x.props ?? {}) }
      if (nextLang) props[LANG_PROP] = nextLang
      else delete props[LANG_PROP]
      if (Object.keys(props).length === 0) delete x.props
      else x.props = props
    }
  })
  return true
}

function applyBlockType(target: BlockTarget, typeId: string, lang?: string): boolean {
  return (
    commitBlockEdits(targetIdsOf(target), (tx, b) => applyBlockTypeTx(tx, b, typeId, lang)).length > 0
  )
}


/**
 * 把一块转成引述容器：原正文搬进首个子块（每行一块，可单独引用），抬头留空只画徽章。
 * 与 `applyBlockType` 分开是因为它要**插一个子块**，不是一次属性 patch 能表达的。
 */
function convertToQuote(target: BlockTarget, variant?: string): boolean {
  return (
    commitBlockEdits(targetIdsOf(target), (tx, b) => {
      if (!canConvertBlockType(b) || blockTypeOf(b) === QUOTE_TYPE) return false
      /**
       * 代码块的正文在身体（`_code`），`content` 只是标题。换骨架会清掉 `_code`
       * （参数只对原骨架有意义），所以搬进首行前要按来源选对那一格——否则
       * 一次「转为引文」会把整段代码静默丢掉，撤销之外没有读路径能找回来。
       */
      const carried = blockTypeOf(b) === CODE_TYPE ? codeTextOf(b) : plainText(b.content)
      tx.patch(b.id, (x) => {
        setBlockType(x, QUOTE_TYPE)
        writeBlockContent(x, [])
        if (variant) x.props = { ...(x.props ?? {}), [CALLOUT_PROP]: variant }
      })
      const line = mkBlock(carried === '' ? [] : textRuns(carried))
      tx.insert(line, b.id, 0)
      return true
    }).length > 0
  )
}

/**
 * `ref` 值的显示名（块下属性行用）。与属性面板同一条兜底：
 * 目标没了就说「已删除」，不把 32 位 id 露给用户。
 */
const refLabelOf = (targetId: string): string => {
  const b = kb.get(targetId)
  return b ? blockLabel(b, kbGet) : t('ui.props.refMissing', { id: shortId(targetId) })
}

/**
 * **这一块的属性区用哪一档**：单块覆盖优先，没有覆盖才跟随默认档。
 *
 * 判据只有这一处——渲染、估高、菜单勾选态都问它。三处各算一遍的典型症状是
 * 「菜单里勾着『一栏一行』、正文却画成摘要」。
 */
const propsLineModeOf = (blockId: string): { effective: 'summary' | 'list'; covered: boolean } => {
  const override = prefs().propsLineMode[blockId]
  return { effective: override ?? prefs().propsDensity, covered: override !== undefined }
}

/**
 * **主体行下管理档的「+N 项待填」展开**（只在这一次会话里活着，不落盘）。
 *
 * 为什么不复用 `propsLineMode`：那一条是「这一块怎么排」的**读者偏好**，还决定
 * 非主体行的排法（默认档跟着它走）。管理档的展开是**一次临时的手上动作**——
 * 展开它不等于把这一块（以及将来的默认）改成「一栏一行」，两者混在一格会互相污染
 * （用户展开一次待填，别的屏上的行也跟着变一栏一行）。
 *
 * 不落盘的理由同「视图状态外挂、不入 KB」：它回答的是「此刻要不要看见那几栏」，
 * 不是这一块的内容。重开回到「有值全显 ＋ 一行待填」的默认形态。
 */
const managePendingOpen = new Set<string>()

/** 这一块的管理档待填展开着没有（会话态） */
const managePendingOpenOf = (blockId: string): boolean => managePendingOpen.has(blockId)

/** 展开 ⇄ 收起（调用方负责重画那一行：估高也跟着变） */
const toggleManagePending = (blockId: string): void => {
  if (!managePendingOpen.delete(blockId)) managePendingOpen.add(blockId)
}

/**
 * **「这一块怎么排」的三态菜单**（行尾 `⋯` 的落点；将来右键同一份）。
 *
 * 三态而不是两态切换：覆盖必须**可清除**（回到跟随默认），否则用户在某块上试过
 * 一次 `list` 之后，默认档再改也管不到它——一块永远回不去的脏状态。
 * 浮层归装配层（命令层不碰 DOM），勾选态用 `propsLineModeOf` 那一份判据。
 */
const openPropsLineMenu = (blockId: string, anchor: DOMRect): void => {
  const mode = propsLineModeOf(blockId)
  const row = (id: string, label: string, on: boolean): Row => ({
    id,
    label,
    icon: on ? 'lucide:check' : 'lucide:minus',
  })
  openMenu({
    width: 'compact',
    rows: [
      row('mode/follow', t('ui.props.lineMode.follow'), !mode.covered),
      row('mode/summary', t('ui.props.lineMode.summary'), mode.effective === 'summary'),
      row('mode/list', t('ui.props.lineMode.list'), mode.effective === 'list'),
    ],
    anchor,
    title: t('ui.props.lineMode'),
    onPick: (r) => {
      const pick = String(r.id).slice('mode/'.length)
      setPropsLineMode(blockId, pick === 'follow' ? '' : (pick as 'summary' | 'list'))
    },
  })
}


  /**
   * **引用边变了**（新增／删除 `[[X]]`）：X 的汇总值可能变——`throughRefs` 读的是
   * 反向门，而这类改动只推 `revision`，不进结构/属性修订号，display 派生缓存不会失效。
   * 事务出口已经算好「哪些目标的入向计数变了」，这里按它重画持有汇总的那一行。
   */
  blocks.subscribe((_source, _ids, _structural, relations) => {
    if (!relations || relations.reset) return
    const rollups = rollupDefIdsOf(kb.propDefs())
    if (rollups.size === 0) return
    let hit = false
    for (const targetId of relations.targets) {
      const target = kb.get(targetId)
      if (!target || !showsRollup(target, rollups, kbGet)) continue
      repaintBlock(target.id)
      hit = true
    }
    if (hit) scheduleDrawer()
  })

  /**
   * **装载落地后唤醒汇总宿主**：装载不走事务（不推修订号、不通知订阅者），
   * 可它改了汇总的域——门和门下的子块常常是引用栏/候选流在打开宿主之后才装进来的，
   * 没有这一步，宿主行上画着的就是装载前的域，要等下次结构变化才「自己好」。
   *
   * 一批装载合并成一次唤醒（60ms 尾随防抖，与抽屉同一节奏）：装载分页接连落地时
   * 不逐页重画。组合期让路——那一刻重画宿主行会把预编辑串弄坏，欠账下一拍补。
   */
  const pendingLoaded = new Set<string>()
  let loadTimer: number | null = null
  const flushLoaded = (): void => {
    loadTimer = null
    if (pendingLoaded.size === 0) return
    const ed = getMainEd() as BlockEditor | undefined
    // 编辑器还没装配（装载只在装配完成后发生）：没有画着的行可唤醒，欠账留给下一批装载
    if (!ed) return
    if (ed.deferWhileComposing()) {
      loadTimer = window.setTimeout(flushLoaded, 60)
      return
    }
    const ids = [...pendingLoaded]
    pendingLoaded.clear()
    repaintRollupDependents(ids)
    scheduleDrawer()
  }
  blocks.subscribeLoaded((ids) => {
    for (const id of ids) pendingLoaded.add(id)
    if (loadTimer !== null) window.clearTimeout(loadTimer)
    loadTimer = window.setTimeout(flushLoaded, 60)
  })
  /**
   * **刚被穷尽登记宣布过的宿主不在合并队列里重复画**：settle 的定点宣布已经让各编辑器
   * 按 id 重画了这些行（订阅路径），flush 再画一次只是同内容重绘。认领出队的宿主
   * 在 flush 时直接跳过（其余 id 照常）。
   */
  blocks.subscribe((source, ids) => {
    if (source !== REFS_SETTLED_SOURCE || !ids) return
    for (const id of ids) pendingLoaded.delete(id)
  })

  return {
    writeProps,
    repaintBlock,
    repaintRollupDependents,
    blockName,
    addBlockRole,
    setBlockColor,
    setBlockFill,
    setBlockDye,
    setBlockIcon,
    setBlockCover,
    setAssetCover,
    setCalloutVariant,
    removeBlockRole,
    applyBlockType,
    setAssetWidth,
    setAssetAlign,
    convertToQuote,
    refLabelOf,
    propsLineModeOf,
    managePendingOpenOf,
    toggleManagePending,
    openPropsLineMenu,
  }
}
