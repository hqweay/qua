/**
 * **机器接口的行内内容入参**（`update-block` 的 `content`）：把外部传来的 Run[] 校验成可落库的形状。
 *
 * 这是「读写同构」的写侧闸门：`get-block` 读出的 `content` 原样写回必须逐字节不变，写坏的
 * run 整单拒收（错误带路径）。形状判据与 `core/model/runs.ts` 的 `Run` 同源，不另立一套
 * 对外方言；归一化（合并相邻同形 text、marks 定序、asset/math 剥 marks）仍走 `normalizeRuns`，
 * 这里只做「接不接受 + 给新建原子 run 补身份」。
 *
 * 未知 `t` 是前向兼容出口：原样透传，但必须自带非空 `id`（宿主不认识它，不能代发身份）。
 */
import { isAssetHash } from '../infra/assets.ts'
import { uuidv7Hex } from '../model/ids.ts'
import { isRefFlavor } from '../model/ref-flavor.ts'
import {
  CARD_DIRS,
  COLOR_SLOTS,
  MARK_KINDS,
  isColorMarkValue,
  normalizeRuns,
  type Run,
} from '../model/runs.ts'
import { checkExternalUrl } from '../relations/link.ts'

export type ParsedApiContent = { ok: true; runs: Run[] } | { ok: false; message: string }

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const RUN_KEYS: Record<string, readonly string[]> = {
  text: ['t', 'v', 'marks', 'cloze'],
  ref: ['t', 'id', 'to', 'flavor', 'label', 'anchor', 'date', 'marks', 'cloze'],
  link: ['t', 'id', 'v', 'url', 'title', 'marks', 'cloze'],
  asset: ['t', 'id', 'asset', 'label', 'cloze'],
  math: ['t', 'id', 'tex', 'display', 'cloze'],
  card: ['t', 'id', 'dir'],
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const isDateStr = (s: string): boolean => DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00`))

function checkKeys(raw: Record<string, unknown>, allowed: readonly string[], at: string, t: string): string | null {
  for (const key of Object.keys(raw)) {
    if (raw[key] === undefined) continue
    if (!allowed.includes(key)) return `${at}.${key}: unknown key for run kind "${t}"`
  }
  return null
}

/** marks 严格判：布尔轴只能是 true，值轴只能是板槽名或 hex。坏值不静默剥（与 normalizeRuns 的分工）。 */
function checkMarks(v: unknown, at: string): string | null {
  if (v === undefined) return null
  if (!isRecord(v)) return `${at} must be an object`
  for (const key of Object.keys(v)) {
    const val = v[key]
    if (val === undefined) continue
    if (!(MARK_KINDS as readonly string[]).includes(key)) {
      return `${at}.${key}: unknown mark (allowed: ${MARK_KINDS.join(', ')})`
    }
    if (key === 'ink' || key === 'bg') {
      if (!isColorMarkValue(val)) {
        return `${at}.${key} must be a color slot (${COLOR_SLOTS.join('|')}) or #rrggbb hex`
      }
      continue
    }
    if (val !== true) return `${at}.${key} must be true`
  }
  return null
}

function checkCloze(v: unknown, at: string): string | null {
  if (v === undefined) return null
  if (typeof v !== 'string' || v === '') return `${at} must be a non-empty string`
  return null
}

/** 保留原键序、丢掉值为 undefined 的键：读出来的对象写回时不被重排。 */
function cleanCopy(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(raw)) {
    if (raw[key] !== undefined) out[key] = raw[key]
  }
  return out
}

/**
 * 校验 `update-block.content` 并归一化。错误只回第一处（路径精确到 run 下标与字段）。
 * 原子 run 的 `id` 可省（新建）：宿主发 uuidv7；给了必须是块内唯一的非空串。
 */
