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
} as CtxKeys

export function isMirrorCollapseShortcut(e: KeyboardEvent, ctx: CtxKeys | undefined, isMac: boolean): boolean {
  if (e.isComposing) return false
  const hit = resolveKey(e, ctx ?? FALLBACK_CTX, isMac).hit
  return hit?.command === 'core.editor/toggle-collapse'
}
