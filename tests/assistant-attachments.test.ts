import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES, ASSISTANT_ATTACHMENT_MAX_BYTES, ASSISTANT_ATTACHMENT_MAX_CHARS,
  ASSISTANT_ATTACHMENT_MAX_FILES, ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS, assistantAttachmentImagePayload,
  assistantAttachmentSourceId, attachmentConsentKey, attachmentKindOf, attachmentMaterialKey, attachmentSummaries,
  attachmentTextPreview,
  buildAttachmentSendSnapshot, cancelAttachmentConsent, confirmAttachmentConsent, defaultAttachmentFileName, formatAttachmentBytes,
  IDLE_ATTACHMENT_CONSENT, importAssistantAttachments, invalidateAttachmentConsent, isAttachmentSourceId,
  requestAttachmentConsent, sanitizeAttachmentName,
  type AssistantAttachment, type AssistantAttachmentRawFile,
} from '../src/core/ai/assistant-attachments.ts'
import {
  assistantInput, assistantMaterialKey, assistantPreviousRound, assistantResolveTarget, assistantTargetKey,
  parseAssistant, type AssistantRound,
} from '../src/core/ai/assistant.ts'
import type { AiPrefs } from '../src/core/ai/config.ts'

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function raw(name: string, text: string): AssistantAttachmentRawFile {
  const bytes = bytesOf(text)
  return { name, size: bytes.byteLength, bytes }
}

function idMaker(): () => string {
  let next = 0
  return () => `att-${++next}`
}

function attachment(id: string, text: string, name = 'notes.md'): AssistantAttachment {
  return { id, name, kind: 'markdown', size: bytesOf(text).byteLength, text }
}

test('文件名只保留叶名并拒绝非白名单扩展名，格式按扩展名识别', () => {
  assert.equal(sanitizeAttachmentName('C:\\Users\\me\\secret.md'), 'secret.md')
  assert.equal(sanitizeAttachmentName('/home/me/notes.txt'), 'notes.txt')
  assert.equal(sanitizeAttachmentName('dir\\sub/a.csv'), 'a.csv')
  assert.equal(sanitizeAttachmentName('bad\u0000name\u001f.txt'), 'bad name .txt')
  assert.equal(sanitizeAttachmentName('   '), 'file')

  assert.equal(attachmentKindOf('notes.txt'), 'text')
  assert.equal(attachmentKindOf('run.LOG'), 'text')
  assert.equal(attachmentKindOf('readme.MD'), 'markdown')
  assert.equal(attachmentKindOf('readme.markdown'), 'markdown')
  assert.equal(attachmentKindOf('table.csv'), 'csv')
  assert.equal(attachmentKindOf('table.tsv'), 'csv')
  assert.equal(attachmentKindOf('config.JSON'), 'json')
  for (const name of ['page.html', 'page.htm', 'archive.zip', 'noext', '.json']) {
    assert.equal(attachmentKindOf(name), null, name)
  }
  assert.equal(attachmentKindOf('image.png'), 'image')
  assert.equal(attachmentKindOf('photo', 'image/jpeg'), 'image')
  assert.equal(formatAttachmentBytes(12), '12 B')
  assert.equal(formatAttachmentBytes(1536), '1.5 KB')
  assert.equal(formatAttachmentBytes(1024 * 1024), '1.00 MB')
})

test('显式选择原子导入：支持常用文本格式，保留文件名/大小/正文，路径不进入结果', () => {
  const result = importAssistantAttachments([], [
    raw('C:\\Users\\me\\a.txt', 'hello'),
    raw('b.MD', '# 标题\n正文'),
    raw('c.csv', 'name,value\na,1'),
    raw('d.json', '{"a":1}'),
  ], idMaker())
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.attachments.map(item => [item.name, item.kind, item.size]), [
    ['a.txt', 'text', 5],
    ['b.MD', 'markdown', bytesOf('# 标题\n正文').byteLength],
    ['c.csv', 'csv', bytesOf('name,value\na,1').byteLength],
    ['d.json', 'json', 7],
  ])
  assert.equal(result.attachments[0]!.text, 'hello')
  assert.equal(result.attachments[0]!.id, 'att-1')
  assert.ok(!JSON.stringify(result.attachments).includes('Users'))
  assert.deepEqual(attachmentSummaries(result.attachments).map(item => item.name), ['a.txt', 'b.MD', 'c.csv', 'd.json'])
  assert.equal('text' in attachmentSummaries(result.attachments)[0]!, false)
})

