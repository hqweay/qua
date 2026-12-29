/**
 * 检索的分词端口与**纯文本切列**（零 I/O，零原生模块）。
 *
 * 为什么要一个端口而不是直接 import `jieba-wasm`：
 *   · 分词器是唯一会随版本变的输入（换词典 ⇒ 旧索引作废），所以它的版本必须写进库；
 *   · `db-rows.ts` 是**行编码的唯一落点**，它不该知道 WASM／拼音库怎么加载；
 *   · 单测可以直接喂一个假的 `cut`／`pinyin`，不必在 Node 里初始化 WASM。
 *
 * 三列各回答一个问题：
 *   · `seg`    —— 词级匹配（jieba 预分词，空格分隔）；
 *   · `chars`  —— 单字／精确子串（CJK 逐字，拉丁词整段保留）；
 *   · `pinyin` —— 拼音音节前缀（每个汉字一个音节）。
 *
 * ⚠️ **`chars` 必须逐字空格分隔**：`unicode61` 会把「笔记」当成一个 token，
 *    而列里是「笔」「记」两个 token ⇒ `chars : 笔记` 静默 0 命中。
 *    查询端只能写 `chars : "笔 记"`（逐字 phrase），见 `query.ts`。
 */

/**
 * 索引版本：分词器或**行的投影口径**一变，旧索引就必须全量重建（写进 `meta.fts_tokenizer`）。
 *
 * 它是派生数据的版本，不是库版本：重建读的是当前森林，所以不需要动 `WORKSPACE_VERSION`
 * 或表结构，下次启动发现版本不一致会自己重铺。
 */
export const FTS_TOKENIZER_VERSION = 'jieba-wasm@2.4.0+pinyin-pro@3.29.5:v10'

/**
 * 整段发音只索引前 N 个音节。
 *
 * 它服务名字／标题／短句，不服务长段落：前缀查询只从整段开头有收益，再长只是白白
 * 把索引撑大。超出的部分仍由音节与词级 token 覆盖。
 */
export const PINYIN_WHOLE_MAX = 64

/** 音节滑窗只对短文本建（见 `tokenizeText`）：长段落逐位置补窗会把索引撑几倍，短文本才是滑窗的收益面 */
export const PINYIN_WINDOW_MAX_SYLLABLES = 256

export interface TokenizedText {
  /** 词级：空格分隔 */
  seg: string
  /** 单字／子串：CJK 逐字，拉丁／数字整段 */
  chars: string
  /**
   * 发音：按「音节 → 词级全拼 → 词级首字母 → 整段全拼 → 整段首字母」分组。
   *
   * 为什么一组 token 而不是只存音节：拼音没有规范空格。用户可能打 `ri ben`、
   * `riben`、`r b`、`ribenlvxing`；它们都必须在同一列里找到前缀锚点。
   * 语义仍是一条：**从这里开始的发音串**。
   */
  pinyin: string
  /**
   * 同步分词结果携带的音节序列（整段文本的发音，只在 worker→主线程回流的内存面在册，
   * 落盘行不存）：索引已为每段文本算过一遍，主线程的候选面谓词（`pinyin-match.ts`）
   * 直接复用它预热形态缓存，避免对同一文本算第二遍拼音。
   */
  syllables?: readonly string[]
  /**
   * **条件候选索引**的两列（去重后的码点字符与拼音字母，格式见 `candidateTokensOf`）。
   *
   * 查询条件的 `{search}` 语义允许字面、拼音、漏字与跨来源；候选只需回答「源文里
   * 集齐这些字符（或拼音字母）没有」。所以写侧把每段来源文本的**字符集合**与**拼音
   * 字母/bigram 集合**压成两个 token 列放进 `BlockCand`，候选计划把它翻成 FTS `AND`
   * 查询——不再需要用 `visible` 全库装载后逐块跑 JS 判定。
   */
  cand_chars?: string
  cand_pinyin?: string
}

/** 音节切法固定在这里：换选项（v、去调、非中文）就是换索引口径，版本号必须一起动。
 * 导出给同步拼音谓词（`pinyin-match.ts`）复用——索引与候选面必须同一种切法，不然同词两答。 */
export const PINYIN_OPTS: Record<string, unknown> = {
  toneType: 'none',
  type: 'array',
  nonZh: 'removed',
  // `ü` 统一成 `v`：键盘上的 lv/nv 才是用户实际会打的形状
  v: true,
}

/** 一段文本的音节；按**词**调用而不是整段切片，生僻字缺音节时不会把后面的词错位。
 * 导出给同步拼音谓词复用：归一化（小写、去空、金字变 v）只有这一份实现。 */
