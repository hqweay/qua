/**
 * 中心这一屏“是不是编辑区”的纯判据。
 *
 * 第二行编辑器抬头 `#center-head`（中间命令条、助手入口、当前屏漏斗）只属于编辑区：
 * 块页签且当前停在大纲面（页／日记／zoom／块编辑）。表面页签（设置／搜索／助手／回收站）
 * 与块页签的阅读面／播放面都不是编辑器，整行隐藏。
 */
export type CenterTabFace = 'outline' | 'reader' | 'player' | 'folder'

export interface CenterFaceFacts {
  active: boolean
  /** 块页签指向的根块；表面页签为 null；无文档为空串 */
  blockId?: string | null
  /** 块页签当前面；表面页签没有面 */
  face?: CenterTabFace | null
  /** 表面页签身份；有它就不是编辑区 */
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
