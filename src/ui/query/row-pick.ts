/**
 * **批量选择时，整条结果就是点击目标**：大纲、表格、卡片共用这一份手势。
 *
 * 结果行是活的（正文能写、标签能点、卡片一点就打开），所以在捕获阶段整个接走——
 * 等到冒泡再处理，光标已经落进正文、那一块也已经打开了。没在批量选择时一律放行。
 */
import { t } from '../../core/infra/msg.ts'
import type { SelectionGroup } from '../views/grouping.ts'

export interface RowPickDeps {
  picking: () => boolean
  /** 没在批量选择时，按住 Ctrl/⌘ 点一条就进去；这张看法不能逐条选时返回 `false` */
  canBegin: () => boolean
  /** 哪些 id 是一条结果（展开出来的上下文子块不是）；点下去那一刻取一次 */
  targets: () => ReadonlySet<string>
  groupAt?: (target: Element) => SelectionGroup | undefined
  pick: (id: string, extend: boolean, group?: SelectionGroup) => void
  /** 从菜单进来的：焦点交给批量条，方向键接着挑、Esc 能退 */
  focusBar: () => void
}

/** 只吞指针手势：滚轮、右键菜单照旧 */
const SWALLOW = ['pointerdown', 'mousedown', 'click', 'dblclick', 'dragstart'] as const

export function bindRowPick(root: HTMLElement, deps: RowPickDeps): () => void {
  const onEvent = (e: Event): void => {
    if (e instanceof MouseEvent && e.button !== 0) return
    if (!deps.picking() && !beginsPick(e, deps)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.type !== 'click' || !(e.target instanceof Element)) return
    const targets = deps.targets()
    const id = pickedIdAt(e.target, (x) => targets.has(x))
    if (id !== null) deps.pick(id, (e as MouseEvent).shiftKey, deps.groupAt?.(e.target))
  }
  // 右键菜单里的「多选」要知道刚才点的是哪一列结果里的哪一条
  const onMenu = (e: Event): void => {
    if (!(e.target instanceof Element) || deps.picking() || !deps.canBegin()) return
    const targets = deps.targets()
    const id = pickedIdAt(e.target, (x) => targets.has(x))
    if (id !== null) {
      const group = deps.groupAt?.(e.target)
      aimed = {
        pick: () => {
          deps.pick(id, false, group)
          // 菜单关掉时会把焦点还给原来那一行，等它还完
          requestAnimationFrame(deps.focusBar)
        },
      }
    }
  }
  watchAim()
  root.addEventListener('contextmenu', onMenu, true)
  for (const type of SWALLOW) root.addEventListener(type, onEvent, true)
  return () => {
    root.removeEventListener('contextmenu', onMenu, true)
    for (const type of SWALLOW) root.removeEventListener(type, onEvent, true)
  }
}

/** 最近一次右键落在哪条结果上；点在别处就是 `null` */
let aimed: { pick: () => void } | null = null
let watching = false

/** 每次右键先清掉上一次的：捕获从文档往下走，结果列表随后再把自己那条记上 */
function watchAim(): void {
  if (watching) return
  watching = true
  document.addEventListener('contextmenu', () => {
    aimed = null
  }, true)
}

/** 这次右键的块菜单要不要给「多选」 */
export const canPickAimed = (): boolean => aimed !== null

/** 从右键那一条开始多选 */
export function pickAimed(): boolean {
  if (!aimed) return false
  aimed.pick()
  return true
}

/** 链接、标签、块标上的 Ctrl＋点击另有意思（在新页签打开），不抢 */
const OWN_CLICK = 'a, button, input, select, textarea, [data-ref-to], [data-tag-id], [data-drag-for], [data-block-id][data-crumb-for], [data-grp-head]'

function beginsPick(e: Event, deps: RowPickDeps): boolean {
  if (!(e instanceof MouseEvent) || e.type === 'dragstart' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return false
  if (!(e.target instanceof Element) || e.target.closest(OWN_CLICK) || !deps.canBegin()) return false
  const targets = deps.targets()
  return pickedIdAt(e.target, (x) => targets.has(x)) !== null
}

/**
 * 点在哪条结果上。
 *
 * 大纲是扁平 DOM：展开的子块是结果行的**后续兄弟**，不在它里面，所以先往前找、再往外找。
 */
export function pickedIdAt(from: Element, target: (id: string) => boolean): string | null {
  for (let host = from.closest<HTMLElement>('[data-block-id]'); host; host = host.parentElement?.closest<HTMLElement>('[data-block-id]') ?? null) {
    let row: Element | null = host
    while (row) {
      const id = row.getAttribute('data-block-id')
      if (id !== null && target(id)) return id
      row = host.classList.contains('blk') ? row.previousElementSibling : null
    }
  }
  return null
}

/**
 * 键盘那一半：焦点在「已选 N 项」上，↑↓ 在结果间移动，空格或回车选，`Shift` 连选。
 * 移到哪条画一圈，并把那条的文字念出来（这一格是 `aria-live`）。
 */
export function bindPickKeys(
  bar: HTMLElement,
  body: HTMLElement,
  deps: { order: () => readonly string[]; pick: (id: string, extend: boolean) => void },
): void {
  bar.tabIndex = 0
  bar.setAttribute('aria-live', 'polite')
  bar.dataset.tip = t('ui.view.pickKeys')
  let at = ''
  const unmark = (): void => body.querySelectorAll('[data-pick-cursor]').forEach((el) => el.removeAttribute('data-pick-cursor'))
  bar.addEventListener('blur', () => {
    unmark()
    bar.removeAttribute('aria-label')
  })
  bar.addEventListener('keydown', (e) => {
    const order = deps.order()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const i = order.indexOf(at)
      const next = e.key === 'ArrowDown' ? Math.min(i + 1, order.length - 1) : Math.max(i - 1, 0)
      at = order[next] ?? ''
      unmark()
      const row = at === '' ? null : body.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(at)}"]`)
      const card = row?.classList.contains('blk') ? (row.closest<HTMLElement>('.sec') ?? row) : row
      card?.setAttribute('data-pick-cursor', '')
      card?.scrollIntoView({ block: 'nearest' })
      bar.setAttribute('aria-label', `${bar.textContent ?? ''} · ${(row?.textContent ?? '').trim().slice(0, 60)}`)
    } else if ((e.key === ' ' || e.key === 'Enter') && order.includes(at)) deps.pick(at, e.shiftKey)
    else return
    e.preventDefault()
    e.stopPropagation()
  })
}
