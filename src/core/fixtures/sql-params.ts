/**
 * 内置参数的写法（数据，不是界面文案）：它们写进块里、跟着库同步，换界面语言也要照样认，
 * 所以中英文两种写法始终同时有效，不走文案字典。
 */
export const SQL_PARAM_NAMES = { today: ['今天', 'today'], self: ['本块', 'self'], page: ['本页', 'page'] } as const
