/**
 * 拖一行到两行之间的缝里，落在哪一层。大纲、文档与目录共用这一份。
 *
 * 缝本身只允许一段层级：最浅要接得住下一行，最深到上一行（或它的第一个下级）。
 * 在这段里由横向位置挑：往右拖出一格就缩进，往左拖就退出来。
 */
export function landingDepth(o: {
  /** 缝上面那一行；没有 ⇒ null */
  prev: number | null
  /** 缝下面那一行（同一段里）；没有 ⇒ null */
  next: number | null
  /** 上面那一行收不收下级 */
  nests: boolean
  /** 最浅能到哪一层 */
  floor: number
  /** 横向位置换算成的层级（起拖时的层级 ＋ 横向挪了几格），可以是小数 */
  want: number
  /** 此刻开着的层级：手停在分界上轻微抖动时不来回翻 */
  held: number | null
}): number {
  const max = o.prev === null ? o.floor : Math.max(o.floor, o.prev + (o.nests || (o.next ?? -1) > o.prev ? 1 : 0))
  const min = Math.min(max, Math.max(o.floor, o.next ?? o.floor))
  const want = o.held !== null && Math.abs(o.want - o.held) < 0.62 ? o.held : Math.round(o.want)
  return Math.min(max, Math.max(min, want))
}
