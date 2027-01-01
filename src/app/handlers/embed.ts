/**
 * **露面块（镜像／投影）的命令**：插入、移除、把行内引用展开成露面。
 *
 * 三条纪律：
 *   · 只经 `App.ed` 改结构（命令层不碰 DOM）；
 *   · 一次动作一笔事务（`insertEmbedAfter`／`expandAtomToEmbed` 内部已合并）；
 *   · 看法写在**露面块自己**身上（`_views`／`_activeView`），绝不改源。
 */
import { t } from '../../core/infra/msg.ts'
import { refTokensIn } from '../../core/relations/ref.ts'
import type { Handler } from '../../core/infra/ports.ts'
import { curBlock, S } from './shared.ts'

export const EMBED_HANDLERS: Record<string, Handler> = {
  'core.embed/insert': (a, app) => {
    const at = S(a.blockId) || curBlock(app)
    if (!at) return false
    const targetId = S(a.targetId)
    if (!targetId) {
      app.showEmbedPicker(at)
      return true
    }
    const view = S(a.view, 'mirror') === 'table' ? 'table' : 'mirror'
    const id = app.insertEmbed(at, targetId, view)
    if (!id) return false
    app.toast(t('ui.embed.inserted'))
    return true
  },

  /**
   * 改一次露面选的看法：`''`（跟随源）／`'outline'`（固定大纲）／源上的视图 id。
   *
   * 只动**指针**，不动源的配置 —— 看法住在源块，露面只记「这一次看哪张」。
   * 指向一张不存在的视图由读路径报降级（`resolveBoundView`），这里不预判。
   */
  'core.embed/set-view': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    if (!id) return false
    return app.setEmbedView(id, S(a.view))
  },
  'core.embed/remove': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    if (!id) return false
    return app.removeEmbed(id)
  },

  /**
   * 行内引用 → 露面块：摘掉那一枚原子，在它所在块下面摊开。
   * `kind` 只认 `mirror`／`table`（别的看法还没有渲染器，命令面不该先假装有）。
   */
  'core.embed/from-atom': (a, app) => {
    const atomId = S(a.atomId)
    if (!atomId) return false
    const view = S(a.view, 'mirror') === 'table' ? 'table' : 'mirror'
    return app.expandAtomToEmbed(atomId, view) !== null
  },

  /**
   * **粘贴为…**：把剪贴板里的块 id 变成「这里的一次露面」。
   *
   * 不读剪贴板本身：文本与 id 由粘贴事件给（那边才知道这一下按在哪个落点），
   * 命令只负责「把 id 落成块」。这样桌面与浏览器的剪贴板差异不进命令层。
   */
  'core.embed/paste': (a, app) => {
    const at = S(a.blockId) || curBlock(app)
    if (!at) return false
    const view = S(a.view, 'mirror') === 'table' ? 'table' : 'mirror'
    const targetId = S(a.targetId)
    if (targetId) return app.insertEmbed(at, targetId, view) !== null
    /**
     * **引用味先于正文味**：块的身份住在 `text/html` 的载荷注释与会话账里，正文只是兜底。
     * 查询块／空块的正文可以是空的——只看文本会把「刚复制的块」读成「剪贴板里没有块」
     * （复制的正文是空的，`((id))` 记号无从补起）。纯文本只保留外来的 `((id))` 记号这一档。
     */
    void app
      .readFlavors()
      .then(({ refs, text, force }) => {
        const id = refs?.ids[0] ?? (force === 'literal' ? undefined : refTokensIn(text)[0]?.id)
        if (!id) {
          app.toast(t('ui.embed.noTarget'), 'warn')
          return
        }
        app.insertEmbed(at, id, view)
      })
      .catch(() => app.toast(t('err.clipboardReadFailed'), 'warn'))
    return true
  },

  'core.embed/paste-menu': (a, app) => {
    const at = S(a.blockId) || curBlock(app)
    if (!at) return false
    app.showMenu({ kind: 'menu', prefix: 'embedPaste/', anchor: null, width: 260, title: t('ui.embed.pasteTitle') })
    return true
  },
}
