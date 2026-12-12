/**
 * 探针：文档契约的控制面（临时，不进 gate）。
 *
 * 判据：
 *   ① 顶栏没有文档两态控件；
 *   ② 普通块：块菜单行＝「以文档模式打开」；开文档后＝「回到大纲」；
 *   ③ `⌘⇧O` 只写聚焦根的 `_docMode`，再按一次关回去；
 *   ④ 内容像文章（≥3 个显式 p 子块）时给一次邀请，动作按钮可点；
 *   ⑤ `p` 块的菜单行禁用，并给原因。
 */
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'

const { base } = await resolveBase()
const browser = await launch()
const { ctx, page } = await freshPage(browser, base)
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

const fail = (msg) => {
  console.error(`FAIL ${msg}`)
  process.exitCode = 1
}
const ok = (msg) => console.log(`ok   ${msg}`)

const info = await page.evaluate(() => {
  const q = window.__qua
  const ed = q.__editor
  const flat = []
  const walk = (bs) => {
    for (const b of bs) {
      flat.push(b)
      walk(b.children ?? [])
    }
  }
  walk(ed.store.blocks)
  const root = flat.find((b) => b.props?._lists?.includes?.('page')) ?? flat.find((b) => !b.props?._date)
  if (!root) return { error: 'no root' }
  q.forceForest(() => {
    delete root.props?._docMode
    root.children = [0, 1, 2].map((i) => ({
      id: `d0c0000000000000000000000000000${i}`,
      content: [{ t: 'text', v: `段落 ${i}` }],
      children: [],
      created: 1,
      modified: 1,
      props: { _style: 'p' },
    }))
  })
  q.invoke('core.block/focus-block', { blockId: root.id })
  return { rootId: root.id, childId: root.children[0].id }
})
if (info.error) {
  fail(info.error)
  process.exit(1)
}
await page.waitForFunction((id) => window.__qua.__editor.doc.focusRootId === id, info.rootId, { timeout: 10000 })
await page.waitForTimeout(1200)

const hasTopbar = await page.evaluate(() => Boolean(document.getElementById('center-doc-mode')))
if (hasTopbar) fail('顶栏仍有 #center-doc-mode')
else ok('顶栏没有文档两态控件')

const offer = await page.evaluate(() =>
  [...document.querySelectorAll('.toast')].map((el) => ({ text: el.textContent ?? '', action: Boolean(el.querySelector('.toast-action')) })),
)
if (!offer.some((t) => t.text.includes('按文档模式打开') && t.action)) fail(`没有看到一次性邀请：${JSON.stringify(offer)}`)
else ok('内容像文章时给了一次邀请（带动作）')

const openRowMenu = async (blockId) => {
  await page.evaluate((id) => {
    const row = document.querySelector(`.blk[data-block-id="${id}"]`)
    const el = row?.querySelector('.handle') ?? row?.querySelector('.tx')
    el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  }, blockId)
  await page.waitForTimeout(200)
}

const readDocRow = () =>
  page.evaluate(() => {
    const item = [...document.querySelectorAll('.layer-item')].find((el) => {
      const label = el.querySelector('.layer-label')?.textContent ?? ''
      return label === '以文档模式打开' || label === '回到大纲'
    })
    return item
      ? {
          label: item.querySelector('.layer-label')?.textContent ?? '',
          hint: item.querySelector('.layer-hint')?.textContent ?? '',
          disabled: item.disabled === true,
        }
      : null
  })

await openRowMenu(info.rootId)
const offRow = await readDocRow()
if (!offRow || offRow.label !== '以文档模式打开' || offRow.disabled) fail(`关态菜单行不对：${JSON.stringify(offRow)}`)
else ok('关态菜单行＝「以文档模式打开」')
await page.keyboard.press('Escape')

await page.locator(`.blk[data-block-id="${info.rootId}"] .tx`).click()
await page.keyboard.press(`${mod}+Shift+O`)
await page.waitForTimeout(200)
const on = await page.evaluate((id) => window.__qua.__editor.store.find(id)?.props?._docMode === true, info.rootId)
if (!on) fail('⌘⇧O 没有打开聚焦根的文档契约')
else ok('⌘⇧O 只写聚焦根的 _docMode')

await openRowMenu(info.rootId)
const onRow = await readDocRow()
if (!onRow || onRow.label !== '回到大纲' || onRow.disabled) fail(`开态菜单行不对：${JSON.stringify(onRow)}`)
else ok('开态菜单行＝「回到大纲」')
await page.keyboard.press('Escape')

await page.keyboard.press(`${mod}+Shift+O`)
await page.waitForTimeout(200)
const off = await page.evaluate((id) => window.__qua.__editor.store.find(id)?.props?._docMode === true, info.rootId)
if (off) fail('⌘⇧O 再按一次没有关回去')
else ok('⌘⇧O 再按一次关回大纲')

await openRowMenu(info.childId)
const pRow = await readDocRow()
if (!pRow || !pRow.disabled || !pRow.hint.includes('段落')) fail(`p 块菜单行不对：${JSON.stringify(pRow)}`)
else ok('p 块菜单行禁用＋原因')

await ctx.close()
process.exit(process.exitCode ?? 0)
