/**
 * 资料库「长文文档」的纯投影：块 → 长文块（标题/段落/引用/列表/任务/代码/日记引用）。
 *
 * 数据仍是既有块模型：正文文字住在子块 `content`（text runs），排版种类记在开放的
 * `props.lf` 里；日记引用块只记 `{k:'ref', ref:<目标块id>, day:<日记块id>, view}`，
 * 不拷贝原文 —— 读的时候现查目标块。旧的普通子块没有 `lf` 时按段落投影。
 */
import { isQuoteContainer, CODE_TYPE, QUOTE_TYPE } from '../model/types.ts'
import { blockTypeOf, codeTextOf, hasList, prop, type Block } from '../model/model.ts'
import { plainText, type Marks, type Run, type TextRun } from '../model/runs.ts'

export const LF_PROP = 'lf'
export const LF_NOTEBOOK_PROP = 'lfNotebook'

export type LfKind = 'p' | 'h1' | 'h2' | 'h3' | 'quote' | 'ul' | 'ol' | 'task' | 'code' | 'ref'
export type LfRefView = 'embed' | 'cite'

export interface LfMeta {
  k: LfKind
  /** 引用块：目标块 id（不拷贝原文） */
  ref?: string
  /** 引用块：目标所在日记天块 id（用于加载与回跳） */
  day?: string
  view?: LfRefView
  checked?: boolean
  lang?: string
}

export const LF_KINDS: readonly LfKind[] = ['p', 'h1', 'h2', 'h3', 'quote', 'ul', 'ol', 'task', 'code', 'ref']

export function isLfKind(v: unknown): v is LfKind {
  return typeof v === 'string' && (LF_KINDS as readonly string[]).includes(v)
}

const asMeta = (raw: unknown): LfMeta | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (!isLfKind(o.k)) return null
  const meta: LfMeta = { k: o.k }
  if (typeof o.ref === 'string' && o.ref !== '') meta.ref = o.ref
  if (typeof o.day === 'string' && o.day !== '') meta.day = o.day
  if (o.view === 'embed' || o.view === 'cite') meta.view = o.view
  if (o.checked === true) meta.checked = true
  if (typeof o.lang === 'string' && o.lang !== '') meta.lang = o.lang
  return meta
}

/** 这一块在长文里的种类。没有 `lf` 的旧块按块类型回落。 */
export function lfMetaOf(b: Block): LfMeta {
  const explicit = asMeta(prop(b, LF_PROP))
  if (explicit) return explicit
  const type = blockTypeOf(b)
  if (type === QUOTE_TYPE || isQuoteContainer(b)) return { k: 'quote' }
  if (type === CODE_TYPE) return { k: 'code' }
  return { k: 'p' }
}

/** 长文正文文字：代码块读身体，其余读 content 的纯文本。 */
export function lfTextOf(b: Block): string {
  if (blockTypeOf(b) === CODE_TYPE && b.content.filter((r) => r.t === 'text' && r.v.trim() !== '').length === 0) {
    return codeTextOf(b)
  }
  return plainText(b.content)
}

export function lfIsNotebook(b: Block | undefined): boolean {
  return b !== undefined && hasList(b, 'page') && prop(b, LF_NOTEBOOK_PROP) === true
}

export interface LfRefVM {
  targetId: string
  view: LfRefView
  /** 目标块不在了（被删或未装载） */
  missing: boolean
  /** 目标块当下的文字（现查，不是快照） */
  text: string
  /** 日记天块 id；null＝目标链上找不到日记 */
  journalId: string | null
  /** 目标所在日记的日期 `YYYY-MM-DD`；找不到为空串 */
  date: string
}

export interface LfBlockVM {
  id: string
  kind: LfKind
  runs: Run[]
  text: string
  checked: boolean
  lang?: string
  ref: LfRefVM | null
}

export interface LfDocVM {
  id: string
  title: string
  blocks: LfBlockVM[]
  refCount: number
}

export interface ProjectLfOpts {
  get: (id: string) => Block | undefined
  /** 给一个块 id，返回它所在的日记天（`{id, date}`）或 null */
  journalOf?: (id: string) => { id: string; date: string } | null
}

const textRunsOf = (b: Block): Run[] => b.content.filter((r): r is TextRun => r.t === 'text' && r.v !== '')

