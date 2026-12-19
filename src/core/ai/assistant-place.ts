/**
 * 助手的落点状态机：会话是一份，视图同时在**右槽共享面板**或**中心标签页**之一。
 *
 * 单实例视图由装配层搬动，不在两处各造一份；因此位置只能是闭集里的一个值，
 * 「同时挂在侧栏和标签页」「标签页关了位置还指着 tab」都不该能表示。
 */
export type AssistantPlace = 'hidden' | 'dock' | 'tab'

export type AssistantToggleAction = 'create' | 'collapse' | 'show-dock' | 'activate-tab'

export interface AssistantPlaceFacts {
  session: boolean
  place: AssistantPlace
  dockOpen: boolean
  tabExists: boolean
  tabActive: boolean
}

/**
 * 助手按钮/命令的下一步：
 * · 无会话 ⇒ 新建并落右槽；
 * · 右槽可见或助手标签页正激活 ⇒ 收起（只藏视图，不销毁会话）；
 * · 右槽在但被槽开关/档位藏起来 ⇒ 重新打开右槽；
 * · 助手标签页开着但不在前 ⇒ 切到那张 tab。
 */
export function assistantToggleAction(f: AssistantPlaceFacts): AssistantToggleAction {
  if (!f.session) return 'create'
  if (f.place === 'dock') return f.dockOpen ? 'collapse' : 'show-dock'
  if (f.place === 'tab') {
    if (!f.tabExists) return 'show-dock'
    return f.tabActive ? 'collapse' : 'activate-tab'
  }
  return 'show-dock'
}

/** 中心表面卸载（切走或关闭）后，助手位置的回退：标签页真的没了才回 hidden，否则留在 tab 等切回。 */
export function assistantPlaceAfterTabUnmount(place: AssistantPlace, tabExists: boolean): AssistantPlace {
  if (place !== 'tab') return place
  return tabExists ? 'tab' : 'hidden'
}