export function syllablesOf(text: string, pinyin: PinyinFn): string[] {
  return pinyin(text, PINYIN_OPTS)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x !== '')
}

/** jieba 的 `cut(text, hmm)`；只依赖这一个函数，适配器可以在主线程或 worker 里 */
export type CutFn = (text: string, hmm?: boolean) => string[]

/** `pinyin-pro` 的 `pinyin(text, options)`，`type:'array'` 时返回音节数组 */
export type PinyinFn = (text: string, opts: Record<string, unknown>) => string[]

const HAN = /\p{Script=Han}/u
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const LATIN_RUN = /[A-Za-z0-9_]+/g

/**
 * 一段正文 → 三列。
 *
 * 纯函数：同样的 `cut`／`pinyin` 永远同样的输出。这样「重建」与「增量」两条路
 * 可以拿同一个函数对账（A4：`rebuild == 增量`）。
 */
export function tokenizeText(text: string, cut: CutFn, pinyin: PinyinFn): TokenizedText {
  if (text.trim() === '') return { seg: '', chars: '', pinyin: '', syllables: [] }

  const words = cut(text, true)
    .map((x) => x.trim())
    .filter((x) => x !== '')
  const seg = words.join(' ')
  const chars = charsOf(text)

  /**
   * 先按词收音节，再追加词级拼接与首字母。
   *
   * 词级 token 让「词从哪里开始」可查（`riben`、`lvxing`）；整段 token 让「整段从哪里开始」
   * 可查（`ribenlvxing`、`woxihuanni`）——只做词级会漏掉跨词的长串。
   * 顺序是契约：音节与每种 token 各自连续，才能用 FTS 的 phrase 查「相邻几个词」。
   */
  const syllables: string[] = []
  const wordJoined: string[] = []
  const wordInitials: string[] = []
  const ownWords: string[][] = []
  for (const word of words) {
    const own = syllablesOf(word, pinyin)
    ownWords.push(own)
    syllables.push(...own)
    if (own.length >= 2) {
      wordJoined.push(own.join(''))
      wordInitials.push(own.map((s) => s[0]!).join(''))
    }
  }

  const tokens = [...syllables, ...wordJoined, ...wordInitials]
  /**
   * 整段 token 只加一次，且不重复词级里已经存在的那一串（单词文本会完全重合）。
   * 只索引前 `PINYIN_WHOLE_MAX` 个音节：长段落的前缀查询从开头之外没有收益。
   */
  if (words.length > 1) {
    const whole = syllables.slice(0, PINYIN_WHOLE_MAX)
    if (whole.length >= 2) {
      const joined = whole.join('')
      const initials = whole.map((s) => s[0]!).join('')
      if (!wordJoined.includes(joined)) tokens.push(joined)
      if (!wordInitials.includes(initials)) tokens.push(initials)
    }
  }
  /**
   * 跨词拼接 token：正文里一个短语不在字段开头时，整段 token 只覆盖开头那一截；
   * 词级 token 又各自为政 ⇒ 连续拼音没有空格去查（`neirongxunzhi` / `nrxz`）会落空。
   * 相邻 2–3 个词的拼接与首字母各补一份（音节总数封顶，避免长段落把索引撑大）。
   */
  const seen = new Set(tokens)
  const push = (tok: string): void => {
    if (!seen.has(tok)) {
      seen.add(tok)
      tokens.push(tok)
    }
  }
  for (let i = 0; i < ownWords.length; i++) {
    for (let span = 2; span <= 3 && i + span <= ownWords.length; span++) {
      const win = ownWords.slice(i, i + span)
      if (win.some((w) => w.length === 0)) continue
      const flat = win.flat()
      if (flat.length < 2 || flat.length > 32) continue
      push(flat.join(''))
      push(flat.map((s) => s[0]!).join(''))
    }
  }
  /**
   * 音节滑窗 token：从任一音节起头、跨 2–4 个音节的拼接与首字母。
   * 词级/跨词 token 都以 jieba 词为界——整句被切成一词时，词中拼接（`tianqi`/`koumi`）无处安放；
   * 滑窗让「从这里开始的发音串」在每个音节边界都有锚点，与同步谓词的滑窗同一语义。
   * 音节总数封顶：长段落的词中拼接不在收益面，逐位置补窗只会撑大索引。
   */
  if (syllables.length <= PINYIN_WINDOW_MAX_SYLLABLES) {
    for (let i = 0; i < syllables.length; i++) {
      let joined = ''
      let initials = ''
      for (let span = 1; span <= 4 && i + span <= syllables.length; span++) {
        joined += syllables[i + span - 1]!
        initials += syllables[i + span - 1]![0]!
        if (span >= 2) {
          push(joined)
          push(initials)
        }
      }
    }
  }

  const cand = candidateTokensOf(text, HAN.test(text) ? syllablesOf(text, pinyin) : [])
  return { seg, chars, pinyin: tokens.join(' '), syllables, ...cand }
}

