/** 媒体源与能力：本地视频/音频与在线视频/音频由同一份来源派生，不按块类型分叉。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/model/model.ts'
import { ASSET_TYPE } from '../src/core/model/types.ts'
import { MEDIA_FACE_ICON } from '../src/core/infra/assets.ts'
import { mediaCapabilitiesOf, mediaSourceKeyOf, mediaSourceOf, type MediaSource } from '../src/view/media-source.ts'
import { assetFaceIconOf, assetNameKindOf } from '../src/view/asset-views.ts'
import { classifyMediaInput } from '../src/core/infra/media-input.ts'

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
  const remoteAudio: MediaSource = { kind: 'remote', url: 'https://cdn.example.com/podcast.mp3', media: 'audio' }
  assert.deepEqual(mediaCapabilitiesOf(video), { engine: 'html-video', visual: true, site: false, timeNote: true })
  assert.deepEqual(mediaCapabilitiesOf(audio), { engine: 'html-audio', visual: false, site: false, timeNote: false })
  assert.deepEqual(mediaCapabilitiesOf(remote), { engine: 'webview', visual: true, site: true, timeNote: false })
  assert.deepEqual(mediaCapabilitiesOf(remoteAudio), { engine: 'html-audio', visual: false, site: false, timeNote: false })
  assert.notEqual(mediaSourceKeyOf(video), mediaSourceKeyOf(audio))
  assert.notEqual(mediaSourceKeyOf(remote), mediaSourceKeyOf(remoteAudio))
})

test('媒体输入自动识别：在线视频/音频链接、本机路径、不支持的网址与无效字', () => {
  assert.deepEqual(classifyMediaInput('https://www.bilibili.com/video/BV1GJ411x7h7?p=2'), {
    kind: 'remote',
    url: 'https://www.bilibili.com/video/BV1GJ411x7h7?p=2',
  })
  assert.equal(classifyMediaInput('https://b23.tv/AbC123').kind, 'remote')
  assert.deepEqual(classifyMediaInput('https://cdn.example.com/2026/podcast.mp3?token=abc'), {
    kind: 'remote',
    url: 'https://cdn.example.com/2026/podcast.mp3?token=abc',
  })
  assert.equal(classifyMediaInput('https://cdn.example.com/episode.M4A').kind, 'remote')
  assert.deepEqual(classifyMediaInput('/Users/me/Movies/a.mp4'), { kind: 'local', path: '/Users/me/Movies/a.mp4' })
  assert.deepEqual(classifyMediaInput('~/Music/a.flac'), { kind: 'local', path: '~/Music/a.flac' })
  assert.deepEqual(classifyMediaInput('file:///Users/me/a%20b.m4a'), { kind: 'local', path: '/Users/me/a b.m4a' })
  assert.equal(classifyMediaInput('https://example.com/x').kind, 'unsupported-url')
  assert.deepEqual(classifyMediaInput('普通文字'), { kind: 'invalid' })
})

test('mediaSourceOf：在线视频/音频块给远程来源；普通块没有媒体来源', () => {
  const online = mkBlock('视频', {
    props: { _type: ASSET_TYPE, _remote: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  })
  const source = mediaSourceOf(online)
  assert.equal(source?.kind, 'remote')
  assert.equal(source?.kind === 'remote' && source.media === 'video' ? source.link.id : '', 'dQw4w9WgXcQ')
  assert.equal(assetNameKindOf(online), 'video')
  assert.equal(assetFaceIconOf(online), MEDIA_FACE_ICON.video)

  const onlineAudio = mkBlock('播客', {
    props: { _type: ASSET_TYPE, _remote: 'https://cdn.example.com/podcast.mp3?token=abc' },
  })
  const audioSource = mediaSourceOf(onlineAudio)
  assert.deepEqual(audioSource, {
    kind: 'remote',
    url: 'https://cdn.example.com/podcast.mp3?token=abc',
    media: 'audio',
  })
  assert.equal(assetNameKindOf(onlineAudio), 'audio')
  assert.equal(assetFaceIconOf(onlineAudio), MEDIA_FACE_ICON.audio)
  assert.equal(mediaSourceOf(mkBlock('普通块')), null)
})
