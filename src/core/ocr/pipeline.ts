/**
 * OCR 管线的**常量**：`text = f(sha256(bytes), rev)` 里那个 `f` 的全部数值。
 *
 * 为什么单独一份、且单独成文件：`OCR_REV` 由「模型字节 ＋ 这份文件逐字节」哈希生成
 * （`scripts/gen-ocr-rev.mjs`）。改这里任何一个数值都会换 rev ⇒ 存量结果整体失效、
 * 后台按缺口游标逐行补算。**不要**在 worker 里就地写魔数：写在别处就绕过了 rev，
 * 换一个阈值之后新旧文本混在同一列里，谁都不知道哪份是哪份。
 *
 * 数值来源（真实截图实测 ＋ 官方模型卡）：
 *   · 输入策略 = 只缩宽到 2560、高超过 2560 纵向切块（tile 高 2560、重叠 160、
 *     边缘 margin 48、归一化文本去重 8 行）—— 长边缩放会把 1040×16380 压成 160 宽；
 *   · det 归一化 = 官方 ImageNet mean/std（通道序已是 BGR，gutenye 默认 no-mean）；
 *   · 行过滤（`mean < 0.5` 丢弃）是**搜索层的判断**，不属于模型；放这里因为它同样改文本。
 */

/** 只缩宽、不缩长边：宽超过它的图按比例缩小（高不超过 tile 时单块） */
export const OCR_MAX_WIDTH = 2560

/** 分块高度；普通图（高 ≤ 它）单块，行为与不分块一致 */
export const OCR_TILE_HEIGHT = 2560

/** 相邻块的重叠像素：块边界上的整行会同时落进两块，靠 margin＋去重合并 */
export const OCR_TILE_OVERLAP = 160

/** 块边缘多少像素内的行不认（交给邻块按中心线归属），值 = 重叠的一半以上 */
export const OCR_TILE_MARGIN = 48

/** 归一化文本去重窗口（行）：同一行在重叠区出现两次，只留一次 */
export const OCR_DEDUPE_WINDOW = 8

/** 端口给的行还要过一次这个阈值才算可搜索文本（core 独占的判据） */
export const OCR_MIN_CONFIDENCE = 0.5

/**
 * det 输入的归一化（官方 yml 的 NormalizeImage；gutenye 默认是 0/1）。
 * 导出值整体进 `OCR_REV` 的哈希，删掉会改变 rev、触发存量 OCR 重算。
 */
export const OCR_DET_MEAN = [0.485, 0.456, 0.406] as const
export const OCR_DET_STD = [0.229, 0.224, 0.225] as const

/**
 * EP 顺序：WebGPU 优先、WASM 回退。实测两者在 4 张图上文本逐行一致
 * ⇒ 共用同一个 `ocr_rev`（换 EP 不必全表重算）。无 GPU 时 ORT 自己回退。
 */
export const OCR_EXECUTION_PROVIDERS = ['webgpu', 'wasm'] as const
