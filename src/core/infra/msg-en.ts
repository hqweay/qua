/**
 * 英文字典——把四份分片合成与 `MSG` 同键的一张表。
 *
 * 分片只为了翻译时能并行、能逐片核对；运行时它们就是一张扁平表，与中文侧同一套 id。
 * `satisfies Record<MsgId, string>` 让漏翻译在 `pnpm typecheck` 阶段就红，
 * 而不是等用户切到英文才看到一串裸 id。
 */
import type { MsgId } from './msg.ts'
import { EN1 } from './msg-en-1.ts'
import { EN2 } from './msg-en-2.ts'
import { EN3 } from './msg-en-3.ts'
import { EN4 } from './msg-en-4.ts'

export const MSG_EN = {
  ...EN1,
  ...EN2,
  ...EN3,
  ...EN4,
  'ui.settings.language': 'Interface language',
  'ui.settings.languageHint': 'Switching reloads the window so the entire interface (including menu text) changes. Defaults to your system language.',
  'ui.settings.journalDate': 'Journal date',
  'ui.settings.journalDateHint': 'Empty follows the system. Tokens: yyyy year · M month · d day · EEE weekday; other characters stay as typed',
  'ui.settings.journalDateBadToken': 'Unknown token "{token}". Use yyyy / M / d / EEE; quote other letters',
  'ui.settings.journalDateTimeToken': 'Journal dates stop at the day; use time tokens in text actions',
  'ui.settings.tab.calendar': 'Calendar',
  'ui.settings.calendarWeekStart': 'Week starts on',
  'ui.settings.calendarWeekStartHint': 'Auto follows the interface language: Monday in Chinese, Sunday in English.',
  'ui.settings.calendarWeekStart.auto': 'Auto',
  'ui.settings.calendarWeekStart.mon': 'Monday',
  'ui.settings.calendarWeekStart.sun': 'Sunday',
  'ui.settings.calendarWeekNumbers': 'Show week numbers',
  'ui.settings.calendarWeekNumbersHint': 'Show ISO week numbers beside the month grid.',
  'ui.settings.calendarLunar': 'Show lunar dates',
  'ui.settings.calendarLunarHint': 'Show lunar dates under Gregorian numbers in Chinese; English stays Gregorian only.',
  'ui.settings.calendarFestivals': 'Show festivals',
  'ui.settings.calendarFestivalsHint': 'Show festivals when day cells are wide enough; narrow grids hide them automatically.',
  'ui.locale.zh': 'Chinese',
  'ui.locale.en': 'English',
  'ui.asset.blockExternalMissing': 'External file missing: it is no longer at the referenced path',
  'ui.asset.blockChecking': 'Checking the external file…',
  'ui.asset.blockOffline': 'External file offline: its drive is not connected',
  'ui.asset.blockUnreadable': 'No permission to read this external file. Check system permissions, then retry.',
  'ui.asset.stateChanged': 'File updated',
  'ui.asset.stateOffline': 'Offline',
  'ui.asset.stateUnreadable': 'No access',
  'ui.asset.stateMissing': 'File missing',
  'ui.asset.staleCoverTip': 'Showing the cached cover from the last known version',
  'ui.asset.retry': 'Retry',
  'ui.asset.checking': 'Checking…',
  'ui.asset.relocateRootShort': 'Relocate folder…',
  'ui.asset.relinkFile': 'Relink file…',
  'ui.asset.dropChoiceTitle': 'What do you want to do?',
  'ui.asset.dropChoiceCopy': 'Copy into library',
  'ui.asset.dropChoiceLink': 'Link',
  'ui.asset.dropChoiceLinkHint': 'not copied in',
  'ui.asset.copyIntoLibrary': 'Copy into library',
  'ui.asset.referenceLocally': 'Reference local file instead…',
  'ui.asset.openFile': 'Open',
  'ui.asset.exportFile': 'Export a copy…',
  'ui.asset.sourceOffline': 'Source folder is offline: reconnect the drive or relocate it',
  'ui.asset.sourceUnreadable': 'Source file is not readable',
  'ui.asset.openFailed': 'Could not open this file',
  'ui.asset.exportFailed': 'Could not export this file',
  'ui.asset.relocateOk': 'Folder relocated; rechecking references',
  'ui.asset.relocateFailed': 'Could not relocate this external folder',
  'ui.asset.relinkFailed': 'Could not relink this file',
  'ui.asset.relocateRoot': 'Relocate external folder',
  'ui.asset.externalDesktopOnly': 'External files can only be read in the desktop app',
  'ui.asset.stateDesktopOnly': 'Desktop only',
  'cmd.view.set-locale': 'Set interface language (Chinese / English)',


  /* merged from PR #45 */
  'ui.asset.reimportIntoLibrary': 'Find file and copy into library…',
'ui.asset.sourceMissing': 'External links are not synced and this file is not on this computer; relink or find the file, then copy it into the library',
'ui.checkbox.untitled': 'Untitled to-do',
'ui.checkbox.placeholder': 'To-do item',
'ui.checkbox.checkTip': 'Mark done',
'ui.checkbox.uncheckTip': 'Mark not done',
'cmd.block.toggle-checkbox': 'Toggle checkbox',
'menu.label.checkbox': 'To-do',
'menu.kw.checkbox': 'checkbox todo task checklist',
} as const satisfies Record<MsgId, string>