/** 折叠文本里出现过的全部码点（去重）→ `c<hex>` tokens；查询侧按同一编码要求集齐 */
export function candidateCharTokens(text: string): string {
  const seen = new Set<string>()
  for (const ch of text.normalize('NFKC').toLowerCase()) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined) seen.add(`c${cp.toString(16)}`)
  }
  return [...seen].join(' ')
}

/** 一个 1–2 字母的拼音片段 → 候选索引 token（单字母 `p<hex>`；双字母 bigram `q<编号>`） */
export function pinyinCandToken(part: string): string {
  const a = part.charCodeAt(0) - 97
  if (part.length === 1) return `p${a.toString(16)}`
  const b = part.charCodeAt(1) - 97
  return `q${(a * 26 + b).toString(16)}`
}

/**
 * 整段拼音的音节串与首字母串里的字母与相邻 bigram（去重）→ 候选 token。
 * 查询词含 >=2 字母时要求它的全部 bigram 同处一行：连续出现必然集齐 bigram，
 * 比「只要求字母集合」显著收窄；单字母词退回单字母 token。
 */
export function candidatePinyinTokens(syllables: readonly string[]): string {
  if (syllables.length === 0) return ''
  const seen = new Set<string>()
  const addForms = (forms: string): void => {
    for (let i = 0; i < forms.length; i++) {
      const ch = forms[i]!
      if (ch < 'a' || ch > 'z') continue
      seen.add(pinyinCandToken(ch))
      const next = forms[i + 1]
      if (next !== undefined && next >= 'a' && next <= 'z') seen.add(pinyinCandToken(ch + next))
    }
  }
  addForms(syllables.join(''))
  addForms(syllables.map((s) => s[0] ?? '').join(''))
  return [...seen].join(' ')
}

function candidateTokensOf(
  text: string,
  syllables: readonly string[],
): { cand_chars: string; cand_pinyin: string } {
  return { cand_chars: candidateCharTokens(text), cand_pinyin: candidatePinyinTokens(syllables) }
}

/**
 * `chars` 列的拼法。
 *
 * 为什么 CJK 逐字、拉丁整段：中文的「两个字」在 `unicode61` 下是**一个** token，
 * 拆开才能用逐字 phrase 找回「词中字」；而 `CodeMirror` 这类拉丁串拆成单字母
 * 既查不动也没意义，整段反而能被前缀查询命中。
 *
 * 字母与数字的交界再补一份切分：`MM712` 在 unicode61 下是一个 token，前缀查询
 * `712*` 永远从 token 开头起算 ⇒ 只搜数字会静默落空。整段保留（`MM712` 仍可前缀
 * 命中），同时落 `MM`／`712` 两段（`712` 成为独立 token）；这是索引投影口径变化，
 * `FTS_TOKENIZER_VERSION` 必须一起动（旧索引按版本失配自动重建）。
 */
function alnumPartsOf(run: string): string[] {
  const parts = run.match(/[A-Za-z]+|[0-9]+/g) ?? []
  return parts.length > 1 ? [run, ...parts] : [run]
}

export function charsOf(text: string): string {
  const out: string[] = []
  let latin = ''
  const flush = (): void => {
    if (latin !== '') {
      out.push(...alnumPartsOf(latin))
      latin = ''
    }
  }
  for (const ch of text) {
    if (CJK.test(ch)) {
      flush()
      out.push(ch)
      continue
    }
    if (/[A-Za-z0-9_]/.test(ch)) {
      latin += ch
      continue
    }
    flush()
  }
  flush()
  return out.join(' ')
}

/** 这一段文本里有没有汉字（决定查询要不要走 `chars` 逐字兜底） */
export function hasHan(text: string): boolean {
  return HAN.test(text)
}

/**
 * 纯拼音输入：只认 ASCII 字母与音节分隔号，至少两个字母。
 *
 * 组合串、输入框、候选面共用这一条：汉字/假名/韩文不是拼音，不该拿来预览检索；
 * 一个字母太宽（任何中文词的音节前缀都可能命中），不值得在组合期发一枪。
 */
export function isPinyinInput(value: string): boolean {
  const v = value.normalize('NFKC').trim()
  return /^[A-Za-z']+$/.test(v) && (v.match(/[A-Za-z]/g)?.length ?? 0) >= 2
}

/** 断言用：这个文本里的拉丁串（与 `chars` 的整段保留同一口径） */
export function latinRuns(text: string): string[] {
  return text.match(LATIN_RUN) ?? []
}