export function projectLfBlocks(blocks: readonly Block[], opts: ProjectLfOpts): LfBlockVM[] {
  const out: LfBlockVM[] = []
  for (const b of blocks) {
    const meta = lfMetaOf(b)
    if (meta.k === 'ref') {
      const targetId = meta.ref ?? ''
      const target = targetId === '' ? undefined : opts.get(targetId)
      let journalId = meta.day ?? null
      let date = ''
      if (journalId) {
        const day = opts.get(journalId)
        const raw = day ? prop(day, '_date') : undefined
        date = typeof raw === 'string' ? raw : ''
      }
      if (!journalId && target) {
        const j = opts.journalOf?.(target.id) ?? null
        if (j) {
          journalId = j.id
          date = j.date
        }
      }
      out.push({
        id: b.id,
        kind: 'ref',
        runs: [],
        text: '',
        checked: false,
        ref: {
          targetId,
          view: meta.view === 'cite' ? 'cite' : 'embed',
          missing: target === undefined,
          text: target ? lfTextOf(target) : '',
          journalId,
          date,
        },
      })
      continue
    }
    if (meta.k === 'quote' && textRunsOf(b).length === 0 && b.children.length > 0) {
      // 旧引述容器：文字住在子块里
      const text = b.children.map(lfTextOf).filter((s) => s !== '').join('\n')
      out.push({ id: b.id, kind: 'quote', runs: [{ t: 'text', v: text }], text, checked: false, ref: null })
      continue
    }
    const text = lfTextOf(b)
    const runs: Run[] = meta.k === 'code' ? [{ t: 'text', v: text }] : textRunsOf(b)
    out.push({
      id: b.id,
      kind: meta.k,
      runs,
      text,
      checked: meta.checked === true,
      ...(meta.lang ? { lang: meta.lang } : {}),
      ref: null,
    })
  }
  return out
}

export function countLfRefs(blocks: readonly LfBlockVM[]): number {
  return blocks.filter((b) => b.kind === 'ref').length
}

export type LfInlineMark = 'bold' | 'italic' | 'code'

/**
 * 行内格式（粗体 / 斜体 / 行内代码）：在 [start, end) 上翻转一位 mark，写回 Qua 的 text runs。
 * 空选区（start === end）无权可翻，原样返回；越界自动钳到正文长度。
 */
export function toggleInlineMark(runs: readonly Run[], text: string, start: number, end: number, mark: LfInlineMark): Run[] {
  const len = text.length
  const s = Math.max(0, Math.min(len, Math.min(start, end)))
  const e = Math.max(0, Math.min(len, Math.max(start, end)))
  if (s === e) return runs.map((r) => ({ ...r }))
  // 按字符铺开：每格带自己的格式（只有 text run 参与，原子 run 原样留在最后）
  const cells: { ch: string; marks: Marks }[] = []
  for (const r of runs) {
    if (r.t !== 'text') continue
    const marks: Marks = { ...(r.marks ?? {}) }
    for (const ch of r.v) cells.push({ ch, marks: { ...marks } })
  }
  while (cells.length < len) cells.push({ ch: text[cells.length] ?? '', marks: {} })
  // 以选区起点的状态为准：全选区内都有该 mark ⇒ 去掉，否则都加上
  const allHave = cells.slice(s, e).every((c) => c.marks[mark] === true)
  for (let i = s; i < e; i++) {
    const c = cells[i]!
    if (allHave) delete c.marks[mark]
    else c.marks[mark] = true
  }
  const out: TextRun[] = []
  for (const c of cells) {
    if (c.ch === '') continue
    const marks: Marks = {}
    if (c.marks.bold) marks.bold = true
    if (c.marks.italic) marks.italic = true
    if (c.marks.code) marks.code = true
    const last = out[out.length - 1]
    const same =
      last &&
      (last.marks?.bold ?? false) === (marks.bold ?? false) &&
      (last.marks?.italic ?? false) === (marks.italic ?? false) &&
      (last.marks?.code ?? false) === (marks.code ?? false)
    if (same) last.v += c.ch
    else out.push(Object.keys(marks).length > 0 ? { t: 'text', v: c.ch, marks } : { t: 'text', v: c.ch })
  }
  return out
}

/** 正文里是否已有「可写的块」：全空的新建页给一个占位空段落。 */
export function lfIsBlank(blocks: readonly Block[]): boolean {
  return blocks.length === 0
}
