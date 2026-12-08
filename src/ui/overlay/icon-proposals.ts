/**
 * **图标提案的审阅面**（浮层）：AI 说「这几块配这些图标」，用户勾选后才写。
 *
 * ## 为什么是浮层、且必须有一个审阅面
 *
 * 这是 AI 的第一条真调用路径，也是「提案 → 点头 → 落库」这条管道的样板。
 * 直接把模型给的图标写进库，等于让模型决定库里长出什么；而图标是**可见**的，
 * 用户一眼能判对错——所以审阅面便宜且必要（不像改写，要逐字 diff 才看得出问题）。
 *
 * ## 三件事在这里发生
 *
 *   ① **预勾选**：给到图标的块默认勾上（用户可取消）；没给到的不出现；
 *   ② **可换**：点图标开选择器，就地换（用同一份 `openIconPicker`）；
 *   ③ **一次写**：点「写入 N 个」把勾上的那批交给调用方——**一笔撤销**。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon, ICON_PATHS, isIconRef } from '../../view/icons.ts'
import type { Layers } from './layers.ts'
import { renderIconPicker } from './icon-picker.ts'

/** 一条待审阅的提案（`icon` 已过白名单；空串＝这块被跳过了，不出现） */
export interface IconProposalRow {
  blockId: string
  /** 块正文（截断显示；空块给一句占位） */
  text: string
  icon: string
}

export interface IconProposalsOpts {
  layers: Layers
  /** 锚点（块选区菜单那一处） */
  anchor: DOMRect | null
  trigger?: HTMLElement
  rows: readonly IconProposalRow[]
  /** 问模型失败/跳过的块数（说一句实话，不静默） */
  failed: number
  /** 用户点了「写入」：勾上的那批 */
  onApply: (picks: { blockId: string; icon: string }[]) => void
  /** 用户点了「重试」（可选；没有就不画那颗钮） */
  onRetry?: () => void
}

/** 图标名表判据（`core` 不能 import `view`，由这里注入） */
export function isKnownIconName(name: string): boolean {
  return name in ICON_PATHS
}

/** 显示值：矢量图标引用（`lucide` 前缀）或 emoji 都是合法图标值 */
function isRenderableIcon(v: string): boolean {
  return isIconRef(v) || v.trim() !== ''
}

export function openIconProposals(o: IconProposalsOpts): void {
  o.layers.openPopover(
    (host) => renderIconProposals(host, o),
    o.anchor,
    undefined,
    o.trigger ? { el: o.trigger } : undefined,
  )
}

function renderIconProposals(host: HTMLElement, o: IconProposalsOpts): void {
  host.classList.add('icon-proposals')
  const state = new Map<string, { icon: string; checked: boolean }>()
  for (const row of o.rows) state.set(row.blockId, { icon: row.icon, checked: true })

  const title = document.createElement('div')
  title.className = 'icon-proposals-title'
  title.textContent = t('ui.ai.icons.title')
  const hint = document.createElement('p')
  hint.className = 'icon-proposals-hint'
  hint.textContent = t('ui.ai.icons.hint')
  host.append(title, hint)

  const list = document.createElement('div')
  list.className = 'icon-proposals-list'
  host.append(list)

  const paint = (): void => {
    list.replaceChildren()
    for (const row of o.rows) {
      const st = state.get(row.blockId)
      if (!st) continue
      const line = document.createElement('label')
      line.className = 'icon-proposals-row'
      line.dataset.blockId = row.blockId
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = st.checked
      box.addEventListener('change', () => {
        st.checked = box.checked
        paintApply()
      })
      const face = document.createElement('button')
      face.type = 'button'
      face.className = 'icon-proposals-face'
      face.title = t('ui.ai.icons.change')
      face.dataset.icon = st.icon
      renderIcon(face, st.icon, 'file', 'md')
      /**
       * 换一个图标：**嵌在这张浮层里**，不另开一层。
       *
       * 另开一层会把宿主顶掉（同屏只留最后一个瞬时面），用户换完一个图标就丢了
       * 整张提案表——而这张表的全部价值就是「一批一起看」。所以用
       * `renderIconPicker` 的就地形态，选完回到列表。
       */
      face.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const swap = document.createElement('div')
        swap.className = 'icon-proposals-picker'
        renderIconPicker(swap, {
          layers: o.layers,
          anchor: null,
          current: st.icon,
          keepOpen: true,
          onPick: (icon) => {
            st.icon = icon
            paint()
          },
        })
        list.replaceChildren(swap)
      })
      const text = document.createElement('span')
      text.className = 'icon-proposals-text'
      /**
       * 多行（标题 ＋ 缩进子块）：模型看到的就是这一份，审阅时也要看到同一份——
       * 否则用户判的是「这块是什么」，模型判的是另一段，换图标时无从对账。
       * 空块给一句占位（它压根没进提示词）。
       */
      text.textContent = row.text.trim() === '' ? t('ui.ai.icons.emptyBlock') : row.text
      line.append(box, face, text)
      list.append(line)
    }
    paintApply()
  }

  const footer = document.createElement('div')
  footer.className = 'icon-proposals-footer'
  const apply = document.createElement('button')
  apply.type = 'button'
  apply.className = 'ui-btn icon-proposals-apply'
  apply.dataset.aiIconsApply = ''
  const paintApply = (): void => {
    const n = [...state.values()].filter((s) => s.checked && isRenderableIcon(s.icon)).length
    apply.textContent = t('ui.ai.icons.apply', { n: String(n) })
    apply.disabled = n === 0
  }
  apply.addEventListener('click', () => {
    const picks = o.rows
      .map((r) => ({ blockId: r.blockId, st: state.get(r.blockId) }))
      .filter((x): x is { blockId: string; st: { icon: string; checked: boolean } } => x.st !== undefined)
      .filter((x) => x.st.checked && isRenderableIcon(x.st.icon))
      .map((x) => ({ blockId: x.blockId, icon: x.st.icon }))
    if (picks.length === 0) return
    o.layers.closePopover()
    o.onApply(picks)
  })
  footer.append(apply)

  if (o.onRetry) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'ui-btn'
    retry.dataset.aiIconsRetry = ''
    retry.textContent = t('ui.ai.icons.retry')
    retry.addEventListener('click', () => {
      o.layers.closePopover()
      o.onRetry?.()
    })
    footer.append(retry)
  }

  if (o.failed > 0) {
    const note = document.createElement('p')
    note.className = 'icon-proposals-hint'
    note.textContent = t('ui.ai.icons.failed', { n: String(o.failed) })
    footer.append(note)
  }
  host.append(footer)
  paint()
}
