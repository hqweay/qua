/**
 * **这一块为什么能匹配这个词**：从「块 + 词」现算出来路，不依赖 FTS 的 `source`。
 *
 * 为什么不能只信 `SearchHit.source`：那是**索引**在命中时标出来的，只有 FTS 路径有；
 * 扫描降级（web、索引还没建好、重建期间）只搜正文与标签，`source` 永远是 `undefined`。
 * 于是同一个词在两个宿主上，左行有「经由 属性」、右列没有——**同一件事两份答案**。
 *
 * 判据落在**同一份来源投影**上（`sourceTextsOf`）：索引行怎么拼文本，这里就怎么判
 * 哪个来源的文本里含这个词。两边共用一份投影 ⇒ 它们不可能给出不同答案。
 *
 * ⚠️ **只按 id 查表，不遍历森林**。这条路径在扫描降级时是**每一条命中**都要走一次的
 *    （`describeHit` 逐行调），而「索引未就绪」在桌面端同样会发生（首次启动、重建期间）。
 *    用 `probeOf(整片森林)` 的话复杂度是 O(整库 × 命中数)：
 *    实测最坏情况（命中在森林末尾、50 条命中一次渲染）5,000 块 5.5ms、10,000 块 5.5ms、
 *    100,000 块 85ms。**真实规模下（个人库半年约 5k–10k）这个数用户感知不到**，
 *    所以这不是「修一个卡顿」，而是**把量级修对**：一条「每条命中走一次」的路径不该是 O(整库)。
 *    它触发的时刻（刚打开库、索引还没建好）恰好是最想搜的时候，也最难归因。
 *    所以这里传 `kb.get`（`lookupBlock` ＝ `index.blocks.get`，O(1)），
 *    与批量建索引那条（一次遍历收齐，那里本来就该是 O(N)）分成两个入口。
 *
 * ⚠️ 扫描路径能命中的来源比 FTS 少（它只搜正文与标签）：这不是这个函数的偏差，
 *    是扫描本身的覆盖面。这里如实回答「按这一份投影，哪些来源含词」——
 *    扫描搜不到别名，于是它也不会说「经由 别名」（不假装命中过）。
 */
import type { Block } from '../model/model.ts'
import { aliasesOf } from '../model/model.ts'
import { aliasLeaf, displayNameOf, normalizeAlias } from '../identity/alias.ts'
import { searchSourcesOf } from './document.ts'
import { sourceTextsOf } from './rows.ts'
import { parseFtsRowKey, type FtsSource } from './sources.ts'
import {
  fullNamePinyinEquals,
  fuzzyNameTermsMatch,
  nameTermsMatch,
  pinyinTermHit,
  sourcesTermsMatch,
} from './pinyin-match.ts'
import { scanTerms } from './query.ts'

/** 按 id 找块：`kb.get` 走索引表（O(1)），不要传「遍历森林」的实现 */
export type FindBlock = (id: string) => Block | undefined

export interface MatchSource {
  source: FtsSource
  /** 那个来源里含查询词的文本（已按来源拼好，可直接显示或再截） */
  text: string
  /** 这一段文本里**具体命中了哪几个查询词**（多词可以分散在多个来源） */
  terms: string[]
  /** 这一段文本里只按发音命中的查询词（与 `terms` 分家，高亮／拼音徽标靠它；没有省略） */
  pinyinTerms?: string[]
}

/**
 * 一块的命中来路（**按来源的固定顺序**：正文在最前，它是默认来路）。
 *
 * @param find 按 id 找块（读门面）
 * @param blockId 被查的那一块
 * @param term 查询词。按空白切成多个词；**一个来源只要含其中任意一个词就返回**，
 *   并在 `terms` 里说清它含的是哪几个。
 *
 * 为什么不是「全部词都在这个来源里才算」：一块的可搜文本按来源拆成多行，正文与属性/
 * 标签各含一个词时，块级 AND 成立，但没有任何单行含全部词。若这里继续要求全含，
 * 跨来源命中的行就没有可显示/可高亮的片段。块级是否命中由检索层回答；这里只回答
 * 「哪些来源贡献了哪几个词」。
 */
export function matchSourcesOf(
  find: FindBlock,
  blockId: string,
  term: string,
  ocrTextOf?: (hash: string) => string | undefined,
): MatchSource[] {
  const terms = scanTerms(term)
  if (terms.length === 0) return []
  const out: MatchSource[] = []
  for (const row of sourceTextsOf([blockId], find, ocrTextOf)) {
    const parsed = parseFtsRowKey(row.key)
    if (!parsed || parsed.blockId !== blockId) continue
    const low = row.text.toLowerCase()
    /** `terms` 只报**字面**命中的词；发音命中的单独进 `pinyinTerms`（分家不混）。 */
    const hit = terms.filter((t) => low.includes(t))
    const pinyinTerms = terms.filter((t) => !hit.includes(t) && pinyinTermHit(row.text, t))
    if (hit.length === 0 && pinyinTerms.length === 0) continue
    out.push({
      source: parsed.source,
      text: row.text,
      terms: hit,
      ...(pinyinTerms.length > 0 ? { pinyinTerms } : {}),
    })
  }
  return out
}

/**
 * 块文档命中：查询词在这一块的**任一来源**里字面或发音成立（词可跨来源）。
 * 候选面（`@` 正文组等）与扫描降级用同一份判据（`searchSourcesOf` 投影）；
 * `exclude` 排除的来源不参与（如锚定标签是上下文而非候选属性时）。
 */
