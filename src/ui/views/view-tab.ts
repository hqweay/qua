/**
 * **抽屉里的「视图」页**：当前视图切换 + 管理入口 + 轴面板宿主。
 *
 * 它不拥有配置，也不重画轴：配置仍由 `ViewOptionsPanel` 现读现写（同一个命令面）。
 * 这里只做三件事——告诉用户「正在配哪张视图」、把视图集合的切换落到
 * `core.view/set-active`、以及把一个宿主交给装配层去挂轴面板。
 *
 * 轴面板**延迟挂载**：抽屉默认开在「属性」，只有真的切到「视图」才构造它；
 * 否则每次开属性抽屉都会算一遍查询命中/候选（那是另一个面的成本）。
 */
import { viewNameOf, type ViewConfig } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { ViewOptionsMount } from '../../core/infra/ports.ts'
import { pickOne } from '../chrome/pick-one.ts'

export interface ViewTabData {
  views: readonly ViewConfig[]
  /** `''` ＝ 默认大纲 */
  activeId: string
  /** 源/块身份：源换了（query ↔ children）要换一份轴 */
  sourceKey: string
  /** 当前生效配置的指纹：外部改了轴（管理菜单的切片/页签方向）时重画 */
  configKey: string
}

export interface ViewTabDeps {
  read: () => ViewTabData
  switchTo: (viewId: string) => void
  manage: (anchor: DOMRect, trigger: HTMLElement) => void
  mount: (host: HTMLElement) => ViewOptionsMount
}

export class ViewTab {
  readonly root: HTMLElement
  private readonly deps: ViewTabDeps
  private readonly select: HTMLSelectElement
  private readonly manageBtn: HTMLButtonElement
  private readonly optionsHost: HTMLElement
  private mount: ViewOptionsMount | null = null
  /** 轴面板的宿主身份（源＋激活视图）；变了就换面板，同一身份只重画 */
  private activeKey = ''
  private configKey = ''
  private viewsKey = ''

  constructor(deps: ViewTabDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'viewtab'

    const bar = document.createElement('div')
    bar.className = 'viewtab-bar'
    const kicker = document.createElement('span')
    kicker.className = 'viewtab-kicker'
    kicker.textContent = t('ui.view.currentView')
    this.select = pickOne({
      className: 'ui-input viewtab-select',
      ariaLabel: t('ui.view.currentView'),
      options: [],
      value: '',
    })
    this.select.addEventListener('change', () => this.deps.switchTo(this.select.value))
    this.manageBtn = document.createElement('button')
    this.manageBtn.type = 'button'
    this.manageBtn.className = 'ui-btn viewtab-manage'
    this.manageBtn.textContent = t('ui.view.manage')
    this.manageBtn.addEventListener('click', () => {
      this.deps.manage(this.manageBtn.getBoundingClientRect(), this.manageBtn)
    })
    bar.append(kicker, this.select, this.manageBtn)

    const hint = document.createElement('div')
    hint.className = 'viewtab-hint'
    hint.textContent = t('ui.view.tabHint')

    this.optionsHost = document.createElement('div')
    this.optionsHost.className = 'viewtab-options'

    this.root.append(bar, hint, this.optionsHost)
  }

  /**
   * 现读并同步。**不**每次 store 变化都重画轴：
   * 轴面板自己的写会走内部 refresh；这里只在「换了一张视图/源」时换面板，
   * 或在外部改了当前配置且焦点不在轴里时补一次重画。
   */
  sync(): void {
    const data = this.deps.read()
    const names = data.views
    const viewsKey = names.map((v) => `${v.id}:${viewNameOf(v, (k) => t(`ui.view.kind.${k}`))}`).join('|')
    if (viewsKey !== this.viewsKey) {
      this.viewsKey = viewsKey
      const options: HTMLOptionElement[] = []
      const add = (value: string, label: string): void => {
        const o = document.createElement('option')
        o.value = value
        o.textContent = label
        options.push(o)
      }
      add('', t('ui.view.outline'))
      for (const v of names) add(v.id, viewNameOf(v, (k) => t(`ui.view.kind.${k}`)))
      this.select.replaceChildren(...options)
    }
    const activeId = names.some((v) => v.id === data.activeId) ? data.activeId : ''
    if (this.select.value !== activeId) this.select.value = activeId

    const activeKey = `${data.sourceKey}|${activeId}`
    if (activeKey !== this.activeKey) {
      this.mount?.dispose()
      this.mount = this.deps.mount(this.optionsHost)
      this.activeKey = activeKey
      this.configKey = data.configKey
      return
    }
    if (data.configKey !== this.configKey) {
      this.configKey = data.configKey
      // 焦点在轴里时由面板自己的写路径 refresh；从管理菜单等外部改的才补画
      if (!this.optionsHost.contains(document.activeElement)) this.mount?.render()
    }
  }

  dispose(): void {
    this.mount?.dispose()
    this.mount = null
    this.root.remove()
  }
}
