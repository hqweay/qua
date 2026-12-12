import test from 'node:test'
import assert from 'node:assert/strict'
import { seedBookBytes } from '../src/core/fixtures/assets.ts'
import { bookTitleOfBlob, epubTitleFromBytes, titleFromFileName } from '../src/core/infra/book-title.ts'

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
})
