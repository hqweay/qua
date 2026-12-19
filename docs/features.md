# Features in detail

This is the long-form companion to [README](../README.en.md). Read the README for the overview.

---

## Writing and editing

The body is an editable tree of blocks. Bold, italic, highlight, underline, strikethrough, and text color travel with the text; `[[references]]`, `#tags`, `@names`, links, and images are self-contained inline units, so adding or deleting them never damages nearby characters. Select text to add a **note** (comments follow the text).

- **Cross-block text selection.** Drag across block boundaries to select text; structural commands (indent, outdent, move up/down, toggle to-do) act on the covered blocks, and the text selection survives the action. `Esc` switches reversibly between text selection and block selection.
- **Block selection.** Start dragging from the blank gutter left of the text, press `⌘⇧A` to select all blocks on screen, or press `⌘A` to select progressively (current block's text → its siblings with their visible subtrees → the parent block with its visible subtree → the parent's siblings → up the tree → all visible rows on screen; folded/filtered rows are excluded, and pressing again at the top leaves the selection unchanged). Move, delete, and indent as one group. Cross-block text selection and block selection are both targets for block commands—tags, page/tag marks, colors, icons, styles, type conversion, image width/alignment, and manual automation apply to the whole group as one undo; right-clicking inside selected text keeps the system text menu, while right-clicking a block handle opens the block menu without dropping a cross-block target. When focus is in an input or nested editing host, `⌘A` stays native there and does not expand the block selection.
- **Format exit.** With a collapsed caret at the edge of bold/italic/highlight/inline code/strikethrough/underline/color, `⌘E` leaves all formatting so the next keystroke lands outside. With a selection, `⌘E` still toggles highlight. Per-axis format keys (`⌘B`, `⌘I`, `` ⌘` ``) at a segment edge exit that axis, and press again to re-enter. `⌘⇧M` clears all formatting.
- **Caret and block selection don't fight.** Placing the caret drops the block selection; arrow keys find neighbors from the caret row; undo changes the model without discarding the selection; block-selection keys belong only to the caret surface—inside an input, `⌫` belongs to that input.
- **Markers become blocks while typing.** At the start of a row (even when it already has text), `>` (or `》` / `＞` under an IME) plus a space makes a quote; `# ` makes a heading, `1. ` a numbered item, `- ` a list item—the marker is removed and the existing text stays. Typing a third `-`, `*`, or `_` on an otherwise marker-only row turns it into a divider immediately (Enter also accepts three or more); ` ```lang ` plus Enter makes a code block with that language and puts the caret in the code surface. Full-width numbering markers (`１．`, `①`) and periods are recognized without switching IMEs. The slash menu can convert the current row to a paragraph, numbered item, or heading in place.
- **Divider caption.** A divider can be a bare rule or carry one sentence—the caption is the row's body, searchable and exportable; an empty divider is removed by backspace from the next row, while a captioned one is not.
- **Inline highlight.** Besides the toolbar button, Markdown `==highlighted text==` is parsed as highlight in paste, templates, and the machine API.
- **Document mode.** Focus any block as a single root and document mode lays it out at a readable width—paragraphs, sectioned headings, list markers, block markers on hover. `⌘⇧O` toggles it for that root without changing a byte; converting an existing outline to paragraphs/headings goes through the explicit, undoable "Convert to document (this level)".

## Math

Inline math is `$a^2 + b^2 = c^2$`; a block formula starts with `$$` plus Enter. A math block follows the same "row + body" shape as code and images: the row is a title, the body is typeset by KaTeX, clicking the body opens the source, and leaving it restores the typeset view. The source remains plain text, so copying, search, and undo still see one copy. Math blocks use a Σ structural face.

## Paste and Markdown

A normal paste imports structure: rich text copied from a web page lands as headings, lists, and quotes, and plain text that repeatedly demonstrates Markdown grammar across the whole payload (paired fences, runs of headings and lists, a leading title) becomes a block tree too; a lone `#` or list item stays literal.

Strong inline pairs (`**bold**`, `~~strike~~`, `==highlight==`, inline code, `[text](link)`) render on default paste, while code lines, multiplication, and snake_case are left alone. Markdown tables, HTML tables, and TSV copied from spreadsheet software land as an **outline table** container with the table view activated in the same step: headers are direct children, and a column is that child's children.

Paragraphs land as nestable outline blocks by default; pasted into a document-mode root they become prose paragraphs. `⌘⌥V` always pastes as Markdown, and "Paste as plain text" forces literal text. URLs in the settled text become links.

## Block kinds

- **Callout** is a row container with seven tones and user-created types.
- **Code block** shows its language in a badge, reads by default, and edits in place when clicked; switch the language to Mermaid and it draws a diagram.
- **Math block** is a title plus a formula body.
- **Divider** owns one row and can carry a caption.
- **Image block** owns a whole row: the row is the caption, the body is the image, foldable from the row head and resizable from the edge; hovering or focusing it reveals a toolbar in the top-right corner (fold the body, add a caption, work with text inside the image) without occupying the text column. The caption occupies a row only when the author wrote something—new images no longer use the file name as a title. Click the image in the body to open the full-screen viewer: wheel or toolbar buttons zoom (wheel around the pointer, buttons around the center), drag pans freely, ←/→ or R rotates in 90° steps, double-click toggles fit vs 1:1, and 0 resets; closing (click the backdrop or Esc) and reopening resets the view.
- **Image import format.** Imported images are stored byte-for-byte by default. Under Settings → Interface → Image import, "Compress new static images to AVIF" opts into lossy AVIF encoding for future static PNG / JPEG / WebP imports (alpha and orientation preserved): the AVIF is stored only when strictly smaller, the original is not kept, and the stored MIME and content hash are those of the AVIF. GIF, APNG, animated WebP, AVIF, SVG, and existing images are left unchanged; encoding failures or larger results fall back to the original.
- **Book cards.** Paste a PDF or drag in an EPUB and it becomes a book card (the block face shows the format), picking up its title on the way in (EPUB metadata, PDF file name). Click the card for the reader: table of contents, three font sizes, progress kept only on the device. In a PDF you can marquee a region: excerpt the image with its citation, or excerpt only the recognized text—both carry the region source and keep the marquee intact; copying text preserves original line breaks. Select a passage and click "Excerpt" in the bubble to create a new block with a source; the "original" chip at the line end jumps back and flashes the highlight, turning grey with an explanation if the book is deleted. `{asset: 'book'}` queries all books.
- **Any file.** Dropping or pasting a file with a real path asks "Copy into library" or "Link (keep out of library)"; images, videos, audio, PDFs/EPUBs open in their own bodies, while other bytes become file cards with name, type, size, "Open", and "Export a copy…". Reference cards and library assets can be converted into each other, each as one undo.
- **Clean up unused assets.** "Clean up unused assets" in the command palette (Diagnostics category) and the debug menu scans the whole library—including blocks not currently loaded and the trash—against the asset index, then asks for confirmation with the count and reclaimable size. Confirming permanently deletes unreferenced library assets (disk bytes, index rows, and OCR text) and reports how much was freed; assets still referenced by any block or property, including trash and any property value whose shape is an internal asset hash, are kept. External links and files outside the library are never touched; undo entries from the current session that still point at a deleted asset will show it as missing if undone.

## Local media and video

After authorizing one or more root folders in Settings, "Reference local file (keep out of library)" turns images, videos, PDFs, and EPUBs on disk into reference blocks—only the path is registered, bytes are never copied.

- Videos get a player surface: "Take a note" pauses first, then creates a child block with a time anchor under the current block; the source chip at the line end reads `mm:ss`, and clicking it jumps back to that moment.
- When a root is offline, a file has moved, or access is denied, the row keeps its old face, states what happened, and offers retry / relocate folder / relink in place, as one undoable action.
- Large files are streamed into the library by path, so the renderer never touches the whole payload; type sniffing reads only the file header.
- Media walls, transcription, frame capture, and drift notices are deliberately not built; SMB credentials and a global root-management screen are also deliberately out of scope.

## Screenshots and sharing

The block menu can **copy a block as an image**: the block is exported as one image in its current presentation — blocks folded on the page stay folded, an active filter keeps only its matching rows, and an active view (table, cards, and so on) is exported as that view — ready to paste straight into a chat. Select several blocks and the same command exports the whole group as one image; exporting from the command palette still uses the current page.

## Organization and properties

A block can belong to several tags. There are seven property types: text, number, date, switch, option, reference, and attachment; focusing a block opens its property bar. The read-only property line under a block shows only values that exist; empty declarations stay visible in editing surfaces. Options carry their own icon and color, and multi-values show as chips.

- **Under-block fields and identity face.** Summarized values hidden behind `+N` take no row height; when a block has no icon or color of its own, it borrows only the first tag's face, and colored tags fill the block marker ring in tag order up to four segments (the rest stay on the row chips).
- **Tags don't crowd the text.** At most two chips sit at the line end; the rest fold into a count—open it and you get the same chips as in the line, able to configure fields and remove membership.
- **Fields and directories.** Fields, sorting, and grouping—the lists that grow—are searchable pickers. A tag's own property section supports drag reordering and per-declaration show/hide, and a tag can nominate a single-value select as the representative icon for its members.
- **Retargeting.** When references point at the wrong target, "Retarget…" in the backlink and member headers moves the whole set in one undo, optionally narrowed to the current filter.
- **Alias rows.** Each alias in the name section is an inline input: rename directly, drag the left handle to reorder (first row is the primary name), or delete. Adding a name shows it as soon as you press Enter; renaming to a taken name is rejected with the owner named; dragging to the top makes it primary.
- **Tags copy and drag.** `⌘C` copies a block tag (optionally with its value), `⌘V` attaches it to selected blocks; or drag the tag chip onto another row—the original stays, an existing value on the target is not overwritten, and the batch is one undo. `@` lists pages, tags, and blocks (a page-tag block is shown as a page), and `#` lists tags plus pages (picking a page promotes it to a tag in the same transaction; an exact name match stops offering a separate "new tag" row).
- **Text dye and reference inheritance.** A block's color can paint only its face or also its text. The "Text dye" row in block config and the property panel offers Off / this block's text / this block and children for ordinary blocks, and additionally Off / member text / members and children for tags. Color inheritance follows an explicit policy: a source block has an "Inherited by referencers" switch; a transitive reference block (whose body is a single reference) has a three-state "Expand through transitive references" control (follow source / force on / force off), shown only when there is a hop. Property panel, block config popover, and the child display menu read and write the same state through the same commands.
- **Deleting options.** Deleted options don't vanish immediately: the definition page lists blocks still using them, and permanent deletion requires zero references. New libraries name their directory after the library; overly deep paths are rejected instead of silently moved.

## Computed properties

A property value need not be typed. The definition page's "Source" connects a property to one of four sources:

| Source | Where the value comes from |
|---|---|
| Manual | You fill it in |
| Rollup | Aggregate child blocks: direct children or all descendants, optionally expanding through blocks whose body is just a single reference; count / sum / average / min / max, with optional conditions |
| Ratio | Give numerator and denominator conditions over the same domain for a 0–1 share |
| Formula | Write an expression over other properties on the same block: arithmetic, time differences, rounding; durations pick their unit automatically (minutes / hours / days) |

Number properties also choose a **style** (bar / ring / dots) and a **target** (a constant, or another property such as planned hours), so a line like "3 / 8 done" draws itself. Rollups and formulas are computed at read time: queries, sorting, grouping, the inspector, and tables all read the same answer, and a formula may reference another formula or rollup—cycles are rejected on the spot.

## Automation

An automation is a block that reads "if … then …". Triggers can be manual, a property change, a tag being added or removed, a new child under a block (limited to direct children if you wish), or "when today's or a future journal day appears".

- **Conditions and actions.** "If" uses the same condition language as queries to circle up targets; "then" is a small closed set of built-in actions: set/clear a property, add/remove a tag, insert a child, move, set an icon, insert template text. One rule can hold **several branches**, first match wins.
- **Template text.** "Insert text at caret" and "Insert template under target" share one Markdown compiler. Templates recognize five tokens—`{{now}}`, `{{today}}`, `{{selection}}`, `{{clipboard}}`, `{{cursor}}` (`now`/`today` accept date formats)—and the output becomes blocks, not necessarily plain text. `{{cursor}}` sets the caret and preserves surrounding spaces; write `{{{{` for a literal `{{`.
- **Manual runs.** Run against several selected blocks; pin the ones you use most to the top of the command palette or add them to the slash menu (a switch in the automation body; rules without a manual trigger are greyed out or absent); option cycling can be limited to a whitelist. Time values have three sources (run time / a property / a literal) and support relative offsets plus arithmetic; the editor filters out uncomputable combinations by type.
- **Transactions and undo.** A whole run is one transaction; failures roll the entire batch back; the run is one undo.
- **AI branches.** A branch can hand off to an AI recipe: a manual run opens step review; an event-triggered run shows a confirmation card first.

## AI

Desktop can talk to your own model service: add a config in Settings → AI assistant → Providers (OpenAI-compatible base URL, model, key). The key goes into the system keychain and is used only in the main process, never returned to the renderer; model configs belong to this machine, not to the library, and never sync. Right-click a block for the AI submenu: **pick icons** (by meaning, falling back to an emoji) and **tidy into reviewable steps**.

![The AI submenu in the block menu: pick icons or tidy into reviewable steps; nothing is written until you approve](../shots/overlay-AI菜单.png)

AI never writes directly. A step proposal is a "current → proposed" table: existing values are kept by default and only overwritten when you check them; right before writing, the same check runs again, and if the library changed without your consent the whole batch is skipped. Once approved, it is still one transaction and one undo. Approved steps can be **saved as an ordinary automation**, which then runs them as written without asking the model again.

An **AI recipe** decides what the model reads and how it is asked. Output splits by consumer: executable steps, or plain text (summaries, rewrites) that you can copy or insert as a trailing child block. You choose which reads to include (body / children / candidate directories), properties, and budget. The prompt can be assembled structurally (role / task / constraints / output) or switched to a **complete prompt** mode with separate system and user parts (`{{blocks}}`, `{{candidates}}`, `{{properties}}` are the closed variable set). Built-in recipes can be copied and edited, and a copy is enabled immediately; event-triggered rules list exactly which blocks and content will be sent and call the model only after you click. With no config you get one actionable hint.

**Desktop assistant.** The assistant button at the right side of the editor's second-row head (`#center-head`, left of the draggable command bar) opens an independent right-edge panel; the command palette's "Assistant" is the same entry. Web builds do not create the assistant button. It starts with the current page's direct body blocks as material; drag a selected block group into the composer or use `@` / `#` to add material. The panel adds session-only reasoning levels, a Notes-only / Collaborative editing permission switch, read-only Q&A attachments with a one-shot external-send confirmation, and single-batch review, apply, and one undo. Clicking the head button again collapses the panel without destroying the session; click again to restore it.

## Views and queries

The direct children of a page (or any block) can be shown in eight ways: outline, table, outline table, cards / board / gallery, calendar, mind map, and tabs. Query results switch among outline, table, cards, and calendar.

- **Table** turns properties into columns with in-cell editing.
- **Outline table** lays the tree out by position—headers are direct children, a column is a child's children, and rows and columns are derived entirely from structure.
- **View options.** Each view's options panel gathers sorting, filtering, grouping, and display; in the right-click menu, "View" and "View options" each open a submenu without dismissing the current one, and child levels share the parent menu's width. The property drawer has a "View" page with the current view, management menu, and the same options panel.
- **Reading and drilling.** Card grids can pin a fixed number of columns; gallery cards can hide their title and never invent "Untitled" when there is no caption; covers are always fully contained and only the ratio preset changes the cell shape. The calendar has year/month/week/day scales—the year view prints counts and monthly totals, clicking a year, month, or day drills down, and clicking the header date jumps to any date × scale. Overlapping all-day spans split into tracks automatically; time bars always show start, end, and duration.
- **Calendar card and journal sections.** The calendar card's month label opens a month/year quick jump (12 month cells → year switch to a decade grid → pick a year back to months → pick a month to land; footer "back to this month"). Calendar dots mark only days that actually have content; clicking an unwritten day opens a read-only empty-day shell without writing, and only clicking its write slot materializes it. The journal flow sizes its window to the viewport—a heavy day loads one day, short days load until the viewport is covered, and scrolling appends earlier days with no fixed day cap. Past days that are only referenced (not materialized) appear as read-only empty-day sections in date order (future references stay out of today's flow), with their own backlink mount area; clicking the write slot turns one into a real day in place.
- **States.** While data loads, a pending state is shown instead of half-computed numbers; query errors appear as their own error row rather than being painted as "no matches". Mounted panels in the dock area keep their tab row on one line—tabs scroll horizontally while the count and view controls stay pinned on the right—and show no empty-state sentence when a panel is empty (the count already says 0). Today's panel and a focused day's panel have no collapse state, while past days and dock windows keep a one-line summary; returning to the journal flow loads the whole visible window before drawing so fold summaries don't shift the days below.
- **Condition tree.** One condition per line, reading like a sentence; nothing is written until you click Apply; IME composition is not interrupted by repaints.

