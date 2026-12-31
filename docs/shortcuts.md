# Keyboard shortcuts

Every binding can be changed in Settings → Shortcuts, where the table is searchable by command or action name; `⌘⇧/` opens the full shortcut list.

## Common shortcuts

| Key | What it does |
|---|---|
| `Enter` / `⇧Enter` | split a block / create a child (configure the mid-block split style under Settings → Interface → Enter split style) |
| `Tab` / `⇧Tab` | indent / outdent |
| `⌘⇧N` | new page (asks for a name; an existing page opens instead) |
| `⌘⏎` | toggle to-do completion |
| `⌘B` / `⌘I` / `⌘E` / `` ⌘` `` | bold / italic / highlight / inline code |
| `⌘E` (collapsed caret at a format edge) | leave all inline formatting; per-axis keys then leave one axis |
| `⌘⇧M` | clear all inline formatting |
| `⌘⇧K` / `@` / `#` | insert a reference / reference a page or block / search tags and pages (mixed and deduped, tags first on equal relevance; pages match name/content, plain members excluded; `Enter` adds a block tag, `Alt+Enter` inserts an explicit inline tag) |
| `##` | independent search over all members (ordinary blocks, pages and tags qualify whenever they carry the block tag; combines owning tag + properties + content; `Enter`/default click inserts an inline instance-capsule reference; `Alt+Enter` inserts an explicit inline tag; backspace one `#` to return to `#`; line-start `## ` remains a heading) |
| `Enter` / `Alt+Enter` / `Shift+Enter` in `#` or `##` | `#`: `Enter` adds a block tag (original id, page and ownership preserved); `##`: `Enter` inserts an instance-capsule reference (no host tag, no identity/rename change, no page creation); `Alt+Enter` inserts an explicit inline tag in both; `Shift+Enter` keeps member pick/create (picking an existing member in the second stage keeps a reference); `@` is unchanged |
| `/` | insert menu at line start: to-do, callout, code block, math, query, image, table…; type a color name (`/red`, `/yellow`, `/blue`…) to fill the whole row, or pick "Remove fill" when the row already has one |
| `⌘⇧A` / `⌘A` | select all blocks on screen / progressive select all (text → siblings → parent → … → screen) |
| `Esc` | switch reversibly between text selection and block selection; with no selection, caret → block |
| `←` / `→` (inline atoms or end-of-block tag chips) | with a collapsed caret next to an ordinary reference, inline tag, or instance capsule, step through them one by one; at the end of a block, `→` enters the block-tag chips; `Enter`/`Space` opens the current one, `Ctrl+Enter`/`Ctrl+Space` (also `⌘` on macOS) opens it in a new tab; `⌫`/`Delete` removes the selected tag; the edges return to the text |
| Mirror element selection | a block holding a single ordinary reference mirrors its target: `↑`/`↓` move across rows, `Enter` edits the source title, `Space`/`⌘Enter`/`Ctrl+Enter` opens the source, `⌘Space`/`Ctrl+Space` opens it in a new tab, `←`/`→` enter the input slots before/after the host reference |
| Library directory | with a row focused: `⌘X` cuts that one placement and `⌘V` moves it there (`Esc` cancels the cut); `⌘C` only copies the document name — mirroring goes through the "Mirror to…" menu or Alt-drag |
| `⌘⌥V` | force Markdown paste (a normal `⌘V` also builds the tree when plain text demonstrates Markdown grammar; weak signals stay literal) |
| `⌘P` / `⌘K` / `⌘F` | command palette / global search / in-page find (current view; inside a code block it stays the code editor's own search) |
| `⌘T` / `⌘⇧R` | back to today's journal / review the last three days |
| `⌘⌥1` / `⌘⌥2` | toggle the left / right dock |
| `⌘⌥⇧1` / `⌘⌥⇧2` | collapse / expand all cards in the left / right dock (same action as the slot's blank-area context menu) |
| `⌘⇧O` | toggle document mode for the focused root |
| `⌘⇧L` / `⌘,` | toggle theme / Settings |
| `⌘⌥B` / `Ctrl+Alt+B` | boss key (global, desktop only): hide all visible Qua windows; press again to restore and focus; change in Settings → Shortcuts |
| `⌘⇧/` | binding table |
| `⇧⌘B` | open the current book in the right dock (reader) |
| `⌘[` / `⌘]` | back / forward (tab history) |
| `⌘W` / `⇧⌘W` | close the current tab (the last tab falls back to today) / close the window (`Ctrl+W` / `Ctrl+Shift+W` outside macOS) |
| `⌘⇧T` | reopen the most recently closed tab; press again for earlier ones (`Ctrl+Shift+T` outside macOS) |
| `⌘\` / `⌘⇧\` | split right / down: pick a tab to place side by side (`Ctrl+\` / `Ctrl+Shift+\` outside macOS) |
| `F6` | move between panes |
| `F12` / `⌥⌘I` | developer tools (also in packaged builds) |
| `⌘⇧[` / `⌘⇧]` / `⌃Tab` / `⌃⇧Tab` | previous / next tab (`Ctrl+Tab` / `Ctrl+Shift+Tab` outside macOS) |

## Flashcard review

| Key | What it does |
|---|---|
| `Space` | show the answer; press again for Good (scrolls first when the answer is taller than the window) |
| `1` – `4` | Forgot / Hard / Good / Easy |
| `Z` / `F` / `E` | undo the last grade / flag the card / edit the note in place |
| `H` / `D` | show notes (can be set to only show on `H`) / mark "fix later" with an optional note, collected at the end of the round |
| `Esc` | close the review window and keep your place (`Ctrl`/`⌘`-click opens review in a tab) |

## Mouse

- The block handle sits to the left of each row and turns into a drag grip on hover; left-click focuses, right-click opens the menu, drag reorders. Right-clicking inside a text selection keeps the native text menu; right-clicking a block handle of a block in a cross-block text selection opens the block menu and keeps the whole cross-block target.
- Drag inside body text to select across blocks; drag from the blank gutter left of the text for block selection.
- Hover a block reference to preview that block (`Shift` for backlinks); the little backlink badge also previews on hover.
- Drop slots name their level: a same-level gap shows one "Move here" line, de-indent gaps show two; a pointer-following stacked-card ghost previews what is being moved (one card for a single block, up to three plus an overflow count for several).
- After selecting text across blocks, drag directly on the selection to move the whole group of covered blocks (the sheet covers each row's text column and under-block property row; clicking a property still opens its panel).
- The calendar card's month label opens a month/year quick jump (month grid ⇄ decade grid, with "back to this month" at the bottom); dots mark only days with content, and clicking an unwritten day opens an empty-day shell—click its write slot to start writing.
- `Shift+click` opens a window in the side dock, `⌥+click` opens the **referenced block's** property drawer; a reference's own details live in its right-click menu under "View details".
- **Double-clicking a row's side blank selects that block** (same rule as `Esc`, the row only, not its subtree).

## System-wide shortcuts (desktop)

Work even when another app has focus; change them in Settings → Shortcuts → Global shortcut. `F1`–`F24` can be used alone; other keys need Ctrl/Alt/⌘.

| Action | Default |
| --- | --- |
| Boss key: hide / restore all windows | `Ctrl+Alt+B` |
| Open the quick-note window | Find “Quick note” in the command palette. The global shortcut is unassigned by default. Set it in Settings → Shortcuts. |

![Slash menu: type / at the start of a line to insert a to-do, callout, code block, query, or image](../shots/overlay-斜杠菜单.png)
