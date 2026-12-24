/**
 * **下次什么时候复习**：FSRS 的唯一落脚处（`arch-check` 拦别处引用 `ts-fsrs`）。
 *
 * 换算法、升版本只改这一个文件；外面只认识 `Review` 与 `MemoryState`。
 */
import { State, createEmptyCard, fsrs, type Card as FsrsCard, type FSRS, type Grade as FsrsGrade } from 'ts-fsrs'
import { dateOfMs, dayStartMs, shiftISO } from '../identity/journal.ts'
import type { MemoryState, RecallGrade, Review } from './record.ts'

const PHASE: Readonly<Record<State, MemoryState['phase']>> = {
  [State.New]: 'learning',
  [State.Learning]: 'learning',
  [State.Review]: 'review',
  [State.Relearning]: 'relearning',
}
const STATE: Readonly<Record<MemoryState['phase'], State>> = {
  learning: State.Learning,
  review: State.Review,
  relearning: State.Relearning,
}

const engines = new Map<number, FSRS>()
function engineOf(retention: number): FSRS {
  let e = engines.get(retention)
  if (!e) {
    // 微调天数：同一天学的一批卡不会永远挤在同一天到期；种子取自卡片状态，两台设备算出同一个数
    e = fsrs({ request_retention: retention, enable_fuzz: true })
    engines.set(retention, e)
  }
  return e
}

function toFsrs(m: MemoryState | undefined, last: number | undefined, now: number): FsrsCard {
  if (!m) return createEmptyCard(new Date(now))
  return {
    due: new Date(m.due),
    stability: m.stability,
    difficulty: m.difficulty,
    elapsed_days: 0,
    scheduled_days: m.days,
    learning_steps: m.step,
    reps: m.reps,
    lapses: m.lapses,
    state: STATE[m.phase],
    last_review: new Date(last ?? now),
  }
}

/** 评一次之后的状态。`last` 是上一次评分的时刻 */
export function gradeMemory(
  before: MemoryState | undefined,
  last: number | undefined,
  grade: RecallGrade,
  now: number,
  retention: number,
): MemoryState {
  const { card } = engineOf(retention).next(toFsrs(before, last, now), new Date(now), grade as FsrsGrade)
  return {
    due: card.due.getTime(),
    stability: card.stability,
    difficulty: card.difficulty,
    phase: PHASE[card.state],
    step: card.learning_steps,
    days: card.scheduled_days,
    reps: card.reps,
    lapses: card.lapses,
  }
}

/** 一张卡此刻的进度：最后一次记录是哪条、记忆状态如何 */
export interface CardProgress {
  last?: Review
  memory?: MemoryState
}

const byTime = (a: Review, b: Review): number => a.at - b.at || (a.id < b.id ? -1 : 1)

/**
 * 一张卡的记录 → 此刻的进度。
 *
 * 平时直接信最后一条：全量重算会让「改一次目标记住率」悄悄改掉所有旧卡的到期日。
 * 只有记录接不上（两台设备离线各评过）时，才从断开处按时间重放。
 */
export function progressOf(reviews: readonly Review[], retention: number): CardProgress {
  if (reviews.length === 0) return {}
  const list = [...reviews].sort(byTime)
  const last = list[list.length - 1]!
  const cut = list.findIndex((r, i) => i > 0 && r.prev !== list[i - 1]!.id)
  if (cut < 0) return { last, ...(last.after ? { memory: last.after } : {}) }
  let memory = list[cut - 1]!.after
  let at = list[cut - 1]!.at
  for (const r of list.slice(cut)) {
    memory = r.grade === 0 ? undefined : gradeMemory(memory, at, r.grade, r.at, retention)
    at = r.at
  }
  return { last, ...(memory ? { memory } : {}) }
}

/**
 * 这张卡从什么时候起算「该复习」。
 *
 * 隔天的卡按**天**算：昨晚十点学的，今天一早就能复习，不必等到今晚十点。
 * 当天内的学习步骤（一分钟、十分钟）才按时刻算。
 */
export function dueFrom(m: MemoryState): number {
  return m.days >= 1 ? dayStartMs(dateOfMs(m.due)) : m.due
}

/** 今天（含）之内会到期吗；学习中的卡也算进今天的数 */
export function isDueToday(m: MemoryState, now: number): boolean {
  return dueFrom(m) < dayStartMs(shiftISO(dateOfMs(now), 1))
}
