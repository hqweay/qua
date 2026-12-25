/**
 * 挂载区 handler：加/摘/改名/换视图/固定派生。
 *
 * 命令面只做参数归一 —— 「这一栏写哪一格」由 `MountHost` 判（块宿主写库、
 * 日记宿主写设备状态），那是模型层的事，不属于命令面。
 */
import type { Handler } from '../../core/infra/ports.ts'
import { isDerivedSource, isQueryNode, readCardsLens, sortKeysOfRaw, type CalendarMode, type QueryNode } from '../../core/index.ts'
import type { QuerySpec } from '../../core/query/query.ts'
import { hostArg, S } from './shared.ts'

/** 派生栏的日历镜头：`null` 是清掉；形状不对返回 `undefined`（命令面拒绝）。 */
function calendarArgOf(
  raw: unknown,
): { dateBy: string; endBy?: string; pointBy?: string; mode?: CalendarMode } | null | undefined {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const shape = raw as { dateBy?: unknown; endBy?: unknown; pointBy?: unknown; mode?: unknown }
  const dateBy = shape.dateBy
  const endBy = shape.endBy
  const pointBy = shape.pointBy
  const mode = shape.mode
  if (typeof dateBy !== 'string' || dateBy === '') return undefined
  if (endBy !== undefined && (typeof endBy !== 'string' || endBy === '')) return undefined
  if (pointBy !== undefined && (typeof pointBy !== 'string' || pointBy === '')) return undefined
  const modeOk = mode === 'month' || mode === 'year' || mode === 'week' || mode === 'day'
  if (mode !== undefined && !modeOk) return undefined
  return {
    dateBy,
    ...(typeof endBy === 'string' ? { endBy } : {}),
    ...(typeof pointBy === 'string' ? { pointBy } : {}),
    ...(modeOk ? { mode: mode as CalendarMode } : {}),
  }
}

/** 派生栏的三个来源（`derived` 栏没有配置，固定成 local 时才用到） */

export const MOUNT_HANDLERS: Record<string, Handler> = {
  'core.mount/add-local': (a, app) => {
    const host = hostArg(a.host)
    const label = S(a.label).trim()
    const spec = a.spec as QuerySpec | undefined
    if (!host || !label || !spec || typeof spec !== 'object' || !spec.where) return false
    const view = S(a.view)
    // views 可带（「改条件」把本源默认列一起物化）；不带 ⇒ 缺省大纲，不补命名视图。
    // id 可带（占用内置栏稳定 id ⇒ 原地替换那一栏）；已占用 ⇒ 忽略，回退随机 id
    const views = Array.isArray(a.views) ? (a.views as Parameters<typeof app.addLocalTab>[3]) : []
    const id = S(a.id)
    return app.addLocalTab(host, label, spec, views, view, id !== '' ? id : undefined) !== ''
  },
  'core.mount/remove': (a, app) => {
    const host = hostArg(a.host)
    const tabId = S(a.tabId)
    if (!host || !tabId) return false
    return app.removeMountTab(host, tabId)
  },
  'core.mount/rename': (a, app) => {
    const host = hostArg(a.host)
    const tabId = S(a.tabId)
    if (!host || !tabId) return false
    return app.renameMountTab(host, tabId, S(a.label))
  },
  /** 挪一栏：`place` 只认 before／after，别的一律当 before（参数面不做枚举校验） */
  'core.mount/move': (a, app) => {
    const host = hostArg(a.host)
    const tabId = S(a.tabId)
    const targetId = S(a.targetId)
    if (!host || !tabId || !targetId) return false
    return app.moveMountTab(host, tabId, targetId, a.place === 'after' ? 'after' : 'before')
  },
  'core.mount/set-view': (a, app) => {
    const host = hostArg(a.host)
    const tabId = S(a.tabId)
    if (!host || !tabId) return false
    return app.setMountTabView(host, tabId, S(a.view))
  },
  /**
   * 派生栏的镜头：只传要改的那一格；`null` 是清掉。`where` 换掉整条默认规则，清掉就回到默认。
   */
  'core.mount/set-derived-lens': (a, app) => {
    const host = hostArg(a.host)
    const source = S(a.source)
    if (!host || !isDerivedSource(source)) return false
    const calendar = 'calendar' in a ? calendarArgOf(a.calendar) : undefined
    if (calendar === undefined && 'calendar' in a) return false
    const displayProps =
      'displayProps' in a
        ? a.displayProps === null
          ? null
          : Array.isArray(a.displayProps) && a.displayProps.every((x) => typeof x === 'string')
            ? [...a.displayProps]
            : undefined
        : undefined
    if (displayProps === undefined && 'displayProps' in a) return false
    const cards = 'cards' in a ? (a.cards === null ? null : readCardsLens(a.cards)) : undefined
    if (cards === undefined && 'cards' in a) return false
    if ('where' in a && a.where !== null && !isQueryNode(a.where)) return false
    return app.setDerivedLens(host, source, {
      ...('where' in a ? { where: a.where as QueryNode | null } : {}),
      ...('filter' in a ? { filter: a.filter === null ? null : (a.filter as QueryNode) } : {}),
      ...('sort' in a ? { sort: a.sort === null ? null : sortKeysOfRaw(a.sort) } : {}),
      ...('showPaths' in a ? { showPaths: a.showPaths === null ? null : a.showPaths !== false } : {}),
      ...(calendar !== undefined ? { calendar } : {}),
      ...(displayProps !== undefined ? { displayProps } : {}),
      ...(cards !== undefined ? { cards } : {}),
    })
  },
}
