/**
 * 探针：文档模式下代码/图片块按段落呈现（不进 gate，手动跑：
 * `QUA_NO_DEV=1 node checks/probe-doc-body.mjs`，需先构建）。
 *
 * 判据：
 *   ① 文档模式 marker 三件（圆点／结构脸／色环）opacity=0，p 的 marker-mark 同为 0，
 *      ul 对照块的圆点不动；② 代码/图片身体左缘与正文 `.tx` 左缘对齐（±1.5px），
 *      大纲模式同样对齐且身体带 marker 槽缩进；③ 文档模式行呼吸与 p 相同；
 *   ④ 切回大纲 marker 与缩进恢复。
 */
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'

const { base } = await resolveBase()
const browser = await launch()
const { ctx, page } = await freshPage(browser, base)
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1 }
const ok = (m) => console.log(`ok   ${m}`)

const ids = {
  p: 'aa100000000000000000000000000001',
  ul: 'aa100000000000000000000000000002',
  code: 'aa100000000000000000000000000003',
  asset: 'aa100000000000000000000000000004',
}
const info = await page.evaluate((ids) => {
  const q = window.__qua
  const ed = q.__editor
  const flat = []
  const walk = (bs) => { for (const b of bs) { flat.push(b); walk(b.children ?? []) } }
  walk(ed.store.blocks)
  const root = flat.find((b) => b.props?._lists?.includes?.('page')) ?? flat.find((b) => !b.props?._date)
  if (!root) return { error: 'no root' }
  const mk = (id, v, props) => ({
    id, content: [{ t: 'text', v }], children: [], created: 1, modified: 1,
    ...(props ? { props } : {}),
  })
  q.forceForest(() => {
    delete root.props?._docMode
    root.children = [
      mk(ids.p, '段落正文一段，文档模式里块标藏起来', { _style: 'p' }),
      mk(ids.ul, '普通列表项作对照，圆点在文档模式保留', undefined),
      mk(ids.code, '示例代码标题行', { _type: 'core/code', _lang: 'ts', _code: 'const x = 1\nconst y = 2\nconsole.log(x + y)' }),
      mk(ids.asset, '示例图片说明行', { _type: 'core/asset', _asset: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789' }),
    ]
  })
  q.invoke('core.block/focus-block', { blockId: root.id })
  return { rootId: root.id }
}, ids)
if (info.error) { fail(info.error); process.exit(1) }
await page.waitForFunction((id) => window.__qua.__editor.doc.focusRootId === id, info.rootId, { timeout: 10000 })
await page.waitForSelector(`.blk[data-block-id="${ids.code}"] .blk-code-body`, { timeout: 10000 })
await page.waitForTimeout(600)

const measure = () =>
  page.evaluate((ids) => {
    const one = (id, hostSel) => {
      const row = document.querySelector(`.blk[data-block-id="${id}"]`)
      if (!row) return { missing: true }
      const marker = row.querySelector('.marker')
      const tx = row.querySelector(':scope > .blk-flow > .tx')
      const host = hostSel ? row.querySelector(hostSel) : null
      const cs = getComputedStyle(row)
      const r = (el) => (el ? el.getBoundingClientRect() : null)
      const txr = r(tx)
      const hr = r(host)
      return {
        pres: document.getElementById('editor')?.dataset.presentation,
        bulletOp: marker ? getComputedStyle(marker, '::before').opacity : null,
        icoOp: marker?.querySelector('.marker-ico') ? getComputedStyle(marker.querySelector('.marker-ico')).opacity : null,
        markOp: marker?.querySelector('.marker-mark') ? getComputedStyle(marker.querySelector('.marker-mark')).opacity : null,
        hasIco: Boolean(marker?.querySelector('.marker-ico')),
        padTop: cs.paddingTop, padBottom: cs.paddingBottom,
        txLeft: txr?.left ?? null,
        hostLeft: hr?.left ?? null,
        hostWidth: hr?.width ?? null,
        hostMarginStart: host ? getComputedStyle(host).marginInlineStart : null,
        dx: txr && hr ? hr.left - txr.left : null,
      }
    }
    return {
      p: one(ids.p, null),
      ul: one(ids.ul, null),
      code: one(ids.code, ':scope > .blk-code-host'),
      asset: one(ids.asset, ':scope > .blk-asset-body'),
    }
  }, ids)

const outline = await measure()
console.log('outline', JSON.stringify(outline, null, 1))
if (outline.code.dx === null || Math.abs(outline.code.dx) > 1.5) fail(`大纲代码身体未对齐正文 dx=${outline.code.dx}`)
else ok('大纲代码身体与正文左缘对齐')
if (outline.asset.dx === null || Math.abs(outline.asset.dx) > 1.5) fail(`大纲图片身体未对齐正文 dx=${outline.asset.dx}`)
else ok('大纲图片身体与正文左缘对齐')
if (outline.code.icoOp === '0') fail('大纲代码脸图标 opacity=0（对照失效）')
else ok(`大纲代码脸图标在场 opacity=${outline.code.icoOp}`)

await page.evaluate((id) => window.__qua.invoke('core.block/toggle-doc-mode', { blockId: id }), info.rootId)
await page.waitForFunction(() => document.getElementById('editor')?.dataset.presentation === 'document', null, { timeout: 10000 })
await page.waitForTimeout(600)
const doc = await measure()
console.log('document', JSON.stringify(doc, null, 1))
if (doc.p.markOp !== '0') fail(`文档 p marker-mark opacity=${doc.p.markOp}`)
else ok('文档 p 块标文本已藏')
if (doc.code.bulletOp !== '0' || doc.code.icoOp !== '0') fail(`文档代码块标未藏 bullet=${doc.code.bulletOp} ico=${doc.code.icoOp}`)
else ok('文档代码块标（点+脸）已藏')
if (doc.asset.bulletOp !== '0' || (doc.asset.hasIco && doc.asset.icoOp !== '0')) fail(`文档图片块标未藏 bullet=${doc.asset.bulletOp} ico=${doc.asset.icoOp}`)
else ok(`文档图片块标已藏 bullet=${doc.asset.bulletOp} hasIco=${doc.asset.hasIco}`)
if (doc.ul.bulletOp === '0') fail('文档 ul 对照圆点被藏（误伤）')
else ok(`文档 ul 对照圆点保留 opacity=${doc.ul.bulletOp}`)
if (doc.code.dx === null || Math.abs(doc.code.dx) > 1.5) fail(`文档代码身体未对齐正文 dx=${doc.code.dx}`)
else ok('文档代码身体与正文左缘对齐')
if (doc.asset.dx === null || Math.abs(doc.asset.dx) > 1.5) fail(`文档图片身体未对齐正文 dx=${doc.asset.dx}`)
else ok('文档图片身体与正文左缘对齐')
if (doc.code.hostMarginStart !== '0px') fail(`文档代码身体 marginInlineStart=${doc.code.hostMarginStart}`)
else ok('文档代码身体无额外缩进')
if (doc.code.padTop !== doc.p.padTop || doc.code.padBottom !== doc.p.padBottom) fail(`文档代码呼吸与 p 不一致 code=${doc.code.padTop}/${doc.code.padBottom} p=${doc.p.padTop}/${doc.p.padBottom}`)
else ok('文档代码行呼吸与段落相同')
if (doc.asset.padTop !== doc.p.padTop || doc.asset.padBottom !== doc.p.padBottom) fail(`文档图片呼吸与 p 不一致 asset=${doc.asset.padTop}/${doc.asset.padBottom}`)
else ok('文档图片行呼吸与段落相同')

await page.evaluate((id) => window.__qua.invoke('core.block/toggle-doc-mode', { blockId: id }), info.rootId)
await page.waitForFunction(() => document.getElementById('editor')?.dataset.presentation === 'outline', null, { timeout: 10000 })
await page.waitForTimeout(400)
const back = await measure()
console.log('back-outline', JSON.stringify({ code: back.code, asset: back.asset }, null, 1))
if (back.code.icoOp === '0') fail('回大纲代码脸图标仍藏')
else ok('回大纲代码脸图标恢复')
if (back.code.hostMarginStart === '0px') fail('回大纲代码身体缩进未恢复')
else ok(`回大纲代码身体缩进恢复 margin=${back.code.hostMarginStart}`)

await ctx.close()
process.exit(process.exitCode ?? 0)
