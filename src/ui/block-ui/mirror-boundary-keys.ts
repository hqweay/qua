/**
 * 镜像宿主首尾边界格的按键判据：折叠快捷键复用既有绑定表（含用户自定义键），
 * 不在首尾格另写一份键位判断。
 */
import { resolveKey } from '../../core/infra/bindings.ts'
import type { CtxKeys } from '../../core/index.ts'

const FALLBACK_CTX = {
  editorTextFocus: true,
  selectionEmpty: true,
  blockSelection: false,
  axisActive: false,
  composing: false,
  blockCanDelete: true,
} as CtxKeys

function resolvedCommand(e: KeyboardEvent, ctx: CtxKeys | undefined, isMac: boolean): string | undefined {
  if (e.isComposing) return undefined
  return resolveKey(e, ctx ?? FALLBACK_CTX, isMac).hit?.command
}

export function isMirrorCollapseShortcut(e: KeyboardEvent, ctx: CtxKeys | undefined, isMac: boolean): boolean {
  return resolvedCommand(e, ctx, isMac) === 'core.editor/toggle-collapse'
}

/** 镜像宿主首尾格的删除块命令（含用户自定义键位）：命中后放给派发层走同一命令 */
export function isMirrorDeleteBlockShortcut(e: KeyboardEvent, ctx: CtxKeys | undefined, isMac: boolean): boolean {
  return resolvedCommand(e, ctx, isMac) === 'core.block/delete'
}