![Condition tree: one condition per line, reading like a sentence; nothing is written until you click Apply](../shots/query-条件树.png)

## Windows and tabs

The top bar is a window strip: the left cell matches the left dock's width and holds the fixed left-dock toggle first (not part of the entry order, reachable even when the dock is closed), followed by the draggable left tools area (Back/Forward by default). The middle cell is the **window-level entry bar** with left and right segments (left segment defaults to Search/Today/Command palette, right segment to Settings) plus conditional sync/update status. The rightmost cell only reserves the native window-control safe area and holds no buttons. The bar draws icons only (names live in hover tips and accessible labels); pinnable entries also include icon commands, block shortcuts, manual automations, and AI recipes (missing targets are greyed out); slot tiles drop their two-character glyph when the entry has an explicit icon. Drag to reorder, move between the left and middle sections, or drop into a group; groups support rename, custom icon or automatic first-member icon, dissolve, and remove as a whole, and slot tiles can be dragged onto the bar including the left section. Overflowing tail entries fold into "More" without scrolling or shrinking hit targets. The center column's own head (same height and baseline as the dock tab rows) holds tabs, `+`, all-tabs, the current-screen filter, the assistant button, and the right-dock toggle.

The slot head no longer has "Add card" or "Collapse all" buttons: right-click a blank area inside a slot for Add card, Collapse all cards, and Expand all cards, affecting only that side's current tab; card and tile context menus keep their own actions. The matching keyboard commands remain.

