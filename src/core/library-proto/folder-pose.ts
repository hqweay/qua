/**
 * 文件夹卡这一刻长什么样（纯数值，无 DOM）：几根弹簧的进度 → 背板、三张纸、玻璃前板的位置。
 *
 * 姿态与 Quiet 的文件夹卡同一组数。要点有三：
 *   · 前板不翻转：顶边往下压、两只上角向外张，像袋口朝人这边松开；
 *   · 最前面那张纸任何时候都不歪，歪的是后面两张，字才读得了；
 *   · 整只跟着纸一起浮起几像素，按下与放进东西时先沉一下再弹回。
 *
 * 坐标系固定 200 × 240（卡一律 5:6），画的时候整体缩放。
 */
export const CARD_W = 200
export const CARD_H = 240

export interface FolderPhase {
  /** 悬停：纸升起、前板松开 */
  open: number
  /** 有东西悬在上面：袋口张得更大 */
  mouth: number
  /** 按下／放进去的那一沉（可正可负，停在 0） */
  dip: number
  papers: readonly [number, number, number]
}

/** 一张纸：中心的横向偏移与顶边（卡坐标）、角度 */
export interface PaperPose {
  dx: number
  top: number
  deg: number
}

export const PAPER_W = 0.8 * CARD_W
export const PAPER_H = 0.64 * CARD_H

/** 静止／悬停时挪多少／袋口张开时再挪多少：横向按卡宽、纵向按卡高、角度 */
const PAPER = [
  { rest: [0, 0.16, 0], rise: [0, -0.07, 0], part: [0, -0.03, 0] },
  { rest: [0.03, 0.135, 2.5], rise: [0.03, -0.055, 2], part: [0.01, -0.02, 1.5] },
  { rest: [-0.035, 0.115, -3], rise: [-0.03, -0.05, -2.5], part: [-0.01, -0.02, -1.5] },
] as const

export const folderLift = (p: FolderPhase): number => -5 * p.open - 2 * p.mouth + 3 * p.dip

export function paperPose(i: 0 | 1 | 2, p: FolderPhase): PaperPose {
  const { rest, rise, part } = PAPER[i]
  const at = (k: 0 | 1 | 2): number => rest[k] + rise[k] * p.papers[i] + part[k] * p.mouth
  return { dx: at(0) * CARD_W, top: at(1) * CARD_H + folderLift(p), deg: at(2) }
}

const R = 18
const TAB_H = 0.06 * CARD_H
const n = (x: number): string => String(Math.round(x * 100) / 100)

/** 背板：左上角一枚页签 */
export function backPath(lift: number): string {
  const [w, h, top, tab] = [CARD_W, CARD_H + lift, TAB_H + lift, 0.4 * CARD_W]
  return [
    `M0 ${n(h - R)}V${n(lift + R)}Q0 ${n(lift)} ${R} ${n(lift)}H${n(tab - 22)}`,
    `C${n(tab - 6)} ${n(lift)} ${n(tab - 2)} ${n(top)} ${n(tab + 14)} ${n(top)}H${w - R}`,
    `Q${w} ${n(top)} ${w} ${n(top + R)}V${n(h - R)}Q${w} ${n(h)} ${w - R} ${n(h)}H${R}Q0 ${n(h)} 0 ${n(h - R)}Z`,
  ].join('')
}

/** 前板：`edge` 是迎光的上沿，`face` 是整块 */
export function frontPath(p: FolderPhase): { edge: string; face: string } {
  const lift = folderLift(p)
  const lean = CARD_H * (0.03 * p.open + 0.045 * p.mouth + 0.05 * p.dip)
  const inset = -(3 * p.open + 7 * p.mouth)
  const [w, h] = [CARD_W, CARD_H + lift]
  const yl = 0.49 * CARD_H + lean + lift
  const yr = 0.54 * CARD_H + lean + lift
  const step = 0.44 * CARD_W
  const edge = [
    `M${n(inset)} ${n(yl + R)}Q${n(inset)} ${n(yl)} ${n(inset + R)} ${n(yl)}H${n(step - 16)}`,
    `C${n(step + 6)} ${n(yl)} ${n(step + 6)} ${n(yr)} ${n(step + 26)} ${n(yr)}`,
    `H${n(w - inset - R)}Q${n(w - inset)} ${n(yr)} ${n(w - inset)} ${n(yr + R)}`,
  ].join('')
  return { edge, face: `${edge}L${w} ${n(h - R)}Q${w} ${n(h)} ${w - R} ${n(h)}H${R}Q0 ${n(h)} 0 ${n(h - R)}Z` }
}

/** 手上那张纸离袋口多近就被吸过去多少：停在前板上沿之上 */
export const PULL = 0.45
export function pulled(at: { x: number; y: number }, paper: { w: number; h: number }, folder: { left: number; top: number; width: number; height: number }): { x: number; y: number } {
  const x = folder.left + folder.width / 2 - paper.w / 2
  const y = folder.top + 0.56 * folder.height - paper.h
  return { x: at.x + (x - at.x) * PULL, y: at.y + (y - at.y) * PULL }
}
