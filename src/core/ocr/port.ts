/**
 * OCR 端口：**行 ＋ 置信度**，位置可换。
 *
 * 端口只回答「图里有哪些行、各自多可信」；「什么算可搜索文本」（过滤与 join）
 * 是搜索层的判断，住 `text.ts`（可单测、口径一份）。模型不该决定什么进索引。
 *
 * 输入是资产的**地址**（`qua-asset://<hash>`）而不是字节：桌面宿主按 hash 供字节，
 * 取字节／解码／缩放／推理全在 worker 里（主线程不碰像素）。
 */
export interface OcrLine {
  text: string
  /** gutenye 的 `mean`：这一行的识别置信度（0..1） */
  confidence: number
}

export interface OcrPort {
  /**
   * 认一张图。串行调用（一次一张）；失败 reject —— **不要**把失败翻译成空文本：
   * 空串的语义是「算过、确实没有字」，写成空等于冒充完成、此后不再重试。
   */
  recognize(url: string): Promise<OcrLine[]>
  /**
   * 认一张**内存里的图**（阅读面框选裁出的字节）：没有资产地址、不入索引。
   * 与 `recognize` 共用同一引擎与串行队列；失败同样 reject，不翻译成空串。
   */
  recognizeBytes(bytes: ArrayBuffer): Promise<OcrLine[]>
  dispose(): void
}
