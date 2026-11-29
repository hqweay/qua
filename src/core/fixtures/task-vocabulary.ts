/**
 * 「任务状态」词汇的构造器：定义块 ＋ 四条**选项记录**（`select` 的值域）。
 *
 * 为什么住 fixtures：这些名字是**数据**（定义块的正文、记录的 label），不是界面文案——
 * 它们会进库、会跟着导出、用户也能改，值认的是记录 id。数据内容与其它种子内容
 * 同一类，与 `seed.ts` ／ `bootstrap.ts`（冷启动真在用这份目录）同住。
 *
 * 为什么只有一个构造器：这份词汇有两个使用者——满态种子（随库种下）与
 * **写路径的按需物化**（库清空过、或定义块被清掉时，落值之前先补上）。
 * 两个使用者各造一份形状就会漂移：种子有的选项、按需物化的没有，查询就分叉。
 *
 * 时刻用当下（`mkPropDef` 的默认）：按需物化发生在「正在编辑」那一刻，
 * 它就是那次编辑的时刻；种子拿到后自己重盖统一时刻。
 *
 * ⚠️ 选项**不再建子块**：记录住在定义块的 `_choices` 里，进不了森林。
 */
import { ICON_PROP, type Block } from '../model/model.ts'
import {
  DEFAULT_PROP,
  TASK_STATUS_ABANDONED_ID,
  TASK_STATUS_DONE_ID,
  TASK_STATUS_DOING_ID,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  UI_POSITION_PROP,
  mkPropDef,
  setChoices,
  type PropChoice,
} from '../props/props.ts'

/** 显示名是**种子内容**：改显示名不动任何值，值认记录 id */
export const TASK_STATUS_LABEL = '任务状态'
export const TASK_TODO_LABEL = '待办'
export const TASK_DOING_LABEL = '进行中'
export const TASK_DONE_LABEL = '完成'
export const TASK_ABANDONED_LABEL = '放弃'

/**
 * 四条选项记录（id 是核心词汇的确定性 id）。
 *
 * 每条带一枚图标：它画在块标与正文之间，所以「待办／进行中／完成／放弃」
 * 在行上是一个形状而不是一段字。完成／放弃是查询语义（按选项 id 认），不是派生状态。
 */
export function taskStatusChoices(): PropChoice[] {
  return [
    // 非方框图标：状态标记读作「当前状态」，不是 checkbox
    { id: TASK_STATUS_TODO_ID, label: TASK_TODO_LABEL, icon: 'lucide:circle' },
    { id: TASK_STATUS_DOING_ID, label: TASK_DOING_LABEL, icon: 'lucide:loader-circle' },
    { id: TASK_STATUS_DONE_ID, label: TASK_DONE_LABEL, icon: 'lucide:circle-check' },
    { id: TASK_STATUS_ABANDONED_ID, label: TASK_ABANDONED_LABEL, icon: 'lucide:circle-x' },
  ]
}

/**
 * 造一份「任务状态」词汇：定义块（选项已写进 `_choices`）＋ 缺省「待办」＋ gutter 快捷位。
 *
 * 它是**普通 select**：没有 `_use`、没有 `_check`。状态就是选项值，
 * 默认 ⌘↵ 由自动化槽 `status` 的 cycle 步骤驱动，显示不画勾选框、不划线。
 */
export function taskStatusVocabulary(): Block {
  const def = mkPropDef(
    TASK_STATUS_LABEL,
    'select',
    {
      [UI_POSITION_PROP]: 'block-left',
      [DEFAULT_PROP]: TASK_STATUS_TODO_ID,
      // 未填时 gutter 上画定义块自己的图标（与「待办」同形），入口不会因没有值而消失
      [ICON_PROP]: 'lucide:circle',
    },
    TASK_STATUS_PROP_ID,
  )
  setChoices(def, taskStatusChoices())
  return def
}
