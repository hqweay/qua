/**
 * 对象 URL 的**唯一产地与归还处**。
 *
 * 资产库按 hash 缓存地址，EPUB 阅读器按一本书的生命周期临时建资源地址；两者都经这里，
 * 机检才能钉住「谁建谁还」而不是靠每个调用方自觉。回收的责任仍归调用方：
 * 资产库按库缓存不回收，阅读器在 `destroy()` 里逐条归还。
 */
export function createBlobUrl(blob: Blob): string {
  return URL.createObjectURL(blob)
}

export function revokeBlobUrl(url: string): void {
  URL.revokeObjectURL(url)
}
