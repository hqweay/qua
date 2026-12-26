// 后台脚本只负责入口：记住目标块，打开同一个发布面板。真正的组装与提交在面板里。
const zh = qua.locale.startsWith('zh')

async function openPublish(target) {
  const id = (target && target.blockIds && target.blockIds[0]) || (target && target.pageId) || ''
  if (id === '') {
    await qua.toast(zh ? '先打开一页，或选中要发布的一块。' : 'Open a page or select a block to publish.', 'warn')
    return
  }
  const at = Date.now()
  await qua.data.set('pending', { blockId: id, at })
  await qua.openPanel('publish', { surface: 'floating' })
  // 面板已经开着时 data.set 不会唤醒它；消息补一次刷新（未打开时面板自己会读 pending，靠 at 去重）
  await qua.post({ type: 'target', blockId: id, at })
}

const title = zh ? '发布到博客…' : 'Publish to blog…'

qua.command({ id: 'publish', title, icon: 'lucide:send', run: openPublish })
qua.menu({ id: 'publish', title, icon: 'lucide:send', on: 'block', run: openPublish })
