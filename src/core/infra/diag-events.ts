/**
 * 诊断事件的共享词汇 —— 渲染层与主进程都要判「这是什么错」，判据只写一份。
 *
 * 这里只有类型与纯函数：core 零 DOM，electron 也能 import。错误族从结构化字段
 * （`code`／错误类型）推出，绝不读 message 内容——message 会把用户笔记与路径带进日志。
 */
export type ErrorFamily = 'unknown' | 'io' | 'network' | 'parse' | 'assert' | 'budget'

/** 错误落在哪一层：前四个是主进程的历史词，后两个由渲染层经 preload 转进来。 */
export type ErrorWhere =
  | 'uncaught'
  | 'unhandled'
  | 'rejection'
  | 'window'
  | 'renderer-error'
  | 'renderer-rejection'

export const ERROR_FAMILIES: readonly ErrorFamily[] = ['unknown', 'io', 'network', 'parse', 'assert', 'budget']

export const ERROR_WHERES: readonly ErrorWhere[] = [
  'uncaught',
  'unhandled',
  'rejection',
  'window',
  'renderer-error',
  'renderer-rejection',
]

export function isErrorFamily(value: unknown): value is ErrorFamily {
  return typeof value === 'string' && (ERROR_FAMILIES as readonly string[]).includes(value)
}

export function isErrorWhere(value: unknown): value is ErrorWhere {
  return typeof value === 'string' && (ERROR_WHERES as readonly string[]).includes(value)
}

export function familyOf(e: unknown): ErrorFamily {
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code === 'string') {
    if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM' || code === 'ENOSPC' || code === 'EBUSY') return 'io'
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' || code === 'ECONNRESET') return 'network'
  }
  if (e instanceof SyntaxError) return 'parse'
  if (e instanceof TypeError || e instanceof RangeError) return 'assert'
  if (e instanceof Error && e.name === 'AssertionError') return 'assert'
  return 'unknown'
}
