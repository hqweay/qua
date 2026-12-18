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
import { OUTLINE_VIEW, viewNameOf, type ViewConfig } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { ViewOptionsMount } from '../../core/infra/ports.ts'
import { dirPickButton, setDirPickLabel, type OpenDirMenu } from '../chrome/dir-pick.ts'

export interface ViewTabData {
  views: readonly ViewConfig[]
  /** `''` ＝ 默认（无视图）；`'outline'` ＝ 显式大纲（子树成树）；其余＝命名视图 id */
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
  /** 视图名单是按块攒的目录（默认看法＋命名视图）：装配层开可搜索菜单 */
  openDirMenu: OpenDirMenu
}

export class ViewTab {
  readonly root: HTMLElement
  private readonly deps: ViewTabDeps
  private readonly select: HTMLButtonElement
  private readonly manageBtn: HTMLButtonElement
  private readonly optionsHost: HTMLElement
  private mount: ViewOptionsMount | null = null
  /** 轴面板的宿主身份（源＋激活视图）；变了就换面板，同一身份只重画 */
  private activeKey = ''
  private configKey = ''

  constructor(deps: ViewTabDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'viewtab'

    const bar = document.createElement('div')
    bar.className = 'viewtab-bar'
    const kicker = document.createElement('span')
    kicker.className = 'viewtab-kicker'
    kicker.textContent = t('ui.view.currentView')
    this.select = dirPickButton({
      className: 'ui-input viewtab-select',
      ariaLabel: t('ui.view.currentView'),
      label: t('ui.view.defaultView'),
      chevron: true,
      onOpen: (btn) => {
        const data = this.deps.read()
        this.deps.openDirMenu({
          trigger: btn,
          title: t('ui.view.currentView'),
          current: data.activeId,
          // 「默认」与「大纲（子树）」是两项：前者清掉 `_activeView`，后者写显式指针
          options: [
            { id: '', label: t('ui.view.defaultView') },
            { id: OUTLINE_VIEW, label: t('ui.view.outlineTree') },
            ...data.views.map((v) => ({ id: v.id, label: viewNameOf(v, (k) => t(`ui.view.kind.${k}`)) })),
          ],
          onPick: (id) => this.deps.switchTo(id),
        })
      },
    })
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
    const activeId =
      data.activeId === OUTLINE_VIEW || names.some((v) => v.id === data.activeId) ? data.activeId : ''
    const active = names.find((v) => v.id === activeId)
    setDirPickLabel(
      this.select,
      active
        ? viewNameOf(active, (k) => t(`ui.view.kind.${k}`))
        : activeId === OUTLINE_VIEW
          ? t('ui.view.outlineTree')
          : t('ui.view.defaultView'),
    )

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
