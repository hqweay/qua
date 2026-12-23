// @ts-check
/// <reference path="./qua.d.ts" />
export {} // 面板脚本是独立的一份，和 index.js 里的变量互不影响

// 面板是一张普通网页，qua 已经准备好。只有登记命令和菜单要写在 index.js 里。

const T = qua.locale.startsWith('zh')
  ? { placeholder: '记一条到今天的日记，回车保存', empty: '还没有内容。右键任意一块，选「加到稍后看」。', done: '看完了', untitled: '无标题' }
  : { placeholder: 'Add to today’s journal, press Enter', empty: 'Nothing here yet. Right-click a block and choose “Add to read later”.', done: 'Done', untitled: 'Untitled' }

const input = /** @type {HTMLInputElement} */ (document.getElementById('input'))
const list = /** @type {HTMLElement} */ (document.getElementById('list'))
const empty = /** @type {HTMLElement} */ (document.getElementById('empty'))
input.placeholder = T.placeholder
empty.textContent = T.empty

/** 点按钮时出了错要让人看见 */
const guard = (/** @type {() => Promise<unknown>} */ run) => () => run().catch((e) => qua.toast(e.message, 'warn'))

const button = (/** @type {string} */ cls, /** @type {string} */ text, /** @type {() => Promise<unknown>} */ run) => {
  const b = document.createElement('button')
  b.className = cls
  b.textContent = text // 笔记内容一律用 textContent 放，不要拼进 innerHTML
  b.addEventListener('click', guard(run))
  return b
}

async function draw() {
  const { tag, limit } = await qua.settings()
  const { matches } = await qua.api('find-blocks', { tags: [tag], limit })
  list.replaceChildren(
    ...matches.map((m) => {
      const row = document.createElement('li')
      const done = button('done', '✓', () => qua.api('update-block', { block: { id: m.blockId }, removeTags: [tag] }))
      done.title = T.done
      row.append(button('open', m.text || m.aliases[0] || T.untitled, () => qua.open(m.blockId)), done)
      return row
    }),
  )
  empty.hidden = matches.length > 0
}

/* ---------- 存数据：没写完的那句话，关掉软件再打开还在 ---------- */

input.value = (await qua.data.get('draft')) ?? ''
input.addEventListener('input', () => qua.data.set('draft', input.value))

const save = guard(async () => {
  const text = input.value.trim()
  if (text === '') return
  const { tag } = await qua.settings()
  await qua.api('insert-markdown', { parent: { date: new Date().toLocaleDateString('sv') }, markdown: text, tags: [tag] })
  input.value = ''
  await qua.data.remove('draft')
})
input.addEventListener('keydown', (e) => {
  // 输入法选字时的回车不算
  if (e.key === 'Enter' && !e.isComposing) save()
})

/* ---------- 事件：笔记或设置变了就重画 ---------- */

qua.on('change', draw)
qua.on('settings', draw)
await draw()
