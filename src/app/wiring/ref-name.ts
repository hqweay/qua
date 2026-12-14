/**
 * **插入引用时的那一步「显示名」**（选择器 ⇧↵）：第二段不是输入弹窗，而是与 `@`
 * 同一族的列表——输入框是**值**（不是搜索），列表给可选的标记与默认名。
 *
 * 为什么名字在**插入前**给而不是「先插再改」：
 *   · 一次事务：显示名随 run 一起落，撤销一次就回到插入前；
 *   · 不经过「已插入但还没名字」的中间态，也不依赖新原子在 DOM 里已经画出来。
 *
 * 三种出口，两态（行由 `ref-name-rows.ts` 给）：
 *   · 输入为空 + `*` 行 ⇒ 这一处显示脚注标记；
 *   · 输入为空 + 默认行 ⇒ 不覆盖（继续跟随目标改名；别名点名时保留别名）；
 *   · 输入有字 ⇒ 只留「使用「…」」一行，回车即用这段文字。
 * Esc／点外 ⇒ 取消这次插入，与第一段选择器的 Esc 同一条口径（`@词` 原样留在正文里）。
 */
import { REF_MARKER } from '../../core/relations/ref.ts'
import { t } from '../../core/infra/msg.ts'
import { MENU_WIDTHS, type Layers } from '../../ui/overlay/layers.ts'
import { REF_NAME_ROW, refNameRows } from '../retrieval/ref-name-rows.ts'

export interface RefNameOpts {
  /** 普通插入会显示的名字（默认行的 hint 写它） */
  base: string
  /** 这一处原本已有的显式名（按别名点名时才有）；选默认行时保留它 */
  currentAnchor?: string
  /** 位置：选择器关掉之后的光标矩形 */
  anchor: DOMRect | null
  /** 拿到了要写的 anchor（`''` ＝ 不覆盖，普通插入） */
  onAdopt: (anchor: string) => void
  /** Esc／点外：这次插入取消 */
  onCancel: () => void
}

export function promptRefName(layers: Layers, opts: RefNameOpts): void {
  let done = false
  let typed = ''
  const adopt = (anchor: string): void => {
    done = true
    layers.closeMenu()
    opts.onAdopt(anchor)
  }
  layers.openMenu({
    rows: refNameRows('', { base: opts.base }),
    anchor: opts.anchor,
    title: opts.base.trim() === '' ? t('ui.refName.title') : t('ui.refName.titleFor', { name: opts.base }),
    width: MENU_WIDTHS.standard,
    searchable: true,
    focusSearch: true,
    placeholder: t('ui.refName.placeholder'),
    /**
     * **关闭时机由 `onPick` 自己收口**：菜单默认「选中即先关、再回调」，`onClose`
     * 会在选中那一刻先跑一遍取消。这里让它留着，`adopt` 先立 `done` 再关——
     * 于是 `onClose` 只在 Esc／点外／被别的面顶掉时才是「取消」。
     */
    keepOpen: true,
    onQuery: (q) => {
      typed = q.trim()
      layers.setRows(refNameRows(q, { base: opts.base }))
    },
    onPick: (row) => {
      if (row.id === REF_NAME_ROW.typed) {
        adopt(typed)
        return
      }
      adopt(row.id === REF_NAME_ROW.marker ? REF_MARKER : (opts.currentAnchor ?? ''))
    },
    onClose: () => {
      if (done) return
      done = true
      opts.onCancel()
    },
  })
}
