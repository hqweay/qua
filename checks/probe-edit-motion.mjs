/**
 * 真键盘编辑的行增减动效：Enter、Backspace、Delete、批量删除、撤销重做。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-edit-motion.mjs
 */
import { MOD, assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0

try {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(5000)
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.evaluate(() => {
      window.__editMotion = []
      const own = Element.prototype.animate
      Element.prototype.animate = function (frames, options) {
        if (options?.id === 'qua-edit') window.__editMotion.push({ blockId: this.dataset.blockId, frames, duration: options.duration })
        return own.call(this, frames, options)
      }
    })

    const calls = () => page.evaluate(() => window.__editMotion.splice(0))
    const countBlocks = () => page.locator('#editor .blk[data-block-id]').count()
    const setup = async (names = ['甲行', '乙行', '丙行', '丁行', '戊行']) => {
      await calls()
      await page.evaluate(() => window.__qua.loadState('empty'))
      await page.locator('#editor .blk-insert').last().waitFor({ state: 'attached' })
      assert((await calls()).length === 0, '首屏无编辑操作时不应启动 qua-edit')
      await page.locator('#editor .blk-insert').last().click({ force: true })
      for (let i = 0; i < names.length; i++) {
        if (i) await page.keyboard.press('Enter')
        await page.keyboard.type(names[i])
      }
      await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.id === 'qua-edit').map((a) => a.finished)))
      await calls()
      const count = (await rows()).length
      assert(count === names.length, `前置：文字行数应为 ${names.length}，实际 ${count}`)
    }
    const rows = () => page.evaluate(() => [...document.querySelectorAll('#editor .blk')].map((el) => ({ id: el.dataset.blockId, text: el.querySelector('.tx')?.innerText.trim() ?? '', top: el.getBoundingClientRect().top })).filter((row) => row.text))
    const assertMotion = async (label, expectedIds, restored = []) => {
      const found = await calls()
      assert(found.length > 0, `${label}：没有 qua-edit 行动画`)
      assert(found.every((x) => x.duration > 0 && x.duration <= 300), `${label}：动效时长超出预算 ${JSON.stringify(found.map((x) => x.duration))}`)
      assert(found.every((x) => x.frames.every((f) => Object.keys(f).every((k) => k === 'transform' || k === 'opacity'))), `${label}：帧只能用 transform/opacity`)
      for (const id of restored) {
        const frames = found.find((x) => x.blockId === id)?.frames
        assert(frames?.[0].opacity > 0 && frames[0].opacity < 1 && frames.at(-1).opacity === 1, `${label}：新行没有在原位淡入`)
      }
      const moving = found.filter((x) => x.frames.some((f) => f.transform !== undefined))
      assert(moving.length > 0, `${label}：没有行位移动画`)
      assert(moving.every((x) => {
        const transforms = x.frames.map((f) => f.transform).filter((v) => v !== undefined)
        return transforms.length >= 2 && transforms[0] !== transforms.at(-1) && /translateY\(0(?:px)?\)/.test(transforms.at(-1))
      }), `${label}：位移必须从旧位置回到真实位置`)
      for (const id of expectedIds) assert(moving.some((x) => x.blockId === id), `${label}：缺少目标行位移 ${id}`)
      return `${moving.length} 行位移${found.length > moving.length ? `、${found.length - moving.length} 行淡入` : ''}`
    }
    const blockIdFor = async (text) => page.locator('#editor .blk').filter({ hasText: text }).first().getAttribute('data-block-id')
    const editAt = async (text, offset = 'end') => {
      const tx = page.locator('#editor .blk').filter({ hasText: text }).first().locator('.tx')
      await tx.click()
      await page.keyboard.press(offset === 'start' ? 'Home' : 'End')
    }
    const run = async (name, fn) => {
      try { const note = await fn(); console.log(`PASS  ${name}  ${note ?? ''}`) }
      catch (error) { failed++; console.log(`FAIL  ${name}\n      ${String(error?.message ?? error).split('\n').slice(0, 3).join('\n      ')}`) }
    }

    await run('Enter：相邻行让位，插入光标立即可用', async () => {
      await setup()
      const moved = [await blockIdFor('丙行'), await blockIdFor('丁行')]
      const before = await rows()
      await editAt('乙行')
      await page.keyboard.press('Enter')
      await page.keyboard.type('即时')
      const typed = await rows()
      assert(typed.length === 6, `Enter 后行数 ${typed.length}`)
      assert(typed[2].text === '即时' && !before.some((x) => x.id === typed[2].id), 'Enter 后立即输入没有落入新行')
      for (const id of moved) assert(typed.find((x) => x.id === id)?.top !== before.find((x) => x.id === id)?.top, `Enter 后相邻行 ${id} 没有让位`)
      assert(await page.evaluate(() => Boolean(document.activeElement?.closest('#editor'))), 'Enter 后焦点未留在编辑器')
      return await assertMotion('Enter', moved, [typed[2].id])
    })

    await run('Backspace：删除空新行并补回原位置', async () => {
      await setup()
      const below = await blockIdFor('丙行')
      await editAt('乙行')
      const count = await countBlocks()
      await page.keyboard.press('Enter')
      assert((await countBlocks()) === count + 1, '回车应增加一个空块')
      await calls()
      await page.keyboard.press('Backspace')
      assert((await countBlocks()) === count, '退格应合并空新行')
      return await assertMotion('Backspace', [below])
    })

    await run('Delete：合并下一行并让后续行补位', async () => {
      await setup()
      const below = await blockIdFor('丁行')
      await editAt('乙行')
      await page.keyboard.press('Delete')
      assert((await rows()).length === 4, 'Delete 应合并下一行')
      return await assertMotion('Delete', [below])
    })

    await run('批量删除、撤销、重做：三叶子目标的邻行连续补位', async () => {
      await setup()
      const targetIds = await Promise.all(['乙行', '丙行', '丁行'].map(blockIdFor))
      const survivor = await blockIdFor('戊行')
      await page.evaluate((ids) => window.__qua.invoke('core.block/delete', { targetIds: ids }), targetIds)
      await page.waitForFunction((ids) => ids.every((id) => !document.querySelector(`#editor .blk[data-block-id="${id}"]`)), targetIds)
      assert((await rows()).length === 2, '批删后应只剩首尾两行')
      const deleted = await assertMotion('批量删除', [survivor])
      await page.evaluate(() => window.__qua.invoke('core.history/undo'))
      await page.waitForFunction((ids) => ids.every((id) => Boolean(document.querySelector(`#editor .blk[data-block-id="${id}"]`))), targetIds)
      assert((await rows()).length === 5, '撤销批删应恢复五行')
      const undone = await assertMotion('撤销批删', [survivor], targetIds)
      await page.evaluate(() => window.__qua.invoke('core.history/redo'))
      await page.waitForFunction((ids) => ids.every((id) => !document.querySelector(`#editor .blk[data-block-id="${id}"]`)), targetIds)
      assert((await rows()).length === 2, '重做批删应再次删除三行')
      const redone = await assertMotion('重做批删', [survivor])
      return `删除 ${deleted}，撤销 ${undone}，重做 ${redone}`
    })

    await run('文本撤销：不播放行移动', async () => {
      await setup(['文本行', '后续行'])
      await editAt('文本行')
      const id = await blockIdFor('文本行')
      const line = page.locator(`#editor .blk[data-block-id="${id}"] .tx`)
      await page.keyboard.press('x')
      assert((await line.innerText()).trim() === '文本行x', '输入应先落在目标行末尾')
      await page.keyboard.press(`${MOD}+z`)
      await line.filter({ hasText: /^文本行$/ }).waitFor()
      assert((await calls()).length === 0, '纯文本撤销播放了行移动')
    })

    await run('快速反向编辑：从眼前位置替换动画且不留残项', async () => {
      await setup()
      await editAt('乙行')
      await page.keyboard.press('Enter')
      const first = await calls()
      await page.keyboard.press('Backspace')
      const found = await calls()
      assert(first.some((x) => found.some((y) => y.blockId === x.blockId)), '快速反向没有重采样同一批受影响行')
      await page.waitForTimeout(360)
      const active = await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'qua-edit' && a.playState !== 'finished' && a.playState !== 'idle').length)
      assert(active === 0, `动画结束后仍有 ${active} 条活动动画`)
      assert((await rows()).length === 5, '快速反向编辑后行数未复原')
      return `${first.length + found.length} 次启动，结束后无残留`
    })

    await run('reduced-motion：结构编辑即时完成且无行动画', async () => {
      await setup()
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await editAt('乙行')
      const count = await countBlocks()
      await page.keyboard.press('Enter')
      assert((await countBlocks()) === count + 1, '减弱动态时 Enter 未即时完成')
      assert((await calls()).length === 0, '减弱动态时仍播放了行动画')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    })

    assert(errors.length === 0, errors.join('\n'))
  } finally {
    await ctx.close()
  }
} finally {
  await browser.close()
  server?.close()
}

console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