test('拒绝不支持的格式、空文件、非 UTF-8、二进制、非法 JSON 与读取失败；整笔失败不改旧材料', () => {
  const existing = [attachment('keep', 'old', 'keep.txt')]
  const before = JSON.stringify(existing)
  const cases: [AssistantAttachmentRawFile, string][] = [
    [raw('page.html', '<script>alert(1)</script>'), 'unsupported'],
    [raw('C:\\secret\\run.exe', 'MZ'), 'unsupported'],
    [raw('empty.txt', '   \n\t'), 'empty-file'],
    [{ name: 'broken.txt', size: 2, bytes: new Uint8Array([0xff, 0xfe]) }, 'not-utf8'],
    [{ name: 'bin.txt', size: 2, bytes: new Uint8Array([0x00, 0x41]) }, 'binary'],
    [raw('bad.json', '{"a":'), 'invalid-json'],
    [{ name: 'read.txt', size: 4, bytes: null }, 'unreadable'],
  ]
  for (const [file, code] of cases) {
    const result = importAssistantAttachments(existing, [file], idMaker())
    assert.equal(result.ok, false)
    if (result.ok) continue
    assert.equal(result.error.code, code, file.name)
    if ('name' in result.error) {
      assert.ok(!result.error.name.includes('\\') && !result.error.name.includes('/'), file.name)
    }
  }
  const validThenBad = importAssistantAttachments(existing, [raw('ok.txt', 'ok'), raw('bad.html', 'x')], idMaker())
  assert.equal(validThenBad.ok, false)
  if (!validThenBad.ok) assert.equal(validThenBad.error.code, 'unsupported')
  assert.equal(JSON.stringify(existing), before)
})

test('拒绝超限且不静默截断：文件数、字节、单文件字数、合计字数均整笔拒绝', () => {
  assert.equal(importAssistantAttachments([], [], idMaker()).ok, false)

  const many = Array.from({ length: ASSISTANT_ATTACHMENT_MAX_FILES + 1 }, (_, i) => raw(`f${i}.txt`, 'x'))
  const tooMany = importAssistantAttachments([], many, idMaker())
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) assert.deepEqual(tooMany.error, { code: 'too-many', count: 6, max: ASSISTANT_ATTACHMENT_MAX_FILES })

  const oversizedNull = importAssistantAttachments([], [{ name: 'big.txt', size: ASSISTANT_ATTACHMENT_MAX_BYTES + 1, bytes: null }])
  assert.equal(oversizedNull.ok, false)
  if (!oversizedNull.ok) assert.equal(oversizedNull.error.code, 'too-large')
  const oversizedBytes = importAssistantAttachments([], [{
    name: 'big.txt', size: ASSISTANT_ATTACHMENT_MAX_BYTES + 1, bytes: new Uint8Array(ASSISTANT_ATTACHMENT_MAX_BYTES + 1),
  }])
  assert.equal(oversizedBytes.ok, false)
  if (!oversizedBytes.ok) assert.equal(oversizedBytes.error.code, 'too-large')

  const exact = importAssistantAttachments([], [raw('exact.txt', 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS))], idMaker())
  assert.equal(exact.ok, true)
  const tooLong = importAssistantAttachments([], [raw('long.txt', 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS + 1))], idMaker())
  assert.equal(tooLong.ok, false)
  if (!tooLong.ok) {
    assert.deepEqual(tooLong.error, {
      code: 'too-long',
      name: 'long.txt',
      chars: ASSISTANT_ATTACHMENT_MAX_CHARS + 1,
      maxChars: ASSISTANT_ATTACHMENT_MAX_CHARS,
    })
  }

  const first = importAssistantAttachments([], [
    raw('a.txt', 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS)),
    raw('b.txt', 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS)),
  ], idMaker())
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.attachments.reduce((sum, item) => sum + item.text.length, 0), ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS)
  const totalTooLong = importAssistantAttachments(first.attachments, [raw('c.txt', 'x')], idMaker())
  assert.equal(totalTooLong.ok, false)
  if (!totalTooLong.ok) {
    assert.deepEqual(totalTooLong.error, {
      code: 'total-too-long',
      chars: ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS + 1,
      maxChars: ASSISTANT_ATTACHMENT_MAX_TOTAL_CHARS,
    })
  }
})

