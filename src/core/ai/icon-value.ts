/**
 * **图标提案的解析与准入**（纯判据；图标名表由调用方注入）。
 *
 * ## 为什么白名单在这一层，而不是收紧 `isIconValue`
 *
 * `isIconValue`（`model/model.ts`）是**落盘形状**判据：`_icon` 只要求「非空字符串」，
 * 因为「不是 `lucide:` 开头的值照字面渲染」是它的契约（emoji、字符、旧数据都还能用）。
 * 把白名单塞进那里，等于让既有 emoji 图标在装载时被判 corrupt。
 *
 * 真正的准入点在**提案边界**：模型输出必须先在「已知图标名」里命中，才允许进
 * `core.block/set-icon`。这跟「写 tool 只收 id、不收名字」是同一条纪律——
 * 名字由模型给，就等于让模型决定库里长出什么。
 *
 * ## 为什么表由调用方注入
 *
 * 图标名表住在 `view/icon-catalog.ts`（生成文件，`core` 不能 import `view`）。
 * 这里只收一个 `(name) => boolean`，于是判据留在 core、数据留在 view。
 */

/** 模型输出 → 可写进 `_icon` 的值；认不出 ⇒ `null`（不猜、不截断） */
export type IconCandidate = { icon: string } | { icon: null; reason: 'empty' | 'unknown' | 'not-icon' }

/**
 * **图标名表**（由调用方注入：`core` 不能 import `view`，数据住 `view/icon-catalog.ts`）。
 *
 * `has` 是准入判据；`search` 只用来**收敛写法**——模型给的名字不在表里时，
 * 本地找近似名，唯一候选才采纳，多个候选交给第二轮让模型选。
 */
export interface IconCatalog {
  has(name: string): boolean
  search(query: string, limit?: number): readonly string[]
}

/** `lucide:` 前缀（与 `view/icons.ts` 的 `isIconRef` 同一个词） */
const LUCIDE_PREFIX = 'lucide:'

/**
 * **把模型给的一段话收成候选图标名**（小写、连字符）。
 *
 * 模型给的名字常带方言：`Book Open`、`book_open`、`lucide-rocket`、
 * `Lucide: rocket`、句尾标点、前面一句中文。这些都只差一层归一；
 * 归一后仍要过表——放宽的是**写法**，不是准入。
 */
export function normalizeIconName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^lucide[:\-_\s]+/, '')
    .replace(/^icon[:\-_\s]+/, '')
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * **把模型的一句话收成一个图标值**。
 *
 * 四步：归一写法 → 精确查表 → 单字素当字面 → 唯一近似名采纳。
 *
 * 顺序里有两条判据：① 单字符先查表（表里有一个 `x`，`x` 是图标不是字母），
 * 查不到才按字面保留原样；② 近似名**只收唯一候选**——多个说明有歧义
 * （`note` 会命中一排 `sticky-note-*`），交给第二轮让模型选，不在本地猜：
 * 写入是一键批量，猜错比不给更难发现。
 */
export function parseIconCandidate(raw: string, catalog: IconCatalog): IconCandidate {
  const s = raw.trim().replace(/^["'`]|["'`]$/g, '').trim()
  if (s === '') return { icon: null, reason: 'empty' }
  const name = normalizeIconName(s)
  if (name !== '' && catalog.has(name)) return { icon: `${LUCIDE_PREFIX}${name}` }
  // 单字素（emoji 或单个字符）：`[...s]` 按码点切，`👨‍👩‍👧` 这类组合序列会被切成多段 ⇒ 用 Intl.Segmenter 判
  if (isSingleGrapheme(s)) return { icon: s }
  if (name !== '') {
    const hits = catalog.search(name, 2)
    if (hits.length === 1) return { icon: `${LUCIDE_PREFIX}${hits[0]}` }
  }
  const looksLikeRef = /^lucide[:\-_\s]/i.test(s)
  return { icon: null, reason: looksLikeRef ? 'unknown' : 'not-icon' }
}

/** 这一段是不是**恰好一个字素**（emoji 组合序列算一个） */
export function isSingleGrapheme(s: string): boolean {
  const Seg = (Intl as unknown as { Segmenter?: new (locale?: string, opts?: { granularity: string }) => { segment: (s: string) => Iterable<unknown> } }).Segmenter
  if (Seg) {
    const seg = new Seg(undefined, { granularity: 'grapheme' })
    let n = 0
    for (const _ of seg.segment(s)) {
      n += 1
      if (n > 1) return false
    }
    return n === 1
  }
  return [...s].length === 1
}

/**
 * 从模型的一段回复里取图标值。
 *
 * 模型常回一句话（「推荐 `rocket`，因为…」），所以先找**反引号包住的那段**，
 * 没有再整段收。找不到可用的 ⇒ `null` 的候选（调用点把它标成「这一块跳过」，
 * 不是整批失败）。
 */
export function iconFromModelText(text: string, catalog: IconCatalog): IconCandidate {
  const quoted = /`([^`]+)`/.exec(text)
  if (quoted?.[1]) {
    const c = parseIconCandidate(quoted[1], catalog)
    if (c.icon !== null) return c
  }
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  return parseIconCandidate(firstLine, catalog)
}
