/**
 * 图片属性画廊是否正在进行原生拖拽。
 *
 * 抽屉的重画有 60ms 防抖：刚写完值就被调度、恰好落进拖拽时间窗时，重画会替换
 * 正在拖的缩略图节点，浏览器随之取消拖拽。装配层看到这里为真就往后让一拍。
 */
let active = false

export function setAssetGalleryDragging(on: boolean): void {
  active = on
}

export function isAssetGalleryDragging(): boolean {
  return active
}
