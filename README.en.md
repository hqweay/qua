# Qua

A local-first desktop outliner built for notes you'll write once and use again and again.

**[中文 README](README.md)** · The interface comes in Chinese and English; it follows your system language by default and can be switched in Settings.

In Qua, every line is an independently actionable block: tag it, give it properties, reference it from anywhere, read it through another view, or mirror it onto multiple pages. Change it in one place and every place it appears updates in sync—content never gets locked inside the page where you wrote it.

![Qua's default interface: the body is an editable tree of blocks, with toggleable side docks on both edges](shots/readme-hero-en.png)

---

## Why Qua

- **One library, one forest.** Pages, journals, tags, and views are not separate entities—they are identities and readings of the same blocks. No page container locks content inside one page.
- **Change once, seen everywhere.** Mirrors, dock windows, query results, and references are the same block, editable in place. Deletion is reversible: blocks go to the trash, and restoring brings back names, properties, and incoming references.
- **Values and categories apart.** Tags categorize, fields hold values. A tag declares fields for its members, and each member fills them independently. Values can be typed or computed from children, ratios, or formulas—computed at read time, never stored twice.
- **Views and data apart.** The same content reads as an outline, table, outline table, board, gallery, calendar, mind map, tabs, or columns; switching views never rearranges data.
- **Local-first, no account.** A library is just a folder; sync writes to your own folder, WebDAV or S3 bucket, and copying the folder is always a complete local backup.
- **AI collaborates without bypassing undo.** Desktop assistant and built-in CLI Agent writes have three permission tiers (Notes only / Ask before writing / Auto, default Ask before writing): Ask before writing collects edits into a reviewed proposal applied once, while Auto writes directly and still undoes a whole run as one entry. Writes always go through the same commands, transactions, and undo, and you can connect local CLI agents, MCP, and Agent Skills.

### UI at a glance

**Collecting**: paste a link and get a card with cover, source and rating; keep organizing it in the same library.

![Qua's gallery view: movie cards collected from links, with covers, sources and ratings](shots/readme-collect.jpg)

**Many views**: the same blocks read as an outline, board, gallery, calendar or mind map; switching views never rearranges data.

![Qua's mind-map view: journal blocks expanded into editable nodes](shots/readme-views.jpg)

## Quick start

**Desktop**: download the latest `.dmg` (Apple Silicon) or `.exe` (Windows x64) from [Releases](https://github.com/hqweay/qua/releases/latest). The installers are unsigned: on macOS, right-click → Open if Gatekeeper blocks the first launch; on Windows, click More info → Run anyway if SmartScreen blocks it.

When you open the desktop app without an existing library, Qua creates a Personal Library and puts the cursor on the first line of today's journal. Start typing to make your first note. To explore sample notes, expand the library card on the left and choose **View examples**. The examples open in a separate Help Library.

**Website**: [qua.leay.net](https://qua.leay.net/) guides you to the desktop downloads.

### About the beta

- **Upgrades migrate the data format automatically.** The current desktop library schema is **v40**; before migrating a full-library snapshot is written to `backups/`, and the upgrade aborts if that backup fails. For extra safety, copy the whole library directory ("Documents/Qua") before upgrading.
- File import/export is still unfinished; Markdown can be copied to the clipboard, and PDF, EPUB, and Markdown files can be dragged in as book cards (Markdown is rendered read-only for excerpts); full-library packaged export is next.
- The app checks for updates every 4 hours and shows a red dot in the header; it never downloads or installs silently.
- If you run into problems, open an [issue](https://github.com/hqweay/qua/issues); see [Feedback and community](docs/community.md).

## What you can do

| Area | What it does |
|---|---|
| **Writing and editing** | Editable block tree; cross-block text selection (including whole-row drag move); block selection (selection drives group commands for tags, page/tag marks, colors, styles, conversion, and automation in one undo; `⌘A` progressively selects siblings / parent / full screen); inline references, tags, links, images, math, and notes; automatic mirrors for a block with a single reference (element selection, edge input slots); keyboard step-through for inline references and block tags; all block tags render inline at the end of the text and flow with it; Markdown quick input; checklist items backed by a built-in "Check" property (toggle by clicking the marker box, Enter continues with a new item, Enter on an empty item leaves checklist mode); format exit; divider captions and backspace behavior; row fill (type `/red` or `/yellow` and so on in the slash menu, or right-click Fill—follows the theme and leaves the block marker and children alone); document mode |
| **Collections** | Open Collections from the + menu in either sidebar. Keep documents in the library tree (the same document can live in several places and edits sync everywhere), collect by tag, drop blocks, files or web links, and export the tree with attachments. |
| **Flashcards** | Type `>>` after a sentence to make a card, or wrap text in `{{ }}` for a cloze; FSRS scheduling; review by folder, tag, or journal scope in a floating window or a tab; manage by group |
| **Split view** | Click **New pane** in the top bar to open a page or the Assistant on the right. Drag a handle or blank header space to reorder panes. With exactly two panes visible, use the six-dot handle menu to switch layouts. Drag a pane to the top or bottom edge to stack the panes, or to either side for columns. Drag a tab to an editor edge to open another pane. The four-pane limit includes minimized panes. Click **−** to minimize and the title at bottom right to restore. Click **×** on a pane to close it and keep its tab. Reopening the library restores the note layout. |
| **Window and header** | Two-row header: the first row holds tabs (rename, pin, batch close, drag reorder, all tabs, `+` opens a blank start tab; `⇧⌘T` reopens recently closed tabs; switch to a vertical tab rail) and the window-level entry bar (pinnable commands, block shortcuts, automations, and AI recipes; groups, custom icons, drag reorder, precise drop lines into docks); the second row is the editor toolbar with a live cursor-path breadcrumb with icons (separators open the sibling menu), the current-screen filter, and the assistant entry; capsule dock tabs (configurable icons, right-click rename/close) and a card menu toggle to show main content only (hides block chrome and query controls, keeps the main body, remembered per card placement); `⌘W` closes the current tab and `⇧⌘W` closes the window; desktop boss key, quick-note window (find “Quick note” in the command palette to write in today’s journal or any block. The global shortcut is unassigned by default. Set it in Settings → Shortcuts), and minimize-to-tray |
| **Paste and block kinds** | Structured paste for rich text, Markdown, HTML tables, and TSV; callouts (multiple tones and custom kinds), code (59 languages and Mermaid), math, dividers, images (optional AVIF compression), book cards (PDF/EPUB/Markdown), any file, local media references |
| **Organization and properties** | Multiple tags (all inline, with field triangles and right-click removal); seven property types (text, number, date, switch, option, reference, attachment); option icons and colors; tag-declared fields inherited by members; inline alias rows for rename and reorder; text dye and reference inheritance (including transitive-reference policy); block covers and root title headers; tag copy, drag-to-attach, and `@` / `#` completion |
| **Computed values and automation** | Rollup / ratio / formula sources; "if… then…" rule blocks with manual, property-change, tag add/remove, new-child, journal-appears, and status-icon-click triggers, multiple branches, Markdown template text, option cycles, manual runs and palette pins; external direct writes only write data, run proposals are confirmed in the UI; step scripts and AI branches |
| **AI** | Desktop assistant (multiple sessions, materials expanded into subtrees through the unified read projection, attachments, quotes and question cards, streaming thought/tool blocks, output tokens/s and duration in hover details); subagents panel and delegated sub-tasks, per-library Token usage statistics (current session / by time / by model); three permission tiers (Notes only / Ask before writing / Auto; default Ask before writing); under Ask before writing CLI Agent write tools land in a per-run draft and end as a "pending changes" card applied once (discard, stop, or failure writes nothing); under Auto writes go directly and a whole run is one undo entry; local CLI agents (Codex / Claude Code / OpenCode ACP / DeepSeek Harness / Pi / Oh My Pi); actual provider quota reading (Codex / Claude Code / OpenCode Go) with a quota aggregate popover in the composer; Agent Skills, global system prompt, external MCP and web tools; own model configs and keys (including the Magpie gateway preset); AI recipes control what is read, the prompt, and the budget |
| **Views and queries** | Nine views (outline, table, outline table, board, gallery, calendar, mind map, tabs, columns); view options; condition tree (edit a condition live in one sentence; the add-condition menu puts a ready-values strip over six two-level axes—content, tag, property, relation, time, identity—with search flattening both levels; 17 explicit tag-relation scopes can be picked and combined), saved query bookmarks, filter presets (click again to clear), and batch actions; center calendar page and settings (month / week / day / year, paging, today, lunar and festivals, week numbers, week start); date pickers scoped by purpose (day / month / year only for choosing a date; view jumps add the week mode; yesterday / today / tomorrow shortcuts; keyboard day and month navigation); mind map (canvas zoom/pan, direction switch, in-place node editing, drag re-parenting, focus and outline expansion); scrollable mount tab rows and session summaries |
| **SQL and data views** | SQL query blocks (`/sql`: read-only over six public tables, `:name` parameters become filter controls, defaults live in `_query.params`, result shape becomes number cards / share bars / table; charts are block views: bar / line / area / pie / scatter with auto inference, column schema validation, missing-column diagnostics and one-click auto config, with `echarts` as an exclusive advanced escape hatch); HTML blocks (`/html`: code / local HTML file / URL / AI-written; iframe rendering, native theme and a `window.qua` bridge, content-driven height with drag-to-fix, explicit first-run notice, per-block/source local trust) |
| **Journal and dates** | Viewport-sized journal feed with a preloaded window below the viewport; appended days added incrementally; referenced-but-unwritten days appear as empty-day sections; date references to unwritten days (hover start preview, explicit write to materialize); calendar dots mark only days that actually have content |
| **Search and interop** | SQLite full-text search (Chinese segmentation + pinyin + OCR); in-page find `⌘F` (current view + inline atoms + text inside images; non-reflow reveal of hidden fields); command palette; searchable keybindings; Markdown / cross-library link copy; optional link-title fetch on paste; machine API (insert, find/duplicate, create properties, read blocks and backlinks, submit run proposals); MCP endpoint and local `qua mcp` CLI (installable from the app menu, works headless); opt-in LAN access (off by default, paired by code to the same library host) |
| **Reading, excerpts, and media** | PDF/EPUB/Markdown reader and excerpts; OCR; local media references and video player; timestamp notes; copy-as-image / screenshot sharing |
| **Themes and appearance** | Multiple built-in light/dark themes with Follow system; build your own theme under Settings → Themes (pick a background and an accent, derive the rest, tweak each color or add CSS; stored in and synced with the library, can be set as library default and exported as a theme plugin); themes brought by plugins install, enable/disable and reload locally and register into the light/dark selectors |
| **Plugins** | Commands, context-menu and slash items, side panels or a floating panel, and their own settings; run isolated with read/write/network declared up front; install from zip, a folder, or the GitHub marketplace (repos tagged `qua-plugin`, or enter `owner/repo` directly; desktop); official plugins: publish to a blog (`qua-publish`) and format text (`qua-format`) |
| **Sync and data** | End-to-end encrypted automatic sync to a folder, WebDAV or S3, snapshots and asset sync, trash, full-folder backup, manual unused-asset cleanup |

Full details are in **[Features in depth](docs/features.md)**.

## Documentation

| Document | Contents |
|---|---|
| [Features in depth](docs/features.md) | Detailed usage, screenshots, and boundaries for every capability |
| [Shortcuts](docs/shortcuts.md) | Common keyboard and mouse actions |
| [Data and backup](docs/data.md) | Where data lives, upgrades, and sync |
| [Theme development](docs/主题开发.md) | Build a theme, package it as a plugin, variables and sharing; template in `examples/plugins/theme-sample` (Chinese with English summary) |
| [Plugin development](docs/插件开发.md) | Getting started, full API, panels, debugging and sharing; template in `examples/plugins/plugin-sample` (Chinese with English summary) |
| [Plugin API design guidelines](docs/插件API设计准则.md) | Which capabilities the host exposes, how new APIs should be shaped, and how to ask for one (Chinese with English summary) |
| [The model: everything is a block](docs/模型-一切皆块.md) | Data model and design tradeoffs (Chinese; optional) |
| [Machine API](docs/机器接口-API.md) | Loopback HTTP endpoint contract (Chinese) |
| [Feedback and community](docs/community.md) | How to report issues and get in touch |
| [CONTRIBUTING](CONTRIBUTING.md) · [AGENTS](AGENTS.md) | Development and architecture constraints |

## Contributing

```bash
pnpm install
pnpm dev            # vite + electron
pnpm dev:web        # browser only → http://127.0.0.1:5180/
pnpm gate           # full gate
pnpm build:mac      # .app and .dmg (release/)
```

The architecture has five layers: `core ← view ← ui ← app ← host`; structural constraints are enforced by `pnpm arch:check`.
See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

[AGPL-3.0](LICENSE) © 2026 hqweay
