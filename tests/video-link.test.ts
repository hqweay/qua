/** 视频块的纯判据：认地址、转换来回不丢东西、字幕不会撑爆模型 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isShortVideoLink, parseVideoLink, subtitleText, videoClock, videoPageUrl, videoPlayerUrl } from '../src/core/infra/video-link.ts'
import { mkBlock, remoteUrlOf } from '../src/core/model/model.ts'
import { ASSET_TYPE, loneMediaLinkOf, setBlockType } from '../src/core/model/types.ts'
import { renderMarkdown } from '../src/core/markdown/render.ts'

const page = (raw: string): string | null => {
  const v = parseVideoLink(raw)
  return v === null ? null : videoPageUrl(v)
}

test('认得出两家的各种写法，分享参数去掉，时刻和分 P 留着', () => {
  assert.equal(page('https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333.1&vd_source=abc'), 'https://www.bilibili.com/video/BV1GJ411x7h7')
  assert.equal(page('https://m.bilibili.com/video/BV1GJ411x7h7?p=3&t=90'), 'https://www.bilibili.com/video/BV1GJ411x7h7?p=3&t=90')
  assert.equal(page('https://www.bilibili.com/video/av170001'), 'https://www.bilibili.com/video/av170001')
  for (const u of ['https://youtu.be/dQw4w9WgXcQ?si=x', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=y', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/embed/dQw4w9WgXcQ']) {
    assert.equal(page(u), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  }
  assert.equal(parseVideoLink('https://youtu.be/dQw4w9WgXcQ?t=1m5s')?.start, 65)
})

test('不是视频的、冒名的站点都不认', () => {
  for (const u of ['', 'abc', 'https://www.bilibili.com/', 'https://space.bilibili.com/1', 'https://evil-bilibili.com/video/BV1GJ411x7h7', 'https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/@name', 'javascript:alert(1)']) {
    assert.equal(parseVideoLink(u), null, u)
  }
  assert.equal(isShortVideoLink('https://b23.tv/AbC123'), true)
  assert.equal(isShortVideoLink('https://example.test/b23.tv/x'), false)
})

test('播放页：弹幕跟着开关走', () => {
  const v = parseVideoLink('https://www.bilibili.com/video/BV1GJ411x7h7')!
  assert.match(videoPlayerUrl(v, true), /danmaku=1/)
  assert.match(videoPlayerUrl(v, false), /danmaku=0/)
})

const link = (url: string, v = url) => ({ id: 'l'.repeat(32), t: 'link' as const, v, url })

test('只有整行就一条视频链接才算「可以变」，夹在句子里的不算', () => {
  const url = 'https://youtu.be/dQw4w9WgXcQ'
  assert.deepEqual(loneMediaLinkOf(mkBlock([link(url, '歌')])), { url, text: '歌' })
  assert.notEqual(loneMediaLinkOf(mkBlock([link(url), { t: 'text', v: ' ' }])), null)
  assert.equal(loneMediaLinkOf(mkBlock([{ t: 'text', v: '看这个 ' }, link(url)])), null)
  assert.equal(loneMediaLinkOf(mkBlock([link('https://example.test/')])), null)
})

test('换成别的类型时远程地址不会留成没人读的旧值', () => {
  const b = mkBlock('标题', { props: { _type: ASSET_TYPE, _remote: 'https://youtu.be/dQw4w9WgXcQ' } })
  assert.notEqual(remoteUrlOf(b), '')
  setBlockType(b, 'core/quote')
  assert.equal(remoteUrlOf(b), '')
})

test('导出成普通链接，标题就是链接的字', () => {
  const b = mkBlock('标题', { props: { _type: ASSET_TYPE, _remote: 'https://youtu.be/dQw4w9WgXcQ' } })
  assert.match(renderMarkdown('markdown-outline', b), /\[标题\]\(<?https:\/\/youtu\.be\/dQw4w9WgXcQ>?\)/)
})

test('字幕：时刻写得清；太长时抽行，头尾都在', () => {
  assert.equal(videoClock(3723), '1:02:03')
  assert.equal(videoClock(67), '1:07')
  const lines = Array.from({ length: 5000 }, (_, i) => ({ at: i, text: `第${i}句话` }))
  const s = subtitleText(lines, 10_000)
  assert.ok(s.length <= 10_000)
  assert.match(s, /第0句话/)
  assert.match(s, /第4[89]\d\d句话/)
})