The tab context menu is an object menu: rename tab, close in bulk, pin (so bulk close leaves it), open in the right dock, copy its link, and middle-click close all share one path. A tab can carry a custom display name: choose "Rename tab…" from the context menu or double-click the tab title, edit in the input popover (prefilled and selected; Enter saves, Esc cancels), and submit an empty value to clear the override and fall back to the default name (page/block name, journal feed, or surface name). The custom name is a session-only override on that tab—it never renames the underlying page or block, stays in place if the underlying page is renamed, shows in the tab strip, tooltip, accessible label, and the all-tabs list, and the original address still matches tab search; closing the tab or switching libraries clears it. Menu width comes in three sizes (compact / standard / wide); long row explanations move into an ⓘ hover tip so the decision name and current state never truncate each other. Object menus no longer inherit the search panel's default width.

**Boss key (quick hide).** In the desktop app a global shortcut — `⌘⌥B` on macOS, `Ctrl+Alt+B` on Windows/Linux — hides all visible Qua windows even when the app is in the background; windows are only hidden, not destroyed, so pending edits still flush. Pressing it again shows those windows and focuses the one that had focus; windows that were already minimized stay minimized. Change it under Settings → Shortcuts → Global shortcut (a device preference, not synced with the library). If the system or another app owns the combination, the row reports that the key is not active and the previous shortcut stays registered. Not available in the web demo.