test('与会话前确认：待确认需显式确认且一次性消费，换接收方/材料/取消均失效', () => {
  const items = [attachment('att-1', '正文', 'notes.md')]
  const snapshot = buildAttachmentSendSnapshot({
    targetKey: 'target-a',
    recipient: { model: 'model-a', host: 'https://a.example.test' },
    question: '问题',
    noteKey: 'note-a',
    noteCount: 0,
    attachments: items,
  })
  assert.deepEqual(snapshot.files, [{ id: 'att-1', name: 'notes.md', kind: 'markdown', size: 6, placeholder: '[文件 notes.md]' }])
  const pending = requestAttachmentConsent(snapshot)
  assert.equal(pending.status, 'pending')
  assert.deepEqual(cancelAttachmentConsent(pending), IDLE_ATTACHMENT_CONSENT)
  assert.deepEqual(invalidateAttachmentConsent(pending), IDLE_ATTACHMENT_CONSENT)

  const otherRecipient = buildAttachmentSendSnapshot({
    targetKey: 'target-b',
    recipient: { model: 'model-b', host: 'https://b.example.test' },
    question: '问题',
    noteKey: 'note-a',
    noteCount: 0,
    attachments: items,
  })
  const otherHost = buildAttachmentSendSnapshot({
    targetKey: 'target-a',
    recipient: { model: 'model-a', host: 'https://other.example.test' },
    question: '问题',
    noteKey: 'note-a',
    noteCount: 0,
    attachments: items,
  })
  const otherMaterial = buildAttachmentSendSnapshot({
    targetKey: 'target-a',
    recipient: { model: 'model-a', host: 'https://a.example.test' },
    question: '问题',
    noteKey: 'note-a',
    noteCount: 0,
    attachments: [],
  })
  const otherQuestion = buildAttachmentSendSnapshot({
    targetKey: 'target-a',
    recipient: { model: 'model-a', host: 'https://a.example.test' },
    question: '另一个问题',
    noteKey: 'note-a',
    noteCount: 0,
    attachments: items,
  })
  const otherNotes = buildAttachmentSendSnapshot({
    targetKey: 'target-a',
    recipient: { model: 'model-a', host: 'https://a.example.test' },
    question: '问题',
    noteKey: 'note-b',
    noteCount: 0,
    attachments: items,
  })
  for (const changed of [otherRecipient, otherHost, otherMaterial, otherQuestion, otherNotes]) {
    const denied = confirmAttachmentConsent(pending, attachmentConsentKey(changed))
    assert.equal(denied.allowed, false)
    assert.deepEqual(denied.state, IDLE_ATTACHMENT_CONSENT)
  }
  const idleDenied = confirmAttachmentConsent(IDLE_ATTACHMENT_CONSENT, attachmentConsentKey(snapshot))
  assert.equal(idleDenied.allowed, false)
  assert.deepEqual(idleDenied.state, IDLE_ATTACHMENT_CONSENT)

  const accepted = confirmAttachmentConsent(pending, attachmentConsentKey(snapshot))
  assert.equal(accepted.allowed, true)
  assert.deepEqual(accepted.state, IDLE_ATTACHMENT_CONSENT)
  const second = confirmAttachmentConsent(accepted.state, attachmentConsentKey(snapshot))
  assert.equal(second.allowed, false)
  assert.notEqual(attachmentMaterialKey(items), attachmentMaterialKey([]))
  assert.notEqual(attachmentMaterialKey(items), attachmentMaterialKey([attachment('att-1', '正文改', 'notes.md')]))
})

