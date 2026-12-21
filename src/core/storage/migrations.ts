/**
 * 设备偏好的显式一次性迁移：旧落盘形状 → 当前形状。
 *
 * 只改形状，不做校验/兜底（那是 `normalizePrefs` 的事），也不碰库内容。
 * 每条步骤都按「输入旧形状 → 输出当前形状」写成纯函数；旧数据淘汰后，
 * 删掉对应步骤与 `normalizePrefs` 里唯一调用点即可，不留第二套读分支。
 */

/**
 * `calendar.weekNumbers`：旧 boolean → 当前 `'auto' | 'off'`。
 *
 * 旧默认 `false` 且整份设备偏好原样落盘，分不清「没改过」与「显式关闭」；
 * 统一迁到新默认 `'auto'`，以后显式关闭写 `'off'`（可区分）。
 */
function migrateCalendarWeekNumbers(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const prefs = raw as { calendar?: unknown }
  const calendar = prefs.calendar
  if (!calendar || typeof calendar !== 'object' || Array.isArray(calendar)) return raw
  const cal = calendar as Record<string, unknown>
  if (typeof cal.weekNumbers !== 'boolean') return raw
  return { ...prefs, calendar: { ...cal, weekNumbers: 'auto' } }
}

const PREF_MIGRATIONS: ReadonlyArray<(raw: unknown) => unknown> = [migrateCalendarWeekNumbers]

export function migratePrefs(raw: unknown): unknown {
  let out = raw
  for (const step of PREF_MIGRATIONS) out = step(out)
  return out
}

/**
 * 库字节（localStorage Workspace）的一次性形状迁移：旧版本 → 目标版本。
 *
 * v55 → v56：`RefRun` 新增互斥风味 `'tag'`（主动 Alt+Enter 的显式行内标签）。
 * 旧数据只可能带 `'#'` 或缺席，语义不变、无需改写任何字段；抬版本只为把写入
 * 口径对齐到当前形状（之后保存即写 v56），绝不作废旧库。
 * v56 → v57：`RefRun` 新增互斥风味 `'obj'`（`##` 默认 Enter 的显式实例胶囊引用）。
 * 旧数据仍只带 `'#'`/`'tag'`/缺席，语义不变、零改写；同样无损抬版。
 */
export function migrateWorkspace(raw: unknown, target: number): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const ws = raw as Record<string, unknown>
  if ((ws.version === 55 && target >= 56) || (ws.version === 56 && target >= 57)) {
    return { ...ws, version: target }
  }
  return raw
}
