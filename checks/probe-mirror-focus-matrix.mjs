/**
 * 探针：**镜像块焦点矩阵**——「起点（蓝框／行首格／行尾格）× 按键 × 撤销／重做」之后，
 * 键盘必须仍有明确落点（正文光标、首尾格或蓝框三者之一），打字不许落空。
 *
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 QUA_CHROME=... node checks/probe-mirror-focus-matrix.mjs`
 * `QUA_MATRIX_ELECTRON=1` 改在真 Electron 里跑（撤销走库宿主的异步账本，与浏览器不是同一条路；
 * 先 `pnpm build:electron`）。`QUA_MATRIX_REPORT=1` 只打印实况、不判失败。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { launch, freshPage, key, resolveBase } from '../scripts/harness.mjs'

const ELECTRON = process.env.QUA_MATRIX_ELECTRON === '1'
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))

const REPORT = process.env.QUA_MATRIX_REPORT === '1'
const { base, server } = ELECTRON ? { base: '', server: null } : await resolveBase()
const browser = ELECTRON ? null : await launch()

/** Electron：每条车道一个进程、一份临时库，用例之间换新宿主页；浏览器：每条用例一个干净 context */
const openLane = async () => {
  if (!ELECTRON) return { open: () => freshPage(browser, base), close: async () => {} }
  const dir = mkdtempSync(join(tmpdir(), 'qua-matrix-'))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.waitForFunction(() => Boolean(window.__qua))
  return {
    open: async () => {
      errors.length = 0
      return { page, errors, ctx: { close: async () => {} } }
    },
    close: async () => {
      await app.close()
      // Windows 上子进程退得比窗口晚，临时目录可能还被占着：清不掉就留给系统，不让它盖住探针结论
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch {}
    },
  }
}
let pageSeq = 0
const failures = []

const setup = async (page) =>
  page.evaluate((seq) => {
    const q = window.__qua
    q.quiet(true)
    const inv = (n, a = {}) => q.invoke(n, a)
    inv('core.page/create', { name: `焦点矩阵 ${seq}` })
    const first = q.__editor.doc.roots[0].children[0].id
    q.focusBlock(first, 0)
    inv('core.editor/insert-text', { text: '前一行' })
    const add = (prev, text) => {
      inv('core.editor/insert-block', { blockId: prev, text })
      return q.__editor.sel?.aBlock ?? ''
    }
    const src = add(first, '源块')
    const src2 = add(src, '带子源块')
    q.focusBlock(src2, 0)
    inv('core.editor/insert-child')
    inv('core.editor/insert-text', { text: '子块' })
    const leaf = add(src2, '')
    const mid = add(leaf, '中间行')
    const fold = add(mid, '')
    const last = add(fold, '后一行')
    q.focusBlock(leaf, 0)
    q.__editor.insert.insertRef({ to: src, label: '源块' })
    q.focusBlock(fold, 0)
    q.__editor.insert.insertRef({ to: src2, label: '带子源块' })
    return { first, src, src2, leaf, mid, fold, last }
  }, ++pageSeq)

const state = (page, names) =>
  page.evaluate((nm) => {
    const q = window.__qua
    const ed = q.__editor
    const a = document.activeElement
    const s = document.getSelection()
    const node = s?.rangeCount ? s.anchorNode : null
    const el = node instanceof Element ? node : node?.parentElement
    const blk = el?.closest?.('.blk')?.dataset.blockId ?? null
    const name = (id) => (id ? (Object.entries(nm).find(([, v]) => v === id)?.[0] ?? 'new') : null)
    const kind = a?.classList?.contains('mirror-head')
      ? 'head'
      : a?.classList?.contains('mirror-tail')
        ? 'tail'
        : ed.mirrorElementSelected()
          ? 'frame'
          : a?.isContentEditable && el?.closest?.('.tx') && a.contains(node)
            ? 'caret'
            : 'LOST'
    const at = kind === 'frame' ? ed.mirrorSel : kind === 'head' || kind === 'tail'
      ? a.closest('.blk-embed-body')?.closest('.blk')?.dataset.blockId : blk
    return `${kind}@${name(at)}${kind === 'caret' ? `:${s.anchorOffset}` : ''}`
  }, names)

