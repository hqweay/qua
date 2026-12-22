/**
 * 镜像宿主首尾边界格的按键判据：折叠快捷键与全局命令都复用既有绑定表（含用户自定义键），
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

/**
 * 只探测「不依赖编辑器文字/选择/框选焦点态」的应用级绑定：
 * 编辑器作用域的 key（Tab 缩进、格式、删块…）在首尾格里本来不该命中，
 * 应用上下文为真只是为了把 canGoBack/journalView 这类全局键也认出来；最终是否执行仍由主派发按真实上下文裁定。
 */
const GLOBAL_PROBE_CTX = {
  composing: false,
  editorTextFocus: false,
  blockSelection: false,
  blockSelectionKeys: false,
  mirrorElementSelected: false,
  refNavSelected: false,
  selectionEmpty: false,
  selectionCount: 0,
  selectionRef: false,
  textSelectionCrossesBlocks: false,
  mentionHit: false,
  blockFocused: false,
  codeEditorFocus: false,
  paletteOpen: false,
  drawerOpen: false,
  popoverOpen: false,
  axisActive: false,
  readerFace: false,
  playerFace: false,
  readerRegion: false,
  canGoBack: true,
  canGoForward: true,
  journalView: true,
} as CtxKeys

/** 首尾格放行的应用级全局快捷键：命中绑定表里不依赖编辑器焦点/选区的绑定（含用户覆盖） */
export function isMirrorGlobalShortcut(e: KeyboardEvent, isMac: boolean): boolean {
  if (e.isComposing) return false
  return resolveKey(e, GLOBAL_PROBE_CTX, isMac).hit !== null
}
