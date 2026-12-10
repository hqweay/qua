# Qua

A desktop outliner built for notes you'll write once and use again and again.

**[中文 README](README.md)** · The interface comes in Chinese and English; it follows your system language by default and can be switched in Settings.

In Qua, every line is an independently actionable block: tag it, give it properties, reference it from anywhere, drag it into a table or board to rearrange it, or mirror it onto multiple pages. Change it in one place and every place it appears updates in sync—content never gets locked inside the page where you wrote it.

![Qua's default interface: the body is an editable tree of blocks, with toggleable side docks on both edges](shots/readme-hero-en.png)

---

## Quick start

**Try it online**: [qua.leay.net](https://qua.leay.net/) — open it and start writing; your data stays in your own browser.

**Desktop**: download the latest `.dmg` (Apple Silicon) or `.exe` (Windows x64) from [Releases](https://github.com/hqweay/qua/releases/latest). The installers are unsigned: on macOS, right-click → Open if Gatekeeper blocks the first launch; on Windows, click More info → Run anyway if SmartScreen blocks it.

The desktop app uses SQLite and full-text search, with a more complete feature set than the browser version. While it is running, it checks for updates every 4 hours; when a new version is available, a red dot appears in the header — click it to view or download the installer (the final install step is still manual). You can also check manually in Settings → About.

On desktop you can sync a library to your own S3-compatible storage (Settings → Sync): content is encrypted before upload, the key stays on this machine, and conflicts are resolved cell by cell. There is no official account or hosted service, and sync runs manually or once at startup — not on a background timer.

Desktop can also talk to your own model service (Settings → AI, OpenAI-compatible): the key goes into the system keychain and never leaves this machine. The browser build has no AI.

The desktop app also reads PDFs and EPUBs right inside: paste a PDF or drag in an EPUB and it becomes a book card; click it to read, select a passage and it becomes an excerpt with a source. A local machine interface (Settings → Machine API) also lets browser extensions and other local programs read and write by block name — external writes never enter your undo stack.

### About the beta

- **Upgrades migrate the data format automatically.** This release changes no on-disk format (content, placement and sync bookkeeping all stay put). A full-library snapshot is still written to `backups/` before migration, and migration aborts if that snapshot fails. For extra safety, copy the whole library directory ("Documents/Qua") before upgrading.
- File import/export is not ready yet; Markdown can be copied to the clipboard from the command palette (and from a block selection). PDFs and EPUBs can be dragged in as book cards; JSON round-trip export is still next.
- The app checks for updates every 4 hours in the background and shows a red dot in the header; Settings → About can check manually.
- If you run into problems, open an [issue](https://github.com/hqweay/qua/issues).

---

## What makes it different

There are no rigid boundaries between pages, daily notes, tags, and views: a page can be a member of a tag, appear in three query results, and be referenced from another page—all different uses of the same content, not three copies.

- **One block, many places.** Mirrored, pinned into a dock window, or surfaced by a query—it's the same block everywhere, editable in place. Deletion is reversible: blocks go to the trash, and restoring brings back names, properties, and incoming references.
- **Values are separate from categories.** Tags categorize, fields hold values. A tag can declare fields for its members, and each member fills them independently.
- **Views are separate from data.** The same content can be read as an outline, table, board, gallery, calendar, or mind map; switching views never rearranges your data.
- **Names are separate from the body.** Page and tag names are addresses; the body is a description. References always show the target's current name.
- **A library is just a folder.** No Qua account or hosted service; sync writes to your own S3-compatible bucket, and copying the folder is still a complete local backup.
- **AI proposes, never writes directly.** The model produces reviewable steps; writes still go through the same commands, transactions, and undo. A recipe changes how the model is asked, not how results are written.
- **Books are bytes; excerpts are references.** PDFs and EPUBs enter the library as asset blocks; selecting a passage creates an ordinary block whose body is the quote and whose source lives in one slot. Drag an excerpt anywhere and it keeps its provenance; the source chip jumps back to the original text.
- **Local programs can write too.** The machine interface lets browser extensions and other local programs insert and find blocks by name, through the same commands but outside your undo history; tokens stay on this machine and the endpoint binds to loopback only.

The model is documented in [`docs/模型-一切皆块.md`](docs/模型-一切皆块.md) (Chinese); you don't need it to use Qua.

---

## What you can do

**Write.** The body is an editable tree of blocks. Bold, italic, highlight, inline code, and colors travel with the text; `[[references]]`, `#tags`, `@names`, links, and images are self-contained inline units, so adding or deleting them never damages nearby characters. Select text to add a **note** (comments follow the text). Cross-block selections move, delete, and indent as one group; `⌘⇧A` selects all blocks on the current screen, and `⌘A` widens the selection by containment. Two markers turn a line into a block while you type: `>` (or `》` / `＞` under an IME) plus a space makes the line a quote, and ` ```lang ` plus Enter makes a code block with that language, with the caret dropping into the code face.

**Paste.** `⌘⌥V` pastes Markdown: headings, lists, quotes, and fenced code become a block tree. Structured rich text copied from a web page also lands as headings, lists, and quotes on a normal paste; bare URLs in pasted text become links.

**Block kinds.** A callout is a row container with seven tones and user-created types. A code block shows its language in a badge, reads by default, and edits in place when clicked; switch the language to Mermaid and it draws a diagram. An image block owns a whole row: the row is the caption, the body is the image, foldable from the row head and resizable from the edge. Paste a PDF or drag in an EPUB and it becomes a book card (its gutter shows the book's format face); click the card to open the reader: select a passage and "Excerpt" in the bubble creates a new block with a source. The excerpt's "original" chip jumps back and flashes the passage; if the book is deleted the chip greys and says so instead of vanishing. Reading progress stays on this machine — never in the library, never in sync. And `{asset: 'book'}` in the condition language finds every book without tagging each one by hand.

**Organize.** A block can belong to several tags. There are seven property types: text, number, date, switch, option, reference, and attachment; focusing a block opens its property bar, with empty fields folded into one line. Options carry their own icon and color, and multi-values show as chips. Many tags no longer squeeze the text: at most two chips sit at the line end (always the same place), the rest fold into a count — open it and you get the same chips as in the line, fields editable and membership removable. Fields, sorting, and grouping — the lists that grow — are now searchable pickers: type a few letters in the box to narrow to the one you want. When references point at the wrong target, "Retarget…" in the backlinks or members header moves the whole batch, undoable in one step. The four directory faces (pages / tags / fields / automations) create by name — when nothing matches the filter, a "New" row appears; the first two faces accept drops to add a belonging edge, right-clicking a row removes one, and each face remembers its own sort per library. Deleted options stay listed with the blocks still using them; only zero-reference ones can be purged.

**Automation.** An automation is a block that reads "if … then …". Triggers can be manual, a property change, a tag being added or removed, or a new child under a block (limited to direct children if you wish, so adding a note to a grandchild won't fire the rule); "if" uses the same condition language as queries to circle up targets; "then" is a small closed set of built-in actions: set/clear a property, add/remove a tag, insert a child, move, set an icon. One rule can hold **several branches**, first match wins; a manual run can target **several selected blocks**, and manual automations are reachable from "My automations…" in the block menu, with the ones you use most pinned to the top of the command palette; option cycling can be limited to a whitelist. Disabled/active is part of the definition and travels with the library, so a rule you got from somewhere else never starts firing on its own. Each run is one transaction—a failure rolls the whole batch back, and one undo reverses the run. A branch can also hand off to an **AI recipe** (below): a manual run goes straight to proposal review, while an event hit shows a confirmation card before anything is sent.

**AI.** Desktop can talk to your own model service: add a config in Settings → AI (OpenAI-compatible base URL, model, key). The key goes into the system keychain and is used only in the main process, never returned to the renderer; model configs belong to this machine, not to the library, and never sync. Right-click a block for the AI submenu: **pick icons** (by meaning, falling back to an emoji) and **tidy into reviewable steps**.

![The AI submenu in the block menu: pick icons or tidy into reviewable steps; nothing is written until you approve](shots/overlay-AI菜单.png)

AI never writes directly. It produces a table of steps, and the review sheet shows one row per step as "current → proposed": existing values are kept by default and only overwritten when you check them; right before writing, the same check runs again, and if the library changed without your consent the whole batch is skipped. Once approved, it is still one transaction and one undo. Approved steps can be **saved as an ordinary automation**, which then runs them as written without asking the model again.

An **AI recipe** decides what the model reads and how it is asked: body / children / candidate directories, which fields, the budget, and which steps it may propose. Two built-ins ("Pick icons" and "Tidy") can be copied and edited; an event-triggered rule can carry a recipe, and a hit opens a confirmation card listing the blocks and content to send—nothing leaves the machine until you click "Call AI". With no config you get one actionable message instead of a silent failure.

**Read.** The direct children of a page (or any block) can be shown in seven ways: outline, table, outline table, cards / board / gallery, calendar, mind map, and tabs. Query results switch among outline, table, cards, and calendar. Each view's options panel gathers sorting, filtering, grouping, and display; card grids can pin a fixed number of columns, and the calendar has year/month/week/day scales. The properties drawer now has a View page: current view, management menu and the same options panel in one place.

**Batch.** Query results can be handled in bulk: a hover selection column on the left of tables and a tri-state header select, `Shift` for ranges, corner checkboxes on cards, and the existing block selection in outlines. A batch bar appears above the results (N selected · actions · ×) with value (add/remove tags), produce (copy text/references) and structure (delete) groups; deleting asks once for the combined cost and every action is a single undo. Batch property set/clear can cascade to children, each its own undo step.

![Condition tree: one condition per line, reading like a sentence; nothing is written until you click Apply](shots/query-条件树.png)

**Find.** Desktop full-text search runs on a SQLite index (Chinese word segmentation + pinyin); `⌘K` finds blocks and lets you preview and edit hits in place. `⌘P` opens the command palette, and every command's keybinding can be changed in Settings. The funnel in the header filters the current screen: a status summary stays visible (empty reads just "No filter · showing everything"), candidates and applied chips live apart, clicking a candidate adds it and clicking again removes it; saved presets travel with the library. Search results are flat rows with two-line snippets, and when a hit comes from a reference anchor, a tag, a property or a file name, the row says where it came from instead of showing a blank line. Click the bookmark icon to save the current query as a library bookmark; saved queries live in a chip strip under the search box (click to refill and rerun, × to delete), never in the results list. A failed query shows its own error strip under the search box instead of pretending to be "no matches".

**Export.** "Copy as Markdown (outline / document)" in the command palette projects the current block to Markdown on the clipboard: outline mode is a heading plus nested bullets, document mode only turns nodes with children into headings, child pages become links, and blocks with a special body (page, tag, mirror, query…) still carry their children along. Copying a block selection exports the whole subtrees.

**Block links.** "Copy block link (cross-library URL)" in the block menu hands you a `qua://` address that carries the library's identity, so it can open a block in **another library**: one click switches the app to that library (offering to add it first) and jumps to the block. The library part is the logical library id, not a local folder id, so copies of the same library on different machines still resolve to the right library.

**Machine API.** Settings → Machine API opens a loopback-only endpoint (`POST /v1/invoke`) with a Bearer token that lives only on this machine and can be rotated in Settings. Three commands for external programs: insert Markdown by block name (tags and property values in the same transaction), find blocks by condition (compiled to the same condition language as the UI), and explicitly create a global property definition (conflicts fail loudly instead of silently creating a second one). External writes run through the same transactions but **never enter ⌘Z**; idempotency keys come from the caller. The full contract is in [`docs/机器接口-API.md`](docs/机器接口-API.md) (Chinese).

---

## One chunk of content, several readings

The outline is the default shape, not the only one. The direct children of a page (or any block) can be read another way, and the configuration lives on that block itself: **how a block is read is its configuration, not its type.**

A table turns children into rows and properties into columns, with in-cell editing; a board groups cards by a property value and dragging a card changes its value; a gallery is another face of the same records (cover + title + chosen properties); the calendar places dated blocks on days; the mind map spreads children into branches, and clicking a node jumps to that block; tabs show one child at a time.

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
| `/` | insert menu at line start: to-do, callout, code block, query, image… |
| `⌘⇧A` / `⌘A` | select all blocks on screen / widen selection by containment |
| `⌘⌥V` | paste Markdown (`⌘V` stays plain paste) |
| `⌘P` / `⌘K` | command palette / global search |
| `⌘T` / `⌘⇧R` | back to today's journal / review the last three days |
| `⌘⌥1` / `⌘⌥2` | toggle the left / right dock |
| `⌘⇧L` / `⌘,` | toggle theme / Settings |
| `⌘⇧?` | binding table |

| `⇧⌘B` | open the current book in the right dock (reader) |
| `⌘[` / `⌘]` | back / forward (tab history) |

Mouse: the block handle sits to the left of each row and turns into a drag grip on hover; left-click focuses, right-click opens the menu, drag reorders. Drop slots name their level: a same-level gap shows one "Move here" line, de-indent gaps show two. `Shift+click` opens a window in the side dock, `⌥+click` opens the **referenced block's** property drawer (clicking a reference inspects its target, same as clicking its marker); a reference's own details live in its right-click menu under "View details". **Double-clicking a row's side blank selects that block** (same rule as `Esc`, the row only, not its subtree).

![Slash menu: type / at the start of a line to insert a to-do, callout, code block, query, or image in place](shots/overlay-斜杠菜单.png)

---

## Where your data lives

- **Desktop**: each library is a directory under "Documents/Qua" (`repos/<id>/`); content lives in `qua.db` (SQLite), and images are stored by content hash under `assets/`. Every edit writes only what changed. `Qua/app.json` records the library list. The first launch opens a Help Library; after that, switch libraries from the "Library" card in the left slot. Each library row's `⋯` can rename it, open its folder, or remove it from the list (the folder stays on disk); the list footer can create a library (name only, fixed library root) or add an existing library.
- **Browser**: text and structure live in localStorage, inline images in IndexedDB; back up before switching devices or clearing browser data.
- **Deletion**: soft deletes; the trash restores with one click, and only emptying the trash is final.
- **AI keys**: stored only in the system keychain (encrypted with `safeStorage`); they never enter the library or sync, and are never shown back. Model configs stay on this machine.
- **Books and excerpts**: book bytes live in the same asset store as images (content-addressed); excerpts are ordinary blocks carrying a source slot. Reading progress is device state on this machine only.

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
