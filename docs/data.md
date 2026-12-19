# Data and backup

## Where your data lives

- **Desktop**: each library is a directory named after the library under "Documents/Qua/repos/"; content lives in `qua.db` (SQLite), and images and books are stored by content hash under `assets/`. Every edit writes only what changed. `Qua/app.json` records the library list. The left dock's "Library" card switches libraries; each row's `⋯` can rename it, open its folder, or remove it from the list (the folder stays on disk); the footer creates a library or adds an existing one.
- **Image bytes**: imported images keep their original bytes by default. Enabling Settings → Interface → Image import → "Compress new static images to AVIF" makes future static PNG / JPEG / WebP imports (including external images copied into the library) store a lossy AVIF copy when it is strictly smaller; the original is discarded and the asset MIME and content hash are those of the converted bytes. Existing assets and animated/vector formats stay unchanged. The switch is a device preference, not library content.
- **Browser**: text and structure live in localStorage, inline images in IndexedDB; back up before switching devices or clearing browser data.
- **Local media**: only the authorized root mapping (device-local) and relative path are stored; bytes stay where they are—don't forget those folders when backing up. External references do not sync: on another computer they show as missing and can be relinked or copied into the library.
- **Theme plugins**: theme plugins are installed locally and are not library content, so they do not sync through encrypted S3. On desktop they live under `<Qua data root>/themes/<id>/` (`manifest.json` + `theme.css` + optional `theme.js`); back up that folder separately or keep `.qua-theme.json` files. In the browser they live in local storage key `qua.theme-plugins`, which is cleared with browser data. The active mode, the selected light/dark theme ids, the per-device JavaScript permission (code fingerprint), and per-device disabled-plugin state are device preferences and stay on this machine. Exporting a `.qua-theme.json` file contains only the plugin package (manifest and CSS/JS text).
- **Deletion**: soft deletes; the trash restores with one click, or drag a trash row into the document to restore it at the drop position (one undo reverts both), and only emptying the trash is final.
- **AI keys**: stored only in the system keychain (encrypted with `safeStorage`); they never enter the library or sync, and are never shown back.
- **Derived data**: OCR text, reading progress, the full-text index, the date-reference index, and rollup/formula results can all be rebuilt; none is a second copy of your content.
- **Unused assets**: "Clean up unused assets" (command palette → Diagnostics, or the debug menu) scans the whole library—including unloaded blocks and the trash—against the asset index and, after confirmation showing count and reclaimable size, permanently deletes library assets referenced by no block or property (disk bytes, index rows, OCR text). Assets still referenced from the trash and external links are kept; the deletion cannot be undone, and an undo entry from the current session that still points at a deleted asset will show it as missing if undone.

## Upgrades and migration

- Desktop upgrades migrate the data format automatically: first a full-library snapshot is written to `backups/` with `VACUUM INTO`; if that backup fails the upgrade aborts.
- For extra safety, copy the whole library directory ("Documents/Qua") before upgrading; copying the folder is always a complete local backup.
- An incompatible browser localStorage payload is explicitly discarded and re-seeded.

## Sync

- The desktop app can sync a library to your own S3-compatible bucket with end-to-end encryption, per-cell conflict resolution, snapshots, restore copies, and asset sync.
- Bring your own bucket and keys; model configuration, AI keys, and device preferences never sync. Theme plugins are local to each machine and do not sync (copy plugin packages or the desktop `themes/` folder to install them elsewhere); the active theme selection, mode, per-device JS permission, and disabled-plugin state are device preferences and do not sync either.
- First-generation sync is still beta and awaits validation against a real bucket; importing an asset triggers one background sync round when sync is configured and unlocked, while continuous automatic sync, key rotation, and automatic asset GC are not built yet (manual unreferenced-asset cleanup is available from the command palette and debug menu).
