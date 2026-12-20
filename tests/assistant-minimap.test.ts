import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ASSISTANT_MINIMAP_RAIL_INSET,
  ASSISTANT_MINIMAP_MIN_ITEMS,
  ASSISTANT_MINIMAP_MIN_TRACK_HEIGHT,
  deriveAssistantMinimapItems,
  groupAssistantMinimapMarks,
  resolveAssistantMinimapCurrentIndex,
  resolveAssistantMinimapIndexFromPointer,
  resolveAssistantMinimapMarkCount,
  resolveAssistantMinimapMarkIndex,
  resolveAssistantMinimapPreviewTop,
  resolveAssistantMinimapRailInset,
  resolveAssistantMinimapScrollTop,
  resolveAssistantMinimapTopPercent,
  stepAssistantMinimapIndex,
} from '../src/core/ai/assistant-minimap.ts'
import { assistantMarkdownPlainText, truncateAssistantPlainText } from '../src/core/ai/markdown.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

test('minimap 条目派生：空/单/多/pending，空白跳过且 pending 不伪造回答', () => {
  assert.equal(ASSISTANT_MINIMAP_MIN_ITEMS, 2)
  assert.deepEqual(deriveAssistantMinimapItems([]), [])
  assert.deepEqual(deriveAssistantMinimapItems([], '   '), [])

  const single = deriveAssistantMinimapItems([{ question: '第一问', text: '第一答' }])
  assert.deepEqual(single, [
    { id: 'turn-0', turnIndex: 0, userText: '第一问', assistantText: '第一答', pending: false },
  ])

  const multi = deriveAssistantMinimapItems([
    { question: '问题一', text: '回答一' },
    { question: '   ', text: '   ' },
    { question: '问题三', text: '**回答三**' },
  ])
  assert.deepEqual(multi.map(item => [item.id, item.turnIndex, item.userText, item.assistantText]), [
    ['turn-0', 0, '问题一', '回答一'],
    ['turn-2', 2, '问题三', '回答三'],
  ])

  // 等待中只展示真实用户问题，不出现任何助手文本；完成后 history 才带最终回答
  const pending = deriveAssistantMinimapItems(
    [{ question: '已完成问题', text: '已完成回答' }],
    '正在等待的问题',
  )
  assert.deepEqual(pending, [
    { id: 'turn-0', turnIndex: 0, userText: '已完成问题', assistantText: '已完成回答', pending: false },
    { id: 'turn-1', turnIndex: 1, userText: '正在等待的问题', assistantText: null, pending: true },
  ])
  assert.equal(deriveAssistantMinimapItems([], '待答')[0]?.assistantText, null)

  // 空白助手回答归为 null；只剩空白答案的 turn 仍保留用户问题
  const blankAnswer = deriveAssistantMinimapItems([{ question: '只问了问题', text: ' \n ' }])
  assert.equal(blankAnswer[0]?.assistantText, null)
})

