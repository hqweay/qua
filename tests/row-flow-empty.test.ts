/**
 * **删空最后一个字符后 `.tx` 空壳不能丢**：Chrome 在 `.blk-flow > .tx` 里删掉最后
 * 一个字符时，会把空的 inline `.tx` 摘掉、把 `<br>`／裸文本直接留给 `.blk-flow`。
 * 此前 `reclaimCaret` 把流内的 `<br>` 当游离节点清掉，`readRunsOf` 又因找不到 `.tx`
 * 退回旧模型 → DOM 空、模型仍有旧字，空行单击/键入全失效，双击只能整块删。
 *
 * 判据：读回与收光标前都要把被浏览器摘掉的 `.tx` 壳从流里收回；标签/徽章槽留在
 * 流内原位；带标签的空壳用零宽光标锚（与渲染层同形）；不能靠延时补。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/view/editor/editor.ts', import.meta.url), 'utf8')

test('删空后找回 .tx 壳：readRunsOf 与 reclaimCaret 都先收回，且不靠延时', () => {
  assert.match(
    src,
    /readRunsOf\(id: string\): InlineRun\[\] \{[^}]*const tx = this\.txEl\(id\) \?\? \(el \? this\.recoverRowTx\(el\) : null\)/,
    '读回找不到 .tx 时要先从 .blk-flow 收回壳，不能退回旧模型内容',
  )
  assert.match(
    src,
    /const flow = rowFlowEl\(blk\)\s*\n\s*if \(flow\) \{\s*\n\s*\/\/ 先把可能被浏览器摘掉的 `\.tx` 壳收回来[\s\S]{0,120}this\.recoverRowTx\(blk\)/,
    'reclaimCaret 清流内游离节点之前必须先收回 .tx 壳',
  )
  assert.match(
    src,
    /private recoverRowTx\(blk: HTMLElement\): HTMLElement \| null \{[\s\S]*?const existing = rowTxEl\(blk\)\s*\n\s*if \(existing\) return existing/,
    '已有 .tx 时不动 DOM；仅缺壳时恢复',
  )
  assert.match(
    src,
    /const tags = flow\.querySelector<HTMLElement>\(':scope > \.blk-tags'\)[\s\S]*?c === tags[\s\S]*?c === meta[\s\S]*?continue[\s\S]*?tx\.appendChild\(c\)/,
    '标签/徽章槽留在流里，正文与 <br> 收回 .tx',
  )
  assert.match(
    src,
    /tx\.replaceChildren\(tags !== null \? makeCaretAnchor\(\) : document\.createElement\('br'\)\)/,
    '带标签空行用零宽光标锚，无标签空行用 <br>（与渲染层同形）',
  )
  const body = src.slice(src.indexOf('private recoverRowTx'), src.indexOf('private rowFilter'))
  assert.doesNotMatch(body, /setTimeout|queueMicrotask/, '不要延时补或异步重建')
})