**Background resident.** On desktop, turn it on explicitly in Settings → Interface → Background resident (off by default, no launch at login). When enabled and a system tray is available, closing the last remaining window hides it to the tray instead of destroying it (the window stays live and still flushes); with other windows open, closing one window closes normally. Click the tray icon or choose Show window to restore; the tray menu only has Show window and Quit completely, and quitting goes through the normal flow that waits for pending saves first. It never runs AI in the background. If the tray is unavailable or fails to create, the window is not hidden, the setting stays off, and a notice is shown; turning it off restores hidden windows before removing the tray. Removing a library and other programmatic closes bypass hiding. Not available in the web demo.

The entry bar and its groups can also be dragged into the left/right dock: hovering shows a precise before/after line (empty docks keep an end line), duplicates are `no-drop` with a message, and a whole group and a dock tray convert as one unit; right-click offers Move to left/right side depending on the current side.

## Batch actions

Query results can be handled in bulk: a hover selection column on the left of tables and a tri-state header select, `Shift` for ranges, corner checkboxes on cards, and the existing block selection in outlines. A batch bar appears above the results (N selected · actions · ×) with value (add/remove tags), produce (copy text/references), and structure (delete) groups; deleting asks once for the combined cost and every action is a single undo.

## Search

Desktop full-text search runs on a SQLite index (Chinese word segmentation + pinyin full/initial forms with optional spaces, plus OCR text from images); `⌘K` finds blocks and lets you preview and edit hits in place. `⌘P` opens the command palette, and every command's keybinding can be changed in Settings—the keybinding table is searchable by command or action name, and a manual automation can deep-link from its key cell. Directory pickers search all of a block's addresses, not only its primary name; multiple terms AND within a single name.

