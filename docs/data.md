# Data and backup

## Where your data lives

- **Desktop**: each library is a directory named after the library under "Documents/Qua/repos/"; content lives in `qua.db` (SQLite), and images and books are stored by content hash under `assets/`. Every edit writes only what changed. `Qua/app.json` records the library list. The left dock's "Library" card switches libraries; each row's `⋯` can rename it, open its folder, or remove it from the list (the folder stays on disk); the footer creates a library or adds an existing one.
- **Image bytes**: imported images keep their original bytes by default. Enabling Settings → Interface → Image import → "Compress new static images to AVIF" makes future static PNG / JPEG / WebP imports (including external images copied into the library) store a lossy AVIF copy when it is strictly smaller; the original is discarded and the asset MIME and content hash are those of the converted bytes. Existing assets and animated/vector formats stay unchanged. The switch is a device preference, not library content.
- **Browser**: text and structure live in localStorage, inline images in IndexedDB; back up before switching devices or clearing browser data.
- **Local media**: only the authorized root mapping (device-local) and relative path are stored; bytes stay where they are—don't forget those folders when backing up. External references do not sync: on another computer they show as missing and can be relinked or copied into the library.
- **Themes**: your own themes are stored in the library and are backed up and synced with it. Themes that come with a plugin stay on this computer with that plugin (`<Qua data root>/plugins/<id>/`). Data saved by plugins is in `plugin-data/<library id>/<plugin id>.json`, in plain text.
- **Deletion**: soft deletes; the trash restores with one click, or drag a trash row into the document to restore it at the drop position (one undo reverts both), and only emptying the trash is final.
- **AI keys**: stored only in the system keychain (encrypted with `safeStorage`); they never enter the library or sync, and are never shown back.
- **Derived data**: OCR text, reading progress, the full-text index, the date-reference index, and rollup/formula results can all be rebuilt; none is a second copy of your content.
- **Quick note**: window position and pinning live in local `userData/quick-note.json`; the target and mode are library state and sync with the library, and content is written directly into the target block with no draft.
- **Unused assets**: "Clean up unused assets" (command palette → Diagnostics, or the debug menu) scans the whole library—including unloaded blocks and the trash—against the asset index and, after confirmation showing count and reclaimable size, permanently deletes library assets referenced by no block or property (disk bytes, index rows, OCR text). Assets still referenced from the trash and external links are kept; the deletion cannot be undone, and an undo entry from the current session that still points at a deleted asset will show it as missing if undone.

## Upgrades and migration

- Desktop upgrades migrate the data format automatically: first a full-library snapshot is written to `backups/` with `VACUUM INTO`; if that backup fails the upgrade aborts.
- For extra safety, copy the whole library directory ("Documents/Qua") before upgrading; copying the folder is always a complete local backup.
- The browser's localStorage payload upgrades automatically across v55–v59 (version lifts; legacy `#` flavors merged into `tag`/`obj`; outer-list values extend to `doc`/`folder`, all zero-rewrite); older versions are explicitly discarded and re-seeded. The current desktop library schema is **v32**; desktop migrations live in `src/kernel/library/migrations.ts` and pure content migrations in `src/core/migrations/` (the README there is the retirement checklist).

## Sync

- The desktop app can sync to one of three places: a **local folder** (a cloud drive's sync folder, an external drive or a network share), **WebDAV** (Nextcloud, Synology, Nutstore) or **S3 storage** (your own bucket). Content is compressed, then end-to-end encrypted.
- First computer: choose where to store, create a key, save the recovery code. Second computer: choose the same place, enter the recovery code.
- Sync is automatic by default: shortly after you stop typing, every so often to check other devices, and when you leave the window. It never interrupts typing, and can be turned off in settings.
- When two devices change the same thing, both versions are kept. A snapshot restores into a new library with exactly the content of that moment; the new library is detached from the original storage.
- If a cloud drive delivers files out of order, sync waits for the missing one, for three days at most.
- Model configuration, AI keys, and device preferences never sync. Plugins, including the themes they bring, are local to each machine; themes you adjusted yourself sync with the library; the active theme and mode are device preferences.
- Not built yet: key rotation and automatic cleanup of unused attachments (manual cleanup is in the command palette). WebDAV has been tested against a simulated server, not yet a real account.