export function blockTermsMatch(
  b: Block,
  find: FindBlock,
  query: string,
  exclude?: ReadonlySet<FtsSource>,
): boolean {
  return sourcesTermsMatch(searchSourcesOf(b, find), query, exclude)
}

/**
 * 名字搜索的「命中名」：查询词点中了这块的**哪个名字**。
 *
 * **逐字相等优先**：查询词与某个名字（全名或显示叶子）逐字相同 ⇒ 就是它。
 * 这一档压过「主名恰好包含查询词」——用户逐字打出一个存在的名字，是在点名，
 * 不是想让它补全成另一个更长的名字。`张三`（副别名）与 `张三丰`（主名）同时在场时，
 * 输入 `张三` 插入的是 `张三`，不是 `张三丰`。
 *
 * 其余顺序：主名叶子自己包含查询词 ⇒ `isPrimary:true`——显示仍是主名，也没有人
 * 点名别名；否则取**第一条**命中查询词的别名（原始大小写保留，`aliasesOf` 不归一化；
 * 归一化只用于比较）。别名带 `/` 时显示取叶子，叶子不含查询词（命中落在
 * 路径段上）退全名——别让高亮落空。
 *
 * **多词是 AND，但只在同一个名字里全含**（`scanTerms` 的口径）：一个页有
 * 「项目」「计划」两个别名，`项目 计` 不该把它凑成一页——查询要能指出**一个名字**，
 * 而不是「这块碰巧有过这几个词」。
 *
 * 「点过名的地方用点名的字读出来」两个消费者共用这一份判据：
 * `@` 浮层的页行（命中别名 ⇒ 行显别名、插入写 `anchor` 覆盖层）与
 * 搜索面的别名命中行（行显命中的名字而不是不含词的正文片段）。
 * `null` ＝ 名字（主名或别名）都没命中——调用方按自己的来源判据继续。
 */
export interface MatchedName {
  /** 展示用的名字（主名叶子 / 命中别名的叶子或全名） */
  text: string
  /** 主名自己命中（⇒ 显示主名、插入**不写**覆盖层，改名继续跟随） */
  isPrimary: boolean
}

export function matchedNameOf(
  b: Block,
  term: string,
  opts: { fuzzy?: boolean } = {},
): MatchedName | null {
  const terms = scanTerms(term)
  if (terms.length === 0) return null
  /** 同一个名字里**全部**成立才算命中（不跨别名凑词） */
  const hit = (name: string): boolean => {
    const low = name.toLowerCase()
    return terms.every((t) => low.includes(t))
  }
  /** 发音遍：每词字面或发音（`nameTermsMatch`），仍只认同一个名字 */
  const pinyinHit = (name: string): boolean => nameTermsMatch(name, term)
  /** 模糊遍：严格两遍全落空才走到这里——子序命中（`jth` 找今天…），档位最低 */
  const fuzzyHit = (name: string): boolean => fuzzyNameTermsMatch(name, term)
  const passes = opts.fuzzy === false ? [hit, pinyinHit] : [hit, pinyinHit, fuzzyHit]
  const want = normalizeAlias(term)
  const primary = displayNameOf(b)
  /**
   * 逐字相等先判：它回答「用户点的是哪个名字」，而不是「哪个名字能把这个词包住」。
   * 主名与副别名同时逐字相等不会发生（地址唯一）；主名叶子只算显示名的相等。
   */
  if (want !== '') {
    if (primary !== '' && normalizeAlias(primary) === want) return { text: primary, isPrimary: true }
    const exact = aliasesOf(b).find((a) => normalizeAlias(a) === want || normalizeAlias(aliasLeaf(a)) === want)
    if (exact !== undefined) {
      const leaf = aliasLeaf(exact)
      return { text: normalizeAlias(leaf) === want ? leaf : exact.trim(), isPrimary: false }
    }
  }
  /**
   * 两遍判据共用同一套优先级（主名在前、副别名随后）：先字面遍，全部落空才走发音遍——
   * 既有字面行为原样保住，拼音只补「名字读对了、字没打对」的缺口；命中名仍是那个真名字，
   * 行显示与 anchor 的既有后果照常成立（高亮没有字面可标，照旧不标）。
   */
  for (const pass of passes) {
    if (primary !== '' && pass(primary)) return { text: primary, isPrimary: true }
    const alias = aliasesOf(b).find((a) => pass(normalizeAlias(a)))
    if (alias !== undefined) {
      const leaf = aliasLeaf(alias)
      return { text: pass(leaf) ? leaf : alias.trim(), isPrimary: false }
    }
  }
  return null
}

/**
 * **查询词就是这个名字的全部吗**：逐字等于任一地址，或完整发音等于显示名（`rb`＝日本）。
 *
 * 候选面「有同名对象 ⇒ 不给新建行／新建行退后」共用这一份——各面自己拼
 * 「`includes` 或拼音全等」写到第三处时，口径就已经分叉（叶子与全名的分歧点）。
 * 发音比的是**显示名叶子**（行上看见的字），与 `matchedNameOf` 的主名口径一致。
 */
export function exactNameHit(b: Block, raw: string): boolean {
  const want = normalizeAlias(raw)
  if (want === '') return false
  return aliasesOf(b).includes(want) || fullNamePinyinEquals(displayNameOf(b), raw)
}


