/**
 * **库内相对路径**的唯一形状判据（零依赖叶子）。
 *
 * 外部引用只存 `rootId + 相对路径`：相对路径不是绝对路径、没有 `..`／`.` 段、
 * 没有反斜杠。协议端与模型端必须逐字同解——一边收下、另一边 resol 到根外，
 * 就是静默越权。
 */
export function isSafeAssetRelPath(v: unknown): v is string {
  if (typeof v !== 'string' || v.trim() === '') return false
  if (v.startsWith('/') || v.includes('\\')) return false
  const parts = v.split('/')
  return parts.every((p) => p !== '' && p !== '.' && p !== '..')
}