export function parseApiContent(value: unknown): ParsedApiContent {
  const fail = (message: string): ParsedApiContent => ({ ok: false, message })
  if (!Array.isArray(value)) return fail('content must be an array of runs')
  const ids = new Map<string, number>()
  const out: Run[] = []

  const takeId = (raw: Record<string, unknown>, at: string, i: number): { id: string } | { error: string } => {
    const given = raw.id
    if (given === undefined) {
      let id = uuidv7Hex()
      while (ids.has(id)) id = uuidv7Hex()
      ids.set(id, i)
      return { id }
    }
    if (typeof given !== 'string' || given.trim() === '') return { error: `${at}.id must be a non-empty string` }
    const prev = ids.get(given)
    if (prev !== undefined) return { error: `${at}.id duplicates content[${prev}].id: ${given}` }
    ids.set(given, i)
    return { id: given }
  }

  for (let i = 0; i < value.length; i++) {
    const at = `content[${i}]`
    const raw: unknown = value[i]
    if (!isRecord(raw)) return fail(`${at} must be an object`)
    const t = raw.t
    if (typeof t !== 'string' || t === '') return fail(`${at}.t must be a non-empty string`)

    const allowed = RUN_KEYS[t]
    if (allowed === undefined) {
      // 未知种类：不透明原子 run（前向兼容）。原样透传，但身份必须自带。
      if (typeof raw.id !== 'string' || raw.id.trim() === '') {
        return fail(`${at}.id must be a non-empty string (required for unknown run kind "${t}")`)
      }
      const prev = ids.get(raw.id)
      if (prev !== undefined) return fail(`${at}.id duplicates content[${prev}].id: ${raw.id}`)
      ids.set(raw.id, i)
      out.push({ ...raw } as unknown as Run)
      continue
    }

    const keysErr = checkKeys(raw, allowed, at, t)
    if (keysErr) return fail(keysErr)

    if (t === 'text') {
      if (typeof raw.v !== 'string') return fail(`${at}.v must be a string`)
      const marksErr = checkMarks(raw.marks, `${at}.marks`)
      if (marksErr) return fail(marksErr)
      const clozeErr = checkCloze(raw.cloze, `${at}.cloze`)
      if (clozeErr) return fail(clozeErr)
      out.push(cleanCopy(raw) as unknown as Run)
      continue
    }

    const idRes = takeId(raw, at, i)
    if ('error' in idRes) return fail(idRes.error)
    const cleaned = cleanCopy(raw)
    cleaned.id = idRes.id

    if (t === 'ref') {
      if (raw.to !== undefined && (typeof raw.to !== 'string' || raw.to.trim() === '')) {
        return fail(`${at}.to must be a non-empty string when present`)
      }
      if (raw.flavor !== undefined && !isRefFlavor(raw.flavor)) {
        return fail(`${at}.flavor must be "tag" or "obj"`)
      }
      for (const key of ['label', 'anchor'] as const) {
        if (raw[key] !== undefined && typeof raw[key] !== 'string') return fail(`${at}.${key} must be a string`)
      }
      if (raw.date !== undefined && (typeof raw.date !== 'string' || !isDateStr(raw.date))) {
        return fail(`${at}.date must be YYYY-MM-DD`)
      }
      const marksErr = checkMarks(raw.marks, `${at}.marks`)
      if (marksErr) return fail(marksErr)
      const clozeErr = checkCloze(raw.cloze, `${at}.cloze`)
      if (clozeErr) return fail(clozeErr)
    } else if (t === 'link') {
      if (typeof raw.v !== 'string') return fail(`${at}.v must be a string`)
      if (typeof raw.url !== 'string') return fail(`${at}.url must be a string`)
      const urlCheck = checkExternalUrl(raw.url)
      if (!urlCheck.ok) return fail(`${at}.url must be an absolute http(s) URL`)
      cleaned.url = urlCheck.url
      if (raw.title !== undefined && typeof raw.title !== 'string') return fail(`${at}.title must be a string`)
      const marksErr = checkMarks(raw.marks, `${at}.marks`)
      if (marksErr) return fail(marksErr)
      const clozeErr = checkCloze(raw.cloze, `${at}.cloze`)
      if (clozeErr) return fail(clozeErr)
    } else if (t === 'asset') {
      if (typeof raw.asset !== 'string' || !isAssetHash(raw.asset)) {
        return fail(`${at}.asset must be a 64-character lowercase SHA-256 hex hash`)
      }
      if (raw.label !== undefined && typeof raw.label !== 'string') return fail(`${at}.label must be a string`)
      const clozeErr = checkCloze(raw.cloze, `${at}.cloze`)
      if (clozeErr) return fail(clozeErr)
    } else if (t === 'math') {
      if (typeof raw.tex !== 'string') return fail(`${at}.tex must be a string`)
      if (raw.display !== undefined && raw.display !== true) return fail(`${at}.display must be true when present`)
      const clozeErr = checkCloze(raw.cloze, `${at}.cloze`)
      if (clozeErr) return fail(clozeErr)
    } else if (t === 'card') {
      if (typeof raw.dir !== 'string' || !(CARD_DIRS as readonly string[]).includes(raw.dir)) {
        return fail(`${at}.dir must be one of ${CARD_DIRS.join(', ')}`)
      }
    }
    out.push(cleaned as unknown as Run)
  }
  return { ok: true, runs: normalizeRuns(out) }
}