test('minimap 纯文本预览：去 Markdown/链接目标/原始 HTML、压空白、限长且不切开代理对', () => {
  const plain = assistantMarkdownPlainText([
    '# 标题',
    '',
    '**粗体** 与 *斜体* [链接](https://example.test/path?q=1)',
    '',
    '- 列表一',
    '- 列表二',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '',
    '![替代图](https://img.test/a.png)',
    '',
    '```js',
    'const x = 1',
    '```',
    '',
    '<script>alert(1)</script>',
  ].join('\n'))
  assert.match(plain, /标题/)
  assert.match(plain, /粗体/)
  assert.match(plain, /斜体/)
  assert.match(plain, /链接/)
  assert.match(plain, /列表一/)
  assert.match(plain, /列表二/)
  assert.match(plain, /列A/)
  assert.match(plain, /值1/)
  assert.match(plain, /替代图/)
  assert.match(plain, /const x = 1/)
  assert.match(plain, /alert\(1\)/)
  assert.match(plain, /粗体 与 斜体 链接/)
  assert.doesNotMatch(plain, /\*\*|##|https:\/\/|<script>|<\/script>|alt=|\n|\r/)
  assert.equal(assistantMarkdownPlainText('第一行\n\n第二行\t 第三行'), '第一行 第二行 第三行')
  assert.equal(assistantMarkdownPlainText(''), '')
  assert.equal(assistantMarkdownPlainText('   \n\t'), '')

  assert.equal(truncateAssistantPlainText('a'.repeat(100), 10), `${'a'.repeat(9)}…`)
  assert.equal(truncateAssistantPlainText('short', 10), 'short')
  assert.equal(truncateAssistantPlainText('abcdef', 1), '…')
  assert.equal(truncateAssistantPlainText('abcdef', 0), '')
  assert.equal(truncateAssistantPlainText('ab😀cd', 3), 'ab…')
  assert.equal(truncateAssistantPlainText('ab😀cd', 5), 'ab😀…')
  for (let limit = 1; limit <= 12; limit += 1) {
    const cut = truncateAssistantPlainText('😀😀😀😀😀😀', limit)
    assert(!hasLoneSurrogate(cut), `maxChars=${limit} 截断不应切开代理对：${JSON.stringify(cut)}`)
    assert(cut.length <= limit, `maxChars=${limit} 结果不应超长：${JSON.stringify(cut)}`)
  }
  const bounded = assistantMarkdownPlainText('**粗体**'.repeat(200), 40)
  assert(bounded.length <= 40 && bounded.endsWith('…'), `长回答预览应限长：${bounded.length}`)
})

test('minimap 轨道上下对称留白：高窗封顶、短窗收紧且始终保留可用轨道', () => {
  assert.equal(resolveAssistantMinimapRailInset(0), 0)
  assert.equal(resolveAssistantMinimapRailInset(-100), 0)
  assert.equal(resolveAssistantMinimapRailInset(Number.NaN), 0)
  assert.equal(resolveAssistantMinimapRailInset(800), ASSISTANT_MINIMAP_RAIL_INSET)
  assert.equal(resolveAssistantMinimapRailInset(400), ASSISTANT_MINIMAP_RAIL_INSET)
  const medium = resolveAssistantMinimapRailInset(200)
  assert(medium > 0 && medium < ASSISTANT_MINIMAP_RAIL_INSET, '短窗留白应随高度收紧')
  for (const height of [12, 24, 40, 48, 60, 80, 100, 200, 400, 800]) {
    const inset = resolveAssistantMinimapRailInset(height)
    assert(Number.isInteger(inset), '留白落到整像素')
    assert(inset >= 0 && inset <= height / 2, '上下留白对称且不越界')
    assert(height - inset * 2 > 0, '留白不能把轨道挤没')
    if (height >= 60) {
      assert(height - inset * 2 >= ASSISTANT_MINIMAP_MIN_TRACK_HEIGHT, '可容纳时保留最小可用轨道')
    }
  }
  const short = resolveAssistantMinimapRailInset(24)
  assert.equal(short, 0, '极矮窗口不再加额外上下留白')
})

test('minimap 刻度分组：top 百分比、轨道容量合并、索引映射覆盖全部条目', () => {
  assert.equal(resolveAssistantMinimapTopPercent(0, 3), 0)
  assert.equal(resolveAssistantMinimapTopPercent(1, 3), 50)
  assert.equal(resolveAssistantMinimapTopPercent(2, 3), 100)
  assert.equal(resolveAssistantMinimapTopPercent(5, 1), 0)
  assert.equal(resolveAssistantMinimapTopPercent(-4, 3), 0)
  assert.equal(resolveAssistantMinimapTopPercent(99, 3), 100)

  assert.equal(resolveAssistantMinimapMarkCount(0, 400), 0)
  assert.equal(resolveAssistantMinimapMarkCount(1, 400), 1)
  assert.equal(resolveAssistantMinimapMarkCount(12, 0), 12)
  assert.equal(resolveAssistantMinimapMarkCount(12, 20), 5)
  assert.equal(resolveAssistantMinimapMarkCount(3, 20), 3)
  assert.equal(resolveAssistantMinimapMarkCount(12, 400), 12)

  for (const itemCount of [2, 5, 12, 30]) {
    for (const markCount of [1, 2, 3, 5, itemCount]) {
      const groups = groupAssistantMinimapMarks(itemCount, markCount)
      const seen = new Set<number>()
      for (const group of groups) {
        assert(group.itemIndices.length > 0, '每个刻度都应对应至少一个条目')
        assert(group.topPercent >= 0 && group.topPercent <= 100)
        for (const itemIndex of group.itemIndices) {
          assert(!seen.has(itemIndex), '条目不应重复分组')
          seen.add(itemIndex)
          assert.equal(
            resolveAssistantMinimapMarkIndex(itemIndex, itemCount, markCount),
            group.markIndex,
            '分组刻度应与索引映射一致',
          )
        }
      }
      assert.equal(seen.size, itemCount, '全量条目都应落在某个刻度')
    }
  }
  assert.equal(resolveAssistantMinimapMarkIndex(0, 10, 3), 0)
  assert.equal(resolveAssistantMinimapMarkIndex(9, 10, 3), 2)
  assert.equal(resolveAssistantMinimapMarkIndex(0, 10, 10), 0)
  assert.equal(resolveAssistantMinimapMarkIndex(7, 10, 10), 7)
  const grouped = groupAssistantMinimapMarks(10, 3)
  assert.equal(grouped.length, 3)
  assert.equal(grouped[1]?.itemIndices.length, 4)
  assert.equal(grouped[0]?.topPercent, 0)
  assert.equal(grouped[2]?.topPercent, 100)
})

test('minimap 指针/键盘/滚动与夹取辅助：边界与比例解析纯逻辑可测', () => {
  assert.equal(resolveAssistantMinimapIndexFromPointer({ itemCount: 0, railTop: 0, railHeight: 100, pointerY: 0 }), null)
  assert.equal(resolveAssistantMinimapIndexFromPointer({ itemCount: 5, railTop: 0, railHeight: 0, pointerY: 0 }), null)
  assert.equal(resolveAssistantMinimapIndexFromPointer({ itemCount: 1, railTop: 0, railHeight: 100, pointerY: 999 }), 0)
  assert.equal(resolveAssistantMinimapIndexFromPointer({ itemCount: 5, railTop: 100, railHeight: 80, pointerY: 0 }), 0)
  assert.equal(resolveAssistantMinimapIndexFromPointer({ itemCount: 5, railTop: 100, railHeight: 80, pointerY: 500 }), 4)
  const pointer = (progress: number) => resolveAssistantMinimapIndexFromPointer({
    itemCount: 9, railTop: 10, railHeight: 80, pointerY: 10 + 80 * progress,
  })
  assert.equal(pointer(0), 0)
  assert.equal(pointer(0.125), 1)
  assert.equal(pointer(0.5), 4)
  assert.equal(pointer(1), 8)

  assert.equal(stepAssistantMinimapIndex(null, 1, 4), 0)
  assert.equal(stepAssistantMinimapIndex(null, -1, 4), 3)
  assert.equal(stepAssistantMinimapIndex(2, 1, 4), 3)
  assert.equal(stepAssistantMinimapIndex(3, 1, 4), 3)
  assert.equal(stepAssistantMinimapIndex(0, -1, 4), 0)
  assert.equal(stepAssistantMinimapIndex(1, 1, 0), null)

  assert.equal(resolveAssistantMinimapCurrentIndex({ itemTops: [], viewportCenter: 100, atEnd: false }), null)
  assert.equal(resolveAssistantMinimapCurrentIndex({ itemTops: [200, 300], viewportCenter: 100, atEnd: false }), 0)
  assert.equal(resolveAssistantMinimapCurrentIndex({ itemTops: [10, 120, 500], viewportCenter: 200, atEnd: false }), 1)
  assert.equal(resolveAssistantMinimapCurrentIndex({ itemTops: [10, 120, 150], viewportCenter: 400, atEnd: false }), 2)
  assert.equal(resolveAssistantMinimapCurrentIndex({ itemTops: [10, 120, 150], viewportCenter: 0, atEnd: true }), 2)

  assert.equal(resolveAssistantMinimapScrollTop({ elementTop: 0, elementHeight: 40, viewportHeight: 200, scrollHeight: 1000 }), 0)
  assert.equal(resolveAssistantMinimapScrollTop({ elementTop: 80, elementHeight: 40, viewportHeight: 200, scrollHeight: 1000 }), 0)
  assert.equal(resolveAssistantMinimapScrollTop({ elementTop: 500, elementHeight: 40, viewportHeight: 200, scrollHeight: 1000 }), 420)
  assert.equal(resolveAssistantMinimapScrollTop({ elementTop: 900, elementHeight: 40, viewportHeight: 200, scrollHeight: 1000 }), 800)
  assert.equal(resolveAssistantMinimapScrollTop({ elementTop: 10, elementHeight: 20, viewportHeight: 300, scrollHeight: 100 }), 0)

  assert.equal(resolveAssistantMinimapPreviewTop({
    anchorY: 5, previewHeight: 80, boundsTop: 0, boundsBottom: 600, inset: 8,
  }), 8)
  assert.equal(resolveAssistantMinimapPreviewTop({
    anchorY: 590, previewHeight: 80, boundsTop: 0, boundsBottom: 600, inset: 8,
  }), 512)
  assert.equal(resolveAssistantMinimapPreviewTop({
    anchorY: 300, previewHeight: 80, boundsTop: 0, boundsBottom: 600, inset: 8,
  }), 260)
  assert.equal(resolveAssistantMinimapPreviewTop({
    anchorY: 300, previewHeight: 80, boundsTop: 40, boundsBottom: 200, inset: 8,
  }), 112)
  assert.equal(resolveAssistantMinimapPreviewTop({
    anchorY: 100, previewHeight: 500, boundsTop: 0, boundsBottom: 200, inset: 8,
  }), 8)
})

test('minimap 静态契约：零 DOM 纯逻辑、token/动效/reduced-motion、无障碍与 textContent 安全', () => {
  const pure = read('src/core/ai/assistant-minimap.ts')
  const css = read('src/styles/assistant-chat.css')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.doesNotMatch(pure, /\bdocument\b|\bwindow\b|querySelector|createElement/, 'minimap 纯逻辑零 DOM')
  assert.match(ui, /import \{[\s\S]*?deriveAssistantMinimapItems[\s\S]*?\} from '\.\.\/\.\.\/core\/ai\/assistant-minimap\.ts'/)
  assert.match(ui, /resolveAssistantMinimapRailInset/, '轨道留白来自纯函数')
  assert.match(ui, /syncMinimapBounds\(\)/, '刻度区随对话滚动区范围同步')
  assert.match(ui, /minimapResizeObserver\.observe\(this\.body\)/, '滚动到底部按钮增减高度时重算轨道')
  assert.match(ui, /style\.setProperty\('--ui-minimap-rail-inset'/, '上下留白由同一 CSS 变量同时驱动轨道与点击几何')
  assert.match(ui, /addEventListener\('pointerdown', this\.onMinimapPointerDown\)/, '轨道支持按住拖动')
  assert.match(ui, /setPointerCapture\(event\.pointerId\)/, '拖出轨道仍能连续定位')
  assert.match(ui, /this\.minimapDragging[\s\S]*?this\.minimapIndexFromClientY\(event\.clientY\)[\s\S]*?this\.jumpToMinimapIndex\(index, \{ instant: true \}\)/, '拖动与点击共用同一指针解析')
  assert.match(ui, /const index = this\.minimapIndexFromClientY\(event\.clientY\)[\s\S]*?this\.jumpToMinimapIndex\(index, \{ instant: dragging \}\)/, '释放时按同一轨道定位')
  assert.match(css, /\.ai-batch \.batch-minimap-rail\s*\{[^}]*padding:\s*var\(--ui-minimap-rail-inset,\s*32px\)\s*0;/, '轨道按钮上下对称留白')
  assert.match(css, /\.ai-batch \.batch-minimap-track\s*\{[^}]*position:\s*relative;/, '刻度轨道随按钮内容区收缩，首尾位置与留白同步')
  assert.match(css, /\.ai-batch \.batch-minimap\s*\{[^}]*top:\s*0;[^}]*bottom:\s*0;/, '刻度区默认与对话区同高')
  assert.match(ui, /bubble\.dataset\.turnIndex = String\(index\)/, '用户消息 DOM 带稳定 data-turn-index')
  assert.match(ui, /dataset\.jumped = '1'/, '跳转目标短暂标记 data-jumped')
  assert.match(ui, /window\.setTimeout\([\s\S]*?\}, 1500\)/, '高亮 1.5s 后清除')
  assert.match(ui, /minimapPreviewQuestion\.textContent = title/, '预览标题只用 textContent')
  assert.match(ui, /minimapPreviewAnswer\.textContent = item\.assistantText \?\? ''/, '预览摘要只用 textContent')
  assert.doesNotMatch(ui, /insertAdjacentHTML|\.innerHTML\s*=/, 'minimap 不拼未经转义的 HTML')
  assert.match(ui, /event\.preventDefault\(\)[\s\S]*?this\.body\.scrollBy\(\{ top/, '滚轮在刻度区上 preventDefault 后 scrollBy 对话')
  assert.match(ui, /aria-label', t\('ui\.ai\.minimap\.label'\)/, '刻度区有可读标签')
  assert.match(ui, /t\('ui\.ai\.minimap\.jumpTo', \{/, '悬浮/聚焦时 aria-label 报出跳转目标')
  assert.match(ui, /event\.key === 'ArrowDown'[\s\S]*?event\.key === 'ArrowUp'[\s\S]*?event\.key === 'Home'[\s\S]*?event\.key === 'End'/, '键盘方向键/Home/End 切换条目')
  assert.match(ui, /event\.key === 'Escape'[\s\S]*?event\.stopPropagation\(\)[\s\S]*?clearMinimapPreview\(\)/, 'Escape 只清预览不误关助手')
  assert.match(ui, /minimap\.hidden = !show/, '0/1 轮隐藏刻度')
  assert.match(ui, /state === 'generating' \? this\.pendingQuestion : ''/, '待答轮次来自当前待答问题')

  assert.match(css, /\.ai-batch \.batch-minimap-preview\s*\{[^}]*pointer-events:\s*none;/, '预览卡不拦截正文点击')
  assert.match(css, /\.ai-batch\[data-view='tab'\] \.batch-minimap\s*\{[^}]*left:\s*max\(var\(--ui-gap-1\), \(100% - 800px\) \/ 2\);/, '中心标签页刻度对齐 800px 居中正文列')
  assert.match(css, /\.ai-batch \.batch-minimap-rail\s*\{[^}]*pointer-events:\s*auto;/, '刻度区可交互')
  assert.match(css, /\.ai-batch \.batch-minimap-rail:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ui-accent\);/, '刻度区有 focus-visible 轮廓')
  assert.match(ui, /batch-minimap-preview-question ui-ellipsis/, '问题复用单行省略原语')
  assert.match(css, /\.ai-batch \.batch-minimap-preview-question\s*\{[^}]*font-weight:\s*var\(--ui-fw-medium\);/, '问题粗体标题')
  assert.match(css, /\.ai-batch \.batch-minimap-preview-answer\s*\{[^}]*-webkit-line-clamp:\s*3;/, '回答最多三行省略')
  assert.match(css, /\.ai-batch \.batch-minimap-track::before\s*\{[^}]*background:\s*var\(--ui-border-subtle\);[^}]*opacity:\s*0;/, '刻度轨道细线默认隐藏，悬停/聚焦才显形，不抢正文')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\s*\{[^}]*width:\s*8px;[^}]*opacity:\s*0\.6;[^}]*transform:\s*translate\(-50%, -50%\) scaleX\(0\.85\)/, '刻度短而清晰，默认不越界')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\s*\{[^}]*transition:\s*\n?\s*transform var\(--ui-dur-1\)[^;]*,\s*\n?\s*opacity var\(--ui-dur-1\)/, '刻度 fisheye 只动 transform/opacity 且用 token')
  assert.doesNotMatch(css, /transition:\s*all/, '禁止 transition: all')
  assert.doesNotMatch(css, /var\(--c-/, '只能使用 --ui-* token')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-batch \.batch-minimap-mark\s*\{\s*transition:\s*none;/, 'reduced-motion 关闭刻度过渡')
  assert.match(css, /\.ai-batch \.batch-msg-user\[data-jumped='1'\] \.batch-user-bubble\s*\{[^}]*outline:\s*2px solid var\(--ui-accent\);/, '跳转目标用语义 token 高亮')

  for (const key of ['label', 'jumpTo', 'userMessage']) {
    assert(zh.includes(`'ui.ai.minimap.${key}'`), `中文字典包含 ui.ai.minimap.${key}`)
    assert(en.includes(`'ui.ai.minimap.${key}'`), `英文字典包含 ui.ai.minimap.${key}`)
  }
})
