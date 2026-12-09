/**
 * 剪贴板里的**文件**（不看 `clipboardData.files`，只走跨平台稳定的 `items`）。
 *
 * 为什么不再只认图片：入库准入表已经把 PDF／EPUB 收进来了，而「按入口各写一遍
 * 能收什么」的必然结果是「选文件能收、粘贴静默丢掉」——用户按了粘贴，什么都没发生。
 * 这里**不再筛类型**：`kind === 'file'` 的项全部交上去，由入库那唯一一处
 * 按字节嗅探并给出明确拒绝（`putAssetBlob`）。多交一份字节比静默丢一份便宜。
 *
 * 为什么单独成文件：正文粘贴与属性值粘贴是两条落点，但「从剪贴板认出文件」
 * 只有这一条判据；抄第二份迟早出现「正文能贴、属性格贴不进去」的分叉。
 */
export function clipboardAssetFiles(dt: DataTransfer | null): File[] {
  if (!dt) return []
  const out: File[] = []
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== 'file') continue
    const f = item.getAsFile()
    if (f) out.push(f)
  }
  return out
}
