# Qua

A desktop outliner built for notes you'll write once and use again and again.

**[中文 README](README.md)** · The interface comes in Chinese and English; it follows your system language by default and can be switched in Settings.

In Qua, every line is an independently actionable block: tag it, give it properties, reference it from anywhere, drag it into a table or board to rearrange it, or mirror it onto multiple pages. Change it in one place and every place it appears updates in sync—content never gets locked inside the page where you wrote it.

![Qua's default interface: the body is an editable tree of blocks, with toggleable side docks on both edges](shots/readme-hero-en.png)

---

## Why Qua

- **One library, one forest.** Pages, journals, tags, and views are not separate entities—they are identities and readings of the same blocks. No page container locks content inside one page.
- **Change once, seen everywhere.** Mirrors, dock windows, query results, and references are the same block, editable in place. Deletion is reversible: blocks go to the trash, and restoring brings back names, properties, and incoming references.
- **Values and categories apart.** Tags categorize, fields hold values. A tag declares fields for its members, and each member fills them independently. Values can be typed or computed from children, ratios, or formulas—computed at read time, never stored twice.
- **Views and data apart.** The same content reads as an outline, table, outline table, board, gallery, calendar, mind map, or tabs; switching views never rearranges data.
- **Local-first, no account.** A library is just a folder; sync writes to your own S3-compatible bucket, and copying the folder is always a complete local backup.
- **AI collaborates without bypassing undo.** The desktop assistant takes materials for questions and reviewed batch edits (two permission levels: notes-only / full, conflicts reviewed first), and can drive local CLI agents, MCP, and Agent Skills; writes still go through the same commands, transactions, and undo.

## Quick start

**Desktop**: download the latest `.dmg` (Apple Silicon) or `.exe` (Windows x64) from [Releases](https://github.com/hqweay/qua/releases/latest). The installers are unsigned: on macOS, right-click → Open if Gatekeeper blocks the first launch; on Windows, click More info → Run anyway if SmartScreen blocks it.

**Browser**: [qua.leay.net](https://qua.leay.net/) opens and writes immediately, with data kept in your own browser. It is the same app in a reduced form: no SQLite full-text search, sync, AI, reader, external media or machine API. For real use, install the desktop app.

### About the beta

- **Upgrades migrate the data format automatically.** The current desktop library schema is **v27**; before migrating, a full-library snapshot is written to `backups/`, and the upgrade aborts if that backup fails. For extra safety, copy the whole library directory ("Documents/Qua") before upgrading.
- File import/export is not ready yet; Markdown can be copied to the clipboard, and PDFs/EPUBs can be dragged in as book cards; JSON round-trip export is next.
- The app checks for updates every 4 hours and shows a red dot in the header; it never downloads or installs silently.
- If you run into problems, open an [issue](https://github.com/hqweay/qua/issues); see [Feedback and community](docs/community.md).

## At a glance

| Area | What it does |
|---|---|
| **Writing and editing** | Editable block tree, cross-block text selection (including whole-row drag move), block selection (selection drives group commands for tags, page/tag marks, colors, styles, conversion, and automation in one undo; `⌘A` progressively selects siblings/parent/full screen), inline references/tags/links/images/notes, Markdown markers, format exit, document mode |
-| **Window and header** | Two-row header: the first row holds tabs (rename, batch close, pin, drag reorder, all tabs) and the window-level entry bar (pinnable commands, block shortcuts, automations, and AI recipes; groups, custom icons, drag reorder, precise drop lines into docks); the second row is the editor toolbar with a live cursor-path breadcrumb (separators open the sibling menu), the current-screen filter, and the assistant entry; capsule dock tabs (configurable icons, right-click rename/close) and the desktop boss key |
| **Paste and block kinds** | Structured paste for rich text, Markdown, HTML tables, and TSV; callouts, code (59 languages and Mermaid), math, dividers, images, book cards, any file |
| **Organization and properties** | Multiple tags, seven property types, option icons and colors, tag-declared fields, inline alias editing/reordering, text dye and reference inheritance |
| **Computed values and automation** | Rollup/ratio/formula sources; "if… then…" rule blocks, multiple branches, Markdown templates, option cycles, slash menu and palette pins; external direct writes only write data, run proposals must be confirmed in the UI |
-| **AI** | Desktop assistant (multiple sessions, materials and attachments, quotes and question cards, streaming thought/tool blocks, two permission levels); local CLI agents (Codex / Claude Code / OpenCode / DeepSeek Harness / Pi / Oh My Pi, with OpenCode over ACP); Agent Skills, global system prompt, external MCP and web tools; bring your own model config and keychain-stored key (including a Magpie gateway preset); icon picking, tidy-to-steps; AI recipes control reads, prompts, and budgets; writes go through commands, transactions, and undo |
| **Views and queries** | Eight views, view options, calendar drill-down with month/year quick jump, mind map (canvas zoom/pan, direction switch, in-place node editing, drag re-parenting, focus and outline expansion), condition tree, saved searches, filter presets (click an applied preset again to clear), batch actions, scrollable mount tab rows and session summaries |
| **Journal and dates** | Viewport-sized journal feed with empty-day sections for referenced but unwritten days; date references to unwritten days (hover start preview, explicit write to materialize); calendar dots only mark days with content |
| **Search and interop** | SQLite full-text search (Chinese segmentation + pinyin + OCR), in-page find `⌘F` (current view + inline atoms + OCR text; non-reflow reveal of hidden fields), command palette, searchable keybindings, Markdown/cross-library link copy, optional link-title fetch on paste, machine API (insert, find, create properties, submit run proposals) |
| **Reading, excerpts, and media** | PDF/EPUB reader and excerpts, OCR, local media references and video player, timestamp notes, copy-as-image |
| **Themes and appearance** | Multiple built-in light/dark themes with Follow system; theme plugins (`manifest.json` + CSS + optional sandboxed JS) install/import/enable/disable/reload/uninstall locally and register into the light/dark selectors without library sync |
| **Sync and data** | End-to-end encrypted sync to your own S3 bucket, snapshots and asset sync, trash, full-folder backup, manual unused-asset cleanup |

Full details are in **[Features in depth](docs/features.md)**.

## Documentation

| Document | Contents |
|---|---|
| [Features in depth](docs/features.md) | Detailed usage, screenshots, and boundaries for every capability |
| [Shortcuts](docs/shortcuts.md) | Common keyboard and mouse actions |
| [Data and backup](docs/data.md) | Where data lives, upgrades, and sync |
| [Theme development](docs/主题开发.md) | Theme plugin packaging (manifest/CSS/JS), installation, sandbox boundaries, and local/sync boundary (Chinese with English summary) |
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
