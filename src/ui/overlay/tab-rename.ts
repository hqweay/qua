/**
 * 页签重命名浮层：中心页签与左右侧槽页签共用同一条入口和内容。
 *
 * 贴着被双击/右键的页签弹，预填当前名并全选；清空提交由调用方决定恢复默认名。
 * 浮层只有保存键（回车/点保存提交），Esc 与点外沿用 Layers 现有约定收起。
 */
import { t } from '../../core/infra/msg.ts'
import type { Layers } from './layers.ts'
import { renderNamePrompt } from './panels.ts'

export interface TabRenamePromptOptions {
  /** 当前自定义名或显示名 */
  value: string
  /** 留空时输入框的占位说明；缺省用通用「留空恢复默认名」 */
  placeholder?: string
  onSubmit: (title: string) => void
}

export function openTabRenamePrompt(
  layers: Pick<Layers, 'openPopover' | 'closePopover'>,
  anchorEl: HTMLElement,
  opts: TabRenamePromptOptions,
): void {
  layers.openPopover(
    (box) =>
      renderNamePrompt(box, {
        title: t('ui.tabs.renameTitle'),
        value: opts.value,
        placeholder: opts.placeholder ?? t('ui.tabs.renamePlaceholder'),
        submitText: t('ui.tabs.renameApply'),
        allowEmpty: true,
        onSubmit: (name) => {
          layers.closePopover()
          opts.onSubmit(name)
        },
      }),
    () => (anchorEl.isConnected ? anchorEl.getBoundingClientRect() : null),
    undefined,
    { el: anchorEl },
  )
}
