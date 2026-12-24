import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ASSISTANT_MINIMAP_DEFAULT_MARK_WIDTH,
  ASSISTANT_MINIMAP_EXPANDED_MARK_WIDTH,
  ASSISTANT_MINIMAP_HIT_TOLERANCE,
  ASSISTANT_MINIMAP_MIN_ITEMS,
  ASSISTANT_MINIMAP_NAV_REACH,
  ASSISTANT_MINIMAP_NAV_SIZE,
  ASSISTANT_MINIMAP_PREVIEW_MAX_WIDTH,
  deriveAssistantMinimapItems,
  groupAssistantMinimapMarks,
  resolveAssistantMinimapCurrentIndex,
  resolveAssistantMinimapGeometry,
  resolveAssistantMinimapHitStrip,
  resolveAssistantMinimapIndexFromPointer,
  resolveAssistantMinimapMarkCount,
  resolveAssistantMinimapMarkIndex,
  resolveAssistantMinimapNaturalHeight,
  resolveAssistantMinimapPreviewLeft,
  resolveAssistantMinimapPreviewMaxWidth,
  resolveAssistantMinimapPreviewTop,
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

test('minimap 轨道高度与侧沟：自然高度 8px 间距、5 条首尾 32px、宽窄沟命中条与预览卡上限', () => {
  assert.equal(resolveAssistantMinimapNaturalHeight(0), 1)
  assert.equal(resolveAssistantMinimapNaturalHeight(1), 1)
  assert.equal(resolveAssistantMinimapNaturalHeight(2), 8)
  assert.equal(resolveAssistantMinimapNaturalHeight(5), 32)
  assert.equal(resolveAssistantMinimapNaturalHeight(12), 88)

  const count = 5
  const naturalHeight = resolveAssistantMinimapNaturalHeight(count)
  const first = resolveAssistantMinimapTopPercent(0, count) / 100 * naturalHeight
  const last = resolveAssistantMinimapTopPercent(count - 1, count) / 100 * naturalHeight
  assert.equal(last - first, 32, '5 条首尾相距 32px')

  // 间距不足 5px 时按同一轨道高度分桶，指针仍映射到具体条目。
  assert.equal(resolveAssistantMinimapMarkCount(12, 20), 5)
  assert.equal(resolveAssistantMinimapMarkIndex(0, 12, 5), 0)
  assert.equal(resolveAssistantMinimapMarkIndex(11, 12, 5), 4)
  const groupedItems = new Set<number>()
  for (const group of groupAssistantMinimapMarks(12, 5)) {
    for (const itemIndex of group.itemIndices) groupedItems.add(itemIndex)
  }
  assert.equal(groupedItems.size, 12)
  for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
    const pointerIndex = resolveAssistantMinimapIndexFromPointer({
      itemCount: 12,
      railTop: 50,
      railHeight: 20,
      pointerY: 50 + 20 * progress,
    })
    assert.equal(pointerIndex, Math.round(progress * 11), '点击/悬停仍解析到具体条目')
  }

  assert.deepEqual(resolveAssistantMinimapHitStrip(0), { left: 0, width: 0 })
  assert.deepEqual(resolveAssistantMinimapHitStrip(28), { left: 0, width: 8 })
  assert.deepEqual(resolveAssistantMinimapHitStrip(45), { left: 0, width: 8 })
  assert.deepEqual(resolveAssistantMinimapHitStrip(50), { left: 32, width: 18 })
  assert.deepEqual(resolveAssistantMinimapHitStrip(344), { left: 32, width: 40 })

  const narrow = resolveAssistantMinimapGeometry(28)
  assert.equal(narrow.railLeft, ASSISTANT_MINIMAP_NAV_SIZE / 2 - ASSISTANT_MINIMAP_DEFAULT_MARK_WIDTH / 2)
  assert.equal(narrow.stripWidth, 8)
  assert.equal(narrow.hotLeft, 2)
  assert.equal(narrow.hotWidth, 26)
  assert.equal(narrow.hotOffsetLeft, -4)
  assert.equal(narrow.navOffsetLeft, 4)
  assert.equal(narrow.previewLeft, 38)
  const narrowBarCenter = narrow.railLeft + ASSISTANT_MINIMAP_DEFAULT_MARK_WIDTH / 2
  assert(narrowBarCenter >= ASSISTANT_MINIMAP_NAV_SIZE / 2, '窄沟整体内缩后 20px 导航钮不越左缘')
  assert(narrow.hotLeft + narrow.hotWidth <= 28, '热区止于可用左侧沟，正文选择优先')
  assert.equal(narrow.hotWidth, ASSISTANT_MINIMAP_EXPANDED_MARK_WIDTH + ASSISTANT_MINIMAP_HIT_TOLERANCE * 2 - 6)

  const wide = resolveAssistantMinimapGeometry(344)
  assert.equal(wide.railLeft, 32)
  assert.equal(wide.stripWidth, 40)
  assert.equal(wide.hotLeft, 28)
  assert.equal(wide.hotWidth, 32)
  assert.equal(wide.hotOffsetLeft, -4)
  assert.equal(wide.previewLeft, 64)
  assert.equal(wide.hotWidth, ASSISTANT_MINIMAP_EXPANDED_MARK_WIDTH + ASSISTANT_MINIMAP_HIT_TOLERANCE * 2)

  const mid = resolveAssistantMinimapGeometry(50)
  assert.equal(mid.railLeft, 32)
  assert.equal(mid.hotLeft, 28)
  assert.equal(mid.hotWidth, 22)
  assert.equal(mid.previewLeft, 64)
  assert.equal(mid.hotLeft + mid.hotWidth, 50, '中等沟宽时热区同样不越正文左缘')
  const empty = resolveAssistantMinimapGeometry(0)
  assert.equal(empty.railLeft, 0)
  assert.equal(empty.hotWidth, 0)
  assert.equal(empty.navOffsetLeft, ASSISTANT_MINIMAP_NAV_SIZE / 2)
  assert(empty.railLeft + empty.navOffsetLeft - ASSISTANT_MINIMAP_NAV_SIZE / 2 >= 0, '零沟时导航钮左缘也不越 0')
  assert.equal(ASSISTANT_MINIMAP_HIT_TOLERANCE, 4)
  assert.equal(ASSISTANT_MINIMAP_NAV_REACH, ASSISTANT_MINIMAP_NAV_SIZE + 6)

  assert.equal(resolveAssistantMinimapPreviewLeft(6), 38)
  assert.equal(resolveAssistantMinimapPreviewLeft(32), 64)
  assert.equal(resolveAssistantMinimapPreviewMaxWidth(360, 38), 314)
  assert.equal(resolveAssistantMinimapPreviewMaxWidth(340, 38), 294)
  assert.equal(resolveAssistantMinimapPreviewMaxWidth(1440, 64), ASSISTANT_MINIMAP_PREVIEW_MAX_WIDTH)
  assert.equal(resolveAssistantMinimapPreviewMaxWidth(100, 38), 54)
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
  const ui = read('src/ui/overlay/assistant-minimap.ts') + read('src/ui/overlay/ai-batch.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  assert.doesNotMatch(pure, /\bdocument\b|\bwindow\b|querySelector|createElement/, 'minimap 纯逻辑零 DOM')
  assert.match(ui, /import \{[\s\S]*?deriveAssistantMinimapItems[\s\S]*?\} from '\.\.\/\.\.\/core\/ai\/assistant-minimap\.ts'/)
  assert.match(ui, /resolveAssistantMinimapNaturalHeight/, '轨道高度按条目自然间距派生')
  assert.match(ui, /resolveAssistantMinimapGeometry/, '轨道内缩与稳定热区来自纯函数')
  assert.match(ui, /syncMinimapBounds\(\)/, '刻度区随对话滚动区范围同步')
  assert.match(ui, /syncMinimapGeometry\(\)/, '侧沟宽度只驱动几何与热区')
  assert.match(ui, /setMinimapCssVar\('--ui-minimap-rail-left'/, '轨道左缘进入 CSS 变量')
  assert.match(ui, /setMinimapCssVar\('--ui-minimap-strip-width'/, '轨道带宽度进入 CSS 变量')
  assert.match(ui, /setMinimapCssVar\('--ui-minimap-hit-offset-left'/, '热区相对轨道偏移进入 CSS 变量')
  assert.match(ui, /setMinimapCssVar\('--ui-minimap-hit-width'/, '热区宽度进入 CSS 变量')
  assert.match(ui, /setMinimapCssVar\('--ui-minimap-nav-left'/, '导航钮偏移进入 CSS 变量')
  assert.match(ui, /setMinimapCssVar\('--ui-minimap-rail-natural'/, '轨道自然高度进入 CSS 变量')
  assert.match(ui, /minimapResizeObserver\.observe\(this\.body\)/, '滚动到底部按钮增减高度时重算轨道')
  assert.match(ui, /addEventListener\('pointerdown', this\.onMinimapPointerDown\)/, '轨道支持按住拖动')
  assert.match(ui, /setPointerCapture\(event\.pointerId\)/, '拖出轨道仍能连续定位')
  assert.match(ui, /this\.minimapDragging[\s\S]*?this\.minimapIndexFromClientY\(event\.clientY\)[\s\S]*?this\.jumpToMinimapIndex\(index, \{ instant: true \}\)/, '拖动与点击共用同一可见轨道解析')
  assert.match(ui, /const index = this\.minimapIndexFromClientY\(event\.clientY\)[\s\S]*?this\.jumpToMinimapIndex\(index, \{ instant: dragging \}\)/, '释放时按同一可见轨道定位')
  assert.match(ui, /minimapZoneFromClientY[\s\S]*?ASSISTANT_MINIMAP_HIT_TOLERANCE/, '热区上下用可见轨道 ±4px 分类')
  assert.match(ui, /updateMinimapHover[\s\S]*?this\.setMinimapZone\(zone\)/, '悬停区域状态按指针分区更新')
  assert.match(ui, /zone !== 'track'[\s\S]*?event\.preventDefault\(\)[\s\S]*?return/, '轨道外（箭头区/空隙）指针按下不跳转')
  assert.match(ui, /addEventListener\('pointermove', this\.onMinimapPointerMove\)/, '指针移动挂在稳定热区祖先上')
  assert.match(ui, /addEventListener\('pointerleave', this\.onMinimapPointerLeave\)/, '离开只收起预览与箭头')
  assert.match(ui, /resolveAssistantMinimapPreviewMaxWidth/, '预览卡宽度上限 320 并避开右缘')
  assert.match(ui, /forwardAssistantMinimapWheel\(event, this\.body\)/, '刻度区滚轮转发到对话滚动容器')
  assert.match(ui, /setupNav\(this\.minimapPrev, 'previous', 'chevron-up'\)/, '轨道上方有上一轮导航')
  assert.match(ui, /setupNav\(this\.minimapNext, 'next', 'chevron-down'\)/, '轨道下方有下一轮导航')
  assert.match(ui, /bubble\.dataset\.turnIndex = String\(index\)/, '用户消息 DOM 带稳定 data-turn-index')
  assert.match(ui, /dataset\.jumped = '1'/, '跳转目标短暂标记 data-jumped')
  assert.match(ui, /window\.setTimeout\([\s\S]*?\}, 1500\)/, '高亮 1.5s 后清除')
  assert.match(ui, /minimapPreviewQuestion\.textContent = title/, '预览标题只用 textContent')
  assert.match(ui, /minimapPreviewAnswer\.textContent = item\.assistantText \?\? ''/, '预览摘要只用 textContent')
  assert.doesNotMatch(ui, /insertAdjacentHTML|\.innerHTML\s*=/, 'minimap 不拼未经转义的 HTML')
  assert.match(ui, /aria-label', t\('ui\.ai\.minimap\.label'\)/, '刻度区有可读标签')
  assert.match(ui, /t\('ui\.ai\.minimap\.jumpTo', \{/, '悬浮/聚焦时 aria-label 报出跳转目标')
  assert.match(ui, /event\.key === 'ArrowDown'[\s\S]*?event\.key === 'ArrowUp'[\s\S]*?event\.key === 'Home'[\s\S]*?event\.key === 'End'/, '键盘方向键/Home/End 切换条目')
  assert.match(ui, /event\.key === 'Escape'[\s\S]*?event\.stopPropagation\(\)[\s\S]*?clearMinimapPreview\(\)/, 'Escape 只清预览不误关助手')
  assert.match(ui, /minimap\.hidden = !show/, '0/1 轮隐藏刻度')
  assert.match(ui, /state === 'generating' \? this\.pendingQuestion : ''/, '待答轮次来自当前待答问题')

  assert.match(css, /\.ai-batch \.batch-minimap-preview\s*\{[^}]*pointer-events:\s*none;/, '预览卡不拦截正文点击')
  assert.match(css, /\.ai-batch \.batch-minimap-preview\s*\{[^}]*width:\s*320px;/, '预览卡宽上限 320')
  assert.match(css, /\.ai-batch \.batch-minimap\s*\{[^}]*top:\s*0;[^}]*bottom:\s*0;[^}]*left:\s*0;/, '刻度区铺在可用聊天高度内')
  assert.match(css, /\.ai-batch \.batch-minimap-stage\s*\{[^}]*top:\s*50%;[^}]*left:\s*var\(--ui-minimap-rail-left, 0px\);[^}]*width:\s*var\(--ui-minimap-strip-width, 8px\);[^}]*height:\s*min\(var\(--ui-minimap-rail-natural, 8px\),\s*max\(4rem,\s*calc\(100% - 14\.75rem\)\),\s*100%\);[^}]*transform:\s*translateY\(-50%\);/, '轨道按自然高度垂直居中并在超短容器封顶 100%')
  assert.doesNotMatch(css, /data-gutter/, '宽窄沟均常驻显示，不再用 data-gutter 控制显隐')
  assert.doesNotMatch(css, /\.batch-minimap:hover \.batch-minimap-nav/, '悬停任意刻度不再让上下箭头全亮')
  assert.match(css, /\.ai-batch \.batch-minimap-rail\s*\{[^}]*top:\s*calc\(-1 \* var\(--ui-minimap-hit-extend-top, 26px\)\);[^}]*bottom:\s*calc\(-1 \* var\(--ui-minimap-hit-extend-bottom, 26px\)\);[^}]*left:\s*var\(--ui-minimap-hit-offset-left, -4px\);[^}]*width:\s*var\(--ui-minimap-hit-width, 24px\);[^}]*pointer-events:\s*auto;/, '热区与视觉轨道分离，按上下延伸与可用沟宽定位')
  assert.match(css, /\.ai-batch \.batch-minimap-stage:has\(\.batch-minimap-rail:focus-visible\) \.batch-minimap-track\s*\{[^}]*outline:\s*2px solid var\(--ui-focus-ring-color\);/, '刻度区键盘聚焦轮廓画在可见轨道上（统一灰环）')
  assert.match(css, /\.ai-batch \.batch-minimap-nav\s*\{[^}]*left:\s*var\(--ui-minimap-nav-left, 4px\);[^}]*width:\s*20px;[^}]*height:\s*20px;[^}]*transform:\s*translateX\(-50%\);/, '20px 导航钮中心对准静止 8px 短条中线（零沟时由 nav-left 右移夹到 0）')
  assert.match(css, /\.ai-batch \.batch-minimap-nav-prev\s*\{[^}]*bottom:\s*calc\(100% \+ 6px\);/, '上方导航贴在轨道上方')
  assert.match(css, /\.ai-batch \.batch-minimap-nav-next\s*\{[^}]*top:\s*calc\(100% \+ 6px\);/, '下方导航贴在轨道下方')
  assert.match(css, /\.ai-batch \.batch-minimap\[data-zone='prev'\] \.batch-minimap-nav-prev:not\(:disabled\),[\s\S]*?\.ai-batch \.batch-minimap\[data-zone='next'\] \.batch-minimap-nav-next:not\(:disabled\),/, '仅在对应导航区显对应箭头')
  assert.match(css, /\.ai-batch \.batch-minimap-rail:focus-visible ~ \.batch-minimap-nav:not\(:disabled\),/, '键盘聚焦刻度时显可用箭头')
  assert.match(css, /\.ai-batch \.batch-minimap-nav:disabled\s*\{[^}]*pointer-events:\s*none;/, '禁用箭头不拦截指针')
  assert.match(ui, /batch-minimap-preview-question ui-ellipsis/, '问题复用单行省略原语')
  assert.match(css, /\.ai-batch \.batch-minimap-preview-question\s*\{[^}]*font-weight:\s*var\(--ui-fw-medium\);/, '问题粗体标题')
  assert.match(css, /\.ai-batch \.batch-minimap-preview-answer\s*\{[^}]*-webkit-line-clamp:\s*3;/, '回答最多三行省略')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\s*\{[^}]*left:\s*0;[^}]*width:\s*24px;[^}]*height:\s*2px;[^}]*transform:\s*translateY\(-50%\) scaleX\(0\.3333\);[^}]*transform-origin:\s*left center;/, '左对齐 2px 圆条，默认 8px')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\[data-emphasis='0'\]\s*\{[^}]*scaleX\(1\);/, '悬停当前 24px')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\[data-emphasis='1'\]\s*\{[^}]*scaleX\(0\.6667\);/, '相邻 16px')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\[data-emphasis='2'\]\s*\{[^}]*scaleX\(0\.4167\);/, '再邻 10px')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\s*\{[^}]*transition:[\s\S]*?transform 150ms[^;]*,[\s\S]*?opacity 150ms/, '刻度 fisheye 150ms transform/opacity')
  assert.match(css, /\.ai-batch \.batch-minimap-mark\[data-in-view='1'\]\s*\{[^}]*background:\s*var\(--ui-text\);[^}]*opacity:\s*0\.55;/, '视区内的刻度加深')
  assert.doesNotMatch(css, /transition:\s*all/, '禁止 transition: all')
  assert.doesNotMatch(css, /var\(--c-/, '只能使用 --ui-* token')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ai-batch \.batch-minimap-mark[^}]*transition:\s*none;/, 'reduced-motion 关闭刻度过渡')
  assert.match(css, /\.ai-batch \.batch-msg-user\[data-jumped='1'\] \.batch-user-bubble\s*\{[^}]*outline:\s*2px solid var\(--ui-accent\);/, '跳转目标用语义 token 高亮')

  const wheel = read('src/ui/overlay/assistant-minimap-wheel.ts')
  assert.match(wheel, /MOUSE_WHEEL_SCROLL_MS = 150/, '离散滚轮 150ms glide')
  assert.match(wheel, /prefers-reduced-motion: reduce/, '减少动态效果时瞬时滚动')
  assert.match(wheel, /event\.defaultPrevented \|\| event\.ctrlKey \|\| event\.deltaY === 0 \|\| isHorizontalWheel\(event\)/, '滚轮前置条件：已处理/ctrl/无位移/横向不接管')

  for (const key of ['label', 'jumpTo', 'userMessage', 'previous', 'next']) {
    assert(zh.includes(`'ui.ai.minimap.${key}'`), `中文字典包含 ui.ai.minimap.${key}`)
    assert(en.includes(`'ui.ai.minimap.${key}'`), `英文字典包含 ui.ai.minimap.${key}`)
  }
})
