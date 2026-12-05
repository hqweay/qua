/**
 * **插入引用时的那一步命名**（选择器 ⇧↵）：先问「这一处显示什么」，再带着 anchor 一次插入。
 *
 * 为什么名字在**插入前**给而不是「先插再改」：
 *   · 一次事务：锚文本随 run 一起落，撤销一次就回到插入前；
 *   · 不经过「已插入但还没名字」的中间态，也不依赖新原子在 DOM 里已经画出来。
 *
 * 预填＝**普通插入会显示的名字**：原样提交／留空 ⇒ 不写 anchor（继续跟随目标改名，
 * 判据在 `core/relations/ref.ts` 的 `anchorWriteOf`）。Esc／点外 ⇒ 取消这次插入，
 * 与第一段选择器的 Esc 同一条口径（触发词原样留在正文里）。
 */
import { anchorWriteOf } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import { renderNamePrompt } from '../../ui/overlay/panels.ts'

export interface RefNameOpts {
  /** 普通插入会显示的名字（输入框预填它，整段选中） */
  base: string
  /** 这一处原本已有的显式名（按别名点名时才有）；原样提交 ⇒ 维持它 */
  currentAnchor?: string
  /** 位置：选择器关掉之后的光标矩形 */
  anchor: DOMRect | null | (() => DOMRect | null)
  /** 拿到了要写的 anchor（`''` ＝ 不覆盖，普通插入） */
  onAdopt: (anchor: string) => void
  /** Esc／点外：这次插入取消 */
  onCancel: () => void
}

export function promptRefName(layers: Layers, opts: RefNameOpts): void {
  let done = false
  layers.openPopover(
    (host) =>
      renderNamePrompt(host, {
        title: t('ui.refName.title'),
        value: opts.base,
        placeholder: opts.base,
        submitText: t('ui.refName.insert'),
        cancelText: t('ui.confirm.cancel'),
        allowEmpty: true,
        onSubmit: (name) => {
          done = true
          layers.closePopover()
          opts.onAdopt(anchorWriteOf(opts.currentAnchor, opts.base, name))
        },
        onCancel: () => layers.closePopover(),
      }),
    opts.anchor,
    () => {
      // 关闭的出口不止 Esc：被别的浮层顶掉、锚点消失也走这里，统一按「取消」收口
      if (done) return
      done = true
      opts.onCancel()
    },
  )
}
