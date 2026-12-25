/**
 * **多键排序的行编辑器**：一行一键（把手换位 ＋ 字段 ＋ 方向 ＋ 移除），数组序即优先级。
 *
 * 每一下手势当场交给调用方落盘：同一张面板里筛选、分组都是点了就变，
 * 只有排序要再按一次「应用」，用户会以为没生效。一次手势一笔撤销。
 * 候选键由调用方给，这里只管编辑交互；空数组＝不排序，调用方自己决定怎么清。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { withCoverage, type SortKey } from '../../core/index.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton, focusDirPick, type OpenDirMenu } from '../chrome/dir-pick.ts'

/** 一行候选：排序键 ＋ 显示名；`count/total` 是当前结果覆盖率，只在有批次时出现 */
export interface SortRowField {
  id: string
  label: string
  /** 定义块的全部地址：目录里按副别名也要能搜到这一栏 */
  names?: readonly string[]
  count?: number
  total?: number
}

/** 图标按钮：可见只有图标，名字在 tip / aria-label 里 */
function iconButton(icon: string, label: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.dataset.tip = label
  b.setAttribute('aria-label', label)
  b.disabled = disabled
  renderIcon(b, icon, 'circle-help', 'sm')
  b.addEventListener('click', onClick)
  return b
}