The funnel in the center column's head filters the current screen: a status summary stays visible, candidates and applied chips live apart, clicking a candidate adds it and clicking again removes it; include chips can switch between AND (all must match, the default) and OR (any may match) and the rows recompute immediately, while excludes always keep their "must not match" precedence; the mode lives in the condition tree, so reopening the panel, switching pages, and saved presets keep it. Saved presets travel with the library, and clicking an applied preset again clears it. Search results are flat rows with two-line snippets, and when a hit comes from a reference anchor, a tag, a property, or a file name, the row shows where it matched instead of an empty snippet. Pages and tags are ranked in the Tags and pages group above ordinary blocks no matter whether the hit came from a name, body, property, or tag; ordinary named blocks, instance records, and field definitions are not treated as pages or tags. Bookmark frequent queries as library-level saved searches. A query error shows its own error row instead of "no matches". The journal date label format is configurable in Settings and affects presentation only.

**In-page find `⌘F`** (separate from whole-library full-text search `⌘K`): matches only what the current view already shows readably—body text, visible reference names, tags `#name`, link text, file chips, math source, and OCR text inside images—with no index, ranking, or cross-line matching. Default is case-insensitive literal matching, with case-sensitive, whole-word, and regex toggles (an invalid regex reports an error instead of posing as "no results"); Enter goes to the next hit, `⇧Enter` to the previous. Content folded behind `+N` (extra tags, hidden under-block property rows, extra multi-value chips, asset thumbnails, hidden OCR slots) is revealed without reflow: a fixed-position callout shows the current hidden hit and the count badge marks hidden matches; opening a `+N` list does not tear down the find bar, and matches inside the list are highlighted too. The find bar is a persistent tool layer: Esc first closes whatever is on top of it (list/menu/panel), then closes find and returns focus to the input; switching pages clears it. Inside a code block, `⌘F` still belongs to the code editor's own in-block search.

