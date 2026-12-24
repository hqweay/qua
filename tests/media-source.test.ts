/** 媒体源与能力：本地视频/音频/在线视频由同一份来源派生，不按块类型分叉。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { mediaCapabilitiesOf, mediaSourceKeyOf, mediaSourceOf, type MediaSource } from '../src/view/media-source.ts'

test('媒体能力：视频/音频/远程各一格（引擎、画面、站点工具、时间锚）', () => {
  const video: MediaSource = {
    kind: 'owned',
    url: 'qua-asset://a',
    mime: 'video/mp4',
    media: 'video',
    hash: 'a'.repeat(64),
  }
  const audio: MediaSource = {
    kind: 'owned',
    url: 'qua-asset://b',
    mime: 'audio/mpeg',
    media: 'audio',
    hash: 'b'.repeat(64),
  }
  const remote: MediaSource = {
    kind: 'remote',
    url: 'https://youtu.be/dQw4w9WgXcQ',
    media: 'video',
    site: 'youtube',
    link: { site: 'youtube', id: 'dQw4w9WgXcQ', page: 1, start: 0 },
  }
  assert.deepEqual(mediaCapabilitiesOf(video), { engine: 'html-video', visual: true, site: false, timeNote: true })
  assert.deepEqual(mediaCapabilitiesOf(audio), { engine: 'html-audio', visual: false, site: false, timeNote: false })
  assert.deepEqual(mediaCapabilitiesOf(remote), { engine: 'webview', visual: true, site: true, timeNote: false })
  assert.notEqual(mediaSourceKeyOf(video), mediaSourceKeyOf(audio))
})

test('mediaSourceOf：在线视频块给远程来源；普通块没有媒体来源', () => {
  const online = mkBlock('视频', {
    props: { _type: 'core/video', _video: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  })
  const source = mediaSourceOf(online)
  assert.equal(source?.kind, 'remote')
  assert.equal(source?.kind === 'remote' ? source.link.id : '', 'dQw4w9WgXcQ')
  assert.equal(mediaSourceOf(mkBlock('普通块')), null)
})
