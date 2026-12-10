/**
 * **阅读引擎的窄接口**：一个面，两个格式适配器。
 *
 * 阅读面（工具条／进度／选区浮条）只认这一份接口，不认识 PDF／EPUB：
 * 格式差异全部关在适配器里，`readerEngineOf` 是唯一分派点（同 `embedBodyOf` 的手法）。
 * 引擎包只许住 `view/reader/`（`arch-check` 有一条断言拦着）——它拿 DOM、拿字节，
 * 不是模型，也不许被 core／ui 反向依赖。
 */
import type { CiteLocator } from '../../core/relations/cite.ts'
import type { ReadingProgress } from '../../core/storage/prefs.ts'

/** 一处可以画在阅读面上的高亮：哪条摘录、在书里的哪个位置。 */
export interface CiteHit {
  blockId: string
  locator: CiteLocator
  /**
   * 区域摘录（资产块）而非文字摘录。区域矩形通常很大，常驻只描边不填底，
   * 否则会把整段正文盖上一层色。
   */
  region?: boolean
}

/** 一次区域框选的结果：定位、裁好的字节、父窗坐标里的落点（浮条锚）。 */
export interface RegionHit {
  locator: CiteLocator
  blob: Blob
  rect: DOMRect
}

/** 目录的一条（v1 只取标题与深度；没有 locator 的节点只做分组标题） */
export interface TocNode {
  title: string
  depth: number
  locator?: CiteLocator
  /**
   * 这一条落在第几页／第几节（PDF 页号、EPUB 节号）。
   * 只用于行尾提示与「跳完页码立刻对」；没有 locator 的分组头不给。
   */
  page?: number
}

/**
 * 引擎要的输入。
 *
 * `url` 是字节的**地址**（桌面 `qua-asset://<hash>`，web 是资产库给的对象 URL）——
 * 引擎不自己算 hash、不碰 IPC：它只需要一个能 fetch／读的地方。
 */
export interface ReaderEngineOptions {
  url: string
  /** 没读过时从哪里继续：第几页＋页内比例 */
  initial?: ReadingProgress
  /** 根字号倍率（只有流式排版读它；固定版式忽略）；缺省 1 */
  fontScale?: number
}

export interface ReaderEngine {
  /**
   * 总页数（`mount` 之后才有值；EPUB 没有「页」，返回章节数或 0）。
   *
   * 进度条的分母来自这里——**书卡不启引擎**，所以读到之后要把总页数写进进度格。
   */
  readonly pages: number
  /** 解析文档并把页面容器挂进宿主（宿主是面给的滚动区）。失败必须 reject。 */
  mount(host: HTMLElement): Promise<void>
  /** 跳到一处引用；`flash` 给一次短暂的定位高亮 */
  goTo(locator: CiteLocator, flash?: boolean): void
  /**
   * 一处 locator 对应的位置读数（不滚动、不写进度）。
   *
   * 程序化 `goTo` 刻意不派发进度，所以页码标签不会自己跟上；目录与出处回跳
   * 需要当场把标签写到目标位置，就靠这一份纯读数。
   */
  positionOf(locator: CiteLocator): ReadingProgress | null
  /** 恢复「读到哪」；与 `goTo` 分开：这条**不写回**进度，也不闪 */
  restore(progress: ReadingProgress): void
  /**
   * 当前选区变成一次摘录的输入；没有选区／选区不在书上 ⇒ `null`。
   * `rect` 是**父窗坐标系**里的矩形：EPUB 选区在 iframe 里，浮条不能拿父窗那条空选区定位。
   */
  selection(): { locator: CiteLocator; text: string; rect: DOMRect } | null
  /** 选区变化的通知源：PDF 在父文档，EPUB 在 iframe 文档（不冒泡到父窗） */
  onSelection(fn: () => void): () => void
  /**
   * 高亮命中变化：指针移到哪条摘录上（`null` = 离开/无命中；拖动中不报）。
   * 只作指针形信号用——正文流上指针常驻是常态，不据此弹任何浮层。
   * 命中判据归适配器：PDF 按页内归一化矩形、EPUB 按 Range 包含，重叠取最小者。
   */
  onCiteHover?(fn: (blockId: string | null) => void): () => void
  /**
   * 纯点击命中一条摘录（无修饰、位移未成选区时）：落点归阅读面（右槽定位）。
   * 拖动选字不触发；修饰键点击不触发（各有归属）。
   */
  onCiteActivate?(fn: (blockId: string) => void): () => void
  /** 清掉这一面的选区；摘录完成后用，不能只清父窗那条 */
  clearSelection(): void
  /** 重画全部高亮（创建摘录后调一次，不重挂文档） */
  paint(cites: readonly CiteHit[]): void
  /** 改根字号倍率（流式排版才有；固定版式不实现，面按能力显隐控件） */
  setFontScale?(scale: number): void
  /**
   * 进入一次区域框选（固定版式才有）。用户取消、拖得太小或裁图失败 ⇒ `null`。
   * 框选期间文本层让路；一次只框一块，松手即结束模式。
   */
  pickRegion?(): Promise<RegionHit | null>
  /**
   * 从一次已经开始的指针按下起拖（修饰键拖动）：点不在任何页上、或已有框选在进行 ⇒ 同步 `null`。
   * 与 `pickRegion` 同一份会话语义，只是拖拽面只盖起点那一页，起点由调用方给。
   */
  pickRegionAt?(x: number, y: number, pointerId: number): Promise<RegionHit | null> | null
  /** 取消正在进行的框选（拖动中或等待裁图）；没有则无操作 */
  cancelRegionPick?(): void
  /** 目录；没有目录 ⇒ 空数组 */
  outline(): Promise<TocNode[]>
  /** **用户自己滚动**时报告位置（程序化 `goTo`／`restore` 不报告） */
  onProgress(fn: (p: ReadingProgress) => void): () => void
  destroy(): void
}