## Export and interop

"Copy as Markdown (outline / document)" in the command palette projects the current block to Markdown on the clipboard: outline mode is a heading plus nested bullets, document mode only turns nodes with children into headings, child pages become links, and blocks with a special body (page, tag, mirror, query, math, table…) still carry their children along. "Copy block link (cross-library URL)" in the block menu hands you a `qua://` address that carries the library's identity, so it can open a block in **another library**: one click switches the app to that library and jumps to the block. The library part is the logical library id, not a local folder id, so copies of the same library on different machines still resolve to the right block. Default block copy is plain-text outline; tables and structured paste round-trip through HTML payloads.

## Machine API

Settings → Machine API opens a loopback-only endpoint (`POST /v1/invoke`) with a Bearer token that lives only on this machine and can be rotated in Settings. Three commands for external programs: insert Markdown by block name (tags and property values in the same transaction), find blocks by condition, and explicitly create a global property definition. External writes run through the same transactions but **never enter ⌘Z**; idempotency keys come from the caller. The full contract is in [`docs/机器接口-API.md`](机器接口-API.md) (Chinese).

## One chunk of content, several readings

The outline is the default shape, not the only one. The direct children of a page (or any block) can be read another way, and the configuration lives on that block itself: **how a block is read is its configuration, not its type.**

