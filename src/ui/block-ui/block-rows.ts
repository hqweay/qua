/**
 * **一行的读态投影**：把「一个块连同它的子树」画成正文行（`.blk`），不建编辑器。
 *
 * 为什么必须走 `makeBlockEl` 而不是自己拼「缩进＋文字」：行是一份 DOM 契约
 * （`data-depth`／`.left`／`--depth`／身体回调）。第二套行渲染器的下场实测过两次——
 * 图片块的身体画不出来（只填了行），点进编辑时字号/行高/缩进全跳一档。
 *
 * 读态与编辑态用**同一份行**：这里给静态投影，焦点进来时由宿主把同一块交给
 * 那台岛（`SurfaceEditor.editSubtree`）——两态同构是「不跳」的构造性保证。
 *
 * ⚠️ 这一层是**外来岛**（`data-edit-island`）：卡片长在外层编辑器的 DOM 里，
 *    行又带 `data-block-id`；不标岛的话，外层编辑器按 id 找行时会把这些只读行
 *    当成自己的行（同屏两份 DOM 按 id 撞车），重建时把它们摘走/换掉。
 *    标岛之后，外层的 `queryBlockEl`／`scanRowEls` 一律按 `closest(岛)` 排除它。
 *
 * 不接的件就是「静态面没有的东西」：折叠三角（`static`）、代码岛、露体、拖拽。
 * 块标照画（它只是「这一行是谁」，行为归宿主）；图片块的身体照画（身体是块的一部分）。
 */
import { visibleRows, type BelowFields, type Block, type FindBlock, type FoldState } from '../../core/index.ts'
import { EDIT_ISLAND_ATTR, makeBlockEl } from '../../view/editor/block-dom.ts'
import { t } from '../../core/infra/msg.ts'

/** 一张卡最多画几行：读态是「扫一眼」，不是整页编辑器（超出的收成一句实话） */
const ROWS_CAP = 40

export interface BlockRowsDeps {
  /** 一行正文的投影（run/marks/引用/行内图）：与正文同一条路 */
  project: (block: Block, into: HTMLElement) => void
  /** 图片块的身体（装配层给：查地址、画 `<img>`、缺字节的占位） */
  assetBody: (block: Block, into: HTMLElement) => void
  /** 标签名现算（不传 ⇒ 不画标签槽） */
  find: FindBlock
  /** 块下属性行（只给这一份装载的根：子行暂不派生） */
  below: (blockId: string) => BelowFields | undefined
  propsLine: (block: Block, data: BelowFields, into: HTMLElement) => void
  /** 「只收身体」的那张表（卡片把编辑期折起的身体带回读态；缺省＝全展开） */
  bodyFolded?: FoldState
}

export function renderBlockRows(block: Block, deps: BlockRowsDeps): HTMLElement {
  const rows = visibleRows({ roots: [block] })
  const shown = rows.slice(0, ROWS_CAP)
  const box = document.createElement('div')
  box.className = 'block-rows'
  // 外来岛：外层编辑器不许把这些只读行当成自己的行（见文件头）
  box.setAttribute(EDIT_ISLAND_ATTR, '1')
  for (const r of shown) {
    const below = deps.below(r.block.id)
    box.appendChild(
      makeBlockEl(r, (tx) => deps.project(r.block, tx), {
        static: true,
        single: false,
        find: deps.find,
        assetBody: deps.assetBody,
        ...(deps.bodyFolded !== undefined ? { bodyFolded: deps.bodyFolded } : {}),
        ...(below ? { below, propsLine: deps.propsLine } : {}),
      }),
    )
  }
  if (rows.length > shown.length) {
    const more = document.createElement('div')
    more.className = 'block-rows-more'
    more.textContent = t('ui.block.rowsMore', { n: rows.length - shown.length })
    box.appendChild(more)
  }
  return box
}
