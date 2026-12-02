# Qua

A desktop outliner built for notes you'll write once and use again and again.

**[中文 README](README.md)** · The interface comes in Chinese and English; it follows your system language by default and can be switched in Settings.

In Qua, every line is an independently actionable block: tag it, give it properties, reference it from anywhere, drag it into a table or board to rearrange it, or mirror it onto multiple pages. Change it in one place and every place it appears updates in sync—content never gets locked inside the page where you wrote it.

![Qua's default interface: the body is an editable tree of blocks, with toggleable side docks on both edges](shots/readme-hero-en.png)

---

## Quick start

**Try it online**: [qua.leay.net](https://qua.leay.net/) — open it and start writing; your data stays in your own browser.

**Desktop**: download the latest `.dmg` (Apple Silicon) or `.exe` (Windows x64) from [Releases](https://github.com/hqweay/qua/releases). The installers are unsigned: on macOS, right-click → Open if Gatekeeper blocks the first launch; on Windows, click More info → Run anyway if SmartScreen blocks it.

The desktop app uses SQLite and full-text search, with a more complete feature set than the browser version. After installing **0.1.0-beta.9**, you can check for updates from the "Qua" menu and download future installers in-app (the final install step is still manual).

### About the beta

- **Old data may not survive a version upgrade.** When the data format changes, we switch straight to the new format rather than writing a migration. Before a format change, the desktop app leaves a `backups/` snapshot in the library directory; to be extra safe, copy the whole library directory ("Documents/Qua") before upgrading.
- No file import/export or cloud sync yet; pasting Markdown and rich text is the editor's input surface, not file import.
- The app checks for a new version every 5 hours and mentions it in the menu.
- If you run into problems, open an [issue](https://github.com/hqweay/qua/issues).

---

## What makes it different

There are no rigid boundaries between pages, daily notes, tags, and views: a page can be a member of a tag, appear in three query results, and be referenced from another page—all different uses of the same content, not three copies.

- **One block, many places.** Mirrored, pinned into a dock window, or surfaced by a query—it's the same block everywhere, editable in place. Deletion is reversible: blocks go to the trash, and restoring brings back names, properties, and incoming references.
- **Values are separate from categories.** Tags categorize, fields hold values. A tag can declare fields for its members, and each member fills them independently.
- **Views are separate from data.** The same content can be read as an outline, table, board, gallery, calendar, or mind map; switching views never rearranges your data.
- **Names are separate from the body.** Page and tag names are addresses; the body is a description. References always show the target's current name.
- **A library is just a folder.** No account, no server; copying the whole folder is a complete backup.

The model is documented in [`docs/模型-一切皆块.md`](docs/模型-一切皆块.md) (Chinese); you don't need it to use Qua.

---

## What you can do

**Write.** The body is an editable tree of blocks. Bold, italic, highlight, inline code, and colors travel with the text; `[[references]]`, `#tags`, `@names`, links, and images are self-contained inline units, so adding or deleting them never damages nearby characters. Select text to add a **note** (comments follow the text). Cross-block selections move, delete, and indent as one group; `⌘⇧A` turns "this line's text" into "these blocks", and `⌘A` widens the selection by containment.

**Paste.** `⌘⌥V` pastes Markdown: headings, lists, quotes, and fenced code become a block tree. Structured rich text copied from a web page also lands as headings, lists, and quotes on a normal paste; bare URLs in pasted text become links.

**Block kinds.** A callout is a row container with seven tones and user-created types. A code block shows its language in a badge, reads by default, and edits in place when clicked; switch the language to Mermaid and it draws a diagram. An image block owns a whole row: the row is the caption, the body is the image, foldable from the row head and resizable from the edge.

**Organize.** A block can belong to several tags. There are seven property types: text, number, date, switch, option, reference, and attachment; focusing a block opens its property bar, with empty fields folded into one line. Options carry their own icon and color, and multi-values show as chips. When references point at the wrong target, "Retarget…" in the backlinks or members header moves the whole batch, undoable in one step.

**Automation.** An automation is a block that reads "if … then …". Triggers can be manual, a property change, a tag being added or removed, or a new child under a block; "if" uses the query condition language, and "then" is a small set of built-in actions. One rule can hold **several branches**, first match wins; a manual run can target **several selected blocks**; option cycling can be limited to a whitelist. Each run is one transaction—failure rolls back, a run undoes in one step.

**Read.** The direct children of a page (or any block) can be shown in seven ways: outline, table, outline table, cards / board / gallery, calendar, mind map, and tabs. Query results switch among outline, table, cards, and calendar. Each view's options panel gathers sorting, filtering, grouping, and display; card grids can pin a fixed number of columns, and the calendar has year/month/week/day scales.

![Condition tree: one condition per line, reading like a sentence; nothing is written until you click Apply](shots/query-条件树.png)

**Find.** Desktop full-text search runs on a SQLite index (Chinese word segmentation + pinyin); `⌘K` finds blocks and lets you preview and edit hits in place. `⌘P` opens the command palette, and every command's keybinding can be changed in Settings.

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
| `⌘⇧A` / `⌘A` | select this line → these blocks / widen selection by containment |
| `⌘⌥V` | paste Markdown (`⌘V` stays plain paste) |
| `⌘P` / `⌘K` | command palette / global search |
| `⌘T` / `⌘⇧R` | back to today's journal / review the last three days |
| `⌘⌥1` / `⌘⌥2` | toggle the left / right dock |
| `⌘⇧L` / `⌘,` | toggle theme / Settings |
| `⌘⇧?` | binding table |

Mouse: the block handle sits to the left of each row and turns into a drag grip on hover; left-click focuses, right-click opens the menu, drag reorders. Drop slots name their level: a same-level gap shows one "Move here" line, de-indent gaps show two. `Shift+click` opens a window in the side dock, `⌥+click` shows property details in place.

![Slash menu: type / at the start of a line to insert a to-do, callout, code block, query, or image in place](shots/overlay-斜杠菜单.png)

---

## Where your data lives

- **Desktop**: each library is a directory under "Documents/Qua" (`repos/<id>/`); content lives in `qua.db` (SQLite), and images are stored by content hash under `assets/`. Every edit writes only what changed. `Qua/app.json` records the library list, and you can open any external directory as a library.
- **Browser**: text and structure live in localStorage, inline images in IndexedDB; back up before switching devices or clearing browser data.
- **Deletion**: soft deletes; the trash restores with one click, and only emptying the trash is final.

---

## Current limitations

- No file import/export and no cloud sync.
- The desktop app is unsigned; back up the library directory before upgrading.
- Cross-block selections that span different parents, or whose first block is a section root, can't be deleted or replaced yet.
- Inline assets and attachments accept images only; an attachment value can also be an external link.
- Automation actions are a small closed set—no scripting.
- Code blocks are an editor, not an IDE: no completion, diagnostics, formatting, or language services.
- The mind map reads child blocks only and does not fold or drag yet.
- No mobile app, collaboration, or plugin system.

---

## Feedback and contributing

Bugs, data oddities, or anything that feels off—open an [issue](https://github.com/hqweay/qua/issues).
One sentence covering "which screen, what you did, what you expected, what actually happened" is a very useful report.

```bash
pnpm install
pnpm dev            # vite + electron
pnpm dev:web        # browser only → http://127.0.0.1:5180/
pnpm gate           # full gate
pnpm build:mac      # .app and .dmg (release/)
```

Before touching code, read [`AGENTS.md`](AGENTS.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md). The architecture has five layers: `core ← view ← ui ← app ← host`; structural constraints are enforced by `pnpm arch:check`.

[AGPL-3.0](LICENSE) © 2026 hqweay