A table turns properties into columns with in-cell editing; an outline table lays the tree out by position; a board groups cards by a property value and dragging a card changes its value; a gallery is another face of the same records (cover + title + chosen properties); the calendar places dated blocks on days; the mind map spreads children into branches, and clicking a node jumps to that block; tabs show one child at a time.

Switching views never rearranges content, and changing a view never touches data. The same block stays visible in the body, in a dock window, and in the mount area—same content, same configuration.

![Mind map: the root sits in the middle and branches spread to both sides; nodes are the blocks themselves, click to jump there](../shots/view-思维导图.png)

## Links, references, and hover preview

Hover any block reference to preview that block; click in to edit. Hold `Shift` and the same surface swaps to its backlinks in place; the little backlink badge also previews on hover. `Shift+click` opens a window in the side dock, `⌥+click` opens the **referenced block's** property drawer; a reference's own details live in its right-click menu under "View details". The first level of an inline reference context menu includes "Rename display name…".

A date reference to an unwritten day is not dangling: hovering it shows that day's start preview (date header, "not written yet", backlinks, and a write entry, with zero writes), clicking opens an empty-day shell, and clicking the write entry/slot materializes it and focuses the first row; once the day is written, the reference and backlinks attach automatically by derived id. A link atom's right-click menu can "Fetch title", letting the main process fetch the page title and rewrite only that link's display text (one undo). Under Settings → Interface → Link pasting, "Fetch page titles when pasting links" (off by default) also fetches the title when the clipboard itself is a single link (a whole URL or a browser-copied link) and replaces its display text in the background, with fetching/result toasts; URLs inside pasted text keep the normal paste path without fetching titles.

## Sync and backup

The desktop app can sync a library to your own S3-compatible bucket: end-to-end encrypted content, per-cell conflict resolution, snapshots and restore copies, and asset sync. You bring your own bucket and keys. First-generation sync still awaits validation against a real bucket; automatic sync, key rotation, and automatic asset GC are not built (manual cleanup of unreferenced assets is available from the command palette and debug menu). Copying the whole library directory is always a complete local backup.

See [Data and backup](data.md) for details.
