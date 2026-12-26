/** 机器接口的 Markdown 投影与资产读取：与导出同一份书写器；截断/缺失都说出来，不静默给半份。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { apiCommands } from '../src/app/commands/api.ts'
import { API_ASSET_BYTES_MAX } from '../src/core/api/contract.ts'
import type { Block } from '../src/core/index.ts'

const HASH = 'a'.repeat(64)

function setup(
  extra: Block[] = [],
  assets: Record<string, { bytes: Uint8Array; mime: string }> = {},
  withReader = true,
) {
  const child = mkBlock('正文一')
  const img = mkBlock([{ t: 'asset', id: 'a1', asset: HASH, label: '图注' }])
  const page = mkBlock('页面描述', { props: { _aliases: ['标题页'], _lists: ['page'] } })
  page.children = [child, img, ...extra]
  const store = new BlockStore([page, ...extra])
  const kb = new MemoryKb(store)
  const cmds = apiCommands({
    kb,
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
    assetMeta: (hash) => assets[hash] ? { mime: assets[hash]!.mime, size: assets[hash]!.bytes.byteLength } : undefined,
    ...(withReader ? { readAsset: (hash: string) => assets[hash]?.bytes ?? null } : {}),
  })
  return { cmds, page, child, img }
}

test('render-markdown：默认文档投影、资产去重与 mime/ext；omitRootTitle 去掉 H1 但保留描述与子块', () => {
  const { cmds, page } = setup([], { [HASH]: { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' } })
  const full = cmds.apiRenderMarkdown({ block: { id: page.id } })
  assert.equal(full.ok, true)
  if (!full.ok) return
  assert.match(full.markdown, /^# 标题页/m)
  assert.match(full.markdown, /页面描述/)
  assert.match(full.markdown, /正文一/)
  assert.match(full.markdown, new RegExp(`!\\[图注\\]\\(qua-asset://${HASH}\\)`))
  assert.deepEqual(full.assets, [{ hash: HASH, mime: 'image/png', ext: 'png' }])
  assert.equal(full.truncated, undefined)
  assert.equal(full.incomplete, undefined)

  const body = cmds.apiRenderMarkdown({ block: { id: page.id }, omitRootTitle: true })
  assert.equal(body.ok, true)
  if (!body.ok) return
  assert.doesNotMatch(body.markdown, /^# 标题页/m)
  assert.match(body.markdown, /页面描述/)
  assert.match(body.markdown, /正文一/)
  assert.deepEqual(body.assets, full.assets)
})

test('render-markdown：普通内容根 omitRootTitle 只留子块；outline 格式可用', () => {
  const root = mkBlock('根那一行')
  root.children = [mkBlock('下面一行')]
  const store = new BlockStore([root])
  const kb = new MemoryKb(store)
  const cmds = apiCommands({
    kb,
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
  })
  const normal = cmds.apiRenderMarkdown({ block: { id: root.id }, format: 'markdown-outline' })
  assert.equal(normal.ok, true)
  if (!normal.ok) return
  assert.match(normal.markdown, /根那一行/)
  assert.match(normal.markdown, /下面一行/)
  const noRoot = cmds.apiRenderMarkdown({ block: { id: root.id }, omitRootTitle: true })
  assert.equal(noRoot.ok, true)
  if (!noRoot.ok) return
  assert.doesNotMatch(noRoot.markdown, /根那一行/)
  assert.match(noRoot.markdown, /下面一行/)
})

test('render-markdown：textMode 默认保字面转义，raw 把文本原样当 Markdown 写', () => {
  const page = mkBlock('页面描述', { props: { _aliases: ['标题页'], _lists: ['page'] } })
  page.children = [
    mkBlock('## 语法任意性', { props: { _style: 'p' } }),
    mkBlock('2 * 3', { props: { _style: 'p' } }),
  ]
  const kb = new MemoryKb(new BlockStore([page]))
  const cmds = apiCommands({
    kb,
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
  })
  const literal = cmds.apiRenderMarkdown({ block: { id: page.id }, omitRootTitle: true })
  assert.equal(literal.ok, true)
  if (!literal.ok) return
  assert.match(literal.markdown, /^\\## 语法任意性$/m)
  const raw = cmds.apiRenderMarkdown({ block: { id: page.id }, omitRootTitle: true, textMode: 'raw' })
  assert.equal(raw.ok, true)
  if (!raw.ok) return
  assert.match(raw.markdown, /^## 语法任意性$/m)
  assert.match(raw.markdown, /2 \* 3/)
  const bad = cmds.apiRenderMarkdown({ block: { id: page.id }, textMode: 'nope' })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error.code, 'bad-args')
})

test('render-markdown：预算裁子树并显式报 truncated；maxChars 只留上限并报字符截断', () => {
  const { cmds, page } = setup()
  const cut = cmds.apiRenderMarkdown({ block: { id: page.id }, budget: { maxChildren: 1 } })
  assert.equal(cut.ok, true)
  if (!cut.ok) return
  assert.ok(cut.truncated)
  assert.equal(cut.truncated?.reason, 'children')
  assert.ok((cut.truncated?.omitted ?? 0) >= 1)
  assert.match(cut.markdown, /正文一/)
  assert.doesNotMatch(cut.markdown, /图注/, '被裁掉的孩子不能还在正文里')

  const chars = cmds.apiRenderMarkdown({ block: { id: page.id }, budget: { maxChars: 5 } })
  assert.equal(chars.ok, true)
  if (!chars.ok) return
  assert.equal(chars.markdown.length, 5)
  assert.equal(chars.truncated?.reason, 'chars')
})

test('render-markdown：部分装载的子树未知时回 incomplete，不把空 children 当完整全文', () => {
  const { page } = setup()
  // 复用 apiCommands 的同一套实现，只把宿主读面标成部分装载且子块未知
  const kb = new MemoryKb(new BlockStore([page]))
  const wrapped = Object.create(kb)
  Object.defineProperty(wrapped, 'partial', { get: () => true })
  wrapped.childrenKnown = () => false
  const cmds = apiCommands({
    kb: wrapped,
    run: (fn) => {
      const r = kb.tx(fn)
      return { ops: r.ops, result: r.result }
    },
  })
  const out = cmds.apiRenderMarkdown({ block: { id: page.id } })
  assert.equal(out.ok, true)
  if (!out.ok) return
  assert.deepEqual(out.incomplete, { at: page.id, reason: 'children-unknown' })
})

test('render-markdown / read-asset：坏参数、未知块、未知资产、超大资产、无资产宿主都报稳定错误', () => {
  const { cmds, page } = setup()
  const missing = cmds.apiRenderMarkdown({ block: { id: 'nope' } })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'not-found')
  const badFormat = cmds.apiRenderMarkdown({ block: { id: page.id }, format: 'weird' })
  assert.equal(badFormat.ok, false)
  if (!badFormat.ok) assert.equal(badFormat.error.code, 'bad-args')
  const badHash = cmds.apiReadAsset({ hash: 'not-a-hash' })
  assert.equal(badHash.ok, false)
  if (!badHash.ok) assert.equal(badHash.error.code, 'bad-args')
  const noReader = setup([], {}, false).cmds.apiReadAsset({ hash: HASH })
  assert.equal(noReader.ok, false)
  if (!noReader.ok) assert.equal(noReader.error.code, 'unsupported')

  const bytes = new Uint8Array([137, 80, 78, 71])
  const withAsset = setup([], { [HASH]: { bytes, mime: 'image/png' } }).cmds
  const ok = withAsset.apiReadAsset({ hash: HASH })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.mime, 'image/png')
    assert.equal(ok.ext, 'png')
    assert.equal(ok.size, bytes.byteLength)
    assert.equal(ok.base64, Buffer.from(bytes).toString('base64'))
  }
  const unknown = withAsset.apiReadAsset({ hash: 'b'.repeat(64) })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.error.code, 'asset-missing')

  const bigHash = 'c'.repeat(64)
  const big = setup([], { [bigHash]: { bytes: new Uint8Array(API_ASSET_BYTES_MAX + 1), mime: 'image/png' } }).cmds
  const tooLarge = big.apiReadAsset({ hash: bigHash })
  assert.equal(tooLarge.ok, false)
  if (!tooLarge.ok) assert.equal(tooLarge.error.code, 'asset-too-large')
})