const settle = (page) => page.waitForTimeout(260)

const enter = async (page, start, host) => {
  await page.evaluate((id) => {
    window.__qua.focusBlock(id, 0)
    window.__qua.__editor.focusSelf({ preventScroll: true })
    window.__qua.__editor.selectMirrorElement(id)
  }, host)
  await settle(page)
  if (start === 'head') await page.keyboard.press('ArrowLeft')
  if (start === 'tail') await page.keyboard.press('ArrowRight')
  await settle(page)
}

const CASES = []
for (const host of ['leaf', 'fold']) {
  for (const start of ['frame', 'head', 'tail']) {
    for (const k of ['Enter', 'Shift+Enter', 'mod+Shift+Enter', 'Backspace', 'Delete', 'mod+x', 'mod+c']) {
      CASES.push({ host, start, k })
    }
  }
}

const runCase = async (c, lane) => {
  const { ctx, page, errors } = await lane.open()
  try {
    const ids = await setup(page)
    await page.waitForFunction(
      (h) => h.every((id) => document.querySelector(`#editor .blk[data-block-id="${id}"] .blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]`)),
      [ids.leaf, ids.fold], { timeout: 6000 },
    )
    await settle(page)
    await enter(page, c.start, ids[c.host])
    const from = await state(page, ids)
    const pulse = await page.evaluate(() => {
      window.__pulse = []
      window.__pulseMo?.disconnect()
      window.__pulseMo = new MutationObserver((ms) => {
        for (const m of ms) if (m.target.dataset?.pulse === '1') {
          const t = m.target
          window.__pulse.push(t.getAnimations({ subtree: true }).some((x) => x.animationName === 'blk-pulse') ? 'anim' : 'attr-only')
        }
      })
      window.__pulseMo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-pulse'] })
      return true
    })
    await page.keyboard.press(key(c.k))
    await settle(page)
    const after = await state(page, ids)
    const shook = pulse ? await page.evaluate(() => window.__pulse.join(',')) : ''
    await page.keyboard.press(key('mod+z'))
    await settle(page)
    const undo = await state(page, ids)
    await page.keyboard.press(key('mod+Shift+z'))
    await settle(page)
    const redo = await state(page, ids)
    const grab = c.k === 'mod+x' || c.k === 'mod+c'
    const bad = [after, undo, redo].some((s) => s.startsWith('LOST')) || (grab && !shook.includes('anim')) || errors.length > 0
    if (bad) failures.push(c)
    return `${bad ? 'BAD ' : 'ok  '}${c.host.padEnd(5)}${c.start.padEnd(6)}${c.k.padEnd(16)} ${from} → ${after} | undo ${undo} | redo ${redo}${grab ? ` | shake=${shook || '-'}` : ''}${errors.length ? ` | ${errors[0]}` : ''}`
  } catch (e) {
    failures.push(c)
    return `ERR ${c.host} ${c.start} ${c.k} ${String(e).slice(0, 160)}`
  } finally {
    await ctx.close()
  }
}

const lines = Array.from({ length: CASES.length }, () => '')
let next = 0
await Promise.all(Array.from({ length: ELECTRON ? 4 : 6 }, async () => {
  const lane = await openLane()
  while (next < CASES.length) {
    const i = next++
    lines[i] = await runCase(CASES[i], lane)
  }
  await lane.close()
}))
console.log(lines.join('\n'))
await browser?.close()
server?.close()
if (failures.length > 0) {
  console.error(`${failures.length}/${CASES.length} 个组合没有落点或缺反馈`)
  if (!REPORT) process.exitCode = 1
} else console.log(`${CASES.length} 个组合全部有落点`)
