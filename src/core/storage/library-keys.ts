/**
 * **库 `settings` 表里那份「跟库走的视图状态」的键与读法**（零依赖叶子）。
 *
 * ## 为什么单独一个文件
 *
 * 桌面主进程要回答「这个库同步到哪」——那一格住在库的 `settings` 表里、由渲染层写
 * （`device.ts` 的 `createDeviceStore`）。而主进程的准入白名单只放零依赖叶子：
 * 直接 import `device.ts` 会把整张设备状态（prefs／dock／views）拖进主进程，
 * 那等于让主进程学一遍视图语义。
 *
 * ⇒ 键名与「这一格怎么读」住在这里，两个进程共读同一份：
 *   `device.ts` 取键，主进程取键 ＋ 解析。两份各写一份的话，改名只改一边时
 *   不会报错——症状是同步静默退回「还没选连接器」。
 */

/**
 * 库的 `settings` 表里，**跟库走的那份视图状态**的键（一份 JSON）。
 *
 * 与 `DEVICE_KEY` 一样是**固定值**：原型期不做旧数据迁移，换键＝库布局与连接器选择静默消失。
 */
export const LIBRARY_STATE_KEY = 'view-state'

/**
 * 从那份视图状态里读「**这个库同步到哪**」（连接器 id）。
 *
 * 三种「未选」都归同一个答案：没有这份设置、不是对象、字段缺失／空串／不是字符串。
 * 「选了但解析不到那条记录」是另一件事，由 `resolveConnector` 报 `missing`——
 * 两个状态对用户不同（「还没选」vs「那条连接器被删了」），不能在这里压平。
 */
export function syncConnectorInLibraryState(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const id = (parsed as { syncConnector?: unknown }).syncConnector
  return typeof id === 'string' && id !== '' ? id : undefined
}
