/**
 * 空白页签（新页签）的起步动作：四条既有命令，不新造动作。
 *
 * 表里只存命令 id 与顺序；名字与图标从命令声明现取、键位提示从绑定表现取——
 * 在这里再抄一份文案／图标／快捷键就会与命令面各说各话。
 */
export const NEW_TAB_ACTIONS = [
  'core.page/new',
  'core.journal/today',
  'core.search/open',
  'core.command-palette/show',
] as const

export type NewTabActionCommand = (typeof NEW_TAB_ACTIONS)[number]
