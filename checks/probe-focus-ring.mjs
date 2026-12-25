/**
 * 焦点框不许被裁（真布局、构建产物 dist）：把每个面上能聚焦的控件逐个聚焦，算框的外沿有没有被外层容器或窗口切掉。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-focus-ring.mjs（ONLY=设置 只跑名字里带「设置」的）
 */
import { readFileSync } from 'node:fs'
import { freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0

/** 页面里跑：返回被裁的控件，同一种只报一次 */
const audit = () => {
  const out = new Map()
  let rung = 0
  const seen = new Set()
  const name = (el) => (el.id ? `#${el.id}` : '') + [...el.classList].slice(0, 2).map((c) => `.${c}`).join('') || el.tagName.toLowerCase()
  const back = document.activeElement
  for (const el of document.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]')) {
    if (el.disabled || !el.checkVisibility({ opacityProperty: false, visibilityProperty: true })) continue
    const kind = `${name(el)} ← ${name(el.parentElement)}`
    // 一列里同类的看头、尾和中间几个就够，一格格全聚焦要几分钟
    const nth = [...seen].filter((k) => k.startsWith(`${kind}|`)).length
    if (nth > 6 && el.nextElementSibling) continue
    seen.add(`${kind}|${seen.size}`)
    el.focus({ preventScroll: true })
    if (document.activeElement !== el || !el.matches(':focus-visible')) continue
    const cs = getComputedStyle(el)
    let reach = cs.outlineStyle !== 'none' ? Number.parseFloat(cs.outlineWidth) + Number.parseFloat(cs.outlineOffset) : 0
    for (const m of cs.boxShadow.matchAll(/(inset )?(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px( inset)?/g)) {
      // 焦点环写成「零偏移、零模糊、只扩散」的阴影；带模糊的是投影，不算
      if (!m[1] && !m[6] && +m[2] === 0 && +m[3] === 0 && +m[4] === 0) reach = Math.max(reach, +m[5])
    }
    if (cs.outlineStyle !== 'none' || reach > 0) rung++
    if (reach <= 0) continue
    const r = el.getBoundingClientRect()
    const hit = (box, who) => {
      const inside = r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5
      // 控件自己就有一截滚出去了：框跟着少一截是应该的
      if (!inside) return true
      const cut = { 上: box.top - (r.top - reach), 下: r.bottom + reach - box.bottom, 左: box.left - (r.left - reach), 右: r.right + reach - box.right }
      const sides = Object.entries(cut).filter(([, v]) => v > 0.5).map(([k, v]) => `${k}${Math.round(v * 10) / 10}`)
      if (sides.length === 0) return false
      if (!out.has(`${kind}|${who}`)) out.set(`${kind}|${who}`, `${kind}：被 ${who} 裁掉 ${sides.join(' ')}`)
      return true
    }
    let done = false
    let pos = cs.position
    for (let p = el.parentElement; p && p !== document.body && !done; p = p.parentElement) {
      const ps = getComputedStyle(p)
      const clips = ps.overflowX !== 'visible' || ps.overflowY !== 'visible' || /paint|strict|content/.test(ps.contain) || ps.contentVisibility === 'auto'
      const holds = pos === 'static' || pos === 'relative' || pos === 'sticky' || ps.position !== 'static' || ps.transform !== 'none'
      if (clips && holds && pos !== 'fixed') {
        const b = p.getBoundingClientRect()
        const m = ps.overflowX === 'clip' ? Number.parseFloat(ps.overflowClipMargin) || 0 : 0
        const edge = { left: b.left + p.clientLeft - m, top: b.top + p.clientTop - m, right: b.left + p.clientLeft + p.clientWidth + m, bottom: b.top + p.clientTop + p.clientHeight + m }
        done = hit(edge, name(p))
      }
      if (holds && pos !== 'fixed') pos = ps.position === 'static' ? pos : ps.position
    }
    if (!done) hit({ left: 0, top: 0, right: innerWidth, bottom: innerHeight }, '窗口')
  }
  back?.focus?.({ preventScroll: true })
  return { rung, cut: [...out.values()] }
}

const invoke = (page, id, args) => page.evaluate(([id, args]) => window.__qua.invoke(id, args), [id, args])
const SECTIONS = /section: \{ type: 'string', enum: \[([^\]]*)\]/.exec(readFileSync(new URL('../src/core/commands/decls.ts', import.meta.url), 'utf8'))[1].match(/[a-z-]+/g)
const FACES = {
  主界面: async () => {},
  资料库: (page) => invoke(page, 'core.longlib/open'),
  目录: (page) => invoke(page, 'core.doctree/show'),
  竖排页签: (page) => invoke(page, 'core.tab/toggle-vertical'),
  搜索: (page) => invoke(page, 'core.search/open'),
  页内查找: (page) => invoke(page, 'core.find/open'),
  命令面板: (page) => invoke(page, 'core.command-palette/show'),
  闪卡: (page) => invoke(page, 'core.card/open'),
  卡片管理: (page) => invoke(page, 'core.card/manage'),
  块菜单: async (page) => {
    await page.locator('#editor .blk .marker').nth(2).click({ button: 'right' })
  },
  ...Object.fromEntries(SECTIONS.map((s) => [`设置·${s}`, (page) => invoke(page, 'core.settings/open', { section: s })])),
}

const JOBS = Object.entries(FACES).filter(([title]) => !process.env.ONLY || title.includes(process.env.ONLY))
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job = JOBS.shift(); job; job = JOBS.shift()) await one(...job)
}))
async function one(title, open) {
  const { page, ctx } = await freshPage(browser, base, { dsf: 1 })
  try {
    await page.waitForTimeout(500)
    await open(page)
    await page.waitForTimeout(500)
    // 最后一次操作是键盘，程序聚焦才会显出焦点框
    await page.keyboard.press('Shift')
    const { rung, cut } = await page.evaluate(audit)
    if (cut.length > 0 || rung < 10) failed++
    console.log(`${cut.length > 0 || rung < 10 ? 'FAIL' : 'PASS'}  ${title}：${rung} 个控件有焦点框${cut.map((x) => `\n      ${x}`).join('')}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${title}\n      ${String(e?.message ?? e).split('\n').slice(0, 3).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}
await browser.close()
server?.close?.()
console.log(failed ? `${failed} 项失败` : '全部通过')
process.exit(failed ? 1 : 0)