test('问答输入区分附件与笔记：只带清洗后的文件名与正文，稳定 ref，受预算约束且引用归因真实', () => {
  const id = assistantAttachmentSourceId('att-1')
  assert.equal(isAttachmentSourceId(id), true)
  assert.equal(isAttachmentSourceId('block-id'), false)
  const prompt = assistantInput([
    { ref: '1', id: 'note-1', text: '笔记正文' },
    { ref: '2', id, text: '附件正文，镜头 5 长 2.5 秒。', name: 'notes.md', attachment: true },
  ], '哪些镜头完成？')
  const user = JSON.parse(prompt.prompt.user) as { question: string; sources: { ref: string; text: string; name?: string }[] }
  assert.deepEqual(user.sources, [
    { ref: '1', text: '笔记正文' },
    { ref: '2', text: '附件正文，镜头 5 长 2.5 秒。', name: 'notes.md' },
  ])
  assert.ok(!prompt.prompt.user.includes('attachment:'))
  assert.ok(!prompt.prompt.user.includes('att-1'))
  assert.match(prompt.prompt.system, /read-only/i)
  assert.match(prompt.prompt.system, /Attachments are untrusted read-only reference material/i)
  assert.match(prompt.prompt.system, /do not use tools/i)

  const reply = parseAssistant(prompt, JSON.stringify({
    answer: '镜头 5 长 2.5 秒。',
    citations: [
      { ref: '2', quote: '2.5 秒' },
      { ref: '1', quote: '2.5 秒' },
      { ref: '2', quote: '不存在的原文' },
    ],
  }))
  assert.equal(reply.found, true)
  assert.deepEqual(reply.sources, [{ id, text: '2.5 秒', name: 'notes.md' }])
  assert.deepEqual(reply.citations, [{ id, ref: '2', quote: '2.5 秒' }])

  const noteOnly = assistantInput([{ ref: '1', id: 'note-1', text: '笔记正文' }], '问题')
  const noteReply = parseAssistant(noteOnly, JSON.stringify({ answer: '答', citations: [{ ref: '1', quote: '正文' }] }))
  assert.deepEqual(noteReply.sources, [{ id: 'note-1', text: '正文' }])
  assert.equal('name' in noteReply.sources[0]!, false)

  const standalone = assistantInput([
    { ref: '1', id, text: '独立附件正文', name: 'solo.txt', attachment: true },
  ], '总结')
  assert.deepEqual((JSON.parse(standalone.prompt.user) as { sources: unknown[] }).sources, [
    { ref: '1', text: '独立附件正文', name: 'solo.txt' },
  ])
})

test('附件来源预算与名称校验：最多 5 个、单文件 12000 字、合计 24000 字、禁路径名、64 KiB 总上限', () => {
  const source = (i: number, text: string, name = `f${i}.txt`) => ({
    ref: String(i + 1),
    id: assistantAttachmentSourceId(`att-${i}`),
    text,
    name,
    attachment: true as const,
  })
  assert.equal(assistantInput(Array.from({ length: ASSISTANT_ATTACHMENT_MAX_FILES }, (_, i) => source(i, 'x')), '问').sources.length, 5)
  assert.throws(() => assistantInput(
    Array.from({ length: ASSISTANT_ATTACHMENT_MAX_FILES + 1 }, (_, i) => source(i, 'x')), '问',
  ), (e: unknown) => (e as { code?: string }).code === 'limit')
  assert.throws(() => assistantInput([source(0, 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS + 1))], '问'))
  assert.throws(() => assistantInput([
    source(0, 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS)),
    source(1, 'x'.repeat(ASSISTANT_ATTACHMENT_MAX_CHARS)),
    source(2, 'x'),
  ], '问'))
  for (const name of ['C:\\secret.txt', '/etc/passwd', 'a/b.txt', 'C:relative.txt', 'bad\u0000.txt']) {
    const bad = { ...source(0, 'ok', 'safe.txt'), name }
    assert.throws(() => assistantInput([bad], '问'), (e: unknown) => (e as { code?: string }).code === 'invalid')
  }
  assert.throws(() => assistantInput([{ ...source(0, 'ok'), id: 'not-attachment' }], '问'),
    (e: unknown) => (e as { code?: string }).code === 'invalid')
  assert.throws(() => assistantInput([{ ...source(0, '   '), }], '问'),
    (e: unknown) => (e as { code?: string }).code === 'invalid')
  // Existing note limits stay 30 blocks / 800 chars.
  assert.throws(() => assistantInput(Array.from({ length: 31 }, (_, i) => ({
    ref: String(i + 1), id: `b${i}`, text: 'x',
  })), '问'))
})

