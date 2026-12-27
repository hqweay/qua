/**
 * SQL 参数名里认得的写法（数据，不是界面文案）：它们写进块里、跟着库同步，换界面语言也要照样认，
 * 所以中英文两种写法始终同时有效，不走文案字典。
 */
export const SQL_PARAM_NAMES = { today: ['今天', 'today'], self: ['本块', 'self'], page: ['本页', 'page'] } as const

/** `:评分起`／`:评分止`：去掉词尾剩下的是字段名，控件跟着那个字段走 */
export const SQL_BOUND_SUFFIX = /_?(?:起|止|从|到|from|to|min|max)$/i

/** `:标签`：从标签里选 */
export const SQL_TAG_PARAMS: readonly string[] = ['标签', 'tag']

/** 不是字段、但名字说明它是一天：`:开始日期` */
export const SQL_DATE_PARAM = /(?:日期|date)$/i
