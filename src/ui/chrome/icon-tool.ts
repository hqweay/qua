/**
 * 结果右上角的一颗图标：没有字，悬停与读屏都念得出它是什么、此刻是什么状态。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'

export function iconTool(cls: string, onClick?: (btn: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `${cls} qv-tool`
  if (onClick) b.addEventListener('click', () => onClick(b))
  return b
}

export function refreshTool(cls: string, onClick?: (btn: HTMLButtonElement) => void): HTMLButtonElement {
  const b = iconTool(cls, onClick)
  paintIconTool(b, { icon: 'lucide:rotate-ccw', tip: t('ui.query.refresh') })
  b.addEventListener('mousedown', (e) => e.preventDefault())
  return b
}

/** 换图标／文案／亮灭；没变不碰 DOM（抬头每条库通知都会来） */
export function paintIconTool(b: HTMLButtonElement, o: { icon: string; tip: string; on?: boolean }): void {
  const key = `${o.icon}|${o.tip}|${o.on === true ? 1 : 0}`
  if (b.dataset.toolKey === key) return
  b.dataset.toolKey = key
  b.replaceChildren()
  renderIcon(b, o.icon, 'circle-help')
  b.setAttribute('aria-label', o.tip)
  b.dataset.tip = o.tip
  if (o.on === true) b.dataset.active = '1'
  else delete b.dataset.active
}