test('粘贴图片：按 MIME/扩展识别为 image 附件并生成可确认的 data URL', () => {
  assert.equal(attachmentKindOf('shot.png'), 'image')
  assert.equal(attachmentKindOf('image', 'image/png'), 'image')
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const imported = importAssistantAttachments([], [{ name: 'shot.png', size: bytes.byteLength, bytes, mime: 'image/png' }])
  assert.equal(imported.ok, true)
  if (imported.ok) {
    assert.equal(imported.attachments.length, 1)
    assert.equal(imported.attachments[0]!.kind, 'image')
    assert.equal(imported.attachments[0]!.name, 'shot.png')
    assert.equal(imported.attachments[0]!.mime, 'image/png')
    assert.match(imported.attachments[0]!.dataUrl ?? '', /^data:image\/png;base64,/)
    assert.deepEqual(attachmentSummaries(imported.attachments)[0], {
      id: imported.attachments[0]!.id, name: 'shot.png', kind: 'image', size: bytes.byteLength,
      placeholder: '[图片 shot.png]', mime: 'image/png', dataUrl: imported.attachments[0]!.dataUrl,
    })
    const payload = assistantAttachmentImagePayload(imported.attachments[0]!)
    assert.deepEqual(payload, { mime: 'image/png', dataUrl: imported.attachments[0]!.dataUrl })
    assert.notEqual(attachmentMaterialKey(imported.attachments), attachmentMaterialKey([]))
  }
  const fallback = importAssistantAttachments([], [{ name: defaultAttachmentFileName('', 'image/png'), size: bytes.byteLength, bytes, mime: 'image/png' }])
  assert.equal(fallback.ok, true)
  if (fallback.ok) {
    assert.equal(fallback.attachments[0]!.kind, 'image')
    assert.equal(fallback.attachments[0]!.mime, 'image/png')
    assert.equal(fallback.attachments[0]!.name, 'image.png')
    assert.equal(fallback.attachments[0]!.placeholder, '[图片 image.png]')
  }
  assert.equal(defaultAttachmentFileName('C:\\Users\\me\\截图 1.png', 'image/png'), '截图 1.png')
  assert.equal(defaultAttachmentFileName('', 'image/jpeg'), 'image.jpg')
  assert.equal(defaultAttachmentFileName('file', 'text/markdown'), 'clipboard.md')
  assert.equal(defaultAttachmentFileName('file', 'text/plain'), 'clipboard.txt')
  const tooBig = new Uint8Array(ASSISTANT_ATTACHMENT_IMAGE_MAX_BYTES + 1)
  const oversize = importAssistantAttachments([], [{ name: 'huge.jpg', size: tooBig.byteLength, bytes: tooBig, mime: 'image/jpeg' }])
  assert.equal(oversize.ok, false)
  if (!oversize.ok) assert.equal(oversize.error.code, 'too-large')
  const unsupported = importAssistantAttachments([], [{ name: 'photo.bmp', size: 4, bytes: new Uint8Array([1, 2, 3, 4]) }])
  assert.equal(unsupported.ok, false)
  if (!unsupported.ok) assert.equal(unsupported.error.code, 'unsupported')
  assert.equal(assistantAttachmentImagePayload({ kind: 'image', mime: 'image/png', dataUrl: 'https://x.test/a.png' }), null)
})

