// 后台脚本：启用插件时运行一次，登记命令和菜单。
// 能用的东西都在 qua 对象上，说明见 docs/插件开发.md。
const zh = qua.locale.startsWith('zh')

/** 一棵子树的纯文字 */
async function textOf(id) {
  const r = await qua.api('get-block', { block: { id }, includeChildren: true, depth: 5 })
  const walk = (b) => b.text + (b.children || []).map(walk).join('\n')
  return r.block ? walk(r.block) : ''
}
/** 汉字按字算，英文按词算 */
function count(text) {
  const han = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length
  const words = (text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[\p{L}\p{N}]+/gu) || []).length
  return han + words
}
const say = (n) => (zh ? `${n} 字` : `${n} words`)

qua.command({
  id: 'open',
  title: zh ? '字数统计：打开侧栏' : 'Word count: open panel',
  run: () => qua.openPanel('count'),
})

qua.menu({
  id: 'block',
  title: zh ? '统计这一块的字数' : 'Count words in this block',
  run: async ({ blockIds }) => {
    let n = 0
    for (const id of blockIds) n += count(await textOf(id))
    qua.toast(say(n))
  },
})

qua.slash({
  id: 'insert',
  title: zh ? '插入本页字数' : 'Insert word count',
  keywords: ['字数', 'count'],
  run: async ({ pageId, blockIds }) => {
    const n = count(await textOf(pageId))
    await qua.api('insert-markdown', { parent: { id: blockIds[0] || pageId }, markdown: say(n) })
  },
})
