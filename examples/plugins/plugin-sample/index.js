// @ts-check
/// <reference path="./qua.d.ts" />

// 后台脚本：启用插件时运行一次，登记命令和菜单。
// 下面几段互不依赖，用不上的整段删掉就行。鼠标停在 qua 的任何方法上都有说明（写在 qua.d.ts 里）。

/* ---------- 界面文字：每种语言一份 ---------- */

const T = qua.locale.startsWith('zh')
  ? {
      open: '稍后看：打开面板',
      add: '加到稍后看',
      added: (/** @type {number} */ n) => `已加入稍后看，共 ${n} 条`,
      journal: '记到今天的日记',
      now: '插入现在的时间',
    }
  : {
      open: 'Read later: open panel',
      add: 'Add to read later',
      added: (/** @type {number} */ n) => `Added ${n} to read later`,
      journal: 'Add to today’s journal',
      now: 'Insert current time',
    }

/* ---------- 命令：出现在命令面板里，也能配快捷键 ---------- */

qua.command({
  id: 'open',
  title: T.open,
  key: 'mod+alt+l', // mod 在 Windows 上是 Ctrl，在 Mac 上是 ⌘
  run: () => qua.openPanel('list'),
})

/* ---------- 右键菜单：on 可以是 block（任何一块）、page（页面）、tag（标签） ---------- */

qua.menu({
  id: 'add',
  title: T.add,
  on: 'block',
  run: async ({ blockIds }) => {
    const { tag, notify } = await qua.settings()
    for (const id of blockIds) await qua.api('update-block', { block: { id }, addTags: [tag] })
    if (notify) await qua.toast(T.added(blockIds.length), 'ok')
  },
})

qua.menu({
  id: 'journal',
  title: T.journal,
  on: 'page',
  run: async ({ blockIds }) => {
    const date = new Date().toLocaleDateString('sv') // 瑞典的日期写法正好是 2026-01-31
    // 那天的日记还没有就会自动建；((块 id)) 是一个引用
    await qua.api('insert-markdown', { parent: { date }, markdown: blockIds.map((id) => `- ((${id}))`).join('\n') })
  },
})

/* ---------- 斜杠命令：在正文里打 / 出现 ---------- */

qua.slash({
  id: 'now',
  title: T.now,
  keywords: ['时间', 'time', 'now'],
  run: async ({ blockIds }) => {
    const { time } = await qua.settings()
    const now = new Date()
    const text = time === 'date' ? now.toLocaleDateString(qua.locale) : now.toLocaleString(qua.locale)
    // 空行会直接填进去；已经有字的行，加在它下面一层
    await qua.api('insert-markdown', { parent: { id: blockIds[0] }, markdown: text })
  },
})
