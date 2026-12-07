/**
 * **多键排序的行编辑器**：一行一键（字段 ＋ 方向 ＋ 上移/下移/移除），数组序即优先级。
 *
 * 草稿态：行内改动只改草稿，「应用」才把整份交给调用方落盘——排序是一份数组，
 * 逐手势写盘会产生多笔撤销，且半途的中间序没有意义。
 * 消费方两处（视图选项面板与派生栏镜头面板）：候选键由调用方给，
 * 这里只管编辑交互；空草稿也照常应用（＝不排序，调用方自己决定怎么清）。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import type { SortKey } from '../../core/index.ts'
import { pickOne } from '../chrome/pick-one.ts'

/** 一行候选：排序键 ＋ 显示名；`count/total` 是当前结果覆盖率，只在有批次时出现 */
export interface SortRowField {
  id: string
  label: string
  count?: number
  total?: number
}

/** 选项标签：覆盖率软排序不隐藏零覆盖键，但要在名字后面露出「n／m」 */
function labelOf(f: SortRowField): string {
  return f.count !== undefined && f.total !== undefined ? `${f.label}（${f.count}／${f.total}）` : f.label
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
  apply: (draft: SortKey[]) => void,
): void {
  const repaint = (): void => {
    body.replaceChildren()
    paintSortRows(body, fields, draft, apply)
  }
  draft.forEach((s, i) => {
    const row = document.createElement('div')
    row.className = 'qsp-row'
    const col = pickOne({
      className: 'qsp-field ui-input',
      options: fields.map((f) => ({ value: f.id, label: labelOf(f) })),
      value: s.by,
      onChange: (value) => {
        draft[i] = { ...s, by: value }
        repaint()
      },
    })
    const dir = pickOne({
      className: 'qsp-dir ui-input',
      options: [
        { value: 'asc', label: t('ui.view.sortAsc') },
        { value: 'desc', label: t('ui.view.sortDesc') },
      ],
      value: s.dir,
      onChange: (value) => {
        draft[i] = { ...s, dir: value === 'desc' ? 'desc' : 'asc' }
        repaint()
      },
    })
    const ops = document.createElement('span')
    ops.className = 'qsp-ops'
    const actions = [
      ['lucide:arrow-up', t('ui.props.choice.moveUp'), i === 0, (): void => {
        ;[draft[i - 1], draft[i]] = [draft[i]!, draft[i - 1]!]
      }],
      ['lucide:arrow-down', t('ui.props.choice.moveDown'), i === draft.length - 1, (): void => {
        ;[draft[i + 1], draft[i]] = [draft[i]!, draft[i + 1]!]
      }],
      ['lucide:x', t('ui.view.opt.sortRemove'), false, (): void => {
        draft.splice(i, 1)
      }],
    ] as const
    for (const [icon, label, disabled, act] of actions) {
      ops.append(
        iconButton(icon, label, disabled, () => {
          act()
          repaint()
        }),
      )
    }
    row.append(col, dir, ops)
    body.append(row)
  })
  // 添加一行：只列还没在用的字段；选了当场落一行（方向缺省升序，行内可改）
  const unused = fields.filter((f) => !draft.some((s) => s.by === f.id))
  const add = pickOne({
    className: 'qsp-add ui-input',
    options: unused.map((f) => ({ value: f.id, label: labelOf(f) })),
    value: '',
    placeholder: { value: '', label: t('ui.query.sortAdd') },
    disabled: unused.length === 0,
    onChange: (value) => {
      if (value === '') return
      draft.push({ by: value, dir: 'asc' })
      repaint()
    },
  })
  body.append(add)
  const applyBtn = document.createElement('button')
  applyBtn.type = 'button'
  applyBtn.className = 'qsp-apply ui-btn'
  applyBtn.dataset.tip = t('ui.view.opt.sortApply')
  applyBtn.setAttribute('aria-label', t('ui.view.opt.sortApply'))
  renderIcon(applyBtn, 'lucide:check', 'check', 'sm')
  applyBtn.addEventListener('click', () => apply(draft))
  body.append(applyBtn)
}
