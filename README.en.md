# Qua

A desktop outliner built for notes you'll write once and use again and again.

**[中文 README](README.md)** · The interface comes in Chinese and English; it follows your system language by default and can be switched in Settings.

In Qua, every line is an independently actionable block: tag it, give it properties, reference it from anywhere, drag it into a table or board to rearrange it, or mirror it onto multiple pages. Change it in one place and every place it appears updates in sync—content never gets locked inside the page where you wrote it.

![Qua's default interface: the body is an editable tree of blocks, with toggleable side docks on both edges](shots/readme-hero-en.png)

---

## Quick start

**Desktop**: download the latest `.dmg` (Apple Silicon) or `.exe` (Windows x64) from [Releases](https://github.com/hqweay/qua/releases/latest). The installers are unsigned: on macOS, right-click → Open if Gatekeeper blocks the first launch; on Windows, click More info → Run anyway if SmartScreen blocks it.

**Browser**: [qua.leay.net](https://qua.leay.net/) opens and writes immediately, with data kept in your own browser. It is the same app in a reduced form: no SQLite full-text search, sync, AI, reader, external media or machine API. For real use, install the desktop app.

### About the beta

- **Upgrades migrate the data format automatically.** This release keeps the library schema at **v26** (same as beta.25), so upgrading from beta.25 does not trigger a migration. Upgrading from an older release migrates first and writes a full-library snapshot to `backups/`; migration aborts if that snapshot fails. For extra safety, copy the whole library directory ("Documents/Qua") before upgrading.
- File import/export is not ready yet; Markdown can be copied to the clipboard from the command palette (and from a block selection). PDFs and EPUBs can be dragged in as book cards; JSON round-trip export is still next.
- The app checks for updates every 4 hours in the background and shows a red dot in the header; Settings → About can check manually.
- If you run into problems, open an [issue](https://github.com/hqweay/qua/issues).

---

## What makes it different

There are no rigid boundaries between pages, daily notes, tags, and views: a page can be a member of a tag, appear in three query results, and be referenced from another page—all different uses of the same content, not three copies.

- **One block, many places.** Mirrored, pinned into a dock window, or surfaced by a query—it's the same block everywhere, editable in place. Deletion is reversible: blocks go to the trash, and restoring brings back names, properties, and incoming references.
- **Values can be filled in or computed.** A property can be typed, aggregated from child blocks, expressed as a ratio, or calculated from other properties on the same block. Nothing is stored twice: change the source and the value follows.
- **Values are separate from categories.** Tags categorize, fields hold values. A tag declares fields for its members (order and visibility included), and each member fills them independently; a tag can also nominate a single-value select whose current icon represents member instances inline.
- **Views are separate from data.** The same content can be read as an outline, table, outline table, board, gallery, calendar, or mind map; switching views never rearranges your data.
- **Outline and long-form are two readings.** When a block is focused as a single root, document mode lays it out as readable-width prose: paragraphs, headings, and numbering live on the rows without changing the data; back in the outline it is the same tree. ⌘⇧O toggles it.
- **Look before you leap.** Hover any block reference to preview that block; click in to edit. Hold Shift and the same surface swaps to its backlinks in place.
- **Names are separate from the body.** Page and tag names are addresses; the body is a description. References always show the target's current name.
- **A library is just a folder.** No Qua account or hosted service; sync writes to your own S3-compatible bucket, and copying the folder is still a complete local backup.
- **AI proposes, never writes directly.** The model produces reviewable steps or a piece of text you can copy; writes still go through the same commands, transactions, and undo. A recipe changes how the model is asked, not how results are written.
- **Books are bytes; excerpts are references.** PDFs and EPUBs enter the library as asset blocks and pick up their title on the way in; selecting a passage or marqueeing a region creates an ordinary block whose body is the quote and whose source lives in one slot. Drag an excerpt anywhere and it keeps its provenance; the source chip jumps back to the original text. A region can be excerpted with its image, or as recognized text only.
- **Local media is referenced, not copied.** Authorize a folder and images, videos, and books are linked by path; when a file moves or its drive goes offline, the row keeps its face, explains the state, and offers a relink action.
- **Text inside images is searchable.** The desktop app runs OCR locally; recognized text becomes a derived source on the asset and enters the full-text index—it never rewrites the block body or changes the block tree.
- **Local programs can write too.** The machine interface lets browser extensions and other local programs insert and find blocks by name, through the same commands but outside your undo history; tokens stay on this machine and the endpoint binds to loopback only.

The model is documented in [`docs/模型-一切皆块.md`](docs/模型-一切皆块.md) (Chinese); you don't need it to use Qua.

---

## What you can do

**Write.** The body is an editable tree of blocks. Bold, italic, highlight, inline code, and colors travel with the text; `[[references]]`, `#tags`, `@names`, links, and images are self-contained inline units, so adding or deleting them never damages nearby characters. Select text to add a **note** (comments follow the text). Cross-block selections move, delete, and indent as one group; `⌘⇧A` selects all blocks on the current screen, and `⌘A` widens the selection by containment. Several markers turn a line into a block while you type: `>` (or `》` / `＞` under an IME) plus a space makes the line a quote; `# ` makes a heading, `1. ` a numbered item, `- ` a list item; three `-`, `*`, or `_` plus Enter makes a divider; and ` ```lang ` plus Enter makes a code block with that language, with the caret dropping into its code surface. The slash menu can also turn the current row into a paragraph, numbered item, or heading. Full-width list markers (`１．`, `①`) and the ideographic full stop are recognized too, so you can keep the IME on.

Long-form writing gets its own reading mode: focus any block as a single root and **document mode** lays it out at a readable width—paragraphs, sectioned headings, list markers, block markers on hover. `⌘⇧O` toggles document mode for that root without changing a byte; an existing outline becomes paragraphs/headings through the explicit, undoable "Convert to document (this level)".

**Math.** Inline math is `$a^2 + b^2 = c^2$`; a block formula starts with `$$` plus Enter. A math block follows the same "row + body" shape as code and images: the row is a title, the body is typeset by KaTeX, clicking the body opens the source, and leaving it restores the typeset view. The source remains plain text, so copying, search, and undo still see one copy.

**Paste.** A normal paste imports structure: rich text copied from a web page lands as headings, lists, and quotes, and plain text that repeatedly demonstrates Markdown grammar across the whole payload (paired fences, runs of headings and lists, a leading title) becomes a block tree too; a lone `#` or list item stays literal. Strong inline pairs (`**bold**`, `~~strike~~`, inline code, `[text](link)`) render on default paste, while code lines, multiplication, and snake_case are left alone. Markdown tables, HTML tables, and TSV copied from spreadsheet software land as an **outline table** container with the table view activated in the same step: headers are direct children, and a column is that child's children. Paragraphs land as nestable outline blocks by default, and as document paragraphs only when pasted into a document-mode root. `⌘⌥V` forces Markdown paste unconditionally, and "Paste as Plain Text" forces literal. Bare URLs in pasted text become links.

**Block kinds.** A callout is a row container with seven tones and user-created types. A code block shows its language in a badge, reads by default, and edits in place when clicked; switch the language to Mermaid and it draws a diagram. A math block is a title plus a formula body; a divider owns one row and has no text. An image block owns a whole row: the row is the caption, the body is the image, foldable from the row head and resizable from the edge; hovering or focusing it reveals a toolbar in the top-right corner (fold the body, add a caption, work with text inside the image) without occupying the text column. The caption occupies a row only when the author wrote something—new images no longer use the file name as a title. Paste a PDF or drag in an EPUB and it becomes a book card (its gutter shows the book's format face) and gets its title automatically (EPUB metadata, PDF file name); click into the reader for a table of contents, three font sizes, and device-local progress. A PDF also supports marqueeing a region: excerpt it with the image plus a reference, or as recognized text only—both keep the marquee as their source, and copying text keeps the original line breaks. Selecting a passage and choosing "Excerpt" creates a new block with its source in a slot; the "Original" chip at the line end jumps back and flashes the passage, turns grey when the book is gone, and never disappears silently. In the condition language, `{asset: 'book'}` queries every book directly.

**Local media.** After authorizing one or more root folders in Settings, "Reference local media" turns images, videos, PDFs, and EPUBs on disk into reference blocks—only the path is registered, bytes are never copied. Videos get a player surface: "Take a note" pauses first, then creates a child block with a time anchor under the current block; the source chip at the line end reads `mm:ss`, and clicking it jumps back to that moment. When a root is offline, a file has moved, or access is denied, the row keeps its old face, states what happened, and offers retry / relocate folder / relink in place, as one undoable action. SMB credentials and a global root-management screen are deliberately not built.

**Screenshots and sharing.** The block menu can **copy a block as an image**: the block, its children, and its current presentation are exported as one image you can paste straight into a chat. Select several blocks and the same command exports the whole group as one image; exporting from the command palette still uses the current page.

**Organize.** A block can belong to several tags. There are seven property types: text, number, date, switch, option, reference, and attachment; focusing a block opens its property bar, with empty fields folded into one line. Options carry their own icon and color, and multi-values show as chips. Many tags no longer squeeze the text: at most two chips sit at the line end, the rest fold into a count—open it and you get the same chips as in the line. Fields, sorting, and grouping—the lists that grow—are searchable pickers. A tag's own property section supports drag reordering and per-declaration show/hide, and a tag can nominate a single-value select as the representative icon for its members. When references point at the wrong target, "Retarget…" in the backlink and member headers moves the whole set at once, as one undo. Tags themselves can move: ⌘C copies a block tag (optionally with its value) and ⌘V applies it to selected blocks, or you can drag a tag chip onto another row—the source keeps it, existing values are not overwritten, and the batch is one undo. The left dock's Directory has four faces (pages / tags / properties / automations), the first two accept dropped blocks, and all four create by name. Deleting an option is staged: the definition page lists the blocks still using it, and only zero references allow purging. New libraries get a folder named after the library; paths that are too deep are rejected instead of silently relocating.

**Compute.** A property value need not be typed. The definition page's "Source" connects a property to one of four sources:

| Source | Where the value comes from |
|---|---|
| Manual | You fill it in |
| Rollup | Aggregate child blocks: direct children or all descendants, optionally expanding through blocks whose body is just a single reference; count / sum / average / min / max, with optional conditions |
| Ratio | Give numerator and denominator conditions over the same domain for a 0–1 share |
| Formula | Write an expression over other properties on the same block: arithmetic, time differences, rounding; durations pick their unit automatically (minutes / hours / days) |

Number properties also choose a **style** (bar / ring / dots) and a **target** (a constant, or another property such as planned hours), so a line like "3 / 8 done" draws itself. Rollups and formulas are computed at read time: queries, sorting, grouping, the inspector, and tables all read the same answer, and a formula may reference another formula or rollup—cycles are rejected on the spot.

**Automation.** An automation is a block that reads "if … then …". Triggers can be manual, a property change, a tag being added or removed, or a new child under a block (limited to direct children if you wish); "if" uses the same condition language as queries to circle up targets; "then" is a small closed set of built-in actions: set/clear a property, add/remove a tag, insert a child, move, set an icon, insert template text. One rule can hold **several branches**, first match wins; a manual run can target **several selected blocks**, and the ones you use most pin to the top of the command palette; option cycling can be limited to a whitelist. Time values have three sources (run time / a property / a literal) and support relative offsets plus arithmetic; the editor filters out combinations it cannot compute. A whole run is one transaction that rolls back on failure, and one undo. **Text actions** insert a template at the caret: the template recognizes only `{{now}}`, `{{today}}`, `{{selection}}`, `{{clipboard}}`, and `{{cursor}}`, and the result goes through the Markdown block builder—so it can produce structure, not just one line of text. A branch can also hand off to an **AI recipe**: manual runs go through proposal review, and event hits show a confirmation card before any request is sent.

**AI.** Desktop can talk to your own model service: add a config in Settings → AI (OpenAI-compatible base URL, model, key). The key goes into the system keychain and is used only in the main process, never returned to the renderer; model configs belong to this machine, not to the library, and never sync. Right-click a block for the AI submenu: **pick icons** (by meaning, falling back to an emoji) and **tidy into reviewable steps**.

![The AI submenu in the block menu: pick icons or tidy into reviewable steps; nothing is written until you approve](shots/overlay-AI菜单.png)

AI never writes directly. A step proposal is a "current → proposed" table: existing values are kept by default and only overwritten when you check them; right before writing, the same check runs again, and if the library changed without your consent the whole batch is skipped. Once approved, it is still one transaction and one undo. Approved steps can be **saved as an ordinary automation**, which then runs them as written without asking the model again.

An **AI recipe** decides what the model reads and how it is asked. Output splits by consumer: executable steps, or plain text (summaries, rewrites) that you can copy or insert as a trailing child block. You choose which reads to include (body / children / candidate directories), properties, and budget. The prompt can be assembled structurally (role / task / constraints / output) or switched to a **complete prompt** mode with separate system and user parts (`{{blocks}}`, `{{candidates}}`, `{{properties}}` are the closed variable set). Built-in recipes can be copied and edited, and a copy is enabled immediately; event-triggered rules list exactly which blocks and content will be sent and call the model only after you click. With no config you get one actionable hint.

**Read.** The direct children of a page (or any block) can be shown in eight ways: outline, table, outline table, cards / board / gallery, calendar, mind map, and tabs. Query results switch among outline, table, cards, and calendar. A **table** turns properties into columns with in-cell editing; an **outline table** lays the tree out by position—headers are direct children, a column is a child's children, and rows and columns are derived entirely from structure. Each view's options panel gathers sorting, filtering, grouping, and display; in the right-click menu, "View" and "View options" each open a submenu without dismissing the current one. Card grids can pin a fixed number of columns; the calendar has year/month/week/day scales—the year view prints a count in each cell and a monthly total at the end of each row, and clicking a year, month, or day drills into the next scale; clicking the date in the header is a jump to any date at any scale. Overlapping all-day segments split into lanes, and time bars keep their start, end, and duration. The property drawer gained a "View" page with the current view, its management menu, and the same options panel. Gallery cards can hide their title; with no authored caption and only a cover, Qua no longer invents "Untitled"; covers always use `contain` and are never cropped—the ratio preset only shapes the cell. While data loads, the view shows a pending state instead of a half-filled number.

**Windows and tabs.** The tab context menu is an object menu: close in bulk, pin (so bulk close leaves it), open in the right dock, copy its link, and middle-click close all share one path. Menu width comes in three sizes (compact / standard / wide) so object menus no longer inherit the search panel's default width.

**Batch.** Query results can be handled in bulk: a hover selection column on the left of tables and a tri-state header select, `Shift` for ranges, corner checkboxes on cards, and the existing block selection in outlines. A batch bar appears above the results (N selected · actions · ×) with value (add/remove tags), produce (copy text/references) and structure (delete) groups; deleting asks once for the combined cost and every action is a single undo.

![Condition tree: one condition per line, reading like a sentence; nothing is written until you click Apply](shots/query-条件树.png)

**Find.** Desktop full-text search runs on a SQLite index (Chinese word segmentation + pinyin, including text recognized from images by OCR); `⌘K` finds blocks and lets you preview and edit hits in place. `⌘P` opens the command palette, and every command's keybinding can be changed in Settings—the keybinding table is searchable by command or action name, and a manual automation can deep-link from its key cell. The funnel in the header filters the current screen: a status summary stays visible, candidates and applied chips live apart, clicking a candidate adds it and clicking again removes it; saved presets travel with the library. Search results are flat rows with two-line snippets, and when a hit comes from a reference anchor, a tag, a property or a file name, the row says where it came from instead of showing a blank line. Click the bookmark icon to save a common query as a library-state bookmark. Query errors appear as their own message instead of being drawn as "no matches". The journal date label format is configurable; it only changes presentation, never the date content.

**Export and interop.** "Copy as Markdown (outline / document)" in the command palette projects the current block to Markdown on the clipboard: outline mode is a heading plus nested bullets, document mode only turns nodes with children into headings, child pages become links, and blocks with a special body (page, tag, mirror, query, math, table…) still carry their children along. "Copy block link (cross-library URL)" in the block menu hands you a `qua://` address that carries the library's identity, so it can open a block in **another library**: one click switches the app to that library and jumps to the block. The library part is the logical library id, not a local folder id, so copies of the same library on different machines still resolve to the right library.

**Machine API.** Settings → Machine API opens a loopback-only endpoint (`POST /v1/invoke`) with a Bearer token that lives only on this machine and can be rotated in Settings. Three commands for external programs: insert Markdown by block name (tags and property values in the same transaction), find blocks by condition, and explicitly create a global property definition. External writes run through the same transactions but **never enter ⌘Z**; idempotency keys come from the caller. The full contract is in [`docs/机器接口-API.md`](docs/机器接口-API.md) (Chinese).

---

## One chunk of content, several readings

The outline is the default shape, not the only one. The direct children of a page (or any block) can be read another way, and the configuration lives on that block itself: **how a block is read is its configuration, not its type.**

A table turns properties into columns with in-cell editing; an outline table lays the tree out by position; a board groups cards by a property value and dragging a card changes its value; a gallery is another face of the same records (cover + title + chosen properties); the calendar places dated blocks on days; the mind map spreads children into branches, and clicking a node jumps to that block; tabs show one child at a time.

Switching views never rearranges content, and changing a view never touches data. The same block stays visible in the body, in a dock window, and in the mount area—same content, same configuration.

![Mind map: the root sits in the middle and branches spread to both sides; nodes are the blocks themselves, click to jump there](shots/view-思维导图.png)

---

## Common keyboard shortcuts

| Key | What it does |
|---|---|
| `Enter` / `⇧Enter` | create a sibling / a child |
| `Tab` / `⇧Tab` | indent / outdent |
| `⌘⇧N` | new page (asks for a name; an existing page opens instead) |
| `⌘⏎` | toggle to-do completion |
| `⌘B` / `⌘I` / `⌘E` / `` ⌘` `` | bold / italic / highlight / inline code |
| `⌘⇧K` / `@` / `#` | insert a reference / reference a page or block / insert an inline tag |
| `/` | insert menu at line start: to-do, callout, code block, math, query, image, table… |
| `⌘⇧A` / `⌘A` | select all blocks on screen / widen selection by containment |
| `⌘⌥V` | force Markdown paste (a normal `⌘V` also builds the tree when plain text demonstrates Markdown grammar; weak signals stay literal) |
| `⌘P` / `⌘K` | command palette / global search |
| `⌘T` / `⌘⇧R` | back to today's journal / review the last three days |
| `⌘⌥1` / `⌘⌥2` | toggle the left / right dock |
| `⌘⌥⇧1` / `⌘⌥⇧2` | collapse / expand all cards in the left / right dock (same action as the slot-head button) |
| `⌘⇧O` | toggle document mode for the focused root |
| `⌘⇧L` / `⌘,` | toggle theme / Settings |
| `⌘⇧/` | binding table |
| `⇧⌘B` | open the current book in the right dock (reader) |
| `⌘[` / `⌘]` | back / forward (tab history) |
| `F12` / `⌥⌘I` | developer tools (also in packaged builds) |

Mouse: the block handle sits to the left of each row and turns into a drag grip on hover; left-click focuses, right-click opens the menu, drag reorders. Hover a block reference to preview that block (Shift for backlinks); the little backlink badge also previews on hover. Drop slots name their level: a same-level gap shows one "Move here" line, de-indent gaps show two. `Shift+click` opens a window in the side dock, `⌥+click` opens the **referenced block's** property drawer; a reference's own details live in its right-click menu under "View details". **Double-clicking a row's side blank selects that block** (same rule as `Esc`, the row only, not its subtree).

![Slash menu: type / at the start of a line to insert a to-do, callout, code block, query, or image in place](shots/overlay-斜杠菜单.png)

---

## Where your data lives

- **Desktop**: each library is a directory named after the library under "Documents/Qua/repos/"; content lives in `qua.db` (SQLite), and images and books are stored by content hash under `assets/`. Every edit writes only what changed. `Qua/app.json` records the library list. The left dock's "Library" card switches libraries; each row's `⋯` can rename it, open its folder, or remove it from the list (the folder stays on disk); the footer creates a library or adds an existing one.
- **Browser**: text and structure live in localStorage, inline images in IndexedDB; back up before switching devices or clearing browser data.
- **Local media**: only the authorized root and relative path are stored; bytes stay where they are—don't forget those folders when backing up.
- **Deletion**: soft deletes; the trash restores with one click, and only emptying the trash is final.
- **AI keys**: stored only in the system keychain (encrypted with `safeStorage`); they never enter the library or sync, and are never shown back.
- **Derived data**: OCR text, reading progress, the full-text index, and rollup/formula results can all be rebuilt; none is a second copy of your content.

---

## Feedback and contributing

Bugs, data oddities, or anything that feels off—open an [issue](https://github.com/hqweay/qua/issues).
One sentence covering "which screen, what you did, what you expected, what actually happened" is a very useful report.
If you can, run **Copy diagnostic report** from the command palette and paste the clipboard into the issue: it contains only event kinds, closed-vocabulary values, counts and durations—never note text, paths or search queries.

You can also reach me on WeChat — scan to add me (a note saying "qua" helps):

<p align="center"><img src="shots/wechat-qr.png" alt="Author's WeChat QR code" width="220"></p>

```bash
pnpm install
pnpm dev            # vite + electron
pnpm dev:web        # browser only → http://127.0.0.1:5180/
pnpm gate           # full gate
pnpm build:mac      # .app and .dmg (release/)
```

Before touching code, read [`AGENTS.md`](AGENTS.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md). The architecture has five layers: `core ← view ← ui ← app ← host`; structural constraints are enforced by `pnpm arch:check`.

[AGPL-3.0](LICENSE) © 2026 hqweay
