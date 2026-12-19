/**
 * 助手的视图开关：同一份会话可以有**两个独立落点**——右槽共享面板与中心「助手」标签页。
 *
 * 两个值互不推导：右上角助手按钮只回答「右槽侧面此刻该展开还是收起」，与中心助手标签页
 * 是否存在、是否激活无关；标签页开合由中心 tab 状态层（pages）管理，不在这个判据里。
 * 视图可以同时在两处显示同一会话；关闭一处不得把另一处一并收掉。
 */
export type AssistantSideAction = 'create' | 'show' | 'collapse'

export interface AssistantSideFacts {
  session: boolean
  /** 右槽共享面板此刻真的可见（会话在、侧面板处于展开意图、右槽槽开着） */
  sideVisible: boolean
  /** 中心助手标签页状态；列在这里只为表明判据不消费它（独立于右槽开关） */
  tabOpen?: boolean
  tabActive?: boolean
}

/** 右上角助手按钮/「助手」命令的下一步：无会话先建；侧面可见则收起，否则展开同一会话。 */
export function assistantSideToggleAction(f: AssistantSideFacts): AssistantSideAction {
  if (!f.session) return 'create'
  return f.sideVisible ? 'collapse' : 'show'
}
