import { mkPropDef, TODO_CHECK_PROP_ID, UI_POSITION_PROP } from '../props/props.ts'
import type { Block } from '../model/model.ts'

/** 内置勾选属性的显示名（数据，不是界面文案；之后可被用户改名） */
export const TODO_CHECK_LABEL = '勾选'

/** 造一份勾选定义：普通 checkbox，缺省放块标后（可在属性定义页改回块下属性行） */
export function todoCheckVocabulary(): Block {
  return mkPropDef(TODO_CHECK_LABEL, 'checkbox', { [UI_POSITION_PROP]: 'block-left' }, TODO_CHECK_PROP_ID)
}
