/**
 * **插入引用时第二段的行**：输入框是「显示名」值，不是搜索框。
 *
 * 三种出口，两态：
 *   · 输入为空 ⇒ `*`（脚注标记）＋「用默认显示名」；
 *   · 输入有字 ⇒ 只留一行「使用「…」」——输入就是值，不再是过滤条件。
 *
 * 为什么不是「预设过滤 + 输入同时生效」：同一屏里让「输入的文字」和「选中的行」
 * 各说一句话，回车该听谁的就要用户记规则。让行的形状跟着输入变，问题只剩一个：
 * 这一行是不是你要的。
 *
 * 标记只有 `*` 一个：它是排版里的脚注惯例，与正文同源（继承字色/字重），也不抢注意力；
 * 图钉那类符号更响，语义也不同（钉住/来源），等真实需求再出现第二个。
 */
import { REF_MARKER } from '../../core/relations/ref.ts'
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../../ui/overlay/layers.ts'

/** 这一段的三种行身份（同一份判据给渲染与落点读） */
export const REF_NAME_ROW = {
  marker: 'ref-name/marker',
  typed: 'ref-name/typed',
  fallback: 'ref-name/default',
} as const

export interface RefNameRowOpts {
  /** 普通插入会显示的名字：默认行把「它将显示什么」直接写在 hint 里 */
  base: string
}

export function refNameRows(q: string, opts: RefNameRowOpts): Row[] {
  const text = q.trim()
  if (text !== '') {
    return [
      {
        id: REF_NAME_ROW.typed,
        label: t('ui.refName.use', { name: text }),
        hint: t('ui.refName.asName'),
        icon: 'lucide:pencil',
      },
    ]
  }
  return [
    { id: REF_NAME_ROW.marker, label: REF_MARKER, hint: t('ui.refName.markerHint'), icon: '' },
    { id: REF_NAME_ROW.fallback, label: t('ui.refName.default'), hint: opts.base, icon: '' },
  ]
}
