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

/** `lucide:` 前缀（与 `view/icons.ts` 的 `isIconRef` 同一个词） */
const LUCIDE_PREFIX = 'lucide:'

/**
 * **把模型的一句话收成一个图标值**。
 *
 * 接受三种写法（模型三种都常给）：`lucide:rocket`、`rocket`（裸名）、单个 emoji。
 * 裸名先当矢量图标名查；查不到再看它是不是**单个字素**（emoji/字符）——
 * 这条顺序重要：`rocket` 既是可能的图标名，也是七个字母，不该被当成文本。
 *
 * `isKnownIcon` 只回答「这个裸名是不是已知矢量图标」。
 */
export function parseIconCandidate(raw: string, isKnownIcon: (name: string) => boolean): IconCandidate {
  const s = raw.trim().replace(/^["'`]|["'`]$/g, '').trim()
  if (s === '') return { icon: null, reason: 'empty' }
  if (s.startsWith(LUCIDE_PREFIX)) {
    const name = s.slice(LUCIDE_PREFIX.length).trim()
    return isKnownIcon(name) ? { icon: `${LUCIDE_PREFIX}${name}` } : { icon: null, reason: 'unknown' }
  }
  if (isKnownIcon(s)) return { icon: `${LUCIDE_PREFIX}${s}` }
  // 单字素（emoji 或单个字符）：`[...s]` 按码点切，`👨‍👩‍👧` 这类组合序列会被切成多段 ⇒ 用 Intl.Segmenter 判
  if (isSingleGrapheme(s)) return { icon: s }
  return { icon: null, reason: 'not-icon' }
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
export function iconFromModelText(text: string, isKnownIcon: (name: string) => boolean): IconCandidate {
  const quoted = /`([^`]+)`/.exec(text)
  if (quoted?.[1]) {
    const c = parseIconCandidate(quoted[1], isKnownIcon)
    if (c.icon !== null) return c
  }
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  return parseIconCandidate(firstLine, isKnownIcon)
}
