/**
 * `AssetStorePort` —— 资产字节的唯一契约（纯类型，零运行时）。
 *
 * ## 为什么是「地址」而不是「字节」
 *
 * 正文只存 hash，不知道字节在库目录、IndexedDB 还是云端。渲染要的是一个能塞进
 * `<img src>` 的**地址**——不是一堆需要自己缓存、自己回收的字节。
 *
 * 上一版端口给的是 `get(): Blob`，于是每一个调用方都得自己发明一套缓存：
 * 按 hash 去重、建对象 URL、什么时候 revoke、同一份被多行引用时只发一次请求……
 * 那套东西现在住在**实现内部**（它才知道地址的生命周期）。
 *
 * ⇒ 端口只有三件事：写字节、一次拿全部索引、把 hash 变成一个地址。
 *   - Electron：`qua-asset://<hash>`，地址是常量，没有生命周期；
 *   - 浏览器：实现内部自己管 Blob URL（它自己 revoke 自己）。
 *
 * ## 三条硬口径
 *
 *   1. **内容寻址**：`put` 算 hash；同一份字节重复 `put` 幂等。
 *   2. **字节不进正文**：端口只返回元信息／地址，不把 bytes 塞回 run。
 *   3. **缺失是状态**：索引里没有 ⇒ `missing`；库打不开 ⇒ `unavailable`。
 *      两者不是一件事（前者去找文件，后者去修存储），别压成一个。
 */
import type { AssetDeleteResult, AssetMeta } from '../infra/assets.ts'

export interface AssetStorePort {
  /**
   * 写入一份字节，返回它的内容元信息。
   *
   * 实现负责算 hash、嗅 MIME、读尺寸、去重；失败必须 reject（配额/权限/坏字节），
   * 不许假装成功。`w/h` 对非视觉媒体可以缺。
   */
  put(blob: Blob): Promise<AssetMeta>

  /**
   * **按本机路径流式写入**（可选能力，只有桌面实现有）：整份文件不进渲染层内存，
   * 主进程流式读源文件并增量算 hash。web/粘贴这种没有路径的字节走 `put`。
   * 缺席 ⇒ 调用方按 `put` 的上限守卫（整份字节的内存账由调用方担）。
   */
  putByPath?(path: string): Promise<AssetMeta>

  /**
   * 一次拿全库资产元信息（随库装载一次）。
   *
   * 为什么不是「启动时扫一遍目录」：元信息是**内容属性**，它和正文住在同一个库里
   * （桌面版是 `qua.db` 的一行）。于是启动不必做一次 O(文件数) 的 `readdir`，
   * 也不必等字节读完才知道「这张图是不是图片、多大」——首帧就画对。
   *
   * 读失败必须 reject：「不知道有哪些资产」和「没有资产」不是一件事。
   */
  index(): Promise<AssetMeta[]>

  /**
   * 这份 hash **此刻**的地址；空串 ＝ 还没有（实现正在准备）。
   *
   * 同步：渲染是同步纯函数。拿不到地址时画文件 chip，等 `onAddressChange` 回来重画——
   * 那条延迟属于实现，不属于视图。
   */
  urlOf(hash: string): string

  /** 某个地址就绪／失效时回调（实现自己决定什么时候有事要说）。返回取消订阅。 */
  onAddressChange(fn: (hash: string) => void): () => void

  /**
   * 按 hash 删除库内资产的元信息、字节与随行派生记录（如 OCR 文本）。
   *
   * 只应由「确认无任何引用」的清理路径调用：端口不认识块森林，不能替调用方判引用。
   * 幂等（不存在的 hash 也算已删）；逐 hash 报告失败，允许下次按同一批 hash 重试。
   * 可选是为了让测试里的瘦端口不必实现删除；桌面与浏览器实现都提供。
   */
  delete?(hashes: readonly string[]): Promise<AssetDeleteResult>
}
