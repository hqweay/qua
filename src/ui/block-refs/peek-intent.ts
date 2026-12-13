/**
 * hover 预览的意图时序。
 *
 * 正文引用（块链接／行内标签／实例）是**扫读路过的面**：只有指针停住才算「想看」，
 * 所以隐式开面从**最后一次移动**起算（dwell），而不是从进入起算。扫过不弹，
 * 停住才弹——这是「路过」与「想看」的分界，不是把延迟调大一点。浮面开着时
 * 换目标走同一把尺（停住才切）：速度只按意图通道分（隐式停住／显式零等待），
 * 不按「上一张开没开着」分——后者直切会让路过的引用偷走内容。
 *
 * 行尾引用数徽标是**专职入口**：用户是瞄准它去的，保留更短的进入延迟，不等停住。
 * 备注 tooltip 也不在此列：那是说明型提示，延迟更短，两个问题不该绑在一起改。
 *
 * 显式修饰键（⌘/Ctrl）另走一条零等待通道：按住它指向任何 `data-ref-to`
 * （含行尾标签 chip）都是明确意图，不必等。Shift 不在此列——它是「看反链那一面」，
 * 不是「现在就要看」。
 */
/** 正文引用的隐式开面：指针停住这么久才开（移动会重新计时） */
export const PEEK_REF_SHOW_DELAY = 600
/** 行尾徽标这类专职入口：进入即计时，保持轻快 */
export const PEEK_CHIP_SHOW_DELAY = 300
/** 显式修饰键：下一拍就开（不等待，只避开同一事件内的重入） */
export const PEEK_EXPLICIT_DELAY = 0
/** 离开锚点后的穿缝宽限：够指针从引用移进浮面 */
export const PEEK_HIDE_GRACE = 300
/** 停住判定：指针在锚点内移动超过这么多 CSS px，就重排隐式计时 */
export const PEEK_DWELL_SLOP = 3

/**
 * 「现在就要看」的显式修饰键。平台各自的主修饰键都认——不在这里分平台，
 * 免得同一句规则在 tip 与 hover 委托两处各写一遍。
 */
export function peekModifierHeld(e: { metaKey?: boolean; ctrlKey?: boolean }): boolean {
  return e.metaKey === true || e.ctrlKey === true
}
