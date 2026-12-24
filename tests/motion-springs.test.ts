/** 弹簧按时间走，不按帧数走；文件夹卡的姿态与 Quiet 同一组数。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrameClock, ROW_SPRING, advanceSpring, stepOffset } from '../src/core/infra/spring.ts'
import { CARD_H, CARD_W, DIP_KICK, LIB_SPRINGS, folderLift, frontPath, paperPose, pulled, springReachMs, type FolderPhase } from '../src/core/index.ts'

const settleMs = (frame: number): number => {
  let s = { x: 100, v: 0 }
  let ms = 0
  while (s.x !== 0 || s.v !== 0) {
    s = stepOffset(s, 0, frame / 1000)
    ms += frame
  }
  return ms
}

test('每帧 8ms 还是 200ms，落定用的时间都差不多（回归：长帧被截成 32ms，忙的时候拖成三秒慢镜头）', () => {
  for (const frame of [8, 16.7, 33, 60, 120, 200]) assert.ok(settleMs(frame) <= 420 + 2 * frame, `每帧 ${frame}ms 用了 ${settleMs(frame)}ms`)
})

test('同一段时间切成几帧，走到的地方一样；帧再长也不发散', () => {
  const walk = (frames: number, p = LIB_SPRINGS.dip) => {
    let s = { x: 1, v: 0 }
    for (let i = 0; i < frames; i++) s = advanceSpring(s, 0, p, 0.24 / frames)
    return s.x
  }
  assert.ok(Math.abs(walk(30) - walk(1)) < 1e-9)
  for (const p of [ROW_SPRING, LIB_SPRINGS.dip, LIB_SPRINGS.papers[0]]) assert.ok(Math.abs(advanceSpring({ x: 1, v: 0 }, 0, p, 1).x) < 0.01)
})

test('表：头一帧只算一帧，之后有多久算多久，离开太久封顶一秒', () => {
  const c = new FrameClock()
  c.start()
  assert.deepEqual([c.tick(5000), c.tick(5200), c.tick(90000)].map((x) => Math.round(x * 1000)), [17, 200, 1000])
})

const at = (open: number, mouth = 0, dip = 0): FolderPhase => ({ open, mouth, dip, papers: [open + 0.35 * mouth, open + 0.35 * mouth, open + 0.35 * mouth] })

test('文件夹卡：静止与悬停的姿态和 Quiet 一致，最前面那张纸从不歪', () => {
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≠ ${b}`)
  near(paperPose(0, at(0)).top, 0.16 * CARD_H)
  near(paperPose(1, at(0)).deg, 2.5)
  near(paperPose(2, at(0)).dx, -0.035 * CARD_W)
  near(paperPose(0, at(1)).top, 0.09 * CARD_H - 5)
  near(paperPose(1, at(1)).deg, 4.5)
  near(paperPose(2, at(1)).deg, -5.5)
  near(folderLift(at(1, 1)), -7)
  for (const p of [at(0), at(1), at(1, 1), at(0.5, 0.2, -0.1)]) assert.equal(paperPose(0, p).deg, 0)
})

test('前板：袋口张开时上沿往下压、两角向外张，底边留在卡里', () => {
  const nums = (d: string): number[] => d.match(/-?[\d.]+/g)!.map(Number)
  const [x0, y0] = nums(frontPath(at(0)).edge)
  const [x1, y1] = nums(frontPath(at(1, 1)).edge)
  assert.equal(x0, 0)
  assert.ok(x1! === -10 && y1! + 7 > y0!, `${x1} ${y1} ${y0}`)
  assert.ok(frontPath(at(0)).face.startsWith(frontPath(at(0)).edge))
})

test('三张纸依次升起，前一张先到；按下那一沉半秒内收住', () => {
  const [a, b, c] = LIB_SPRINGS.papers.map((p) => springReachMs(p))
  assert.ok(a! < b! && b! < c! && c! < 220, `${a} ${b} ${c}`)
  const s = advanceSpring({ x: 0, v: DIP_KICK.press }, 0, LIB_SPRINGS.dip, 0.06)
  assert.ok(s.x > 0.03)
  assert.ok(Math.abs(advanceSpring(s, 0, LIB_SPRINGS.dip, 0.5).x) < 0.01)
})

test('手上的纸靠近袋口被吸过去一截，停在前板上沿之上', () => {
  const folder = { left: 100, top: 100, width: 200, height: 240 }
  const paper = { w: 110, h: 123 }
  const home = { x: 145, y: 100 + 0.56 * 240 - 123 }
  assert.deepEqual(pulled(home, paper, folder), home)
  assert.ok(Math.abs(pulled({ x: 245, y: home.y }, paper, folder).x - 200) < 1e-9)
})
