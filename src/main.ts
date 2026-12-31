/**
 * 装配层。
 *
 * 这里**没有一处手写的键位分支**：document 上只有一个 dispatcher，它做的事是
 *   `resolveKey(事件, 上下文键)` → `registry.invoke(命令, 参数, 'keymap')`
 * 菜单 / 斜杠 / 划选气泡同样只是 `resolveBindings(kind, ctx)` 的渲染结果；
 * 命令面板不经过绑定表——它枚举命令表本身（键位提示从 keymap 绑定取）。
 */
// 文案字典在命令表求值时就要选好语言 ⇒ 定档必须是第一处 import
import { LOCALE } from './app/boot/locale.ts'
document.documentElement.lang = LOCALE === 'en' ? 'en' : 'zh-CN'
const PAGE_QUERY = new URLSearchParams(location.search)
const IS_CAPTURE = PAGE_QUERY.get('capture') === '1'
if (IS_CAPTURE) document.body.dataset.capture = '1'
import './styles.css'
// 数学式渲染器的样式与字体：只在有数学内容时真正用到字体；KaTeX 的 CSS 引用 dist/fonts，
// Vite 会随构建复制（桌面版仍走本地资源，不联网）。
import 'katex/dist/katex.min.css'
import './styles/assistant-rail.css'
import './styles/assistant-drop.css'
import './styles/assistant-completion.css'
import './styles/assistant-reasoning.css'
import './styles/assistant-permission.css'
import './styles/assistant-attachments.css'
import './styles/assistant-markdown.css'
import './styles/assistant-chat.css'
import './styles/assistant-quote-editor.css'
import './styles/assistant-activity.css'
import './styles/assistant-plan.css'
import './styles/assistant-subagents.css'
import './styles/assistant-questions.css'
import './styles/assistant-quota.css'
import './styles/assistant-usage.css'
import './styles/topbar-tools.css'
import { isUuidv7Hex } from './core/model/ids.ts'
import { authoredTextOf, embedTargetId, buildAdjacency, canonicalNode, checkEdge, cloneSubtree, cyclePathLabels, danglingOf, displayNameOf, effectiveFoldSnapshotOf, exclusiveTagOf, fillableTagValues, findInForest, flatten, hasList, hasTag, hasValue, hasLiveChildren, inboundRefCount, insertJournalDay, isBlankPlaceholder, isJournal, journalDate, journalId, locate, mkBlock, mkExcerptBlock, mkJournalBlock, passThroughRefTarget, propKindOf, pruneGone, removableBySplice, setJournalDateFormat, setValue, todayISO, trashOf, withBlockOwnerData, uuidv7Hex, type Block, type FoldSnapshot, type FoldState, type ShellCol, type StoredViewKind, type UndoKind } from './core/index.ts'
import { buildBlockLink } from './core/identity/block-link.ts'
import { readAutomation, automationName, mkAutomationBlock, type AutomationDef } from './core/automation/automation.ts'
import { targetWhens, runAutomationSteps, type AutomationKb } from './core/automation/run.ts'
import { allTags } from './core/identity/tags.ts'
import { choicesOf } from './core/props/props.ts'
import { plainText, sliceRuns } from './core/model/runs.ts'
import { BlockStore } from './core/model/store.ts'
import { MemoryKb } from './core/kb/memory.ts'
import { NEW_TAB_ACTIONS, openAxisOf, validSurfaceRef } from './core/index.ts'
import { belowFieldsFor, displayDeriveOf, gutterFieldsFor, liveRollupFace } from './core/index.ts'
import type { Op, Tx, TxOrigin } from './core/kb/types.ts'
import type { OpenAction } from './core/index.ts'
import { normalizeCalendarDisplay, setCalendarDisplayPrefs } from './core/index.ts'
import { sameValue } from './core/infra/same-value.ts'
import { affectedActionTags } from './core/automation/tag-actions.ts'
import type { MenuRow } from './core/infra/ports.ts'
import { BlockEditor, clearRefBadgeCache, refreshAppearanceInLiveEditors, refreshTagActionsInLiveEditors, refreshRefBadges, remeasureBlockInLiveEditors, repaintBlockInLiveEditors, keepWritableSlotsInLiveEditors, setRefBadgeSource, setRemoteUndoBackend } from './view/editor/editor.ts'
import { withEditMotion, withHistoryMotion } from './view/editor/edit-motion.ts'
import { refreshCodeBodies } from './view/editor/code-body.ts'
import { inputSession } from './view/editor/input-session.ts'
import { editorRun } from './view/editor/editor-run.ts'
import { fillBlockText } from './view/editor/block-dom.ts'
import { currentDraggedBlockFolds } from './view/dnd.ts'
import { whenRowsStill } from './view/row-motion.ts'
import { installScrollThumb } from './view/scroll-thumb.ts'
import { installWheelGlide } from './view/wheel-glide.ts'
import {
  setUserKeys,
  setLibraryKeys,
  setBindingRowPrefs,
  setKeyActions,
  actionIdOf,
  bindingIdOf,
  keyLabel,
  BINDINGS,
  pluginBindingRows,
  type KeyAction,
} from './core/infra/bindings.ts'
import {
  ALL_COMMANDS,
  Registry,
  type App,
} from './core/commands/index.ts'
import { Layers, MENU_WIDTHS, type Row } from './ui/overlay/layers.ts'
import { DockWindows } from './ui/dock/dock-windows.ts'
import { LibraryCard } from './ui/cards/library-card.ts'
import { SearchCard } from './ui/cards/search-card.ts'
import type { DirectoryFace } from './ui/cards/belongs-tree.ts'
import { DOCK_COMPACT_WIDTH, mountDockSlot } from './ui/dock/dock.ts'
import { createIcon, hasIconName, loadIconCatalog, searchIconNames } from './view/icons.ts'
import { openTabRenamePrompt } from './ui/overlay/tab-rename.ts'
import { datePicker } from './ui/overlay/date-picker.ts'
import { editorFaceActive } from './core/views/center-face.ts'
import { panelTheme } from './app/wiring/panel-theme.ts'
import { mountNotePopover, type NotePopoverHandle } from './ui/block-ui/note-popover.ts'
import { EditableBlock } from './ui/block-ui/editable-block.ts'
import { editInlineAlias } from './ui/block-ui/config-sections.ts'
import { installPointerDrag } from './view/pointer-drag.ts'
import { isLibraryRoot } from './core/library/library.ts'
import { focusMirrorHeadIn, focusMirrorSourceIn, focusMirrorTailIn, toggleMirrorFoldIn } from './ui/block-ui/embed-body.ts'
import { renderNamePrompt, type ObjFieldDeps } from './ui/overlay/panels.ts'
import { apiCommands, deleteCommands, devCommands, journalCommands, mentionCommands, mountCommands, moveCommands, pageCommands, propsCommands, calloutTypeCommands, rootsFor, rootsForMany, belongsToCommands, viewCommands, viewConfigCommands, buildFreshView, zoomCommands } from './app/commands-impl.ts'
import { automationCommands } from './app/commands/automation.ts'
import { mergeCommands } from './app/commands/merge.ts'
import { setupLibrary } from './app/wiring/library.ts'
import { createPluginCatalog, setupPlugins, type PluginsController } from './app/wiring/plugins.ts'
import { idsOfThisCall } from './app/handlers/shared.ts'
import { openNameChoice } from './app/retrieval/name-choice.ts'
import { createRunProposalInbox } from './app/run-proposals.ts'
import type { RunProposal } from './core/automation/proposal.ts'
import { createAutomationEngine } from './core/automation/engine.ts'
import type { TxRun } from './app/commands/types.ts'
import { choiceUsageIds, prepareChoiceUsage, type LibraryDependents } from './app/choice-usage.ts'
import { setupPersistence } from './app/wiring/persistence.ts'
import { createKernelClient, type KernelClient, type KernelLinkLike } from './app/kernel-client.ts'
import { createLanBridge, createLanKernelLink, probeLanConfig } from './app/kernel-lan-client.ts'
import { batchEntry, type AssistantEntry, type AssistantViewState } from './app/wiring/ai-batch.ts'
import { setupAssistantDrop } from './ui/overlay/assistant-drop.ts'
import { ASSISTANT_ATTACHMENT_MAX_FILES, type AssistantAttachmentRawFile } from './core/ai/assistant-attachments.ts'
import { setupAssistantCompletion } from './app/wiring/assistant-completion.ts'
import { structuralOf } from './core/kb/changes.ts'
import { setupAssets } from './app/wiring/assets.ts'
import { setupBlockProps } from './app/wiring/block-props.ts'
import { setupRetrieval } from './app/wiring/retrieval.ts'
import { setupViewMenus } from './app/wiring/view-menus.ts'
import { setupCrumbMenu } from './app/wiring/crumb-menu.ts'
import { createEditorEvents } from './app/wiring/editor-events.ts'
import { createSqlPort, sqlVocabOf } from './app/wiring/sql-blocks.ts'
import { createWidgetPort } from './app/wiring/widget-blocks.ts'
import { setupClipboard } from './app/wiring/clipboard.ts'
import { setupConflicts } from './app/wiring/conflicts.ts'
import { setupAxis } from './app/wiring/axis.ts'
import { installTooltips } from './ui/overlay/tip.ts'
import { setupSurface } from './app/wiring/surface.ts'
import type { NewTabActionItem, NewTabFaceDeps } from './ui/views/newtab-face.ts'
import { setupDocks } from './app/wiring/docks.ts'
import { createFoldSync } from './app/wiring/fold-sync.ts'
import { setupCardMenus } from './app/wiring/dock-menus.ts'
import { setupPanels } from './app/wiring/panels.ts'
import { createProjectionRefMeta } from './app/wiring/projection-ref-meta.ts'
import { setupAtomPopovers } from './app/wiring/atom-popovers.ts'
import { createLinkTitleFetcher } from './app/wiring/link-title.ts'
import { configureLinkFavicons, LINK_FAVICON_CACHE_KEY, syncAllLinkFavicons } from './view/link-favicons.ts'
import { createRefPeek } from './ui/block-refs/popover.ts'
import { createBlockPeek } from './ui/block-refs/block-peek.ts'
import { createRefsReady } from './ui/block-refs/refs-ready.ts'
import { BlockPane } from './ui/block-refs/block-pane.ts'
import { renderBlockRows } from './ui/block-ui/block-rows.ts'
import { paintDeckCard, type DeckCardDeps } from './ui/cards/deck-card.ts'
import { setupCards } from './app/wiring/cards.ts'
import { setupCardPanel } from './app/wiring/card-panel.ts'
import { setCardBadgeSource } from './view/editor/card-badge.ts'
import type { CardScope } from './core/cards/queue.ts'
import type { CardRow } from './core/cards/rows.ts'
import { cardsOf } from './core/cards/card.ts'
import { mountNoteLinks, type CardNoteLinks } from './ui/cards/note-links.ts'
import { routeFieldAffordance } from './view/editor/field-affordance.ts'
import { setupFeed } from './app/wiring/feed.ts'
import { installDispatch, setupKeys } from './app/wiring/keys.ts'
import { dispatchKey } from './core/infra/dispatch.ts'
import { setupOwners } from './app/wiring/owners.ts'
import { SearchFace, type SearchFaceDeps } from './ui/search/search-face.ts'
import type { SettingsApiInfo, SettingsFaceDeps, SettingsUpdateStatus } from './ui/settings/settings-face.ts'
import { SyncConfigPanel, type SyncConfigDeps, type SyncTargetView } from './ui/sync/sync-config.ts'
import { AiConfigPanel, type AiConfigDeps } from './ui/settings/ai-config.ts'
import { reasonText as aiReasonText } from './ui/settings/ai-providers.ts'
import type { McpProbeView } from './ui/settings/ai-capabilities.ts'
import { normalizeExternalMcpServer } from './core/ai/mcp-servers.ts'
import { normalizeWebPrefs, type WebSearchOutcome, type WebSearchProvider } from './core/ai/web.ts'
import { isAiHttpProtocol, isCliAgentId, prependGlobalSystemPrompt, resolveAiTarget, syncAcpConfigs, type AcpRegistryInstance, type AiConfig } from './core/ai/config.ts'
import { sanitizeAgentDetections, sanitizeAgentLoginResult, syncAgentConfigs } from './core/ai/agents.ts'
import { sanitizeAcpProbeResult } from './core/ai/acp-probe.ts'
import { assistantAgentRouteKey, resolveAssistantAgentRoute, type AssistantAgentIntent } from './core/ai/assistant-agent.ts'
import { normalizeNativeSessionBinding, type AgentNativeSessionRequest } from './core/ai/native-sessions.ts'
import { assistantDefaultTarget, assistantTargetLabel, noteRecentModel, withAssistantDefaultModel } from './core/ai/assistant.ts'
import type { AskModel, WriteControl, WriterAccess } from './core/ai/code-writer.ts'
import { listenToAiRun, requestAiDraft } from './app/wiring/ai-draft.ts'
import { createTodoAction } from './app/wiring/tag-action.ts'
import { assistantNoteTarget } from './app/wiring/assistant-note-writer.ts'
import type { DelegatedTaskStatusView } from './core/ai/delegation.ts'
import { normalizeAiUsage, type AiUsageTokens } from './core/ai/output-speed.ts'
import {
  upsertTokenUsageRecord,
  type TokenUsageRecord,
} from './core/ai/token-usage.ts'
import {
  EMPTY_AGENT_SKILL_FILE_SCAN, agentSkillSource, agentSkillsSnapshot, blockSkillBody, builtinSkillBody,
  type AgentSkill, type AgentSkillFileScanResult, type AgentSkillsSnapshot, type SkillBodyResult,
} from './core/ai/skills.ts'
import { sanitizeAgentSkillBodyRead, sanitizeAgentSkillFileScan } from './core/ai/skill-files.ts'
import { buildIconRetryPrompt, composePromptText, parseIconProposals, PROMPT_CHILD_LIMIT } from './core/ai/icon-proposals.ts'
import { normalizeIconName, type IconCatalog } from './core/ai/icon-value.ts'
import { parseApplySteps, stepsAsReusableRule, type AiApplyCandidates } from './core/ai/apply-steps.ts'
import { DECL_BY_NAME } from './core/commands/decls.ts'
import { capabilitySources } from './core/commands/capabilities.ts'
import { aiRecipeLabel, EXTRACT_TODOS_RECIPE_ID, rawVariablesIn, resolveAiRecipe, renderAiRecipePrompt, type AiRecipe, type AiRecipeValues } from './core/ai/recipe.ts'
import {
  normalizeQuotaSnapshot,
  type QuotaSnapshot,
  type QuotaUnavailableCode,
  type QuotaUnavailableReason,
} from './core/ai/quota.ts'
import { newlyConflictedSteps, stepCurrentView, type AiStepCurrentDeps } from './core/ai/step-current.ts'
import { openAiStepsPending, type AiStepCandidates, type AiStepRow } from './ui/overlay/ai-steps.ts'
import { chooseTodoSources, openTodoReview } from './ui/overlay/ai-todos.ts'
import { openAiTextPending } from './ui/overlay/ai-text.ts'
import { syncModeOf, syncPhaseOf, type SyncFacts } from './core/sync/sync-phase.ts'
import { syncIndicatorOf } from './core/sync/sync-status.ts'
import { assertAssetSyncSucceeded, assetGapNoticesOf } from './core/sync/asset-gaps.ts'
import { isTargetKind, type TargetIssue, type TargetKind } from './core/sync/target.ts'
import { createAutoSync } from './app/sync/auto-sync.ts'
import { setupMedia } from './app/wiring/media.ts'
import { classifyMediaInput } from './core/infra/media-input.ts'
import { loneMediaLinkOf } from './core/model/types.ts'
import { writeBlockContent, writeBlockSource } from './core/model/model.ts'
import { textRuns } from './core/model/runs.ts'
import { HlcClock } from './core/sync/hlc.ts'
import { applyOps, diff } from './core/kb/diff.ts'
import type { KernelUndo } from './core/kernel/protocol.ts'
import { scopedOps } from './core/kb/scoped.ts'
import { ProposalBook, createProposalKb } from './app/wiring/proposal.ts'
import type { ProposalApplyResult } from './core/ai/proposal.ts'
import { migrateMathBlocks } from './core/migrations/math-body.ts'
import { currentLibraryIdOf, SYNC_SCHEMA_VERSION, type LibraryEntry } from './core/identity/library.ts'
import { walkForest } from './core/model/walk.ts'
import { assetRefsOfForest } from './core/sync/asset-refs.ts'
import { snapshotRootsOfIds, snapshotRootsOfOps } from './core/sync/snapshot-roots.ts'
import type { SyncRootRange } from './core/storage/sync-order.ts'
import { SyncEngine, type SnapshotInfo, type SyncBlockEntry } from './core/sync/engine.ts'
import { pullWithAssets, pushDirty, pushFullPass, type ReadFaceDeps } from './app/sync/read-face.ts'
import type { Hlc } from './core/sync/cells.ts'
import { createIpcBookkeeping, createIpcSealer, createIpcStore, type SyncBridge } from './core/sync/ipc-ports.ts'
import { setupChrome, type SyncChromeFacts } from './app/wiring/chrome.ts'
import { applyAppearancePrefs } from './app/wiring/appearance.ts'
import { setupThemes, type ThemesController } from './app/wiring/themes.ts'
import type { ThemeAppearance } from './core/theme/api.ts'
import {
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
  darkQuery,
  effectiveThemeSelection,
  resolveActiveTheme,
} from './core/infra/theme.ts'
import { setupPages, type TabInfo } from './app/wiring/pages.ts'
import { setupOutlineFilter, type OutlineFilter } from './app/wiring/outline-filter.ts'
import { setupFind, type FindController } from './app/wiring/find.ts'
import { setupDocModeOffer } from './app/wiring/doc-mode.ts'
import { renderCenterTabs as paintCenterTabs } from './ui/chrome/center-tabs.ts'
import { setupTabBar } from './app/wiring/tab-bar.ts'
import { setupSplit } from './app/wiring/split.ts'
import { openDirMenu } from './ui/chrome/dir-pick.ts'
import { setupDiagnostics } from './app/wiring/diagnostics.ts'
import { HANDLERS } from './app/handlers.ts'
// 用户可见文案一律走 t；字典是零依赖叶子，Electron 主进程也 import 同一份
import { t, type MsgId } from './core/infra/msg.ts'
import { buildCopyHtml, tagPayloadFromHtml } from './view/editor/clipboard-flavor.ts'
import { MD_PAYLOAD_MAX_CHARS, type ClipboardTagPayload } from './core/infra/clipboard-payload.ts'
import { propValueIssue } from './app/commands/props.ts'
import { parseMarkdown } from './core/markdown/parse.ts'
import { ensurePageInTx, isDeleted, markdownOutlineOfRoots, plainOutlineOfRoots, readBlockTree, renderMarkdown, DOC_MODE_PROP, applyStyle, type PageMode, type ReadLimits } from './core/index.ts'
import { citeOf, type CiteLocator } from './core/relations/cite.ts'
import { ASSET_PROP, blockTypeOf, isAssetRefValue, assetSourceOf, type AssetRef, type AssetSource } from './core/model/model.ts'
import { ASSET_TYPE, setBlockType } from './core/model/types.ts'
import { joinWorkspace, seedDock, seedJournalMounts, seedSavedSearches, seedWorkspace } from './core/infra/seed.ts'
import { blankWorkspace } from './core/fixtures/states.ts'
import { HELP_LIBRARY_ID } from './core/identity/library.ts'
import { emptyLibraryStart } from './app/boot/empty-library.ts'
import { taskRuleKeyId } from './core/fixtures/task-status-rule.ts'
import { createIdbAssetStore } from './core/storage/asset-idb.ts'
import { createIpcAssetStore } from './core/storage/asset-ipc.ts'
import { collectAllBlocks, deleteAssetsInBatches, scanUnusedAssets, type AssetGcScan } from './core/storage/asset-gc.ts'
import { ensureSeedAssets } from './core/storage/seed-assets.ts'
import {
  assetMetaOf,
  assetViewOf,
  formatBytesOf,
  loadAssetIndex,
  markAssetMissing,
  markAssetsPending,
  primeFetchedAssets,
  settlePendingAssets,
  sourceViewOf,
  useAssetStore,
  onAssetsChange,
} from './view/asset-views.ts'
import { useSourceProbe } from './view/source-status.ts'
import { drawAssetBody } from './view/editor/asset-body.ts'
import { mountCodeBody } from './view/editor/code-body.ts'
import { composeExportSurface, type ExportSurfaceDeps } from './ui/export/surface.ts'
import { ExportImageTooLarge, rasterizeExportSurface } from './ui/export/raster.ts'
import type { ReaderFaceDeps } from './ui/reader/reader-face.ts'
import { blockLabel } from './core/relations/ref.ts'
import { assetKindOf, assetMetaFrom, assetUrl, assetViewUsable, isImageMime, readerKindOf, type AssetMeta } from './core/infra/assets.ts'
import type { LibraryBridge } from './core/storage/ipc-adapter.ts'
import { familyOf } from './core/infra/diag-events.ts'
import type { FtsCommitSource, FtsState } from './core/storage/fts-port.ts'
import { createSearchService, type SearchService, type SearchSnapshot } from './app/search/service.ts'
import { FTS_SOURCES, ftsRowKey, type FtsSource } from './core/search/sources.ts'
import { describeHit, type HitView } from './app/search/hits.ts'
import { recentBlocks } from './app/search/recents.ts'
import { createOcrTextCache } from './app/ocr/text-cache.ts'
import { createOcrStore } from './core/storage/ocr-client.ts'
import { createOcrClient } from './app/ocr/client.ts'
import { createOcrManager, type OcrManager } from './app/ocr/manager.ts'
import { createOcrCommit } from './app/ocr/commit.ts'
import { eligibleOcr } from './core/ocr/gate.ts'
import { OCR_REV } from './core/ocr/rev.generated.ts'
import { assetHashesOf } from './core/search/ocr-source.ts'
import { openOcrPanel } from './ui/overlay/ocr-panel.ts'
import {
  createDeviceStore,
  createLibrarySettingsPort,
  createLocalStorageAdapter,
  createWorkspaceStore,
  DEVICE_KEY,
  normalizePrefs,
  STORAGE_KEY,
  type Prefs,
  type Workspace,
  type WorkspaceStore,
} from './core/infra/workspace.ts'
import type { DeviceState } from './core/storage/device.ts'
import { readingFractionOf, normalizeDocFontSize, normalizeDocLineHeight, normalizeDocParaGap, normalizeLibraryDoc, normalizeUiFontSize } from './core/storage/prefs.ts'
import { normalizeFontFamily } from './core/infra/font-family.ts'
import { libraryStateOf, mergeLibraryState, type LibraryState } from './core/storage/state-subject.ts'
import { cellsOfLibraryState } from './core/sync/state-cells.ts'
import { keepStateConflict, takeStateConflict } from './core/sync/state-conflicts.ts'
import { readRawSync, writeRawSync } from './core/storage/local-storage.ts'
import { WORKSPACE_VERSION } from './core/infra/workspace.ts'
import { createLibraryClient, type LibraryClient, type LibraryReadBridge } from './core/storage/library-client.ts'
import { createMemoryLibraryClient } from './core/storage/memory-client.ts'
import { Workset, worksetClosureIds } from './core/storage/workset.ts'
import { rowsToWorkspace, type RawLibraryRows } from './core/storage/db-rows.ts'
import { indexReadsOf, indexWritesOf, type IndexReads } from './core/storage/index-rows.ts'
import { AliasClaimError } from './core/kb/unsupported.ts'
import { aliasClaimBlockReason, deferAliasGate, deferUnloadedAlias } from './core/kb/alias-gate.ts'
import type { RelationEdge, RelationKind } from './core/relations/relations.ts'
import { loadWorksetBoot, type WorksetBootResult } from './app/boot/workset-boot.ts'
import { loadFeedWindow, pickFeedEntriesWindow, type FeedGeometry } from './app/feed-window.ts'
import { finishDocWindows, pendingOf, readFirstWindows, withAncestors } from './app/boot/doc-windows.ts'
import { rebuildDerivedTables } from './app/boot/derived-rebuild.ts'
import { rebuildAllIndexes } from './app/boot/rebuild-indexes.ts'
import { DERIVED_PATH_VERSION } from './core/identity/library.ts'
import { createDerivedRowStream } from './app/boot/derived-stream.ts'
import { countDerivedByScan } from './app/wiring/derived-count.ts'
import { loadCandidateWindow as loadCandidateWindowOf } from './app/boot/query-load.ts'
import { loadAutomationTargetBlocks, loadAutomationTargets } from './app/boot/automation-targets.ts'
import type { CandidateLoadStep, CandidateWindowRequest, QueryPageHitReply } from './core/storage/library-client.ts'
import { refreshLiveQueryTagActions, refreshLiveQueryViews } from './ui/query/query-view.ts'
import { rebuildFtsStreaming } from './app/boot/fts-rebuild.ts'
import { FTS_TOKENIZER_VERSION } from './core/search/tokenizer.ts'
import type { QueryContext, QueryHit, QueryNode, QuerySpec } from './core/query/query.ts'
import type { LoadedWorkspace } from './core/storage/index.ts'

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

/**
 * **测试面开不开**：dev server 恒开；构建产物只在显式带 `VITE_QUA_TEST=1` 时开。
 *
 * 判据是「这一份构建是给谁用的」，不是「现在能不能调试」：
 *   · 用户手上那份（`pnpm build` / `build:mac`）里不该存在能**清库**的入口 ——
 *     接上真库之后，一条 `dev.workspace/reset` 就是一次数据事故；
 *   · 验收（`check` / `check:dock` / `check:electron` / `shots`）读的是 `window.__qua`
 *     与夹具命令，所以它们跑的那份构建要带 flag。
 */
const DEV_SURFACE = __QUA_DEV_SURFACE__

/** 页名：**只读投影**（中间没有页标题，页名就是那个块的正文） */
const stateMenuBtn = $('state-menu-btn')


/* ------------------------------------------------------------ 状态 */

/** 图标名表：`core` 收判据，数据住 `view`（AI 提案的解析与第二轮候选都走这一份） */
const ICON_CATALOG: IconCatalog = { has: hasIconName, search: searchIconNames }

/**
 * **存储端口**：装配层是它的唯一持有者。
 * 换后端（内核 SQLite／主进程单写者）只换这一行，上层一行不改。
 *
 * 两个宿主两条路：
 *   · Electron：库在**主进程**（`node:sqlite`），字节经 IPC；一个窗口一个库。
 *   · web：单窗口单库，仍是 localStorage（浏览器没有用户可选目录的同等语义）。
 * 判据是 `window.qua` 在不在（preload 暴露的库面），**不是** `userAgent`——
 * 后者会被插件/代理改写，而 preload 面是壳给的事实。
 */
type KernelWindow = {
  kb?: { kernel?: { attach?: () => Promise<KernelLinkLike> } }
  qua?: LibraryBridge
}
const kernelWindow = window as unknown as KernelWindow
const lanConfig = typeof kernelWindow.kb?.kernel?.attach === 'function' ? null : await probeLanConfig()
const kernelLink: KernelLinkLike | null =
  typeof kernelWindow.kb?.kernel?.attach === 'function'
    ? await Promise.race([
        kernelWindow.kb.kernel.attach().catch(() => null),
        new Promise<null>((resolve) => {
          setTimeout(() => resolve(null), 8000)
        }),
      ])
    : lanConfig
      ? createLanKernelLink(lanConfig.libraryId)
      : null
const kernelClient: KernelClient | null = kernelLink ? createKernelClient(kernelLink) : null
const DESKTOP_LIBRARY = kernelClient !== null
const QUA_BRIDGE: LibraryBridge | null =
  typeof window !== 'undefined' && typeof kernelWindow.qua === 'object' ? kernelWindow.qua : null
const shellBridge: Partial<LibraryBridge> = QUA_BRIDGE ? { ...QUA_BRIDGE } : {}
delete shellBridge.save
delete shellBridge.saveReviewed
const remoteBridge: Partial<LibraryBridge> = lanConfig ? createLanBridge(lanConfig.libraryId) : {}
const LIBRARY_BRIDGE: LibraryBridge | null =
  QUA_BRIDGE || kernelClient
    ? ({ ...shellBridge, ...(kernelClient?.bridge ?? {}), ...remoteBridge } as unknown as LibraryBridge)
    : null

/**
 * 外部来源探测口：桌面壳才有（web 没有可下探的本机根）。挂上之后，画身体的
 * `ensureSourceProbe` 才会把可见项排进批量请求；不挂则外部引用停在 `unknown`
 * 的类型占位，而不是假装在线。
 */
useSourceProbe(
  LIBRARY_BRIDGE?.externalProbe
    ? (refs) => LIBRARY_BRIDGE!.externalProbe!(refs)
    : null,
)

/**
 * 当前库的逻辑 id（跨库链接的地址段）。权威在主进程与桶 meta，渲染层只读这一格；
 * web 单库没有库面 ⇒ 没有身份，导出串与复制命令都宁可给实话，不假造一个地址。
 */
async function currentLogicalLibraryId(): Promise<string | undefined> {
  const raw = await LIBRARY_BRIDGE?.libraryLogicalId?.().catch(() => null)
  if (
    raw !== null &&
    typeof raw === 'object' &&
    'status' in raw &&
    raw.status === 'ok' &&
    'logicalId' in raw &&
    typeof raw.logicalId === 'string'
  ) {
    return raw.logicalId
  }
  return undefined
}

/**
 * 渲染层的错误也进同一本记录器：主进程看不见 `window.onerror`，
 * 而用户说的「点了没反应」绝大多数发生在这里。只送错误族，不送 message。
 */
if (LIBRARY_BRIDGE?.diagError) {
  const diagBridge = LIBRARY_BRIDGE
  window.addEventListener('error', (ev) => {
    diagBridge.diagError!('renderer-error', familyOf((ev as ErrorEvent).error))
  })
  window.addEventListener('unhandledrejection', (ev) => {
    diagBridge.diagError!('renderer-rejection', familyOf((ev as PromiseRejectionEvent).reason))
  })
}

/**
 * **网页顶栏就是窗口标题栏**：系统那条已隐藏，但原生窗口控件还浮在内容上。
 * 平台由壳同步给出（不是 UA 猜的）：macOS 的红黄绿在左上 ⇒ 顶栏左侧让位；
 * 其它平台的窗口控制在右上 ⇒ 右侧让位。浏览器宿主没有 `qua` ⇒ 两侧都不让。
 */
if (LIBRARY_BRIDGE?.platform) document.body.dataset.platform = LIBRARY_BRIDGE.platform

/**
 * **搜索运行时**在读完库之后才能建（索引状态是库的一部分）；存储门面用 getter
 * 现取它 —— 这样「建 store」与「建搜索」的先后不会变成一条隐式依赖。
 */
let search: SearchService | undefined

/** 存储门面看到的**索引计划**：索引实例还没建好时返回 null（内容照常落盘） */
const ftsSource: FtsCommitSource = {
  plan: (w, ops) => (search ? search.indexer.plan(w, ops) : Promise.resolve(null)),
  onError: () => search?.indexer.onError(),
  /**
   * 整份替换（种子／换库）落盘成功之后**才开始重建**：
   * 索引必须对着已经写进库的那份内容建，否则随后到达的 replace 会把刚建好的表清掉。
   */
  onReplace: () => {
    search?.indexer.onReplace()
    search?.start()
  },
}

const store = kernelClient
  ? null
  : createWorkspaceStore(
      createLocalStorageAdapter(STORAGE_KEY),
      ftsSource,
      {
        // web 单库：派生关系行与位置行的读面都在内存实现（没有独立内核库）
        relationWrites: (ops, staged) => workset?.relationWritesFor(ops, staged) ?? [],
        indexWrites: async (ops) =>
          indexReads ? indexWritesOf(blocks.index, ops, indexReads) : { writes: [], plans: [], incomplete: false },
      },
    )
/**
 * **设备状态**（偏好）走它自己的键与端口实例：库作废不连累它。
 * 两个端口各自持有一份写队列 —— 它们的字节落在两个键上，没有共同的写入顺序。
 *
 * 归属判据：**引用块 id 或指涉某个库布局的状态跟着库走；纯外观与设备能力留设备。**
 * 桌面宿主有库面 ⇒ 折叠表／dock／露面视图／日记栏由设备 store 顺手写进**库的 settings 表**，
 * 两个库各自一份、互不指涉；web 宿主没有库面（单库演示），全部暂住设备键，行为不变。
 */
const librarySettings = LIBRARY_BRIDGE?.getSetting ? createLibrarySettingsPort(LIBRARY_BRIDGE) : undefined
const deviceStore = createDeviceStore(createLocalStorageAdapter(DEVICE_KEY), librarySettings)

/**
 * **资产库**：字节的唯一去处。与内容存储同一条分叉判据（`window.qua` 在不在）：
 *   · Electron：字节住在**库目录的 `assets/`**（主进程写，经 IPC）⇒ 拷库目录＝图一起走；
 *              地址是 `qua-asset://<hash>`，由壳的协议处理器映射到那份文件；
 *   · web：IndexedDB（浏览器没有「用户可选的库目录」这个语义），地址由实现自己管。
 *
 * 为什么在**读库之前**就建好：行内资产是正文的一部分，渲染第一帧就要知道
 * 「这份 hash 在不在、多大」—— 索引必须赶在首次渲染之前拿到。
 * ⚠️ 资产库打不开不是启动失败：整个库标成 `unavailable`，应用照常开，
 *    已有图显示「资产库不可用」而不是一片空白（见 `view/asset-views.ts`）。
 */
const assetStore = LIBRARY_BRIDGE
  ? createIpcAssetStore(
      LIBRARY_BRIDGE,
      lanConfig ? (hash) => `/l/${encodeURIComponent(lanConfig.libraryId)}/asset/${hash}` : undefined,
    )
  : createIdbAssetStore()
useAssetStore(assetStore)

/**
 * 读设备偏好同样要 `await`（同一个契约）。它**永远成功**：读不到就用默认值——
 * 偏好不是内容，不该因为一格坏了就打不开 app。
 * 挪到装载之前：工作集装载的闭包要带上槽快捷卡指到的块（设备状态里那几个 id）。
 */
const device = await deviceStore.load()
// 日记日期写法是模块级投影状态（与界面语言同一类）：首帧之前定档，渲染路径不必拿偏好
setJournalDateFormat(device.prefs.journalDateFormat)
setCalendarDisplayPrefs(device.prefs.calendar)

/**
 * **两条装载路，一份模型**：
 *   · 桌面库**有内容** ⇒ 工作集装载（`catalog` ＋ `doc(今日窗口|active)` ＋ 引用闭包）——
 *     启动只读 Doc＋catalog，读数在会话的 `reads` 里逐面记账；
 *   · 其余（web 单库、还没有内容的库、库读不了）⇒ 字节装载路（web 是注册过的非对称）。
 *
 * store/kb 先于装载建好：它们只依赖一个空森林；装载路把块装进去之后，`ws` 再指到
 * **同一个数组**上（`BlockStore.blocks` 与 `ws.blocks` 共用一份，`syncSections` 靠这个）。
 */
let ws: Workspace = { version: WORKSPACE_VERSION, blocks: [], activeId: '', savedAt: 0 }
const blocks = new BlockStore(ws.blocks)
const kb = new MemoryKb(blocks)
/**
 * `{asset}` 查询谓词的读面：资产表不在块森林里，core 不知道 mime——
 * 这里把「hash → 身体能力」接进查询求值（唯一真相仍是资产索引；不落块）。
 *
 * 没有就绪的行 ⇒ `null`（不知道）：查询不命中，不把「字节还没到」说成「不是书」。
 * 代价：资产索引未就绪时的 `{asset}` 条件是空的（与书卡同一份依赖）。
 */
const assetKindOfFor = (hash: string) => {
  const view = assetViewOf(hash)
  return view.state === 'ready' ? assetKindOf(view.mime) : null
}
kb.setAssetKindOf(assetKindOfFor)
let afterKernelOps: ((ops: readonly Op[], changed: readonly string[]) => void) | null = null
const deviceUndoSteps = new Map<string, { undo(): void; redo(): void }>()
let remoteUndoSeq = 0
let remoteDeviceSeq = 0
let derivedReady = false
let kernelTxDone: () => Promise<void> = () => Promise.resolve()

function applyOpsToView(ops: readonly Op[]): void {
  if (ops.length === 0) return
  const lookup = blocks.undoLookup()
  const created: string[] = []
  for (const op of ops) {
    if (op.e === 'block' && op.op === 'upsert' && op.value.parent !== undefined && !lookup.get(op.id)) created.push(op.id)
  }
  applyOps(blocks.blocks, ops, lookup)
  blocks.apply(ops)
  if (created.length > 0) blocks.markCreated(created)
  const changed = [...new Set(ops.map((op) => (op.e === 'block' ? op.id : op.block)))]
  afterKernelOps?.(ops, changed)
}

if (kernelClient) {
  setRemoteUndoBackend({
    begin: () => `u-${Date.now().toString(36)}-${++remoteUndoSeq}`,
    finish: (action, kind, _sel, opts) => {
      // 收口时刻取按键那一拍，不取排队落地那一拍：合并窗口量的是「用户停了多久」
      const at = Date.now()
      void kernelTxDone()
        .then(() => kernelClient.actionFinish(action, kind, at, opts.standalone === true))
        .catch((e) => console.warn('[kernel] action finish failed', e))
    },
    abort: (action) => {
      void kernelTxDone()
        .then(() => kernelClient.actionAbort(action))
        .catch((e) => console.warn('[kernel] action abort failed', e))
    },
    step: (dir, sel, done) => {
      const editor = ed
      const req = kernelTxDone().then(() => (dir === 'undo' ? kernelClient.undo(sel) : kernelClient.redo(sel)))
      void req
        .then((res) => {
          if (res.deviceToken) {
            const step = deviceUndoSteps.get(res.deviceToken)
            if (step) {
              if (dir === 'undo') step.undo()
              else step.redo()
            }
            done({ ...(res.sel !== undefined ? { sel: res.sel } : {}), ...(res.kind ? { kind: res.kind } : {}), deviceToken: res.deviceToken })
            return
          }
          withHistoryMotion(editor, dir, res.ops, () => {
            if (res.ops.length > 0) applyOpsToView(res.ops)
            done({ ...(res.sel !== undefined ? { sel: res.sel } : {}), ...(res.kind ? { kind: res.kind } : {}) })
          })
        })
        .catch((e) => console.warn('[kernel] undo/redo failed', e))
    },
  })
  kernelClient.onEvent((ev) => {
    if (ev.event === 'change') {
      applyOpsToView(ev.body.ops)
      return
    }
    if (ev.event === 'automation-ai-hit') {
      queueAiRecipeHit({ ruleId: ev.body.ruleId, recipeId: ev.body.recipeId, targetIds: [...ev.body.targetIds] })
      return
    }
    if (ev.event === 'invalidate') {
      if (ev.body.topics.includes('assets')) {
        void loadAssetIndex()
      }
      if (ev.body.topics.includes('search')) {
        void search?.start()
      }
      if (ev.body.topics.includes('derived')) {
        derivedReady = true
        refreshRefBadges()
      }
    }
  })
}
const aiRecipeHitQueue: { ruleId: string; recipeId: string; targetIds: string[] }[] = []
let aiRecipeHitTimer: number | null = null
/**
 * **事件引擎接进写路径**（tx 出口第四口）：数据变了就跑的那一半。
 * 引擎自兜每条规则的错（预检＋捕获），用户的写永远不会被规则失败回滚；
 * 规则失败 v1 落 console（「最近运行」记录另立项）。
 */
const automationEngine = createAutomationEngine({
  kb,
  lookup: kb,
  onError: ({ ruleId, targetId, error }) => {
    console.warn(`[automation] rule ${ruleId} on ${targetId} failed:`, error)
  },
  onAiRecipeHit: (hit) => queueAiRecipeHit(hit),
})
if (!kernelClient) kb.setReactor((ctx) => automationEngine.react(ctx))
/**
 * **库读端口的窄面**：只把工作集读面（doc/blocks/catalog）交出去——
 * `LibraryBridge` 的 `doc` 是可选格（测试可以造瘦桥），工作集装载只认**三个都在**的桥。
 * 方法经桥转调（保住 `this` 绑定），装配层不直接持有 IPC 函数。
 */
/**
 * **库读端口的窄面**：把桥上的读方法交给 `LibraryClient`。
 *
 * ⚠️ 用**整体转发**而不是逐格条件挑：新读面（identity/candidates/tree/dependents/…）
 * 加进 `LibraryReadBridge` 时，这里漏挑一格 ＝ 该读面静默返回「bridge has no … read」，
 * boot 会把它当装载失败退到只读演示——真机踩过（首帧只读 demo 就是它）。
 * 整体展开不改方法引用（preload 是箭头函数，不依赖 this）；
 * `doc`/`catalog` 在场由上面的守卫保证（cast 的是运行时事实）。
 *
 * web 单库（没有桥）这里先落 `null`：它的内存实现在字节装载完成、整份模型就位之后
 * 才建（`memory-client.ts` 现场编码要读活森林）。
 */
let libraryClient: LibraryClient | null =
  LIBRARY_BRIDGE && LIBRARY_BRIDGE.doc && LIBRARY_BRIDGE.catalog
    ? createLibraryClient({ ...LIBRARY_BRIDGE } as LibraryReadBridge)
    : null
/**
 * **派生位置行的读面**（结构写的中点要夹在库里的存量段之间）。
 *
 * 只有「库里有派生表」的宿主才拿得到（web 单库没有）；缺一条就整体不接，
 * 增量维护整条钩子随之不接线——半套读面会把位置行的哪一半变成另一种答案。
 */
let indexReads: IndexReads | null = libraryClient ? indexReadsOf(libraryClient) : null
let workset: Workset | null = null
/** 工作集装载的结果（`null` ＝ 这次启动没走工作集路） */
let worksetBoot: Extract<WorksetBootResult, { status: 'ok' }> | null = null
/**
 * **这台设备的 id**（HLC 的 tie-break 用它）。
 *
 * 来自 `libraryInfo()`（`app.json` 的注册表，库外）——它跟随机器而不跟随库：
 * 库可以拷给别人，机器不会。装载时读一次，之后用缓存。
 */
let syncDeviceId = 'unknown-device'
let desktopLibraryId = ''
/**
 * **这个库正在等一份快照恢复**（fork 出来的副本）。
 *
 * 判据来自主进程的库信息：恢复完成前不 seed 演示内容（见下面 seed 分支）。
 */
let restoreAtBoot = false

/** 装机 device id 只作兜底：写入者 id 用库级的（见 writerId） */

let boot: LoadedWorkspace
{
  const info =
    libraryClient && LIBRARY_BRIDGE
      ? ((await LIBRARY_BRIDGE.libraryInfo().catch(() => null)) as
          | { status?: string; id?: string; hasContent?: boolean; deviceId?: string; restorePending?: string | null }
          | null)
      : null
  /**
   * **恢复中的库不 seed 演示内容**：fork 出来的副本在快照应用之前是空库，
   * 但它的未来内容是那份快照，不是欢迎页。seed 会先落成 genesis，快照再合并进来 ⇒
   * 演示内容留在副本里，下一次同步还会把它推回同一个桶。
   * 空工作区照常走下面的「物化今天」——那是可写的落点，不是演示数据。
   */
  restoreAtBoot = typeof info?.restorePending === 'string' && info.restorePending !== ''
  desktopLibraryId = info?.id ?? ''
  /**
   * **设备 id 从库信息里取**（HLC 的 tie-break 要用它）。
   *
   * 它跟随机器而不跟随库：库可以拷给别人，机器不会。取不到就留占位——
   * 那会让两台设备的 HLC 可能撞 tie-break，但只影响「同一毫秒同计数」的极端情况。
   */
  if (typeof info?.deviceId === 'string' && info.deviceId !== '') {
    syncDeviceId = info.deviceId
  }
  if (info?.status === 'ok' && info.hasContent === true && libraryClient) {
    const ws0 = new Workset(blocks)
    workset = ws0
    const r = await loadWorksetBoot({
      client: libraryClient,
      workset: ws0,
      viewport: { height: window.innerHeight, width: Math.max(360, Math.round(window.innerWidth * 0.6)) },
      folded: device.folded,
      bodyFolded: device.bodyFolded,
    })
    if (r.status === 'ok') {
      ws = { version: WORKSPACE_VERSION, blocks: blocks.blocks, activeId: r.catalog.meta.activeId, savedAt: r.catalog.meta.savedAt }
      worksetBoot = r
      boot = { status: 'ok', ws }
    } else if (r.status === 'no-library') {
      boot = { status: 'storage-error', error: new Error('workset boot: no library for this window') }
    } else {
      // 装载失败停在发生的那一层：宁可只读＋一句原因，也不静默回退全库装载
      console.error('[boot] workset load failed:', r.error)
      boot = { status: 'storage-error', error: new Error(`workset boot failed: ${r.error}`) }
    }
  } else if (info?.status === 'ok' && info.hasContent === false) {
    // 有库面但还没有内容（新库）：走 seed（整份 genesis），下次启动就是工作集装载
    boot = { status: 'empty' }
  } else if (info && info.status !== 'ok') {
    boot = { status: 'storage-error', error: new Error(`library: ${info.status}`) }
  } else if (LIBRARY_BRIDGE) {
    // 有库面但库信息读不到 ⇒ 只读。**不退回字节装载**：桌面没有「读整库」的路，
    // 「信息读不到」兜底成一次全量装载，正是这套架构要消灭的形状。
    boot = { status: 'storage-error', error: new Error('library info unavailable') }
  } else {
    // 没有库面（web 单库）：字节装载路（小数据全量进内存，注册过的非对称）
    boot = store ? await store.load() : { status: 'storage-error', error: new Error('web store unavailable') }
  }
}
if (worksetBoot) kb.setCatalog(worksetBoot.catalog)
/**
 * **派生表可不可信**（引用角标的全库计数闸）：catalog meta 的 derivedState；
 * 后台重建跑完置 ready 时由闭包翻真。false ⇒ 角标退回工作集口径（部分装载下是子集）。
 *
 * **版本也要对得上**：状态只说明两张表铺过，不说明 `path` 还按现行段编码排。
 * 存量库的状态是 `ready`、路径却是坏的（顶层根同段）——那种表在重建完成前
 * 一件都不能信，所以「状态 ready ＋ 版本一致」才算可信。
 */
derivedReady =
  worksetBoot?.catalog.meta.derivedState === 'ready' &&
  worksetBoot.catalog.meta.derivedPathVersion === DERIVED_PATH_VERSION
if (kernelClient && worksetBoot && !derivedReady) {
  const r = (await kernelClient.call('derivedStatus')) as { status?: unknown; ready?: unknown } | null
  if (r?.ready === true) derivedReady = true
}
/** 手动重建与启动重建共用同一张表；同一时刻只跑一次，避免两批前缀改写互相踩。 */
let indexRebuildBusy = false
let indexBackfillTimer: number | null = null
/** 无引用资产清理（扫描/删除）同一时刻只跑一次 */
let assetGcBusy = false

/**
 * 引用角标的全库批查**只装一次**：正文、窗口、挂载区、查询视图的编辑器共用它。
 * 早先它是正文编辑器的私有选项 ⇒ 同一块正文报派生表全数、窗口报工作集子集。
 * 这里的闭包读活引用（换库/重建后照旧拿到当前 client 与 ready 状态）。
 */
setRefBadgeSource(async (ids) => {
  if (!libraryClient || !derivedReady) return null
  const r = await libraryClient.relations(ids)
  if (r.status !== 'ok') throw new Error(r.status === 'error' ? r.error : r.status)
  if (!r.value.ready) return null
  const map = new Map<string, RelationEdge[]>()
  for (const row of r.value.rows) {
    const list = map.get(row.to_id) ?? []
    list.push({
      from: row.from_id,
      to: row.to_id,
      kind: row.kind as RelationKind,
      ...(row.count !== null && row.count !== undefined ? { count: row.count } : {}),
    })
    map.set(row.to_id, list)
  }
  return map
})

/**
 * **派生表的后台重建**（启动后错峰）：表还是 `pending`（迁移来的库没跑过全量），
 * 或 `path` 的编码版本过期（存量库的顶层段曾撞车），就按顶层根逐批重建，
 * 跑完置 ready ＋ 版本——反链/角标这些全库计数消费者等的就是它。
 * **FTS 回填**接在同一个错峰槽里：工作集模式的启动不读全库，新库/分词器升版的库
 * 索引永远停在 pending（⌘K 显式空），按根逐批补建才有 ready 的那天。
 * 两者都逐根一个小事务，与用户输入在同一队列里交错；派生重建先跑完再回填 FTS，
 * 不让两个逐根读者并发抢同一个库。
 */
if (worksetBoot && LIBRARY_BRIDGE && !kernelClient && store) {
  const needDerived =
    worksetBoot.catalog.meta.derivedState !== 'ready' ||
    worksetBoot.catalog.meta.derivedPathVersion !== DERIVED_PATH_VERSION
  const needFts =
    worksetBoot.catalog.meta.ftsState !== 'ready' ||
    worksetBoot.catalog.meta.ftsTokenizer !== FTS_TOKENIZER_VERSION
  if (!IS_CAPTURE && (needDerived || needFts)) {
    indexBackfillTimer = window.setTimeout(() => {
      indexBackfillTimer = null
      if (indexRebuildBusy) return
      const client = libraryClient
      const bridge = LIBRARY_BRIDGE
      if (!client || !bridge) return
      const swapAt = blocks.swapCount
      const sameLibrary = (): boolean => libraryClient === client && LIBRARY_BRIDGE === bridge && blocks.swapCount === swapAt
      indexRebuildBusy = true
      void (async () => {
        if (needDerived) {
          const r = await rebuildDerivedTables({
            client,
            store,
            revision: () => blocks.revision,
            shouldCancel: () => !sameLibrary(),
          })
          if (!sameLibrary()) return
          if (r.ok) {
            derivedReady = true
            // 派生表刚可用：清旧口径并让所有活编辑器当场重查，别等下一次渲染
            refreshRefBadges()
          }
          console.info(`[derived] rebuild ${r.ok ? 'done' : 'incomplete'}: ${r.done}/${r.total} roots, failed=${r.failed}`)
        }
        if (needFts && sameLibrary()) {
          // setTimeout 里才跑：那时 search 已装配完（赋值在本块之后、模块顶层之内）
          const r = await rebuildFtsStreaming({ client, store, indexer: search!.indexer, shouldCancel: () => !sameLibrary() })
          console.info(`[fts] backfill ${r.ok ? 'done' : 'incomplete'}: ${r.done}/${r.total} roots, failed=${r.failed}`)
        }
      })()
        .catch((e) => console.warn('[boot] backfill failed:', e))
        .finally(() => {
          indexRebuildBusy = false
        })
    }, 3000)
  }
}

/**
 * 读盘结果分型：
 *   · `empty` / `expired` ⇒ 允许 seed 并落盘；
 *   · `too-new` / `corrupt` / `storage-error` ⇒ **只读演示态**，绝不覆盖原数据。
 *
 * ⚠️ 旧实现是 `loadWorkspace() ?? seedWorkspace()` 后立刻 save：读失败一次就把用户库覆盖了。
 *
 * 为什么收成一个对象：只读态不是启动时的一锤子事实 —— 用户在调试菜单里
 * 「备份并重建本地库」之后，它必须**当场翻回可写**（否则重建只改了内存，刷新又回到损坏态）。
 * 对象由装配层与持久化层**共持一份**，不存在「两边各记一个 boolean」的第二种答案。
 */
const bootState = {
  readOnly: boot.status === 'too-new' || boot.status === 'corrupt' || boot.status === 'storage-error',
  notice: null as string | null,
}
/** 种子造规则那一刻交出的 id；装配层等落盘端口就位后走同一条写路径配库态 ⌘↵ */
let seededTaskRuleId: string | undefined
const libraryStart = restoreAtBoot ? 'sync'
  : boot.status === 'ok' ? 'loaded'
  : boot.status === 'empty' && QUA_BRIDGE && LIBRARY_BRIDGE && desktopLibraryId
    ? await emptyLibraryStart(desktopLibraryId, LIBRARY_BRIDGE)
    : 'example'
if (!worksetBoot) {
  const template = libraryStart === 'example' ? seedWorkspace : blankWorkspace
  ws = boot.status === 'ok' ? boot.ws : libraryStart === 'sync' ? { ...ws, blocks: [] } : template((id) => { seededTaskRuleId = id })
  // 整库路：这份模型就是库本身（换库语义清掉可能残留的工作集状态）
  blocks.reset(ws.blocks)
  // web 单库的读面：内存全量实现（代价登记见 `memory-client.ts`）。
  // 模型已就位才建——现场编码读的是活森林；消费面只认契约，web 与桌面同一批代码。
  libraryClient = createMemoryLibraryClient({ ws: () => ws, store: blocks })
}
/**
 * **名字归属的按名点查**（创建路径的防重判据）：启动不再读全量地址表，问一个名字查一行。
 * 两个宿主同一个契约——桌面走库的具名读，web 单库的内存读面覆盖整片森林。
 * 没有库面 ⇒ 不装解析器：归属永远 `unchecked`（也就没有任何创建路径能落笔）。
 */
if (libraryClient) {
  const client = libraryClient
  blocks.setAliasResolver(async (norms) => {
    const r = await client.aliasTargets?.(norms)
    if (!r || r.status !== 'ok') throw new Error(`alias-targets: ${r ? (r.status === 'error' ? r.error : r.status) : 'unavailable'}`)
    const out = new Map<string, string>()
    for (const row of r.value) if (!out.has(row.norm)) out.set(row.norm, row.block)
    return out
  })
}
/**
 * 按 id 补装载也走共享 store：所有编辑器（正文／窗口／挂载区／查询视图）共用，
 * 不再是正文编辑器的私有选项。`ensureDocsLoaded` 是函数声明，这里拿引用即可。
 */
blocks.setDocLoader(ensureDocsLoaded)
/**
 * 单块轻装：只读块自己的行（`client.blocks`）装进工作集，children 留未知（要打开时再补子树）。
 * 给「只需要块本身」的动作（补露面／改指向／触发词落点）用——走 `ensureDocsLoaded`
 * 要读整棵子树首窗（≤2000 行），等待全花在用不上的行上。与启动闭包预取同一条装载口。
 */
{
  const pendingBare = new Map<string, Promise<void>>()
  blocks.setBareLoader((ids, then) => {
    const missing = ids.filter((id) => !blocks.isLoaded(id))
    if (missing.length === 0 || !libraryClient || !workset) {
      then()
      return
    }
    const key = [...missing].sort().join(',')
    const inflight = pendingBare.get(key)
    if (inflight) {
      void inflight.then(then)
      return
    }
    const run = (async () => {
      const r = await libraryClient.blocks(missing)
      if (r.status === 'ok') {
        workset!.loadBlocks(r.value)
        workset!.markChildrenUnknown(blockRowIds(r.value))
      } else console.warn('[bare-load] failed:', r.status === 'error' ? r.error : r.status)
    })().finally(() => pendingBare.delete(key))
    pendingBare.set(key, run)
    void run.then(then)
  })
}

// 内容和布局分开落盘。已有布局的空库仍要保留用户上次的槽开关。
if (libraryStart === 'personal') device.prefs.dock.right.open = false
if (libraryStart === 'example' && !bootState.readOnly) {
  device.prefs.journalMounts = seedJournalMounts()
  device.prefs.dock = { ...seedDock(), topbar: device.prefs.dock.topbar }
  device.prefs.savedSearches = seedSavedSearches()
}

/**
 * **搜索运行时**：桌面库才可能走 FTS；web 没有 SQLite，构造时 `bridge.search` 缺失
 * ⇒ 查询自动走森林扫描（同一套词项，标记为降级）。
 *
 * **索引快照**：工作集路的映射**按块查**，这里只带状态/分词器版本/水位——
 * 状态不是 ready ⇒ 查询面显式降级（不扫描工作集），重建被服务挡住。
 * web 没有快照（映射就是内存森林本身），走森林扫描。
 */
const searchSnapshot: SearchSnapshot | undefined = worksetBoot
  ? {
      map: new Map(),
      state: worksetBoot.catalog.meta.ftsState === 'ready' ? 'ready' : 'pending',
      rowidSeq: worksetBoot.catalog.meta.ftsRowidSeq,
      tokenizer: worksetBoot.catalog.meta.ftsTokenizer,
    }
  : undefined

/**
 * **OCR 的两样装配**（派生来源：不进块投影、不进资产索引）：
 *   · 缓存：索引重铺、命中解释、面板共用一份；
 *   · 窄读面：缺口游标／单 hash 状态／批量文本／引用方反查（桌面才有，web 全退化）。
 */
const ocrTextCache = createOcrTextCache()
const ocrStore = createOcrStore(LIBRARY_BRIDGE)
const ocrActivity = new Set<() => void>()
const ocrTestPending = new Set<string>()
const notifyOcrActivity = (): void => {
  for (const fn of [...ocrActivity]) fn()
}

/** 命中块按 id 连祖先链装进工作集（⌘K 的结果呈现要块对象）；OCR 提交也复用它 */
const loadBlocksById = async (ids: readonly string[]): Promise<void> => {
  if (!libraryClient || !workset || ids.length === 0) return
  const loadedBefore = new Set(ids.filter((id) => blocks.isLoaded(id)))
  const r = await libraryClient.tree(ids, false)
  if (r.status === 'ok') {
    workset.loadBlocks(r.value, true)
    // 只给「这次才装进来的」块涂未知：已经在内存里的可能已读过子树，别让它白补读
    workset.markChildrenUnknown(blockRowIds(r.value).filter((id) => !loadedBefore.has(id)))
  } else console.warn('[search] hit load failed:', r.status === 'error' ? r.error : r.status)
}

search = createSearchService({
  bridge: LIBRARY_BRIDGE,
  forest: () => ws.blocks,
  snapshot: searchSnapshot,
  ...(kernelClient
    ? {
        remote: {
          status: async (): Promise<FtsState> => {
            const r = (await kernelClient.call('ftsStatus')) as { status?: FtsState } | null
            return r?.status ?? 'pending'
          },
          rebuild: async () => {
            await kernelClient.callLong('ftsRebuild', [], 120_000)
          },
        },
      }
    : {}),
  identityBlocks: () => [...kb.pages(), ...kb.tags()],
  isPartial: () => blocks.partial,
  loadBlocks: loadBlocksById,
  // 依赖方走全库（改名/清除的低频路径）：未装载依赖块的 FTS 行也住着旧名字
  dependentsOf: async (id) => {
    if (!libraryClient) return { content: [], tag: [], prop: [] }
    const r = await libraryClient.dependents(id)
    if (r.status !== 'ok') throw new Error(r.status === 'error' ? r.error : r.status)
    return r.value
  },
  // 增量索引的现有 rowid 按块查（不再把整张映射搬进内存）
  ftsMapOf: async (ids) => {
    if (!libraryClient) return new Map()
    const r = await libraryClient.ftsMap(ids)
    if (r.status !== 'ok') throw new Error(r.status === 'error' ? r.error : r.status)
    const out = new Map<string, number>()
    for (const row of r.value) {
      if (typeof row.source !== 'string' || !(FTS_SOURCES as readonly string[]).includes(row.source)) continue
      out.set(ftsRowKey(row.block_id, row.source as FtsSource), Number(row.fts_rowid))
    }
    return out
  },
  /** 索引重铺与命中解释共用同一份 OCR 文本缓存 */
  ocrTextOf: (hash) => ocrTextCache.get(hash),
  loadOcrTexts: async (hashes) => {
    ocrTextCache.merge(await ocrStore.texts(hashes), hashes)
  },
  /**
   * 命中批次的一次性预取：`describeHit` 是同步的，逐条回查资产库就是 N 次往返。
   * 这里按命中块的三源引用把 hash 收齐、批读一次（与索引侧读的是同一份文本）。
   */
  prepareHitsOcr: async (ids) => {
    const hashes = new Set<string>()
    for (const id of ids) {
      const b = kb.get(id)
      if (!b) continue
      for (const hash of assetHashesOf(b, (x) => kb.get(x))) hashes.add(hash)
    }
    if (hashes.size === 0) return
    const list = [...hashes]
    ocrTextCache.merge(await ocrStore.texts(list), list)
  },
})

/**
 * **OCR 调度器**（桌面库才建）：交互道（入库/同步落地）＋ 后台缺格游标。
 * 提交时把资产行标记与这批 FTS 行放进同一次 save（同事务）。
 */
const ocrCommit = createOcrCommit({
  ...(kernelClient ? { kernel: kernelClient } : {}),
  save: LIBRARY_BRIDGE?.save
    ? (writes, opts) => LIBRARY_BRIDGE!.save(writes, opts as Parameters<LibraryBridge['save']>[1])
    : null,
  refBlocks: (hashes) => ocrStore.refBlocks(hashes),
  texts: (hashes) => ocrStore.texts(hashes),
  loadBlocks: loadBlocksById,
  find: (id) => kb.get(id),
  plan: async (ids) => (search ? search.indexer.planOcrTexts(ws, ids) : null),
  cache: ocrTextCache,
})
const ocrManager: OcrManager | null = !IS_CAPTURE && (LIBRARY_BRIDGE?.save || kernelClient)
  ? createOcrManager({
      port: createOcrClient(),
      store: ocrStore,
      rev: OCR_REV,
      urlOf: assetUrl,
      cache: ocrTextCache,
      commit: ocrCommit,
      onProgress: () => notifyOcrActivity(),
    })
  : null

/**
 * **同步落地的到达事件**（两条之一；另一条在 `putAssetBlob`）：只对图片、只对合格的
 * 字节调 `ensure`——准入判据是 `eligibleOcr`（与缺口游标的 SQL 同源）。
 * 不能靠开库扫描兜这条：新设备的图全在扫描之后落行（启动同步晚于 session 建立）。
 */
const ensureOcrForMetas = (metas: readonly AssetMeta[]): void => {
  if (!ocrManager) return
  for (const meta of metas) {
    if (!eligibleOcr({ mime: meta.mime, size: meta.size, ...(meta.w !== undefined ? { w: meta.w } : {}), ...(meta.h !== undefined ? { h: meta.h } : {}) })) continue
    ocrManager.ensure(meta.hash)
  }
}

/**
 * **「识别文字」面板的装配落点**（命令 handler 不碰 DOM）。
 *
 * 打开即用：缓存里没有就先算一次（交互道，等结果；长图可能几秒，面板随后出现）。
 * 失败走既有 toast——不打开空面板冒充「没有文字」（那是两种不同的状态）。
 * 「重新识别」= `force`：绕过持久态与负缓存，已完成也重算。
 */
/** 图片工具条的“图内文字”：缓存里已有非空文本 ⇒ 直接复制；否则交给 `showOcrPanel` 识别。 */
const copyOcrText = (blockId: string): boolean => {
  const b = kb.get(blockId)
  if (!b) return false
  const hash = assetHashesOf(b, (id) => kb.get(id))[0]
  if (!hash) return false
  const text = ocrTextCache.get(hash)
  if (text === undefined || text.trim() === '') return false
  app.copy(text, t('ui.ocr.copied'))
  return true
}

const showOcrPanel = (blockId: string, force = false): void => {
  if (!ocrManager) {
    app.toast(t('ui.ocr.unavailable'), 'warn')
    return
  }
  const b = kb.get(blockId)
  if (!b) return
  const hash = assetHashesOf(b, (id) => kb.get(id))[0]
  if (!hash) {
    app.toast(t('ui.ocr.unavailable'), 'warn')
    return
  }
  const label = blockLabel(b, (id) => kb.get(id))
  void (async () => {
    try {
      let text = ocrTextCache.get(hash)
      if (force || text === undefined) {
        await ocrManager.recognizeNow(hash, { force })
        text = ocrTextCache.get(hash)
      }
      openOcrPanel({
        label,
        text: text ?? '',
        hash,
        onRetry: () => showOcrPanel(blockId, true),
        registerEscape: (close) => layers.captureEscape(close),
      })
    } catch (e) {
      console.warn(`[ocr] panel failed: ${e instanceof Error ? e.message : String(e)}`)
      app.toast(t('ui.ocr.failed'), 'warn')
    }
  })()
}

/**
 * 框选气泡的文字两行共用这一次一次性 OCR：不落块不入库，
 * 只回答「这块区域里有什么字」（空串＝没识别出字）。
 *
 * 识别自己的状态（识别中／没字／失败）在这里给；「已复制」这些去向反馈
 * 归调用方——它才知道字节去了哪。
 */
const recognizeRegionText = async (blob: Blob): Promise<string> => {
  const manager = ocrManager
  if (!manager) return ''
  app.toast(t('ui.ocr.recognizing'))
  try {
    const text = await manager.recognizeBlob(blob)
    if (text.trim() === '') app.toast(t('ui.ocr.panelEmpty'))
    return text
  } catch (e) {
    console.warn(`[ocr] region text failed: ${e instanceof Error ? e.message : String(e)}`)
    app.toast(t('ui.ocr.failed'), 'warn')
    return ''
  }
}

/** 选项使用者的库读面：问不到就不记事实，purge 继续保持拒绝 */
const libraryDependents: LibraryDependents = async (id) => {
  if (!libraryClient) return null
  const r = await libraryClient.dependents(id)
  return r.status === 'ok' ? r.value : null
}

/**
 * **启动顺序**：先把种子资产的字节写进资产库，再拿一次全库索引，最后才渲染。
 *
 * 顺序不能反：索引是「这份 hash 在不在、多大」的同步判据，种子的图必须在它之前入库；
 * 反过来（先取索引再 put）会让默认演示里的图全部显示成 `missing`——
 * 用户看到「资产库坏了」，而实际只是顺序错了。
 *
 * 失败不拦启动：入库失败只影响那一张图（`missing`），取索引失败才整库 `unavailable`。
 */
if (!IS_CAPTURE && !bootState.readOnly && libraryStart !== 'sync' && (!QUA_BRIDGE || desktopLibraryId === HELP_LIBRARY_ID)) {
  await ensureSeedAssets(assetStore)
}
await loadAssetIndex()

/**
 * 边图邻接表（**现建一次、当次用完**）。
 *
 * 不缓存成「源点集合」：根的判据是「本树内没有可见父」，父一变（加减露面、
 * 软删、恢复）根集合就得跟着变。缓存一处就是「给 A 加了页露面，A 在归属树里还是原位」。
 * 同一次动作里要问好几遍的调用方自己 `const adj = adjacency()` 一次传下去。
 */
const adjacency = () => buildAdjacency(ws.blocks)
let bootNotice: string | null = null
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
if (boot.status === 'too-new') bootNotice = t('ui.boot.tooNew', { version: boot.version })
else if (boot.status === 'corrupt') bootNotice = t('ui.boot.corrupt')
else if (boot.status === 'storage-error') bootNotice = t('ui.boot.storageError')
else if (boot.status === 'expired') bootNotice = t('ui.boot.expired', { version: boot.version })
// 开发构建里把恢复入口指出来：没有这句，用户只知道「去开发者工具备份」，不知道菜单里已经能一键做
if (boot.status === 'corrupt' && DEV_SURFACE) bootNotice += t('ui.boot.corruptDevHint')
bootState.notice = bootNotice
// 开发者日志（英文，不走 msg 字典）：排查「为什么是只读态」时这是唯一的第一手线索
if (bootState.readOnly) console.warn('[boot] read-only prototype state:', boot.status)

// **巨大页**：首窗之后还有余下（`pending` 非空）⇒ 内容会在首帧后继续长出来。
// 这句提示在解释「为什么下面是空的、呆会儿又有」——冻结的那一档已经没有了
if (worksetBoot && worksetBoot.pending.length > 0) bootState.notice = t('ui.boot.largeDoc')

/** 槽快捷卡指到的块 id（设备状态里那几个）：它们不在任何 Doc 里，但首帧要显示名字 */
function dockShortcutIds(device: DeviceState): string[] {
  const out: string[] = []
  for (const side of ['left', 'right'] as const) {
    for (const tab of device.prefs.dock[side].tabs) for (const card of tab.cards) {
      if (card.kind === 'shortcut') out.push(card.block)
      else if (card.kind === 'tray') for (const member of card.cards) if (member.kind === 'shortcut') out.push(member.block)
    }
  }
  return out
}

/** 槽里窗口卡指向的块：重开时要把它们的**子树**装齐，卡里才不是只有根行 */
function dockWindowIds(device: DeviceState): string[] {
  const out = new Set<string>()
  for (const side of ['left', 'right'] as const)
    for (const tab of device.prefs.dock[side].tabs)
      for (const card of tab.cards) if (card.kind === 'block') out.add(card.block)
  return [...out]
}

/**
 * **装载进来的旧数学块**：`loadDocs` 每次补子树后调用；已迁移的跳过。
 * 首帧/后续窗口之前跑，屏幕不会先画旧形状再变。首笔保存由 `addOps` 排队。
 */
let enqueueLoadedMathOps: ((ops: readonly Op[]) => void) | null = null
function migrateLoadedMath(): void {
  if (!enqueueLoadedMathOps) return
  const changed = migrateMathBlocks(blocks.blocks)
  if (changed.length === 0) return
  const ops: Op[] = []
  for (const { before, after } of changed) ops.push(...diff([before], [after]))
  enqueueLoadedMathOps(ops)
}

const pendingDocs = new Map<string, Promise<void>>()

/**
 * **导航的读数与「别走丢」状态**（诊断面读，产品逻辑不读）：
 *   · `openCalls` 外部打开次数（同一目标的递归装载不算第二次）；
 *   · `loadAttempts` 真正去库里补子树的次数；
 *   · `failures` 装载连续失败到上限的次数；
 *   · `samples` 最近 50 次「点击 → 目标画上屏」的毫秒数。
 *
 * 计数器只回答「预取/加载态该不该做」这类问题，不参与任何导航判定。
 */
const navProbe = {
  openCalls: 0,
  loadAttempts: 0,
  failures: 0,
  openMs: 0,
  openCount: 0,
  samples: [] as number[],
}
/** 同一个目标连续装载失败的上限：超过就停手并说一句，不让异步循环空转 */
const navAttempts = new Map<string, number>()
/** 这次调用是「装载回调里的重入」还是「用户新的一次点击」：只有前者算重试 */
const navRetry = new Set<string>()
/** 点下到画上屏的起点（同一目标只记第一次；收尾时删） */
const navStarted = new Map<string, number>()
/** 每个目标自己的 pending 收尾（装载开始才建；成功/失败/放弃都要放） */
const navEnders = new Map<string, () => void>()
let navPendingCount = 0

/**
 * 导航装载的 pending 细线是**引用计数**：同屏可能有两处同时装载（中心 + 窗口卡），
 * 任何一处收尾都不该把另一处的信号提前摘掉。
 */
function beginNavPending(): () => void {
  navPendingCount += 1
  chrome.setNavPending(true)
  let ended = false
  return () => {
    if (ended) return
    ended = true
    navPendingCount -= 1
    if (navPendingCount === 0) chrome.setNavPending(false)
  }
}


/**
 * **按 id 装一批块进工作集**（导航装载的唯一咽喉）。
 *
 * 工作集装载下「`kb.get` 拿不到」只说明没装；打开/聚焦一个未装载的目标必须
 * 先装再继续——把未加载当不存在去新建（或静默丢弃点击）都是事故。同一批 id 的
 * 并发装载只发一次 IPC；装载进来的根钉住（它马上要成为某个视图的当前对象）。
 * 整库模式下所有块都在内存里，直接 `then()`。
 *
 * **巨大 Doc 不再一次读完**：首窗落地就交（`then`），余下的窗口在首帧后接着装，
 * 装完投影一次并重画一次（窗口与投影口径见 `app/boot/doc-windows.ts`）。
 */
function ensureDocsLoaded(ids: readonly string[], then: () => void): void {
  if (!libraryClient || !workset) {
    then()
    return
  }
  /**
   * **「没装载」与「装的是裸块」都要补**：按 id 的预取（身份块／引用目标／候选闭包）
   * 只给块自己的行，`children` 是空的——直接拿来打开，正文就只有根行。
   * 判据是 `childrenKnown`，不是 `children.length === 0`（真叶子不能被当成没装）。
   */
  const missing = [...new Set(ids)].filter((id) => kb.needsDoc(id))
  if (missing.length === 0) {
    then()
    return
  }
  const key = [...missing].sort().join(',')
  const inflight = pendingDocs.get(key)
  if (inflight) {
    void inflight.then(then)
    return
  }
  const run = loadDocs(missing, then).finally(() => pendingDocs.delete(key))
  pendingDocs.set(key, run)
}

/**
 * **按层把子树读全**（工作集模式）：纯函数（导出、复制）才看得到完整层级。
 *
 * 判据与打开入口同一条（`needsDoc` 看的是「块在不在 ＋ children 知不知道」），
 * 不能用 `children.length === 0` 猜「真叶子」——那会让真叶子被反复补读，
 * 也会让「装了裸块」这种半装状态被当成装完。
 *
 * 传多根是同一个遍历：批量复制一次要读的可能是若干棵互不相连的树。
 * 返回的顺序与传入一致（读不到的跳过），交出去之前按 id 再取一次当前对象——
 * 装载会替换块对象。
 */
async function ensureDocComplete(ids: readonly string[]): Promise<void> {
  const missing = [...new Set(ids)].filter((id) => kb.needsDoc(id))
  if (missing.length === 0) return
  const key = [...missing].sort().join(',')
  const inflight = pendingDocs.get(key)
  if (inflight) {
    await inflight
    return
  }
  const run = loadDocs(missing, () => {}).finally(() => pendingDocs.delete(key))
  pendingDocs.set(key, run)
  await run
}

function readSubtreesComplete(ids: readonly string[]): boolean {
  const pending = [...ids]
  const seen = new Set<string>()
  while (pending.length > 0) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    if (kb.needsDoc(id)) return false
    const b = kb.get(id)
    if (!b || isDeleted(b)) continue
    for (const child of b.children) if (!isDeleted(child)) pending.push(child.id)
  }
  return true
}

async function loadSubtreesForExport(ids: readonly string[]): Promise<Block[]> {
  const pending = [...ids]
  while (pending.length > 0) {
    const cur = pending.pop()!
    if (kb.needsDoc(cur)) await ensureDocComplete([cur])
    const b = kb.get(cur)
    if (!b || isDeleted(b)) continue
    for (const child of b.children) if (!isDeleted(child)) pending.push(child.id)
  }
  return ids.map((id) => kb.get(id)).filter((b): b is Block => b !== undefined)
}


/**
 * 装载主体：首窗落地即 `onFirst`，余下窗口读完后投影并重画。
 *
 * 窗口读不可用（实现没提供这条读面）或某一 root 没有派生路径（索引未铺到它）
 * ⇒ **整批退回整棵读**：降级不是另一种语义。
 */
async function loadDocs(ids: readonly string[], onFirst: () => void): Promise<void> {
  const client = libraryClient!
  const ws = workset!
  const windows = await readFirstWindows(client, ids)
  if (windows) {
    for (const w of windows) {
      ws.loadDoc(withAncestors(w), w.rootIds)
      ws.pin(w.rootIds)
      // 一窗读完 ⇒ 这棵子树的 children 全在身上；还有下一窗的根只是先序前缀，标未知，
      // 由 `finishDocWindows` 读到最后一窗后转成已知
      // 根自己也算「这一窗读过的块」：窗口可以只装根、不含任何后代（叶子），
      // 漏了它会让 needsDoc 永远为真，打开入口在「再装一次」上死循环。
      if (w.next === null) ws.markChildrenKnown([...w.rootIds, ...blockRowIds(w.rows)])
      else ws.markChildrenUnknown(w.rootIds)
    }
    migrateLoadedMath()
    onFirst()
    if (await finishDocWindows(client, ws, pendingOf(windows))) {
      migrateLoadedMath()
      repaintAfterGrow()
    }
    return
  }
  const r = await client.doc(ids)
  if (r.status === 'ok') {
    ws.loadDoc(withAncestors(r.value), r.value.rootIds)
    ws.pin(r.value.rootIds)
    // 整棵读：子树里的每一块 children 都齐了（祖先链只补名字，不算）；根同样要算进去
    ws.markChildrenKnown([...r.value.rootIds, ...blockRowIds(r.value.rows)])
    migrateLoadedMath()
  } else {
    console.warn('[workset] doc load failed:', r.status === 'error' ? r.error : r.status)
  }
  onFirst()
}

/** 一批装载行里的块 id（标记「children 已读全」的单位） */
function blockRowIds(rows: RawLibraryRows): string[] {
  const out: string[] = []
  for (const r of rows.blocks) if (typeof r.id === 'string') out.push(r.id)
  return out
}

/**
 * 背景补装完的那一次重画：新装进来的子块必须出现在已经画好的树里。
 *
 * 让过输入法组合期（`deferWhileComposing`）：用户正在这一行打字时换 DOM 会把
 * 预编辑串弄坏；那种情况下内容在下一次重画时出现。
 */
function repaintAfterGrow(): void {
  if (typeof ed === 'undefined' || !ed || ed.deferWhileComposing()) return
  ed.reloadFromStore()
}

/**
 * **候选流分页**（查询层的装配侧）：取**一页**候选装进工作集。
 *
 * 分页在库里按文档先序（`BlockIndex.path` 的 keyset），单位是**候选**——判定仍在渲染层，
 * 所以调用方每取一页就重新求值，直到「命中够一屏」或「到底」。有 `sort` 的条件必须
 * 取到底（全局排序需要全集），这条口径留在调用方（它才知道排序）。
 *
 * 一次只问一页 ⇒ 传输上限（一次 id 列表 ≤ 512）永远碰不到；旧的一次性装载在宽候选上
 * 会整批 `bad-args`，查询于是对用户静默少行。
 *
 * ⚠️ **整库模式（没有工作集）不装这条**：视图宿主拿到它就把「已取候选」当求值域，
 * 而整库上每页装载早退 ⇒ 域永远是空集 ⇒ 全部命中被滤掉（「刷新后 0 条」实测）。
 * 整库的求值天然完整，视图宿主没有这条反而走对（`domain()` 回 undefined）。
 */
const kernelQueryPage = kernelClient
  ? async (
      querySpec: QuerySpec,
      queryCtx: QueryContext,
      after: string | null,
      limit: number,
    ): Promise<QueryPageHitReply> => {
      const r = (await kernelClient.call('queryPage', querySpec, queryCtx, after, limit)) as {
        status?: unknown
        hits?: unknown
        next?: unknown
        total?: unknown
        error?: unknown
      } | null
      if (!r || r.status !== 'ok' || !Array.isArray(r.hits)) {
        throw new Error(`kernel queryPage failed: ${String(r?.error ?? r?.status ?? 'bad reply')}`)
      }
      return {
        hits: r.hits as QueryHit[],
        next: typeof r.next === 'string' ? r.next : null,
        ...(typeof r.total === 'number' ? { total: r.total } : {}),
      }
    }
  : undefined

/** web／无内核模式：内存 KbClient 自己就是查询引擎；桌面内核在线时永远走上面的 kernelQueryPage。 */
const localQueryPage = async (
  querySpec: QuerySpec,
  queryCtx: QueryContext,
  after: string | null,
  limit: number,
): Promise<QueryPageHitReply> => {
  const host = queryCtx.selfId !== undefined ? kb.get(queryCtx.selfId) : undefined
  return kb.queryPage(
    querySpec,
    {
      ...(queryCtx.selfId !== undefined ? { selfId: queryCtx.selfId } : {}),
      ...(queryCtx.excludeIds !== undefined ? { excludeIds: queryCtx.excludeIds } : {}),
      ...(queryCtx.today !== undefined ? { today: queryCtx.today } : {}),
      ...(host !== undefined ? { host } : {}),
    },
    after,
    limit,
  )
}
const derivedQueryPage = kernelQueryPage ?? localQueryPage

const loadCandidateWindow = workset
  ? (
      spec: QuerySpec,
      ctx: QueryContext,
      host: Block | undefined,
      req: CandidateWindowRequest,
      withChildren?: boolean,
    ): Promise<CandidateLoadStep> =>
      loadCandidateWindowOf(
        {
          client: libraryClient,
          workset,
          store: blocks,
          queryPage: derivedQueryPage,
        },
        spec,
        ctx,
        host,
        req,
        withChildren,
      ).then(
        (r) => {
          // 候选窗口也会把块装进工作集：旧数学形状在渲染前归一，不留给编辑期抛闸。
          migrateLoadedMath()
          return r
        },
      )
  : undefined

/**
 * 冷启动的**落点**与**物化**。两条装载路的判据来源不同：
 *   · **工作集**：存在性由 catalog 回答（全库的日期表）——「未加载」不当「不存在」，
 *     物化只写操作根（op 自带值/位置）；
 *   · **整库**：在森林里现找（旧行为，web／种子路径）。
 *
 * ⚠️ **读到的正常库不抢 activeId**（2026-10-20 修）：今日只负责**存在**，不负责**抢焦点**。
 * ⚠️ 这一步**会写模型**（幂等物化），所以要在装配编辑器之前做，且落盘一次。
 */
const todayId = journalId(todayISO())
const bootOps: Op[] = []
let bootRoots: Block[] = []
let bootShells: readonly ShellCol[] = []
let bootIsFeed = false
if (worksetBoot && libraryClient) {
  // 这一支的前提就是 workset 已建好（worksetBoot 只在装载成功分支与 workset 一起赋值）
  const bootWorkset = workset!
  // —— 引用闭包预取 ——
  // active 指向的日记天在窗口外时也要在内存里（当前对象/标题要它）
  const activeJournalOutside = worksetBoot.catalog.journals.some(
    (j) => j.id === ws.activeId && worksetBoot.mode === 'feed' && !worksetBoot.rootIds.includes(ws.activeId),
  )
  const closureIds = worksetClosureIds(blocks.blocks, [
    ...dockShortcutIds(device),
    ...(activeJournalOutside ? [ws.activeId] : []),
  ])
  const missing = closureIds.filter((id) => !blocks.isLoaded(id))
  if (missing.length > 0) {
    const r = await libraryClient.blocks(missing)
    if (r.status === 'ok') {
      bootWorkset.loadBlocks(r.value)
      bootWorkset.markChildrenUnknown(blockRowIds(r.value))
    } else console.warn('[boot] closure prefetch failed:', r.status === 'error' ? r.error : r.status)
  }
  // —— pin：首帧闭包全部钉住 ——
  // 引用目标/标签/定义被淘汰会让首帧渲染拿到过期副本；预算淘汰从导航装载开始才有意义
  bootWorkset.pin([...bootWorkset.loadedIds()])
  // —— 物化（作用域写） ——
  const hadToday = worksetBoot.today.exists
  const todayTomb = worksetBoot.today.deleted
  const days = worksetBoot.mode === 'feed' ? [...worksetBoot.roots] : []
  if (!hadToday || todayTomb || days.some((d) => !hasLiveChildren(d))) {
    const r = kb.tx((tx) => {
      let todayNode = blocks.find(todayId)
      if (!hadToday) {
        // 删过就复活原块（同 id、同位置），不要新建第二个今天
        if (todayTomb) {
          tx.restore(todayId)
          todayNode = blocks.find(todayId)
        } else {
          todayNode = insertJournalDay(tx, blocks.blocks, todayISO())
        }
      }
      if (worksetBoot.mode === 'feed' && todayNode && !hasLiveChildren(todayNode)) tx.insert(mkBlock(''), todayNode.id, 0)
      for (const day of days) {
        if (day.id === todayId) continue
        if (!hasLiveChildren(day)) tx.insert(mkBlock(''), day.id, 0)
      }
    })
    bootOps.push(...r.ops)
  }
  // 物化之后今天一定在场（新建/复活）；窗口里没有它就放到最前（feed 的语义）
  const todayBlock = blocks.find(todayId)
  if (worksetBoot.mode === 'feed' && todayBlock && !days.some((d) => d.id === todayId)) days.unshift(todayBlock)
  const activeStillExists = worksetBoot.mode === 'page' ? blocks.find(ws.activeId) !== undefined : true
  if (boot.status !== 'ok' || !activeStillExists) ws.activeId = todayId
  bootIsFeed = worksetBoot.mode === 'feed'
  bootRoots = worksetBoot.mode === 'page' ? worksetBoot.roots : days.length > 0 ? rootsForMany(days) : []
  bootShells = worksetBoot.mode === 'feed' ? worksetBoot.shells : []
} else {
  const activeStillExists = Boolean(findInForest(ws.blocks, ws.activeId))
  const hadToday = Boolean(findInForest(ws.blocks, todayId))
  /**
   * 今天的块可能是**软删**状态（用户删过这一天）。它还在数组原位（id 由日期确定性派生），
   * 所以冷启动不能 `insert` 一个新的：那会得到两个同 id 的块，之后按 id 的读只看得到先序第一个。
   */
  const todayTomb = trashOf(ws.blocks).some((b) => b.id === todayId)
  const geom: FeedGeometry = {
    height: window.innerHeight,
    width: Math.max(360, Math.round(window.innerWidth * 0.6)),
    folded: device.folded,
    bodyFolded: device.bodyFolded,
  }
  const activeBefore = findInForest(ws.blocks, ws.activeId) ?? ws.blocks[0]
  const willFeed = !activeStillExists || boot.status !== 'ok' || (activeBefore !== undefined && isJournal(activeBefore))
  /**
   * **冷启动物化走事务**：今日块、空天首子块都是真实编辑，
   * 所以它们有 op（`bootOps`）—— 落盘与重放看到的是同一件事。
   * 只物化**窗口真的会装的天**（不再给整个固定天数里的空天都补一块）。
   */
  const entriesForBoot = kb.journalFeedEntries()
  const feedEntries =
    willFeed && (!hadToday || todayTomb) && !entriesForBoot.some((e) => e.date === todayISO())
      ? [...entriesForBoot, { date: todayISO(), pending: false }]
      : entriesForBoot
  const preview = willFeed
    ? pickFeedEntriesWindow(feedEntries, todayISO(), geom, (id) => kb.get(id) ?? (id === todayId ? mkJournalBlock(todayISO()) : undefined))
    : { blocks: [] as Block[], shells: [] as ShellCol[] }
  const selected = preview.blocks
  if (!hadToday || todayTomb || selected.some((d) => !hasLiveChildren(d))) {
    const r = kb.tx((tx) => {
      let todayNode = blocks.find(todayId)
      if (!hadToday) {
        if (todayTomb) {
          tx.restore(todayId)
          todayNode = blocks.find(todayId)
        } else {
          todayNode = insertJournalDay(tx, blocks.blocks, todayISO())
        }
      }
      if (willFeed && todayNode && !hasLiveChildren(todayNode)) tx.insert(mkBlock(''), todayNode.id, 0)
      for (const day of selected) {
        if (day.id === todayId) continue
        const live = blocks.find(day.id)
        if (live && !hasLiveChildren(live)) tx.insert(mkBlock(''), live.id, 0)
      }
    })
    bootOps.push(...r.ops)
  }
  if (boot.status !== 'ok' || !activeStillExists) ws.activeId = todayId
  /**
   * **冷启动装哪几段**：日记流＝按当前视口高度取到的前几段；**装什么按落点的角色分叉**。
   * ⚠️ 两条路径都只用 `rootsFor` 那条规则：journal ⇒ 每段保证有可编辑子块；
   *    别的块 ⇒ 只要**那一个**。
   */
  const bootActive = findInForest(ws.blocks, ws.activeId) ?? ws.blocks[0]
  const bootFeed =
    willFeed && bootActive && isJournal(bootActive)
      ? pickFeedEntriesWindow(kb.journalFeedEntries(), todayISO(), geom, (id) => kb.get(id))
      : { blocks: [] as Block[], shells: [] as ShellCol[] }
  bootIsFeed = willFeed && bootActive !== undefined && isJournal(bootActive)
  bootRoots = bootFeed.blocks.length > 0 ? rootsForMany(bootFeed.blocks) : bootActive ? rootsFor(bootActive) : []
  bootShells = bootFeed.shells
}

/**
 * **首帧读面探针（仅开发构建）**：工作集装载打印真机读数与主进程记的读行数。
 *
 * 验收看两个数：`loaded`（工作集块数＝Doc 闭包）与 `doc/catalog/blocks` 的行数
 * （这次首帧到底搬了多少行进渲染层——读面只有具名几条，没有「整库」一格可读）。
 * `bootOps` 非空 ⇒ 这一轮刚物化了今日/空天首子块，那些行要等首笔落盘才在库里（照常打印）。
 */
if (DEV_SURFACE && LIBRARY_BRIDGE && worksetBoot) {
  const bootCounts = worksetBoot.counts
  void LIBRARY_BRIDGE.libraryInfo()
    .then((raw) => {
      const reads = (raw as { reads?: Record<string, number> } | null)?.reads
      console.info(
        `[perf] boot working set: mode=${worksetBoot!.mode} roots=${bootRoots.length} loaded=${blocks.loadedCount} ` +
          `doc=${bootCounts.docReads}/${bootCounts.docRows} catalog=${bootCounts.catalogRows} ` +
          `identity=${bootCounts.identityRows} ` +
          `session doc=${reads?.doc ?? '?'}/${reads?.docRows ?? '?'} catalog=${reads?.catalog ?? '?'} blocks=${reads?.blocks ?? '?'}/${reads?.blockRows ?? '?'}`,
      )
    })
    .catch(() => console.warn('[perf] boot read probe: libraryInfo failed'))
}

const layers = new Layers(() => isMac())

/**
 * 面包屑分隔符的同级选择器（第二行光标路径与行首上下文共用这一颗 `›`）。
 * 库读面在部分装载时才用到；选中项先试「当前中心已装就就地定位」，否则走既有打开路由。
 */
const crumbMenu = setupCrumbMenu({
  kb,
  getLibraryClient: () => libraryClient,
  layers,
  find: (id) => kb.get(id),
  goToBlock: (blockId, action) => goToCrumbSibling(blockId, action),
  toast: (msg, kind) => app.toast(msg, kind),
})

/** 主进程库动作的统一回执判断（只认 ok；canceled 不算失败） */
function libraryStatusOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('status' in raw)) return null
  return typeof raw.status === 'string' ? raw.status : null
}

/**
 * 库卡抬头的 `⋯`：只作用于**当前库**。改名走既有 name prompt；移除只摘注册表、
 * 目录保留，回程是列表末尾的「加入已有库…」。
 */
function showLibraryMenu(lib: LibraryEntry, anchor: DOMRect, trigger: HTMLElement, done: () => void): void {
  const fail = (): void => { app.toast(t('ui.library.actionFailed'), 'warn') }
  layers.openMenu({
    rows: [
      { id: 'rename', label: t('ui.library.rename') },
      { id: 'folder', label: t('ui.library.openFolder') },
      { id: 'remove', label: t('ui.library.remove') },
    ],
    anchor,
    trigger,
    width: MENU_WIDTHS.compact,
    searchable: false,
    emptyText: t('ui.library.actionFailed'),
    onPick: (row) => {
      switch (row.id) {
        case 'rename':
          layers.openPopover(
            (box) =>
              renderNamePrompt(box, {
                title: t('ui.library.renameTitle'),
                value: lib.name,
                placeholder: t('ui.library.renamePlaceholder'),
                submitText: t('ui.library.renameApply'),
                cancelText: t('ui.library.renameCancel'),
                onSubmit: (name) => {
                  layers.closePopover()
                  void (async () => {
                    const r = await LIBRARY_BRIDGE?.renameLibrary?.(lib.id, name)
                    if (libraryStatusOf(r) !== 'ok') fail()
                    else done()
                  })()
                },
                onCancel: () => layers.closePopover(),
              }),
            () => (trigger.isConnected ? trigger.getBoundingClientRect() : null),
          )
          return
        case 'folder':
          void (async () => {
            const r = await LIBRARY_BRIDGE?.openLibraryFolder?.(lib.id)
            if (libraryStatusOf(r) !== 'ok') fail()
          })()
          return
        case 'remove':
          layers.confirm({
            title: t('ui.library.removeTitle'),
            body: t('ui.library.removeBody', { name: lib.name }),
            confirmLabel: t('ui.library.removeConfirm'),
            danger: true,
            onConfirm: () => {
              void (async () => {
                const r = await LIBRARY_BRIDGE?.removeLibrary?.(lib.id)
                if (libraryStatusOf(r) !== 'ok') fail()
                else done()
              })()
            },
          })
          return
      }
    },
  })
}

/** 库卡末尾的「加入已有库…」：原生选目录 → 按 manifest 登记并打开 */
function addExistingLibrary(done: () => void): void {
  void (async () => {
    const r = await LIBRARY_BRIDGE?.pickOpenLibrary?.()
    if (libraryStatusOf(r) === 'ok') done()
    else if (libraryStatusOf(r) === 'failed') app.toast(t('ui.library.actionFailed'), 'warn')
  })()
}

/** 库卡末尾的「新建库…」：只问名字，主进程建在固定数据根的 `repos/<名字 slug>-<id 尾缀>` 下 */
function createNewLibrary(anchor: () => DOMRect | null, done: () => void): void {
  layers.openPopover(
    (box) =>
      renderNamePrompt(box, {
        title: t('ui.library.newTitle'),
        value: '',
        placeholder: t('ui.library.newPlaceholder'),
        submitText: t('ui.library.newApply'),
        cancelText: t('ui.library.renameCancel'),
        onSubmit: (name) => {
          layers.closePopover()
          void (async () => {
            const r = await LIBRARY_BRIDGE?.newLibrary?.(name)
            if (libraryStatusOf(r) === 'ok') done()
            else if (libraryStatusOf(r) === 'failed') app.toast(t('ui.library.actionFailed'), 'warn')
          })()
        },
        onCancel: () => layers.closePopover(),
      }),
    anchor,
  )
}

let ed: BlockEditor
/** 中心槽的主编辑器；`ed` 是「当前活动编辑器」（正文或反链 footer） */
let mainEd: BlockEditor
/** 第二行左侧光标路径：当前页根与上次光标块（换根/换库即失效；只缓存归属，数据现算） */
let crumbsRootId = ''
let crumbsCaretId: string | null = null
let crumbsReady = false
/** 页内查找（⌘F）；编辑器装配后才赋值，命令入口经可空引用取 */
let find: FindController | null = null
/** **这一屏的筛选**（顶栏漏斗）：按当前对象分格的会话状态；编辑器造好之后才装配 */
let outlineFilter: OutlineFilter | null = null
/**
 * 日记流「把视口补满」的入口（`setupFeed` 装配后才赋值）。
 *
 * 筛选一变、换到一屏之后就要再补一次：筛完可能只剩几行，页面比视口还短 ⇒
 * 滚动条消失 ⇒ 下滚加载的触发条件（滚动事件）永远不成立，更早那些满足条件的天
 * 再也加载不出来。这里只留一个可空引用，避免让筛选装配反过来依赖 feed 的构造顺序。
 */
let fillFeed: () => void = () => {}
let registry: Registry
/** 截图/自检时静音 toast（产品行为不变，只是不弹提示） */
let quiet = false
/** 媒体播放层晚于键位与页签装配：两处经 getter 走同一台实例 */
let openMediaStage: ((blockId: string, at?: number) => boolean) | null = null
let mediaStageOpen: () => boolean = () => false

const isMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform)
/** 短 id：uuidv7 前 12 位是时间戳（同一毫秒创建的块会撞），所以要短就取**尾部随机段** */
const shortId = (id: string): string => id.slice(-6)
/** 引用解析用（呈现摘要现算名字）：main 里的呈现面共用这一只箭头 */
const kbGet = (id: string) => kb.get(id)
/**
 * 偏好**不活在库里**（v15 起）：它是这台设备怎么显示（主题／槽宽／钉住的块）。
 * 调用点仍按「拿到一份可改的偏好对象」用它 —— 改完由 `scheduleDeviceSave()` 落盘。
 */
const prefs = (): Prefs => device.prefs

/* ------------------------------------------------------------ 键位提示 */

// 用户改过的键位启动即注入（读时生效；之后每次改动由设置面的写回调再注入）
setUserKeys(prefs().keys)
setLibraryKeys(prefs().libraryKeys)
setBindingRowPrefs(prefs().bindingRowPrefs)

/** 提示表与上下文键收在 wiring/keys；pages 分片的四件晚于此处 ⇒ getter，运行时现取 */
const { keyHints, uiCtx } = setupKeys({
  getEd: () => ed,
  getWs: () => ws,
  layers,
  isMac,
  pageTitle: (b) => pageTitle(b),
  activeBlock: () => activeBlock(),
  canGoBack: () => canGoBack(),
  canGoForward: () => canGoForward(),
  axisActive: () => axis.mode() !== 'normal',
  readerFace: () => surface.showingReader() !== null,
  mediaStage: () => mediaStageOpen(),
  readerRegion: () => surface.readerRegionPicking(),
})

/* ------------------------------------------------------------ 槽内容 */

/** 正文折叠同步桥（给反链等共享正文折叠表的表面；侧槽窗口卡按摆放自己存，不传给它） */
const foldSync = createFoldSync(() => mainEd)

/** 卡头菜单／画廊／窗口卡依赖／槽宽拖拽的家什；赋值在 panels/app 之后（见那一节的注释） */
let menus: ReturnType<typeof setupCardMenus>
/** 目录行右键菜单（检索层的 showMenu 在 setupRetrieval 之后才就绪，这里用前向引用） */
let showDirectoryMenu: (blockId: string, parentId: string | undefined, anchor: DOMRect, trigger: HTMLElement, face: DirectoryFace) => void
/**
 * 派生栏改为进入表面时按行流装载；这里不再预热全量候选（那会在打开页时把每栏的
 * 所有来源块都搬进工作集）。保留函数名给启动/切面的调用点，返回 `null` 即「不等」。
 */
function warmDerivedHosts(_hosts: readonly Block[]): Promise<void> | null {
  return null
}

/** 编辑区里每一段的段尾：页面与文档把自己的下级卡片放在这里 */
const docSections = (): { host: string; slot: HTMLElement }[] =>
  [...mainEd.container.querySelectorAll<HTMLElement>(':scope > .sec')].flatMap((sec) => {
    const slot = sec.querySelector<HTMLElement>(':scope > .sec-mount')
    const host = sec.dataset.sec || sec.dataset.secHost || ''
    return slot && host !== '' ? [{ host, slot }] : []
  })

/** 资料库：左栏的文档树与编辑区的文件夹页；与大纲同一个库、互不混入（`core/library`） */
const library = setupLibrary({
  kb,
  store: blocks,
  run: (fn, opts) => runTx(fn, opts),
  runQuiet: (fn, opts) => runTxPolicy('machine', 'none', fn, opts),
  layers: () => layers,
  prefs,
  scheduleDeviceSave: () => scheduleDeviceSave(),
  activeId: () => ws.activeId,
  openBlock: (id, place) => app.openBlock(id, place),
  copyText: (text, label) => app.copy(text, label),
  closeTabsOf: (ids) => {
    for (const tab of listTabs()) if (typeof tab.blockId === 'string' && ids.includes(tab.blockId)) closeTab(tab.id)
  },
  undo: () => void registry.invoke('core.history/undo', {}, 'dock'),
  cardsDue: (id) => cardCountsSeen.get(id) ?? 0,
  cardsTotal: (id) => cardTotalsSeen.get(id) ?? 0,
  openCards: (id, how) => void app.openCards({ blockId: id, page: how === 'manage' ? 'manage' : 'review', ...(how === 'order' ? { order: true } : {}) }),
  ensureDoc: (ids, then) => ensureDocsLoaded(ids, then),
  pin: (id) => workset?.pin([id]),
  syncFolder: () => surface.syncFolder(),
  sections: () => docSections(),
})

/** 闪卡：清单问宿主（只装了一部分块时面上答不出全库的数），复习写库不进笔记撤销 */
const cardDecks = new Map<string, HTMLElement>()
let cardCountsSeen = new Map<string, number>()
let cardTotalsSeen = new Map<string, number>()
const paintDecks = (): void => {
  for (const el of cardDecks.values()) paintDeckCard(el, deckDeps)
}
const deckDeps: DeckCardDeps = {
  total: () => cardsDue([{ k: 'all' }]),
  groups: () => [...cards.groups('doc'), ...cards.groups('tag').filter((g) => g.scope.k === 'tag')],
  dueOf: (g) => cards.dueOf(g),
  review: (scope) => cards.open({ scopes: [scope] }),
  manage: () => cards.open({ page: 'manage', scopes: [{ k: 'all' }] }),
}
const cardScopeOf = (id: string): CardScope => {
  const b = kb.get(id)
  if (b && isJournal(b)) return { k: 'days', from: journalDate(b), to: journalDate(b) }
  return b && hasList(b, 'tag') && !hasList(b, 'page') ? { k: 'tag', id } : { k: 'doc', id }
}
const cardsDue = (scopes: readonly CardScope[]): number => {
  const c = cards.counts(scopes)
  return c.due + c.fresh
}
function imageUrlOf(b: Block): string | null {
  const source = assetSourceOf(b)
  const view = source ? sourceViewOf(source) : null
  return view && assetViewUsable(view) && isImageMime(view.mime) ? view.url : null
}
/** 刚入库的图还没有地址：等它到，等不到（几秒）就当打不开 */
function imageArrived(b: Block): Promise<void> {
  return new Promise((done) => {
    if (imageUrlOf(b) !== null) return done()
    const finish = (): void => {
      off()
      window.clearTimeout(timer)
      done()
    }
    const off = onAssetsChange(() => imageUrlOf(b) !== null && finish())
    const timer = window.setTimeout(finish, 3000)
  })
}
const drawCardNoteRefs: CardNoteLinks = (id, into, jump, opened, remember) =>
  mountNoteLinks(into, () => panels.createRefPeekArea(() => id, undefined, undefined, true), jump, opened, remember)

const cards = setupCards({
  kb,
  store: blocks,
  runQuiet: (fn, opts) => runTxPolicy('machine', 'none', fn, opts),
  runEdit: (fn) => runCardEdit(fn),
  imageOf: imageUrlOf,
  ask: kernelClient
    ? async (retention, known) => {
        await kernelTxDone()
        const r = (await kernelClient.call('cards', retention, known)) as { status?: string; tag: string; rows?: CardRow[] } | null
        return r?.status === 'ok' ? r : null
      }
    : null,
  prefs,
  scheduleDeviceSave: () => scheduleDeviceSave(),
  ensureDoc: (ids) => ensureDocComplete(ids),
  docs: () => library.outline(),
  tagName: (id) => {
    const b = kb.get(id)
    return b ? blockLabel(b, (x) => kb.get(x)) : undefined
  },
  layers: () => layers,
  openBlock: (id) => app.openBlock(id, 'center'),
  openTab: () => void app.openSurface({ kind: 'utility', id: 'cards' }),
  closeTab: () => {
    const tab = listTabs().find((x) => x.surface?.kind === 'utility' && x.surface.face === 'cards')
    if (!tab) return
    if (tab.active) leaveSurface()
    else closeTab(tab.id)
  },
  flushReview: () => flushSave(),
  drawNoteRefs: drawCardNoteRefs,
  drawRuns: (b, runs, into) => fillBlockText(into, { ...b, content: [...runs] }, (id) => blocks.find(id), assetViewOf, markAssetMissing, projectionRefMeta),
  drawBlock: (b, into) => {
    const rows = renderBlockRows(b, exportSurfaceDeps([b]))
    into.append(rows.el)
    return () => rows.dispose()
  },
  editBlock: (id, into, focus = true) => {
    const slot = faceEditorSlot()
    const pane = new BlockPane({
      store: blocks,
      write: editorRun(run, slot.target),
      wire: (editor, change) => wireViewEditor(editor, change, 'ref-peek', true),
      onChange: () => {
        syncSections()
        scheduleSave()
        scheduleTabs()
        scheduleBadge()
      },
      onFocus: slot.onFocus,
      blockOf: (x) => kb.get(x),
    })
    into.append(pane.el)
    pane.load(id)
    pane.mount()
    if (focus) {
      pane.editor?.focusSelf()
      pane.editor?.focusAt(id, 0)
    }
    return Object.assign(() => {
      pane.flush()
      if (pane.editor) slot.onDispose(pane.editor)
      pane.dispose()
    }, {
      flush: () => pane.flush(),
      focus: () => { pane.editor?.focusSelf(); pane.editor?.focusAt(id, 0) },
    })
  },
  onCounts: () => {
    // 只重画数字真的变了的那几行标题
    const old = cardCountsSeen
    const oldTotals = cardTotalsSeen
    cardCountsSeen = cards.dueByHome()
    cardTotalsSeen = cards.totalByHome()
    const changed = [...new Set([...old.keys(), ...cardCountsSeen.keys()])].filter((id) => (old.get(id) ?? 0) !== (cardCountsSeen.get(id) ?? 0))
    paintDecks()
    const totalChanged = oldTotals.size !== cardTotalsSeen.size || [...cardTotalsSeen].some(([id, n]) => oldTotals.get(id) !== n)
    if (changed.length > 0) {
      for (const id of changed) repaintBlockInLiveEditors(id)
      refreshHistoryState()
    }
    if (changed.length > 0 || totalChanged) library.repaint()
  },
})
const runCardEdit: Parameters<typeof setupCardPanel>[0]['runEdit'] = (fn) => {
  pageDeps.run(fn)
  refreshAfterExternalWrite()
}
const cardPanel = setupCardPanel({
  kb,
  store: blocks,
  layers: () => layers,
  runEdit: runCardEdit,
  prefs: () => prefs().cardPrefs,
  isImage: (b) => imageUrlOf(b) !== null,
  rowEl: (id) => ed.blockEl(id) ?? mainEd.blockEl(id),
  editMasks: (id) => void cards.editMasks(id),
  note: (id) => void registry.invoke('core.notes/create', { blockId: id }, 'view'),
  unmakeArrow: (id) => void registry.invoke('core.card/unmake', { blockId: id }, 'view'),
})
setCardBadgeSource({
  panel: (id, chip) => void cardPanel.open(id, null, chip),
  count: (id) => cardCountsSeen.get(id) ?? 0,
  open: (id) => cards.open({ scopes: [cardScopeOf(id)] }),
})

const { renderDocks, relabelDocks, openWindow, closeCard, addDerived, addUtility, addShortcut, removeShortcut, retargetShortcut, collapseToShortcut, restoreWindow, cardStateFor, windowTitle, windowPath, setWindows, toggleFoldAll, topWindow, closeOtherWindows, closeAllWindows, createTrayFromTile, collectRestIntoTray, dissolveTray, removeTrayWithCards, startTrayRename, focusBlockInDock, addDockEntry, openPluginPanel, openFullPanel, cardToFull, openAssistantDock, closeAssistantDock, assistantDockActive, clearDockSurface, refreshHistoryState } = setupDocks({
  assistantAvailable: () => {
    const entry = assistantHolder.current
    return Boolean(entry && (LIBRARY_BRIDGE?.saveReviewed || kernelClient) && desktopLibraryId)
  },
  mountAssistantDock: host => assistantHolder.current?.mountDock(host),
  pinBarEl: () => chrome.pinBarEl,
  leftToolsEl: () => chrome.leftToolsEl,
  rightPinsEl: () => chrome.rightPinsEl,
  layers,
  pickBlock: (onPick) => menus.pickShortcutBlock(onPick),
  pickIcon: (anchor, current, onPick, trigger) =>
    panels.propDeps(() => undefined).pickIcon(anchor, current, onPick, trigger),
  canGoBack: () => canGoBack(),
  canGoForward: () => canGoForward(),
  kb,
  prefs,
  applyChrome: () => applyChrome(),
  sourceFolds: (blockId) => sourceFoldSnapshotFor(blockId),
  /** 槽**此刻**看得见吗与「以他为准」的释放：都归档位轴那份判据 */
  slotOpen: (side) => axis.slotOpen(side),
  noteSlotChanged: (side) => axis.noteSlotChanged(side),
  getWs: () => ws,
  getRegistry: () => registry,
  /** 回收站行的冲突记号 → 同一个浮层（`app` 晚于本节初始化，所以走函数） */
  openConflicts: (blockId, trigger) => app.openConflictPopover(blockId, trigger),
  scheduleDeviceSave: () => scheduleDeviceSave(),
  scheduleBadge: () => scheduleBadge(),
  getSlots: () => ({ left: dockLeft, right: dockRight }),
  showCardMenu: (side, key, anchor, trigger) => menus.showCardMenu(side, key, anchor, trigger),
  showShortcutMenu: (side, blockId, anchor, trigger) => menus.showShortcutMenu(side, blockId, anchor, trigger),
  showTileMenu: (side, key, anchor, trigger) => menus.showTileMenu(side, key, anchor, trigger),
  showDirectoryMenu: (blockId, parentId, anchor, trigger, face) => showDirectoryMenu(blockId, parentId, anchor, trigger, face),
  toast: (msg, kind) => app.toast(msg, kind),
  confirm: (o) => layers.confirm(o),
  /**
   * 搜索卡（**工具面住进槽**）：与 ⌘K 浮层、中心 tab 是同一份 `SearchFace`。
   * 依赖经 `searchFaceDeps()` 现取（引擎/打开/晋升/复制都在装配层）；卡壳状态与关闭
   * 归槽那套（与派生卡同型）。
   */
  plugins: () => plugins,
  createLibraryTree: () => library.createFace(),
  setDockOpen: (side, open) => setDockOpen(side, open),
  deckCard: (key) => {
    let el = cardDecks.get(key)
    if (!el) {
      el = document.createElement('div')
      cardDecks.set(key, el)
      paintDeckCard(el, deckDeps)
    }
    return el
  },
  commandCount: (command) => (command === 'core.card/open' ? cardsDue([{ k: 'all' }]) : 0),
  createSearchCard: (side, key) =>
    new SearchCard({
      faceDeps: searchFaceDeps,
      // 扁平 key 由 `dockKey` 一份地算（DOM 属性、收起表、关闭目标同一份身份）
      id: key,
      title: t('ui.surface.search'),
      state: () => cardStateFor(side, key),
      onClose: () => closeCard(side, key),
    }),
  /**
   * 库卡：读本机注册表，不在库里造块。桥面只在桌面有；web 落到卡里的「桌面版可用」。
   */
  createLibraryCard: (side, key) =>
    new LibraryCard({
      id: key,
      title: t('ui.library.title'),
      state: () => cardStateFor(side, key),
      onClose: () => closeCard(side, key),
      list: () => LIBRARY_BRIDGE?.libraryList?.() ?? Promise.resolve(null),
      info: () => LIBRARY_BRIDGE?.libraryInfo() ?? Promise.resolve(null),
      open: (id) => LIBRARY_BRIDGE?.openLibrary?.(id) ?? Promise.resolve(null),
      openExample: LIBRARY_BRIDGE?.openExampleLibrary,
      showMenu: (lib, anchor, trigger, done) => showLibraryMenu(lib, anchor, trigger, done),
      addExisting: (done) => addExistingLibrary(done),
      createNew: (anchor, done) => createNewLibrary(anchor, done),
      toast: (msg, kind) => app.toast(msg, kind),
    }),
  // 左槽行／日历日期的「打开」都经这一条；具体落点策略只在 App.openBlock 一份
  openBlock: (id, place, opts) => app.openBlock(id, place, opts),
  // 窗口卡里是那一块的真实编辑器：裸块先补子树，否则卡里只有根行
  ensureDoc: (ids, then) => ensureDocsLoaded(ids, then),
  warmDerived: warmDerivedHosts,
})

/** 主题装配在 `runTx` 之后创建；之前（极少数早到的系统外观事件）用默认主题兜底 */
let themesController: ThemesController | null = null
/** 插件运行时：命令表就绪后才建（见启动段）；网页版没有 */
let plugins: PluginsController | null = null
/** 装了哪些插件：越早读越好——主题要赶在第一次画界面之前就位 */
const pluginCatalog = LIBRARY_BRIDGE?.pluginsList ? createPluginCatalog(LIBRARY_BRIDGE, () => prefs()) : null
let pluginPageId = ''
const fallbackThemeAppearance = (): ThemeAppearance => {
  const r = resolveActiveTheme(effectiveThemeSelection(prefs()), darkQuery.matches, [])
  return {
    themeId: r.themeId,
    variant: r.variant,
    source: r.source,
    ...(r.fallback !== undefined ? { fallback: r.fallback } : {}),
  }
}

const { chrome, editorEl, applyChrome, paintSync, resolvedTheme, dockMinWidth, dockMaxWidth, badge, scheduleBadge, markBooted } = setupChrome({
  prefs,
  themeAppearance: () => themesController?.appearance() ?? fallbackThemeAppearance(),
  applyThemeAppearance: (appearance) => {
    themesController?.apply(appearance)
    plugins?.emit('theme')
    if (!IS_CAPTURE) LIBRARY_BRIDGE?.quickNoteTheme?.(panelTheme())
  },
  bootNotice,
  bootReadOnly: bootState.readOnly,
  shortId,
  uiCtx,
  getActiveBlock: () => activeBlock(),
  getPageTitle: (p) => pageTitle(p),
  getDomStats: () => diag.domStats(),
  getOcrStats: () => ocrManager?.stats() ?? null,
  $,
  getWs: () => ws,
  getMainEd: () => mainEd,
  getRegistry: () => registry,
  axisSlotOpen: (side) => axis.slotOpen(side),
  openBlock: (blockId, place) => app.openBlock(blockId, place, { restore: 'saved' }),
  openCrumbSiblings: (parentId, nextId, anchor, trigger) => crumbMenu.open(parentId, nextId, anchor, trigger),
  libraryIcon: (id) => library.tabIcon(id),
  // 顶栏同步指示器：状态与参数都由装配层给（面不认识存储／引擎）
  syncChrome: () => syncChromeFacts(),
  onSyncNow: () => {
    void runSyncTracked().then((r) => {
      if (!r.ok && r.reason !== 'busy') app.toast(t('ui.sync.failed', { reason: syncReasonText(r.reason) }), 'warn')
    })
  },
  onOpenSyncSettings: () => {
    void registry.invoke('core.sync/open', {}, 'topbar')
  },
  openMenu: (o) => layers.openMenu(o),
})

/**
 * 档位轴（常规↔宽屏）：状态只住窗口、不写 prefs。
 * 装配在 chrome 之后（换档要经它重画），早于一切运行时调用（槽可见性判据都问它）。
 */
const axis = setupAxis({
  prefs,
  applyChrome: () => applyChrome(),
  scheduleBadge: () => scheduleBadge(),
})

/**
 * 文档模式的发现：**不是顶栏控件**。
 * 状态住对象角标、动作住块菜单、高频切换住 `⌘⇧O`；这里只在内容已经像文章时邀请一次。
 */
const docModeOffer = setupDocModeOffer({
  getMainEd: () => mainEd,
  getRegistry: () => registry,
  uiCtx,
  isEditorVisible: () => !chrome.scrollEl.hidden,
  toast: (text, action) => layers.toast(text, 'info', action),
})

/**
 * 一个搜索面**自己那份**「活动编辑器」槽。
 *
 * `ed` 是装配层的单槽，而两面（tab 搜索面 / ⌘K 浮层）可以同屏：每面各持一份槽，
 * `onFocus` 才不会被对方顶掉；`onDispose` 只在「活动编辑器还是我这台」时回落，
 * 否则关浮层会把 tab 面正指着的那台抢回正文。
 * `fallback` 在 `onFocus` 那一刻才取，不在构造时：块预览槽建在 `ed`/`mainEd` 初始化之前，
 * 构造期快照拿到的是 undefined，关面回落时才会炸。关面后回落到接手前那台。
 */
const faceEditorSlot = (): {
  onFocus: (editor: BlockEditor) => void
  onBlur: (editor: BlockEditor) => void
  onDispose: (editor: BlockEditor) => void
  /** 写入事务的目标：本面自己指向的那台（没有就回落） */
  target: () => BlockEditor
} => {
  let fallback: BlockEditor | null = null
  let owned: BlockEditor | null = null
  const fallbackAlive = (): BlockEditor => (fallback && fallback.container.isConnected ? fallback : mainEd)
  const release = (editor: BlockEditor): void => {
    if (owned !== editor) return
    owned = null
    if (ed !== editor) return
    ed = fallbackAlive()
    fallback = null
    scheduleBadge()
  }
  return {
    onFocus: (editor) => {
      if (owned === null && ed !== editor) fallback = ed
      owned = editor
      ed = editor
      scheduleBadge()
    },
    // 焦点离开这一面：活动编辑器交回打开前那台（另一面若接了焦点，它自己的 onFocus 马上会覆盖）
    onBlur: release,
    onDispose: (editor) => {
      release(editor)
    },
    target: () => owned ?? fallbackAlive(),
  }
}

/**
 * **按名字落一个页**：地址已经在场就复用它（补 `page` 露面），否则新建。
 *
 * 三个入口共用这一份判据——`@` 的「新建页面」行、搜索面无结果时的「创建」、
 * 「新建页」候选里的新建行。地址全局唯一，任何一处按名字建页都必须先问「这个名字
 * 已经归谁」；分头各写一遍，迟早有一处建出第二个同名块（那个块从此按名字引用不到）。
 *
 * 名字与页同一笔：新建走 `ensurePageInTx`，它用 `mkPageBlock` 造块 ⇒ 地址与正文同名。
 */
const openOrCreatePage = (name: string, mode?: PageMode): void => {
  // 归属还没问过库 ⇒ 问一次再重放（闸的语义见 `core/kb/alias-gate.ts`）
  if (deferAliasGate(kb, name, () => openOrCreatePage(name, mode))) return
  // 名字归一个未装载的块 ⇒ 先装它再重放（装进来后 ensure 复用它、照常打开）
  if (deferUnloadedAlias(kb, name, () => openOrCreatePage(name, mode))) return
  const blocked = aliasClaimBlockReason(kb, name)
  if (blocked) {
    app.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
    return
  }
  let id = ''
  try {
    id = pageDeps.run((tx) => {
      const p = ensurePageInTx(kb, name, tx, (created) => {
        if (mode !== 'document') return
        created.props = { ...(created.props ?? {}), [DOC_MODE_PROP]: true }
        const first = created.children.find((c) => !isDeleted(c))
        if (first) applyStyle(first, 'p')
      })
      if (!p) return ''
      return p.id
    }).result
  } catch (e) {
    // 名字被一个未装载的块占着 ⇒ 不新建；说一句实话
    if (e instanceof AliasClaimError) {
      app.toast(t('ui.toast.aliasUnloaded'), 'warn')
      return
    }
    throw e
  }
  if (id !== '') app.openBlock(id, 'center')
}

/**
 * 搜索面的依赖：tab 宿主与诊断探针共用同一个产地。
 *
 * 这些依赖用闭包/取值函数——`run`／`scheduleSave` 在本节之后才装配（见文件顺序），
 * 调用发生在用户打开搜索面时，不是装配时。
 */
const searchFaceDeps = (): SearchFaceDeps => {
  const slot = faceEditorSlot()

  return {
    kb,
    /**
     * 预览是一台**真编辑器**：它读同一份 store、走同一个写入口、接同一份事件表
     * （右键块菜单 / `#`·`@` 补全 / 引用跳转 / 撞名提示都在里面）。
     * 这些依赖用闭包/取值函数——`run`／`scheduleSave` 在本节之后才装配（见文件顺序）。
     */
    store: blocks,
    write: editorRun(run, slot.target),
    /**
     * `inlineViewBodies=true`：预览画的是**这一块的真实位置**（用户在这里改它），
     * 所以查询块要像正文那样把结果画在自己行下。不传的话，搜到查询块点开只看见
     * 一行名字、看不到结果，也不会有折叠三角（`bodyFoldable` 要求 `viewBody` 在场）。
     */
    wire: (editor, change) => wireViewEditor(editor, change, 'surface', true),
    onFocus: slot.onFocus,
    onBlur: slot.onBlur,
    onDispose: slot.onDispose,
    // 预览里编辑：落盘、刷角标与 tab 标题。**不重跑搜索**（重跑会重排列表、打断这一行的输入）
    onChange: () => {
      syncSections()
      scheduleSave()
      scheduleTabs()
      scheduleBadge()
    },
    // 引擎现取：索引状态会变（ready 才信 FTS，否则扫描降级——面自己把降级说明白）。
    // 工作集模式下「扫描」由服务挡成显式空（不扫工作集给假结果）
    query: (text, limit) => (search ?? { query: async () => ({ hits: [], mode: 'scan' as const }) }).query(text, limit),
    mode: () => (search ?? { mode: () => 'scan' as const }).mode(),
    // 行怎么说与 ⌘K 浮层同一份；OCR 文本取命中批次已预取的同一份缓存
    describe: (hit, term) => describeHit(kb, hit, term, (hash) => ocrTextCache.get(hash)),
    openBlock: (id, place) => app.openBlock(id, place ?? 'center'),
    // 晋升：把词写进 {text} 条件建查询块（与手建同一份创建路径，落森林顶层，一笔回滚）
    promote: (term) => app.createQuery(term, { where: { text: term } }),
    // 无结果的创建入口：找到或创建页（与引用浮层同一条创建路径），建好当场打开
    createPage: openOrCreatePage,
    copyRef: (id) => {
      void registry.invoke('core.editor/copy-block-ref', { blockId: id }, 'surface')
    },
    // 刷新之后说一句（移除了几条 / 失败保留旧结果）：与查询视图同一个出口
    toast: (text, kind) => app.toast(text, kind),
    // 空态「最近更新」：模型直取（修改时间倒序），不经过查询引擎。
    // 只取前 N 块再投影（不先对整片森林排序）：结果与「全量排序后 slice」逐条相同
    recents: (limit) =>
      recentBlocks({ roots: ws.blocks }, limit)
        .map((b) => describeHit(kb, { blockId: b.id, score: 0 }, '', (hash) => ocrTextCache.get(hash)))
        .filter((v): v is HitView => v !== null),
    // 保存的搜索是**库态**：换机器还在、换库不串；只存原始查询串，未来语法原样保存
    savedSearches: () => prefs().savedSearches,
    saveSearch: (query) => {
      const q = query.trim()
      if (q === '') return
      if (prefs().savedSearches.some((s) => s.query === q)) return
      prefs().savedSearches = [
        { id: crypto.randomUUID(), query: q },
        ...prefs().savedSearches,
      ].slice(0, 100)
      scheduleDeviceSave()
    },
    removeSearch: (id) => {
      prefs().savedSearches = prefs().savedSearches.filter((s) => s.id !== id)
      scheduleDeviceSave()
    },
    clearSearches: () => {
      if (prefs().savedSearches.length === 0) return
      prefs().savedSearches = []
      scheduleDeviceSave()
    },
  }
}

/**
 * 中心表面宿主：派生/工具面的 tab 身体住这里（与编辑器二选一可见）。
 * 装配在 chrome 之后（要它的宿主元素）、pages 之前（tab 状态层要经由它切表面）。
 */
/**
 * 更新桥（设置·关于）：桌面宿主才有；web 演示版不画检查按钮。
 * 返回形状由主进程定，这里是 `unknown`，装配层折成面认识的那份事实。
 */
const updatesBridge = (): SettingsFaceDeps['updates'] => {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.updatesStatus || !bridge.updatesCheck) return undefined
  return {
    status: (force) => bridge.updatesStatus!(force) as Promise<SettingsUpdateStatus>,
    check: () => bridge.updatesCheck!() as Promise<SettingsUpdateStatus>,
  }
}

/** 本机接口桥（设置·机器接口）：桌面宿主才有；web 宿主整段不画令牌行。 */
const apiBridge = (): SettingsFaceDeps['api'] => {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.apiInfo || !bridge.apiRotateToken) return undefined
  return {
    info: () => bridge.apiInfo!() as Promise<SettingsApiInfo | null>,
    rotate: () => bridge.apiRotateToken!() as Promise<SettingsApiInfo | null>,
  }
}

const fontsBridge = (): SettingsFaceDeps['listFonts'] => {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.fontsList) return undefined
  return async () => {
    const r = await bridge.fontsList!()
    return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
  }
}

const lanBridge = (): SettingsFaceDeps['lan'] => {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.lanInfo || !bridge.lanSetEnabled) return undefined
  return {
    info: () => bridge.lanInfo!() as Promise<import('./core/kernel/lan.ts').LanAccessInfo | null>,
    setEnabled: (enabled) =>
      bridge.lanSetEnabled!(enabled) as Promise<import('./core/kernel/lan.ts').LanAccessInfo | null>,
  }
}

/* ------------------------------------------------------------ 顶栏更新红点 */

/**
 * 后台检查的结果只留一份：顶栏红点与关于页读同一份事实。
 * 红点只提示**没看过**的版本；打开关于页或点红点把 `updatesSeenVersion` 清到当前版本。
 */
const topbarUpdate = $<HTMLButtonElement>('topbar-update')
let latestUpdateStatus: SettingsUpdateStatus | null = null

function paintUpdateDot(): void {
  const s = latestUpdateStatus
  const show = prefs().updatesAuto
    && s?.state === 'available'
    && typeof s.next === 'string'
    && s.next !== ''
    && s.next !== prefs().updatesSeenVersion
  topbarUpdate.hidden = !show
}

function markUpdateSeen(version: string): void {
  if (version === '' || prefs().updatesSeenVersion === version) return
  prefs().updatesSeenVersion = version
  scheduleDeviceSave()
  paintUpdateDot()
}

function applyUpdateStatus(status: SettingsUpdateStatus): void {
  latestUpdateStatus = status
  paintUpdateDot()
}

function initUpdateUi(): void {
  const bridge = LIBRARY_BRIDGE
  const label = t('ui.topbar.update')
  topbarUpdate.dataset.tip = label
  topbarUpdate.setAttribute('aria-label', label)
  topbarUpdate.addEventListener('click', () => {
    const next = latestUpdateStatus?.next
    if (next) markUpdateSeen(next)
    // 后台已经查到的版本直接走 checkNow 的「发现新版本」弹窗；
    // 没查到就现场查一次，结果仍然由同一个原生框承担。
    void bridge?.updatesCheck?.()
  })
  bridge?.onUpdatesChanged?.((status) => applyUpdateStatus(status as SettingsUpdateStatus))
  const auto = prefs().updatesAuto
  void bridge?.updatesSetAuto?.(auto)
  if (auto) {
    void bridge?.updatesStatus?.(false)
      .then((status) => applyUpdateStatus(status as SettingsUpdateStatus))
      .catch(() => { /* 首屏拿不到状态不影响使用；后台或关于页会再取 */ })
  }
}

if (!IS_CAPTURE) initUpdateUi()

/**
 * 老板键同步：把设备偏好里的 canonical 键形交给主进程注册 globalShortcut。
 * 失败状态留给设置面展示（并 toast 一句）；主进程旧键仍生效所以偏好不跟着改成坏键。
 */
let bossKeyFailedKey: string | null = null
async function syncBossKeyToShell(key: string): Promise<boolean> {
  const apply = LIBRARY_BRIDGE?.bossKeySet
  if (!apply) return false
  const r = (await apply(key).catch(() => null)) as { ok?: unknown } | null
  const ok = r?.ok === true
  bossKeyFailedKey = ok ? null : key
  return ok
}

let quickNoteFailedKey: string | null = null
async function syncQuickNoteKey(key: string): Promise<boolean> {
  const r = (await LIBRARY_BRIDGE?.quickNoteSetKey?.(key).catch(() => null)) as { ok?: unknown } | null | undefined
  const ok = r?.ok === true
  quickNoteFailedKey = ok ? null : key
  return ok
}

/**
 * 后台常驻同步：把设备偏好交给主进程建/收系统托盘。回执必须同时 ok 且 enabled 与请求一致，
 * 防止并发开关时把旧回执当成成功写进偏好。
 */
async function syncBackgroundResidentToShell(enabled: boolean): Promise<boolean> {
  const apply = LIBRARY_BRIDGE?.backgroundSet
  if (!apply) return false
  const r = (await apply(enabled).catch(() => null)) as { ok?: unknown; enabled?: unknown } | null
  return r?.ok === true && r?.enabled === enabled
}

/** 空白页签起步动作：命令表在 core，名字／图标读命令声明、键位提示读绑定表（不抄第二份） */
const newTabDeps = (): NewTabFaceDeps => {
  const hints = keyHints()
  const actions: NewTabActionItem[] = []
  for (const command of NEW_TAB_ACTIONS) {
    const decl = registry.decl(command)
    if (!decl) continue
    const keyHint = hints.get(command)
    actions.push({
      id: command,
      label: decl.title,
      icon: decl.tile?.icon ?? 'lucide:circle-help',
      ...(keyHint !== undefined ? { keyHint } : {}),
    })
  }
  return {
    actions,
    choose: (id) => {
      void registry.invoke(id, {}, 'newtab', uiCtx())
    },
    recent: {
      title: t('ui.tabs.closedGroup'),
      items: tabBar.closedRows().map((row) => ({ id: row.id.slice('closed:'.length), label: row.label, icon: row.icon ?? '', keyHint: row.hint ?? '' })),
      open: (key) => {
        tabBar.reopen(key)
      },
    },
  }
}

/** 设置面的依赖（同搜索面的道理：`run`／`scheduleDeviceSave` 晚于本节 ⇒ 闭包现取） */
const settingsFaceDeps = (): SettingsFaceDeps => ({
  prefs,
  themes: themes.api,
  confirm: (o) => layers.confirm(o),
  ...(plugins ? { plugins: plugins.api } : {}),
  // 版本与平台是应用事实：关于页在更新状态回来之前也要有东西可画
  identity: {
    version: __QUA_VERSION__,
    platform: LIBRARY_BRIDGE?.platform ?? 'web',
    arch: LIBRARY_BRIDGE?.arch,
  },
  updates: updatesBridge(),
  api: apiBridge(),
  lan: lanBridge(),
  ...(fontsBridge() ? { listFonts: fontsBridge()! } : {}),
  patchUpdatesAuto: (auto) => {
    prefs().updatesAuto = auto
    scheduleDeviceSave()
    paintUpdateDot()
    void LIBRARY_BRIDGE?.updatesSetAuto?.(auto)
  },
  patchImageAvif: (on) => {
    if (prefs().imageAvif === on) return
    prefs().imageAvif = on
    scheduleDeviceSave()
  },
  patchCardPrefs: (p) => {
    Object.assign(prefs().cardPrefs, p)
    scheduleDeviceSave()
    cards.retune()
  },
  patchEnterStyle: (style) => {
    if (prefs().enterStyle === style) return
    prefs().enterStyle = style
    scheduleDeviceSave()
  },
  patchMotion: (motion) => {
    if (prefs().motion === motion) return
    prefs().motion = motion
    applyChrome()
    scheduleDeviceSave()
  },
  patchAppearance: (patch) => {
    const p = prefs()
    let changed = false
    if (patch.uiFontFamily !== undefined) {
      const v = normalizeFontFamily(patch.uiFontFamily)
      if (p.uiFontFamily !== v) { p.uiFontFamily = v; changed = true }
    }
    if (patch.uiFontSize !== undefined) {
      const v = normalizeUiFontSize(patch.uiFontSize)
      if (p.uiFontSize !== v) { p.uiFontSize = v; changed = true }
    }
    if (patch.docFontFamily !== undefined) {
      const v = normalizeFontFamily(patch.docFontFamily)
      if (p.docFontFamily !== v) { p.docFontFamily = v; changed = true }
    }
    if (patch.codeFontFamily !== undefined) {
      const v = normalizeFontFamily(patch.codeFontFamily)
      if (p.codeFontFamily !== v) { p.codeFontFamily = v; changed = true }
    }
    if (patch.docFallbackFont !== undefined) {
      const v = normalizeFontFamily(patch.docFallbackFont)
      if (p.docFallbackFont !== v) { p.docFallbackFont = v; changed = true }
    }
    if (patch.docFontSize !== undefined) {
      const v = normalizeDocFontSize(patch.docFontSize)
      if (p.docFontSize !== v) { p.docFontSize = v; changed = true }
    }
    if (patch.docLineHeight !== undefined) {
      const v = normalizeDocLineHeight(patch.docLineHeight)
      if (p.docLineHeight !== v) { p.docLineHeight = v; changed = true }
    }
    if (patch.docParaGap !== undefined) {
      const v = normalizeDocParaGap(patch.docParaGap)
      if (p.docParaGap !== v) { p.docParaGap = v; changed = true }
    }
    if (patch.docShowInfo !== undefined && p.docShowInfo !== patch.docShowInfo) {
      p.docShowInfo = patch.docShowInfo
      changed = true
    }
    if (patch.libraryDoc !== undefined) {
      p.libraryDoc = normalizeLibraryDoc(patch.libraryDoc)
      changed = true
    }
    if (!changed) return
    applyAppearancePrefs(p)
    if (
      patch.docFontFamily !== undefined ||
      patch.codeFontFamily !== undefined ||
      patch.docFallbackFont !== undefined ||
      patch.docFontSize !== undefined ||
      patch.docLineHeight !== undefined ||
      patch.docParaGap !== undefined ||
      patch.docShowInfo !== undefined ||
      patch.libraryDoc !== undefined
    ) {
      refreshAppearanceInLiveEditors()
    }
    scheduleDeviceSave()
  },
  setTabBarSide: (side) => tabBar.setSide(side),
  setDockRail: (mode) => {
    prefs().dockRail = mode
    renderDocks()
    scheduleDeviceSave()
  },
  setLibraryThemeDefault: (variant, themeId) => {
    prefs().libraryTheme = { ...prefs().libraryTheme, [variant]: themeId }
    scheduleDeviceSave()
    applyChrome()
  },
  followLibraryTheme: (variant) => {
    prefs().themeCustomized = { ...prefs().themeCustomized, [variant]: false }
    if (variant === 'light') prefs().lightTheme = DEFAULT_LIGHT_THEME_ID
    else prefs().darkTheme = DEFAULT_DARK_THEME_ID
    scheduleDeviceSave()
    applyChrome()
  },
  patchLinkTitleOnPaste: (on) => {
    if (prefs().linkTitleOnPaste === on) return
    prefs().linkTitleOnPaste = on
    scheduleDeviceSave()
  },
  patchLinkFavicons: (on) => {
    if (prefs().linkFavicons === on) return
    prefs().linkFavicons = on
    scheduleDeviceSave()
    syncAllLinkFavicons()
  },
  // 后台常驻（设备态）：先让主进程托盘创建/撤销成功再写偏好；失败保留原值并 toast
  patchBackgroundResident: LIBRARY_BRIDGE?.backgroundSet
    ? async (on: boolean) => {
        const ok = await syncBackgroundResidentToShell(on)
        if (!ok) {
          if (on) app.toast(t('ui.settings.backgroundResidentFailed'), 'warn')
          return false
        }
        prefs().backgroundResident = on
        scheduleDeviceSave()
        return true
      }
    : undefined,
  patchDebugOverlay: (on) => {
    if (prefs().debugOverlay === on) return
    prefs().debugOverlay = on
    applyDebugOverlay()
    scheduleDeviceSave()
  },
  // 老板键（设备态）：先让主进程注册成功再写偏好；失败保留旧键并 toast（不静默）
  patchBossKey: LIBRARY_BRIDGE?.bossKeySet
    ? async (key: string) => {
        const ok = await syncBossKeyToShell(key)
        if (!ok) {
          app.toast(t('ui.settings.bossKeyFailed', { key: keyLabel(key, isMac()) }), 'warn')
          return false
        }
        prefs().bossKey = key
        scheduleDeviceSave()
        return true
      }
    : undefined,
  // 只把「当前偏好那颗键注册失败」标在设置面上：换键失败时旧键仍生效，不该说旧键未生效
  bossKeyRegisterFailed: () => bossKeyFailedKey === prefs().bossKey,
  ...(LIBRARY_BRIDGE?.quickNoteSetKey
    ? {
        patchQuickNoteKey: async (key: string) => {
          if (!(await syncQuickNoteKey(key))) {
            app.toast(t('ui.settings.bossKeyFailed', { key: keyLabel(key, isMac()) }), 'warn')
            return false
          }
          prefs().quickNoteKey = key
          scheduleDeviceSave()
          return true
        },
        quickNoteRegisterFailed: () => quickNoteFailedKey === prefs().quickNoteKey,
      }
    : {}),
  markUpdateSeen: (version) => markUpdateSeen(version),
  /**
   * 日记日期写法（设备态）：先定模块级投影，再把**屏幕上现存的**日期投影重画一遍。
   *
   * 不重载窗口：日期行不是命令表，改一处显示不需要重新 import；而正文、侧槽、
   * 标题是三个各自持有 DOM 的读者，缺一个就会停在旧写法（分区重画，别指望下一帧）。
   */
  patchJournalDateFormat: (pattern) => {
    const next = pattern.trim()
    if (prefs().journalDateFormat === next) return
    prefs().journalDateFormat = next
    setJournalDateFormat(next)
    scheduleDeviceSave()
    mainEd.applyWindow()
    renderDocks()
    syncCrumbs()
    panels?.refreshMountSummaries()
  },
  patchCalendarDisplay: (patch) => {
    const next = normalizeCalendarDisplay({ ...prefs().calendar, ...patch })
    if (sameValue(next, prefs().calendar)) return
    prefs().calendar = next
    setCalendarDisplayPrefs(next)
    scheduleDeviceSave()
    renderDocks()
  },
  invoke: (name, args) => {
    void registry.invoke(name, args, 'settings')
  },
  // 设置面每次打开都重建动作表（自动化增删改后清单与解析同步）
  refreshKeyActions: () => setKeyActions(buildKeyActions()),
  patchKeys,
  toast: (text, kind) => app.toast(text, kind),
  // 同步配置（库态）：装配层给，面不认识存储
  createSyncPanel: () => new SyncConfigPanel(syncConfigBase()),
  // 模型配置（设备态）：密钥走主进程钥匙串，面只问「有没有」
  createAiPanel: (openMachineSettings) => new AiConfigPanel({ ...aiConfigBase(), openMachineSettings }),
})

/**
 * **AI 配置面板的依赖**（设备态）。
 *
 * 配置住 `prefs.ai`（不含密钥）；密钥走主进程：写入是 `aiSetSecret`，读面只有
 * 「有没有」。于是这个面板**在类型上就拿不到密钥**——不需要靠自觉。
 */
const AI_MCP_PROBE_STATES = new Set(['ok', 'auth', 'http', 'timeout', 'network', 'bad-response'])

function sanitizeMcpProbe(raw: unknown): McpProbeView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, state: 'network', message: 'probe failed' }
  }
  const o = raw as Record<string, unknown>
  const state = typeof o.state === 'string' && AI_MCP_PROBE_STATES.has(o.state)
    ? (o.state as McpProbeView['state'])
    : 'bad-response'
  const status = typeof o.status === 'number' && Number.isFinite(o.status) ? Math.trunc(o.status) : undefined
  const serverName = typeof o.serverName === 'string' && o.serverName.trim() !== '' ? o.serverName.trim().slice(0, 80) : undefined
  const message = typeof o.message === 'string' && o.message.trim() !== '' ? o.message.trim().slice(0, 240) : undefined
  return {
    ok: o.ok === true && state === 'ok',
    state,
    ...(status !== undefined ? { status } : {}),
    ...(serverName !== undefined ? { serverName } : {}),
    ...(message !== undefined ? { message } : {}),
  }
}

const WEB_TOOL_ERROR_CODES = new Set([
  'not-configured',
  'no-key',
  'bad-args',
  'bad-url',
  'blocked-host',
  'unsupported',
  'timeout',
  'network',
  'http',
  'bad-response',
  'redirect-limit',
])

const WEB_SEARCH_PROVIDERS_SET = new Set<WebSearchProvider>(['tavily', 'brave', 'searxng', 'custom'])

function sanitizeWebTestResult(raw: unknown): WebSearchOutcome {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: { code: 'network', message: 'web test failed' } }
  }
  const o = raw as Record<string, unknown>
  if (o.ok === true && Array.isArray(o.results)) {
    const results: { title: string; url: string; snippet: string }[] = []
    for (const item of o.results.slice(0, 10)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const r = item as Record<string, unknown>
      if (typeof r.title !== 'string' || typeof r.url !== 'string') continue
      results.push({
        title: r.title.slice(0, 200),
        url: r.url.slice(0, 2048),
        snippet: typeof r.snippet === 'string' ? r.snippet.slice(0, 500) : '',
      })
    }
    return {
      ok: true,
      provider: typeof o.provider === 'string' && WEB_SEARCH_PROVIDERS_SET.has(o.provider as WebSearchProvider)
        ? (o.provider as WebSearchProvider)
        : 'custom',
      query: typeof o.query === 'string' ? o.query.slice(0, 500) : '',
      results,
      untrusted: true,
    }
  }
  const err = o.error && typeof o.error === 'object' && !Array.isArray(o.error)
    ? (o.error as Record<string, unknown>)
    : {}
  const code = typeof err.code === 'string' && WEB_TOOL_ERROR_CODES.has(err.code) ? err.code : 'bad-response'
  const message = typeof err.message === 'string' ? err.message.slice(0, 300) : 'web test failed'
  return {
    ok: false,
    error: { code: code as Extract<WebSearchOutcome, { ok: false }>['error']['code'], message },
  }
}

function syncAiWebConfig(): void {
  LIBRARY_BRIDGE?.aiWebConfig?.(prefs().ai.web)
}

function quotaFallback(
  checkedAt: string,
  reason: QuotaUnavailableReason,
  code: QuotaUnavailableCode,
): QuotaSnapshot {
  return (
    normalizeQuotaSnapshot({ checkedAt, windows: [], unavailable: { reason, code } }) ?? {
      checkedAt,
      windows: [],
      unavailable: { reason, code },
    }
  )
}

async function readQuotaForConfig(cfg: AiConfig): Promise<QuotaSnapshot> {
  const nowIso = () => new Date().toISOString()
  if (cfg.agent === undefined) {
    return quotaFallback(nowIso(), 'unsupported', 'http-provider')
  }
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.aiQuotaRead) {
    return quotaFallback(nowIso(), 'unsupported', 'no-bridge')
  }
  const command = prefs().ai.cliAgents?.[cfg.agent]?.command?.trim()
  const raw = await bridge
    .aiQuotaRead({
      configId: cfg.id,
      agent: cfg.agent,
      ...(command ? { command } : {}),
    })
    .catch(() => null)
  return normalizeQuotaSnapshot(raw) ?? quotaFallback(nowIso(), 'probeFailed', 'unexpected')
}

function syncDelegationPreference(wasEnabled: boolean, enabled: boolean): void {
  if (wasEnabled === enabled) return
  if (!enabled && desktopLibraryId !== '') {
    void LIBRARY_BRIDGE?.aiDelegationDisable?.({ libraryId: desktopLibraryId }).catch(() => null)
  }
  assistantHolder.current?.delegationPreferenceChanged()
}

async function checkAcpConnection(instance: AcpRegistryInstance, methodId?: string) {
  const bridge = LIBRARY_BRIDGE
  const pending = methodId === undefined
    ? bridge?.aiAcpProbe?.(instance)
    : bridge?.aiAcpAuthenticate?.(instance, methodId)
  return sanitizeAcpProbeResult(await pending?.catch(() => null))
}

const aiConfigBase = (): AiConfigDeps => ({
  ai: () => prefs().ai,
  saveAi: (next) => {
    const wasDelegation = prefs().ai.delegation === true
    const synced = syncAcpConfigs(next)
    prefs().ai = synced
    scheduleDeviceSave()
    assistantHolder.current?.refresh()
    LIBRARY_BRIDGE?.aiWebConfig?.(synced.web)
    syncAcpRegistryToMain()
    syncDelegationPreference(wasDelegation, synced.delegation === true)
  },
  skills: () => skillsSnapshotNow(),
  refreshSkills: () => refreshFileSkillScan(),
  loadSkillBody: (skill) => loadSkillBodyFor(skill),
  locateBlock: (id) => {
    app.openBlock(id, 'center')
  },
  mcpProbe: async (server) => {
    const clean = normalizeExternalMcpServer(server)
    if (!clean) return { ok: false, state: 'bad-response', message: 'invalid server config' }
    const raw = await LIBRARY_BRIDGE?.aiMcpProbe?.(clean).catch(() => null)
    return sanitizeMcpProbe(raw)
  },
  webTest: async (cfg, query) => {
    const clean = normalizeWebPrefs(cfg)
    if (!clean) return { ok: false, error: { code: 'bad-args', message: 'invalid web config' } }
    const raw = await LIBRARY_BRIDGE?.aiWebTest?.({ web: clean, query }).catch(() => null)
    return sanitizeWebTestResult(raw)
  },
  hasSecret: async (configId) => {
    let r: unknown
    try {
      r = await LIBRARY_BRIDGE?.aiHasSecret?.(configId)
    } catch {
      throw new Error('ai-secret-status-unavailable')
    }
    if (
      r !== null &&
      typeof r === 'object' &&
      (r as { ok?: unknown }).ok === true &&
      typeof (r as { has?: unknown }).has === 'boolean'
    ) {
      return (r as { has: boolean }).has
    }
    throw new Error('ai-secret-status-unavailable')
  },
  setSecret: async (configId, secret) => {
    if (!LIBRARY_BRIDGE?.aiSetSecret) return { ok: false }
    const r = (await LIBRARY_BRIDGE.aiSetSecret(configId, secret).catch(() => null)) as { ok?: boolean } | null
    return { ok: r?.ok === true }
  },
  probe: async (cfg) => {
    if (!LIBRARY_BRIDGE?.aiProbe) return { ok: false, reason: 'no-config' }
    if (cfg.protocol !== undefined && !isAiHttpProtocol(cfg.protocol)) return { ok: false, reason: 'bad-args' }
    const r = (await LIBRARY_BRIDGE.aiProbe({
      id: cfg.id,
      baseUrl: cfg.baseUrl,
      ...(cfg.model !== undefined ? { model: cfg.model } : {}),
      ...(cfg.protocol !== undefined ? { protocol: cfg.protocol } : {}),
    }).catch(() => null)) as
      | { ok?: boolean; models?: string[]; reason?: string }
      | null
    if (!r) return { ok: false, reason: 'network' }
    return r.ok === true ? { ok: true, models: r.models ?? [] } : { ok: false, reason: r.reason }
  },
  toast: (text, kind) => app.toast(text, kind),
  confirm: (o) => layers.confirm(o),
  newId: () => uuidv7Hex(),
  aiRecipes: () => prefs().aiRecipes,
  saveAiRecipes: (next) => {
    prefs().aiRecipes = [...next]
    scheduleDeviceSave()
  },
  aiMenuRecipes: () => prefs().aiMenuRecipes,
  saveAiMenuRecipes: (ids) => {
    prefs().aiMenuRecipes = [...ids]
    scheduleDeviceSave()
  },
  defaultModel: () => prefs().ai.defaultModel,
  saveDefaultModel: (pick) => {
    prefs().ai = withAssistantDefaultModel(prefs().ai, pick)
    scheduleDeviceSave()
    assistantHolder.current?.refresh()
    LIBRARY_BRIDGE?.aiWebConfig?.(prefs().ai.web)
  },
  recentModels: () => prefs().ai.recentModels ?? [],
  recipeModel: (recipeId) => prefs().ai.recipeModels?.[recipeId],
  saveRecipeModel: (recipeId, pick) => {
    const recipeModels = { ...(prefs().ai.recipeModels ?? {}) }
    if (pick === undefined) delete recipeModels[recipeId]
    else recipeModels[recipeId] = pick
    prefs().ai = {
      ...prefs().ai,
      ...(Object.keys(recipeModels).length > 0 ? { recipeModels } : {}),
      ...(pick?.model
        ? { recentModels: noteRecentModel(prefs().ai.recentModels, `${pick.configId}:${pick.model}`) }
        : {}),
    }
    if (Object.keys(recipeModels).length === 0) delete (prefs().ai as { recipeModels?: unknown }).recipeModels
    scheduleDeviceSave()
  },
  newRecipeId: () => uuidv7Hex(),
  openDirMenu: (o) => openDirMenu(layers, o),
  aiAuthMode: () => prefs().ai.authMode === 'off' ? 'off' : 'ask',
  saveAiAuthMode: (next) => {
    prefs().ai = { ...prefs().ai, authMode: next }
    scheduleDeviceSave()
  },
  /**
   * 这一页要不要画：**看探针**，不看对话。
   *
   * 配置页要做的事只有「填、测、拉列表」——都走 `aiProbe`。要求 `aiChat` 会把它
   * 卡成一个更严的门：宿主只要没有对话口，连配置都填不了，而配置本身不含任何调用。
   */
  available: () => LIBRARY_BRIDGE?.aiProbe !== undefined,
  agentsSupported: () => LIBRARY_BRIDGE?.aiAgentsDetect !== undefined,
  readQuota: readQuotaForConfig,
  detectAgents: async (overrides, options) => {
    const bridge = LIBRARY_BRIDGE
    if (!bridge?.aiAgentsDetect) return []
    const raw = await bridge.aiAgentsDetect(overrides ?? {}, options?.force === true).catch(() => null)
    return sanitizeAgentDetections(raw)
  },
  loginAgent: async (id, command) => {
    const bridge = LIBRARY_BRIDGE
    if (!bridge?.aiAgentLogin) return { ok: false, state: 'failed', reason: 'open-terminal-failed' }
    const raw = await bridge.aiAgentLogin(id, command).catch(() => null)
    return sanitizeAgentLoginResult(raw)
  },
  loadAcpCatalog: async () => {
    if (!LIBRARY_BRIDGE?.aiAcpCatalog) return { ok: false, reason: 'unsupported' }
    return LIBRARY_BRIDGE.aiAcpCatalog().catch(() => ({ ok: false, reason: 'network' } as const))
  },
  probeAcpInstance: instance => checkAcpConnection(instance),
  authenticateAcpInstance: (instance, methodId) => checkAcpConnection(instance, methodId),
  openMenu: (rows, onPick, title, keepOpen) => {
    layers.openMenu({ rows, title, onPick, anchor: null, width: MENU_WIDTHS.standard, searchable: false, focusSearch: false, keepOpen })
    return { setRows: (next) => layers.setRows(next) }
  },
  propertyDefs: () => kb.propDefs().map((d) => ({ id: d.id, label: displayNameOf(d) })),
  pickIcon: (anchor, current, onPick, trigger) =>
    panels.propDeps(() => undefined).pickIcon(anchor, current, onPick, trigger),
})
function syncAcpRegistryToMain(): void {
  const instances = prefs().ai.acpInstances ?? []
  const pending = LIBRARY_BRIDGE?.aiAcpRegistrySync?.(instances)
  if (pending) void pending.catch(() => null)
}

let cliAgentBootSynced = false
/** 启动后后台检测一次 CLI Agent，让助手与默认模型立即看到已登录的 Agent；失败只会清掉旧配置 */
async function syncCliAgentsOnBoot(): Promise<void> {
  if (cliAgentBootSynced) return
  cliAgentBootSynced = true
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.aiAgentsDetect) return
  const overrides: Record<string, string> = {}
  for (const [id, pref] of Object.entries(prefs().ai.cliAgents ?? {})) {
    if (isCliAgentId(id) && pref?.command) overrides[id] = pref.command
  }
  const raw = await bridge.aiAgentsDetect(overrides).catch(() => null)
  const next = syncAgentConfigs(prefs().ai, sanitizeAgentDetections(raw))
  if (!sameValue(next.configs, prefs().ai.configs)) {
    prefs().ai = next
    scheduleDeviceSave()
    assistantHolder.current?.refresh()
  }
}

function aiRecipeFor(recipeId?: string): AiRecipe | null {
  return resolveAiRecipe(prefs().aiRecipes, recipeId ?? 'builtin/organize')
}

function aiRecipeValues(ids: readonly string[], candidates?: AiApplyCandidates, recipe?: AiRecipe): AiRecipeValues {
  const limits: ReadLimits = {
    maxDepth: recipe?.context.children === false ? 0 : 1,
    maxValues: 50,
  }
  const reads = ids.map((id) => ({
    id,
    result: readBlockTree(kb, [id], limits),
  }))
  const properties: Record<string, unknown> = {}
  for (const id of recipe?.context.properties ?? []) {
    for (const { result } of reads) {
      const field = result.value[0]?.view.fields.find((item) => item.propId === id && item.filled)
      if (field && field.value !== undefined) {
        properties[id] = field.value
        break
      }
    }
  }
  // 只喂这份配方允许范围需要的候选：图标配方不该看到全库标签表/字段定义
  const sources = capabilitySources(recipe?.allow)
  return {
    blocks: reads.map(({ id, result }) => {
      const node = result.value[0]
      const block = kb.get(id)
      return {
        id,
        text: node?.view.text ?? (block ? authoredTextOf(block) : ''),
        children: node?.children.map((child) => child.view.text) ?? (block?.children ?? []).map((child) => authoredTextOf(child)),
      }
    }),
    candidates: candidates
      ? {
          ...(sources.has('tags') ? { tags: candidates.tags } : {}),
          ...(sources.has('blockTags') ? { blockTags: candidates.blockTags } : {}),
          ...(sources.has('propDefs') ? { properties: candidates.propDefs } : {}),
        }
      : undefined,
    properties,
  }
}

/**
 * 一份候选目录：标签表、每块现有标签、字段定义。步骤与文本配方共用同一份装配——
 * 文本配方的「候选」开关和完整提示词的 `{{candidates}}` 都从这里取数据。
 */
function buildAiCandidates(items: readonly { id: string }[]): AiStepCandidates {
  const tags = allTags(ws.blocks)
    .map((b) => ({ id: b.id, name: displayNameOf(b) }))
    .filter((x) => x.name !== '')
  const tagName = new Map(tags.map((t) => [t.id, t.name]))
  return {
    tags,
    blockTags: items.map((i) => {
      const raw = kb.get(i.id)?.props?._tags
      const current = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
      return { blockId: i.id, tags: current.map((id) => ({ id, name: tagName.get(id) ?? id })) }
    }),
    propDefs: kb.propDefs().map((d) => ({
      id: d.id,
      label: displayNameOf(d),
      kind: propKindOf(d),
      choices: choicesOf(d).map((c) => ({ id: c.id, label: c.label })),
    })),
  }
}

/** 送进模型的目标：先丢掉没有内容的块，再按预算截断。三条入口共用同一顺序。 */
function aiPromptItems(ids: readonly string[]): { id: string; text: string }[] {
  return ids
    .map((id) => ({ id, text: app.blockPromptText(id) }))
    .filter((i) => i.text.trim() !== '')
}

/** 预算里的块数是硬上限：只问前 N 块，计数与预览也按同一份。 */
function aiCap<T>(items: readonly T[], recipe: AiRecipe): T[] {
  return items.slice(0, Math.max(1, Math.floor(recipe.budget.maxBlocks)))
}

function renderRecipeOrToast(recipe: AiRecipe, values: AiRecipeValues): { system: string; user: string } | null {
  try {
    return renderAiRecipePrompt(recipe, values)
  } catch {
    app.toast(t('ui.ai.recipeInvalid', { issues: 'render' }), 'warn')
    return null
  }
}

type AiChatFn = NonNullable<LibraryBridge['aiChat']>
type AiChatResult = { ok?: boolean; text?: string; reason?: string; usage?: AiUsageTokens; session?: unknown } | null

/** 问模型一次并收成统一形状：步骤管道要 JSON、文本管道要原文，差别只在 `json` 这一个开关 */
function makeAiChat(
  aiChat: AiChatFn,
  target: NonNullable<ReturnType<typeof resolveAiTarget>>,
  runId?: string,
  intent?: AssistantAgentIntent,
): (
  system: string,
  user: string,
  json: boolean,
  reasoning?: string,
  mcpScope?: 'none' | 'read' | 'write',
  images?: readonly { mime: string; dataUrl: string }[],
  stream?: boolean,
  proposal?: boolean,
  nativeSession?: AgentNativeSessionRequest,
  carryover?: { libraryId: string; conversationId: string },
  delegation?: { sessionId: string; libraryId: string; allow: boolean; parentSessionId?: string; parentTaskId?: string },
  context?: string,
) => Promise<AiChatResult> {
  return async (system, user, json, reasoning, mcpScope, images, stream, proposal, nativeSession, carryover, delegation, context) => {
    const ai = prefs().ai
    const raw: unknown = await aiChat({
      ...(runId ? { runId } : {}),
      ...(stream === true ? { stream: true } : {}),
      configId: target.config.id,
      baseUrl: target.config.baseUrl,
      protocol: target.config.protocol ?? 'chat-completions',
      model: target.model,
      system: prependGlobalSystemPrompt(ai.globalSystemPrompt, system),
      user,
      ...(context !== undefined && context !== '' ? { context } : {}),
      json,
      ...(reasoning ? { reasoning } : {}),
      ...(intent?.mode ? { mode: intent.mode } : {}),
      ...(mcpScope ? { mcpScope } : {}),
      ...(proposal === true ? { proposal: true } : {}),
      ...(images?.length ? { images: images.map(image => ({ ...image })) } : {}),
      ...(nativeSession !== undefined ? { nativeSession } : {}),
      ...(carryover !== undefined ? { carryover } : {}),
      ...(delegation !== undefined
        ? {
            libraryId: delegation.libraryId,
            assistantSessionId: delegation.sessionId,
            ...(delegation.allow ? { delegation: true } : {}),
            ...(delegation.parentSessionId !== undefined && delegation.parentSessionId !== delegation.sessionId
              ? {
                  parentSessionId: delegation.parentSessionId,
                  ...(delegation.parentTaskId !== undefined ? { parentTaskId: delegation.parentTaskId } : {}),
                }
              : {}),
          }
        : {}),
      ...(target.config.acpInstanceId ? { acpInstanceId: target.config.acpInstanceId } : {}),
      ...(target.config.agent ? { agent: target.config.agent } : {}),
      ...(target.config.agent && ai.cliAgents?.[target.config.agent]?.command
        ? { command: ai.cliAgents[target.config.agent]!.command }
        : {}),
      ...(ai.web ? { web: ai.web } : {}),
      ...(ai.mcpServers?.length ? { externalMcp: ai.mcpServers } : {}),
    }).catch(() => null)
    if (raw === null || typeof raw !== 'object') return null
    const r = raw as { ok?: unknown; text?: unknown; reason?: unknown; usage?: unknown; session?: unknown }
    const usage = normalizeAiUsage(r.usage)
    return {
      ok: typeof r.ok === 'boolean' ? r.ok : undefined,
      text: typeof r.text === 'string' ? r.text : undefined,
      reason: typeof r.reason === 'string' ? r.reason : undefined,
      ...(usage ? { usage } : {}),
      ...(r.session !== undefined ? { session: r.session } : {}),
    }
  }
}

let fileSkillScan: AgentSkillFileScanResult = EMPTY_AGENT_SKILL_FILE_SCAN
let fileSkillScanInflight: { libraryId: string; promise: Promise<void> } | null = null
let fileSkillScanSeq = 0

/** 实时技能快照：笔记块技能＋本机约定目录扫描缓存；偏好与库变更现读。 */
function skillsSnapshotNow(): AgentSkillsSnapshot {
  return agentSkillsSnapshot(ws.blocks, kb.propDefs(), prefs().ai.skills, fileSkillScan)
}

/** 经主进程桥重扫文件系统技能（web 无桥时只用当前缓存/块技能），返回合并快照。 */
async function refreshFileSkillScan(): Promise<AgentSkillsSnapshot> {
  const bridge = LIBRARY_BRIDGE
  if (bridge?.aiScanSkills) {
    const libraryId = desktopLibraryId
    if (!fileSkillScanInflight || fileSkillScanInflight.libraryId !== libraryId) {
      const seq = ++fileSkillScanSeq
      let promise!: Promise<void>
      promise = bridge.aiScanSkills({ libraryId })
        .then((raw) => {
          if (seq !== fileSkillScanSeq || libraryId !== desktopLibraryId) return
          fileSkillScan = sanitizeAgentSkillFileScan(raw)
        })
        .catch(() => {})
        .finally(() => {
          if (fileSkillScanInflight?.promise === promise) fileSkillScanInflight = null
        })
      fileSkillScanInflight = { libraryId, promise }
    }
    await fileSkillScanInflight.promise
  }
  return skillsSnapshotNow()
}

/** 按需读取当前库块技能/内置技能正文；文件技能经主进程按 id 校验来源与路径后读取 */
async function loadSkillBodyFor(skill: AgentSkill): Promise<SkillBodyResult | null> {
  const source = agentSkillSource(skill)
  const current = () => skillsSnapshotNow().skills.find((item) => item.id === skill.id && agentSkillSource(item) === source)
  if (source === 'builtin') return current() ? builtinSkillBody(skill) : null
  if (source === 'block') {
    const entry = current()
    return entry ? blockSkillBody(ws.blocks, entry) : null
  }
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.aiReadSkillBody) return null
  if (!current()) return null
  const libraryId = desktopLibraryId
  const scan = fileSkillScan
  const raw = await bridge.aiReadSkillBody({ source, id: skill.id, libraryId }).catch(() => null)
  if (libraryId !== desktopLibraryId || scan !== fileSkillScan) return null
  if (!current()) return null
  return sanitizeAgentSkillBodyRead(raw, { source, id: skill.id })
}

/**
 * 文本配方的落点：生成文本成为目标块的**最后一个子块**（摘要在摘录之后进来，
 * 不插队到子块中间）。写走 `runTx` 同一口，撤销与手动新建子块同路。
 */
function insertAiTextAsChild(parentId: string, text: string): boolean {
  const parent = kb.get(parentId)
  if (!parent) return false
  const at = parent.children.length
  const block = mkBlock(text)
  runTx((tx) => tx.insert(block, parentId, at))
  repaintBlock(parentId)
  app.toast(t('ui.ai.text.inserted'), 'ok')
  return true
}

/* Event hits are queued until after startup; the network call happens only after explicit confirmation. */
function queueAiRecipeHit(hit: { ruleId: string; recipeId: string; targetIds: string[] }): void {
  if (prefs().ai.authMode === 'off') return
  aiRecipeHitQueue.push({ ...hit, targetIds: [...hit.targetIds] })
  if (aiRecipeHitTimer !== null) return
  aiRecipeHitTimer = window.setTimeout(() => {
    aiRecipeHitTimer = null
    flushAiRecipeHits()
  }, 0)
}

function flushAiRecipeHits(): void {
  while (aiRecipeHitQueue.length > 0) {
    const hit = aiRecipeHitQueue.shift()!
    const rule = kb.get(hit.ruleId)
    const recipe = resolveAiRecipe(prefs().aiRecipes, hit.recipeId)
    if (!rule || !recipe) {
      app.toast(t('ui.ai.eventNoRecipe'), 'warn')
      continue
    }
    // 预算与空内容在同一处收口：确认卡上看到的块数就是真正会发送的块数
    const targetIds = aiCap(aiPromptItems(hit.targetIds), recipe).map((i) => i.id)
    if (targetIds.length === 0) {
      app.toast(t('ui.ai.steps.noContent'), 'info')
      continue
    }
    const values = aiRecipeValues(targetIds, undefined, recipe)
    const preview = renderRecipeOrToast(recipe, values)
    if (!preview) continue
    const body = [
      t('ui.ai.eventConfirmBody', {
        rule: automationName(rule),
        n: String(targetIds.length),
        recipe: aiRecipeLabel(recipe),
      }),
      values.blocks.map((b) => b.text).filter((x) => x !== '').join('\n\n'),
      preview.system,
      preview.user,
    ].join('\n\n')
    layers.confirm({
      title: t('ui.ai.eventConfirmTitle'),
      body,
      confirmLabel: t('ui.ai.eventConfirmApply'),
      onConfirm: () => {
        app.openAiRecipeSteps(targetIds, hit.recipeId)
        window.setTimeout(flushAiRecipeHits, 0)
      },
    })
    break
  }
}

/** 同步失败的原因码 → 一句人话；认不出的原样给（不猜） */
function syncReasonText(code: string | undefined): string {
  switch (code) {
    case 'auth':
      return t('ui.sync.err.auth')
    case 'not-found':
      return t('ui.sync.err.notFound')
    case 'network':
      return t('ui.sync.err.network')
    case 'throttled':
      return t('ui.sync.err.throttled')
    case 'full':
      return t('ui.sync.err.full')
    case 'folder-missing':
      return t('ui.sync.err.folderMissing')
    case 'folder-readonly':
      return t('ui.sync.err.folderReadonly')
    case 'bad-meta':
      return t('ui.sync.joinErr.wrongKey')
    case 'locked':
      return t('ui.sync.hint.locked')
    case 'no-target':
      return t('ui.sync.hint.noTarget')
    case 'incomplete':
    case 'target-incomplete':
    case 'no-library':
      return t('ui.sync.hint.incomplete')
    default:
      return code ?? ''
  }
}

/**
 * **同步状态缓存**（渲染层）。
 *
 * 为什么缓存：`facts()` 在每次重画时被调，而问主进程是异步的。
 * 缓存让「画」保持同步；刷新由动作与打开面触发。
 *
 * 三个字段各答一问：有没有钥匙状态、解开了没有、钥匙串是不是真的在加密。
 */
const syncStatusCache: {
  hasKeyState: boolean
  unlocked: boolean
  lastSyncAt: number | null
  keychainSecure: boolean
  /** 加密代数（与主进程同源；两边不一致会让 AAD 不匹配、密文静默解不开） */
  epoch: number
  /** 「加入已有库」还没完成第一次 bootstrap（主进程的标记文件） */
  joinPending: boolean
  /** 逻辑库 id（跨机稳定）；没问到 ⇒ `null` */
  logicalId: string | null
  /** 这个库实例的写入者 id（日志前缀／HLC；主进程 status 给，跨重启稳定） */
  writerId: string | null
  /** 在用哪种存储；没选 ⇒ `null` */
  targetKind: TargetKind | null
  /** 配置是否完整（字段齐 ＋ 需要的密钥在本机钥匙串里） */
  targetComplete: boolean
  /** 同步页要读的一份：每种存储填过什么、哪几种有密钥、自动同步开没开 */
  target: SyncTargetView | null
} = {
  hasKeyState: false,
  unlocked: false,
  lastSyncAt: null,
  keychainSecure: true,
  epoch: 1,
  joinPending: false,
  logicalId: null,
  writerId: null,
  targetKind: null,
  targetComplete: false,
  target: null,
}

/**
 * **同步的运行态**（不落盘）：在不在跑、上一次的结果。
 *
 * 顶栏指示器要它；重开窗口就回到「还没试过」——失败原因不是持久事实。
 */
type SyncOutcome = { ok: true; packs: number; conflicts: number } | { ok: false; reason: string }
const syncRuntime: {
  busy: boolean
  /** 在跑的这一轮是自动的（不转圈、不打扰） */
  quiet: boolean
  current: Promise<SyncOutcome> | null
  lastResult: { ok: boolean; reason?: string } | null
  /** 还有几台设备的改动没送齐（网盘乱序送到） */
  waiting: number
} = { busy: false, quiet: false, current: null, lastResult: null, waiting: 0 }

/** 每种存储的节奏：文件夹是本地读写，不花钱；WebDAV 多半按请求数限流 */
const SYNC_PACE: Record<TargetKind, { gap: number; pull: number }> = {
  folder: { gap: 20_000, pull: 60_000 },
  s3: { gap: 20_000, pull: 3 * 60_000 },
  webdav: { gap: 90_000, pull: 5 * 60_000 },
}

/** 正在组字 ⇒ 无穷近；否则是上次按键／点按的时刻 */
let lastInputAt = 0
let composingText = false
for (const type of ['keydown', 'pointerdown', 'input'] as const) {
  window.addEventListener(type, () => (lastInputAt = Date.now()), { capture: true, passive: true })
}
window.addEventListener('compositionstart', () => (composingText = true), true)
window.addEventListener(
  'compositionend',
  () => {
    composingText = false
    lastInputAt = Date.now()
  },
  true,
)

/** 把拉下来的内容写进库时不算「用户改了东西」，否则拉一次就会多推一轮 */
let applyingRemote = false
const autoSync = createAutoSync({
  pace: () => {
    if (IS_CAPTURE) return null
    const kind = syncStatusCache.targetKind
    if (kind === null || !syncStatusCache.targetComplete || !syncStatusCache.unlocked) return null
    return syncStatusCache.target?.auto === false ? null : SYNC_PACE[kind]
  },
  run: () => runSyncTracked('quiet'),
  idleFor: () => (composingText ? 0 : Date.now() - lastInputAt),
})
window.addEventListener('focus', () => autoSync.wake())
window.addEventListener('online', () => autoSync.wake())
window.addEventListener('blur', () => autoSync.leaving())
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') autoSync.leaving()
})

/** 同步推导所需的事实（配置面板、顶栏指示器、阶段推导共用一份） */
function syncFacts(): SyncFacts {
  const bridge = LIBRARY_BRIDGE
  if (bridge?.syncStatus === undefined) {
    return { hasTarget: false, targetComplete: false, hasKeyState: false, unlocked: false }
  }
  const status = syncStatusCache
  return {
    hasTarget: status.targetKind !== null,
    targetComplete: status.targetComplete,
    hasKeyState: status.hasKeyState,
    unlocked: status.unlocked,
  }
}

/** 顶栏指示器要的一屏事实（纯判据 ＋ 浮层三行） */
function syncChromeFacts(): SyncChromeFacts {
  const facts = syncFacts()
  const phase = syncPhaseOf(facts)
  const state = syncIndicatorOf({
    phase: phase.phase,
    // 有同步意图才占顶栏：选过存到哪 / 有钥匙 / 同步过，三类都算「已经在用」
    hasIntent: facts.hasTarget || facts.hasKeyState || syncStatusCache.lastSyncAt !== null,
    hasBridge: LIBRARY_BRIDGE?.syncStatus !== undefined,
    // 自动的那一轮不转圈：每分钟闪一下只会让人分心
    busy: syncRuntime.busy && !syncRuntime.quiet,
    lastResult: syncRuntime.lastResult,
    lastSyncAt: syncStatusCache.lastSyncAt,
  })
  const failure = syncRuntime.lastResult && !syncRuntime.lastResult.ok ? syncReasonText(syncRuntime.lastResult.reason) : null
  return {
    state,
    lastSyncAt: syncStatusCache.lastSyncAt,
    failure,
    hint: phase.phase !== 'ready' ? (phase.hint === null ? null : t(phase.hint)) : syncRuntime.waiting > 0 ? t('ui.sync.waiting', { n: String(syncRuntime.waiting) }) : null,
  }
}

/**
 * **跑一轮同步**（手动、启动、自动共用一条路，同一时刻只跑一轮）。
 *
 * 运行态记在 `syncRuntime` 里：顶栏指示器不读任何一面的局部状态，
 * 否则「在同步面里点了同步，顶栏还说我从未同步」。
 *
 * `quiet` ＝ 自动的一轮：不转圈；失败先不说（离线、网盘没挂上很常见），连着三次才亮出来。
 * 自动的正在跑时用户点了「立即同步」⇒ 就等这一轮的结果，不报「正忙」。
 */
async function runSyncTracked(mode: 'manual' | 'quiet' = 'manual'): Promise<SyncOutcome> {
  if (syncRuntime.busy) {
    if (mode !== 'manual' || syncRuntime.current === null) return { ok: false, reason: 'busy' }
    syncRuntime.quiet = false
    paintSync()
    return syncRuntime.current
  }
  syncRuntime.busy = true
  syncRuntime.quiet = mode === 'quiet'
  if (mode === 'manual') syncRuntime.lastResult = null
  paintSync()
  const round = runSyncOnce()
  syncRuntime.current = round
  let ok = false
  try {
    const r = await round
    ok = r.ok
    if (r.ok) syncRuntime.lastResult = { ok: true }
    else if (!syncRuntime.quiet || autoSync.failures() >= 2) syncRuntime.lastResult = { ok: false, reason: r.reason }
    return r
  } finally {
    syncRuntime.busy = false
    syncRuntime.quiet = false
    syncRuntime.current = null
    await refreshSyncStatus()
    paintSync()
    // 哪条路跑的都从这里重新计时（手动、启动、刚接上一个库）：只在一处说，就不会漏
    autoSync.ran(ok)
  }
}

/** 加入失败的原因 → 一句人话（未知原因给兜底，不把原始错误码甩给用户） */
function joinReasonKey(reason: string | undefined): MsgId {
  switch (reason) {
    case 'bad-key':
      return 'ui.sync.joinErr.badKey'
    case 'wrong-key':
      return 'ui.sync.joinErr.wrongKey'
    case 'wrong-layout':
      return 'ui.sync.joinErr.wrongLayout'
    case 'not-arrived':
      return 'ui.sync.joinErr.notArrived'
    case 'key-exists':
      return 'ui.sync.joinErr.keyExists'
    case 'no-store':
      return 'ui.sync.joinErr.noStore'
    case 'store-error':
      return 'ui.sync.joinErr.storeError'
    default:
      return 'ui.sync.joinErr.unknown'
  }
}

/**
 * **加入已有库时的本地重置**：先备份，再换成「只有今天一行」的起点。
 *
 * 顺序与 `blankWorkspace` 同一条：**先备份、失败就中止**。换工作区会 `resetTabs()`，
 * 所以调用之后设置面已经被收掉——调用方不能再对那个面板做任何事（只 toast）。
 */
async function joinReset(): Promise<{ ok: true; backupKey: string | null } | { ok: false; message: string }> {
  const backupKey = await backupBeforeReplace('ui.toast.joinBackupFailed')
  if (backupKey === false) return { ok: false, message: t('ui.sync.joinBackupFailed') }
  // 换内容之前先把每库视图状态回默认：旧块 id 在新内容里不存在
  device.prefs.dock = normalizePrefs({}, { desktop: !!librarySettings }).dock
  device.prefs.journalMounts = []
  device.prefs.mountViews = {}
  swapWorkspace(joinWorkspace(), false)
  const r = await forceReplaceNow()
  if (!r.ok) return { ok: false, message: t('ui.sync.joinResetFailed', { message: errText(r.error) }) }
  bootState.notice = null
  chrome.showNotice(null)
  scheduleDeviceSave()
  chrome.renderDebugState()
  return { ok: true, backupKey }
}

/**
 * **用已有密钥加入一个同步库**（新机器的主要入口）。
 *
 * 顺序是判据的一部分：**先探钥、再清本地、再写状态、最后 bootstrap**。
 *   · 探钥只读：错钥在动本地内容之前就被拒，用户还能换一个恢复码重试；
 *   · 清本地先备份；换工作区会收起设置面（加入是一次库级替换，不是原地改一格）；
 *   · `adoptKey` 打上 join-pending；下一轮同步走 bootstrap（快照＋尾巴），
 *     成功后清标记——中途退出也不会把「今天一行」当成本地内容推上去。
 */
async function joinExisting(raw: string, name?: string): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.syncProbeKey || !bridge.syncAdoptKey) {
    return { ok: false, message: t('ui.sync.joinFailed', { reason: t('ui.sync.joinErr.unknown') }) }
  }
  let probe: { ok?: boolean; reason?: string; empty?: boolean } | undefined
  try {
    probe = (await bridge.syncProbeKey(raw)) as typeof probe
  } catch {
    probe = undefined
  }
  if (!probe?.ok) {
    return { ok: false, message: t('ui.sync.joinFailed', { reason: t(joinReasonKey(probe?.reason)) }) }
  }
  // 加入会换工作区并跑一次 bootstrap：先说一句「正在做」，别让设置面消失后一片安静
  app.toast(t('ui.sync.joinWorking'), 'info')

  const reset = await joinReset()
  if (!reset.ok) return reset

  if (name) {
    // 加入换的是库内容，库身份不变 ⇒ 改名只动 app.json 的显示名；失败不阻断加入（内容已成功替换）。
    const id = currentLibraryIdOf(await bridge.libraryInfo().catch(() => null))
    if (id !== null && bridge.renameLibrary) {
      const r = await bridge.renameLibrary(id, name).catch(() => null)
      if (libraryStatusOf(r) !== 'ok') app.toast(t('ui.sync.joinRenameFailed'), 'warn')
    }
  }

  let adopt: { ok?: boolean; reason?: string } | undefined
  try {
    adopt = (await bridge.syncAdoptKey(raw)) as typeof adopt
  } catch {
    adopt = undefined
  }
  if (!adopt?.ok) {
    return { ok: false, message: t('ui.sync.joinFailed', { reason: t(joinReasonKey(adopt?.reason)) }) }
  }
  await refreshSyncStatus()

  const r = await runSyncTracked()
  if (!r.ok) return { ok: false, message: t('ui.sync.joinSyncFailed', { reason: syncReasonText(r.reason) }) }
  return {
    ok: true,
    // 用 bootstrap 实际拉到的内容判空，不用探钥阶段的旧判据（探钥发生在清本地之前，
    // 那时 logs/ 为空不代表加入后没内容——快照里的格要算数）
    message: r.packs === 0 ? t('ui.sync.joinEmpty') : t('ui.sync.joinDone'),
  }
}
/**
 * **取导出材料**（每次现问主进程，不缓存）。
 *
 * 不缓存是有意的：它含恢复码明文，留在渲染层内存里越久越糟。
 * 用户点一次、拿一次、用它一次，然后就该被 GC。
 */
async function fetchExportKey(): Promise<string | null> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.syncExportKey) return null
  try {
    const r = (await bridge.syncExportKey()) as { ok?: boolean; text?: string | null } | undefined
    return r?.ok && typeof r.text === 'string' ? r.text : null
  } catch {
    return null
  }
}

async function refreshSyncStatus(): Promise<void> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.syncStatus) {
    paintSync()
    return
  }
  try {
    const raw = (await bridge.syncStatus()) as Record<string, unknown> | undefined
    if (!raw || typeof raw.status === 'string') {
      paintSync()
      return
    }
    syncStatusCache.hasKeyState = raw.hasKeyState === true
    syncStatusCache.unlocked = raw.unlocked === true
    syncStatusCache.lastSyncAt = typeof raw.lastSyncAt === 'number' ? raw.lastSyncAt : null
    const kc = raw.keychain
    syncStatusCache.keychainSecure =
      kc !== null && typeof kc === 'object' && (kc as { secure?: unknown }).secure === true
    syncStatusCache.epoch = typeof raw.epoch === 'number' && raw.epoch > 0 ? raw.epoch : 1
    syncStatusCache.joinPending = raw.joinPending === true
    syncStatusCache.logicalId = typeof raw.logicalId === 'string' && raw.logicalId !== '' ? raw.logicalId : null
    syncStatusCache.writerId = typeof raw.writerId === 'string' && raw.writerId !== '' ? raw.writerId : null
    syncStatusCache.targetKind = isTargetKind(raw.targetKind) ? raw.targetKind : null
    syncStatusCache.targetComplete = raw.targetComplete === true
    // 同步页要的是一份「能填进表单」的值：单独问一次（含哪几种有密钥，不含密钥本身）
    const view = (await LIBRARY_BRIDGE?.syncTargetGet?.()) as (SyncTargetView & { ok?: boolean }) | undefined
    if (view?.ok === true) syncStatusCache.target = { kind: view.kind, auto: view.auto, values: view.values, secrets: view.secrets }
  } catch {
    // 问不到不是错误（壳没装好 / 库还没开）：保持上一次的值
  }
  paintSync()
}

/**
 * **资产没到齐时该提的几句**：哪几句由 `assetGapNoticesOf` 判，这里只管翻译与弹。
 *
 * 冷启动与正常一轮各调一次——判据只写在那一份里，这里不复制。
 */
function toastAssetGaps(result: unknown): void {
  for (const notice of assetGapNoticesOf(result)) app.toast(t(notice.key, notice.args), 'warn')
}

/**
 * **这一轮同步真正落进本地库的行**（主进程在 IPC 回信里带回来）。
 *
 * 同步下载不经过渲染层的 `AssetStorePort.put`（那条路会 `primeAsset`），而渲染层
 * 手里的资产索引是随库装载的**快照**——主进程写完库，它并不知道。少了这一步，
 * 引用了新字节的块会一直按 `missing` 画，直到用户刷新整个页面。
 */
function fetchedAssetMetasOf(result: unknown): AssetMeta[] {
  if (result === null || typeof result !== 'object' || !('fetched' in result)) return []
  const raw = result.fetched
  if (!Array.isArray(raw)) return []
  const out: AssetMeta[] = []
  for (const v of raw) {
    const meta = assetMetaFrom(v)
    if (meta) out.push(meta)
  }
  return out
}

let dockWindows: { left: DockWindows; right: DockWindows } | null = null

/**
 * 新摆放的初始折叠快照来源：起拖瞬间的源编辑器（含反链首行状态）优先，
 * 其次找当前活动编辑器/正文/两侧窗口里真正装着这块的那台（都取生效快照，
 * 根强制展开与显式展开不被原始表覆盖）。没有实际编辑器就为空（全展开）。
 */
function sourceFoldSnapshotFor(blockId: string): FoldSnapshot | null {
  const dragged = currentDraggedBlockFolds(blockId)
  if (dragged) return dragged
  const contains = (candidate: BlockEditor | undefined | null): candidate is BlockEditor =>
    Boolean(candidate && flatten(candidate.doc).some((b) => b.id === blockId))
  if (contains(ed)) return effectiveFoldSnapshotOf(ed.doc)
  if (contains(mainEd)) return effectiveFoldSnapshotOf(mainEd.doc)
  return dockWindows?.left.foldSnapshotForBlock(blockId) ?? dockWindows?.right.foldSnapshotForBlock(blockId) ?? null
}

/**
 * **非编辑器面写完之后的整屏重画**（同步 pull、冲突浮层……）。
 *
 * 两类写入都不是「编辑器里敲字」：一次 pull 可能加一整棵树，冲突的「两个都留」
 * 会插一个新兄弟块。逐块 `repaintBlock` 挂不上新行（新块的父行不在「改到的块」里），
 * 而 `runTx` 的 source 是主编辑器，编辑器自己会把它当成「自己的编辑」跳过重画。
 * ⇒ 由发起方显式整屏来一次；侧槽／挂载区／顶栏角标一起刷新——它们读同一份森林。
 */
function refreshAfterExternalWrite(): void {
  // 结构口径：别的设备可能加了行、挪了块；只重画会停在换之前的那棵树上
  mainEd.reloadFromStore(true, undefined, true)
  if (ed !== mainEd) ed.reloadFromStore(true, undefined, true)
  panels?.scheduleDrawer()
  panels?.renderMounts()
  dockWindows?.left.reloadAll()
  dockWindows?.right.reloadAll()
  applyChrome()
  scheduleBadge()
}

/**
 * **跑一轮同步**（渲染层：引擎在这里，能力在主进程）。
 *
 * 分工的判据：**合并要理解「格」，而模型在渲染层**。把引擎搬进主进程
 * 等于让主进程学一遍块语义——那是一条会与 core 分叉的第二实现。
 * ⇒ 渲染层跑协议，主进程给能力（钥匙／存储／簿记）。
 *
 * 顺序有讲究（与 `sync-phase.ts` 的推导同一条）：
 *   ① 问主进程「能不能同步」（钥匙解开没、连接器可用没）
 *   ② push：把本地脏格发上去
 *   ③ pull：把别人的包拉下来合并
 *   ④ 报一次「同步过了」（只为让「上次同步」有值）
 *
 * ⚠️ push 必须在 pull 之前：包的 `cur` 是「我开始写时看到哪」。
 *    反过来会让本地包声称看到了它其实没合并的远端内容。
 */
async function runSyncOnce(): Promise<
  { ok: true; packs: number; conflicts: number } | { ok: false; reason: string }
> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.syncReady || !bridge.syncSeal || !bridge.syncOpen) return { ok: false, reason: 'no-bridge' }

  const ready = (await bridge.syncReady()) as { ok?: boolean; reason?: string } | undefined
  if (!ready?.ok) return { ok: false, reason: ready?.reason ?? 'not-ready' }

  /**
   * **先对齐库身份再动内容**：桶里的 meta 是权威。
   * 第一个同步的机器把本机 id 发布上去；加入的机器（或两台各自先写过的）在这里采纳它。
   *
   * meta 同时也是**远端世代的凭据**：它读不到/解不开时，本地簿记是哪一代就无从判断。
   * 这时不能把「没脏格」当成「没东西要发」继续跑——那一轮会报成功却不上传任何字节。
   */
  const meta = (await bridge.syncEnsureMeta?.()) as
    | { ok?: boolean; id?: string; reason?: string }
    | undefined
  if (typeof meta?.id === 'string' && meta.id !== '') syncStatusCache.logicalId = meta.id
  /**
   * **身份/世代没对齐就不能继续**：`lib/meta` 解不开或读不到时，远端是哪一代我们不知道，
   * 本地 `value_hash` 可能是对旧远端的缓存——push 会因此判「没变」而一个字节都不传，
   * 这一轮却报成功。宁可报失败，让顶栏与 toast 说清楚。
   * （启动轮不弹 toast，只把它写进开发者日志。）
   */
  if (meta?.ok === false) return { ok: false, reason: meta.reason ?? 'meta-failed' }

  /**
   * 本轮同步碰到的块（push 的 scope ＋ pull 应用到的块），资产引用只收这一份。
   * 用 Map 而不是数组：同一块在多个包里出现只算一次。
   */
  const syncScope = new Map<string, Block>()
  const engine = buildSyncEngine(bridge, (hit) => {
    for (const b of hit) syncScope.set(b.id, b)
  })
  if (!engine) return { ok: false, reason: 'no-engine' }

  /**
   * **跑一轮资产同步，并把新落库的行登记进渲染层的索引**。
   *
   * 主进程只搬字节、写库；渲染层的索引是随库装载的快照（`view/asset-views.ts`），
   * 不共享主进程的内存表。登记后必须重画：这一轮之前引用了这些 hash 的块
   * 刚刚还按 `missing` 画过，不重画就停在占位符上（刷新才变真图，方向不对）。
   */
  const syncAssetsNow = async (refs: string[]): Promise<void> => {
    /**
     * **先声明在途，再下载**：引用这些 hash 的块上屏时，字节还没到——那不是
     * 「图片不可用」，是「正在同步」。登记成 `pending` 让占位说出真话；落盘的
     * 由 `primeFetchedAssets` 转真图，回合结束 `settlePendingAssets` 把仍然没到
     * 的收敛成 `missing`（与同步缺口提示同一份事实）。
     */
    markAssetsPending(refs)
    try {
      const result = await bridge.syncAssets?.(refs)
      assertAssetSyncSucceeded(result)
      toastAssetGaps(result)
      const fetched = fetchedAssetMetasOf(result)
      if (fetched.length > 0) {
        /**
         * 只登记 + 通知，**不整屏重画**：资产到达不是结构变化，订阅者已经只重画
         * 引用了这些 hash 的那几行（所有活编辑器、查询卡、抽屉、角标）。
         * 整屏 `renderAll` 对视图体没有增量——查询体是跨重画搬回不重建的实例——
         * 却会打断正在输入的那一行，并多付一次全屏测量。
         */
        primeFetchedAssets(fetched)
        /**
         * **到达事件②（OCR）**：同步落地的字节。不能靠开库缺格扫描兜这条——
         * `session.ts` 的补尺寸/重建在 session 建立时跑，而启动同步在 renderer 启动后
         * 才跑；新设备 bootstrap 的图全在扫描之后落行，靠扫只能等下一次启动。
         */
        ensureOcrForMetas(fetched)
      }
      /**
       * 不在 `fetched` 里的引用结束了「在途」：远端没有、读不出、或这一轮没轮到。
       * 它们要按缺失画——等下一轮 pending 并集再拉到时，会重新登记在途。
       */
    } finally {
      settlePendingAssets(refs)
    }
  }

  try {
    /**
     * **恢复待办**（fork 出来的新库）：第一轮同步先把用户选的那份快照应用进来，
     * 不拉快照之后的改动；做完就和原来的存储脱开（主进程 `finishRestore`），成为独立的库。
     *
     * 失败**保留待办**：下一轮重试；bootstrap 的每一页应用都是幂等合并，
     * 半途失败留下的只是已合并的格，不会被当成「恢复完成」。
     */
    const restoreRaw = (await bridge.syncRestorePending?.()) as { ok?: boolean; name?: unknown } | undefined
    const restoreName =
      restoreRaw?.ok && typeof restoreRaw.name === 'string' && restoreRaw.name !== '' ? restoreRaw.name : null

    /**
     * **这一轮走哪条路由事实推出**（`syncModeOf`，纯函数、单测钉住），不在下面用
     * 交错的 `if` 现判。三种形态的分支都要做同一串收尾（同步资产 → refresh → 清标记
     * → markSynced → 返回），那是**一个函数的形状**，不是三个分支各抄一遍。
     */
    const mode = syncModeOf({
      restorePending: restoreName !== null,
      joinPending: syncStatusCache.joinPending === true,
      syncedThisSession: hasSyncedBefore,
      localEmpty: blocks.blocks.length === 0,
    })

    /**
     * **bootstrap 家族的收尾**（restore 与 bootstrap 共用）。
     *
     * 为什么合成一个：两支原本逐字重复了「同步资产 → refresh → 清标记 → markSynced →
     * 返回」五步，改一处漏另一处只是时间问题。差异只有两条（用哪份快照、清哪个标记），
     * 进参数。
     */
    const finishBootstrap = async (boot: Awaited<ReturnType<typeof engine.bootstrap>>, clearMarker: () => Promise<void>) => {
      // bootstrap 拉下的格可能带资产引用：这一轮就要把字节同步下来，不留到下次
      const bootRefs = assetRefsOfForest([...syncScope.values()], { isAssetProp: isAssetKindProp })
      await syncAssetsNow(bootRefs)
      if (boot.packs > 0 || boot.ops > 0) {
        refreshAfterExternalWrite()
        // 整个库都是刚拉下来的：日记流的成员变了，重新打开今天，而不是停在换之前的那一天
        void registry.invoke('core.journal/today', {}, 'machine')
      }
      hasSyncedBefore = true
      await bridge.syncMarkSynced?.(Date.now())
      await clearMarker()
      // 快照里的格也是「云端内容」：只数 tail 包数会让「只拉到快照」的 join 被误报成空
      return { ok: true as const, packs: boot.packs + (boot.ops > 0 ? 1 : 0), conflicts: 0 }
    }

    if (mode === 'restore') {
      const boot = await engine.bootstrap({ name: restoreName!, tail: false })
      return await finishBootstrap(boot, async () => {
        await bridge.syncClearRestorePending?.()
      })
    }
    /**
     * **冷启动走 bootstrap**（快照 ＋ 尾巴），之后走 push/pull。
     *
     * 判据是「本地库是不是空的」：空库意味着从没同步过，重放全部日志会很慢。
     * 不空则是增量同步，快照对它只是浪费流量。
     *
     * **「加入已有库」是例外**：本地有今天那一行，但它不是远端内容；这一轮必须先
     * bootstrap（拉快照＋尾巴），且不能把本地内容 push 上去。标记由主进程落盘，
     * 中途退出后下次同步仍走这一支。
     */
    if (mode === 'bootstrap') {
      const boot = await engine.bootstrap()
      /**
       * **join 判据**：远端有日志却一个包都没拉到 ⇒ 不是「空桶首次」，是配置/钥匙不对
       * （比如两个库共用同一写入者 id、或解不开）。报失败并保留 join-pending，
       * 让用户能换配置重试——否则会清掉标记、把本地「今天一行」当内容推上去覆盖远端。
       */
      if (syncStatusCache.joinPending && boot.remotePacks > 0 && boot.packs === 0 && !boot.snapshot) {
        return { ok: false, reason: 'join-nothing-pulled' }
      }
      return await finishBootstrap(boot, async () => {
        if (syncStatusCache.joinPending) {
          await bridge.syncClearJoinPending?.()
          syncStatusCache.joinPending = false
        }
      })
    }
    hasSyncedBefore = true
    /**
     * **push 前把 pendingOps 落盘**：推上去的版本要与盘上同源。
     *
     * 不落就推的后果是「远端有、本地没有」——一次崩溃后本地从盘上读回来的是旧值，
     * 而同步层记的值哈希已经说「这格发过了」。落盘失败就不推，让这一轮可见地失败
     * （模型仍在内存里，用户可以重试），而不是把没保存的状态发出去。
     */
    if (!(await flushSave())) return { ok: false, reason: 'save-failed' }
    /**
     * **时钟从簿记的水位接上，写入者 id 用库级的**：重启后不回零（慢时钟设备才不会
     * 永远判输），tie-break 也不会因为两个库共用装机 deviceId 而撞车。
     * 引擎在 push 后把 tick 的水位写回簿记（见 `BookkeepingDelta.hlc`）。
     */
    const bookRaw = (await bridge.syncBookLoad?.()) as { ok?: boolean; hlc?: { wall: number; counter: number } } | undefined
    const dev = syncStatusCache.writerId ?? syncDeviceId
    const clock = new HlcClock(dev, {
      wall: typeof bookRaw?.hlc?.wall === 'number' ? bookRaw.hlc.wall : 0,
      counter: typeof bookRaw?.hlc?.counter === 'number' ? bookRaw.hlc.counter : 0,
    })
    const tick = (): Hlc => clock.tick()
    /**
     * **push 的读面**：只考察「自上次同步以来变过的块」；`dirty_all` 走分页全量。
     * 这是「同步成本与库大小脱钩」的落点——不再整库装载、不再 walkForest。
     * 全量开关由升级／整份替换／远端世代切换打开，读完一次就关。
     */
    const changes = (await bridge.syncChangesTake?.()) as
      | { ok?: boolean; ids?: string[]; watermark?: number; all?: boolean; fullAfter?: string | null }
      | undefined
    if (!changes?.ok) return { ok: false, reason: 'changes-read' }
    /**
     * 编排的依赖：读面（模型优先/库行）、结构序、引擎 push、全量开始、孤儿哈希。
     * 分页/ack/断点/收尾的判据在 `app/sync/read-face.ts`（单测钉住），这里只接线。
     */
    const readFace: ReadFaceDeps = {
      readEntries: readSyncEntries,
      order: getSyncOrder,
      push: (t, input) => engine.push(t, input),
      beginFull: async () => {
        const b = (await bridge.syncBeginFull?.()) as { ok?: boolean } | undefined
        return b?.ok === true
      },
      orphanHashes: async () => {
        const r = (await bridge.syncOrphanHashes?.()) as
          | { ok?: boolean; ids?: string[]; rows?: { key: string; hash: string }[] }
          | undefined
        if (r && r.ok === false) throw new Error('sync: orphan read failed')
        return { ids: r?.ids ?? [], rows: r?.rows ?? [] }
      },
    }
    const collect = (hit: readonly Block[]): void => {
      for (const b of hit) syncScope.set(b.id, b)
    }
    let pushedPacks = 0
    if (changes.all) {
      /**
       * **空远端首推 = 基线快照**：初始状态是基线，不是「变化」；先写日志包再写快照
       * 等于同一份 1GB 传两遍。已有远端仍走日志包——对端只读日志、不读快照。
       */
      const emptyRemote = !(await engine.remoteHasContent())
      if (emptyRemote) {
        await engine.snapshot({ ack: { dirtySeq: changes.watermark ?? 0, finishFull: true }, onBlocks: collect })
        packsSinceSnapshot = 0
      } else {
        pushedPacks = await pushFullPass(readFace, tick, changes.fullAfter ?? null, collect)
      }
    } else {
      /**
       * **零脏块也要进 push**：purge 之后没有格可发，但墓碑必须随包走
       * （`takeDirty` 把墓碑 id 过滤掉了，ids 会是空的）。`pushDirty` 内部会补一次
       * 空批次；没有墓碑时它只多一次内存级调用，不产生包。
       */
      const ids = changes.ids ?? []
      pushedPacks = await pushDirty(readFace, tick, ids, changes.watermark ?? 0, collect)
    }
    // push 已完成。即使 pull 因历史规则或其他非法格失败，已发布的资产也要继续传；
    // 该轮仍报告原 pull 失败，待修好后重试，不把失败伪装为成功。
    const pulled = await pullWithAssets(async () => {
      const result = await engine.pull()
      if (result.packs > 0 || result.ops > 0) refreshAfterExternalWrite()
      syncRuntime.waiting = result.waiting.length
      if (result.conflicts.size > 0) {
        app.toast(t('ui.sync.conflictsFound', { n: String(result.conflicts.size) }), 'warn')
      }
      return result
    }, () => syncAssetsNow(assetRefsOfForest([...syncScope.values()], { isAssetProp: isAssetKindProp })),
    (error) => console.warn('[sync] assets after failed pull:', error))

    /**
     * **值得才拍快照**：日志涨到阈值就拍，不再和「上一份快照多大」比。
     *
     * 内容寻址后，后续快照的边际上传只是变更页；按 root 增量后，构建也只看脏 root。
     * 用「日志字节 > 32MB」当判据，让日志有界、冷启动不用重放整段历史；
     * 包数只是必要条件（固定开销摊不薄）。
     */
    packsSinceSnapshot += pushedPacks
    const wantSnapshot = engine.logBytesSinceLastSnapshot() > SNAPSHOT_LOG_BYTES && packsSinceSnapshot >= 16
    if (wantSnapshot) {
      try {
        await engine.snapshot()
        packsSinceSnapshot = 0
        // 拍完快照之后可以截断：被它覆盖、且过了宽限期的包；顺带回收旧快照与孤儿分片
        // （三件事共用一趟 manifest 扫描——manifest 是 O(root)，分三趟会放大数 GB 的读）
        await engine.collect({ graceMs: TRUNCATE_GRACE_MS })
      } catch (err) {
        // 快照／截断失败不影响这一轮同步（它们是优化，不是正确性）
        console.warn('[sync] snapshot/truncate failed:', err)
      }
    }

    await bridge.syncMarkSynced?.(Date.now())
    return { ok: true, packs: pulled.packs + 1, conflicts: pulled.conflicts.size }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  } finally {
    // 结构序只服务「这一轮的全量/快照」：不留在内存里跨轮（10 万块 ≈ 几个 MB）
    syncOrderCache = null
    syncRootsCache = null
  }
}



/**
 * **快照列表**（只读 manifest）：新库选恢复点、用户确认远端有什么。
 *
 * 不下载页：manifest 几十 KB，1M 库的快照是 ~1GB。解不开/坏的跳过（不能用于恢复）。
 */
async function listSnapshots(): Promise<{ ok: true; snapshots: SnapshotInfo[] } | { ok: false; reason: string }> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge) return { ok: false, reason: 'no-bridge' }
  const engine = buildSyncEngine(bridge)
  if (!engine) return { ok: false, reason: 'no-engine' }
  try {
    return { ok: true, snapshots: await engine.snapshots() }
  } catch (err) {
    return { ok: false, reason: syncReasonText(errText(err)) }
  }
}

/**
 * **立即快照**：先同步一轮，再拍。
 *
 * 为什么不直接拍：快照描述的是**已发布的状态**。本地还没推出去的编辑在簿记里没有
 * 真实版本（只有 `fallback`），直接进快照等于把「尚未发布」写成基线。
 * 先跑一轮 push/pull 让版本与远端对齐，再写 manifest。
 */
async function snapshotNow(
  label: string,
): Promise<{ ok: true; cells: number; segments: number } | { ok: false; reason: string }> {
  if (syncRuntime.busy) return { ok: false, reason: 'busy' }
  const bridge = LIBRARY_BRIDGE
  if (!bridge) return { ok: false, reason: 'no-bridge' }
  syncRuntime.busy = true
  paintSync()
  try {
    const sync = await runSyncOnce()
    if (!sync.ok) return { ok: false, reason: sync.reason }
    const engine = buildSyncEngine(bridge)
    if (!engine) return { ok: false, reason: 'no-engine' }
    const r = await engine.snapshot(label !== '' ? { label } : {})
    return { ok: true, cells: r.cells, segments: r.segments }
  } catch (err) {
    return { ok: false, reason: syncReasonText(errText(err)) }
  } finally {
    syncRuntime.busy = false
    await refreshSyncStatus()
    paintSync()
  }
}

/**
 * **从一份快照恢复 = fork 一个新库**（主进程建目录、复制钥匙与连接器）。
 *
 * 当前库一个字节不动：回退后的状态会被下一次 pull 合并回来，唯一的收敛形状是新库。
 * 恢复本身的读页与应用发生在那个新库的**第一轮同步**（渲染层才有模型）。
 */
async function forkSnapshot(
  snapshotName: string,
): Promise<{ ok: true; libraryId: string } | { ok: false; reason: string }> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.syncForkSnapshot) return { ok: false, reason: 'no-bridge' }
  try {
    const r = (await bridge.syncForkSnapshot(snapshotName, '')) as
      | { status?: unknown; libraryId?: unknown; reason?: unknown }
      | undefined
    if (r?.status === 'ok' && typeof r.libraryId === 'string') return { ok: true, libraryId: r.libraryId }
    return { ok: false, reason: typeof r?.reason === 'string' ? r.reason : 'fork-failed' }
  } catch (err) {
    return { ok: false, reason: syncReasonText(errText(err)) }
  }
}

/**
 * **删掉一份远端快照**（用户显式动作）。
 *
 * 只删 manifest：页是内容寻址的、与资产共用命名空间，别的快照可能引用同一份页；
 * 没有 manifest 的页由页 GC 统一收。删完这份快照不再是基线（不再覆盖日志包、
 * 不再参与冷启动选最新）。
 */
async function deleteSnapshot(name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge) return { ok: false, reason: 'no-bridge' }
  const engine = buildSyncEngine(bridge)
  if (!engine) return { ok: false, reason: 'no-engine' }
  try {
    await engine.deleteSnapshot(name)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: syncReasonText(errText(err)) }
  }
}

/**
 * **本轮的结构序缓存**（首同步/全量/快照用）。
 *
 * 父先于子由 core 的 `orderBlockIds` 算；一轮结束释放（`runSyncOnce` 的 finally），
 * 不留 10 万条 id 在内存里跨轮。
 */
let syncOrderCache: string[] | null = null
/** 本轮的 root 区间缓存（快照按 root 分页用；与结构序同轮释放） */
let syncRootsCache: SyncRootRange[] | null = null

/**
 * 取全库结构序（父先于子）。
 *
 * 失败**带底层原因抛出**（`bridge has no sync order read` / 具体 status）：同步失败
 * 必须能定位到是哪一层——笼统的 `order read failed` 曾把「preload 漏暴露读面」伪装成
 * 数据问题。
 */
async function getSyncOrder(): Promise<string[]> {
  if (syncOrderCache) return syncOrderCache
  if (!libraryClient) throw new Error('sync: order read failed (no library client)')
  const r = await libraryClient.syncOrder()
  if (r.status !== 'ok') {
    throw new Error(`sync: order read failed (${r.status === 'error' ? r.error : r.status})`)
  }
  syncOrderCache = r.value
  return syncOrderCache
}

/** 取本轮的结构序 root 区间（快照按 root 分页；失败同样带原因） */
async function getSyncRoots(): Promise<SyncRootRange[]> {
  if (syncRootsCache) return syncRootsCache
  if (!libraryClient) throw new Error('sync: roots read failed (no library client)')
  const r = await libraryClient.syncRoots()
  if (r.status !== 'ok') {
    throw new Error(`sync: roots read failed (${r.status === 'error' ? r.error : r.status})`)
  }
  syncRootsCache = r.value
  return syncRootsCache
}

/**
 * **同步读面：一批块的「块＋落点」**（模型优先的混合读）。
 *
 * - 已装载且祖先链完整（`workset.isComplete`）⇒ 读模型：它可能带着未落盘的编辑，
 *   库行是旧的；
 * - 否则读库行（`sync_parent` 已把「父在库里不存在」解析成 null）。未装载的块不可能
 *   有未落盘编辑（编辑必须先装载），所以库行就是最新。
 */
async function readSyncEntries(ids: readonly string[]): Promise<SyncBlockEntry[]> {
  const out: SyncBlockEntry[] = []
  const needRows: string[] = []
  const l = blocks.undoLookup()
  for (const id of ids) {
    if (workset?.isComplete(id)) {
      const b = l.get(id)
      if (b) {
        out.push({ block: b, place: { parent: l.parentOf(id), ord: b.ord } })
        continue
      }
    }
    needRows.push(id)
  }
  if (needRows.length === 0 || !libraryClient) return out
  const r = await libraryClient.syncBlocks(needRows)
  if (r.status !== 'ok') {
    throw new Error(`sync: block read failed (${r.status === 'error' ? r.error : r.status})`)
  }
  out.push(...decodeSyncRows(r.value))
  return out
}

/** 库行 → 块＋落点（`rowsToWorkspace` 是唯一的行解码；`sync_parent` 已解析过） */
function decodeSyncRows(raw: RawLibraryRows): SyncBlockEntry[] {
  const ws = rowsToWorkspace(raw)
  const places = new Map<string, string | null>()
  for (const row of raw.blocks) {
    const id = typeof row.id === 'string' ? row.id : ''
    if (id === '') continue
    // 缺这一列 ≠ 没有父：当成顶层会把整棵树压平传上去，宁可这一轮失败
    if (row.sync_parent === undefined) throw new Error('sync: block rows without sync_parent')
    places.set(id, typeof row.sync_parent === 'string' ? row.sync_parent : null)
  }
  const out: SyncBlockEntry[] = []
  walkForest(
    ws.blocks,
    (b) => {
      if (!places.has(b.id)) return
      out.push({ block: b, place: { parent: places.get(b.id) ?? null, ord: b.ord } })
    },
    { includeDeleted: true },
  )
  return out
}

function refreshTagActions(tags: ReadonlySet<string>): void {
  if (!tags.size) return
  refreshTagActionsInLiveEditors(tags)
  refreshLiveQueryTagActions(tags)
}

/** 把归一后的库编排写回当前状态（同步收端与冲突解决共用一条路） */
function applyLibraryStateToDevice(next: LibraryState): void {
  const merged = mergeLibraryState(device.prefs, next)
  const previousPins = device.prefs.tagPins
  // 保持 `device.prefs` 的对象身份：模块里可能已按引用持有它，换对象会让旧引用停在上一份
  Object.assign(device.prefs, merged.prefs)
  if (!sameValue(previousPins, merged.prefs.tagPins)) {
    refreshTagActions(new Set([...Object.keys(previousPins), ...Object.keys(merged.prefs.tagPins)]))
  }
  device.folded = merged.folded
  device.bodyFolded = merged.bodyFolded
  device.conflicts = merged.conflicts ?? []
  if (mainEd) {
    mainEd.doc.folded = merged.folded
    mainEd.doc.bodyFolded = merged.bodyFolded
  }
  setLibraryKeys(device.prefs.libraryKeys)
  scheduleDeviceSave()
}

function conflictValuePreview(value: unknown): string {
  if (value === undefined) return '—'
  const s = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  return s.length > 80 ? `${s.slice(0, 77)}…` : s
}

/**
 * **造引擎**（四个端口里三个走 IPC，一个接本地库）。
 *
 * `LocalLibrary` 是唯一不跨进程的那个：模型就在这一层。
 * 其余三个由 `ipc-ports.ts` 折成引擎认识的形状——引擎不知道自己在跨进程。
 *
 * `onBlocks` 收「本轮碰到的块」：push 的 scope 与 pull 应用到的块都经它，
 * 供资产引用收集（不再为它扫整库）。
 */
function buildSyncEngine(
  bridge: NonNullable<typeof LIBRARY_BRIDGE>,
  onBlocks?: (hit: readonly Block[]) => void,
): SyncEngine | null {
  if (
    !bridge.syncSeal ||
    !bridge.syncOpen ||
    !bridge.syncStorePut ||
    !bridge.syncStoreGet ||
    !bridge.syncStoreList ||
    !bridge.syncStoreDelete ||
    !bridge.syncBookLoad ||
    !bridge.syncBookFlush ||
    !bridge.syncChangesTake ||
    !bridge.syncBeginFull ||
    !bridge.syncHashes ||
    !bridge.syncVersions ||
    !bridge.syncStateHashes ||
    !bridge.syncOrphanHashes
  ) {
    return null
  }
  const ports = bridge as unknown as SyncBridge
  /** 分页游标缓存：顺序翻页时 O(1)；跨重启/跳页时退回一次 indexOf */
  let pageAfter: string | null = null
  let pageStart = -1
  /** rootPage 的顺序游标缓存（同一 root 内逐页 O(1)） */
  let rootPageAfter: string | null = null
  let rootPageIndex = -1
  return new SyncEngine({
    store: createIpcStore(ports),
    sealer: createIpcSealer(ports),
    book: createIpcBookkeeping(ports),
    lib: {
      /**
       * **单块落点**（合并逐块问它）。`place` 只在 pull 用，走 `undoLookup` 的单块口径
       * ——不再为合并造一份全库落点表。
       */
      place: (id) => {
        const l = blocks.undoLookup()
        const b = l.get(id)
        if (!b) return undefined
        return { parent: l.parentOf(id), ord: b.ord }
      },
      /**
       * **pull 前预取包碰到的块**（连祖先链）。
       *
       * 只装「祖先链还不完整」的块：已在工作集且 complete 的块以模型为准
       * （它可能带着未落盘的编辑，库行是旧的）。主进程单次上限 512，这里按 256 切；
       * 任何一片失败都让整次失败——半批会让合并一半看得到、一半看不到。
       */
      ensure: async (ids) => {
        if (!libraryClient || !workset || ids.length === 0) return
        const missing = [...new Set(ids)].filter((id) => !workset!.isComplete(id))
        if (missing.length === 0) return
        const CHUNK = 256
        for (let i = 0; i < missing.length; i += CHUNK) {
          const chunk = missing.slice(i, i + CHUNK)
          const loadedBefore = new Set(chunk.filter((id) => blocks.isLoaded(id)))
          const r = await libraryClient.tree(chunk, false)
          if (r.status !== 'ok') {
            throw new Error(`sync: prefetch failed (${r.status === 'error' ? r.error : r.status})`)
          }
          workset.loadBlocks(r.value, true)
          // tree 只给块自己的行：新装进来的块子树还没读，别让它被当成真叶子
          workset.markChildrenUnknown(blockRowIds(r.value).filter((id) => !loadedBefore.has(id)))
        }
      },
      lookup: (id) => {
        const l = blocks.undoLookup()
        return { block: l.get(id), parent: l.parentOf(id) }
      },
      apply: async (ops, opts) => {
        if (ops.length === 0) return
        /** purge 的旧 root 只有前态知道；普通编辑/新块也由它一并算出 */
        const snapRoots = snapshotRootsOfOps(ops, blocks.undoLookup())
        const enqueue = () => {
          applyingRemote = true
          try {
            return addOps(ops, { snapshotRoots: snapRoots.roots, snapshotAll: snapRoots.all, purge: opts?.purge, replay: 'sync' })
          } finally {
            applyingRemote = false
          }
        }
        // 宿主是权威写者：先确认整个远端批次提交成功，再投影到面侧。
        // 失败不改变面侧、引擎不推进游标，下一轮仍可原样重试。
        if (kernelClient) {
          const ack = await enqueue()
          if (!ack?.ok) throw ack?.error ?? new Error('sync: inbound batch was not saved')
        }
        applyOps(blocks.blocks, ops, blocks.undoLookup())
        blocks.apply(ops)
        /**
         * **远端 op 必须进本地落盘队列**。只 apply 不排队 = 只活在内存里：
         * 刷新后拉下来的内容全没，而簿记已经把包游标推进了 ⇒ 之后也不会再拉一遍。
         * 与本地编辑走同一条批量写路径（不记撤销：同步不是用户的一步操作）。
         */
        if (onBlocks) {
          const l = blocks.undoLookup()
          const seen = new Set<string>()
          const hit: Block[] = []
          for (const op of ops) {
            const id = op.e === 'block' ? op.id : op.block
            if (seen.has(id)) continue
            seen.add(id)
            const b = l.get(id)
            if (b) hit.push(b)
          }
          if (hit.length > 0) onBlocks(hit)
        }
        if (!kernelClient) enqueue()
        scheduleSave()
      },
      /** 当前库编排事实（主语＝库）：引擎把它展开成 `l:` 格随同步走 */
      libraryState: () => libraryStateOf(device),
      /** 收端合出来的库编排：归一后落回状态，编辑器折叠表同步，再走同一条设备落盘队列 */
      applyLibraryState: (next) => applyLibraryStateToDevice(next),
      /** 引擎推进包游标前会等它：库内容与库编排都要落盘，失败 ⇒ 这一轮 pull 失败、游标不动 */
      flush: async () => {
        const workspaceSaved = await flushSave()
        const deviceSaved = await flushDeviceSave()
        return workspaceSaved && deviceSaved
      },
      /**
       * **一棵子树的 id（含已软删的后代）**：远端 purge 要级联到本地多出来的后代，
       * 否则它们的行会变成「父行删了、自己还在」的孤儿（与本地 `purgeTrash` 同一个洞）。
       */
      subtreeIds: async (ids) => {
        if (!bridge.syncSubtreeIds || ids.length === 0) return []
        const r = (await bridge.syncSubtreeIds([...ids])) as { ok?: boolean; ids?: unknown } | undefined
        if (r?.ok !== true || !Array.isArray(r.ids)) throw new Error('sync: subtree read failed')
        return r.ids.filter((x): x is string => typeof x === 'string' && x !== '')
      },
      /**
       * **分页枚举块**（首同步／全量／快照）：按结构序（父先于子）切页，
       * 每页用 `readSyncEntries` 取「块＋落点」。`next=null` ＝ 到底。
       */
      blockPage: async (after, limit) => {
        const order = await getSyncOrder()
        let start = 0
        if (after !== null) {
          if (after === pageAfter) start = pageStart + 1
          else {
            const i = order.indexOf(after)
            if (i >= 0) start = i + 1
          }
        }
        const page = order.slice(start, start + limit)
        const entries = await readSyncEntries(page)
        const next = start + limit < order.length ? (page[page.length - 1] ?? null) : null
        pageAfter = page[page.length - 1] ?? null
        pageStart = start + page.length - 1
        return { entries, next }
      },
      /** **顶层 root（结构序）**：增量快照只重建脏 root 的页 */
      roots: async () => (await getSyncRoots()).map((r) => r.id),
      /** **一个 root 的分页**（root 的子树在结构序里是连续区间） */
      rootPage: async (root, after, limit) => {
        const ranges = await getSyncRoots()
        const range = ranges.find((r) => r.id === root)
        if (!range) return { entries: [], next: null }
        const order = await getSyncOrder()
        let start = range.start
        if (after !== null) {
          if (after === rootPageAfter) start = rootPageIndex + 1
          else {
            const i = order.indexOf(after, range.start)
            if (i >= 0 && i <= range.end) start = i + 1
          }
        }
        const end = Math.min(start + limit, range.end + 1)
        const page = order.slice(start, end)
        const entries = await readSyncEntries(page)
        const next = end <= range.end ? (page[page.length - 1] ?? null) : null
        rootPageAfter = page[page.length - 1] ?? null
        rootPageIndex = end - 1
        return { entries, next }
      },
    },
    opts: {
      // 写入者 id 是库级的（每个库独立），不再是装机的 deviceId——
      // 否则同机多库/整目录克隆 join 后，各实例把对方的包当自己的跳过。
      dev: syncStatusCache.writerId ?? syncDeviceId,
      schema: SYNC_SCHEMA_VERSION,
      // 与主进程同源（见 `syncStatusCache.epoch`）：两边不一致会让 AAD 不匹配
      epoch: syncStatusCache.epoch,
      now: () => Date.now(),
    },
  })
}

/** 从没同步过（冷启动要 bootstrap） */
let hasSyncedBefore = false
/** 距上一次快照又攒了几个包 */
let packsSinceSnapshot = 0
/** 自上次快照以来的日志字节阈值：涨到它就拍（内容寻址后边际上传只是变更页） */
const SNAPSHOT_LOG_BYTES = 32 * 1024 * 1024
/** 截断的宽限期：包与快照都要过它才可删 */
const TRUNCATE_GRACE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * **这个属性名是不是 asset 类型**（值即资产引用）。
 *
 * 定义块上的 `_kind` 是唯一判据（`core/props/props.ts` 的 kind 表）；没有定义的
 * 属性名（手写进 props 的孤儿值）按「不是」处理——猜错会把任意字符串当 hash 去搬字节。
 *
 * 为什么在这里现算而不是缓存：定义表随库变（新建/删除定义），而一次同步只问一遍；
 * 缓存一处就得管失效，省下的那点遍历不值一条新状态。
 */
function isAssetKindProp(name: string): boolean {
  const def = kb.propDefs().find((d) => d.id === name)
  return def !== undefined && propKindOf(def) === 'asset'
}

/** 同步**配置**的半边：存到哪与钥匙；不含运行状态与动作 */
const syncConfigBase = (): SyncConfigDeps => {
  const bridge = LIBRARY_BRIDGE
  return {
    facts: () => syncFacts(),
    refresh: () => refreshSyncStatus(),
    target: () => syncStatusCache.target,
    /** 保存一种存储并改用它：校验判据住在 core（`target.ts`），两边共用一份 */
    saveTarget: async (kind, values) => {
      const r = (await bridge?.syncTargetSet?.(kind, values).catch(() => undefined)) as
        | { ok?: boolean; issues?: TargetIssue[]; error?: string }
        | undefined
      if (r?.ok) {
        await refreshSyncStatus()
        autoSync.wake()
        return { ok: true }
      }
      if (r?.issues && r.issues.length > 0) return { ok: false, issues: r.issues }
      // 钥匙串写不进与库设置写不进是两件事
      return { ok: false, error: r?.error === 'keychain' ? t('ui.sync.err.keychain') : t('ui.sync.err.save') }
    },
    pickFolder: async () => {
      const r = (await bridge?.syncPickFolder?.()) as { ok?: boolean; path?: string; error?: string } | undefined
      if (r?.ok && typeof r.path === 'string') return r.path
      if (r?.error) app.toast(syncReasonText(r.error), 'warn')
      return null
    },
    setAuto: async (on) => {
      await bridge?.syncAutoSet?.(on)
      await refreshSyncStatus()
      autoSync.wake()
    },
    testConnector: async () => {
      const r = (await bridge?.syncTestConnector?.()) as { ok?: boolean; reason?: string; hasLibrary?: boolean } | undefined
      if (r?.ok) return { ok: true, hasLibrary: r.hasLibrary === true }
      return { ok: false, reason: syncReasonText(r?.reason) }
    },
    createKey: async () => {
      const r = (await bridge?.syncCreateKey?.()) as { ok?: boolean; recoveryCode?: string; error?: string } | undefined
      if (!r?.ok || typeof r.recoveryCode !== 'string') throw new Error(r?.error ?? 'create-failed')
      await refreshSyncStatus()
      autoSync.changed()
      autoSync.wake()
      return r.recoveryCode
    },
    unlock: async (code) => {
      const r = (await bridge?.syncUnlock?.(code)) as { ok?: boolean; reason?: string } | undefined
      await refreshSyncStatus()
      autoSync.wake()
      if (r?.ok) return { ok: true }
      const reason = r?.reason
      return {
        ok: false,
        reason: reason === 'bad-code' || reason === 'wrong-library' ? reason : 'wrong-code',
      }
    },
    exportKey: () => fetchExportKey(),
    keychainSecure: () => syncStatusCache.keychainSecure,
    available: () => LIBRARY_BRIDGE?.syncStatus !== undefined,
    join: (raw, name) => joinExisting(raw, name),
    snapshots: () => listSnapshots(),
    snapshotNow: (label) => snapshotNow(label),
    forkSnapshot: (snapshotName) => forkSnapshot(snapshotName),
    deleteSnapshot: (snapshotName) => deleteSnapshot(snapshotName),
    stateConflicts: () => {
      const state = libraryStateOf(device)
      const currentByKey = new Map(cellsOfLibraryState(state).map((c) => [c.key, c.value]))
      return (state.conflicts ?? []).map((entry) => ({
        id: entry.id,
        field: entry.cellKey,
        current: conflictValuePreview(currentByKey.get(entry.cellKey)),
        other: conflictValuePreview(entry.value),
      }))
    },
    resolveStateConflict: (id, action) => {
      const current = libraryStateOf(device)
      applyLibraryStateToDevice(action === 'take' ? takeStateConflict(current, id) : keepStateConflict(current, id))
      refreshAfterExternalWrite()
    },
    toast: (text, kind) => app.toast(text, kind),
  }
}

/**
 * **启动时把同步那侧的账对齐一次**：先问状态，再跑一轮。
 *
 * 不阻塞启动（`void`）：同步不是启动的必要条件，它坏了不该让应用打不开。
 *
 * ⚠️ 顺序是判据：`refreshSyncStatus` 还没回来时 epoch／`joinPending` 是旧值，
 * 带着旧 epoch 跑会解不开包（AAD 不匹配 ⇒ 静默跳过全部）。
 */
void refreshSyncStatus()
  .then(async () => {
    /**
     * **启动时同步一轮**（问完状态之后）。
     *
     * 为什么要有它：同步原先只在「立即同步」按钮与「加入已有密钥」那一刻发生——
     * 打开应用后看到的永远是上次退出前的样子，两台机器必须各自手动点才见面。
     * 判据是体验而非调度：**打开时已最新**。这一轮不需要定时器，也不需要后台常驻。
     *
     * 三个边界：
     *   · **失败不打扰**：没钥匙／没连接器／离线都是正常状态（`runSyncOnce` 会早退，
     *     状态由顶栏指示器说明），这里只把 `reason` 记进开发者日志，不弹 toast——
     *     启动就弹一条「同步失败」会让「偶尔离线」看起来像故障；
     *   · **等状态就位再跑**：`refreshSyncStatus` 还没回来时 `syncStatusCache.epoch`／
     *     `joinPending` 都是旧值，带着旧 epoch 跑会解不开包（AAD 不匹配 ⇒ 静默跳过全部）；
     *   · **不挡启动**：`void`，且失败不影响本地可用。
     *
     * ⚠️ 退出时不推（切走窗口时已经推过，见 `autoSync.leaving`）：关窗握手只有 1.5s 预算（`CLOSE_ACK_TIMEOUT_MS`），而推送要走网络，
     *    必然被超时截断——那会造出「以为同步了」的假信心，比不做更糟。未同步的编辑留在
     *    本地库里（落盘有保证），下次启动这一轮会把它推上去。
     */
    if (syncStatusCache.target?.auto === false) return
    const r = await runSyncTracked('quiet')
    if (!r.ok) console.info('[sync] boot sync skipped:', r.reason)
  })
// 窗口回焦时再问一次：别处的动作可能改了「已同步/失败/锁定」——指示器不能一直说旧话
window.addEventListener('focus', () => {
  void refreshSyncStatus()
})

/**
 * 点中阅读面一条摘录高亮 → 右槽打开它**现在住的容器**并落行到它。
 *
 * 容器按摘录的真实父块找（默认新建时父即书；被拖到别处后父跟着变）——
 * 定位是「它住在哪」，不是「它从哪本书来」。顶层摘录没有父 ⇒ 容器就是它自己。
 * 人不离阅读面：中栏继续读，右槽卡里那一行可直接改。
 */
function locateCiteInDock(excerptId: string): void {
  const excerpt = kb.get(excerptId)
  if (!excerpt) return
  const path = kb.pathOf(excerptId)
  const containerId = path.length >= 2 ? path[path.length - 2]!.id : excerptId
  app.openInDock(containerId, 'right')
  focusBlockInDock('right', containerId, excerptId)
}

/**
 * 阅读面的依赖（表面宿主在构造 `ReaderFace` 时现取）。
 *
 * 这里只做「连接」：字节地址来自资产索引、摘录来自 `cites` 边、进度住设备偏好。
 * 面自己不认识库，也不写库——摘录那一笔回到 `pageDeps.run`（一条撤销）。
 */
function readerFaceDeps(): ReaderFaceDeps {
  return {
    bookTitle: (id) => {
      const b = kb.get(id)
      return b ? blockLabel(b) : ''
    },
    bookAsset: (id) => {
      const b = kb.get(id)
      if (!b) return null
      const source = assetSourceOf(b)
      const view = source ? sourceViewOf(source) : null
      if (!source || !view || !assetViewUsable(view)) return null
      const kind = readerKindOf(source, view.mime)
      return kind ? { url: view.url, kind } : null
    },
    progressOf: (id) => prefs().readingProgress[id],
    onProgress: (id, p) => {
      prefs().readingProgress[id] = p
      scheduleDeviceSave()
      // 书卡进度是这一行的投影：回到大纲时立刻是对的
      repaintBlock(id)
    },
    fontScaleOf: () => prefs().readerFontScale,
    onFontScale: (scale) => {
      prefs().readerFontScale = scale
      scheduleDeviceSave()
    },
    citesOf: (id) => {
      const out: { blockId: string; locator: CiteLocator }[] = []
      for (const src of kb.backrefBlocksOf(id)) {
        const b = kb.get(src.blockId)
        const cite = b ? citeOf(b) : null
        // 反链是「谁指向我」的五类并集；这里只要摘录（`_cite` 指向这本书）
        if (cite && cite.block === id) out.push({ blockId: src.blockId, locator: cite.locator })
      }
      return out
    },
    onExcerpt: (id, text, locator) => createExcerpt(id, text, locator),
    onAnnotate: (id, text, locator) => annotateExcerpt(id, text, locator),
    onRegionExcerpt: async (id, blob, locator) => (await createRegionExcerpt(id, blob, locator, false)) !== null,
    onRegionAnnotate: async (id, blob, locator) => (await createRegionExcerpt(id, blob, locator, true)) !== null,
    onRegionMask: async (id, blob, locator) => {
      const made = await createRegionExcerpt(id, blob, locator, false)
      const image = made === null ? undefined : kb.get(made)
      if (!image) return false
      await imageArrived(image)
      cards.editMasks(image.id)
      return true
    },
    onRegionOcrText: ocrManager ? (blob) => recognizeRegionText(blob) : undefined,
    onCiteActivate: (excerptId) => locateCiteInDock(excerptId),
    layers,
    onOpenInDock: () => void app.openReaderInDock(),
    onExit: () => closeReader(),
  }
}

/**
 * 摘录 ＝ 书的一个子块：`content` 是引文（唯一一份），`_cite` 记出处与位置。
 *
 * 一笔事务（`pageDeps.run` 记一条撤销）：跨行划选与区域 OCR 在面那一侧已折成一格空白。
 * 落点是书块 children 末尾（创建序）；不按书内位置做魔法插入——那是排序/视图的事。
 * 批注是这同一笔的加项：摘录子树自带一个空子块，一次撤销连摘录带子块一起回去，
 * 不留「撤了批注、摘录还在」的半批。
 */
function insertExcerptBlock(bookId: string, excerpt: Block): boolean {
  const book = kb.get(bookId)
  if (!book) return false
  pageDeps.run((tx) => tx.insert(excerpt, bookId, book.children.length))
  // 插的是**新行**：逐行 repaint 对还没有 DOM 的块是 no-op，必须整屏重排
  refreshAfterExternalWrite()
  return true
}

function createExcerpt(bookId: string, text: string, locator: CiteLocator): boolean {
  const { excerpt } = mkExcerptBlock(bookId, locator, text)
  return insertExcerptBlock(bookId, excerpt)
}

/**
 * 批注的落点与点摘录高亮同一条通路：右槽开书卡、光标落进批注子块。
 * 人不离阅读面（中栏继续读）；容器就是这本书（新摘录的父亲），不按路径现推。
 */
function focusAnnoInDock(bookId: string, annoId: string): void {
  app.openInDock(bookId, 'right')
  focusBlockInDock('right', bookId, annoId)
}

function annotateExcerpt(bookId: string, text: string, locator: CiteLocator): boolean {
  const { excerpt, anno } = mkExcerptBlock(bookId, locator, text, { annotate: true })
  if (!anno || !insertExcerptBlock(bookId, excerpt)) return false
  focusAnnoInDock(bookId, anno.id)
  return true
}

/**
 * **记一笔**：把媒体播放层的当前时刻记成媒体块的子块（位置即归属）。
 *
 * 复用摘录那条插入通路（children 末尾、一笔撤销、整屏重排），不另立第二套落点判据；
 * 右槽开视频卡是为了让用户当场写——中栏继续播/停，笔记列在旁边。
 * 光标落点失败（窗口卡还没画出行）不补偿：笔记已经插入，点一下即可。
 */
function captureVideoNote(videoId: string, at: number): boolean {
  const video = kb.get(videoId)
  if (!video) return false
  const { excerpt } = mkExcerptBlock(videoId, { kind: 'video', at }, '')
  if (!insertExcerptBlock(videoId, excerpt)) return false
  app.openInDock(videoId, 'right')
  focusBlockInDock('right', videoId, excerpt.id)
  return true
}

/**
 * 区域摘录 ＝ 书的一个资产子块：`_asset` 是裁剪后的字节，`_cite` 记出处与矩形。
 *
 * 顺序只能是「先入库、再开事务」：字节入库是异步且在事务外的，反过来会造出一个
 * 指向不存在字节的资产块。撤销只回滚块本身，字节留在库里（资产 GC 未做，与粘贴
 * 图片同一代价）。
 */
async function createRegionExcerpt(bookId: string, blob: Blob, locator: CiteLocator, annotate: boolean): Promise<string | null> {
  const book = kb.get(bookId)
  if (!book) return null
  const meta = await assets.putAssetBlob(blob)
  if (!meta) return null
  const { excerpt, anno } = mkExcerptBlock(bookId, locator, '', {
    props: { [ASSET_PROP]: meta.hash },
    annotate,
  })
  setBlockType(excerpt, ASSET_TYPE)
  if (!insertExcerptBlock(bookId, excerpt)) return null
  if (anno) focusAnnoInDock(bookId, anno.id)
  return excerpt.id
}

/** 助手装配晚于表面宿主（编辑器依赖先就位）：用活引用承接中心表面挂载 */
const assistantHolder: { current: AssistantEntry | null } = { current: null }

const surface = setupSurface({
  kb,
  mountFolder: (id) => library.mountFolder(id),
  getRegistry: () => registry,
  renderDocks: () => renderDocks(),
  ensureDoc: (ids, then) => ensureDocsLoaded(ids, then),
  getChrome: () => chrome,
  searchDeps: searchFaceDeps,
  settingsDeps: settingsFaceDeps,
  readerDeps: readerFaceDeps,
  cards,
  mountAssistant: host => assistantHolder.current?.mountTab(host) ?? (() => {}),
  confirm: (o) => layers.confirm(o),
  newTabDeps,
  calendarDeps: () => ({
    kb,
    store: blocks,
    today: () => todayISO(),
    refLabel: (id) => {
      const b = kb.get(id)
      return b ? blockLabel(b, (mid) => kb.get(mid)) : ''
    },
    openDate: (date, place) => {
      void registry.invoke('core.journal/open', { date, place: place ?? 'center' }, 'calendar')
    },
    openBlock: (id, place) => app.openBlock(id, place ?? 'center'),
    openCalendarSettings: () => {
      void registry.invoke('core.settings/open', { section: 'calendar' }, 'calendar')
    },
    openDatePicker: (anchorEl, initial, mode, onPick, mark) => {
      layers.openPopover(
        (host) => {
          host.classList.add('datepick-pop')
          host.appendChild(
            datePicker({
              initial,
              scale: mode,
              onPick: (date, pickedMode) => {
                onPick(date, pickedMode ?? mode)
                layers.closePopover()
              },
              ...(mark ? { mark } : {}),
            }),
          )
        },
        () => {
          const r = anchorEl.getBoundingClientRect()
          return r.width > 0 && r.height > 0 ? r : null
        },
        undefined,
        { el: anchorEl },
        'below',
      )
    },
  }),
})

/**
 * 持久化装配：库与设备两个写队列、防抖、事务收尾都收在这一节。
 * 它在 chrome 之后装配（保存失败要挂常驻告警），而持久化的函数没有更早的顶层调用
 * ——全是运行时触发，挪到这里是安全的。
 */
/**
 * **一次性数学形状迁移**：旧的 display MathRun（content）搬进 `_math` 身体。
 * 必须在编辑器首帧前跑；change 交给 `bootOps`，首笔落盘写回（不是永久双读）。
 */
let bootMathMigrated = false
{
  const mathMigrations = migrateMathBlocks(blocks.blocks)
  for (const { before, after } of mathMigrations) bootOps.push(...diff([before], [after]))
  bootMathMigrated = mathMigrations.length > 0
}

const {
  syncSections,
  saveNow,
  flushSave,
  flushForClose,
  scheduleSave,
  forceReplaceNow,
  saveDeviceNow,
  flushDeviceSave,
  scheduleDeviceSave,
  txRun,
  run,
  kernelDone,
  getLastOps,
  clearPendingOps,
  addOps,
} = setupPersistence({
  store,
  kernel: kernelClient,
  ...(LIBRARY_BRIDGE ? { reloadAfterSave: () => window.location.reload() } : {}),
  applyKernelOps: (ops) => applyOpsToView(ops),
  onEdit: () => {
    if (!applyingRemote) autoSync.changed()
  },
  deviceStore,
  device,
  blocks,
  kb,
  bootState,
  /**
   * **内存这份与盘上那份是同一份吗**。判据是「读到过」：
   * 从盘上读来的 ⇒ 盘上已有内容，第一笔照常增量；否则（种子／旧库作废）⇒
   * 第一笔要写 genesis（`diff([], 模型)`），行与日志一起从零开始。
   */
  loadedFromDisk: boot.status === 'ok',
  bootOps,
  errText,
  layers,
  getWs: () => ws,
  getMainEd: () => mainEd,
  getChrome: () => chrome,
  isQuiet: () => quiet,
})
kernelTxDone = kernelDone

/** 装载期迁移的出口：与普通编辑同一笔队列，防抖落盘带走。 */
enqueueLoadedMathOps = (ops) => {
  addOps([...ops])
  scheduleSave()
}
if (bootMathMigrated) scheduleSave()

const {
  triggers,
  triggerState,
  showMenu,
  openAutomationMenu,
  openTrigger,
  refreshTrigger,
  openMirrorTrigger,
  closeMirrorTrigger,
  openPagePicker,
  refreshSelectionBar,
  dismissSelectionBar,
  showSelectionRefPicker,
  toggleColorAxis,
} = setupRetrieval({
  libraryFoldersAbove: library.foldersAbove,
  ws,
  kb,
  layers,
  uiCtx,
  keyHints,
  prefs,
  getEd: () => ed,
  wirePreview: (editor, change) => wireViewEditor(editor, change, 'ref-peek', false),
  isMac,
  // registry 与面板晚于本片装配：闭包现取
  getRegistry: () => registry,
  getPanels: () => panels,
  scheduleDeviceSave,
  // 视图菜单晚于本片装配：右键菜单里那两行改成级联，行/表单都经闭包现取
  decorateBlockMenuRows: (rows) => viewMenus.decorateBlockViewRows(rows),
  // 工作集部分装载：# / ## / Shift+Enter 走候选流分页按需补全，Web 单库不传
  ...(workset ? { queryLoad: { client: libraryClient, workset, store: blocks } } : {}),
  libraryKey: () => `${desktopLibraryId}:${blocks.swapCount}`,
  isComposing: () => ed.probe.isComposing,
})

/**
 * 目录行的右键菜单：**块操作复用记录面块菜单**（同一份 `surface:'record'` 分域，
 * inspect/delete 等都在里面），再把**这一行的归属边操作**作为 extraRows 并入。
 * `parentId` 决定"摘哪条边"——多父块有多行，右键只摘这一行代表的那条；
 * 根（无 parentId）没有边可摘，那一行就不出现。清理失效归属只在真有 gone 边时条件出现。
 */
showDirectoryMenu = (blockId, parentId, anchor, trigger, face) => {
  const b = kb.get(blockId)
  if (!b) return
  const extra: MenuRow[] = []
  if (parentId) {
    extra.push({
      id: 'removeEdge',
      label: t('cmd.belongs.remove'),
      hint: '',
      command: 'core.belongs-to/remove',
      args: { childId: blockId, parentId },
      group: 'block/0-belongs',
    })
  }
  if (danglingOf(b, adjacency()).gone.length > 0) {
    extra.push({
      id: 'pruneEdges',
      label: t('cmd.belongs.prune'),
      hint: '',
      command: 'core.belongs-to/prune',
      args: { childId: blockId },
      group: 'block/0-belongs',
    })
  }
  /**
   * 身份动作按**面**收窄（不是按块的 when——when 只知道这块有没有露面，不知道看的是哪一面）：
   *   · 页面：加标签露面（标记为标签）＋摘页露面（取消页标记）；**不给**取消标签标记——
   *     页面的主任务是管"页"，标签那边的事去标签面做。
   *   · 标签面：对称——加页露面＋摘标签露面；不给取消页标记。
   *   · 属性/自动化面：身份由 `_kind`/`_automation` 派生，没有可摘的露面，也不需要
   *     "把它变成页/标签"——四个身份动作全不给。
   * 其余块能力（复制/插入/转为/视图/聚焦/打开/快捷/移动到/自动化菜单）一律收窄。
   */
  const IDENTITY = ['core.block/as-page', 'core.block/unpage', 'core.block/as-tag', 'core.block/untag']
  const identityOmit =
    face === 'page'
      ? ['core.block/untag']
      : face === 'tag'
        ? ['core.block/unpage']
        : IDENTITY
  showMenu({
    kind: 'menu',
    prefix: 'block/',
    anchor,
    trigger,
    // 与编辑器面块菜单同一把块 key：同一块再触发一次按 key toggle，不靠行节点身份
    triggerKey: `block:${blockId}`,
    width: 260,
    target: { blockId, surface: 'record' },
    omitCommands: [
      'blockCopy/', 'core.automation/menu', 'core.block/open-parent', 'core.block/move-to',
      'core.view/menu', 'core.view/options', 'core.block/focus-block',
      'core.dock/open-block', 'core.dock/add-shortcut',
      ...identityOmit,
    ],
    ...(extra.length ? { extraRows: extra } : {}),
    /**
     * 块配置是"换任务"：菜单 A 关掉，配置浮层 B **原位替换**（贴触发器顶），
     * 锚点跟触发元素实时走（滚动仍跟着那一行），其余命令仍走注册表——
     * 不为一处落点改命令声明。
     */
    onPick: (row) => {
      if (row.command === 'core.block/configure') {
        panels.openBlockConfig(blockId, {
          anchor: () => (trigger.isConnected ? trigger.getBoundingClientRect() : null),
          placement: 'over',
        })
        return
      }
      if (row.command) registry.invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'menu')
    },
  })
}

/**
 * 键位覆盖的**唯一写点**：按行的派生归属进对应的那份偏好（落盘）＋ 注入绑定层（读时生效）。
 * 注入和保存必须同时发生——只存不注入，改完的键位要重启才认。
 */
function patchKeys(scope: 'library' | 'device', next: Record<string, string | null>): void {
  if (scope === 'library') {
    prefs().libraryKeys = next
    setLibraryKeys(next)
  } else {
    prefs().keys = next
    setUserKeys(next)
  }
  scheduleDeviceSave()
}

/** 种子提供的规则走用户绑键同一条写路径配库态 ⌘↵；删了就删了，不重建 */
if (seededTaskRuleId !== undefined) {
  patchKeys('library', { ...prefs().libraryKeys, [taskRuleKeyId(seededTaskRuleId)]: 'mod+enter' })
}

const {
  writeProps,
  repaintBlock,
  repaintRollupDependents,
  blockName,
  addBlockRole,
  setBlockColor,
  setBlockFill,
  setBlockDye,
  setBlockIcon,
  setBlockCover,
  setAssetCover,
  setCalloutVariant,
  convertToQuote,
  removeBlockRole,
  applyBlockType,
  setAssetWidth,
  setAssetAlign,
  refLabelOf,
  propsLineModeOf,
  managePendingOpenOf,
  toggleManagePending,
  openPropsLineMenu,
} = setupBlockProps({
  ws,
  blocks,
  kb,
  kbGet,
  // 类方法脱手调用会丢 this（openMenu 第一行读 this.open 就炸）——包一层闭包保住绑定
  openMenu: (o) => layers.openMenu(o),
  prefs,
  txRun,
  scheduleSave,
  scheduleBadge,
  // 面板与 App 门面都晚于本片装配：闭包现取，调用期才解引用
  scheduleDrawer: () => panels.scheduleDrawer(),
  getEd: () => ed,
  getMainEd: () => mainEd,
  remoteUndo: DESKTOP_LIBRARY,
  toast: (text, kind) => app.toast(text, kind),
  openBlockConfig: (id, opts) => app.openBlockConfig(id, opts),
  setPropsLineMode: (id, mode) => app.setPropsLineMode(id, mode),
  shortId,
})

afterKernelOps = (ops, changed) => {
  autoSync.changed()
  if (!mainEd) return
  if (structuralOf(ops)) mainEd.reloadFromStore(true, undefined, true)
  else for (const id of changed) repaintBlock(id)
  repaintRollupDependents(changed)
  scheduleBadge()
  panels?.scheduleDrawer()
}

/**
 * 主进程选一个本机文件 → 外部引用描述。渲染层不拿绝对路径；坏形状/失败一律
 * 给一句明确的文案（用户刚点了「引用」，静默返回最糟）。
 */
async function pickExternalRef(): Promise<{ ref: AssetRef; name: string } | null> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.externalPickMedia) {
    app.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return null
  }
  let raw: unknown
  try {
    raw = await bridge.externalPickMedia()
  } catch {
    app.toast(t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  if (!raw || typeof raw !== 'object') {
    app.toast(t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  const r = raw as { status?: unknown; ref?: unknown; name?: unknown; code?: unknown }
  if (r.status === 'canceled') return null
  if (r.status !== 'ok' || !isAssetRefValue(r.ref) || typeof r.name !== 'string') {
    app.toast(r.code === 'unsupported' ? t('ui.asset.unsupported') : t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  return { ref: r.ref, name: r.name }
}

/**
 * 重新定位外部根：主进程弹目录、校验、换路径；渲染层只认三种结果。
 * 取消不报错（用户自己的选择），失败给一句话由调用方决定措辞。
 */
async function relocateExternalRoot(rootId: string): Promise<'ok' | 'canceled' | 'failed'> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.externalRemap) return 'failed'
  let raw: unknown
  try {
    raw = await bridge.externalRemap(rootId)
  } catch {
    return 'failed'
  }
  if (!raw || typeof raw !== 'object') return 'failed'
  const status = (raw as { status?: unknown }).status
  if (status === 'ok') return 'ok'
  if (status === 'canceled') return 'canceled'
  return 'failed'
}

/**
 * **来源互转与打开的桥调用**：信封解析与 `pickExternalRef` 同形（status 三态、
 * 失败给一句话、取消不报错）；路径只在主进程，渲染层交出去的是来源描述。
 */
/** 已知路径直接登记成外部引用（Alt 拖放）：路径由主进程复验，渲染层只交字符串 */
async function registerExternalPathViaBridge(path: string): Promise<AssetRef | null> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.externalRegisterPath) {
    app.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return null
  }
  let raw: unknown
  try {
    raw = await bridge.externalRegisterPath(path)
  } catch {
    app.toast(t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  const r = (raw && typeof raw === 'object' ? raw : {}) as { status?: unknown; ref?: unknown; code?: unknown }
  if (r.status === 'canceled') return null
  if (r.status !== 'ok' || !isAssetRefValue(r.ref)) {
    app.toast(r.code === 'unsupported' ? t('ui.asset.unsupported') : t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  return r.ref
}

async function copyIntoLibraryRef(ref: AssetRef): Promise<AssetMeta | null> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.assetCopyIntoLibrary) {
    app.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return null
  }
  let raw: unknown
  try {
    raw = await bridge.assetCopyIntoLibrary(ref)
  } catch {
    app.toast(t('ui.asset.putFailed'), 'warn')
    return null
  }
  const r = (raw && typeof raw === 'object' ? raw : {}) as { status?: unknown; meta?: unknown; code?: unknown }
  if (r.status !== 'ok') {
    app.toast(
      r.code === 'offline' ? t('ui.asset.sourceOffline') : r.code === 'unreadable' ? t('ui.asset.sourceUnreadable') : t('ui.asset.putFailed'),
      'warn',
    )
    return null
  }
  const meta = assetMetaFrom(r.meta)
  if (!meta) app.toast(t('ui.asset.putFailed'), 'warn')
  return meta
}

async function referenceFromHash(hash: string, name: string): Promise<AssetRef | null> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.assetReferenceFromHash) {
    app.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return null
  }
  let raw: unknown
  try {
    raw = await bridge.assetReferenceFromHash(hash, name)
  } catch {
    app.toast(t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  const r = (raw && typeof raw === 'object' ? raw : {}) as { status?: unknown; ref?: unknown }
  if (r.status === 'canceled') return null
  if (r.status !== 'ok' || !isAssetRefValue(r.ref)) {
    app.toast(t('ui.asset.referencePickFailed'), 'warn')
    return null
  }
  return r.ref
}

async function openAssetSource(source: AssetSource): Promise<boolean> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.assetOpenSource) {
    app.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return false
  }
  try {
    const raw = await bridge.assetOpenSource(source)
    const r = (raw && typeof raw === 'object' ? raw : {}) as { status?: unknown }
    if (r.status !== 'ok') app.toast(t('ui.asset.openFailed'), 'warn')
    return r.status === 'ok'
  } catch {
    app.toast(t('ui.asset.openFailed'), 'warn')
    return false
  }
}

async function exportAssetSource(source: AssetSource, name: string): Promise<boolean> {
  const bridge = LIBRARY_BRIDGE
  if (!bridge?.assetExportSource) {
    app.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return false
  }
  try {
    const raw = await bridge.assetExportSource(source, name)
    const r = (raw && typeof raw === 'object' ? raw : {}) as { status?: unknown }
    if (r.status === 'canceled') return false
    if (r.status !== 'ok') app.toast(t('ui.asset.exportFailed'), 'warn')
    return r.status === 'ok'
  } catch {
    app.toast(t('ui.asset.exportFailed'), 'warn')
    return false
  }
}

const assets = setupAssets({
  assetStore,
  shouldCompressImages: () => prefs().imageAvif,
  // 本机路径（桌面壳）：大文件走主进程流式写入；web 桥没有这格 ⇒ 恒走整份路
  pathOfFile: LIBRARY_BRIDGE?.assetPathForFile
    ? (blob) => LIBRARY_BRIDGE!.assetPathForFile!(blob as File) || null
    : undefined,
  getEd: () => ed,
  // 面板与角标都晚于本片装配：闭包现取（订阅回调只在运行期触发）
  scheduleDrawer: () => panels.scheduleDrawer(),
  scheduleBadge: () => scheduleBadge(),
  toast: (text, kind) => app.toast(text, kind),
  blocks,
  repaintBlock,
  /** 外部状态只换身体：不重算引用来源（名字没变） */
  repaintRow: (blockId) => repaintBlockInLiveEditors(blockId),
  /**
   * 重新链接：写这一块的 `_ref`。走 `writeProps` 而不是某个编辑器的 InsertOps——
   * 它按块 id 写经主编辑器的共享事务，并且自带「重画这一行」与撤销记录。
   */
  replaceAssetSource: (blockId, source) => {
    const b = kb.get(blockId)
    if (!b || blockTypeOf(b) !== ASSET_TYPE) return false
    writeProps(blockId, () => writeBlockSource(b, source))
    return true
  },
  relocateRoot: relocateExternalRoot,
  /**
   * **空行 ⇒ 资产块**（贴图／引用本机媒体）：判据与写路径都在编辑器那一侧，
   * 资产这片只把「来源已经确定」这个事实交给它。
   */
  turnBlankIntoAssetBlock: (blockId, source, title) => ed.insert.turnBlankIntoAssetBlock(blockId, source, title),
  /** 显式「插入资产块」：空行原地变身，有字则在下面新建一块 */
  insertAssetBlockAfter: (blockId, source, title) => ed.insert.insertAssetBlockAfter(blockId, source, title),
  /** 媒体草稿原地输入框：把来源填进这一块（不新建块） */
  fillMediaDraft: (blockId, source, title) => {
    const b = kb.get(blockId)
    if (!b || blockTypeOf(b) !== ASSET_TYPE) return false
    writeProps(blockId, () => {
      writeBlockSource(b, source)
      if (title !== undefined && title.trim() !== '') writeBlockContent(b, textRuns(title.trim()))
    })
    return true
  },
  pickExternalRef,
  registerExternalPath: LIBRARY_BRIDGE?.externalRegisterPath ? registerExternalPathViaBridge : undefined,
  copyIntoLibraryRef: LIBRARY_BRIDGE?.assetCopyIntoLibrary ? copyIntoLibraryRef : undefined,
  referenceFromHash: LIBRARY_BRIDGE?.assetReferenceFromHash ? referenceFromHash : undefined,
  openSource: LIBRARY_BRIDGE?.assetOpenSource ? openAssetSource : undefined,
  exportSource: LIBRARY_BRIDGE?.assetExportSource ? exportAssetSource : undefined,
  /** 一次粘贴里的几张图共用一个撤销条目 */
  runGroup: <T,>(fn: () => T): T => app.runGroup(fn),
  /** 到达事件①：字节入库（粘贴／选文件／属性值）→ OCR 交互道 */
  ensureOcr: (meta) => ensureOcrForMetas([meta]),
  // 导入完直接换电脑也要收得到
  onAssetImported: () => autoSync.changed(),
})


/**
 * 打开的是盘上已有的库 ⇒ 现在就检查索引；种子／换库那条路要等第一笔 replace
 * 落盘（`onReplace`）之后才重建，否则会先给一份还没写进库的森林建索引。
 * （工作集模式下「重建/扫描都不做」的门在服务里：`SearchDeps.isPartial`。）
 */
if (boot.status === 'ok') search.start()

/**
 * **开库／恢复／旧库升级的 OCR 兜底：缺格游标**（第三个触发粒度）。
 *
 * 顺序纪律：后台道等 FTS 重建结束（ready 或「重建跑完但没成功」）再起——两条 O(N)
 * 的活不重叠。已有索引时不等；没有就主动排一轮重建再等它落定（`rebuild` 是幂等的，
 * 这里只排一次；部分装载模式由服务自己挡掉，游标就绪但计划为空，标记照落）。
 * 交互道（粘贴／同步落地）不受这个门限制。
 */
if (ocrManager) {
  const manager = ocrManager
  /**
   * 已有索引直接放行；盘上库还没索引就先排一轮重建再等它落定。种子／换库那条路
   * 不在这里建索引（第一笔 replace 之后由服务自己排），后台道先跑——它只写资产行，
   * 索引行等重建时按同一份组合投影补回来。
   */
  const settled = boot.status === 'ok' && search.status() !== 'ready' ? search.rebuild() : Promise.resolve()
  void settled.finally(() => manager.startBackground(() => search?.status() !== 'building'))
}

/* ------------------------------------------------------------ 关闭握手（Electron 库面） */

/**
 * 主进程关窗之前会发 `qua:flush`；可写库和设备队列成功后回 ack，只读库保留原始字节。
 *
 * 为什么要两条队列都等：库编辑和设备布局各自防抖，任一失败都必须让主进程保留窗口。
 */
LIBRARY_BRIDGE?.onFlush?.(async () => {
  // ⚠️ 不能走 `store.settle()`：它只等调用时刻已进队列的提交，而 `saveNow()` 刚启动的
  // 那批要到微任务里才真的进门面队列——settle 抓旧 tail 先 ack，主进程关库毁窗时
  // 批次还没出门（真库上链路慢，必现）。`flushSave` 按在途链循环等待，才是「发完」。
  return await flushForClose()
})

/* ------------------------------------------------ 浮层（装配在 wiring/atom-popovers） */

/**
 * 实例字段卡需要的读写能力（`setupPanels` 之后才有 `pickRef`，所以先留变量）。
 * ⚠️ 值只写记录块：`setValue` 收的是 recordId，浮层拿不到宿主块。
 */
let objFieldDeps: ObjFieldDeps | undefined
let popovers: ReturnType<typeof setupAtomPopovers>

/** 行内原子浮层/右键菜单/露面点击的唯一口径；deps 全是活引用（app/registry/ws 都晚于此处初始化） */
popovers = setupAtomPopovers({
  kb,
  prefs,
  uiCtx,
  isMac,
  shortId,
  getRegistry: () => registry,
  getActiveBlock: () => activeBlock(),
  getMainEd: () => mainEd,
  getWs: () => ws,
  openBlockRoute: (id, place) => app.openBlock(id, place),
  openJournalRoute: (date, place) => app.openJournal(date, place),
  openNotePopover: (sig) => app.openNotePopover(sig),
  layers,
  getEd: () => ed,
  canFetchLinkTitle: Boolean(LIBRARY_BRIDGE?.fetchLinkTitle),
  toast: (msg, kind) => app.toast(msg, kind),
  showMenu,
  objFieldDeps: () => objFieldDeps,
})

/** 两个 hover 面共用的反链 readiness 闸：判据与补装只在这里写一遍，各面拿自己的代次 */
const refReady = createRefsReady({
  // 预览面自己开行流（先出第一页再按滚动补），不再为 hover 预装整栏引用。
  settled: () => true,
  ensure: (_id, then) => then(),
})

/**
 * **引用数徽标的 hover 浮层**：浮层里是第三个表面（同一台 `MountArea`），
 * 块行行尾与引用栏抬头两枚 chip 都由它的全局委托命中，不逐枚绑事件。
 *
 * 点 chip 走 `openAtBar`：**先 zoom 到被引用块**，因为底部挂载区是按段根建的，
 * 不换宿主的话那一栏显示的是整页的反链、答非所问；zoom 之后宿主才是这一块，
 * 此刻激活反链栏才是「谁引用了它」。
 */
const refPeek = createRefPeek({
  createArea: (target) => panels.createRefPeekArea(target),
  ready: refReady.owner(),
  openAtBar: (id) => {
    // 导航是异步的（未装载的目标先补子树）：收尾挂在这一条路由上，不再用 rAF 猜。
    app.openBlock(id, 'center', {
      after: () => {
        panels.activateRefsFor(id)
        document.querySelector<HTMLElement>('#editor .sec-mount')?.scrollIntoView({ block: 'start' })
      },
    })
  },
})

/**
 * **块链接的悬浮预览**：hover 任意块链接 → 目标块的真编辑器。
 *
 * 独立一份 `faceEditorSlot`（不复用搜索面的 slot）：两面同屏时各认各的活动编辑器，
 * 关浮面只还自己这一份。块 pane 直接复用 `EditableBlock`（与搜索右列同一台组件、
 * 同一份 `wireViewEditor` 事件表），`via:'ref-peek'` 与右键/补全的表面语义同徽标浮层；
 * `inlineViewBodies=true` 让查询块像正文那样把结果画在自己行下。
 * hover 是唯一入口，装配只在这里——`editor-events` 不加 hover 接线（点击路由仍归它）。
 */
const blockPeekSlot = faceEditorSlot()
createBlockPeek({
  pane: new BlockPane({
    store: blocks,
    write: editorRun(run, blockPeekSlot.target),
    wire: (editor, change) => wireViewEditor(editor, change, 'ref-peek', true),
    // 预览里编辑：与搜索预览同一组——落盘、刷角标与 tab 标题；不重跑任何视图
    onChange: () => {
      syncSections()
      scheduleSave()
      scheduleTabs()
      scheduleBadge()
    },
    onFocus: blockPeekSlot.onFocus,
    blockOf: (id) => kb.get(id),
  }),
  pathOf: (id) => kb.pathOf(id),
  labelOf: (b) => blockLabel(b, (mid) => kb.get(mid)),
  // 「我的资料库」这一层没有正文可预览，浮层里却是编辑器
  blockOf: (id) => (isLibraryRoot(kb.get(id)) ? undefined : kb.get(id)),
  ensureDoc: (ids, then) => ensureDocsLoaded(ids, then),
  docReady: (id) => !kb.needsDoc(id),
  ready: refReady.owner(),
  openBlock: (id) => app.openBlock(id, 'center'),
  activeId: () => ws.activeId,
  focusMain: () => mainEd.focusSelf({ preventScroll: true }),
  releaseEditor: (editor) => blockPeekSlot.onDispose(editor),
  // 反链面与块面共用同一份槽：给它显式焦点钩子（徽标浮层那一预设不给，仍走全局活动编辑器）
  createRefsArea: (target, focus, hostOverride) => panels.createRefPeekArea(target, focus, hostOverride),
  refsFocus: { onFocus: blockPeekSlot.onFocus, onDispose: blockPeekSlot.onDispose },
  incomingCount: (id) => inboundRefCount(blocks.index, id),
  isUncreatedDate: (date) => kb.journalRecord(date) === undefined,
  materializeDay: materializePendingDay,
})


/* ------------------------------------------------------------ 键位派发（接线） */

/** 按键派发的接线在 wiring/keys（逻辑在 core/infra/dispatch）；trace 写回探针队列 */
installPointerDrag()
installScrollThumb(chrome.scrollEl)
installWheelGlide()
const dispatchEnv = installDispatch({
  uiCtx,
  isMac,
  getEd: () => ed,
  getRegistry: () => registry,
  layers,
  scheduleBadge,
  editorEl,
})

/**
 * 命令层的事务入口：装配层补撤销条目（零 op 不记），并按**这批 op 的形状**补渲染。
 *
 * 为什么在这里补：`txRun` 的 source 是主编辑器，编辑器收到自己的通知会跳过重画
 * （它假定发起者已经画过）。命令面板／顶栏／侧槽／冲突浮层都不是编辑器——
 * 结构变化（插入一个兄弟块、删除/恢复）只按 id 重画挂不上新行，必须走一次结构重载。
 * 判据只看 op 形状（`structuralOf`），不看「谁调用的」：调用方不必各自记得补画。
 *
 * 为什么在装配层：撤销条目与「重画哪一行」都需要 `ed`／`blocks`／`repaintBlock`，
 * 而命令层只声明「发生了什么」。撤销归属与自动化是两根独立的轴：`trail` 声明前者，
 * `origin` 声明后者——外部机器写两样都不做，应用内 Agent 的一轮并进该轮的撤销袋。
 */
type UndoTrail = 'entry' | 'none' | { action: string }

function runTxPolicy<R>(
  origin: TxOrigin,
  trail: UndoTrail,
  fn: (tx: Tx) => R,
  opts?: { repaint?: boolean },
): { ops: readonly Op[]; result: R } {
  const sel = ed.sel
  const groupedAction = mainEd?.groupedRemoteAction?.() ?? null
  const undo: KernelUndo | undefined = kernelClient
    ? trail === 'entry'
      ? groupedAction
        ? { mode: 'action', action: groupedAction }
        : { mode: 'entry', kind: 'other', ...(sel ? { sel } : {}) }
      : trail === 'none'
        ? { mode: 'none' }
        : { mode: 'action', action: trail.action }
    : undefined
  const r = txRun(
    (tx) => {
      const result = fn(tx)
      // 命令层的库级写也要守住「已装载的 journal 天至少留一个可写子块」；
      // 单块摘行走编辑器自身的写漏斗，这里覆盖批量删除等绕过编辑器的路径。
      keepWritableSlotsInLiveEditors(tx)
      return result
    },
    mainEd,
    { origin, ...(undo ? { undo } : {}) },
  )
  if (r.ops.length > 0 && !kernelClient) {
    if (trail === 'entry') {
      if (!ed.absorbGroupedCapture(r.undo)) blocks.record(r.undo, sel, 'other', Date.now())
    } else if (trail !== 'none') {
      blocks.absorbAction(trail.action, r.undo, sel)
    }
  }
  if (structuralOf(r.ops)) {
    // 命令层批量删块绕过编辑器内结构入口；此时主视图 DOM 仍是写前形状。
    const reload = () => mainEd.reloadFromStore(true, undefined, true)
    if (origin === 'user' && r.ops.some((op) => op.e === 'block' && op.op === 'exist' && op.state === 'deleted')) {
      withEditMotion(mainEd, reload)
    } else reload()
  } else if (opts?.repaint !== false) {
    const changed = [...new Set(r.changes.filter((c) => c.kind === 'blocks').map((c) => c.id))]
    for (const id of changed) repaintBlock(id)
    // 汇总的宿主可能不在这些块里（祖先 / 沿传递型引用的宿主）：按依赖方向补一遍
    repaintRollupDependents(changed)
  }
  scheduleDrawer()
  scheduleSave()
  scheduleBadge()
  return r
}

const runTx: TxRun = (fn, opts) => runTxPolicy('user', 'entry', fn, opts)

/**
 * 当前同步执行的 API 调用所归属的应用内动作（CLI Agent 某轮的 runId）；外部调用为 null。
 * 只在 `registry.invoke` 外围设，invoke 内部同步，所以并发请求不会串扰。
 */
let apiAction: string | null = null
/** 需同意档的提案簿：写工具在草稿分叉上执行，结束时审阅后一次应用（不直接落主库）。 */
const proposalBook = new ProposalBook({ store: blocks, kb, assetKindOf: assetKindOfFor, now: () => Date.now() })
/** API 命令的按轮读面：提案轮在草稿存在后读草稿，其余读主库。 */
const apiKb = createProposalKb(proposalBook, () => apiAction)
/** API 命令的写入口：提案轮写草稿；应用内一轮并进该动作的撤销袋；外部调用仍是机器写。 */
const apiRun: TxRun = (fn, opts) => {
  const action = apiAction
  if (action !== null && proposalBook.has(action)) {
    const r = proposalBook.write(action, fn)
    return { ops: r.ops, result: r.result }
  }
  return runTxPolicy('machine', action === null ? 'none' : { action }, fn, opts)
}

/** 应用一轮提案：重验冲突 → 一次 op 批 → 一条撤销条目；与一次普通写同一条应用/落盘/重画路径。 */
async function applyProposalRun(runId: string): Promise<ProposalApplyResult> {
  const plan = await proposalBook.planApply(runId)
  if (plan.status === 'conflict') return { status: 'conflict', ids: plan.conflicts ?? [] }
  if (plan.status === 'empty' || !plan.ops || !plan.capture) {
    proposalBook.discard(runId)
    return { status: 'failed' }
  }
  const ops = plan.ops
  const capture = plan.capture
  const lookup = blocks.undoLookup()
  const repaintApplied = (applied: readonly Op[]): void => {
    if (structuralOf(applied)) {
      mainEd.reloadFromStore(true, undefined, true)
    } else {
      const changed: string[] = []
      for (const op of applied) {
        const id = op.e === 'block' ? op.id : op.block
        if (!changed.includes(id)) changed.push(id)
      }
      for (const id of changed) repaintBlock(id)
      repaintRollupDependents(changed)
    }
    scheduleDrawer()
    scheduleBadge()
  }
  if (kernelClient) {
    await kernelClient.tx(ops, { origin: 'machine', undo: { mode: 'entry', kind: 'other', standalone: true } }).catch((e) => {
      proposalBook.discard(runId)
      throw e
    })
    applyOps(blocks.blocks, ops, lookup)
    blocks.apply(ops, mainEd)
    scheduleSave()
    repaintApplied(ops)
    proposalBook.discard(runId)
    const ids = plan.ids ?? []
    return {
      status: 'applied',
      count: ids.length,
      ids,
      undo: async () => {
        const r = await kernelClient.undo(mainEd.sel)
        if (!r || r.ops.length === 0) return false
        applyOps(blocks.blocks, r.ops, blocks.undoLookup())
        blocks.apply(r.ops, mainEd)
        scheduleSave()
        repaintApplied(r.ops)
        return true
      },
    }
  }
  applyOps(blocks.blocks, ops, lookup)
  blocks.apply(ops, mainEd)
  blocks.record(capture, null, 'other', Date.now(), { standalone: true })
  addOps(ops)
  scheduleSave()
  repaintApplied(ops)
  proposalBook.discard(runId)
  const ids = plan.ids ?? []
  return {
    status: 'applied',
    count: ids.length,
    ids,
    undo: async () => {
      if (!blocks.undoStack.isLatest(capture)) return false
      if (scopedOps(blocks.undoLookup(), capture.after).length > 0) return false
      mainEd.undoStep()
      return !blocks.undoStack.isLatest(capture)
    },
  }
}

/** 必须在 `chrome`／设备落盘之后建（它们都是闭包现取），且早于首次 `applyChrome` */
const themes = setupThemes({
  prefs,
  pluginThemes: () => pluginCatalog?.themes() ?? [],
  save: () => scheduleDeviceSave(),
  afterChange: () => {
    applyChrome()
    chrome.renderDebugState()
    scheduleBadge()
  },
})
themesController = themes
pluginCatalog?.subscribe(() => themes.refresh())

/**
 * 未创建日期在 hover 预览里被点击写作：一天一块的物化必须和可写首子块同一笔事务
 * （只建日期块会让预览点开却没有可落光标的行）。已存在但缺可写子块时只补子块；
 * 记录存在但尚未装载时不在 hover 里另造第二块，交给正常块装载路径。
 */
function materializePendingDay(date: string): void {
  const id = journalId(date)
  const live = kb.get(id)
  if (live) {
    if (!hasLiveChildren(live)) runTx((tx) => tx.insert(mkBlock(''), id, 0))
    return
  }
  if (kb.journalRecord(date) !== undefined) return
  runTx((tx) => {
    const day = insertJournalDay(tx, kb.roots(), date)
    tx.insert(mkBlock(''), day.id, 0)
  })
}


/** 桌面助手入口按钮（装配层装上后由这里持有）。 */
let assistantToggleEl: HTMLButtonElement | null = null

/**
 * 侧槽开合的唯一写路径：偏好、档位脱离、重画、落盘都在这一处。
 * 调用方先判「屏幕可见性是否已是目标」——已处于目标状态时 no-op，不写无变化的设备偏好。
 */
const setDockOpen = (side: 'left' | 'right', open: boolean): void => {
  if (axis.slotOpen(side) === open) return
  prefs().dock[side].open = open
  axis.noteSlotChanged(side)
  applyChrome()
  // 关槽等滑完再撤系统面（clearDockSurface 自己会重画）：滑走的仍是最后看见的那副面孔
  if (!open) clearDockSurface(side)
  scheduleDeviceSave()
  scheduleBadge()
}

const { pageDeps, activeBlock, activeTrail, pageTitle, nav, historyGo, firstEditableRoot, materializeEditableRoots, initTabs, isFeedView, feedGeometry, resetTabs, listTabs, activateTab, openInNewTab, openSurfacePlace, leaveSurface, liveSurfaceRefs, openReader, closeReader, openPlayer, newTab, closeTab, listClosedTabs, reopenClosedTab, closeOtherTabs, closeAllTabs, closeLeftTabs, closeRightTabs, togglePinTab, renameTab, moveTab, nextTab, prevTab, canGoBack, canGoForward, refreshTabs, splitTabs } = setupPages({
  split: () => splitView?.port ?? null,
  kb,
  loadDocThen: ensureDocsLoaded,
  warmDerived: warmDerivedHosts,
  run,
  commandRun: runTx,
  syncSections,
  saveNow,
  scheduleSave,
  scheduleBadge,
  writeProps,
  renderDocks,
  editorEl,
  layers,
  uiCtx,
  getApp: () => app,
  getPanels: () => panels,
  // 关 tab 后释放没人再引用的段尾面板（会话缓存的上限之外再加一道主动清理）
  retainMounts: (live) => panels?.retainMounts(live),
  closedTabs: {
    read: () => prefs().closedTabs,
    write: (next) => {
      prefs().closedTabs = next
      scheduleDeviceSave()
    },
    lib: () => desktopLibraryId,
  },
  getWs: () => ws,
  getEd: () => ed,
  setEd: (next) => {
    ed = next
  },
  getMainEd: () => mainEd,
  getRegistry: () => registry,
  getChrome: () => chrome,
  syncCrumbs: (forceHide) => syncCrumbs(forceHide),
  prefs: () => prefs(),
  setDockOpen,
  // 「看属性」承诺的是内容而不是一列空槽：卡被关掉之后由这一条放回来
  ensureDockCard: (side, id) => addDerived(side, id),
  openInDock: (id) => openWindow('right', id),
  // ⌥+点日期：先物化那一天，再把属性面板钉上去（不改中心）
  openPropertiesDrawer: (id) => app.openPropertiesDrawer(id),
  onTabsChanged: (tabs) => {
    renderCenterTabs(tabs)
    // 面是位置：当前落点或任一页签的前进/后退栈里还引用着的面实例才留着
    surface.retain(liveSurfaceRefs())
    if (ws.activeId !== pluginPageId) {
      pluginPageId = ws.activeId
      plugins?.emit('page', pluginPageId)
    }
    assistantHolder.current?.refresh()
    syncCenterHeadVisibility()
    outlineFilter?.render()
    // 前进/后退已可固定在顶栏或侧槽；历史变了就刷新它们的置灰态
    refreshHistoryState()
    // 表面身体的跟随不在这里：激活时 `show()` 已现算，库变时由 store 订阅去抖入口同拍——
    // 这里再调一次只会把同一张面建两遍。
  },
  onSurface: (ref) => {
    surface.show(ref)
    assistantHolder.current?.refresh()
    syncCenterHeadVisibility()
    // 面让位/回来都会改变「这一屏」是什么：漏斗的可见性跟着换
    outlineFilter?.render()
  },
  surfacePlace: {
    capture: (ref) => surface.capturePlace(ref),
    restore: (ref, state) => surface.restorePlace(ref, state),
  },
  /**
   * 阅读面与视频层是两个落点：换面时 pages 只发阅读面那条通道；
   * 视频层由 `onPlayer` 在导航装载完成后单独开，不进中心表面。
   */
  onReader: (ref) => {
    if (ref) surface.show({ kind: 'reader', block: ref.blockId, ...(ref.locator ? { locator: ref.locator } : {}) })
    else if (surface.showingReader() !== null) surface.show(null)
    syncCenterHeadVisibility()
    outlineFilter?.render()
  },
  onPlayer: (ref) => {
    openMediaStage?.(ref.blockId, ref.at)
    syncCenterHeadVisibility()
    outlineFilter?.render()
  },
  libraryIcon: (id) => library.tabIcon(id),
  onFolder: (id) => {
    if (id !== null) surface.show({ kind: 'folder', block: id })
    else if (surface.showingFolder() !== null) surface.show(null)
    syncCenterHeadVisibility()
    outlineFilter?.render()
  },
  onLoaded: () => {
    outlineFilter?.render()
    // 换到一屏之后也补满：这一屏可能带着筛选（只剩几行），没有滚动条就加载不了更早的天
    fillFeed()
    // 打开的是一篇已经写成的文章（显式 p/h 子块）⇒ 给一次「按文档模式打开」的邀请
    docModeOffer.maybeOffer()
  },
})

/**
 * 页签重命名浮层：贴着这张页签弹，预填当前显示名。
 * 清空提交＝清除覆盖、回退默认名（`core.tab/rename` 走命令面，只改页签显示）。
 */
function openCenterTabRenamePrompt(id: string, el: HTMLElement): void {
  const tab = listTabs().find((x) => x.id === id)
  if (!tab || tab.blank) return
  openTabRenamePrompt(layers, el, {
    value: tab.title,
    placeholder: t('ui.tabs.renamePlaceholder'),
    onSubmit: (name) => {
      void registry.invoke('core.tab/rename', { tabId: id, title: name }, 'menu', uiCtx())
    },
  })
}

/**
 * 中心槽的 tab 条：状态在 `pages`，这里只把只读列表画出来。
 * 切 tab / 关闭 / 新建都走同一条 `pages` 入口，UI 不自己改状态。
 */
/** 第二行编辑器抬头整行的唯一可见性开关：只在编辑区（块页签大纲面）出现。 */
function syncCenterHeadVisibility(): void {
  const visible = editorFaceActive(listTabs())
  chrome.centerHeadEl.hidden = !visible
  if (assistantToggleEl) assistantToggleEl.hidden = !visible && (splitView?.focusedEditor() ?? null) === null
  // 离开编辑面（设置/搜索/助手/阅读/播放/空白等）时选区已不在屏上：气泡归当前屏所有
  if (!visible) dismissSelectionBar()
}

/**
 * 第二行左侧光标路径的唯一装配出口：读光标所在块与它的祖先链，交给 Chrome 画。
 * 路径是派生（`kb.pathOf`，沿 parentOf 向上），不入库；`activeTrail` 只在索引缺链时兜底
 * （工作集祖先行可能尚未进 Forest）。切换页根/换库清掉上次光标归属，避免把旧页路径带过来；
 * 非编辑面（表面 tab／阅读／播放／设置等）整条收起。
 */
function syncCrumbs(forceHide = false, reset = false): void {
  if (!crumbsReady) return
  splitView?.syncCrumbs()
  if (reset) {
    crumbsRootId = ''
    crumbsCaretId = null
  }
  if (forceHide || !editorFaceActive(listTabs())) {
    chrome.renderCrumbs([], kbGet)
    return
  }
  const active = activeBlock()
  if (active.id !== crumbsRootId) {
    crumbsRootId = active.id
    crumbsCaretId = null
  }
  const live = mainEd.caretBlock()
  if (live !== null) crumbsCaretId = live
  const targetId = crumbsCaretId ?? active.id
  const path = kb.pathOf(targetId)
  // 资料库的文档：块的祖先链到文档为止，再往外是它所在的文件夹
  const folders = library.foldersAbove(path[0]?.id ?? active.id)
  if (path.length > 0) {
    chrome.renderCrumbs([...folders, ...path.slice(0, -1)], kbGet, path[path.length - 1]!)
    return
  }
  chrome.renderCrumbs(activeTrail(), kbGet, active)
}

const tabBar = setupTabBar({
  rail: chrome.tabRailEl,
  tabsEl: chrome.centerTabsEl,
  listEl: chrome.centerTabListEl,
  addEl: chrome.centerTabAddEl,
  layers,
  prefs,
  save: scheduleDeviceSave,
  repaint: () => renderCenterTabs(listTabs()),
  listTabs,
  activateTab,
  newTab,
  listClosed: listClosedTabs,
  reopen: reopenClosedTab,
  toast: (text) => app.toast(text),
})

/** 分屏：副面板与侧槽窗口同一台组件，等窗口依赖就绪再装；没装好之前就是单屏 */
let splitView: ReturnType<typeof setupSplit> | null = null

function renderCenterTabs(tabs: readonly TabInfo[]): void {
  tabBar.apply()
  splitView?.paint()
  paintCenterTabs(chrome.centerTabsEl, tabs.map((tab) => ({ ...tab, active: tab.current, shown: tab.shown && !tab.current })), {
    activate: (id) => {
      activateTab(id)
    },
    close: (id) => {
      closeTab(id)
    },
    create: () => {
      newTab()
    },
    rename: (id, el) => {
      openCenterTabRenamePrompt(id, el)
    },
    reorder: (draggedId, targetId, place) => {
      moveTab(draggedId, targetId, place)
    },
    /* 「全部页签」集合：顶栏放得下的直接点，放不下的从这里纵览／切换；面板锚在计数按钮下。 */
    openList: (trigger) => {
      tabBar.openSwitcher('all', trigger)
    },
    /*
     * 右键页签：对象菜单。行只报对象（页签 id），动作全走现成命令——批量关闭的
     * 谓词与「钉住不参与」在状态层（pages），复制的三种载体在编辑器命令层，
     * 右槽打开在 dock 命令层；这里不新写第四份实现。没有可关/可复制的行不画
     * （菜单形状由这张页签的位置与种类决定，不由固定清单决定）。
     */
    openMenu: (id, el) => {
      const all = listTabs()
      const idx = all.findIndex((x) => x.id === id)
      if (idx < 0) return
      const tab = all[idx]!
      const closable = (i: number): boolean => !all[i]!.pinned
      const hasClosableOther = all.some((_, i) => i !== idx && closable(i))
      const hasClosableLeft = all.some((_, i) => i < idx && closable(i))
      const hasClosableRight = all.some((_, i) => i > idx && closable(i))
      const hasClosableAny = all.some((_, i) => closable(i))
      const closeRow = (rid: string, label: string, command: string, withId = true) => ({
        id: rid,
        label,
        command,
        args: withId ? { tabId: id } : {},
      })
      layers.openMenu({
        rows: [
          ...(tab.blank
            ? []
            : [
                {
                  id: 'tab/rename',
                  label: t('ui.tabs.rename'),
                  icon: 'lucide:pencil',
                  onActivate: () => {
                    openCenterTabRenamePrompt(id, el)
                  },
                },
              ]),
          {
            id: 'tab/close',
            label: t('cmd.tab.close'),
            icon: 'lucide:x',
            keyHint: keyHints().get('core.tab/close'),
            command: 'core.tab/close',
            args: { tabId: id },
          },
          ...(all.length > 1 && hasClosableOther ? [closeRow('tab/close-others', t('cmd.tab.close-others'), 'core.tab/close-others')] : []),
          ...(all.length > 1 && hasClosableAny ? [closeRow('tab/close-all', t('cmd.tab.close-all'), 'core.tab/close-all', false)] : []),
          ...(hasClosableLeft ? [closeRow('tab/close-left', t('cmd.tab.close-left'), 'core.tab/close-left')] : []),
          ...(hasClosableRight ? [closeRow('tab/close-right', t('cmd.tab.close-right'), 'core.tab/close-right')] : []),
          ...(tab.blockId
            ? [
                {
                  id: 'tab/copy',
                  label: t('ui.tabs.copy'),
                  icon: 'lucide:copy',
                  children: [
                    { id: 'tab/copy-ref', label: t('cmd.editor.copy-block-ref'), icon: 'lucide:link', command: 'core.editor/copy-block-ref', args: { blockId: tab.blockId } },
                    { id: 'tab/copy-block', label: t('cmd.editor.copy-block'), icon: 'lucide:copy', command: 'core.editor/copy-block', args: { blockId: tab.blockId } },
                    { id: 'tab/copy-url', label: t('cmd.editor.copy-block-url'), icon: 'lucide:external-link', command: 'core.editor/copy-block-url', args: { blockId: tab.blockId } },
                  ],
                },
              ]
            : []),
          ...(tab.blank
            ? []
            : [
                {
                  id: 'tab/pin',
                  label: tab.pinned ? t('ui.tabs.unpin') : t('ui.tabs.pin'),
                  icon: 'lucide:pin',
                  command: 'core.tab/toggle-pin',
                  args: { tabId: id },
                },
              ]),
          ...(tab.blockId && tab.face !== 'folder'
            ? [
                {
                  id: 'tab/dock',
                  label: t('ui.tabs.openInDock'),
                  icon: 'lucide:panel-right-open',
                  command: 'core.dock/open-block',
                  args: { blockId: tab.blockId, side: 'right' },
                },
              ]
            : []),
          ...(splitView
            ? [
                {
                  id: 'tab/split',
                  label: t('ui.split.group'),
                  icon: 'lucide:columns-2',
                  children: [
                    ...splitView.menuRows(id),
                    ...(splitView.active() && tab.shown
                      ? [{ id: 'split/release', label: t('ui.split.close'), icon: 'lucide:x', onActivate: () => splitView?.closeTabPane(id) }]
                      : []),
                  ],
                },
              ]
            : []),
          ...(listClosedTabs().length > 0
            ? [
                {
                  id: 'tab/reopen',
                  label: t('cmd.tab.reopen-closed'),
                  icon: 'lucide:rotate-ccw',
                  keyHint: keyHints().get('core.tab/reopen-closed'),
                  command: 'core.tab/reopen-closed',
                },
              ]
            : []),
          {
            id: 'tab/vertical',
            label: prefs().tabBar.side === 'left' ? t('ui.tabs.toHorizontal') : t('ui.tabs.toVertical'),
            icon: prefs().tabBar.side === 'left' ? 'lucide:panel-top' : 'lucide:panel-left',
            command: 'core.tab/toggle-vertical',
          },
        ],
        anchor: el.getBoundingClientRect(),
        // 纯动作行（短动词＋一枚键位提示）：窄档且不挂搜索框，不吃搜索面板的 430
        width: 'compact',
        searchable: false,
        trigger: el,
        triggerKey: `tab:${id}`,
        onPick: (row) => {
          if (row.command) void registry.invoke(row.command, (row.args ?? {}) as Record<string, unknown>, 'menu', uiCtx())
        },
      })
    },
  }, chrome.centerTabAddEl, chrome.centerTabListEl)
}
/**
 * **换库的唯一落地点**：内容 + 落点 + 各视图重画。
 *
 * `save` 分两档，因为「换演示数据」与「从坏库恢复」对写入时机的要求相反：
 *   · 演示状态切换：换完立刻按正常写路径落盘（`true`）；
 *   · 恢复：现在还不能写 —— 必须先备份原始字节，再由 `forceReplaceNow()` 显式整份替换（`false`）。
 *
 * ⚠️ 换库的次序：**先换 store 的内容，再取 `p`**。
 *
 * `kb`／`blocks` 是同一个 store 实例（`reset` 原地换内容，门面不用换）；
 * 此刻 store 里仍是上一份库，只换 `ws` 不换内容的话，
 * `activeBlock()` 就会在**旧库**里找新库的 `activeId`：找不到便落到 `kb.roots()[0]`
 * 这条兜底上，拿回**旧库首块**再装进新库的视图（表现为「重开后字丢了」）。
 * 反过来，`p` 也不能早于这一步 —— 换了库却还拿旧落点，等于把旧块装进新库。
 */
function swapWorkspace(next: Workspace, save: boolean): void {
  ws = next
  // 换库 ⇒ 旧落点全部失效；tab/历史留着只会把用户送到「上一份演示数据」的 id
  resetTabs()
  /**
   * **旧库的 op 不能落到新库**：它们说的是「旧库里那块长这样」，带过河就是脏写。
   * 换库本来就是「整体换一份」，落盘会按整类提交（新库的 op 从零开始攒）。
   */
  clearPendingOps()
  /**
   * **折叠态跟库走**（库的 settings 表）：换演示数据＝把这份库的内容整体换掉，
   * 旧内容的块 id 在新内容里不存在（或指到另一块）⇒ 内存清空并照常落盘，
   * 新内容从全展开开始。桌面版「切到另一个库」是另一扇窗、各读各的 settings，不经过这里；
   * 这里只有同一库的演示切换。
   */
  device.folded = {}
  device.bodyFolded = {}
  scheduleDeviceSave()
  blocks.reset(next.blocks)
  // 换库＝换自动化定义：槽位与默认键都要按新库重算（空白库也带默认状态槽）
  setKeyActions(buildKeyActions())
  // 角标的全库答案按库算：旧库的缓存不能跟着块 id 过河
  clearRefBadgeCache()
  const p = activeBlock()
  ed = mainEd
  applyChrome()
  chrome.renderDebugState()
  renderDocks()
  // 演示状态**不强制跳今日**（那是冷启动的行为）：用这个库自己的 activeId，
  // 否则切到「空态 / 稀疏态 / 降级态」时会看不到那几个状态本身。
  // ⚠️ 装载口径必须与**冷启动**同一条规则（那里是 `bootDays ? rootsForMany(bootDays) : rootsFor(bootActive)`）：
  //    落点是日记 ⇒ 装**日记流**（今日在顶＋存在的更早的天），别的块 ⇒ 只装它自己。
  //    原来这里只有 `rootsFor(p)`，于是「载入假数据」后日记流消失、只剩今天一段。
  const feed = isJournal(p)
    ? pickFeedEntriesWindow(kb.journalFeedEntries(), todayISO(), feedGeometry(), (id) => kb.get(id))
    : { blocks: [] as Block[], shells: [] as ShellCol[] }
  const roots = feed.blocks.length > 0 ? rootsForMany(feed.blocks) : rootsFor(p)
  // 装载边界同一条归一：空 journal 天经事务补首子块（演示换库也是一次「打开」）
  materializeEditableRoots(roots)
  // ⚠️ 光标必须落在**第一个可编辑的行**上（日记流的第一段是只读日期行）。
  //    原来固定 `roots[0]`，于是载入假数据后光标停在日期行、第一行看着「没有名字」。
  const caret = firstEditableRoot(roots[0])
  mainEd.loadPage({ roots, folded: device.folded, bodyFolded: device.bodyFolded }, { blockId: caret?.id ?? '', off: 0 }, undefined, feed.shells)
  renderMounts()
  initTabs(isJournal(p))
  syncCrumbs(false, true)
  if (save) saveNow()
  scheduleBadge()
}

/**
 * `App` 门面：**四个工厂拼装**（页／日记／视图／演示），加上浮层与提示这几件装配层专有的能力。
 *
 * ⚠️ 这里仍然是**唯一**拼装点：本文件持有 `ws`／`ed`／`registry`，工厂只拿到「能做什么」。
 */

/**
 * **视图配置的唯一接缝**（`ViewOwnerStore`）。
 *
 * 为什么在装配层：写要进事务（否则不产 op ⇒ 落盘时这一笔被静默跳过），
 * 而日记那一半是设备状态 —— 它在 `core` 里根本没有写入口。
 *
 * ⚠️ `onChange` 引用**后建的** `panels`：这里只是把一个函数存下来，
 *    真正调用都在模块初始化之后（TDZ 不会撞上）。
 */
const owners = setupOwners({
  kb,
  run: (fn) => runTx(fn).result,
  prefs: () => prefs(),
  scheduleDeviceSave: () => scheduleDeviceSave(),
  scheduleSave: () => scheduleSave(),
  recordDevice: (step) => {
    if (kernelClient) {
      const token = `d-${Date.now().toString(36)}-${++remoteDeviceSeq}`
      deviceUndoSteps.set(token, step)
      void kernelClient.deviceRecord(token).catch((e) => console.warn('[kernel] device undo record failed', e))
    } else {
      blocks.recordDevice(step)
    }
  },
  onChange: () => {
    panels?.renderMounts()
    panels?.renderDrawer()
    scheduleSave()
    scheduleBadge()
  },
})

/**
 * 一份标签引用落地：一批目标一个 undo group，值只填空不覆盖。
 *
 * 标签按 id 解析，不按名字新建；目标已有该标签或已有值时跳过并如实报数。
 * 单个目标块与一批目标块走同一条路径，区别只在传入的 id 列表。
 */
const pasteTagPayload = (payload: ClipboardTagPayload, targetIds: readonly string[]): void => {
  const tagId = payload.ids[0]
  const tag = tagId ? ed.store.find(tagId) : undefined
  if (!tag || !hasList(tag, 'tag')) {
    app.toast(t('err.tagPayloadMissing'), 'warn')
    return
  }
  const targets = [...new Set(targetIds)].filter((id) => ed.store.find(id) !== undefined)
  if (targets.length === 0) {
    app.toast(t('ui.toast.tagPasteNoTarget'), 'info')
    return
  }
  let changed = 0
  let skipped = 0
  let filled = 0
  const activeEd = ed
  activeEd.beginUndoGroup()
  try {
    for (const id of targets) {
      const before = activeEd.store.find(id)
      if (!before || hasTag(before, tagId)) {
        skipped++
        continue
      }
      if (!activeEd.addTagById(id, tagId)) {
        skipped++
        continue
      }
      changed++
      const after = activeEd.store.find(id)
      if (!after || !payload.values) continue
      for (const { propId, value } of fillableTagValues(after, tag, payload.values)) {
        // 形状闸与单格写入口同源；这里只是把它带进同一笔撤销组
        if (propValueIssue(kb.propDefs().find((d) => d.id === propId), value)) continue
        activeEd.write((tx) => tx.patch(id, (b) => setValue(b, propId, value)))
        repaintBlock(id)
        const written = activeEd.store.find(id)
        if (written && hasValue(written, propId)) filled++
      }
    }
  } finally {
    activeEd.endUndoGroup('other')
  }
  app.toast(t('ui.toast.tagPasted', { n: changed, skip: skipped, filled }), 'ok')
}

const clipboard = setupClipboard({
  toast: (text, kind) => app.toast(text, kind),
  getEd: () => ed,
  ...(LIBRARY_BRIDGE?.clipboardLinkExtras && LIBRARY_BRIDGE.platform === 'darwin'
    ? { readLinkExtras: () => LIBRARY_BRIDGE!.clipboardLinkExtras!() }
    : {}),
})

/**
 * **冲突解决**（行尾徽章的浮层）：读记录、翻人话、算「两个都留」的落点、开事务。
 *
 * 放在 `app` 字面量之前：`app.openConflictPopover` 只是它的转发；`runTx` 已在上面就位。
 */
const conflicts = setupConflicts({
  kb,
  run: (fn) => void runTx(fn),
  layers,
  project: (b, into) => fillBlockText(into, b, (id) => blocks.find(id), assetViewOf, markAssetMissing, projectionRefMeta),
  refLabel: (id) => refLabelOf(id),
  shortId,
})

const viewMenus = setupViewMenus({
  ws,
  blocks,
  kb,
  kbGet,
  owners,
  layers,
  uiCtx,
  getEd: () => ed,
  getRegistry: () => registry,
  getPanels: () => panels,
  getApp: () => app,
  shortId,
  toast: (text, kind) => app.toast(text, kind),
  blockName,
})

/**
 * 自动化目标解析的依赖（与选择器/开跑共用一份）：批量判定走 `matchIds`，
 * 整库模式走 `query`。只在装配层拼一次，两个入口不各拼一份。
 */
const automationTargetDeps = (automationId: string) => ({
  client: libraryClient,
  workset,
  store: blocks,
  matchIds: (when: QueryNode, ids: readonly string[], excludeIds: readonly string[]) =>
    kb.matchIds({ where: when }, ids, { excludeIds, today: todayISO() }).map((h) => h.blockId),
  query: (when: QueryNode) => kb.query({ where: when }, { excludeIds: [automationId], today: todayISO() }).map((h) => h.blockId),
})

/** 媒体块：行里画卡片，播放器在独立一层 */
const media = setupMedia({
  copy: clipboard.copy,
  writeImage: clipboard.writeImage,
  editDescription: id => ed.focusAt(id, 0),
  remove: blockId => void registry.invoke('core.block/delete', { blockId }, 'surface'),
  bridge: LIBRARY_BRIDGE ?? null,
  find: (id) => kb.get(id),
  run: (fn, opts) => runTx(fn, opts),
  repaint: (id) => repaintBlock(id),
  danmaku: () => prefs().videoDanmaku,
  setDanmaku: (on) => {
    prefs().videoDanmaku = on
    scheduleDeviceSave()
  },
  canSummarize: () => LIBRARY_BRIDGE?.aiChat !== undefined && assistantDefaultTarget(prefs().ai) !== null,
  ask: async (system, user) => {
    const r = await createBlockAsk()(system, user)
    if (!r.ok) throw new Error(r.reason)
    return r.text
  },
  append: (parentId, markdown) => {
    const parsed = parseMarkdown(markdown)
    return ed.clip.pasteParsed(parsed.blocks, parsed.unsupported, { appendTo: parentId }).applied
  },
  insertAfter: (id, url) => ed.insert.insertAssetBlockAfter(id, { kind: 'remote', url }),
  fromLink: (linkId, url) => {
    const hit = ed.findRun(linkId)
    if (!hit || hit.run.t !== 'link') return null
    const title = hit.run.v === hit.run.url ? '' : hit.run.v
    // 句子里的链接不动它，媒体块放到下一行；整行就这一条才原地变
    if (loneMediaLinkOf(hit.block) === null) return ed.insert.insertAssetBlockAfter(hit.block.id, { kind: 'remote', url }, title)
    const id = hit.block.id
    runTx((tx) => tx.patch(id, (b) => {
      setBlockType(b, ASSET_TYPE)
      writeBlockContent(b, title === '' ? [] : textRuns(title))
      writeBlockSource(b, { kind: 'remote', url })
    }), { repaint: true })
    return id
  },
  openExternal: (url) => void app.openExternal(url),
  captureNote: (id, at) => captureVideoNote(id, at),
  openInDock: (id) => app.openInDock(id, 'right'),
  toast: (text, kind) => app.toast(text, kind),
})

openMediaStage = (blockId, at) => media.stage.open(blockId, at)
mediaStageOpen = () => media.stage.openBlockId() !== ''
blocks.subscribe(() => media.stage.syncSource())

/** 媒体：行在屏上就原地开层；不在才导航到那一块，装载后由 `onPlayer` 接回播放层 */
function playMedia(id: string, at?: number): boolean {
  if (document.querySelector(`[data-media-slot="${id}"]`) !== null) return media.stage.open(id, at)
  return openPlayer(id, at)
}

function askNoteDraft(
  target: NonNullable<ReturnType<typeof resolveAiTarget>>,
  system: string, user: string, json: boolean, control: WriteControl, intent?: AssistantAgentIntent,
): Promise<AiChatResult> {
  const bridge = LIBRARY_BRIDGE
  const aiChat = bridge?.aiChat
  if (!bridge || !aiChat) return Promise.resolve(null)
  return requestAiDraft(bridge, control, (runId, stream) =>
    makeAiChat(aiChat, target, runId, intent)(system, user, json, undefined, 'none', undefined, stream),
  )
}

function createBlockAsk(target = resolveAssistantAgentRoute(prefs().ai, {}), valid?: () => boolean): AskModel {
  const key = assistantAgentRouteKey(target)
  const current = valid ?? (() => assistantAgentRouteKey(resolveAssistantAgentRoute(prefs().ai, {})) === key)
  return async (system, user, control = {}) => {
    if (target.kind === 'invalid' || !LIBRARY_BRIDGE?.aiChat) return { ok: false, text: '', reason: t('ui.ai.noConfig') }
    if (!current()) return { ok: false, text: '', reason: t('ui.ai.batch.changed') }
    const r = await askNoteDraft(target, system, user, false, control, target.intent)
    if (!current()) return { ok: false, text: '', reason: t('ui.ai.batch.changed') }
    const text = typeof r?.text === 'string' ? r.text.trim() : ''
    return r?.ok === true && text !== ''
      ? { ok: true, text, reason: '' }
      : { ok: false, text: '', reason: aiReasonText(r?.reason ?? 'bad-response') }
  }
}

const blockWriter: WriterAccess = {
  label: () => {
    const ai = prefs().ai
    const target = assistantDefaultTarget(ai)
    return target && LIBRARY_BRIDGE?.aiChat ? assistantTargetLabel(ai, target) : ''
  },
  configure: () => app.openSurface({ kind: 'utility', id: 'settings' }, { section: 'ai' }),
  focusEditor: () => ed.focusSelf({ preventScroll: true }),
}

const sqlPort = createSqlPort({
  // 局域网打开的是别的机器上的库：壳的 `sql` 只认本机库文件，用它会查错库还看不出来
  bridge: lanConfig ? null : LIBRARY_BRIDGE,
  store: blocks,
  flush: () => flushSave(),
  open: (blockId) => void registry.invoke('core.block/focus-block', { blockId }, 'editor'),
  layers,
  propDefs: () => kb.propDefs(),
  createAsk: createBlockAsk,
  writer: blockWriter,
  vocab: () => sqlVocabOf(kb.tags(), kb.propDefs()),
})

const widgetPort = createWidgetPort({
  bridge: LIBRARY_BRIDGE,
  sql: sqlPort,
  trusted: () => prefs().widgetTrust,
  setTrusted: (keys) => {
    prefs().widgetTrust = keys
    scheduleDeviceSave()
  },
  createAsk: createBlockAsk,
  writer: blockWriter,
  vocab: () => sqlVocabOf(kb.tags(), kb.propDefs()),
  today: todayISO,
  findBlock: (id) => blocks.find(id),
  runCommand: (name, args) => registry.invoke(name, args, 'widget'),
  toast: (text, kind) => app.toast(text, kind),
  openUrl: (url) => void app.openExternal(url),
})

const { viewEvents, wireViewEditor, rowBodyMounts, propsLine: viewPropsLine } = createEditorEvents({
  widgetPort,
  mediaCover: (blockId, url) => media.coverOf(blockId, url),
  mediaCanPlay: () => media.canPlay(),
  getRegistry: () => registry,
  uiCtx,
  isMac,
  layers,
  blocks,
  run,
  kb,
  kbGet,
  assets,
  clipboard,
  showMenu,
  triggerState,
  openPropsLineMenu,
  propsLineModeOf,
  managePendingOpenOf,
  toggleManagePending,
  refLabelOf,
  repaintBlock,
  viewMenus,
  prefs,
  libraryId: () => desktopLibraryId,
  scheduleDeviceSave,
  getPopovers: () => popovers,
  refPeek,
  shortId,
  focusSourceInMain,
  crumbSiblings: (parentId, nextId, anchor, trigger) => crumbMenu.open(parentId, nextId, anchor, trigger),
  getApp: () => app,
  isFocusRoot: (id) => {
    const roots = mainEd.doc.roots
    return roots.length === 1 && roots[0]?.id === id && removableBySplice(roots[0])
  },
  setEd: (e) => {
    ed = e
  },
  loadDocThen: (ids, then) => ensureDocsLoaded(ids, then),
  openTrigger,
  refreshTrigger,
  openMirrorTrigger,
  closeMirrorTrigger,
  refreshSelectionBar,
  triggers,
  getPanels: () => panels,
  /**
   * 自动化「运行…」的目标集：**全库口径**（工作集里只有当前视图那几块）。
   * 候选由库读面分页流来、matcher 判命中；开跑前再把目标块装回来——内存不随库长。
   */
  resolveAutomationTargets: async (automationId) => {
    const block = kb.get(automationId)
    const def = block ? readAutomation(block) : null
    if (!def) return []
    return loadAutomationTargets(automationTargetDeps(automationId), targetWhens(def), [automationId])
  },
  loadAutomationTargetsBlocks: (ids) => loadAutomationTargetBlocks({ client: libraryClient, workset, store: blocks }, ids),
})

/** AI 审阅面共用的「现值」读口：审阅与执行前对账必须问同一份判据 */
const aiStepDeps = (): AiStepCurrentDeps => ({
  blockProps: (id) => kb.get(id)?.props,
  propDef: (id) => {
    const def = kb.propDefs().find((d) => d.id === id)
    return def ? { id, kind: propKindOf(def) } : undefined
  },
  choices: (id) => {
    const def = kb.propDefs().find((d) => d.id === id)
    return def ? choicesOf(def).map((c) => ({ id: c.id, label: c.label })) : []
  },
  tagName: (id) => {
    const b = kb.get(id)
    return b ? displayNameOf(b) : id
  },
})
/**
 * **导出面的装配**：与卡片读态吃同一份投影/派生（run 渲染、行首字段、块下属性行、
 * 身体挂载），差别只在「静态」——不接交互回调（图里点不了东西）；折叠按调用那一刻的快照收起，缺省整棵子树都画。
 */
function exportSurfaceDeps(
  roots: readonly Block[],
  pres?: { folded?: FoldState; bodyFolded?: FoldState; filter?: ExportSurfaceDeps['rowFilter'] },
): ExportSurfaceDeps {
  const scope = [...flatten({ roots: [...roots] })]
  const derive = displayDeriveOf(blocks.blocks, blocks.index.blocks, undefined, liveRollupFace(blocks))
  const gutters = gutterFieldsFor(scope, blocks.blocks, derive)
  const below = belowFieldsFor(
    scope,
    blocks.blocks,
    (id) => {
      const parentId = blocks.index.parentOf.get(id) ?? null
      return parentId ? (blocks.find(parentId) ?? null) : null
    },
    blocks.index.blocks,
    {},
    derive,
  )
  return {
    project: (b, into) => fillBlockText(into, b, (id) => blocks.find(id), assetViewOf, markAssetMissing, projectionRefMeta),
    assetBody: (b, into) => drawAssetBody(b, into),
    find: (id) => blocks.find(id),
    parentOf: (id) => blocks.index.parentOf.get(id) ?? null,
    gutter: (id) => gutters.get(id),
    below: (id) => below.get(id),
    propsLine: viewPropsLine,
    ...(pres?.folded !== undefined ? { folded: pres.folded } : {}),
    ...(pres?.bodyFolded !== undefined ? { bodyFolded: pres.bodyFolded } : {}),
    ...(pres?.filter !== undefined ? { rowFilter: pres.filter } : {}),
    codeBody: (b, into) => {
      const body = mountCodeBody({ store: blocks, blockId: b.id, into, interactive: false, widget: widgetPort })
      return () => body.dispose()
    },
    viewBody: (b, into) => {
      const view = panels.mountBlockView(b, into, () => ed, 'inline')
      return () => view.dispose()
    },
    automationBody: (b, into) => {
      const body = rowBodyMounts.automationBody(b, into)
      return () => body.dispose()
    },
    defBody: (b, into) => {
      const body = rowBodyMounts.defBody(b, into)
      return () => body.dispose()
    },
  }
}

/**
 * 「获取标题」的唯一装配：宿主取 `<title>`，装配层校验目标未变，写入仍走 set-link 命令。
 * 显式右键与纯文本粘贴 URL 后的自动取标题共用这一份（后者静默回退）。
 */
const fetchLinkTitleRun = createLinkTitleFetcher({
  findRun: (runId) => ed.findRun(runId),
  setLinkTitle: (runId, url, text) =>
    registry.invoke('core.editor/set-link', { atomId: runId, url, text }, 'popover').handled,
  fetchTitle: LIBRARY_BRIDGE?.fetchLinkTitle
    ? (url: string) => LIBRARY_BRIDGE!.fetchLinkTitle!(url)
    : undefined,
  toast: (text, kind) => app.toast(text, kind),
})

/**
 * 外部运行提案的审阅正文：逐目标写「块正文 → 步骤标题」，由确认框承载；
 * 只读块名与步骤标题，不重新执行任何谓词。
 */
const describeRunProposal = (proposal: RunProposal): string => {
  const items = proposal.items.map((item) => {
    const block = kb.get(item.targetId)
    const text = block ? authoredTextOf(block).trim().slice(0, 48) : ''
    const label = text === '' ? t('ui.automation.proposal.emptyTarget') : text
    const steps = item.steps.map((step) => DECL_BY_NAME.get(step.cmd)?.title ?? step.cmd).join(' / ')
    return t('ui.automation.proposal.targetItem', { label, steps })
  })
  return t('ui.automation.proposal.body', { targets: items.join('; ') })
}

/** 提案只住当前运行窗口的内存：确认后进用户事务与撤销栈；取消/被新审阅顶掉即丢弃（库零变化）。 */
const runProposalInbox = createRunProposalInbox({
  kb,
  today: () => todayISO(),
  execute: (proposal) => app.confirmRunProposal(proposal),
  present: (review) => {
    layers.confirm({
      title: t('ui.automation.proposal.title', { name: review.proposal.name }),
      body: describeRunProposal(review.proposal),
      confirmLabel: t('ui.automation.proposal.confirm'),
      cancelLabel: t('ui.automation.proposal.cancel'),
      onConfirm: review.confirm,
      onCancel: review.cancel,
    })
  },
})

let webTokenUsageRecords: TokenUsageRecord[] = []

 const assistant = batchEntry({
   blocks, kb, store: store as WorkspaceStore, kernel: kernelClient ?? undefined, finishAction: kernelClient ? (action: string) => { void kernelTxDone().then(() => kernelClient.actionFinish(action, 'other', Date.now())).catch((e) => console.warn('[kernel] action finish failed', e)) } : undefined, workspace: () => ws, flush: flushSave, libraryId: desktopLibraryId,
   loadReadable: (ids) => (readSubtreesComplete(ids) ? undefined : loadSubtreesForExport(ids).then(() => undefined)),
   proposals: {
     begin: (runId) => proposalBook.begin(runId),
     seal: (runId) => proposalBook.seal(runId),
     discard: (runId) => proposalBook.discard(runId),
     apply: (runId) => applyProposalRun(runId),
   },
  placement: {
    dockOpen: () => axis.slotOpen('right'),
    setDockOpen: open => setDockOpen('right', open),
    openDock: () => openAssistantDock(),
    closeDock: () => closeAssistantDock(),
    dockActive: () => assistantDockActive(),
    openTab: () => app.openSurface({ kind: 'utility', id: 'assistant' }),
    closeTab: () => {
      const tab = listTabs().find(entry => entry.surface?.kind === 'utility' && entry.surface.face === 'assistant')
      if (!tab) return
      if (tab.active) leaveSurface()
      else closeTab(tab.id)
    },
    tabExists: () => listTabs().some(entry => entry.surface?.kind === 'utility' && entry.surface.face === 'assistant'),
    tabActive: () => listTabs().some(entry => entry.active && entry.surface?.kind === 'utility' && entry.surface.face === 'assistant'),
  },
  imagesOf: async (ids) => {
    const images: { url: string; mime: string }[] = []
    const roots = ids.map((id) => kb.get(id)).filter((b): b is Block => b !== undefined)
    walkForest(roots, (block) => {
      const source = assetSourceOf(block)
      const view = source?.kind === 'owned' ? assetViewOf(source.hash) : undefined
      if (view?.url !== undefined && view.mime !== undefined && isImageMime(view.mime)) images.push({ url: view.url, mime: view.mime })
    })
    const files = await Promise.all(images.slice(0, ASSISTANT_ATTACHMENT_MAX_FILES).map(async ({ url, mime }): Promise<AssistantAttachmentRawFile | null> => {
      const bytes = await fetch(url).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null), () => null)
      return bytes ? { name: '', size: bytes.byteLength, bytes, mime } : null
    }))
    return files.filter((f) => f !== null)
  },
  currentPage: () => {
    const side = splitView?.focusedBlock()
    if (side) return side
    if (!isFeedView()) return ws.activeId
    const id = ed.caretBlock()
    let owner = id ? blocks.find(id) : undefined
    while (owner && !isJournal(owner)) owner = kb.parentOf(owner.id)
    return owner?.id
  },
  send: LIBRARY_BRIDGE?.saveReviewed, writable: () => !bootState.readOnly,
  ai: () => prefs().ai,
  saveAi: next => {
    const wasDelegation = prefs().ai.delegation === true
    const synced = syncAcpConfigs(next)
    prefs().ai = synced
    scheduleDeviceSave()
    syncAcpRegistryToMain()
    syncDelegationPreference(wasDelegation, synced.delegation === true)
  },
  readQuota: readQuotaForConfig,
  listTokenUsage: async lib => {
    try {
      const bridge = LIBRARY_BRIDGE
      if (bridge?.aiUsageList) {
        const raw = await bridge.aiUsageList({ libraryId: lib })
        if (raw && typeof raw === 'object' && Array.isArray((raw as { records?: unknown }).records)) {
          return (raw as { records: TokenUsageRecord[] }).records
        }
        return []
      }
      return webTokenUsageRecords.filter(r => r.libraryId === lib)
    } catch {
      return []
    }
  },
  clearTokenUsage: async lib => {
    try {
      const bridge = LIBRARY_BRIDGE
      if (bridge?.aiUsageClear) {
        await bridge.aiUsageClear({ libraryId: lib })
        return
      }
      webTokenUsageRecords = webTokenUsageRecords.filter(r => r.libraryId !== lib)
    } catch {
      /* ignore */
    }
  },
  recordTokenUsage: rec => {
    if (LIBRARY_BRIDGE?.aiUsageList) return
    const next = upsertTokenUsageRecord(webTokenUsageRecords, rec)
    if (next.changed) webTokenUsageRecords = next.records
  },
  bindDelegation: info => {
    void LIBRARY_BRIDGE?.aiDelegationBind?.(info).catch(() => null)
  },
  acceptDelegation: async info => {
    try {
      const raw = await LIBRARY_BRIDGE?.aiDelegationAccept?.(info)
      return raw !== null && typeof raw === 'object' && (raw as { ok?: unknown }).ok === true
    } catch {
      return false
    }
  },
  rejectDelegation: info => {
    void LIBRARY_BRIDGE?.aiDelegationReject?.(info).catch(() => null)
  },
  listDelegatedTasks: async info => {
    try {
      const raw = await LIBRARY_BRIDGE?.aiDelegationList?.(info)
      if (!raw || typeof raw !== 'object' || (raw as { ok?: unknown }).ok !== true) return []
      const list = (raw as { result?: { tasks?: unknown } }).result?.tasks
      if (!Array.isArray(list)) return []
      const out: DelegatedTaskStatusView[] = []
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const t = item as Record<string, unknown>
        if (typeof t.taskId !== 'string' || t.taskId === '') continue
        if (typeof t.status !== 'string' || !['running', 'completed', 'failed', 'cancelled', 'interrupted'].includes(t.status)) continue
        out.push({
          taskId: t.taskId,
          childSessionId: typeof t.childSessionId === 'string' ? t.childSessionId : `child-${t.taskId}`,
          title: typeof t.title === 'string' ? t.title : '',
          ...(typeof t.task === 'string' && t.task !== '' ? { task: t.task } : {}),
          ...(typeof t.model === 'string' && t.model !== '' ? { model: t.model } : {}),
          status: t.status as DelegatedTaskStatusView['status'],
          workState: t.workState === 'result_available' ? 'result_available' : 'working',
          summary: typeof t.summary === 'string' ? t.summary : null,
          error: typeof t.error === 'string' ? t.error : null,
          createdAt: typeof t.createdAt === 'number' ? t.createdAt : 0,
          startedAt: typeof t.startedAt === 'number' ? t.startedAt : null,
          completedAt: typeof t.completedAt === 'number' ? t.completedAt : null,
          hasPendingChildRuns: false,
          hasPendingQuestion: false,
          pendingApproval: null,
          waitTimedOut: false,
          ...(typeof t.parentRunId === 'string' && t.parentRunId !== '' ? { parentRunId: t.parentRunId } : {}),
          ...(typeof t.provider === 'string' && t.provider !== '' ? { provider: t.provider } : {}),
          ...(t.scope === 'read' || t.scope === 'write' ? { scope: t.scope } : {}),
          ...(typeof t.proposal === 'boolean' ? { proposal: t.proposal } : {}),
          ...(() => {
            const nativeSession = normalizeNativeSessionBinding(t.nativeSession)
            return nativeSession && nativeSession.libraryId === info.libraryId ? { nativeSession } : {}
          })(),
          ...(() => {
            const usage = normalizeAiUsage(t.usage)
            return usage ? { usage } : {}
          })(),
        })
      }
      return out
    } catch {
      return []
    }
  },
  cancelDelegatedTask: async info => {
    try {
      const raw = await LIBRARY_BRIDGE?.aiDelegationCancel?.(info)
      if (!raw || typeof raw !== 'object' || (raw as { ok?: unknown }).ok !== true) return false
      const status = (raw as { result?: { status?: unknown } }).result?.status
      return typeof status === 'string' && status !== ''
    } catch {
      return false
    }
  },
  sessions: () => prefs().assistantSessions,
  saveSessions: state => {
    prefs().assistantSessions = state
    scheduleDeviceSave()
  },
  sessionRail: {
    get: () => prefs().assistantRail,
    set: (open) => {
      prefs().assistantRail = open
      scheduleDeviceSave()
    },
  },
  openNoteWriter: (route, current) => assistantNoteTarget({
    editor: () => ed,
    sql: sqlPort,
    widget: widgetPort,
    model: assistantTargetLabel(prefs().ai, route),
    ask: createBlockAsk(route, current),
    current,
    inserted: name => app.toast(t('ui.ai.assistant.inserted', { name }), 'info'),
  }),
  insertIntoNote: (markdown) => {
    const host = ed.doc.roots[0]
    const caret = ed.sel?.aBlock
    const parsed = parseMarkdown(markdown)
    const at = caret && locate(ed.doc, caret) ? { targetId: caret } : host ? { appendTo: host.id } : null
    const done = at !== null && ed.clip.pasteParsed(parsed.blocks, parsed.unsupported, at).applied
    if (done && host) app.toast(t('ui.ai.assistant.inserted', { name: displayNameOf(host) }), 'info')
    else app.toast(t('ui.ai.assistant.insertNeedsCaret'), 'warn')
    return done
  },
  skillsSnapshot: () => skillsSnapshotNow(),
  loadSkillBody: (skill) => loadSkillBodyFor(skill),
  confirm: o => layers.confirm(o),
  respondQuestion: (id, response) => LIBRARY_BRIDGE?.respondAiQuestion?.(id, response),
  readAttachmentPath: async path => {
    const raw = await LIBRARY_BRIDGE?.attachmentReadPath?.(path).catch(() => null)
    if (!raw || typeof raw !== 'object') return { ok: false, error: { code: 'unreadable' as const, name: path } }
    const r = raw as Record<string, unknown>
    if (r.ok === true && typeof r.name === 'string' && typeof r.base64 === 'string') {
      try {
        const binary = atob(r.base64)
        const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0))
        return {
          ok: true as const,
          raw: {
            name: r.name,
            size: typeof r.size === 'number' && Number.isFinite(r.size) ? r.size : bytes.byteLength,
            bytes,
            ...(typeof r.mime === 'string' && r.mime !== '' ? { mime: r.mime } : {}),
          },
        }
      } catch {
        return { ok: false, error: { code: 'unreadable' as const, name: path } }
      }
    }
    if (r.error === 'unsupported' && typeof r.name === 'string') {
      return { ok: false, error: { code: 'unsupported' as const, name: r.name } }
    }
    if (r.error === 'too-large' && typeof r.name === 'string'
      && typeof r.size === 'number' && typeof r.max === 'number') {
      return { ok: false, error: { code: 'too-large' as const, name: r.name, size: r.size, maxBytes: r.max } }
    }
    const name = typeof r.name === 'string' && r.name !== '' ? r.name : path.split(/[\\/]/).pop() || path
    return { ok: false, error: { code: 'unreadable' as const, name } }
  },
  onStream: (runId, listener) => listenToAiRun(LIBRARY_BRIDGE, runId, listener),
  ask: (target, system, user, runId, reasoning, json, mcpScope, images, stream, proposal, intent, nativeSession, carryover, delegation, context) =>
    makeAiChat(LIBRARY_BRIDGE!.aiChat!, target, runId, intent)(
      system, user, json ?? true, reasoning, mcpScope, images,
      Boolean(stream && LIBRARY_BRIDGE?.onAiStream), proposal, nativeSession, carryover, delegation, context,
    ),
  cancel: runId => LIBRARY_BRIDGE?.aiCancel?.(runId),
  releaseSubagents: req => LIBRARY_BRIDGE?.aiReleaseSubagents?.(req),
  onLateSubagent: listener => {
    const bridge = LIBRARY_BRIDGE
    if (!bridge?.onAiSubagentLate) return () => {}
    const off = bridge.onAiSubagentLate(listener)
    return typeof off === 'function' ? off : () => {}
  },
  failure: aiReasonText, warn: message => app.toast(message, 'warn'),
  configure: () => app.openSurface({ kind: 'utility', id: 'settings' }, { section: 'ai' }),
  locate: id => app.openBlock(id, 'center'), focus: () => ed.focusSelf({ preventScroll: true }),
  selection: () => ed.sel, undo: () => ed.undoStep(),
  repaint: ids => {
    ids.forEach(id => repaintBlock(id))
    repaintRollupDependents(ids)
    scheduleDrawer()
    scheduleBadge()
  },
})

assistantHolder.current = assistant
window.addEventListener('pagehide', () => {
  LIBRARY_BRIDGE?.aiReleaseSubagents?.({ all: true, reason: 'session-deleted' })
})
blocks.subscribe(() => assistant.blocksChanged())
syncAiWebConfig()
configureLinkFavicons({
  enabled: () => prefs().linkFavicons && Boolean(LIBRARY_BRIDGE?.fetchLinkFavicon),
  ...(LIBRARY_BRIDGE?.fetchLinkFavicon
    ? { fetchFavicon: (url: string) => LIBRARY_BRIDGE!.fetchLinkFavicon!(url) }
    : {}),
  readCache: () => readRawSync(LINK_FAVICON_CACHE_KEY),
  writeCache: (raw: string) => {
    writeRawSync(LINK_FAVICON_CACHE_KEY, raw)
  },
})
void syncCliAgentsOnBoot()
syncAcpRegistryToMain()

const todoAnchor = (id: string) => () => mainEd.blockEl(id)?.getBoundingClientRect() ?? null
const openTodos = createTodoAction({
  kb, prefs, run: runTx, repaint: repaintBlock,
  toast: (text, kind) => app.toast(text, kind),
  available: () => Boolean(LIBRARY_BRIDGE?.aiChat),
  choose: (id, selection, model, context) => chooseTodoSources(selection, layers, todoAnchor(id), model, context),
  review: (id, contextLabel, count, chars, onCancel) =>
    openTodoReview({ layers, anchor: todoAnchor(id), contextLabel, count, chars, onCancel }),
  ask: (target, system, user, signal) => askNoteDraft(target, system, user, true, { signal }),
  failure: aiReasonText,
})

const app: App = {
  openTagAction: (hostId, tagId, recipeId, automationId) => openTodos([hostId], { tagId, recipeId, automationId }),
  enterStyle: () => prefs().enterStyle,
  openAiBatch: place => {
    if (place === 'tab') assistant.openInTab()
    else assistant()
  },
  get ed() {
    return ed
  },
  selectEmbedHost: (hostId) => {
    if (!mainEd.rowOf(hostId)) return false
    ed = mainEd
    const ok = mainEd.bsel.selectIds([hostId], hostId)
    if (ok) {
      mainEd.sel = null
      document.getSelection()?.removeAllRanges()
      mainEd.blockEl(hostId)?.scrollIntoView({ block: 'nearest' })
    }
    return ok
  },
  editMirrorTitle: (hostId) => {
    const cur = ed
    const hostEl = cur?.blockEl(hostId) ?? mainEd.blockEl(hostId)
    if (!hostEl) return false
    cur?.clearMirrorSelection()
    const title = hostEl.querySelector<HTMLElement>('.mirror-title')
    if (title) {
      title.focus({ preventScroll: true })
      const sel = document.getSelection()
      if (sel) {
        const r = document.createRange()
        r.selectNodeContents(title)
        r.collapse(false)
        sel.removeAllRanges()
        sel.addRange(r)
      }
      return true
    }
    // 普通块镜像：直接进岛里的普通编辑器（复用同一套富文本/缩进/格式/触发器）
    return focusMirrorSourceIn(hostEl)
  },
  openMirrorTarget: (hostId, place) => {
    const host = blocks.find(hostId)
    const targetId = embedTargetId(host)
    if (!targetId) return false
    ed?.clearMirrorSelection()
    app.openBlock(targetId, place === 'tab' ? 'tab' : 'center')
    return true
  },
  enterMirrorEdge: (hostId, edge) => {
    const cur = ed
    const hostEl = cur?.blockEl(hostId) ?? mainEd.blockEl(hostId)
    if (!hostEl) return false
    cur?.clearMirrorSelection()
    return edge === 'head' ? focusMirrorHeadIn(hostEl) : focusMirrorTailIn(hostEl)
  },
  toggleMirrorCollapse: (hostId) => {
    const hostEl = ed?.blockEl(hostId)
    if (!hostEl) return false
    return toggleMirrorFoldIn(hostEl)
  },
  leaveCodeIsland: (dir) => {
    // 只有**真的落到了外层**才交还焦点：`stop`（岛在屏幕边界，没有相邻行）留在岛里，
    // 此时外层没有插入点，把焦点交回去等于让下一个键无处可落。
    const res = ed.bsel.moveAdjacentBlock(dir, true)
    if (res !== 'moved') return false
    ed.focusSelf({ preventScroll: true })
    return true
  },
  showSelectionRefPicker,
  toggleColorAxis,

  /**
   * **备注浮窗**：锚在被备注文本旁的可编辑浮层（手势落点判据：写作面在原地，不跳收集清单）。
   * 锚用**函数形态**（实时取矩形：滚动/重排跟着走，锚没了自动关——layers 的既有口径）；
   * 关闭即提交——`onClose` 是所有关闭出口（外点/Esc/顶掉）的汇合点：先 flush 推 DOM→模型，
   * 空备注连块回收（不留空壳；锚留宿主、读侧判活不画），有内容即完成（Esc 不丢字）。
   */
  openNotePopover: (sig) => {
    // noteId 省略（右键菜单只有锚坐标）⇒ 按 annotates 边反查备注块
    const noteId =
      sig.noteId ??
      kb.relationsTo(sig.blockId).find((e) => e.kind === 'annotates' && e.propId === sig.annoId)?.from
    if (!noteId) return
    const note = blocks.find(noteId)
    if (!note) return
    const host = blocks.find(sig.blockId)
    const sourceEditor = ed
    const liveAnchor = () => sourceEditor.annoRect(sig.blockId, sig.annoId) ?? mainEd.annoRect(sig.blockId, sig.annoId)
    // 已可见的区间持续跟随；从别处打开、当前无区间时用浮层的居中落点。
    const noteAnchor = liveAnchor() === null ? null : liveAnchor
    const quote = host?.annos?.find((a) => a.id === sig.annoId)?.quote?.exact ?? ''
    let handle: NotePopoverHandle | null = null
    let closeLinks: (() => void) | undefined
    layers.openPopover(
      (into) => {
        handle = mountNotePopover({
          into,
          store: blocks,
          write: editorRun(run, () => mainEd),
          wire: (ed2, change) => wireViewEditor(ed2, change, 'note-popover'),
          onFocus: (next) => {
            ed = next
          },
          onChange: () => {
            scheduleSave()
          },
          block: () => blocks.find(noteId),
          quote,
          onOpenInSidebar: () => {
            // 像打开普通块一样：右槽把备注块当当前对象装载（Shift-点引用同一条 openBlock 路）
            app.openBlock(noteId, 'dock')
            layers.closePopover()
          },
          placeholder: t('ui.note.placeholder'),
        })
        if (host && cardsOf(host, kb.parentOf(host.id)?.children ?? blocks.blocks).length > 0) {
          closeLinks = drawCardNoteRefs(noteId, into, (id) => { layers.closePopover(); app.openBlock(id, 'center') })
        }
      },
      noteAnchor,
      () => {
        handle?.flush()
        const after = blocks.find(noteId)
        if (after && plainText(after.content) === '') run((tx) => tx.remove(noteId))
        closeLinks?.()
        handle?.dispose()
        handle = null
      },
    )
    // 浮窗一挂上就落光标：推迟一帧，点完马上打的头一两个字就没处去
    const opened = (handle as NotePopoverHandle | null)?.editor()
    opened?.focusSelf()
    opened?.focusAt(noteId, 0)
  },

  /** 冲突浮层：内容与落点都归 `app/wiring/conflicts.ts`，这里只是门面转发（命令 handler 不碰 DOM） */
  openConflictPopover: (blockId, trigger) => conflicts.open(blockId, trigger),
  openMasks: (id) => cards.editMasks(id),
  openCardPanel: (id, ask) => cardPanel.open(id, ask ? 'ask' : null),
  pickCloze: (id, cloze) => cardPanel.pickCloze(id, cloze),
  openCards: (o = {}) => {
    const scopes: CardScope[] | undefined = o.tagId ? [{ k: 'tag', id: o.tagId }] : o.blockId ? [cardScopeOf(o.blockId)] : undefined
    cards.open({
      ...(scopes ? { scopes } : {}),
      ...(o.page ? { page: o.page } : {}),
      ...(o.order ? { mode: 'order' as const } : {}),
      ...(o.place ? { place: o.place } : {}),
    })
    return true
  },

  /**
   * **一步撤销**（命令分组 API 的历史语义）：组内所有写入共用一个撤销条目。
   * 原子性归 `Tx`；这里只分组历史。分组内的嵌套由 `beginUndoGroup` 显式授权。
   */
  runGroup: <T>(fn: () => T, kind: UndoKind = 'other'): T => {
    ed.beginUndoGroup()
    try {
      return fn()
    } finally {
      ed.endUndoGroup(kind)
    }
  },

  /**
   * **回收站清空**：purge 不进撤销栈（不可逆是口径），所以它与撤销/重做同形——
   * 建 op → 原地应用 → `store.apply` 宣布 → op 交落盘队列。撤销捕获那条路一步都不碰。
   *
   * ⚠️ **先补子树再清**：级联账按内存子树发（每块一条 `exist{purged}`），部分装载下
   *    子块多半还没装 —— 不等装载就清，未装载的子块没有自己的账，父行一删它们就变成
   *    「父块没了、自己没删」的孤儿：不在任何顶层根下面，界面再也够不着（内容丢失）。
   *    这也是这条门面**异步完成**的原因（装载过 IPC）；报数在完成之后。
   */
  purgeTrash: (ids) => {
    ensureDocsLoaded(ids, () => {
      /**
       * **owner 标签仍有专属属性 ⇒ 不清**：清掉标签会让 `_exclusiveTo` 悬空，
       * 定义变成「无主专属」，只能整体提升或逐个改归属。闸放 purge 层
       * （与「仍被引用的定义不许清」同层），提示先提升/删除；软删不受影响（可恢复）。
       */
      const defs = kb.propDefs()
      for (const id of ids) {
        const b = kb.get(id)
        if (!b || !hasList(b, 'tag')) continue
        const owned = defs.filter((def) => exclusiveTagOf(def) === id).length
        if (owned > 0) {
          app.toast(
            t('ui.props.ownerTagPurgeBlocked', { tag: displayNameOf(b), count: String(owned) }),
            'warn',
          )
          return
        }
      }
      /** purge 前的前态 root：块 purge 后就不在模型里了，旧 root 只有这里拿得到 */
      const snapRoots = snapshotRootsOfIds(ids, blocks.undoLookup())
      const ops = kb.purgeTrash(ids)
      if (ops.length === 0) return
      /**
       * **明确的 purge 意图**：这些 id 成为只增墓碑（`{purge:true}`），
       * 与行删除同一个事务落库并随下一个包传给其他设备。
       */
      addOps(ops, { snapshotRoots: snapRoots.roots, snapshotAll: snapRoots.all, purge: true })
      scheduleSave()
      // 派生面（回收站两处宿主）由 store 订阅统一去抖重画：本函数的 apply 已在
      // `kb.purgeTrash` 里宣布，不在这里补画——完成可能晚于调用（先补子树装载），
      // 调用点/完成点补画都会和订阅那一拍重复或错位。
      app.toast(t('ui.toast.trashPurged', { count: String(ops.length) }))
    })
  },

  /** 命令面／设置维护入口：重建当前库的全部派生索引（检索＋位置/关系/日期引用）。 */
  rebuildIndexes: () => {
    if (indexRebuildBusy) {
      app.toast(t('ui.toast.rebuildIndexesBusy'), 'warn')
      return
    }
    if (bootState.readOnly || !libraryClient) {
      app.toast(t('ui.toast.rebuildIndexesUnavailable'), 'warn')
      return
    }
    const client = libraryClient
    const bridge = LIBRARY_BRIDGE
    const swapAt = blocks.swapCount
    const sameLibrary = (): boolean =>
      libraryClient === client && LIBRARY_BRIDGE === bridge && blocks.swapCount === swapAt
    indexRebuildBusy = true
    if (indexBackfillTimer !== null) {
      window.clearTimeout(indexBackfillTimer)
      indexBackfillTimer = null
    }
    app.toast(t('ui.toast.rebuildIndexesStarted'))
    void (async () => {
      let paused = false
      try {
        const flushed = await flushSave()
        if (!flushed) {
          if (sameLibrary()) app.toast(t('ui.toast.rebuildIndexesSaveFailed'), 'warn')
          return
        }
        if (!sameLibrary()) {
          app.toast(t('ui.toast.rebuildIndexesAborted'), 'warn')
          return
        }
        ocrTextCache.clear()
        /** 浏览器单库没有持久索引：只刷内存缓存与当前视图，不冒充重建了数据库索引 */
        if (bridge === null) {
          refreshAfterIndexRebuild()
          app.toast(t('ui.toast.rebuildIndexesDoneBrowser'))
          return
        }
        if (!search) throw new Error('search service unavailable')
        paused = true
        await search.pauseAuto()
        if (!sameLibrary()) {
          app.toast(t('ui.toast.rebuildIndexesAborted'), 'warn')
          return
        }
        derivedReady = false
        const r = kernelClient
          ? ((await kernelClient.callLong('rebuildAllIndexes', [], 180_000)) as {
              ok: boolean
              skipped: boolean
              derived?: { ok: boolean; done: number; total: number; failed: number; reason?: string }
              fts?: { ok: boolean; done: number; total: number; failed: number; reason?: string }
              reason?: string
              error?: string
            } | null)
          : await rebuildAllIndexes({
              persistent: true,
              client,
              store: store as WorkspaceStore,
              indexer: search.indexer,
              revision: () => blocks.revision,
              shouldCancel: () => !sameLibrary(),
            })
        if (!r) throw new Error('rebuild failed: no reply')
        if (r.reason === 'cancelled' || !sameLibrary()) {
          app.toast(t('ui.toast.rebuildIndexesAborted'), 'warn')
          return
        }
        if (r.derived) derivedReady = r.derived.ok
        if (r.reason === 'error') {
          refreshAfterIndexRebuild()
          app.toast(
            t('ui.toast.rebuildIndexesError', { message: r.error ?? 'unknown' }),
            'warn',
          )
          return
        }
        refreshAfterIndexRebuild()
        if (r.ok && r.derived && r.fts) {
          app.toast(
            t('ui.toast.rebuildIndexesDone', {
              derived: String(r.derived.done),
              fts: String(r.fts.done),
            }),
          )
        } else {
          const stageKey: MsgId = !r.derived?.ok
            ? 'ui.toast.rebuildIndexesStage.derived'
            : 'ui.toast.rebuildIndexesStage.search'
          const part = !r.derived?.ok ? r.derived : r.fts
          if (part?.reason === 'dirty') {
            app.toast(t('ui.toast.rebuildIndexesDirty'), 'warn')
          } else {
            app.toast(
              t('ui.toast.rebuildIndexesFailed', {
                stage: t(stageKey),
                done: String(part?.done ?? 0),
                total: String(part?.total ?? 0),
                failed: String(part?.failed ?? 0),
              }),
              'warn',
            )
          }
        }
      } catch (e) {
        console.warn('[indexes] manual rebuild failed:', e)
        if (sameLibrary()) {
          derivedReady = false
          refreshAfterIndexRebuild()
          app.toast(t('ui.toast.rebuildIndexesError', { message: errText(e) }), 'warn')
        }
      } finally {
        if (paused) search?.resumeAuto()
        indexRebuildBusy = false
      }
    })()
  },

  /**
   * **清理库内无引用资源**：先落盘未保存修改，再分页读全库（含未装载与回收站）＋资产索引扫描；
   * 确认框只展示数量与可释放字节，确认后重新扫描一次，只删「确认时无引用且此刻仍无引用」的
   * 交集（后台同步/编辑在确认期间新增引用时宁可跳过），结果按真实删除数与释放字节报 toast。
   */
  cleanUnusedAssets: () => {
    if (assetGcBusy) {
      app.toast(t('ui.toast.assetGcBusy'), 'warn')
      return
    }
    const del = assetStore.delete
    if (bootState.readOnly || !libraryClient || !del) {
      app.toast(t('ui.toast.assetGcUnavailable'), 'warn')
      return
    }
    const client = libraryClient
    const deleteAssets = del.bind(assetStore)
    const scanNow = async (): Promise<AssetGcScan> => {
      if (!(await flushSave())) throw new Error('asset-gc-save-failed')
      const assets = await assetStore.index()
      const all = await collectAllBlocks(client)
      return scanUnusedAssets(all, assets)
    }
    const reportError = (e: unknown): void => {
      if (e instanceof Error && e.message === 'asset-gc-save-failed') {
        app.toast(t('ui.toast.assetGcSaveFailed'), 'warn')
        return
      }
      console.warn('[asset-gc] scan/cleanup failed:', e)
      app.toast(t('ui.toast.assetGcFailed', { message: errText(e) }), 'warn')
    }
    assetGcBusy = true
    app.toast(t('ui.toast.assetGcScanning'))
    let confirmHanded = false
    void (async () => {
      try {
        const scan = await scanNow()
        if (scan.unusedCount === 0) {
          app.toast(t('ui.toast.assetGcNone', { total: String(scan.totalCount) }))
          return
        }
        const confirmed = new Set(scan.unused.map((a) => a.hash))
        layers.confirm({
          title: t('ui.assetGc.confirmTitle'),
          body: t('ui.assetGc.confirmBody', {
            count: String(scan.unusedCount),
            size: formatBytesOf(scan.unusedBytes),
          }),
          confirmLabel: t('ui.assetGc.confirmAction'),
          danger: true,
          onCancel: () => {
            assetGcBusy = false
          },
          onConfirm: () => {
            void (async () => {
              try {
                // 确认框开着时后台同步可能带回新的引用：删除前重扫，只删两次都判无引用的交集
                const fresh = await scanNow()
                const targets = fresh.unused.filter((a) => confirmed.has(a.hash))
                const skipped = confirmed.size - targets.length
                if (targets.length === 0) {
                  app.toast(t('ui.toast.assetGcNone', { total: String(fresh.totalCount) }))
                  return
                }
                const res = await deleteAssetsInBatches(targets.map((a) => a.hash), deleteAssets).finally(() =>
                  loadAssetIndex(),
                )
                const deletedSet = new Set(res.deleted)
                const freed = targets.filter((a) => deletedSet.has(a.hash)).reduce((n, a) => n + a.size, 0)
                if (res.failed.length > 0) {
                  app.toast(
                    t('ui.toast.assetGcPartial', {
                      count: String(res.deleted.length),
                      size: formatBytesOf(freed),
                      failed: String(res.failed.length),
                    }),
                    'warn',
                  )
                } else if (skipped > 0) {
                  app.toast(
                    t('ui.toast.assetGcSkipped', {
                      count: String(res.deleted.length),
                      size: formatBytesOf(freed),
                      skipped: String(skipped),
                    }),
                  )
                } else {
                  app.toast(
                    t('ui.toast.assetGcDone', {
                      count: String(res.deleted.length),
                      size: formatBytesOf(freed),
                    }),
                    'ok',
                  )
                }
              } catch (e) {
                reportError(e)
              } finally {
                assetGcBusy = false
              }
            })()
          },
        })
        confirmHanded = true
      } catch (e) {
        reportError(e)
      } finally {
        if (!confirmHanded) assetGcBusy = false
      }
    })()
  },

  /**
   * **查询块的就地落点**（`core.query/insert` / 斜杠「插入查询块」）。
   *
   * 为什么住在这里、不在视图命令那一组：落点要问**编辑器**（这一行空不空、在哪个兄弟位），
   * 插完还要把光标落到新留的空块上——视图命令只读写拥有者上的两个属性，碰不到这些。
   * 判据与「插入其他块」共用一套（空块原地转、否则插到下一行）。
   */
  insertQueryBlock: (blockId, init) => ed.insert.insertQueryAfter(blockId, init) ?? '',

  /**
   * **斜杠「插入看法」的落点**（`core.view/insert` 带 `kind` 的那一支）。
   *
   * 配置在**插入前**建好（`buildFreshView`：与视图菜单共一份 kind 兜底与默认名），
   * 经 `withBlockOwnerData` 规范化成**初始 props** 随整块落库——结构与配置同一笔事务、
   * 一次撤销；写语义仍只有 ViewOwnerStore 一份（这里只造新块的出生 props，与
   * `mkQueryBlock` 同形，不碰已有块的配置）。
   */
  insertViewBlock: (blockId, kindRaw) => {
    const view = buildFreshView(kb, { kind: 'children', blockId: '' }, kindRaw as StoredViewKind)
    if (!view) return ''
    const ownerProps = withBlockOwnerData(undefined, { views: [view], activeView: view.id })
    // 所有 children 源看法都就地画身体（`rowHasInlineViewBody`），插完留在原地即见
    // 分栏一插进来就该是并排的两格；别的看法从空的起步
    return ed.insert.insertViewAfter(blockId, ownerProps, view.kind === 'columns' ? 2 : 0) ?? ''
  },

  ...pageCommands(pageDeps),
  // 日记与页共用同一份依赖（今日是落点，不是特例代码路径）
  ...journalCommands(pageDeps),
  /**
   * 删除：一份实现、一个入口。两个落点都是**函数**而不是命令对象
   * （`app` 在这一行还没赋值，真正调用在删除那一刻）：
   *   · 今日日记流是落点的最后一档；
   *   · 聚焦内容块删完退出到父块——落点在命令层算好（含无父块的页清单兜底），
   *     这里只换当前对象，不把删除塞进导航。
   */
  ...deleteCommands(pageDeps, {
    openTodayFeed: () => app.journalToday(),
    openParent: (id) => app.zoomTo(id, false, 'saved'),
    removeLibraryItems: (ids) => library.removeOwned(ids),
  }),
  ...zoomCommands(pageDeps),
  ...moveCommands(pageDeps),
  ...mountCommands({
    kb,
    owners,
    run: runTx,
    activeId: () => ws.activeId,
    toast: (text, kind) => app.toast(text, kind),
  }),
  ...propsCommands({
    kb,
    write: writeProps,
    // 「写在父块、显示在子块」的声明（`_childProps`）要能把受影响的孩子一起重画
    repaintBlocks: (ids) => {
      for (const id of ids) repaintBlock(id)
    },
    run: runTx,
    toast: (text, kind) => app.toast(text, kind),
    choiceUsageIds: (id) => choiceUsageIds(kb, id),
  }),
  // 机器接口：外部来源写机器事务（不进本地撤销栈）；应用内 run 并进该轮的撤销袋；需同意档写草稿提案
  ...apiCommands({
    kb: apiKb,
    run: apiRun,
    proposeRun: runProposalInbox.propose,
    assetMeta: (hash) => {
      const m = assetMetaOf(hash)
      return m ? { mime: m.mime, size: m.size } : undefined
    },
  }),
  ...calloutTypeCommands({
    kb,
    run: runTx,
    toast: (text, kind) => app.toast(text, kind),
    /**
     * 类型改名/换色是**词汇级失效**：不产生任何引述块的 op，块级订阅看不到。
     * 重画所有画着引述的面：中心编辑器（含引用 chip）、另一台活动编辑器、侧槽卡片。
     */
    vocabularyChanged: () => {
      mainEd.renderAll()
      if (ed !== mainEd) ed.renderAll()
      panels?.scheduleDrawer()
      renderDocks()
    },
    // 运行中新建的类型表不在启动的钉住集合里：补钉，别让预算淘汰把自定义类型吞掉
    pin: (id) => workset?.pin([id]),
  }),
  ...mentionCommands({
    kb,
    run: runTx,
    toast: (text, kind) => app.toast(text, kind),
    // 选区从**活动编辑器**现取：正文/挂载区/侧槽都可能发起划选
    selection: () => ed.selectionSpot(),
    refreshList: () => renderDocks(),
    // 新建的普通块落在这一屏的宿主旁边；活动编辑器可能是挂载区/侧槽里的那一台
    refreshEditor: () => ed.reloadFromStore(),
    placeCaret: (blockId, offset) => ed.focusAt(blockId, offset),
  }),
  ...viewConfigCommands({
    kb,
    owners,
    run: runTx,
    reloadPage: () => pageDeps.reloadPage(),
    rerenderEditor: () => mainEd.reloadFromStore(),
    rootIds: () => pageDeps.rootIds(),
    /**
     * 这个拥有者的视图身体此刻有没有被某个表面画着（正文内联体／段尾宿主／侧槽窗口／挂载区）。
     * 有 ⇒ 切视图/改配置是就地重画，不换屏、不动光标；块与 local tab 共用这一格。
     * ⚠️ 引用后建的 `panels`：这里只存函数，真正调用都在装配之后。
     */
    viewShown: (owner) => panels?.viewShown(owner) ?? false,
    activeId: () => ws.activeId,
    // 换屏走导航那条路（会记历史、刷标题、把光标放到新屏第一行），不另写一份装载
    openBlock: (id) => app.zoomTo(id),
    // 新建内容对象之后左槽要看得见它（页列表就在那一列里）
    refreshList: () => renderDocks(),
    toast: (text, kind) => app.toast(text, kind),
  }),
  ...mergeCommands({
    kb,
    run: (fn) => void runTx(fn),
    toast: (text, kind, action) => (action ? layers.toast(text, kind, action) : app.toast(text, kind)),
    pick: (title, emptyText, exclude, onPick) =>
      openNameChoice({
        layers,
        forest: kb.roots(),
        kind: 'pageOrTag',
        allowCreate: false,
        excludeIds: [exclude],
        anchor: null,
        title,
        emptyText,
        idPrefix: 'merge',
        onPick: (p) => {
          if (p.kind !== 'create') onPick(p.id)
        },
      }),
    loadFor: async (from, into) => {
      if (libraryClient?.mentions) {
        const r = await libraryClient.mentions(from)
        if (r.status !== 'ok') return false
        const missing = r.value.filter((id) => !blocks.isLoaded(id))
        await loadBlocksById(missing)
        if (missing.some((id) => !blocks.isLoaded(id))) return false
      }
      // 只需要两页的直接子块（搬的是整棵子树的根），但「子块清单已知」必须成立
      await ensureDocComplete([from, into])
      return !kb.needsDoc(from) && !kb.needsDoc(into)
    },
    settled: (from, into) => {
      for (const side of ['left', 'right'] as const) retargetShortcut(side, from, into)
      if (ws.activeId === from) app.openPage(into)
      refreshAfterExternalWrite()
      refreshTabs()
    },
  }),
  ...belongsToCommands({
    kb,
    // 成环检查要算祖先闭包（全库读）：判据只有 core 一份，森林由装配层收进闭包
    checkAdd: (child, parent) => checkEdge(child, parent, adjacency()),
    cycleLabels: (path) => cyclePathLabels(path, adjacency(), (id) => shortId(id)),
    danglingOf: (child) => danglingOf(child, adjacency()),
    pruneGone: (child) => pruneGone(child, adjacency()),
    // 按名建上级走同一笔事务（建块＋写边）；新建的父级在左槽目录里要立刻看得见
    run: (fn) => {
      const r = runTx(fn)
      renderDocks()
      return r.result
    },
    /**
     * 边一改，左槽的归属树要当场变：那条树就是这条边的摊平。
     * （属性区自己会重画；槽由装配层排，所以在这里补一次。）
     */
    write: (id, fn) => {
      writeProps(id, fn)
      renderDocks()
    },
    toast: (text, kind) => app.toast(text, kind),
    shortId: (id) => shortId(id),
  }),
  removeAtom: (runId) => ed.removeRun(runId),
  openInDock: (id, side, solo) => openWindow(side === 'left' ? 'left' : 'right', id, 'view', undefined, solo),
  /**
   * **所有「点一下就打开」的入口共用这一条路由**（`action` 由 `openActionOf` 算）。
   *
   * 它不新增导航语义，只把七档动作组合起来：
   *   · parent   → `openParent`（换成父块并定位目标；不改落点种类）
   *   · inspect  → `openPropertiesDrawer`（看这一块自己的第二层；不改中心、不动槽、不入历史）
   *   · dock     → `openInDock`（不换中心、不入历史；`dockSolo` 同一落点，另外进入单卡）
   *   · tab      → `openInNewTab`（`tabWide` 同一落点，另外一次性进宽屏）
   *   · center   → 内容面 `zoomTo`（聚焦）；导航面 `openPage`（不抢焦点）
   *
   * ⚠️ `parent`／`inspect` 放在最前：它们是**目标自己的面**或**换层看**，
   *    不是「去哪」，先分流掉才不会落进导航。
   */
  openBlock: (id, action = 'center', opts) => {
    const first = !navStarted.has(id)
    if (first) {
      navStarted.set(id, performance.now())
      navProbe.openCalls += 1
    }
    const endPending = (): void => {
      navEnders.get(id)?.()
      navEnders.delete(id)
    }
    /** 收尾：记一次「点击 → 画上屏」，清掉重试计数与 pending，最后才跑调用方的 after。 */
    const finish = (committed = true): void => {
      const started = navStarted.get(id)
      if (started !== undefined) {
        if (committed) {
          const ms = performance.now() - started
          navProbe.openMs += ms
          navProbe.openCount += 1
          navProbe.samples.push(ms)
          if (navProbe.samples.length > 50) navProbe.samples.shift()
        }
        navStarted.delete(id)
      }
      navAttempts.delete(id)
      navRetry.delete(id)
      endPending()
      if (!committed || !opts?.after) return
      try {
        opts.after()
      } catch (e) {
        console.warn('[nav] after callback failed:', e)
      }
    }
    // 工作集装载下「点一个未加载（或只装了裸块）的目标」＝先装子树再打开
    // （不丢点击、不把未加载当不存在，也不把「子树还没装」当成「真的没有子块」）
    if (kb.needsDoc(id)) {
      /**
       * 只有**装载回调里的重入**才计入重试；用户连点同一个目标不该被当成失败。
       * 外部的第一次点击先清掉旧计数，给它一次干净的重试预算。
       */
      const retry = navRetry.has(id)
      if (!retry) navAttempts.delete(id)
      const attempts = retry ? (navAttempts.get(id) ?? 0) + 1 : 0
      if (attempts > 0) navAttempts.set(id, attempts)
      /**
       * **失败不许空转**：装载没把目标补全时，回调会再次走到这里。
       * 没有上限就是「读了失败 → 再读 → 再失败」的异步死循环——屏幕毫无反应，
       * 也没有异常可看。三次仍不成就停手，留一句可见的话给用户。
       */
      if (attempts > 3) {
        navAttempts.delete(id)
        navRetry.delete(id)
        navStarted.delete(id)
        navProbe.failures += 1
        endPending()
        app.toast(t('ui.toast.openIncomplete'), 'warn')
        return
      }
      if (!navEnders.has(id)) navEnders.set(id, beginNavPending())
      navProbe.loadAttempts += 1
      ensureDocsLoaded([id], () => {
        navRetry.add(id)
        app.openBlock(id, action, opts)
      })
      return
    }
    if (action === 'parent') {
      // 换层看：父块自己走一条完整的打开；收尾（含 after）挂在它身上
      if (!app.openParent(id, finish)) finish()
      return
    }
    if (action === 'inspect') {
      app.openPropertiesDrawer(id)
      finish()
      return
    }
    if (action === 'dock' || action === 'dockSolo') {
      app.openInDock(id, 'right', action === 'dockSolo')
      finish()
      return
    }
    if (action === 'tab' || action === 'tabWide') {
      const opened = app.openInNewTab(id, opts?.feed === true)
      // 一次性进档只在「真的打开／切过去」时发生；档位住窗口，不跟 tab 走（布局归窗口、内容归 tab）
      const axis = openAxisOf(action)
      if (opened && axis) app.axisTo(axis)
      finish()
      return
    }
    const committed = (ok: boolean): void => finish(ok)
    if (opts?.center === 'keep') app.openPage(id, committed)
    else app.zoomTo(id, opts?.feed, opts?.restore, committed)
  },
  /**
   * **在父块中打开并定位**：默认左键仍是打开目标本身；这一条是显式的上下文导航。
   *
   * 目标是顶层块／顶层页时没有父块：退回打开它自己（动作不静默失败）。
   * 父块开好后先展开折起来的祖先，再滚到目标并闪一下——只调 reveal 会在
   * 折叠的子树上找不到行，看起来像点了没反应。
   * `after` 在父块画上屏、目标定位收尾之后调用一次（与 `openBlock` 的收尾同义）。
   */
  openParent: (blockId, after) => {
    const path = kb.pathOf(blockId)
    if (path.length === 0 || path[path.length - 1]?.id !== blockId) return false
    const parent = path.length > 1 ? path[path.length - 2] : undefined
    if (!parent) {
      app.openBlock(blockId, 'center', { after })
      return true
    }
    app.openBlock(parent.id, 'center', {
      restore: 'none',
      after: () => {
        // 父块这一屏装不下目标（巨大页的窗口边界之外）⇒ 退回打开它自己，不假装定位成功
        if (!app.revealBlock(blockId)) app.openBlock(blockId, 'center')
        after?.()
      },
    })
    return true
  },
  revealBlock: (blockId) => mainEd.landInContext(blockId),
  topWindow: (id, side) => topWindow(id, side),
  /** 「加到快捷」：缺省左槽；块菜单／命令面不认识侧槽，落点由装配层给 */
  addShortcut: (id, side) => addShortcut(side === 'right' ? 'right' : 'left', id),

  /**
   * **块菜单里的「视图…」**：大纲 ＋ 这个块已有的视图 ＋「新建」（两种表）＋（结构映射表时）排序。
   *
   * 为什么是**动态菜单**而不是几条静态绑定：绑定表是静态的，而「这个块有哪些视图」
   * 是数据。菜单项由 `_views` 现画，选中之后仍走命令面（`core.view/*`）——
   * 于是撤销、落盘、审计只有一条路（与「菜单由绑定表渲染」同一条纪律的延伸）。
   */
  /* —— 视图/查询/配置菜单族住 `wiring/view-menus.ts`：spread 同一组方法 —— */
  ...viewMenus,

  /* ---- 行内资产：入口（粘贴/选文件）与异步入库 ---- */
  /**
   * 选文件：隐藏的 `<input type=file>`。Electron 与 web 同一个入口——
   * 原生对话框只在主进程有，而这条路浏览器里也能走通，没必要分两套。
   */
  pickImage: () => assets.pickImageViaFileInput(),
  /** 聚焦媒体草稿块的原地输入框 */
  focusMediaInput: (id) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLInputElement>(`[data-media-input="${id}"]`)
      if (!el) return
      el.focus()
      el.select()
    })
  },
  /** 原地输入框提交：自动识别在线视频/音频链接、本机路径 */
  submitMediaInput: (blockId, raw) => {
    const parsed = classifyMediaInput(raw)
    if (parsed.kind === 'remote') return media.insert({ blockId, url: parsed.url })
    if (parsed.kind === 'local') {
      void assets.fillMediaDraftFromPath(blockId, parsed.path)
      return true
    }
    if (parsed.kind === 'unsupported-url') {
      app.toast(t('ui.video.badUrl'), 'warn')
      return false
    }
    app.toast(t('ui.media.inputBad'), 'warn')
    return false
  },
  /** 粘贴文件/路径到媒体输入框：填进草稿块 */
  fillMediaDraftFiles: (blockId, files) => {
    void assets.fillMediaDraftFiles(blockId, files)
  },
  /** 媒体/文件块选文件：`owned` 复制入库，`external` 只登记来源 */
  pickMediaFile: (blockId, mode) => assets.pickMediaFile(blockId, mode),
  pickAssetValue: (onPick, opts) => assets.pickAssetValue(onPick, opts),
  openMediaCoverPicker: (blockId, trigger) => panels.openPosterSource(blockId, trigger),
  ingestAssetFiles: (files, onPick) => assets.ingestAssetFiles(files, onPick),
  insertAssetBlobs: (files, point) => assets.insertAssetBlobs(files, point),
  retryExternalBlock: (blockId) => assets.retryExternalBlock(blockId),
  relinkExternalBlock: (blockId) => assets.relinkExternalBlock(blockId),
  reimportExternalBlock: (blockId) => assets.reimportExternalBlock(blockId),
  relocateRootForBlock: (blockId) => assets.relocateRootForBlock(blockId),
  insertExternalFiles: (files, point) => assets.insertExternalFiles(files, point),
  insertDroppedFiles: (files, point, opts) => assets.insertDroppedFiles(files, point, opts),
  copyAssetIntoLibrary: (blockId) => assets.copyAssetIntoLibrary(blockId),
  referenceAssetLocally: (blockId) => assets.referenceAssetLocally(blockId),
  openAssetFile: (blockId) => assets.openAssetFile(blockId),
  exportAssetFile: (blockId) => assets.exportAssetFile(blockId),

  /**
   * **打开外链**：协议白名单一过，就把地址交给壳。
   *
   * Electron 下 `window.open('_blank')` 被 `setWindowOpenHandler` 接住并转成
   * `shell.openExternal`（那份判据在 `electron/main.ts`，与主进程同侧，是信任边界上的那一道）；
   * web 下就是浏览器的新标签。两处都不在 app 里开一个裸窗口。
   */
  openExternal: (url) => assets.openExternalUrl(url),
  insertMedia: (o) => media.insert(o),
  fetchLinkTitle: (runId) => fetchLinkTitleRun(runId),
  autoFetchLinkTitle: (runId) =>
    prefs().linkTitleOnPaste && LIBRARY_BRIDGE?.fetchLinkTitle ? fetchLinkTitleRun(runId) : false,

  addBlockRole: (blockId, role) => addBlockRole(blockId, role),
  removeBlockRole: (blockId, role) => removeBlockRole(blockId, role),
  setBlockColor: (blockId, color) => setBlockColor(blockId, color),
  setBlockFill: (blockId, fill) => setBlockFill(blockId, fill),
  setBlockDye: (blockId, patch) => setBlockDye(blockId, patch),
  setBlockIcon: (blockId, icon) => setBlockIcon(blockId, icon),
  setBlockCover: (blockId, patch) => setBlockCover(blockId, patch),
  setAssetCover: (blockId, propId, ref) => setAssetCover(blockId, propId, ref),
  blockText: (blockId) => {
    const b = kb.get(blockId)
    return b ? authoredTextOf(b) : ''
  },
  /**
   * **喂给模型的那段**：标题 ＋ 前几行子块。
   *
   * 子块读的是**已经在内存里的那一份**：工作集模式下没装载的子树不在这里补读——
   * 图标是一个便宜的判断，为它把子树拉进来是拿延迟换准确，而准确本身只是启发式。
   * 判据落在 `composePromptText`（纯函数，可测），这里只负责取行。
   */
  blockPromptText: (blockId) => {
    const b = kb.get(blockId)
    if (!b) return ''
    const read = readBlockTree(kb, [blockId], {
      maxNodes: 1 + PROMPT_CHILD_LIMIT,
      maxChildren: PROMPT_CHILD_LIMIT,
      maxDepth: 1,
    }).value[0]
    if (!read) return ''
    return composePromptText(read.view.text, read.children.map((child) => child.view.text))
  },
  /**
   * **AI 整理**：模型产出的是一组 `AutomationStep`，审阅面显示的也是这组步骤。
   * 这里只做「取候选 → 问模型 → 本地收窄 → 交给审阅面」；执行与存规则都走既有口。
   */
  openAiRecipeSteps: (ids, recipeId) => {
    if (aiRecipeFor(recipeId)?.output === 'text') {
      app.openAiRecipeText(ids, recipeId)
      return
    }
    app.openAiStepProposals(
      [...ids],
      (steps, saveAsRule, approvedOverwrites) => {
        if (saveAsRule) app.saveAiStepsAsRule(steps, t('ui.ai.steps.ruleName'))
        else app.applyAiSteps(steps, approvedOverwrites)
      },
      recipeId,
    )
  },
  /**
   * **AI 文本配方**（如总结）：与步骤管道同一条「取内容 → 问模型」，
   * 产物是原文而不是步骤——审阅面看全文，人决定复制还是插入为子块。
   * 插入落在第一块下面（菜单进来时目标只有一块；多选时以第一块为锚）。
   */
  openAiRecipeText: (ids, recipeId) => {
    const anchor = (): DOMRect | null => mainEd.blockEl(ids[0] ?? '')?.getBoundingClientRect() ?? null
    const controller = new AbortController()
    const recipe = aiRecipeFor(recipeId)
    if (!recipe || recipe.output !== 'text') {
      app.toast(t('ui.ai.recipeMissing'), 'warn')
      return
    }
    const target = assistantDefaultTarget(prefs().ai, recipe.id)
    if (!target || !LIBRARY_BRIDGE?.aiChat) {
      app.toast(t('ui.ai.noConfig'), 'warn')
      return
    }
    const items = aiPromptItems(ids)
    if (items.length === 0) {
      app.toast(t('ui.ai.steps.noContent'), 'info')
      return
    }
    const sent = aiCap(items, recipe)
    const sentIds = sent.map((i) => i.id)
    // 结构化看「候选」开关；完整提示词看模板里有没有 {{candidates}}
    const wantsCandidates = recipe.raw
      ? rawVariablesIn(recipe.instruction).includes('candidates')
      : recipe.context.candidates
    const candidates = wantsCandidates
      ? { ...buildAiCandidates(sent), iconCatalog: ICON_CATALOG }
      : undefined
    const parentId = sent[0]!.id
    void (async () => {
      const rendered = renderRecipeOrToast(recipe, aiRecipeValues(sentIds, candidates, recipe))
      if (!rendered) return
      const pending = openAiTextPending({
        layers,
        anchor,
        count: sent.length,
        chars: rendered.system.length + rendered.user.length,
        contextLabel: aiRecipeLabel(recipe) + ' · ' + assistantTargetLabel(prefs().ai, target),
        onCancel: () => controller.abort(),
      })
      const r = await askNoteDraft(target, rendered.system, rendered.user, false, {
        signal: controller.signal,
        preview: text => pending.preview(text),
      })
      if (controller.signal.aborted) return
      if (!r || r.ok !== true || typeof r.text !== 'string') {
        const reason = typeof r?.reason === 'string' ? r.reason : 'bad-response'
        pending.fail(aiReasonText(reason), () => app.openAiRecipeText(ids, recipeId))
        return
      }
      const text = r.text.trim()
      if (text === '') {
        pending.fail(t('ui.ai.text.empty'), () => app.openAiRecipeText(ids, recipeId))
        return
      }
      pending.fill({
        text,
        onCopy: () => {
          const writing = navigator.clipboard?.writeText(text)
          if (!writing) {
            app.toast(t('ui.ai.text.copyFailed'), 'warn')
            return
          }
          void writing
            .then(() => app.toast(t('ui.toast.copied'), 'ok'))
            .catch(() => app.toast(t('ui.ai.text.copyFailed'), 'warn'))
        },
        onInsert: () => {
          insertAiTextAsChild(parentId, text)
        },
      })
    })()
  },
  openAiStepProposals: (ids, onApply, recipeId) => {
    if (recipeId === EXTRACT_TODOS_RECIPE_ID) return openTodos(ids)
    const anchor = (): DOMRect | null => mainEd.blockEl(ids[0] ?? '')?.getBoundingClientRect() ?? null
    const controller = new AbortController()
    const recipe = aiRecipeFor(recipeId)
    if (!recipe) {
      app.toast(t('ui.ai.recipeMissing'), 'warn')
      return
    }
    // 模型按**配方**解析：配方级覆盖 → 默认模型 → 第一条配置
    const target = assistantDefaultTarget(prefs().ai, recipe.id)
    if (!target || !LIBRARY_BRIDGE?.aiChat) {
      app.toast(t('ui.ai.noConfig'), 'warn')
      return
    }
    const items = aiPromptItems(ids)
    if (items.length === 0) {
      app.toast(t('ui.ai.steps.noContent'), 'info')
      return
    }
    const sent = aiCap(items, recipe)
    const sentIds = sent.map((i) => i.id)
    const candidates: AiStepCandidates = buildAiCandidates(sent)
    const aiCandidates: AiApplyCandidates = { ...candidates, iconCatalog: ICON_CATALOG }
    const chat = (system: string, user: string) => askNoteDraft(target, system, user, true, { signal: controller.signal })
    const ask = (): void => {
      void (async () => {
        const rendered = renderRecipeOrToast(recipe, aiRecipeValues(sentIds, aiCandidates, recipe))
        if (!rendered) return
        const pending = openAiStepsPending({
          layers,
          anchor,
          count: sent.length,
          chars: rendered.system.length + rendered.user.length,
          contextLabel: aiRecipeLabel(recipe) + ' · ' + assistantTargetLabel(prefs().ai, target),
          onCancel: () => controller.abort(),
        })
        const r = await chat(rendered.system, rendered.user)
        if (controller.signal.aborted) return
        if (!r || r.ok !== true || typeof r.text !== 'string') {
          const reason = typeof r?.reason === 'string' ? r.reason : 'bad-response'
          pending.fail(aiReasonText(reason), () => app.openAiStepProposals(ids, onApply, recipeId))
          return
        }
        await loadIconCatalog()
        if (controller.signal.aborted) return
        const proposal = parseApplySteps(r.text, sentIds, aiCandidates, recipe.allow)
        /**
         * 图标修复环：非法/缺失的图标名不判死，先按名字在本地图标目录里搜候选再问一次。
         * 这是旧「图标协议」唯一值得留下的东西——现在它是步骤管道里 set-icon 的修复，
         * 不是第二套输出合同。
         */
        if (proposal.iconMisses.length > 0) {
          const retryItems = proposal.iconMisses.map((m) => ({
            id: m.blockId,
            text: app.blockPromptText(m.blockId),
            candidates: searchIconNames(normalizeIconName(m.raw), 12),
          }))
          const retry = buildIconRetryPrompt(retryItems)
          const r2 = await chat(retry.system, retry.user)
          if (controller.signal.aborted) return
          const repaired = new Map<string, string>()
          if (r2?.ok === true && typeof r2.text === 'string') {
            for (const p of parseIconProposals(r2.text, retryItems.map((i) => i.id), ICON_CATALOG)) {
              if (p.candidate.icon !== null) repaired.set(p.blockId, p.candidate.icon)
            }
          }
          for (const [blockId, icon] of repaired) {
            proposal.steps.push({ cmd: 'core.block/set-icon', args: { blockId, icon } })
          }
          proposal.skipped += proposal.iconMisses.length - repaired.size
        }
        if (proposal.steps.length === 0) {
          pending.fail(t('ui.ai.steps.none'), () => app.openAiStepProposals(ids, onApply, recipeId))
          return
        }
        const rows: AiStepRow[] = proposal.steps.map((step) => {
          const view = stepCurrentView(step, aiStepDeps())
          return {
            step,
            text: app.blockPromptText(String(step.args.blockId ?? '')),
            label: DECL_BY_NAME.get(step.cmd)?.title ?? step.cmd,
            current: view.current,
            conflict: view.conflict,
          }
        })
        pending.fill({
          rows,
          drafts: proposal.drafts,
          skipped: proposal.skipped,
          candidates,
          onApply,
          onRetry: () => app.openAiStepProposals(ids, onApply, recipeId),
        })
      })()
    }
    ask()
  },
  applyAiSteps: (steps, approvedOverwrites = []) => {
    if (steps.length === 0) return false
    if (newlyConflictedSteps(steps, approvedOverwrites, aiStepDeps()).length > 0) {
      app.toast(t('ui.ai.steps.changedSinceReview'), 'warn')
      return false
    }
    const runnerKb: AutomationKb = {
      get: (id) => kb.get(id),
      matchesSpec: (spec, block, opts) => kb.matchesSpec(spec, block, opts),
      propDefs: () => kb.propDefs(),
      findTag: (name) => kb.findTag(name),
      resolveAlias: (name) => kb.resolveAlias(name),
      roots: () => kb.roots(),
      pathOf: (id) => kb.pathOf(id),
      tx: (fn) => runTx(fn),
    }
    try {
      const r = runAutomationSteps(runnerKb, '', steps, { lookup: kb })
      if (!r) return false
      for (const id of new Set(steps.map((s) => String(s.args.blockId ?? '')).filter((x) => x !== ''))) repaintBlock(id)
      app.toast(t('ui.ai.steps.applied', { n: String(r.stepsRun) }), 'ok')
      return true
    } catch (e) {
      app.toast(t('ui.ai.steps.failed', { message: e instanceof Error ? e.message : String(e) }), 'warn')
      return false
    }
  },
  saveAiStepsAsRule: (steps, name) => {
    if (steps.length === 0) return null
    const reusable = stepsAsReusableRule(steps)
    const def: AutomationDef = {
      enabled: true,
      triggers: ['manual'],
      branches: [{ steps: reusable }],
    }
    const block = mkAutomationBlock({ name: name.trim() === '' ? t('ui.ai.steps.ruleName') : name.trim(), def })
    // 规则是块：造出来必须落进树里（顶层身份块），否则「存成规则」只返回一个游离 id
    runTx((tx) => tx.insert(block, null, kb.roots().length))
    app.toast(t('ui.ai.steps.saved', { name: automationName(block) }), 'ok')
    return block.id
  },
  openBlockConfig: (blockId, opts) => panels.openBlockConfig(blockId, opts),
  openMathEditor: (id) => popovers.openMathEditor(id),
  openPropertiesDrawer: (blockId, focusPropId) => panels.openPropertiesDrawer(blockId, focusPropId),
  /** 页候选（输入即找页、`↵` 建页或打开）：查空与落点都在检索那一侧，门面只转一手 */
  openPagePicker: (mode) => openPagePicker(mode),
  /** 按名字落页（同名地址复用）：新建页候选的新建行与搜索面的「创建」同一条判据 */
  openOrCreatePage: (name, mode) => openOrCreatePage(name, mode),
  setBlockType: (blockId, typeId, lang) => applyBlockType(blockId, typeId, lang),
  setAssetWidth: (blockId, width) => setAssetWidth(blockId, width),
  setAssetAlign: (blockId, align) => setAssetAlign(blockId, align),
  showOcrPanel: (blockId) => showOcrPanel(blockId),
  ocrTextAction: (blockId) => {
    if (!copyOcrText(blockId)) showOcrPanel(blockId)
  },
  setCalloutVariant: (blockId, variant) => setCalloutVariant(blockId, variant),
  convertToQuote: (blockId, variant) => convertToQuote(blockId, variant),
  /** 复制一块到它自己后面；正文里沿用编辑器（落点结构判据），记录面走库级插入。 */
  duplicateBlock: (blockId) => {
    if (locate(ed.doc, blockId)) return ed.struct.duplicate(blockId)
    const loc = locate({ roots: ws.blocks }, blockId)
    if (!loc) return null
    const { block } = cloneSubtree(loc.block)
    pageDeps.run((tx) => tx.insert(block, loc.parent?.id ?? null, loc.index + 1))
    return block.id
  },
  // 导航历史（中心槽走到哪）；与 undo/redo 的撤销栈无关
  historyBack: () => historyGo('back'),
  historyForward: () => historyGo('forward'),

  // tab：一个 tab 一份保存的视图（Doc + 位置 + 自己的历史）
  openInNewTab: (id, feed) => openInNewTab(id, feed),
  // 系统面（派生/工具面）：目录守卫在这里，状态层不再验第二遍；落在当前页签（面是位置）
  openSurface: (ref, opts) => {
    const valid = validSurfaceRef(ref)
    if (!valid) return false
    // 设置面带页名：面没开着就记着、开着就当场切页（同步入口落「连接」）
    if (valid.kind === 'utility' && valid.face === 'settings' && opts?.section) {
      surface.requestSettingsSection(opts.section, opts.expandNotes === true, {
        keysQuery: opts.keysQuery,
        keysActionId: opts.keysActionId,
      })
    }
    const opened = openSurfacePlace(valid)
    // 窄窗的侧槽浮在中心面上。沿用临时宽屏让出刚打开的面，Esc 可回到原来的双槽布局。
    if (opened && window.innerWidth < DOCK_COMPACT_WIDTH && (axis.slotOpen('left') || axis.slotOpen('right'))) {
      axis.to('wide')
    }
    return opened
  },
  checkUpdates: () => {
    const bridge = LIBRARY_BRIDGE
    if (!bridge?.updatesCheck) return false
    void bridge.updatesCheck()
    return true
  },
  newTab: () => newTab(),
  closeTab: (id) => closeTab(id),
  splitWith: (side) => splitView?.splitWith(side) ?? false,
  splitPlace: (tabId, side) => splitView?.place(tabId, side) ?? false,
  closeSplitPane: () => splitView?.closeFocused() ?? false,
  onlySplitPane: () => splitView?.onlyFocused() ?? false,
  focusNextPane: () => splitView?.focusNext() ?? false,
  reopenClosedTab: (key) => tabBar.reopen(key),
  showClosedTabs: (anchor) => tabBar.showClosed(anchor && new DOMRect(anchor.left, anchor.top, anchor.width, anchor.height)),
  openQuickNote: () => {
    if (!LIBRARY_BRIDGE?.quickNoteOpen) {
      app.toast(t('note.desktopOnly'), 'info')
      return false
    }
    LIBRARY_BRIDGE.quickNoteOpen()
    return true
  },
  toggleVerticalTabs: () => tabBar.toggleVertical(),
  toggleTabRail: () => tabBar.toggleRail(),
  showLongLibrary: () => {
    openFullPanel('left', { kind: 'derived', card: 'longlib' })
    return true
  },
  closeOtherTabs: (id) => closeOtherTabs(id),
  closeAllTabs: () => closeAllTabs(),
  closeLeftTabs: (id) => closeLeftTabs(id),
  closeRightTabs: (id) => closeRightTabs(id),
  togglePinTab: (id) => togglePinTab(id),
  renameTab: (id, title) => renameTab(id, title),
  /**
   * 书卡／命令／出处 chip 共用的入口。mime 从资产索引现算（与书卡分派同一份判据）——
   * 不是书的块点「阅读」给一句实话，不打开一张空面。
   */
  openReader: (id, locator) => {
    const b = kb.get(id)
    const source = b ? assetSourceOf(b) : null
    const view = source ? sourceViewOf(source) : null
    const kind = source && view && assetViewUsable(view) ? readerKindOf(source, view.mime) : null
    if (!kind) {
      app.toast(t('ui.reader.noFile'), 'warn')
      return false
    }
    const opened = openReader(id, locator)
    /**
     * 自动宽屏只在「没有第二列」时发生；回跳（带 locator）从不改档位。
     * 用户显式要了右槽，阅读面不能把它挤掉；`goTo` 是「查一下」，不是换布局的时机。
     */
    if (opened && !locator && !axis.slotOpen('right')) app.axisTo('wide')
    return opened
  },
  /**
   * 在右槽打开**当前阅读面这本书**：做笔记的第二列。
   *
   * 不新增侧槽逻辑——解析当前书 → `openInDock('right')`（开槽/去重/闪都在那一条里；
   * wide 下由 `noteSlotChanged` 保留）。不在阅读面 ⇒ 什么也不做。
   */
  openReaderInDock: () => {
    const id = surface.showingReader()
    if (!id) return false
    app.openInDock(id, 'right')
    return true
  },
  /**
   * 摘录出处 chip 的唯一落点：读 `_cite` → 打开书 → 引擎 `goTo`（不写阅读进度）。
   * 书没了就只说一句实话；不静默消失（chip 本身已经画成灰色「原文已删除」）。
   */
  openCite: (id) => {
    const b = kb.get(id)
    const cite = b ? citeOf(b) : null
    if (!cite) return false
    if (!kb.get(cite.block)) {
      app.toast(t('ui.reader.deletedTip'), 'warn')
      return false
    }
    if (cite.locator.kind === 'video') return app.openPlayer(cite.block, cite.locator.at)
    return app.openReader(cite.block, cite.locator)
  },
  closeReader: () => closeReader(),
  openPlayer: (id, at) => playMedia(id, at),
  closePlayer: () => media.stage.close(),
  cancelReaderRegion: () => surface.cancelReaderRegion(),
  nextTab: () => nextTab(),
  prevTab: () => prevTab(),

  ...viewCommands({
    prefs: () => prefs(),
    applyChrome,
    axisSlotOpen: (side) => axis.slotOpen(side),
    setDockOpen: (side, open) => {
      setDockOpen(side, open)
      if (open) renderDocks()
    },
    // 槽头按钮的键盘入口：状态与落盘的家都是 `toggleFoldAll`，命令只按侧转发
    toggleDockFoldAll: (side) => toggleFoldAll(side),
    openDockGallery: (side) => {
      // 加到看不见的槽里等于没加：槽收着（含档位强制收起）时先把它露出来
      if (!axis.slotOpen(side))
        void registry.invoke(side === 'left' ? 'core.dock/toggle-left' : 'core.dock/toggle-right', {}, 'dock')
      menus.showWidgetGallery(side)
    },
    renderDebugState: () => chrome.renderDebugState(),
    scheduleDeviceSave,
    /*
     * 密度改的是**行高**：只重排窗口（`applyWindow`），不重装文档——
     * `reloadFromStore` 会按 store 重建 roots，把正在阅读的位置与选区一起丢掉。
     */
    refreshLayout: () => ed.applyWindow(),
    /**
     * 代码块折行变了：壳就地重读（读写两态、每份实例），再重测这一行的高度。
     * 不重挂 DOM —— 正在编辑的那台 CM6 与它的光标/撤销栈都不该被折行开关打断。
     */
    refreshCodeWrap: (blockId) => {
      refreshCodeBodies(blockId)
      remeasureBlockInLiveEditors(blockId)
    },
    scheduleBadge,
    // 语言切换必须整页重载：命令表在 import 时就取走了文案
    flushDevice: saveDeviceNow,
    reloadWindow: () => window.location.reload(),
    toast: (text, kind) => app.toast(text, kind),
  }),

  // 档位轴：进/退一档；状态住窗口，不写偏好
  axisStep: (dir) => axis.step(dir),
  axisTo: (mode) => axis.to(mode),

  ...devCommands({
    replaceWorkspace: (next) => swapWorkspace(next, true),
    prefs: () => prefs(),
    setVirtualize: (on, radius) => {
      mainEd.setVirtualize(on, radius)
    },
    scheduleBadge,
    toast: (text, kind) => app.toast(text, kind),
    probeComposing: () => {
      const before = registry.log.length
      const fake = {
        key: 'Enter',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault: () => {},
        stopPropagation: () => {},
        target: null,
        isComposing: true,
      } as unknown as KeyboardEvent
      ed.probe.isComposing = true
      ed.probe.compositionSeq.push('start')
      dispatchKey(fake, dispatchEnv) // 组合期：键位绑定自动不命中
      ed.probe.isComposing = false
      ed.probe.compositionSeq.push('end')
      return registry.log.length - before
    },
    compositionSeq: () => ed.probe.compositionSeq,
  }),

  /* ---- 浮层与提示（装配层专有）---- */
  /**
   * 全文检索（⌘K）：输入正文关键词，结果是**块**，右列是选中那块的真块预览。
   *
   * 宿主就是常驻搜索面本身（`compact` 形态）：同一份组件、同一台预览，不是第二套结果渲染。
   * 浮层只负责「快入口」的形状——可编辑但不常驻，要常驻就把词展开进 tab。
   *
   * `place` ＝ 挂载形态（与块打开同一套落点语言）：缺省＝浮层；`dock` ＝ 搜索卡
   * 住进右槽（槽家具，✕ 摘掉、画廊加回来）；`tab` ＝ 中心 tab。三种挂载是同一份
   * `SearchFace`，落点只回答「去哪」，词不随入口走（浮层的词只经「展开」带过去）。
   */
  openFind: () => find?.open() ?? false,
  openSearch: (place) => {
    if (!search) return
    // 第一次打开搜索时把索引排上（启动期不抢 CPU；用户按下 ⌘K 是最可靠的「现在可以建」信号）
    search.start()
    if (place === 'dock') {
      addUtility('right', 'search')
      return
    }
    if (place === 'tab' || place === 'tabWide') {
      app.openSurface({ kind: 'utility', id: 'search' })
      // 与块打开同一份判据：⌘⇧ 打开搜索面也顺手进宽屏（一次性，不写 prefs）
      const axis = place && openAxisOf(place)
      if (axis) app.axisTo(axis)
      return
    }
    const deps = searchFaceDeps()
    const built: { face: SearchFace | null; box: HTMLElement | null } = { face: null, box: null }
    let onFocusIn: ((e: FocusEvent) => void) | null = null
    layers.openPopover(
      (host) => {
        built.box = host
        host.classList.add('search-overlay')
        built.face = new SearchFace({
          ...deps,
          compact: true,
          // 选中即走：先关浮层（拆面、还焦点），再走装配层的打开路由（落点随修饰键）
          openBlock: (id, place) => {
            layers.closePopover()
            app.openBlock(id, place ?? 'center')
          },
          createPage: (name) => {
            layers.closePopover()
            deps.createPage(name)
          },
          // 展开：把词带进常驻 tab（先关浮层，否则两层各搜各的、还同屏遮着）
          expand: (term) => {
            layers.closePopover()
            surface.setPendingTerm(term)
            app.openSurface({ kind: 'utility', id: 'search' })
          },
        })
      },
      null,
      () => {
        if (onFocusIn) document.removeEventListener('focusin', onFocusIn, true)
        onFocusIn = null
        built.face?.dispose()
        built.face = null
        built.box = null
      },
      undefined,
      'below',
      // 搜索面是**宿主面**：预览里右键块、`#` 补全都是「在这一面里做事」，
      // 菜单要住在它上面、开菜单不拆它（拆了，命令的落点也跟着没了）。
      { hostsMenus: true },
    )
    /**
     * 渲染回调跑在 append 之前（游离树里建编辑器会量错尺寸/选区），
     * 所以挂载与聚焦要等浮层进文档之后。宽高由 `.search-overlay` 显式定死，
     * `placePopover` 在内容进树之前也已经量得准。
     */
    if (built.face !== null && built.box !== null) {
      built.face.mount(built.box)
      built.face.focusInput()
      const { box } = built
      /**
       * **焦点不许逃出浮层**：`layerOpen()` 只停命令派发，挡不住 Tab／点击把焦点
       * 交给覆盖层之外——那之后按键会落到底下的编辑器上（用户看不到，却在改正文）。
       *
       * ⚠️ 判据不是「在不在 `box` 内」：块菜单、`#` 标签选择器、属性抽屉、确认框这些
       * **派生覆盖层**挂在 `body`（`.layer` / `.selbar` / `.drawer` / `.confirm-backdrop`），
       * 焦点一进去就把搜索浮层关掉——用户只是点了个菜单、开了一下属性或确认了一句，
       * 整个搜索面却消失了。所以放行本浮层的派生覆盖层。
       */
      onFocusIn = (e) => {
        const target = e.target as Node | null
        if (!target) return
        if (box.contains(target)) return
        if (target instanceof Element && target.closest('.layer, .selbar, .drawer, .confirm-backdrop')) return
        layers.closePopover()
      }
      document.addEventListener('focusin', onFocusIn, true)
    }
  },
  toast: (text, kind = 'info') => {
    if (!quiet) layers.toast(text, kind)
  },
  promptDocConvert: (blockId) => {
    if (quiet) return
    layers.toast(t('ui.doc.convertHint'), 'info', {
      label: t('ui.doc.convertAction'),
      run: () => void registry.invoke('core.block/to-document', { blockId }, 'toast'),
    })
  },
  showMenu,
  openAutomationMenu,
  setAutomationPinned: (automationId, on) => {
    const p = prefs()
    const has = p.palettePins.includes(automationId)
    if (has === on) return false
    p.palettePins = on ? [...p.palettePins, automationId] : p.palettePins.filter((id) => id !== automationId)
    scheduleDeviceSave()
    return true
  },
  setAutomationSlashPinned: (automationId, on) => {
    const p = prefs()
    const has = p.slashPins.includes(automationId)
    if (has === on) return false
    p.slashPins = on ? [...p.slashPins, automationId] : p.slashPins.filter((id) => id !== automationId)
    scheduleDeviceSave()
    return true
  },
  showPopover: (render, anchor) => layers.openPopover(render, anchor),
  closeLayers: () => {
    triggerState.triggerCh = null
    layers.closeAll()
  },
  showPanel: (kind) => popovers.openDrawerFor(kind),
  /* —— 剪贴板五件住 `wiring/clipboard.ts`：多味载体与会话账的产地 —— */
  ...clipboard,
  pasteTag: (targetIds, payload) => {
    if (payload) {
      pasteTagPayload(payload, targetIds)
      return
    }
    void app.readFlavors().then(
      (flavors) => {
        const parsed = tagPayloadFromHtml(flavors.html)
        if (!parsed) {
          app.toast(t('err.tagPayloadMissing'), 'warn')
          return
        }
        pasteTagPayload(parsed, targetIds)
      },
      () => app.toast(t('err.tagPayloadMissing'), 'warn'),
    )
  },
  copyDiagnostics: () => {
    if (!LIBRARY_BRIDGE?.diagReport) {
      app.toast(t('err.diagUnavailable'), 'warn')
      return
    }
    void LIBRARY_BRIDGE.diagReport().then(
      (raw) => {
        const text = typeof raw === 'string' ? raw : ''
        if (!text) {
          app.toast(t('err.diagEmpty'), 'warn')
          return
        }
        app.copy(text, t('ui.toast.diagCopied'))
      },
      () => app.toast(t('err.diagFailed'), 'warn'),
    )
  },
  copyBlocks: (ids, opts) => {
    const roots = [...new Set(ids)]
    if (roots.length === 0) return
    void loadSubtreesForExport(roots)
      .then((loaded) => {
        if (loaded.length === 0) return
        // 显式 Markdown 档：只写 Markdown 大纲纯文本（目标是 Markdown 应用时用）
        if (opts?.markdown) {
          const mdOnly = markdownOutlineOfRoots(loaded, { find: (x) => kb.get(x) })
          if (mdOnly.trim() === '') {
            app.toast(t('err.exportEmpty'), 'warn')
            return
          }
          app.copy(mdOnly, t('ui.toast.markdownCopied'))
          return
        }
        const plain = plainOutlineOfRoots(loaded, { find: (x) => kb.get(x) })
        const refs = opts?.refs
        // 引用味不需要 Markdown 源（载荷自带块 id）；正文味的结构化往返靠它
        const md = refs ? '' : markdownOutlineOfRoots(loaded, { find: (x) => kb.get(x) })
        if (!refs && md.trim() === '') return
        /**
         * 三味：`text/plain` 是纯文本大纲（外部应用直接读的正文）；`text/html` 正文同源
         * 纯文本、尾部载荷注释给软内——引用味贴成引用，正文味的 Markdown 源贴成结构化块。
         * Markdown 源超限就不带（退回只有纯文本的 writeText，软内贴成逐行块，不猜）。
         * `refs.ids` 由调用方给（露面复制要落源 id）。
         */
        app.copyFlavors(
          refs
            ? { text: plain, html: buildCopyHtml(plain, { ids: [...refs.ids], ...(refs.move ? { move: true } : {}), ...(refs.anchor ? { anchor: refs.anchor } : {}) }), clip: { ...refs, ids: [...refs.ids] } }
            : md.length <= MD_PAYLOAD_MAX_CHARS
              ? { text: plain, html: buildCopyHtml(plain, { kind: 'blocks-md', md }) }
              : { text: plain },
          opts?.label === undefined ? t('ui.toast.blocksCopied') : opts.label,
        )
      })
      .catch((err: unknown) => {
        console.warn('[copy] markdown failed:', err instanceof Error ? err.message : String(err))
        app.toast(t('err.clipboardFailed'), 'warn')
      })
  },
  copyMarkdown: (id, format) => {
    void loadSubtreesForExport([id])
      .then(async ([root]) => {
        if (!root) {
          app.toast(t('err.exportNoPage'), 'warn')
          return
        }
        const logicalLibraryId = await currentLogicalLibraryId()
        const md = renderMarkdown(format, root, { find: (x) => kb.get(x), logicalLibraryId })
        if (md.trim() === '') {
          app.toast(t('err.exportEmpty'), 'warn')
          return
        }
        app.copy(md, t('ui.toast.markdownCopied'))
      })
      .catch((err: unknown) => {
        console.warn('[export] markdown failed:', err instanceof Error ? err.message : String(err))
        app.toast(t('err.exportFailed'), 'warn')
      })
  },

  /**
   * **复制一块/一组为图片**：装载补齐子树（工作集模式也完整）→ 读态投影 → 栅格化 →
   * 系统剪贴板。不进撤销、不改库；图片是点击那一刻的派生快照（折叠与筛选按调用时的快照呈现）。
   */
  copyImage: (ids, pres) => {
    const roots = [...new Set(ids)]
    if (roots.length === 0) return
    void loadSubtreesForExport(roots)
      .then(async (loaded) => {
        if (loaded.length === 0) {
          app.toast(t('err.exportEmpty'), 'warn')
          return
        }
        const surface = composeExportSurface(loaded, exportSurfaceDeps(loaded, pres))
        try {
          const { blob, missing } = await rasterizeExportSurface(surface.el)
          app.writeImage(
            blob,
            missing > 0
              ? t('ui.toast.imageCopiedMissing', { n: String(missing) })
              : t('ui.toast.imageCopied'),
          )
        } finally {
          surface.dispose()
        }
      })
      .catch((err: unknown) => {
        console.warn('[export] image failed:', err instanceof Error ? err.message : String(err))
        app.toast(err instanceof ExportImageTooLarge ? t('ui.export.imageTooLarge') : t('err.exportImageFailed'), 'warn')
      })
  },

  /**
   * 跨库 URL 的复制落点：逻辑 id 在主进程，异步取到才拼地址；
   * 没有库身份就给一句实话，不造一个打不开的地址。
   */
  copyBlockUrl: (blockIds) => {
    void currentLogicalLibraryId().then((logicalLibraryId) => {
      if (!logicalLibraryId) {
        app.toast(t('ui.toast.noLogicalLibrary'), 'warn')
        return
      }
      app.copy(
        blockIds.map((id) => buildBlockLink(logicalLibraryId, id)).join('\n'),
        t('ui.toast.blockUrlCopied'),
      )
    })
  },

  // 结构动作落在中心编辑器上：焦点可能在一面镜像的岛里，而露面块在正文里
  insertEmbed: (at, targetId, view) => mainEd.insert.insertEmbedAfter(at, targetId, view),
  /** 改一次露面选的视图（看法住在源块的命名视图上，这里只动指针） */
  setEmbedView: (blockId, view) => {
    owners.setBindingView({ kind: 'embed', blockId }, view)
    return true
  },
  expandAtomToEmbed: (atomId, view) => mainEd.insert.expandAtomToEmbed(atomId, view),
  removeEmbed: (blockId) => {
    const ok = mainEd.insert.removeEmbed(blockId)
    // 焦点原本在那一面镜像里：它的宿主已经被摘掉，活动编辑器退回中心
    if (ok && ed !== mainEd && !ed.container.isConnected) ed = mainEd
    return ok
  },

  /* ---- 自动化（命令块）：core runner 管事务与原子性；这里收尾记账／重画／提示 ---- */
  ...automationCommands({
    kb,
    tagActions: {
      prefs,
      changed: (tagId) => {
        scheduleDeviceSave()
        refreshTagActions(new Set([tagId]))
      },
    },
    // 装配层 runTx：op 进落盘队列、撤销记账（一次运行＝一步撤销）、按 changes 重画
    tx: (fn, opts) => runTx(fn, opts),
    // 批量共用一个撤销条目（每块仍是独立事务，失败互不牵连）
    runGroup: (fn) => app.runGroup(fn, 'other'),
    repaintBlocks: (ids) => {
      for (const id of ids) repaintBlock(id)
    },
    openBlock: (id) => app.zoomTo(id),
    toast: (text, kind) => app.toast(text, kind),
    proposeAiRecipe: (recipeId, targetIds) => app.openAiRecipeSteps(targetIds, recipeId),
    /**
     * 文本动作的输入包在**触发那一刻**定格：光标/选区/时钟 + store 修订号。
     * 活动编辑器是 `ed`（可能在挂载区/侧栏/露面岛里），不退回中心机。
     */
    snapshot: () => {
      const sel = ed.sel
      const revision = ed.store.revision
      const nowMs = Date.now()
      const documentMode = ed.presentation === 'document'
      // 块选区是另一套模式：没有「当前文字光标」，文本动作不能拿上一处旧光标硬插。
      // 焦点在代码岛/表格格等嵌套编辑岛里时同理：那不是这一块的正文槽，`ed.sel`
      // 可能还停在上一次主编辑器的位置——宁可不跑，也不把字插进标题。
      const focused = document.activeElement
      if (
        ed.bsel.hasBlockSelection() ||
        (focused instanceof Element && focused.closest('[data-edit-island]') !== null) ||
        !sel ||
        sel.aBlock !== sel.hBlock
      ) {
        return { caret: null, revision, nowMs, document: documentMode }
      }
      const block = ed.store.find(sel.aBlock)
      if (!block) return { caret: null, revision, nowMs, document: documentMode }
      const from = Math.min(sel.aOff, sel.hOff)
      const to = Math.max(sel.aOff, sel.hOff)
      return {
        caret: {
          blockId: sel.aBlock,
          from,
          to,
          selectionText: plainText(sliceRuns(block.content, from, to)),
        },
        revision,
        nowMs,
        document: documentMode,
      }
    },
    readClipboardText: () => app.readRawText(),
    annoQuote: (id) => mainEd.store.index.annos.get(id)?.anno.quote?.exact,
    // 运行完把焦点也交回编辑器：只写选区不聚焦，面板/菜单关掉后光标不画、打字进不去
    placeCaret: (blockId, offset) => ed.placeCaretAndFocus(blockId, offset),
  }),

  /**
   * **备份并重建本地库**（只读态下唯一的出路）。
   *
   * 顺序不能反：**先备份原始字节，再换内容**。反过来的话，正常可写态下
   * `swapWorkspace(..., true)` 会先把新种子写进盘里，备份拿到的就是种子 ——
   * 用户真正要抢救的那份字节已经没了，而且这次备份看起来还成功了。
   * 备份失败（配额满 / 隐私模式）⇒ **直接放弃**，不做「没有备份的覆盖」。
   *
   * 成功后要做三件收尾：告警收起、种子资产补齐（只读启动时跳过了这一步）、
   * 诊断面回到可写态（`forceReplaceNow` 翻的就是 `bootState.readOnly`）。
   */
  resetWorkspace: () => {
    void (async () => {
      const backupKey = await backupBeforeReplace('ui.toast.resetBackupFailed')
      if (backupKey === false) return
      // 只换内存：写入交给 forceReplaceNow（它才知道「这一次是整份替换」）
      let ruleId: string | undefined
      swapWorkspace(seedWorkspace((id) => { ruleId = id }), false)
      if (ruleId !== undefined) patchKeys('library', { ...prefs().libraryKeys, [taskRuleKeyId(ruleId)]: 'mod+enter' })
      const r = await forceReplaceNow()
      if (!r.ok) {
        app.toast(t('ui.toast.resetFailed', { message: errText(r.error) }), 'warn')
        return
      }
      bootState.notice = null
      chrome.showNotice(null)
      // 只读启动时跳过了种子资产；重建之后补上，否则演示库里的图全是 missing
      await ensureSeedAssets(assetStore)
      await loadAssetIndex()
      chrome.renderDebugState()
      app.toast(
        backupKey ? t('ui.toast.resetDone', { key: backupKey }) : t('ui.toast.resetDoneNoBackup'),
        backupKey ? 'ok' : 'warn',
      )
    })()
  },

  /**
   * **恢复空库**：清成「只有今天一行」，没有演示内容。
   *
   * 与 `resetWorkspace` 共用「先备份、失败就中止」这条前半段；差别在后半段：
   *   · 换的是 `blankWorkspace()`（今天 ＋ 一个空子块），不是演示种子；
   *   · **每库的视图状态一起回默认**（槽布局／日记栏／派生栏看法／折叠态）——
   *     它们跟着库走，而换库之后旧块 id 在新内容里不存在，留着只会指向空气。
   *   · 不补种子资产：空库里没有图可引用，补进来只是给下一次打开留一堆孤儿字节
   *     （代价登记：旧资产的**字节**没有删，只在库清空后变成不可达的孤儿；
   *      清理要走「导入／修复」那条入口，不在这个调试动作里顺手做）。
   */
  blankWorkspace: () => {
    void (async () => {
      const backupKey = await backupBeforeReplace('ui.toast.blankBackupFailed')
      if (backupKey === false) return
      // 换内容之前先把每库视图状态回默认：`swapWorkspace` 只清折叠态，槽与日记栏不会自己回去
      device.prefs.dock = normalizePrefs({}, { desktop: !!librarySettings }).dock
      device.prefs.journalMounts = []
      device.prefs.mountViews = {}
      let ruleId: string | undefined
      swapWorkspace(blankWorkspace((id) => { ruleId = id }), false)
      if (ruleId !== undefined) patchKeys('library', { ...prefs().libraryKeys, [taskRuleKeyId(ruleId)]: 'mod+enter' })
      const r = await forceReplaceNow()
      if (!r.ok) {
        app.toast(t('ui.toast.blankFailed', { message: errText(r.error) }), 'warn')
        return
      }
      bootState.notice = null
      chrome.showNotice(null)
      scheduleDeviceSave()
      chrome.renderDebugState()
      app.toast(
        backupKey ? t('ui.toast.blankDone', { key: backupKey }) : t('ui.toast.blankDoneNoBackup'),
        backupKey ? 'ok' : 'warn',
      )
    })()
  },
}

/**
 * 壳的「关于 相」菜单项只做**入口**：打开设置·关于，不再弹一整套原生面板。
 * 关于的内容（版本、来源、更新）只有一份；平台习惯的那一条只是走到它的近路。
 * 更新框的「查看更新说明」走同一条通道，并带上 `expandNotes`。
 */
LIBRARY_BRIDGE?.onOpenSettings?.((section, expandNotes) => {
  if (section === 'about') {
    app.openSurface({ kind: 'utility', id: 'settings' }, { section: 'about', expandNotes })
  }
})

/**
 * 显式重置的公共前半段：**先把在途写入落干净，再备份原始字节**。
 *
 * 顺序是判据的一部分：落盘有 250ms 防抖，队列里可能还有没发出去的编辑；
 * 不 flush 就备份，拿到的是一份「少了最后一句」的快照，而这次备份看起来还成功了。
 *
 * 返回 `false` ＝ 备份失败，调用方**必须中止**（不做没有备份的覆盖）；
 * `null` ＝ 这个后端没有备份能力（web 之外的宿主实现了它，不该静默当成成功）。
 */
async function backupBeforeReplace(failMsg: MsgId): Promise<string | null | false> {
  try {
    // ⚠️ 同关窗握手：`saveNow()` 后 `store.settle()` 抓的是旧队列，刚启动的批次还没进门
    // 就去备份，拿到的快照会少最后一笔还自称成功。等收尾保存入口的在途循环。
    if (!(await flushForClose())) return false
    if (kernelClient) {
      const r = await kernelClient.backupLibrary('before-reset')
      if (r?.status === 'ok' && typeof r.path === 'string') return r.path
      throw new Error(typeof r?.error === 'string' ? r.error : 'library backup failed')
    }
    return await (store as WorkspaceStore).backup()
  } catch (e) {
    app.toast(t(failMsg, { message: errText(e) }), 'warn')
    return false
  }
}

/* ------------------------------------------------------ 行头：别名 / 字段 */

/**
 * 行头的两个入口（`block-dom` 只写 `data-alias-action`，这里用事件委托打开）。
 *
 * ⚠️ 不把「打开浮层」写进 `view/`：渲染层不认识 app，也不该向上调用；
 *    委托在装配层，`view/` 只负责把动作标出来。
 * ⚠️ 写操作走 `writeProps`：它自带「重画这一行」——别名头就在这一行的 DOM 里。
 */
/**
 * @param anchor 可以是**那颗按钮**（浮层跟着它走），也可以是一个矩形（没有稳定元素时，
 *   例如命令面按光标位置打开）。两者都收，是因为调用者确实有这两种情形。
 */
/* ------------------------------------------------------------ 编辑器装配 */

// ⚠️ 首屏就要把**当前页的 marks/atoms** 一起装进编辑器：少了它们，已存的行内原子
// 会被当成「未知原子」渲染成 dangling（持久化后重开最明显）。
ed = new BlockEditor({
  container: editorEl,
  // 编辑区事件监听面 = #scroll：只监听 editorEl 的话，它下方那段文档尾不触发
  blankArea: chrome.blankAreaEl,
  // 共享 store：块是活引用；marks/atoms/undo 也是共享的
  store: blocks,
  /**
   * 折叠态是**设备**那份（`qua.device`）：换机器就是另一份，换库时由 `replaceWorkspace` 清空。
   * 中心是**聚焦面**：装载只剩一个根时，它自己的折叠在这一屏不生效（聚焦即展开）。
   */
  doc: { roots: bootRoots, folded: device.folded, bodyFolded: device.bodyFolded },
  shells: bootShells,
  focusSurface: true,
  isJournalFeed: () => mainEd ? isFeedView() : bootIsFeed,
  showDocInfo: () => prefs().docShowInfo,
  /**
   * 写入事务入口。source 由**编辑器自己**注入（见 `Run`）；`mainEd` 只是兜底
   * （编辑器外的直写，比如迁移期）。
   */
  write: editorRun(run, () => mainEd),
})
mainEd = ed
crumbsReady = true
find = setupFind({
  layers,
  getEditor: () => ed,
  getFallbackEditor: () => mainEd,
  propsLineMode: (blockId) => propsLineModeOf(blockId).effective,
  refLabel: (targetId) => refLabelOf(targetId),
  ocrTextOf: (hash) => ocrTextCache.get(hash),
  loadOcrTexts: async (hashes) => {
    ocrTextCache.merge(await ocrStore.texts(hashes), hashes)
  },
  ensureOcrTexts: (hashes) => {
    if (!ocrManager) return
    for (const hash of hashes) ocrManager.ensure(hash)
  },
  ocrPending: (hashes) =>
    hashes.some((hash) => ocrTestPending.has(hash) || ocrManager?.isPending(hash) === true),
  subscribeOcr: (fn) => {
    const offCache = ocrTextCache.subscribe(() => fn())
    ocrActivity.add(fn)
    return () => {
      offCache()
      ocrActivity.delete(fn)
    }
  },
})
// 启动首屏也可能已经是一篇文章；邀请一次（非阻塞，点了才写）
docModeOffer.maybeOffer()
/**
 * **启动时首窗之后还没读完的 Doc**：首帧已经画完才把它们续上。
 *
 * 启动路径与导航共用同一套窗口（`app/boot/doc-windows.ts`）：active 恰好是一篇
 * 巨大页时，首窗落地即可交互，余下的在后台长出来——启动不再停在「读完整篇」上。
 */
if (worksetBoot && worksetBoot.pending.length > 0 && libraryClient && workset) {
  const bootPending = worksetBoot.pending
  void (async () => {
    if (await finishDocWindows(libraryClient, workset, bootPending)) repaintAfterGrow()
  })()
}
/**
 * **这一屏的筛选**（顶栏那颗漏斗）：同一份判定/面板，喂给**大纲的行遍历**。
 * 装在主编辑器上，只此一家——里层编辑器（查询结果／挂载区／镜像）不吃这一层。
 */
outlineFilter = setupOutlineFilter({
  chrome: () => chrome,
  kb,
  layers,
  activeId: () => splitView?.focusedBlock() ?? ws.activeId,
  editor: () => splitView?.focusedEditor() ?? mainEd,
  main: { editor: () => mainEd, activeId: () => ws.activeId },
  repaint: (key) => {
    if (key === ws.activeId) mainEd.renderAll()
    splitView?.repaint(key)
  },
  nonEditorShown: () => (splitView?.focusedEditor() ?? null) === null && !editorFaceActive(listTabs()),
  revision: () => blocks.revision,
  loadEpoch: () => blocks.loadedCount,
  openConditionEditor: (anchor, current, apply, onClose) => {
    viewMenus.openSpecPopover({
      owner: { kind: 'block', blockId: splitView?.focusedBlock() ?? ws.activeId },
      anchor: () => (anchor.isConnected ? anchor.getBoundingClientRect() : null),
      spec: () => ({ where: current ?? { all: [] } }),
      showOptions: false,
      onApply: (spec) => {
        apply(spec.where)
        layers.closePopover()
      },
      onClose,
    })
  },
  savedFilters: () => prefs().filterPresets,
  saveFilter: (name, where) => {
    const preset = { id: crypto.randomUUID(), name, where: canonicalNode(where) }
    prefs().filterPresets = [...prefs().filterPresets, preset]
    scheduleDeviceSave()
  },
  deleteFilter: (id) => {
    prefs().filterPresets = prefs().filterPresets.filter((p) => p.id !== id)
    scheduleDeviceSave()
  },
  filterChanged: () => fillFeed(),
})
outlineFilter.install()
/**
 * 焦点在正文 → 活动编辑器＝正文；焦点在里层编辑岛时由那一层自己切
 * （挂载区的 `onFocus`／右槽窗口的 `onFocus`）。
 *
 * ⚠️ **`focusin` 会冒泡，所以这里必须让位**：挂载区／露面体的 DOM 都**嵌在 `#editor` 里**，
 *    里层的 `focusin` 先跑（把 `ed` 切成挂载区），冒泡到这儿再无条件改回正文 ⇒
 *    里层那一次等于没发生，`ed` 永远停在正文。
 *
 *    后果只在**命令层**上现身：打字走事件层（各编辑器自己把 `input` 绑在自己的 container 上），
 *    所以在挂载区里打字一直是对的；而 ↵／⌘A／Tab 这些走 `app.ed` 的键位会被**正文**接走。
 *    实测（`checks/probe-mount-enter.mjs`）：在「提及」里按 ↵ ⇒ 新块建在**命中块的后面**
 *    （兄弟，不是子块）⇒ 它不满足这一栏的查询条件 ⇒ **用户在原地看不见自己刚建的东西**，
 *    而光标被甩到正文。点上 ⌘A 也能看出活动编辑器仍是正文。
 */
editorEl.addEventListener('focusin', () => {
  if (!mainEd.ownFocus()) return
  ed = mainEd
  inputSession.start(mainEd)
})

/**
 * **结构动作之后的可见性兜底**（`ViewEvents.focusSource` 的唯一实现，所有编辑器共用）：
 * 光标落在了发起视图看不见的块上 ⇒ 送到能被看见的地方。
 *
 * 判据是**按块**的，不按表面分叉：主编辑器里看得见 ⇒ 焦点回源位置（不走
 * `core.block/focus-block`——那会 zoom，把用户从当前屏带走）；看不见但块还活着 ⇒
 * 走同一条打开路由把真实位置开到中心，再把光标放过去。块已经没了（删掉）⇒ 不做任何事。
 *
 * ⚠️ 重入护栏：打开路由自己也会装载编辑器，装载路径上可能再触发一次兜底——
 * 放开就是无限循环。护栏只拦「这一层」的重入，不拦正常的一次跳转。
 */
/**
 * 同级选择器的中心落点：**当前中心已装这块时，就地定位**（不重置视图／滚动），
 * 否则交回既有 `app.openBlock` 打开路由。判据只问「是不是当前 doc 的已装树里的块」，
 * 不碰视图状态；新增装载根（如右栏／tab）不会把用户从当前中心强拉走。
 */
function locateMainBlock(blockId: string): boolean {
  if (!crumbsReady) return false
  const roots = mainEd.doc.roots
  if (roots.length === 0) return false
  const path = kb.pathOf(blockId)
  if (!path.some((b) => roots.some((r) => r.id === b.id))) return false
  mainEd.landInContext(blockId)
  if (!mainEd.blockEl(blockId)) mainEd.reveal(blockId)
  if (!mainEd.blockEl(blockId)) return false
  const prev = mainEd.sel?.aBlock
  if (prev && prev !== blockId) mainEd.commitEdit(prev)
  mainEd.focusSelf()
  mainEd.focusAt(blockId, 0)
  return true
}

function goToCrumbSibling(blockId: string, action: OpenAction): void {
  if (action === 'center' && locateMainBlock(blockId)) return
  app.openBlock(blockId, action, action === 'center' ? { restore: 'saved' } : undefined)
}

let seekingSource = false
function focusSourceInMain(blockId: string): void {
  if (seekingSource) return
  seekingSource = true
  try {
    if (flatten(mainEd.doc).some((b) => b.id === blockId) && mainEd.blockEl(blockId)) {
      // 换块聚焦是一次编辑边界（先交上一块再落光标），与诊断口的 focusBlock 同一条纪律
      const prev = mainEd.sel?.aBlock
      if (prev && prev !== blockId) mainEd.commitEdit(prev)
      mainEd.focusSelf()
      mainEd.focusAt(blockId, 0)
      mainEd.blockEl(blockId)?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (!blocks.find(blockId)) return
    app.openBlock(blockId, 'center')
    mainEd.focusAt(blockId, 0)
  } finally {
    seekingSource = false
  }
}

let panels: ReturnType<typeof setupPanels>

/** 投影的行内引用元信息：目标有没有字段（表格／大纲表格／卡片／日历／导图共用）。 */
const projectionRefMeta = createProjectionRefMeta(blocks)

/**
 * tab 标题的刷新是**去抖**的：正文每敲一个字都会 `change`，而 tab 条重建会
 * 把 hover/焦点从上面摘掉。只有标题真的变了才值得重画，60ms 的延迟用户看不出来。
 */
let tabsTimer: number | null = null
let cancelTabsWait = (): void => {}
function scheduleTabs(): void {
  if (tabsTimer !== null) window.clearTimeout(tabsTimer)
  tabsTimer = window.setTimeout(() => {
    tabsTimer = null
    cancelTabsWait()
    cancelTabsWait = whenRowsStill(refreshTabs)
  }, 60)
}

/**
 * **派生面重画的唯一去抖入口**（侧槽卡＋中心面）：正文每敲一个字都会来一发，
 * 而槽里的卡（回收站、快捷标题、窗口卡路径）只有「名字/成员变了」才需要重画。
 * 每次通知都整叠重排两个槽，在长文档上是每键十几毫秒的主要来源——60ms 与
 * 属性面板、tab 标题同档，用户看不出来。
 *
 * 触发源只有两个，都只许调这一口：
 *  · 正文编辑器的 `change`（含 `load`——装载没写模型、store 不宣布，只能靠这条）；
 *  · `store.apply` 的订阅（唯一宣布者：purge、同步 pull、恢复、窗口编辑器里的写
 *    都在这里汇合，写方不需要记得自己重画派生面——曾经就是因为 purge 的写出口
 *    绕开了订阅、只靠调用点补画，部分装载下完成晚于调用，列表停在清空前）。
 */
let derivedTimer: number | null = null
let cancelDerivedWait = (): void => {}
function scheduleDerivedSurfaces(): void {
  if (derivedTimer !== null) window.clearTimeout(derivedTimer)
  derivedTimer = window.setTimeout(() => {
    derivedTimer = null
    cancelDerivedWait()
    cancelDerivedWait = whenRowsStill(() => {
      renderDocks()
      surface.refreshIfShown()
      syncCrumbs()
    })
  }, 60)
}

/**
 * 索引重建后的当前视图刷新：清角标/查询缓存并让开着的视图按新索引重取。
 * 不等下一次偶然的 store 变化，也不重建内容模型。
 */
function refreshAfterIndexRebuild(): void {
  blocks.discardIndex()
  blocks.resetDerivedLoads()
  refreshRefBadges()
  panels?.renderMounts()
  refreshLiveQueryViews()
  renderDocks()
  surface.refreshSearchIfShown()
  scheduleDerivedSurfaces()
}
blocks.subscribe(() => {
  scheduleDerivedSurfaces()
  // 别名改动（加／改名／拖到首位）走 store 写路径，不过编辑器的 change；
  // tab 标题是 blockLabel 的派生投影，由同一宣布者这里补一次去抖刷新。
  scheduleTabs()
})
blocks.subscribe((_source, ids, _structural, relations) => {
  if (ids?.length) refreshTagActions(affectedActionTags(prefs().tagPins, ids))
  const targets = relations?.labelTargets
  const sources = relations?.labelSources
  if ((!targets || targets.length === 0) && (!sources || sources.length === 0)) return
  const changed = new Set<string>([...(targets ?? []), ...(sources ?? [])])
  // 显示名已变：路径/目录/页签等派生位置同步跟上（不等去抖，也不触发整库扫）
  syncCrumbs()
  relabelDocks(changed)
  const tabs = listTabs()
  if (tabs.some((tab) => tab.blockId !== null && changed.has(tab.blockId))) refreshTabs()
})

ed.events = viewEvents(
  () => mainEd,
  (kind) => {
    const t0 = performance.now()
    syncSections()
    scheduleSave()
    // 正文自己翻了折叠（或换页/切 tab 换了 Doc）：把差量推给共享 bridge 的订阅者
    if (kind !== 'text') foldSync.notifyFromMain()
    const t1 = performance.now()
    scheduleDerivedSurfaces() // 块数/名字变了要更新（去抖：不在每键的通知里整叠重排；写的 apply 另有订阅同口）
    const t2 = performance.now()
    scheduleTabs()
    scheduleBadge()
    syncCrumbs()
    /**
     * **结构变化要重排段与视图宿主**。
     *
     * 撤销/重做改的是模型（例如「上一步正在切视图」），而「这一屏长什么样」是**派生**的：
     * 只有重新排一次段，视图宿主才会跟着长出来或摘掉。少这一句的表现是
     * 「⌘Z 之后模型已经回到表格，屏幕还停在大纲」，不报错。
     */
    if (kind === 'struct') panels?.renderMounts()
    // 内容改到「像一篇文章」时给一次邀请（同一块同一会话只一次；写/粘/拆都会走到这里）
    docModeOffer.scheduleOffer()
    // 诊断计数器（探针读；产品逻辑不读）：回答「每键的通知回调里侧槽占多少」
    mainEd.perfProbe.changeCalls++
    mainEd.perfProbe.changeMs += performance.now() - t0
    mainEd.perfProbe.docksMs += t2 - t1
  },
  'editor',
  // 正文这一台把查询结果画在自己行下；里层编辑器（`wireViewEditor`）默认不挂
  true,
)
// 选区变化同时驱动第二行左侧的光标路径；沿用同一事件表，不另起第二套监听
{
  const baseSelChange = ed.events.selChange
  ed.events.selChange = () => {
    baseSelChange?.()
    syncCrumbs()
  }
}
// `outlineFilter.install()` 早于这次 events 赋值；回调必须在最终那份事件表上接
mainEd.events.clearFilter = () => outlineFilter?.clear()
// 启动时的第一张 tab ＝ 已经装载好的这一屏；tab 条从这里开始画
initTabs(bootIsFeed)
/**
 * **⌥-click 被备注的文本 ⇒ 就地浮窗**（⌥＝「这一处的东西展开一层」，不换中心）。
 * 边由 annoId 反查备注块；写作面与创建同一条——浮窗，
 * 「在侧栏打开」是浮窗上的显式跳板，不是这里的默认落点。
 */
/**
 * **撤销/重做产出的 op** 并进待落盘队列。
 *
 * 撤销现在与一次普通编辑走同一条路（`diff` → op → 增量写盘），
 * 所以它需要的只是「把 op 交出来」，不再需要「整库重写」那条旁路。
 */
ed.events.undoOps = (ops) => {
  addOps(ops)
  scheduleSave()
}



/**
 * **`throughRefs` 汇总的定向补装**：只按关系表找正文透传门（inline 引用），
 * 装门本身与它们的直接子级；不拉整栏反链、不拉属性/嵌入引用，也不为所有来源预装子树。
 * 关系表未 ready 时不登记齐——继续画「—」，不把半截域当真值。
 */
const throughRefsInflight = new Map<string, Promise<void>>()
const throughRefsFailedGen = new Map<string, number>()
function kickThroughRefsLoaded(hostId: string, hostOverride?: Block): Promise<void> {
  if (blocks.throughRefsSettled(hostId)) return Promise.resolve()
  const existing = throughRefsInflight.get(hostId)
  if (existing) return existing
  if (throughRefsFailedGen.get(hostId) === blocks.loadRevision) return Promise.resolve()
  const host = hostOverride ?? blocks.find(hostId) ?? (() => {
    const shell = mainEd?.shellCols?.find((c) => journalId(c.date) === hostId)
    return shell ? mkJournalBlock(shell.date) : undefined
  })()
  if (!host || !workset || !libraryClient) return Promise.resolve()
  const run = (async (): Promise<void> => {
    const rel = await libraryClient.relations([host.id])
    if (rel.status !== 'ok' || !rel.value.ready) return
    const sourceIds = [
      ...new Set(
        rel.value.rows
          .filter((e) => e.kind === 'inline' && e.to_id === host.id && e.from_id !== host.id)
          .map((e) => e.from_id),
      ),
    ]
    const needBlocks = sourceIds.filter((id) => !blocks.isLoaded(id))
    for (let start = 0; start < needBlocks.length; start += 400) {
      const chunk = needBlocks.slice(start, start + 400)
      const rows = await libraryClient.tree(chunk, false)
      if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
      workset.loadBlocks(rows.value, true)
      workset.markChildrenUnknown(chunk)
    }
    const gates = sourceIds.filter((id) => {
      const block = blocks.find(id)
      return block !== undefined && passThroughRefTarget(block) === host.id
    })
    const needKids = gates.filter((id) => !blocks.childrenKnown(id))
    for (let start = 0; start < needKids.length; start += 400) {
      const chunk = needKids.slice(start, start + 400)
      const rows = await libraryClient.tree(chunk, true)
      if (rows.status !== 'ok') throw new Error(`library/tree: ${rows.status === 'error' ? rows.error : rows.status}`)
      workset.loadBlocks(rows.value, true)
      workset.markChildrenKnown(chunk)
      const roots = new Set(chunk)
      workset.markChildrenUnknown(blockRowIds(rows.value).filter((id) => !roots.has(id)))
    }
    if (blocks.partial) blocks.markThroughRefsSettled(hostId)
    throughRefsFailedGen.delete(hostId)
  })().catch((e) => {
    throughRefsFailedGen.set(hostId, blocks.loadRevision)
    throw e
  }).finally(() => {
    throughRefsInflight.delete(hostId)
  })
  throughRefsInflight.set(hostId, run)
  return run
}
blocks.setThroughRefsLoader((hostId) => {
  void kickThroughRefsLoaded(hostId).catch(() => {})
})

let diag: ReturnType<typeof setupDiagnostics>
const {
  renderMounts,
  refreshMountSummaries,
  retainMounts,
  createWindowMountArea,
  renderDrawer,
  scheduleDrawer,
  pickRefValue,
  pickChoiceValue,
  pickTagValue,
  tagLabel,
  openPropertiesDrawer,
  isDrawerOriginPress,
  openBlockConfig,
  openPosterSource,
  mountBlockView,
  mountEmbedView,
  viewShown,
  propDeps,
  createRefPeekArea,
  activateRefsFor,
  recordRecentColor,
} = setupPanels({
  syncChildCards: () => library.syncSections(),
  blocks,
  kb,
  app,
  mountViewOptions: viewMenus.mountViewOptions,
  // 汇总来源段的「条件」与查询块/切片共用同一台条件树组件
  openSpecPopover: viewMenus.openSpecPopover,
  viewMenuModel: viewMenus.viewMenuModel,
  layers,
  owners,
  loadCandidateWindow,
  queryEvaluated: kernelClient !== null && workset !== null,
  createDerivedStream: (host, source, lens, refKind) =>
    createDerivedRowStream(
      {
        client: libraryClient,
        workset,
        store: blocks,
        kb,
        queryPage: derivedQueryPage,
        kernel: kernelClient !== null,
        countFallback: (h, src, l, kind) => countDerivedByScan(libraryClient, kb.roots(), h, src, l, kind),
      },
      host,
      source,
      { lens, refKind },
    ),
  choiceUsageIds: (id) => choiceUsageIds(kb, id),
  prepareChoiceUsage: (id) => prepareChoiceUsage(libraryDependents, kb, id),
  journalMounts: () => prefs().journalMounts,
  libraryId: () => desktopLibraryId || 'local',
  folds: foldSync,
  prefs,
  scheduleDeviceSave: () => scheduleDeviceSave(),
  shortId,
  activeBlock,
  run,
  syncSections,
  scheduleSave,
  scheduleBadge,
  refClick: popovers.handleRefClick,
  // 表格标题列画的是**块的样子**：投影与正文同一条路（run/marks/引用/图片）
  project: (b, into) => {
    fillBlockText(into, b, (id) => blocks.find(id), assetViewOf, markAssetMissing, projectionRefMeta)
  },
  /**
   * 卡片读态的**图片身体**：与正文同一条画法（`drawAssetBody`），但不给宽度把手——
   * 读态不写 `_w`；点图仍是同一条手势（lightbox）。
   */
  assetBody: (b, into) =>
    drawAssetBody(b, into, {
      onOpen: (anchor) => {
        const source = assetSourceOf(b)
        const view = source ? sourceViewOf(source) : null
        if (!view || !assetViewUsable(view) || !isImageMime(view.mime)) return
        const dims = view.w && view.h ? `${view.w}×${view.h}` : ''
        const size = view.size !== undefined ? formatBytesOf(view.size) : ''
        popovers.openLightbox({ url: view.url, subtitle: [dims, size].filter((x) => x !== '').join(' · ') }, anchor)
      },
      onOpenBook: (id) => openReader(id),
      bookProgress: (id) => readingFractionOf(prefs().readingProgress[id]),
      onOpenMedia: (id) => app.openPlayer(id),
      onSetCover: (id, trigger) => app.openMediaCoverPicker(id, trigger),
      canPlayMedia: () => media.canPlay(),
      remoteCover: (id, url) => media.coverOf(id, url),
      onOpenExternal: (url) => void app.openExternal(url),
      onRetry: (id) => app.retryExternalBlock(id),
      onRelink: (id) => void app.relinkExternalBlock(id),
      onReimport: (id) => void app.reimportExternalBlock(id),
      onRelocateRoot: (id) => void app.relocateRootForBlock(id),
      onCopyIntoLibrary: (id) => void app.copyAssetIntoLibrary(id),
      onReferenceLocally: (id) => void app.referenceAssetLocally(id),
      onOpenFile: (id) => void app.openAssetFile(id),
      onExportFile: (id) => void app.exportAssetFile(id),
    }),
  atomClick: (atom, el, mods) => popovers.handleAtomClick(atom, el, mods, 'table'),
  // 挂载区/查询结果接的是**同一份**事件表（差别只在「装载谁」）
  wireEditor: (editor, change, via, inlineViewBodies, owner) =>
    wireViewEditor(editor, change, via, inlineViewBodies, owner),
  // 面级身体的编辑器无关挂载（卡片读态与岛共用实例；语言菜单按面绑 via）
  rowBodyMounts,
  sqlPort,
  widgetPort,
  // 读态卡的块下属性行：与编辑器同一份渲染器（密度/「怎么排」/白名单一份）
  propsLine: viewPropsLine,
  getWs: () => ws,
  getEd: () => ed,
  setEd: (next) => {
    ed = next
  },
  getMainEd: () => mainEd,
  getRegistry: () => registry,
  writeBlock: writeProps,
  repaintBlock,
  getChrome: () => chrome,
  openBlock: (blockId, place) => app.openBlock(blockId, place),
})
panels = {
  renderMounts,
  refreshMountSummaries,
  retainMounts,
  createWindowMountArea,
  renderDrawer,
  scheduleDrawer,
  pickRefValue,
  pickChoiceValue,
  pickTagValue,
  tagLabel,
  openPropertiesDrawer,
  isDrawerOriginPress,
  openBlockConfig,
  openPosterSource,
  mountBlockView,
  mountEmbedView,
  viewShown,
  propDeps,
  createRefPeekArea,
  activateRefsFor,
  recordRecentColor,
}
/**
 * **首帧要在事件表与画法都就位之后重画一次**。
 *
 * 编辑器在构造时就画了第一帧（`doc: bootRoots`），而 `events` 与 `panels` 都是
 * 构造之后才赋上去的：露面体、查询内联体这些**由装配层提供的画法**
 * 在那一帧里是缺的。缺了不会报错，只会画成「坏了」——而且**不会自己好**，
 * 因为重画要等下一次模型变化。
 *
 * 为什么放在 `panels` 之后：`viewBody` 要拿 `panels.mountBlockView`；早于它，
 * 这一行只能先记一笔「欠一次重画」，那就是同一件事的第二个补丁。
 * `renderAll` 会重建 `.sec` 空槽，所以紧接一次 `renderMounts()` 把挂载区重新挂回去
 * （实例仍在 `mountInstances` 里，不重建编辑器，撤销栈与选区都不丢）。
 */
ed.renderAll()
renderMounts()

/**
 * 行内实例的字段卡：只读写**记录块**的 props。
 *
 * `pickRefValue` 来自面板装配（候选集合与属性区共用一份）；
 * 值的写入走同两条属性命令，随后由 `writeProps` 重画行与属性区。
 */
objFieldDeps = {
  rows: (recordId) => kb.fieldsOf(recordId),
  setValue: (recordId, propId, value) =>
    void registry.invoke('core.props/set-value', { blockId: recordId, propId, value }, 'popover'),
  clearValue: (recordId, propId) =>
    void registry.invoke('core.props/clear-value', { blockId: recordId, propId }, 'popover'),
  pickRef: pickRefValue,
  pickChoice: pickChoiceValue,
  openDirMenu: (o) => openDirMenu(layers, o),
  pickAsset: (onPick, opts) => app.pickAssetValue(onPick, opts),
  ingestAssetFiles: (files, onPick) => app.ingestAssetFiles(files, onPick),
  toast: (text, kind) => app.toast(text, kind),
  refLabel: (targetId) => {
    const b = kb.get(targetId)
    return b ? blockName(b) : t('ui.props.refMissing', { id: shortId(targetId) })
  },
  tagName: (id) => {
    const b = kb.get(id)
    return b ? blockName(b) : id.slice(-6)
  },
}

document.addEventListener('mousedown', (e) => {
  const target = e.target as Node
  if (!layers.popoverOpen()) return
  // 非模态浮层（页内查找条）不是任务弹窗：点进正文是继续查找/编辑，不把它关掉
  if (layers.popoverPassThrough()) return
  // 气泡自己的控件（别名编辑器、引用详情里的按钮）不算「点到外面」——
  // 否则 mousedown 就把宿主节点摘掉，后续 click 根本落不到按钮上。
  //
  // 「在不在里面」按**按下那一刻的路径**判，不按 target 现查：
  // 编辑器自己的 mousedown 会当场重排 DOM（折叠三角、导轨——按下即重画整屏），
  // 正被按的那一行在事件还在冒泡时就已经换成了新 DOM。此刻 target 是**游离节点**，
  // 对它判 contains 恒为 false ⇒「按在浮层里」被误判成「点到了外面」，浮层当场关闭。
  // composedPath 在派发那一刻就定死，不随中途换 DOM 变。
  for (const node of e.composedPath()) {
    if (node instanceof Node && layers.popoverContains(node)) return
  }
  if ((target as HTMLElement).closest?.('.atom')) return
  // 按在触发元素上不算「点到外面」：同触发器再点一次＝toggle，判据在 `openPopover`
  if (layers.popoverTriggerContains(target)) return
  // 从浮层里打开的引用选择器（`.layer`）不算「点到外面」：选完还要回浮层继续改
  if ((target as HTMLElement).closest?.('.layer')) return
  layers.closePopover()
})

/**
 * 抽屉的外点关闭：**点到抽屉外面任意一处都关**（含正文）。
 *
 * 抽屉是瞬态任务面（显式点出、看完即走），没有自己的常驻工作区——要把一块
 * 盯着看，家在侧槽窗口，那张面不自动关。旧口径豁免正文（「还在同一件事里」）
 * 等于让一张瞬态面兼任常驻面：抽屉钉住右半屏，正文又是屏幕上最大的一块
 * 「外面」，点它不动，用户只剩 ✕／Esc／找原入口三条收法。
 *
 * 一次按下至多收最上面一层，与 Esc 同一栈序（菜单＞确认框＞压着宿主的抽屉＞浮层＞抽屉），
 * 所以判据在 **capture** 阶段读：按下的那刻栈还没被任何 handler 改过，
 * 且不 preventDefault／不 stopPropagation——落光标、折叠、输入框 blur 提交值，
 * 这些 mousedown 的正事照常走，关抽屉不吞这一枪。
 *
 * 例外（都不算「外面」）：抽屉自己与从它弹出的层（`.layer`）、确认框背板与
 * lightbox（全屏层自己那一枪关自己）、正文划选气泡（编辑的子表面）、
 * 以及**原入口**——钉住那块的属性按钮／⌥ 引用按一次是 toggle，归随后 click 裁决，
 * 这里抢关会让 toggle 落空成「点了没反应」。原入口的判据在 panels（它知道钉住谁）。
 */
document.addEventListener(
  'mousedown',
  (e) => {
    if (!layers.drawerOpen()) return
    const el = e.target as HTMLElement
    if (el.closest?.('.drawer') || el.closest?.('.layer') || el.closest?.('.lightbox')) return
    if (layers.confirmOpen()) return
    if (el.closest?.('.selbar')) return
    // 上面有自己的面时先收上面那张：菜单收它自己的（Layers 的冒泡监听）、普通浮层收它自己的
    if (layers.menuOpen()) return
    if (!layers.isDrawerOverHost() && layers.popoverOpen()) return
    if (panels.isDrawerOriginPress(el, e)) return
    layers.closeDrawer()
  },
  true,
)

/**
 * 行头两个入口的**唯一**委托点：`block-dom` 只写 `data-alias-action`。
 * 放在 document 上是因为别名头会随整行重渲染被换掉，绑在按钮上会绑到已经死掉的节点。
 */
document.addEventListener('click', (e) => {
  const action = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-alias-action]')
  if (!action) return
  const row = action.closest<HTMLElement>('.blk[data-block-id]')
  const blockId = row?.dataset.blockId
  if (!blockId) return
  if (action.dataset.aliasAction === 'rename') {
    const block = kb.get(blockId)
    if (block) editInlineAlias(action, block, (id, name) => app.renamePage(id, name))
  } else if (action.dataset.aliasAction === 'props') panels.openPropertiesDrawer(blockId)
  else panels.openBlockConfig(blockId, { anchor: action })
})

/**
 * 投影面（卡片／表格标签列／只读格）的字段入口委托点。
 *
 * 正文行自己有编辑器事件表，三角与手柄在那条路上分派（含 `commitLeavingLine`）；
 * 投影没有编辑器，点击会先被格子的委托吃掉（进编辑/打开块），所以这一支挂在
 * **document 的 capture 阶段**：先把字段入口认走，没命中才让格子照常处理。
 * 判据与正文共用 `routeFieldAffordance`，回调就是正文那一套 popover 处理器。
 */
document.addEventListener(
  'click',
  (e) => {
    /**
     * **浮层里的内容自己分派**（这一层只服务「没有事件表的投影面」）。
     * 从浮层里点到的字段三角，由浮层自己的处理器算账：
     * 这里先认走会把卡锚在**即将被摘掉的节点**上——卡开了立刻又收（实测）。
     */
    if (e.target instanceof Element && e.target.closest('.popover')) return
    if (
      routeFieldAffordance(e.composedPath(), {
        onRefFields: (runId, el) => popovers.handleRefFields(runId, el),
        onTagFields: (hostId, tagId, el) => popovers.handleTagFields(hostId, tagId, el),
      })
    ) {
      e.preventDefault()
      e.stopPropagation()
    }
  },
  true,
)

/* ------------------------------------------------------------ 启动 */

registry = new Registry(
  app,
  HANDLERS,
  // dev.* 的声明与处理器都在各自文件里按编译期判据分叉（见 handlers.ts 与
  // decls.ts 的注释）：产品构建里 ALL_COMMANDS 就是基表、dev 处理器被摇出
  // 产物——这里只管把装配面那一份交出去，不再自己过滤一遍。
  (LIBRARY_BRIDGE?.saveReviewed || kernelClient) && desktopLibraryId
    ? ALL_COMMANDS
    : ALL_COMMANDS.filter(d => d.name !== 'core.ai/batch' && d.name !== 'core.ai/batch-tab'),
)


/**
 * 可配键动作表——按键解析、速查、设置面共用这一份（不存在「配了但按不动」）。
 *
 * 来源两路：① 命令面板可见命令（与 `paletteRows` 同口径 `!hidden`）＋绑定表里带参的
 * 额外动作（同一命令不同参数各是一个身份）；② 手动自动化的投影行（args 带
 * automationId ⇒ 库态归属）。显式键位从绑定表读，投影行无默认键。
 */
function buildKeyActions(): KeyAction[] {
  const actions = new Map<string, KeyAction>()
  const add = (a: KeyAction): void => {
    if (!actions.has(a.id)) actions.set(a.id, a)
  }
  for (const b of [...BINDINGS, ...pluginBindingRows()]) {
    if (b.kind !== 'keymap' || !b.command) continue
    const decl = registry.decl(b.command)
    // 明确命名的核心键位可在设置改绑；限定选区的命令仍然不进普通命令面板。
    if ((decl?.hidden && !(b.layer === 'core' && b.label)) || (b.layer === 'plugin' && !decl)) continue
    add({
      id: bindingIdOf(b),
      command: b.command,
      title: decl?.title ?? b.command,
      category: decl?.category,
      pluginOwner: decl?.capability === 'plugin' ? decl.pluginOwner ?? null : undefined,
      keywords: decl?.keywords ?? [],
      args: b.args as Record<string, unknown> | undefined,
      defaultKey: b.key ?? null,
      scope: 'device',
    })
  }
  for (const decl of registry.list()) {
    if (decl.hidden) continue
    add({
      id: actionIdOf(decl.name),
      command: decl.name,
      title: decl.title,
      category: decl.category,
      pluginOwner: decl.capability === 'plugin' ? decl.pluginOwner ?? null : undefined,
      keywords: decl.keywords ?? [],
      defaultKey: null,
      scope: 'device',
    })
  }
  for (const b of kb.automations()) {
    const def = readAutomation(b)
    if (!def || !def.triggers.includes('manual')) continue
    const args = { automationId: b.id }
    add({
      id: actionIdOf('core.automation/run', args),
      command: 'core.automation/run',
      title: automationName(b) || b.id,
      category: t('menu.cat.automation'),
      args,
      defaultKey: null,
      scope: 'library',
    })
  }
  return [...actions.values()]
}
setKeyActions(buildKeyActions())

/**
 * 插件：命令表与机器接口都就绪之后才起。只有桌面版有——包文件、面板页面和联网都靠桌面壳，
 * 局域网里打开的网页版不跑插件。
 */
if (LIBRARY_BRIDGE && pluginCatalog && kernelClient) {
  const kernel = kernelClient
  plugins = setupPlugins({
    bridge: LIBRARY_BRIDGE,
    catalog: pluginCatalog,
    prefs,
    scheduleDeviceSave,
    register: (decl, handler) => registry.register(decl, handler),
    changed: () => {
      setKeyActions(buildKeyActions())
      surface.refreshSettingsKeys()
      renderDocks()
    },
    api: (command, args, action) =>
      kernel.request({ op: 'api/invoke', envelope: { command, args }, action }, 30_000) as Promise<{ ok: boolean; result?: unknown; error?: { message?: string } }>,
    finishAction: (action) => void kernel.actionFinish(action, 'other'),
    toast: (text, kind) => app.toast(text, kind),
    open: (id, where) => app.openBlock(id, where === 'side' ? 'dock' : where),
    openPanel: (plugin, panel, surface) => {
      if (surface === 'floating') plugins?.openFloating(plugin, panel)
      else openPluginPanel(plugin, panel)
    },
    targets: (args, a) => idsOfThisCall(args, a) ?? [],
    activePage: () => ws.activeId,
    template: () => import('./app/wiring/plugin-template.ts').then((m) => m.pluginTemplateFiles()),
    layers,
  })
  let timer = 0
  const touched = new Set<string>()
  blocks.subscribe((_source, ids) => {
    for (const id of ids ?? []) touched.add(id)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      plugins?.emit('change', [...touched])
      touched.clear()
    }, 400)
  })
}


// 让「块菜单」这类命令也能从面板/键盘走到
ed.events.mounted = (rootIds) => {
  scheduleBadge()
  // 段是每次渲染新建的：挂载区按段根建实例，重挂之后要把实例搬进新的空槽
  // （虚拟化滚出窗口再滚回来也走这一条，所以实例必须复用、不能重建）
  renderMounts(rootIds)
}

/** 桌面助手入口：住第二行编辑器抬头右端（紧贴过滤按钮左侧），只切换同一会话的可见性，开新会话仍走命令入口。 */
function mountAssistantToggle(): void {
  if (!(LIBRARY_BRIDGE?.saveReviewed || kernelClient) || !desktopLibraryId) return
  const head = chrome.centerHeadEl
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.id = 'assistant-toggle'
  toggle.className = 'topbar-btn assistant-toggle'
  toggle.dataset.assistantToggle = ''
  toggle.append(createIcon('sparkles'))
  assistantToggleEl = toggle
  const paint = (state: AssistantViewState): void => {
    if (state.open) toggle.dataset.active = '1'
    else delete toggle.dataset.active
    toggle.setAttribute('aria-pressed', String(state.open))
    toggle.setAttribute('aria-expanded', String(state.open))
    const label = t(state.open ? 'ui.ai.batch.collapse' : 'cmd.ai.assistant')
    toggle.setAttribute('aria-label', label)
    toggle.dataset.tip = label
  }
  toggle.addEventListener('click', () => {
    if (assistant.state().present) assistant.toggle()
    else registry.invoke('core.ai/batch', {}, 'assistant-panel')
  })
  toggle.addEventListener('contextmenu', e => {
    e.preventDefault()
    layers.openMenu({
      rows: [{ id: 'tab', label: t('cmd.ai.assistantTab'), icon: 'lucide:panels-top-left' }],
      anchor: toggle.getBoundingClientRect(),
      width: 'compact',
      searchable: false,
      trigger: toggle,
      onPick: () => assistant.openInTab(),
    })
  })
  assistant.subscribe(paint)
  // 槽开关/档位只改 body[data-dock-right]，订阅它让入口激活态与右槽面板可见性同拍
  new MutationObserver(() => {
    assistant.refresh()
    paint(assistant.state())
  }).observe(document.body, { attributes: true, attributeFilter: ['data-dock-right'] })
  const filter = chrome.centerFilterEl
  if (filter.parentElement === head) filter.before(toggle)
  else head.append(toggle)
  syncCenterHeadVisibility()
}

/** `index.html` 里只剩空壳：用户可见文案一律在启动时从字典灌进去 */
function paintStaticCopy(): void {
  document.title = t('app.title')
  // 三槽的抬头（槽里没有「我的库」这类导航外壳，标题只是槽自身的 chrome）
  stateMenuBtn.dataset.tip = t('ui.debug.title')
  // 图标 ＋ 文案：图标走 view/icons.ts，按钮本身仍是一个普通 button（不是块）
  stateMenuBtn.replaceChildren(
    createIcon('sliders-horizontal', 'sm'),
    document.createTextNode(` ${t('ui.debug.button')}`),
  )
}

/**
 * 右下角诊断面（调试入口＋状态角标）是**设备态、默认关**的显式工具：
 * 只在设置或已保存的偏好打开时显示；收起时连调试菜单一起收掉，别留下无触发源的面。
 */
function applyDebugOverlay(): void {
  const on = prefs().debugOverlay
  stateMenuBtn.hidden = !on
  if (on) document.body.dataset.debugOverlay = '1'
  else delete document.body.dataset.debugOverlay
  badge.setVisible(on)
  if (!on) layers.closeMenu()
}

/**
 * 侧槽的家什（卡头菜单／组件画廊／窗口卡依赖／槽宽拖拽）收在 `wiring/dock-menus.ts`。
 * 这里只装配：deps 一半来自 setupDocks 的返回（状态的家在那边），一半是装配层活引用。
 * 赋值晚于 panels/app 的初始化；更早的引用（setupDocks 的回调、槽的 onAdd）都是
 * 箭头闭包，点击时才取 `menus`。
 */
menus = setupCardMenus({
  openPluginPanel,
  pluginPanels: () => plugins?.panels() ?? [],
  cardStateFor,
  cardToFull,
  closeCard,
  windowTitle,
  windowPath,
  addDockEntry,
  addDerived,
  addUtility,
  addShortcut,
  removeShortcut,
  retargetShortcut,
  collapseToShortcut,
  restoreWindow,
  toggleFoldAll,
  closeOtherWindows,
  closeAllWindows,
  createTrayFromTile,
  collectRestIntoTray,
  dissolveTray,
  removeTrayWithCards,
  startTrayRename,
  kb,
  prefs,
  getRegistry: () => registry,
  layers,
  keyHints,
  getEd: () => ed,
  setEd: (next) => {
    ed = next
  },
  getMainEd: () => mainEd,
  store: blocks,
  run,
  wireEditor: wireViewEditor,
  mountViewRoot: panels.mountBlockView,
  mountWindowArea: (block, scopeKey) => panels.createWindowMountArea(block, scopeKey),
  syncSections,
  scheduleSave,
  scheduleBadge,
  applyChrome,
  scheduleDeviceSave,
  toast: (msg, kind) => app.toast(msg, kind),
  dockMinWidth,
  dockMaxWidth,
})

const dockLeft = mountDockSlot($('dock-left'), {
  side: 'left',
  title: t('ui.dock.leftTitle'),
  resizeLabel: t('ui.dock.resize'),
  onCollapse: () => registry.invoke('core.dock/toggle-left', {}, 'dock'),
})
const dockRight = mountDockSlot($('dock-right'), {
  side: 'right',
  title: t('ui.dock.rightTitle'),
  resizeLabel: t('ui.dock.resize'),
  onCollapse: () => registry.invoke('core.dock/toggle-right', {}, 'dock'),
})

dockWindows = {
  left: new DockWindows(menus.dockWindowsDeps('left')),
  right: new DockWindows(menus.dockWindowsDeps('right')),
}
setWindows(dockWindows)

splitView = setupSplit({
  saveLayout: (layout) => {
    const saved = prefs().splitLayouts
    if (JSON.stringify(saved[desktopLibraryId] ?? null) === JSON.stringify(layout)) return
    if (layout) saved[desktopLibraryId] = layout
    else delete saved[desktopLibraryId]
    scheduleDeviceSave()
  },
  stage: chrome.centerStageEl,
  main: chrome.centerMainEl,
  mainHead: chrome.centerHeadEl,
  headTools: () => [chrome.pinBarEl, assistantToggleEl, chrome.centerFilterEl].filter((el) => el !== null),
  rowFilterOf: (blockId) => outlineFilter?.rowFilterOf(blockId) ?? null,
  clearFilter: () => outlineFilter?.clear(),
  layers,
  tabs: splitTabs,
  windows: menus.splitWindowsDeps(),
  crumbs: {
    onCrumb: (blockId, place) => app.openBlock(blockId, place, { restore: 'saved' }),
    onCrumbSiblings: (parentId, nextId, anchor, trigger) => crumbMenu.open(parentId, nextId, anchor, trigger),
  },
  loadDocThen: ensureDocsLoaded,
  closeTab,
  refreshTabs,
  focusMainEditor: () => {
    ed = mainEd
    if (editorFaceActive(listTabs())) mainEd.focusSelf({ preventScroll: true })
  },
  toast: (text, kind) => app.toast(text, kind),
})

const savedSplit = prefs().splitLayouts[desktopLibraryId]
if (savedSplit) splitView.restore(savedSplit)

menus.bindResize('left', dockLeft)
menus.bindResize('right', dockRight)
diag = setupDiagnostics({
  store,
  kb,
  boot,
  getReadOnly: () => bootState.readOnly,
  getBootNotice: () => bootState.notice,
  prefs,
  resolvedTheme,
  applyChrome,
  chrome,
  badge,
  scheduleDeviceSave,
  scheduleBadge,
  getLastOps,
  registry,
  app,
  layers,
  editorEl,
  shortId,
  activeBlock,
  pageTitle,
  nav,
  navProbe,
  uiCtx,
  showMenu,
  openDrawerFor: popovers.openDrawerFor,
  stateMenuBtn,
  updatesAvailable: LIBRARY_BRIDGE?.updatesCheck !== undefined,
  getWs: () => ws,
  getMainEd: () => mainEd,
  getEd: () => ed,
  setEd: (next) => {
    ed = next
  },
  setQuiet: (v) => {
    quiet = v
  },
  getSearch: () => search,
  /** 自检探针与 tab 宿主同一个产地（见 `searchFaceDeps`） */
  searchFaceDeps,
  ocrTest: {
    setTexts: (texts) => {
      const keys = Object.keys(texts)
      ocrTextCache.merge(new Map(Object.entries(texts)), keys)
    },
    setPending: (hashes) => {
      ocrTestPending.clear()
      for (const hash of hashes) ocrTestPending.add(hash)
      notifyOcrActivity()
    },
    openPanel: (hash, label, text) =>
      openOcrPanel({
        hash,
        label,
        text,
        onRetry: () => {},
        registerEscape: (close) => layers.captureEscape(close),
      }),
  },
})

paintStaticCopy()
mountAssistantToggle()
syncCenterHeadVisibility()
setupAssistantDrop({ hasBlock: id => Boolean(blocks.find(id)) })
setupAssistantCompletion({
  forest: () => ws.blocks,
  acpCommands: input => assistant.acpCommands(input),
  recentIds: () => prefs().recentMentions ?? [],
  refCount: id => inboundRefCount(ed.store.index, id),
  skills: () => skillsSnapshotNow().skills,
})
LIBRARY_BRIDGE?.onLibraryChanged?.((info) => {
  if (info.id === desktopLibraryId) return
  desktopLibraryId = info.id
  fileSkillScanSeq += 1
  fileSkillScan = EMPTY_AGENT_SKILL_FILE_SCAN
  fileSkillScanInflight = null
  void refreshFileSkillScan()
})
void refreshFileSkillScan()
installTooltips()
// 选着的主题由插件带来：等清单读到再画第一帧，不然每次打开都先闪一下默认主题（读得慢就不等了）
if (pluginCatalog?.loading && themes.appearance().fallback === 'missing') {
  await Promise.race([pluginCatalog.ready, new Promise((done) => window.setTimeout(done, 400))])
}
applyChrome()
applyAppearancePrefs(prefs())
chrome.renderDebugState()
renderDocks()
// 常驻窗口卡：首帧只按 id 拿到块（裸块）时先补子树，装完重画一次卡身
{
  const ids = dockWindowIds(device)
  if (ids.length > 0) ensureDocsLoaded(ids, () => renderDocks())
}
syncCrumbs()
applyDebugOverlay()
if (prefs().debugOverlay && prefs().badgeOpen) badge.toggle(true)
badge.update()

/* ------------------------------------------------- 日记流下滚加载（wiring/feed） */

/**
 * **日记流下滚的取天**：跳过已装载的天，按视野还差的高度取到够为止；
 * 「哪几天存在」由 catalog/索引的日期表回答（全库），未装载的经 `ensureDocsLoaded`
 * 装进来再交编辑器——工作集模式下滚动装载的不是「内存里碰巧有的天」。
 */
function loadOlderFeedDays(
  loaded: ReadonlySet<string>,
  needHeight: number,
): Promise<{ blocks: Block[]; shells: readonly ShellCol[] }> {
  return new Promise((resolve) => {
    loadFeedWindow(
      {
        entries: () => kb.journalFeedEntries(),
        load: (ids, then) => ensureDocsLoaded(ids, then),
        get: (id) => kb.get(id),
        geometry: feedGeometry,
      },
      { anchor: todayISO(), skip: loaded, minHeight: needHeight },
      (r) => resolve({ blocks: r.blocks, shells: r.shells }),
    )
  })
}

const feed = setupFeed({
  blankAreaEl: chrome.blankAreaEl,
  markBooted,
  getMainEd: () => mainEd,
  activeBlock,
  isFeed: isFeedView,
  loadOlder: loadOlderFeedDays,
  materialize: materializeEditableRoots,
})
fillFeed = feed.fill

/* ------------------------------------------------- 外部块链接 */

/**
 * 链接指定的块只在当前库里找——库身份已由主进程按逻辑 id 反查并开好对应窗口，
 * 这里绝不跨库捞块（那会把另一库的块塞进这一窗的编辑器）。
 * 块不在库里给可见提示；不静默停在库首页让人以为链接没生效。
 */
function openLinkedBlock(blockId: string): void {
  if (!isUuidv7Hex(blockId)) {
    app.toast(t('ui.deepLink.badUrl'), 'warn')
    return
  }
  if (!kb.get(blockId) && !kb.needsDoc(blockId)) {
    app.toast(t('ui.toast.blockLinkMissing'), 'warn')
    return
  }
  app.openBlock(blockId, 'center')
}

// 已开窗口：主进程推块 id。新窗的块 id 随首帧 URL 一起到，没有投递时序问题。
LIBRARY_BRIDGE?.onOpenBlock?.(openLinkedBlock)
LIBRARY_BRIDGE?.deepLinkReady?.()

// AI 向用户提问（qua_ask_user）：主进程只推事件；同一会话的右槽/中心 tab 由 batchEntry 共享 live 卡片状态。
LIBRARY_BRIDGE?.onAiQuestionRequest?.((request) => {
  assistant.questionRequested(request)
})
LIBRARY_BRIDGE?.onAiQuestionResolved?.((event) => {
  assistant.questionResolved(event.id, event.status, event.reason)
})
LIBRARY_BRIDGE?.onAiDelegation?.((raw) => {
  assistant.delegatedWake(raw)
})

// 老板键 / 快捷录入呼出键 / 后台常驻都是壳级资源：只有主库窗口登记，快捷录入窗不重复注册
if (!IS_CAPTURE && LIBRARY_BRIDGE?.bossKeySet) {
  void syncBossKeyToShell(prefs().bossKey).then((ok) => {
    if (!ok) app.toast(t('ui.settings.bossKeyFailed', { key: keyLabel(prefs().bossKey, isMac()) }), 'warn')
  })
}
if (!IS_CAPTURE && LIBRARY_BRIDGE?.quickNoteSetKey) void syncQuickNoteKey(prefs().quickNoteKey)
if (!IS_CAPTURE && LIBRARY_BRIDGE?.backgroundSet && prefs().backgroundResident) {
  void syncBackgroundResidentToShell(true).then((ok) => {
    if (!ok) {
      prefs().backgroundResident = false
      scheduleDeviceSave()
      app.toast(t('ui.settings.backgroundResidentFailed'), 'warn')
    }
  })
}
function startQuickCapture(pinned: boolean): Promise<void> {
  return (async () => {
    const TARGET_JOURNAL = 'journal'
    const root = document.createElement('div')
    root.id = 'capture'
    const wear = (theme: unknown): void => {
      if (typeof theme !== 'object' || theme === null) return
      const scheme = 'scheme' in theme && typeof theme.scheme === 'string' ? theme.scheme : null
      const tokens = 'tokens' in theme && typeof theme.tokens === 'object' && theme.tokens !== null ? theme.tokens : null
      const style = document.documentElement.style
      if (scheme !== null) style.colorScheme = scheme
      if (tokens !== null) {
        for (const [key, value] of Object.entries(tokens)) {
          if (key.startsWith('--') && typeof value === 'string') style.setProperty(key, value)
        }
      }
    }
    LIBRARY_BRIDGE?.onQuickNoteTheme?.(wear)
    const paper = document.createElement('div')
    paper.className = 'capture-paper'
    const head = document.createElement('header')
    head.className = 'capture-head'
    const targetBtn = document.createElement('button')
    targetBtn.type = 'button'
    targetBtn.className = 'capture-target-btn'
    targetBtn.setAttribute('aria-haspopup', 'menu')
    const targetIco = document.createElement('span')
    targetIco.className = 'capture-target-ico'
    targetIco.append(createIcon('circle-check'))
    const targetPrefix = document.createElement('span')
    targetPrefix.className = 'capture-target-prefix'
    targetPrefix.textContent = t('note.appendTo')
    const targetValue = document.createElement('span')
    targetValue.className = 'capture-target-value ui-ellipsis'
    const targetCaret = document.createElement('span')
    targetCaret.className = 'capture-target-caret'
    targetCaret.append(createIcon('chevron-down'))
    targetBtn.append(targetIco, targetPrefix, targetValue, targetCaret)
    const actions = document.createElement('div')
    actions.className = 'capture-actions'
    const modeGroup = document.createElement('div')
    modeGroup.className = 'capture-mode'
    modeGroup.setAttribute('role', 'group')
    modeGroup.setAttribute('aria-label', t('note.modeLabel'))
    const modeNew = document.createElement('button')
    modeNew.type = 'button'
    modeNew.className = 'capture-mode-btn'
    modeNew.textContent = t('note.modeNew')
    modeNew.title = t('note.modeNewTip')
    const modeAppend = document.createElement('button')
    modeAppend.type = 'button'
    modeAppend.className = 'capture-mode-btn'
    modeAppend.textContent = t('note.modeAppend')
    modeAppend.title = t('note.modeAppendTip')
    modeGroup.append(modeNew, modeAppend)
    const pin = document.createElement('button')
    pin.type = 'button'
    pin.className = 'topbar-btn capture-pin'
    pin.append(createIcon('pin'))
    pin.title = t('note.pin')
    pin.setAttribute('aria-label', t('note.pin'))
    pin.setAttribute('aria-pressed', String(pinned))
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'topbar-btn capture-close'
    close.append(createIcon('x'))
    close.title = t('note.close')
    close.setAttribute('aria-label', t('note.close'))
    actions.append(modeGroup, pin, close)
    head.append(targetBtn, actions)
    const body = document.createElement('div')
    body.className = 'capture-body'
    const errorEl = document.createElement('div')
    errorEl.className = 'capture-error'
    errorEl.hidden = true
    body.append(errorEl)
    const host = document.createElement('div')
    host.className = 'capture-editor'
    paper.append(head, body)
    root.append(paper)
    document.body.append(root)
    document.title = t('note.title')

    let closing = false
    let bindSeq = 0
    let pickerSeq = 0
    let captureId = ''
    // 删了记录之后暂用一枚会话空块；若撤销且这枚空块未使用，就回到原记录。
    let retiredId = ''
    let island: EditableBlock | null = null
    let currentTarget = prefs().quickNoteTarget || TARGET_JOURNAL
    let currentMode: 'new' | 'append' = prefs().quickNoteMode
    const createdThisSession = new Set<string>()

    const setError = (message: string): void => {
      errorEl.textContent = message
      errorEl.hidden = message === ''
      host.hidden = message !== ''
    }
    const isOwnedEmpty = (id: string): boolean => {
      const b = blocks.find(id)
      return b !== undefined && !isDeleted(b) && isBlankPlaceholder(b)
    }
    const rememberLast = (target: string, id: string): void => {
      const b = blocks.find(id)
      if (!b || isDeleted(b) || isBlankPlaceholder(b) || prefs().quickNoteLast[target] === id) return
      prefs().quickNoteLast = { ...prefs().quickNoteLast, [target]: id }
      scheduleDeviceSave()
    }
    const forgetLast = (target: string, id: string): void => {
      if (prefs().quickNoteLast[target] === id) {
        const next = { ...prefs().quickNoteLast }
        delete next[target]
        prefs().quickNoteLast = next
        scheduleDeviceSave()
      }
    }
    const removeOwnedEmpty = (id: string, target: string): void => {
      if (!createdThisSession.has(id) || !isOwnedEmpty(id)) return
      createdThisSession.delete(id)
      forgetLast(target, id)
      run((tx) => tx.remove(id))
    }
    const paintHeader = (): void => {
      const b = currentTarget === TARGET_JOURNAL ? undefined : blocks.find(currentTarget)
      const label = currentTarget === TARGET_JOURNAL
        ? t('note.targetJournal')
        : b && !isDeleted(b)
          ? blockLabel(b, kbGet)
          : t('note.targetJournal')
      targetValue.textContent = label
      targetBtn.title = `${t('note.appendTo')}${label}`
      modeNew.setAttribute('aria-pressed', String(currentMode === 'new'))
      modeAppend.setAttribute('aria-pressed', String(currentMode === 'append'))
    }
    const resolveTargetBlock = async (target: string): Promise<Block | null> => {
      const id = target === TARGET_JOURNAL ? todayId : target
      await ensureDocComplete([id])
      const b = blocks.find(id) ?? kb.get(id)
      return b && !isDeleted(b) ? b : null
    }
    const pickBlock = async (seq: number, forceNew = false): Promise<{ block: Block; caretEnd: boolean } | null> => {
      let targetBlock = await resolveTargetBlock(currentTarget)
      if (closing || seq !== bindSeq) return null
      if (!targetBlock && currentTarget !== TARGET_JOURNAL) {
        currentTarget = TARGET_JOURNAL
        prefs().quickNoteTarget = TARGET_JOURNAL
        scheduleDeviceSave()
        paintHeader()
        app.toast(t('note.targetMissing'), 'warn')
        targetBlock = await resolveTargetBlock(currentTarget)
      }
      if (closing || seq !== bindSeq) return null
      if (!targetBlock) {
        setError(t('note.failed'))
        return null
      }
      paintHeader()
      if (!forceNew && currentMode === 'append') {
        const lastId = prefs().quickNoteLast[currentTarget]
        const last = lastId ? blocks.find(lastId) : undefined
        if (last && !isDeleted(last) && targetBlock.children.some((c) => c.id === lastId && !isDeleted(c))) {
          return { block: last, caretEnd: true }
        }
      }
      const parent = blocks.find(targetBlock.id) ?? targetBlock
      const made = run((tx) => {
        const b = mkBlock('')
        tx.insert(b, parent.id, parent.children.length)
        return b
      })
      createdThisSession.add(made.id)
      return { block: blocks.find(made.id) ?? made, caretEnd: false }
    }
    const loadIntoCaret = (block: Block, caretEnd: boolean): void => {
      const ed2 = island?.ed
      if (!ed2) return
      const live = blocks.find(block.id) ?? block
      const off = caretEnd ? plainText(live.content).length : 0
      ed2.loadPage({ roots: [live], folded: ed2.doc.folded }, { blockId: live.id, off })
      requestAnimationFrame(() => {
        if (captureId !== block.id) return
        const ce = island?.ed
        if (!ce) return
        ce.focusSelf()
        ce.focusAt(block.id, off)
      })
    }
    const switchTo = async (nextTarget: string, nextMode: 'new' | 'append'): Promise<void> => {
      if (nextTarget === currentTarget && nextMode === currentMode) return
      const prevTarget = currentTarget
      island?.flush()
      if (captureId !== '') {
        const empty = isOwnedEmpty(captureId)
        if (empty && createdThisSession.has(captureId)) removeOwnedEmpty(captureId, prevTarget)
        else if (!empty) rememberLast(prevTarget, captureId)
      }
      captureId = ''
      retiredId = ''
      currentTarget = nextTarget
      currentMode = nextMode
      prefs().quickNoteTarget = nextTarget
      prefs().quickNoteMode = nextMode
      if (nextTarget !== TARGET_JOURNAL) {
        const recent = [nextTarget, ...prefs().quickNoteRecent.filter((x) => x !== nextTarget)].slice(0, 6)
        if (recent.join('\u0000') !== prefs().quickNoteRecent.join('\u0000')) prefs().quickNoteRecent = recent
      }
      scheduleDeviceSave()
      paintHeader()
      const seq = ++bindSeq
      const next = await pickBlock(seq)
      if (seq !== bindSeq || closing) return
      if (!next) return
      captureId = next.block.id
      setError('')
      loadIntoCaret(next.block, next.caretEnd)
    }
    const openBlockPicker = (): void => {
      const gen = ++pickerSeq
      let querySeq = 0
      const pageRows = (): Row[] => {
        const pages = kb.pages().slice().sort((a, b) => blockLabel(a, kbGet).localeCompare(blockLabel(b, kbGet)))
        return pages.slice(0, 300).map((b) => ({
          id: `qnote-pick:${b.id}`,
          label: blockLabel(b, kbGet),
          icon: 'lucide:file-text',
          selected: currentTarget === b.id,
        }))
      }
      const runQuery = async (q: string, qSeq: number): Promise<void> => {
        if (gen !== pickerSeq) return
        const text = q.trim()
        if (text === '') {
          if (qSeq === querySeq) layers.setRows(pageRows(), q)
          return
        }
        if (!search) return
        let rows: Row[] = []
        try {
          const res = await search.query(text, 30)
          if (gen !== pickerSeq || qSeq !== querySeq) return
          const seen = new Set<string>()
          for (const hit of res.hits) {
            if (seen.has(hit.blockId)) continue
            const b = blocks.find(hit.blockId) ?? kb.get(hit.blockId)
            if (!b || isDeleted(b)) continue
            seen.add(hit.blockId)
            rows.push({
              id: `qnote-pick:${b.id}`,
              label: blockLabel(b, kbGet),
              icon: 'lucide:file-text',
              selected: currentTarget === b.id,
            })
          }
        } catch (err) {
          console.warn('[quick-note] target search failed:', err)
        }
        if (gen !== pickerSeq || qSeq !== querySeq) return
        layers.setRows(rows, q)
      }
      layers.openMenu({
        rows: pageRows(),
        anchor: targetBtn.getBoundingClientRect(),
        trigger: targetBtn,
        title: t('note.targetPickTitle'),
        searchable: true,
        focusSearch: true,
        emptyText: t('note.targetPickEmpty'),
        width: MENU_WIDTHS.standard,
        onQuery: (q) => {
          const qSeq = ++querySeq
          void runQuery(q, qSeq)
        },
        onPick: (row) => {
          const id = row.id.startsWith('qnote-pick:') ? row.id.slice('qnote-pick:'.length) : ''
          if (id !== '') void switchTo(id, currentMode)
        },
      })
    }
    const openTargetMenu = async (): Promise<void> => {
      pickerSeq++
      const recent = prefs().quickNoteRecent.filter((id) => id !== TARGET_JOURNAL && id !== '')
      const ids = [...new Set([...(currentTarget !== TARGET_JOURNAL ? [currentTarget] : []), ...recent])]
      const missing = ids.filter((id) => !blocks.isLoaded(id))
      if (missing.length > 0) await loadBlocksById(missing)
      const rows = [
        { id: 'qnote-target:journal', label: t('note.targetJournal'), icon: 'lucide:calendar-days', selected: currentTarget === TARGET_JOURNAL },
        ...ids.flatMap((id) => {
          const b = blocks.find(id)
          if (!b || isDeleted(b)) return []
          return [{ id: `qnote-target:block:${id}`, label: blockLabel(b, kbGet), icon: 'lucide:file-text', selected: currentTarget === id }]
        }),
        { id: 'qnote-target:pick', label: t('note.targetPick'), icon: 'lucide:search' },
      ]
      layers.openMenu({
        rows,
        anchor: targetBtn.getBoundingClientRect(),
        trigger: targetBtn,
        width: MENU_WIDTHS.standard,
        onPick: (row) => {
          if (row.id === 'qnote-target:journal') {
            void switchTo(TARGET_JOURNAL, currentMode)
            return
          }
          if (row.id === 'qnote-target:pick') {
            openBlockPicker()
            return
          }
          if (row.id.startsWith('qnote-target:block:')) {
            void switchTo(row.id.slice('qnote-target:block:'.length), currentMode)
          }
        },
      })
    }
    targetBtn.addEventListener('click', () => void openTargetMenu())
    modeNew.addEventListener('click', () => void switchTo(currentTarget, 'new'))
    modeAppend.addEventListener('click', () => void switchTo(currentTarget, 'append'))
    pin.addEventListener('click', () => {
      pinned = !pinned
      pin.setAttribute('aria-pressed', String(pinned))
      LIBRARY_BRIDGE?.quickNotePin?.(pinned)
      host.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
    })
    const closeCapture = async (): Promise<void> => {
      if (closing) return
      closing = true
      bindSeq++
      island?.flush()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (captureId !== '') {
        const b = blocks.find(captureId)
        if (b) {
          const empty = isOwnedEmpty(captureId)
          if (empty && createdThisSession.has(captureId)) removeOwnedEmpty(captureId, currentTarget)
          else if (!empty) rememberLast(currentTarget, captureId)
        }
      }
      await flushSave()
      await flushDeviceSave()
      LIBRARY_BRIDGE?.quickNoteClose?.()
    }
    close.addEventListener('click', () => void closeCapture())
    LIBRARY_BRIDGE?.onQuickNoteCloseRequest?.(() => void closeCapture())
    window.addEventListener('keydown', (e) => {
      if (e.isComposing || e.key !== 'Escape') return
      if (layers.anyOpen()) return
      e.preventDefault()
      e.stopPropagation()
      void closeCapture()
    }, true)

    paintHeader()
    const initial = await pickBlock(bindSeq)
    if (!initial || closing) return
    captureId = initial.block.id
    const live = blocks.find(captureId) ?? initial.block
    island = new EditableBlock({
      host,
      store: blocks,
      write: editorRun(run, () => island?.ed ?? mainEd),
      initialRoots: [live],
      structuralScope: 'roots',
      allowRootRemove: true,
      rootRemoveFill: false,
      liveWindow: { reloadOwn: () => {
        const bound = captureId ? blocks.find(captureId) : undefined
        return captureId !== '' && (!bound || isDeleted(bound) || (retiredId !== '' && !!blocks.find(retiredId)))
      } },
      embedBodies: false,
      emptyPlaceholder: t('note.placeholder'),
      load: (ed2, ids) => {
        if (!ed2 || closing || captureId === '') return
        const b = blocks.find(captureId)
        const restored = retiredId ? blocks.find(retiredId) : undefined
        const target = blocks.find(currentTarget === TARGET_JOURNAL ? todayId : currentTarget)
        if (b && restored && !isDeleted(restored) && createdThisSession.has(b.id) && isOwnedEmpty(b.id)
            && target?.children.some((c) => c.id === restored.id && !isDeleted(c))) {
          retiredId = ''
          captureId = restored.id
          removeOwnedEmpty(b.id, currentTarget)
          rememberLast(currentTarget, restored.id)
          loadIntoCaret(restored, true)
          return
        }
        if (!b || isDeleted(b)) {
          const gone = captureId
          captureId = ''
          retiredId = gone
          forgetLast(currentTarget, gone)
          ed2.loadPage({ roots: [], folded: ed2.doc.folded })
          const seq = ++bindSeq
          void pickBlock(seq, true).then((next) => {
            if (!next || closing || seq !== bindSeq) return
            captureId = next.block.id
            setError('')
            loadIntoCaret(next.block, false)
          })
          return
        }
        if (ids?.length && !ids.some((id) => id === b.id || locate({ roots: [b] }, id) !== null)) return
        const old = ed2.sel
        const at = old ? locate({ roots: [b] }, old.hBlock)?.block : undefined
        const caret = at && !isDeleted(at) ? { blockId: at.id, off: Math.min(old!.hOff, plainText(at.content).length) } : { blockId: b.id, off: 0 }
        ed2.loadPage({ roots: [b], folded: ed2.doc.folded }, caret)
      },
      wire: (ed2, change) => wireViewEditor(ed2, change, 'quick-note'),
      onFocus: (next) => {
        ed = next
      },
      onChange: () => {
        scheduleSave()
        if (captureId !== '' && !isOwnedEmpty(captureId)) {
          retiredId = ''
          rememberLast(currentTarget, captureId)
        }
      },
      area: root,
    })
    body.append(island.root)
    island.ensureEditor()
    const initialCaret = initial.caretEnd ? plainText(live.content).length : 0
    requestAnimationFrame(() => {
      const ce = island?.ed
      if (!ce) return
      ce.focusSelf()
      ce.focusAt(captureId, initialCaret)
    })
  })()
}

if (IS_CAPTURE) {
  void startQuickCapture(PAGE_QUERY.get('pinned') !== '0')
} else {
  const linkedBlock = PAGE_QUERY.get('block')
  if (linkedBlock) openLinkedBlock(linkedBlock)
  else if (libraryStart === 'personal' && !savedSplit && !mainEd.sel && !mainEd.composingNow() && document.activeElement === document.body) {
    const first = blocks.find(todayId)?.children[0]
    if (first && isBlankPlaceholder(first) && mainEd.blockEl(first.id)) {
      mainEd.placeCaretAndFocus(first.id, 0)
      const tx = mainEd.txEl(first.id)
      if (tx) {
        tx.dataset.hint = t('ui.editor.firstWrite')
        tx.classList.add('first-write')
      }
    }
  }
}
