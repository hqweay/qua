/**
 * 宿主侧分词器：与渲染层 worker 同一份 `tokenizeText` 口径。
 * `jieba-wasm/node` 的 wasm 文件由 `build-electron` 复制到 `dist-electron`（与 __dirname 同目录）。
 */
import { cut } from 'jieba-wasm/node'
import { pinyin } from 'pinyin-pro'
import { tokenizeText, type TokenizedText } from '../core/search/tokenizer.ts'

export async function tokenizeMany(
  items: readonly { id: string; text: string }[],
): Promise<Map<string, TokenizedText>> {
  const out = new Map<string, TokenizedText>()
  for (const item of items) {
    out.set(item.id, tokenizeText(item.text, cut as never, pinyin as never))
  }
  return out
}