export function paintSortRows(
  body: HTMLElement,
  fields: readonly SortRowField[],
  draft: SortKey[],
  /** `refocus`：落盘会重画整张面板，画完由调用方把焦点送回刚才那一格 */
  apply: (draft: SortKey[], refocus: (root: HTMLElement) => void) => void,
  openDirMenu: OpenDirMenu,
): void {
  const commit = (key?: string): void => apply([...draft], (root) => {
    if (key !== undefined) focusDirPick(root, key)
  })
  const rowEls: HTMLElement[] = []
  draft.forEach((s, i) => {
    const row = document.createElement('div')
    row.className = 'qsp-row'
    row.dataset.sortRow = s.by
    rowEls.push(row)
    // 换位把手（与显示段/声明字段区同一副手势：拖拽＋键盘 ↑/↓；不再另设上下箭头）
    const grip = document.createElement('button')
    grip.type = 'button'
    grip.className = 'vopt-grip'
    grip.dataset.sortGrip = s.by
    grip.dataset.tip = t('ui.props.moveField')
    grip.setAttribute('aria-label', t('ui.props.moveField'))
    grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
    renderIcon(grip, 'lucide:grip-vertical', 'circle-help', 'sm')
    // 悬挂的当前值（字段定义已删）也要列进目录并保持选中：值还在草稿里，控件不替用户丢掉它
    const colOptions = fields.some((f) => f.id === s.by)
      ? fields
      : [...fields, { id: s.by, label: s.by }]
    const colField = colOptions.find((f) => f.id === s.by)
    const colLabel = colField ? withCoverage(colField.label, colField.count, colField.total) : s.by
    const col = dirPickButton({
      className: 'qsp-field ui-input',
      label: colLabel,
      chevron: true,
      onOpen: (btn) => {
        openDirMenu({
          trigger: btn,
          title: t('ui.view.opt.sort'),
          current: s.by,
          options: colOptions.map((f) => ({
            id: f.id,
            label: withCoverage(f.label, f.count, f.total),
            ...(f.names !== undefined ? { names: f.names } : {}),
          })),
          onPick: (value) => {
            draft[i] = { ...s, by: value }
            commit(`sort-field-${i}`)
          },
        })
      },
    })
    col.dataset.dirpickKey = `sort-field-${i}`
    const dir = pickOne({
      className: 'qsp-dir ui-input',
      options: [
        { value: 'asc', label: t('ui.view.sortAsc') },
        { value: 'desc', label: t('ui.view.sortDesc') },
      ],
      value: s.dir,
      onChange: (value) => {
        draft[i] = { ...s, dir: value === 'desc' ? 'desc' : 'asc' }
        commit()
      },
    })
    const ops = document.createElement('span')
    ops.className = 'qsp-ops'
    const actions = [
      ['lucide:x', t('ui.view.opt.sortRemove'), false, (): void => {
        draft.splice(i, 1)
      }],
    ] as const
    for (const [icon, label, disabled, act] of actions) {
      ops.append(
        iconButton(icon, label, disabled, () => {
          act()
          commit()
        }),
      )
    }
    row.append(grip, col, dir, ops)
    body.append(row)
  })
  // 把手拖拽＋键盘：落点语义与显示段一致（目标行之前；空＝末尾）。只在松手时写，不边拖边写
  const commitGrip = (by: string): void => apply([...draft], (root) => {
    root.querySelector<HTMLElement>(`[data-sort-grip="${CSS.escape(by)}"]`)?.focus()
  })
  for (const handle of body.querySelectorAll<HTMLElement>('[data-sort-grip]')) {
    handle.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      e.preventDefault()
      e.stopPropagation()
      const row = handle.closest<HTMLElement>('[data-sort-row]')
      const index = row ? rowEls.indexOf(row) : -1
      if (!row || index < 0) return
      if (e.key === 'ArrowUp' && index === 0) return
      if (e.key === 'ArrowDown' && index === draft.length - 1) return
      const j = e.key === 'ArrowUp' ? index - 1 : index + 1
      ;[draft[j], draft[index]] = [draft[index]!, draft[j]!]
      const by = draft[j]!.by
      commitGrip(by)
    })
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      const row = handle.closest<HTMLElement>('[data-sort-row]')
      if (!row) return
      if (handle.hasPointerCapture?.(e.pointerId) !== true) {
        try {
          handle.setPointerCapture(e.pointerId)
        } catch {
          // 合成指针（无活动 pointer）没有捕获；拖拽照常按事件走
        }
      }
      row.dataset.dragging = '1'
      let hit: HTMLElement | null = null
      let moved = false
      const clearDrop = (): void => {
        for (const r of rowEls) delete r.dataset.dropBefore
      }
      const onMove = (ev: PointerEvent): void => {
        if (!moved && Math.abs(ev.clientY - e.clientY) <= 2) return
        moved = true
        clearDrop()
        hit =
          rowEls.find((r) => {
            if (r === row) return false
            const rect = r.getBoundingClientRect()
            return ev.clientY < rect.top + rect.height / 2
          }) ?? null
        if (hit) hit.dataset.dropBefore = '1'
      }
      const end = (drop: boolean): void => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('pointercancel', onCancel)
        if (handle.hasPointerCapture?.(e.pointerId) === true) {
          try {
            handle.releasePointerCapture(e.pointerId)
          } catch {
            // 指针已经消失：无需释放
          }
        }
        delete row.dataset.dragging
        clearDrop()
        if (!drop || !moved) return
        const from = rowEls.indexOf(row)
        const item = draft[from]
        if (!item) return
        draft.splice(from, 1)
        if (hit) {
          let to = rowEls.indexOf(hit)
          if (to > from) to -= 1
          draft.splice(to, 0, item)
        } else {
          draft.push(item)
        }
        commitGrip(item.by)
      }
      const onUp = (): void => end(true)
      const onCancel = (): void => end(false)
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('pointercancel', onCancel)
    })
  }
  // 添加一行：只列还没在用的字段；选了当场落一行（方向缺省升序，行内可改）
  const unused = fields.filter((f) => !draft.some((s) => s.by === f.id))
  const add = dirPickButton({
    className: 'qsp-add ui-input',
    label: t('ui.query.sortAdd'),
    chevron: true,
    disabled: unused.length === 0,
    onOpen: (btn) => {
      openDirMenu({
        trigger: btn,
        title: t('ui.query.sortAdd'),
        options: unused.map((f) => ({
          id: f.id,
          label: withCoverage(f.label, f.count, f.total),
          ...(f.names !== undefined ? { names: f.names } : {}),
        })),
        onPick: (value) => {
          draft.push({ by: value, dir: 'asc' })
          commit('sort-add')
        },
      })
    },
  })
  add.dataset.dirpickKey = 'sort-add'
  body.append(add)
}
