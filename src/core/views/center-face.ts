/**
 * 中心这一屏“是不是编辑区”的纯判据。
 *
 * 第二行编辑器抬头 `#center-head`（中间命令条、助手入口、当前屏漏斗）只属于编辑区：
 * 页签停在块落点且当前是大纲面（页／日记／zoom／块编辑）。系统面（设置／搜索／助手／回收站）
 * 与块落点的阅读面都不是编辑器，整行隐藏。
 */
export type CenterTabFace = 'outline' | 'reader' | 'folder'

export interface CenterFaceFacts {
  active: boolean
  /** 块落点指向的根块；面落点为 null；无文档为空串 */
  blockId?: string | null
  /** 块落点当前面；面落点没有面 */
  face?: CenterTabFace | null
  /** 面落点身份；有它就不是编辑区 */
  surface?: unknown
  /** 空白页签（新页签）：没有块也没有面，不是编辑区 */
  blank?: boolean
}

/** 当前激活页签是不是可编辑的大纲面：编辑器抬头、助手入口与漏斗共用这一条判据。 */
export function editorFaceActive(tabs: readonly CenterFaceFacts[]): boolean {
  const active = tabs.find((tab) => tab.active)
  return (
    active !== undefined &&
    active.blank !== true &&
    active.surface === undefined &&
    active.face === 'outline' &&
    typeof active.blockId === 'string' &&
    active.blockId !== ''
  )
}
