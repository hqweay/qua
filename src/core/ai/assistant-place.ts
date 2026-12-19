/**
 * 右槽与 AI 助手的统一状态机（纯判据：不碰 DOM 与偏好）。
 *
 * 右槽只有一张脸：关着（`closed`）或普通卡片（`cards`）；助手不是页签，而是叠在右槽
 * 底态上的一层面板。进入助手时记下当时右槽的底态，退出助手原样恢复：
 *   · 从关着的槽点助手按钮 → 退出助手回到关槽（不留下空槽）；
 *   · 从开着的槽（普通卡片）点助手或从槽内面板菜单进入 → 退出助手回到普通卡片；
 *   · 右槽槽按钮是普通的开/关切换：关掉时助手让位，再开是普通卡片。
 * 中心「助手」标签页独立于这个状态机，开关它不改变右槽。
 */
export type AssistantSideBase = 'closed' | 'cards'

export type AssistantSideState = { active: false } | { active: true; base: AssistantSideBase }

export type AssistantSideCommand =
  /** 进入助手（用户入口/槽内面板菜单）：`slotVisible` ＝ 此刻右槽是否可见 */
  | { type: 'open'; slotVisible: boolean }
  /** 退出助手（退出键/Esc/助手按钮再次点击/配置模型/展开到中心） */
  | { type: 'close' }
  /** 同槽切到普通面板/页签：助手让位，右槽保持打开 */
  | { type: 'yield' }
  /** 右槽槽按钮切换：助手让位并翻转右槽可见性 */
  | { type: 'slot-toggle'; slotVisible: boolean }

export interface AssistantSideTransition {
  state: AssistantSideState
  /** 需要施加到右槽可见性上的动作；null ＝ 保持现状 */
  slot: 'open' | 'close' | null
}

export const assistantSideIdle: AssistantSideState = { active: false }

export function assistantSideReduce(state: AssistantSideState, cmd: AssistantSideCommand): AssistantSideTransition {
  switch (cmd.type) {
    case 'open':
      if (state.active) return { state, slot: cmd.slotVisible ? null : 'open' }
      return {
        state: { active: true, base: cmd.slotVisible ? 'cards' : 'closed' },
        slot: 'open',
      }
    case 'close':
      if (!state.active) return { state, slot: null }
      return { state: assistantSideIdle, slot: state.base === 'closed' ? 'close' : null }
    case 'yield':
      return { state: state.active ? assistantSideIdle : state, slot: null }
    case 'slot-toggle':
      return { state: assistantSideIdle, slot: cmd.slotVisible ? 'close' : 'open' }
  }
}
