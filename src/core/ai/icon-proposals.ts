/**
 * **图标提案的解析**（纯判据：模型那段 JSON → 每块一个候选）。
 *
 * ## 为什么请求一次、整批回
 *
 * 一次调用问 N 块，比 N 次调用便宜一个数量级（每块各自要一次往返与一次提示词开销）。
 * 代价是输出更可能坏——所以解析必须**按块容错**：一条坏只丢那一条，不让整批失败。
 *
 * ## 为什么只认 id，不认「第几个」
 *
 * 模型很容易把顺序搞错（尤其输出被截断时）。按 `id` 对回去，顺序错了也无害；
 * 按位置对，一次错位就把所有图标配到别的块上——那是静默的错，且很难看出来。
 */
import { iconFromModelText, type IconCandidate, type IconCatalog } from './icon-value.ts'

/** 一块的提案（`icon: null` ⇒ 这块没给，界面标「跳过」，不是整批失败） */
export interface IconProposal {
  blockId: string
  candidate: IconCandidate
  /** 模型原话（`icon` 的原文）——第二轮据此在本地找候选名 */
  raw: string
}

/**
 * 从模型回复里取 JSON。
 *
 * 有的端点会把 JSON 包在 ```json 代码块里，或前后带一句人话——先剥代码围栏，
 * 再退到「第一个 `[` 到最后一个 `]`」。都不成立 ⇒ `null`（调用方报 `bad-response`）。
 */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const body = fenced?.[1] ?? text
  /**
   * 取**最先开始的那个**括号结构：对象里也可能含数组（`{"icons":[…]}`），
   * 先试 `[` 会把内层数组截出来，得到的是一段丢了外层的 JSON。
   */
  const arrStart = body.indexOf('[')
  const objStart = body.indexOf('{')
  const arrFirst = arrStart >= 0 && (objStart < 0 || arrStart < objStart)
  const start = arrFirst ? arrStart : objStart
  const end = arrFirst ? body.lastIndexOf(']') : body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * **把模型的整批回复对回块 id**。
 *
 * 多块时只认 `ids` 里有的 id（模型多回的、拼错的都丢掉）；每块至多一条（先到的为准）。
 * **单块请求时位置即身份**：JSON 模式要求对象，模型常直接回 `{"id":…,"icon":…}`
 * 甚至漏掉 id——只有一个目标，映射没有歧义。
 * 没给到的块留 `icon: null`——界面据此说「这 N 块没给图标」，而不是假装它们成功了。
 */
export function parseIconProposals(
  text: string,
  ids: readonly string[],
  catalog: IconCatalog,
): IconProposal[] {
  const wanted = new Set(ids)
  const got = new Map<string, { candidate: IconCandidate; raw: string }>()
  const parsed = extractJson(text)
  for (const item of proposalList(parsed)) {
    if (!item || typeof item !== 'object') continue
    const o = item as { id?: unknown; icon?: unknown }
    const id = typeof o.id === 'string' && wanted.has(o.id) ? o.id : ids.length === 1 ? ids[0]! : ''
    if (id === '' || got.has(id)) continue
    const raw = typeof o.icon === 'string' ? o.icon : ''
    got.set(id, {
      candidate: raw === '' ? { icon: null, reason: 'empty' } : iconFromModelText(raw, catalog),
      raw,
    })
  }
  return ids.map((blockId) => {
    const hit = got.get(blockId)
    return hit
      ? { blockId, candidate: hit.candidate, raw: hit.raw }
      : { blockId, candidate: { icon: null, reason: 'empty' }, raw: '' }
  })
}

/**
 * 模型回复 → 提案条目数组。
 *
 * 四种形状都收：裸数组、`{"icons":[…]}`、`{"items｜results｜data":[…]}`，
 * 以及**单块时直接回一个对象**——JSON 模式要求对象，模型在只有一个目标时就这么回
 * （实测真调用给过 `{"id":…,"icon":"🧱"}`）。
 */
