import test from 'node:test'
import assert from 'node:assert/strict'
import { seedBookBytes } from '../src/core/fixtures/assets.ts'
import {
  bookTitleOfBlob,
  epubTitleFromBytes,
  markdownTitleFromBytes,
  markdownTitleFromText,
  titleFromFileName,
} from '../src/core/infra/book-title.ts'

test('书名：EPUB 读 OPF 的 dc:title（种子的真字节）', async () => {
  assert.equal(await epubTitleFromBytes(seedBookBytes()), '卡片盒笔记法（样章）')
})

test('书名：EPUB 走 Blob 与 PDF 走文件名兜底', async () => {
  const epub = new Blob([seedBookBytes()], { type: 'application/epub+zip' })
  assert.equal(await bookTitleOfBlob(epub, 'application/epub+zip'), '卡片盒笔记法（样章）')
  const pdf = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: 'application/pdf' })
  assert.equal(await bookTitleOfBlob(pdf, 'application/pdf'), '', 'PDF 不在插入路径读元数据')
})

test('书名：文件名去扩展名、下划线变空格、不把机器名过滤掉', () => {
  assert.equal(titleFromFileName('My_Book.epub'), 'My Book')
  assert.equal(titleFromFileName('notes.pdf'), 'notes')
  assert.equal(titleFromFileName('/tmp/封面.PDF'), '封面')
  assert.equal(titleFromFileName('a.b.epub'), 'a.b')
  assert.equal(titleFromFileName('book.pdf '), 'book')
  assert.equal(titleFromFileName('My_Note.md'), 'My Note')
  assert.equal(titleFromFileName('guide.MARKDOWN'), 'guide')
})

test('Markdown 书名：frontmatter title → 首个 H1（跳过围栏）→ 空串', () => {
  assert.equal(markdownTitleFromText('---\ntitle: "读书笔记"\n---\n# 另一个\n正文'), '读书笔记')
  assert.equal(markdownTitleFromText('# **重点** 与 `代码`\n\n正文'), '重点 与 代码')
  assert.equal(markdownTitleFromText('```sh\n# 不是标题\n```\n# 真正的标题 #\n'), '真正的标题')
  assert.equal(markdownTitleFromText('## 只有二级标题\n正文'), '')
  assert.equal(markdownTitleFromText('| a | b |\n|---|---|\n| 1 | 2 |'), '')
  const bytes = new TextEncoder().encode('# 内存里的标题\n\nbody')
  assert.equal(markdownTitleFromBytes(bytes), '内存里的标题')
})

test('Markdown 书名：bookTitleOfBlob 读 UTF-8 字节，坏 UTF-8 不猜', async () => {
  const blob = new Blob(['# 标题\n\n正文'], { type: 'text/markdown' })
  assert.equal(await bookTitleOfBlob(blob, 'text/markdown'), '标题')
  const bad = new Blob([new Uint8Array([0x23, 0x20, 0xff])], { type: 'text/markdown' })
  assert.equal(await bookTitleOfBlob(bad, 'text/markdown'), '')
})
