/**
 * 剪贴板里的图片文件（只认 `image/*` 的 item）。
 *
 * 为什么不看 `clipboardData.files`：它在某些平台上是空的（只有 items 里有），
 * 而 items 是唯一跨平台稳定的入口。`getAsFile()` 返回 `null` 的项直接跳过。
 *
 * 为什么单独成文件：正文粘贴与属性值粘贴是两条落点，但「从剪贴板认出图片」
 * 只有这一条判据；抄第二份迟早出现「正文能贴、属性格贴不进去」的分叉。
 */
export function clipboardImageFiles(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const out: File[] = []
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const f = item.getAsFile()
    if (f) out.push(f)
  }
  return out
}