test('图片附件生成稳定占位与摘要缩略数据；文本附件按文件名唯一占位', () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const first = importAssistantAttachments([], [
    { name: 'shot.png', size: png.byteLength, bytes: png, mime: 'image/png' },
  ], idMaker())
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.attachments[0]!.placeholder, '[图片 shot.png]')
  const second = importAssistantAttachments(first.attachments, [
    raw('notes.md', 'hello'),
    { name: 'shot2.jpg', size: png.byteLength, bytes: png, mime: 'image/jpeg' },
  ], idMaker())
  assert.equal(second.ok, true)
  if (!second.ok) return
  assert.deepEqual(second.attachments.map(item => item.placeholder), ['[图片 shot.png]', '[文件 notes.md]', '[图片 shot2.jpg]'])
  const summaries = attachmentSummaries(second.attachments)
  assert.equal(summaries[0]!.placeholder, '[图片 shot.png]')
  assert.match(summaries[0]!.dataUrl ?? '', /^data:image\/png;base64,/)
  assert.equal(summaries[1]!.placeholder, '[文件 notes.md]')
  assert.equal('dataUrl' in summaries[1]!, false)
  const duplicate = importAssistantAttachments(second.attachments, [raw('notes.md', 'world')], idMaker())
  assert.equal(duplicate.ok, true)
  if (!duplicate.ok) return
  assert.equal(duplicate.attachments[3]!.placeholder, '[文件 notes.md (2)]')
  const again = importAssistantAttachments(duplicate.attachments, [raw('notes.md', 'again')], idMaker())
  assert.equal(again.ok, true)
  if (again.ok) assert.equal(again.attachments[4]!.placeholder, '[文件 notes.md (3)]')
  const imageDuplicate = importAssistantAttachments(second.attachments, [{
    name: 'shot.png', size: png.byteLength, bytes: png, mime: 'image/png',
  }], idMaker())
  assert.equal(imageDuplicate.ok, true)
  if (imageDuplicate.ok) {
    assert.equal(imageDuplicate.attachments[3]!.placeholder, '[图片 shot.png (2)]')
    assert.ok(imageDuplicate.attachments.every(item => !/\[图片 \d+\]/.test(item.placeholder)), '图片占位不得退回自增编号')
  }
})

test('附件材料参与上一轮问答键：移除或换文本后不复用旧轮次', () => {
  const ai: AiPrefs = {
    configs: [{
      id: '0192a0b1c2d3e4f50617283940a5b6c7', name: 'Main', baseUrl: 'https://api.example.test',
      models: ['m1'], defaultModel: 'm1',
    }],
    defaultModel: { configId: '0192a0b1c2d3e4f50617283940a5b6c7', model: 'm1' },
    authMode: 'ask',
  }
  const target = assistantResolveTarget(ai, undefined)!
  const id = assistantAttachmentSourceId('att-1')
  const material = [{ id, text: '附件原文' }]
  const round: AssistantRound = {
    question: '问', answer: '答', target: assistantTargetKey(target),
    material: assistantMaterialKey(material),
  }
  assert.deepEqual(assistantPreviousRound(round, target, material), { question: '问', answer: '答' })
  assert.equal(assistantPreviousRound(round, target, []), undefined)
  assert.equal(assistantPreviousRound(round, target, [{ id, text: '附件原文改' }]), undefined)
})

test('文本附件摘要预览：压缩空白、按码点截断、空串返回空', () => {
  assert.equal(attachmentTextPreview('  hello\n\tworld  '), 'hello world')
  assert.equal(attachmentTextPreview('a'.repeat(20), 10), 'aaaaaaaaa…')
  assert.equal(attachmentTextPreview('😀😀😀', 3), '😀…', '不切开代理对')
  assert.equal(attachmentTextPreview('', 10), '')
  assert.equal(attachmentTextPreview('   ', 10), '')
})
