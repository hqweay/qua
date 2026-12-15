/**
 * **导出面**：把一组块画成一张成品图的 DOM。
 *
 * 为什么不是「截当前屏」：滚动/焦点/选中都是**视图状态**（状态外挂、不入导出），
 * 而截图是这些状态的函数 —— 同一块内容在窄窗、滚到一半时导出会得到不同的图。
 * 导出必须是**内容与调用那一刻的呈现状态**：折叠按调用方传入的快照收起（缺省全展开），
 * 激活看法让子块行让位（与编辑器同一份判据），但不读滚动、不截视口、不带 hover 件。
 *
 * 为什么复用 `renderBlockRows`：行的 DOM 契约只有一份（`.blk`／`data-depth`／身体回调）。
 * 卡片读态已经在用它，导出只是换一个宿主 —— 另写一套缩进/字号/身体的下场是两态跳一档。
 *
 * 这个模块只负责**画**：测量与栅格化在 `raster.ts`，入口与剪贴板在装配层。
 * 纸面口径（与正文同一个读宽）也在这里：内容宽 `--ui-editor-w`、四周 `--ui-doc-pad`，
 * 背景取主题的 surface 色 —— 图是内容，不是编辑器的一帧。
 */
import { hasChildrenViewBody, type BelowFields, type Block, type FindBlock, type FoldState, type GutterField } from '../../core/index.ts'
import type { RowFilterInput } from '../../view/editor/row-projection.ts'
import { renderBlockRows } from '../block-ui/block-rows.ts'

/** 身体挂载：可返回回收函数（缓存型身体用它登记拆卸） */
type BodyMount = (block: Block, into: HTMLElement) => (() => void) | void

export interface ExportSurfaceDeps {
  /** 一行正文的投影（run/marks/引用/行内图）：与正文同一条路 */
  project: (block: Block, into: HTMLElement) => void
  /** 图片块的身体（查地址、画 `<img>`／缺失占位） */
  assetBody: BodyMount
  /** 引用解析（标签名、引用显示名） */
  find: FindBlock
  /** 模型父指针（正文染色查有效祖先链用） */
  parentOf?: (id: string) => string | null | undefined
  /** 行首字段（与编辑器同一份派生；省略＝不画） */
  gutter?: (blockId: string) => readonly GutterField[] | undefined
  /** 块下属性行（只给导出根；省略＝不画） */
  below?: (blockId: string) => BelowFields | undefined
  propsLine?: (block: Block, data: BelowFields, into: HTMLElement) => void
  /**
   * 调用那一刻的折叠快照（按块 id）：子树折叠与身体折叠两张表，与正文编辑器同一语义。
   * 缺省＝全展开（没有编辑器在场时的回落）；折叠只收行、内容仍全量装载，不截视口。
   */
  folded?: FoldState
  bodyFolded?: FoldState
  /** 调用那一刻的行筛选（正文漏斗开了才有）：与编辑器同一份投影，图里只留命中行与上下文 */
  rowFilter?: RowFilterInput
  /** 代码读态壳（静态面纯读：写态必须经一台编辑器） */
  codeBody?: BodyMount
  /** 查询体（行内面） */
  viewBody?: BodyMount
  automationBody?: BodyMount
  defBody?: BodyMount
}

export interface ExportSurface {
  /** 尚未进文档：`rasterizeExportSurface` 负责挂到离屏台面测量 */
  el: HTMLElement
  dispose: () => void
}

export function composeExportSurface(roots: readonly Block[], deps: ExportSurfaceDeps): ExportSurface {
  const el = document.createElement('div')
  el.className = 'qua-export'
  // 纸面几何：内容列宽与正文一致，留白也走同一个 token（改读宽，图跟着改）
  el.style.width = 'calc(var(--ui-editor-w) + var(--ui-doc-pad) * 2)'
  el.style.padding = 'var(--ui-doc-pad)'
  el.style.boxSizing = 'border-box'
  el.style.background = 'var(--ui-surface)'
  el.style.color = 'var(--ui-text)'
  el.style.fontFamily = 'var(--ui-font-body)'
  el.style.fontSize = 'var(--ui-fs-md)'
  el.style.lineHeight = 'var(--ui-lh-normal)'
  /**
   * `color-scheme` 决定 `light-dark()` 取哪一支。序列化进图里的必须是**此刻文档的答案**
   * （跟随系统时是 `light dark`，由同一条媒体查询在 SVG 里再判一次；显式主题时是单值）。
   */
  const scheme = getComputedStyle(document.body).colorScheme
  if (scheme) el.style.colorScheme = scheme

  const bag: Array<() => void> = []
  const collect = (mount: BodyMount | undefined): BodyMount | undefined =>
    mount
      ? (b, into) => {
          const dispose = mount(b, into)
          if (dispose) bag.push(dispose)
        }
      : undefined
  const codeBody = collect(deps.codeBody)
  const viewBody = collect(deps.viewBody)
  const automationBody = collect(deps.automationBody)
  const defBody = collect(deps.defBody)

  for (const root of roots) {
    const rowsDeps: Parameters<typeof renderBlockRows>[1] = {
      project: deps.project,
      assetBody: deps.assetBody,
      find: deps.find,
      ...(deps.parentOf ? { parentOf: deps.parentOf } : {}),
      // 导出是投影：没有交互回调；折叠按调用方快照收起（缺省全展开），激活看法让子块行让位
      rowsCap: null,
      bodyHosts: hasChildrenViewBody,
      ...(deps.folded !== undefined ? { folded: deps.folded } : {}),
      ...(deps.bodyFolded !== undefined ? { bodyFolded: deps.bodyFolded } : {}),
      ...(deps.rowFilter !== undefined ? { rowFilter: deps.rowFilter } : {}),
      ...(deps.gutter ? { gutter: deps.gutter } : {}),
      ...(codeBody ? { codeBody } : {}),
      ...(viewBody ? { viewBody } : {}),
      ...(automationBody ? { automationBody } : {}),
      ...(defBody ? { defBody } : {}),
    }
    if (deps.below && deps.propsLine) {
      rowsDeps.below = deps.below
      rowsDeps.propsLine = deps.propsLine
    }
    const rows = renderBlockRows(root, rowsDeps)
    bag.push(rows.dispose)
    el.appendChild(rows.el)
  }

  return {
    el,
    dispose: () => {
      for (const dispose of bag) dispose()
      bag.length = 0
      el.remove()
    },
  }
}