function proposalList(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed
  if (parsed === null || typeof parsed !== 'object') return []
  if ('icons' in parsed && Array.isArray(parsed.icons)) return parsed.icons
  if ('items' in parsed && Array.isArray(parsed.items)) return parsed.items
  if ('results' in parsed && Array.isArray(parsed.results)) return parsed.results
  if ('data' in parsed && Array.isArray(parsed.data)) return parsed.data
  if ('icon' in parsed) return [parsed]
  return []
}

/**
 * **一块喂给模型多少内容**。
 *
 * 读子块，因为大纲里一块的身份常常写在子块里（`发布流程` 的下一层就是它的内容）；
 * 只读标题会让 `阶段二` 这类块完全无从判断。但子块可能很多，所以两道闸：
 * **每块上限 6 行、每行截 80 字**——它们只限成本，不改变「读不读子块」这个判据。
 */
export const PROMPT_CHILD_LIMIT = 6
export const PROMPT_LINE_LIMIT = 80

/**
 * 把一块（标题 ＋ 前几行子块）收成给模型的一段。
 *
 * 子块用缩进两格表示层级（模型读大纲比读扁平列表准）；超出的行省略并明说
 * 「还有 N 行」——不说的话模型会以为看到的就是全部，然后按不完整的信息挑图标。
 */
export function composePromptText(title: string, childLines: readonly string[]): string {
  const lines: string[] = []
  if (title.trim() !== '') lines.push(title.trim().slice(0, PROMPT_LINE_LIMIT))
  const shown = childLines.slice(0, PROMPT_CHILD_LIMIT)
  for (const c of shown) {
    const t = c.trim()
    if (t !== '') lines.push(`  ${t.slice(0, PROMPT_LINE_LIMIT)}`)
  }
  const rest = childLines.length - shown.length
  if (rest > 0) lines.push(`  …(+${rest})`)
  return lines.join('\n')
}

/** 问模型的提示词（一次整批；`ids` 与正文一一对应） */
export function buildIconPrompt(items: readonly { id: string; text: string }[]): { system: string; user: string } {
  return {
    system:
      'You pick icons for outline blocks. Reply with JSON only: an object {"icons": [{"id": string, "icon": string}]}. ' +
      'The icon must be one Lucide icon name (lowercase, hyphenated, e.g. "rocket", "book-open") or a single emoji. ' +
      'Only use names you are sure exist; if you are unsure of the exact name, reply with a single emoji instead. ' +
      'Skip any block that has no clear meaning by leaving it out of "icons". Do not explain.',
    user: JSON.stringify(items.map((i) => ({ id: i.id, text: i.text }))),
  }
}

/** 第二轮的一块：正文 ＋ 本地搜出的候选名（可能为空） */
export interface IconRetryItem {
  id: string
  text: string
  candidates: readonly string[]
}

/**
 * **第二轮的提示词**：第一轮没给上的块，把本地候选摊给它**选**。
 *
 * 模型失败几乎都是「名字不在表里」，不是「没有合适的图标」——再问一次开卷回忆
 * 只会再错一次。所以这一轮是封闭选择：从候选里挑一个，挑不出回一个 emoji。
 * 两种输出都必然可写进 `_icon`，命中率不再取决于模型记不记得 2356 个专名。
 */
export function buildIconRetryPrompt(items: readonly IconRetryItem[]): { system: string; user: string } {
  return {
    system:
      'You pick icons for outline blocks. The previous answer was missing or used Lucide names that do not exist. ' +
      'For each block, reply with exactly one name from that block\'s "candidates" list; if the list is empty ' +
      'or none of the candidates fits, reply with a single emoji. ' +
      'Reply with JSON only: an object {"icons": [{"id": string, "icon": string}]}. Do not invent icon names. Do not explain.',
    user: JSON.stringify(items.map((i) => ({ id: i.id, text: i.text, candidates: i.candidates }))),
  }
}
