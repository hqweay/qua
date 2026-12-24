/**
 * 增量画面 ＝ 整屏重画：每种块 × 每种结构操作之后，行的画法必须和从头画一遍完全相同。
 *
 * 一行画成什么样常常取决于邻居与父块（引述的竖线到哪收尾、编号、标题级别、层级线）；
 * 只重画被改的那一行，邻居就停在旧样子。逐个补漏补不完，这里直接比两份画面。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-row-parity.mjs
 */
import { freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()

/** 被测块的种类：先放一行普通文字，再转过去（用户就是这么得到它们的） */
const KINDS = {
  圆点: null,
  段落: ['core.block/set-style', { style: 'p' }],
  标题: ['core.block/set-style', { style: 'h' }],
  编号: ['core.block/set-style', { style: 'ol' }],
  引述: ['core.block/set-type', { type: 'core/quote' }],
  代码: ['core.block/set-type', { type: 'core/code' }],
}
const OPS = ['转换', '缩进', '反缩进', '拖到前面', '拖到最后', '放进里面', '把别的行放进去', '删下一行', '删自己', '撤销']

/** `long`：长文档只挂着中间一窗，走另一条增量路径 */
const run = async ([kind, make, long]) => {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(4000)
  const bad = []
  if (long) {
    await page.evaluate(() => {
      const ed = window.__qua.__editor
      let p = ed.doc.roots[0].id
      for (let i = 0; i < 160; i++) p = ed.insert.insertBlockAfter(p, `垫行 ${i}`)
    })
    await page.waitForTimeout(500)
  }
  for (const op of OPS) {
    const r = await page.evaluate(async ({ op, make, long }) => {
      const ed = window.__qua.__editor
      const ins = ed.insert
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const host = ins.insertBlockAfter(long ? ed.rows()[50].block.id : ed.doc.roots[0].id, `组 ${op}`)
      if (long) {
        ed.render.applyWindow(host)
        ed.blockEl(host).scrollIntoView({ block: 'center' })
        await wait(250)
      }
      const first = ins.insertBlockAfter(host, '前一行')
      ed.struct.indent(first)
      const self = ins.insertBlockAfter(first, '被测的这一行')
      const next = ins.insertBlockAfter(self, '后一行')
      const last = ins.insertBlockAfter(next, '最后一行')
      await wait(30)
      const convert = () => make && window.__qua.invoke(make[0], { blockId: self, ...make[1] })
      if (op !== '转换') {
        convert()
        await wait(30)
        ed.renderAll()
        await wait(30)
      }
      const move = (id, target, zone) => {
        ed.drag.begin(id)
        ed.drag.drop(id, target, zone)
      }
      if (op === '转换') convert()
      else if (op === '缩进') ed.struct.indent(self)
      else if (op === '反缩进') ed.struct.outdent(self)
      else if (op === '拖到前面') move(self, first, 'before')
      else if (op === '拖到最后') move(self, last, 'after')
      else if (op === '放进里面') move(self, first, 'inside')
      else if (op === '把别的行放进去') move(last, self, 'inside')
      else if (op === '删下一行') window.__qua.invoke('core.block/delete', { blockId: next })
      else if (op === '删自己') window.__qua.invoke('core.block/delete', { blockId: self })
      else if (op === '撤销') {
        ed.struct.indent(self)
        await wait(30)
        window.__qua.invoke('core.history/undo')
      }
      await wait(420)
      /** 只比画法：行序、行上的标记与变量、块标与层级线；版本号、光标这类每次都变的不算 */
      const SKIP = new Set(['rev', 'caret', 'indentHint', 'dropLand', 'land', 'flash', 'plateJoin'])
      // 只比这一组：屏幕底下的行随高度进出可视区，本来就会变
      const mine = () => { const h = ed.store.find(host); const out = new Set(); const walk = (b) => { out.add(b.id); b.children.forEach(walk) }; walk(h); return out }
      const known = mine()
      for (const id of [first, self, next, last]) known.add(id)
      const shape = () => [...document.querySelectorAll('#editor > .sec > .blk')].filter((e) => known.has(e.dataset.blockId)).map((e) => ({
        id: e.dataset.blockId,
        text: (e.querySelector('.tx')?.textContent ?? '').replace(/\u200b/g, '').slice(0, 10),
        data: Object.entries(e.dataset).filter(([k]) => !SKIP.has(k) && k !== 'blockId').map(([k, v]) => `${k}=${v}`).sort().join(' '),
        vars: [...e.style].filter((k) => k.startsWith('--') && !/^--(lift|plate)/.test(k)).map((k) => `${k}:${e.style.getPropertyValue(k)}`).sort().join(' '),
        mark: e.querySelector(':scope > .left .marker')?.textContent ?? '',
        rails: e.querySelectorAll(':scope > .rails > .rail').length + (e.querySelector(':scope > .rail-self') ? '+自己' : ''),
      }))
      /** 段壳、占位、段尾空槽：长文档的头尾占位高度错了，滚动条就跳 */
      const frame = () => [...document.querySelector('#editor').children].map((e) => e.classList.contains('ph') ? `占位 ${e.dataset.ph} ${e.dataset.count} 行` : `段 ${e.dataset.sec ?? ''}|${e.dataset.secHost ?? ''}|${e.querySelector(':scope > .sec-mount') ? '有空槽' : ''}`)
      const area = document.querySelector('#scroll')
      const spot = () => Math.round(ed.blockEl(host).getBoundingClientRect().top)
      const live = shape(), liveFrame = frame(), liveSpot = spot(), liveTall = area.scrollHeight
      const span = ed.render.winFrom
      // 从头重建：`renderAll` 自己也先走增量，拿它当标准等于自己和自己比
      if (ed.virtualize) ed.render.applyWindow()
      else ed.renderAll()
      await wait(30)
      const full = shape()
      const out = []
      if (long && !liveFrame.some((x) => x.startsWith('占位'))) out.push('前置：没有占位，不是长文档的形状')
      if (Math.abs(spot() - liveSpot) > 1) out.push(`画面跳了 ${spot() - liveSpot}px`)
      if (Math.abs(area.scrollHeight - liveTall) > 2) out.push(`总高差 ${area.scrollHeight - liveTall}px`)
      const plain = (f) => f.filter((x) => !x.startsWith('占位')).join()
      if (span === ed.render.winFrom && plain(liveFrame) !== plain(frame())) out.push(`段壳不同：${liveFrame} / ${frame()}`)
      for (const f of full) {
        const l = live.find((x) => x.id === f.id)
        if (!l) out.push(`「${f.text}」这一行没画出来`)
        else for (const k of ['data', 'vars', 'mark', 'rails']) if (l[k] !== f[k]) {
          const a = new Set(l[k].split(' ')), b = new Set(f[k].split(' '))
          out.push(`「${f.text}」${k}：多了 [${[...a].filter((x) => !b.has(x))}] 少了 [${[...b].filter((x) => !a.has(x))}]`)
        }
      }
      for (const l of live) if (!full.some((f) => f.id === l.id)) out.push(`「${l.text}」这一行早该没了`)
      if (live.map((x) => x.id).join() !== full.map((x) => x.id).join() && out.length === 0) out.push('行的顺序不对')
      return out
    }, { op, make, long })
    if (r.length > 0) bad.push(`${op}：${r.slice(0, 4).join('；')}`)
  }
  if (errors.length > 0) bad.push(`报错：${errors[0]}`)
  await ctx.close()
  return { kind: long ? `${kind}（长文档）` : kind, bad }
}

const results = await Promise.all([...Object.entries(KINDS), ['圆点', null, true], ['引述', KINDS.引述, true]].map((x) => run(x).catch((e) => ({ kind: x[0], bad: [String(e.message).slice(0, 300)] }))))
let failed = 0
for (const { kind, bad } of results) {
  if (bad.length === 0) console.log(`PASS  ${kind}：${OPS.length} 种操作后都与整屏重画一致`)
  else {
    failed++
    console.log(`FAIL  ${kind}\n      ${bad.join('\n      ')}`)
  }
}
await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
