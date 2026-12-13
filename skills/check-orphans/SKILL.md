---
name: check-orphans
description: Detect and recover unreachable blocks in a Qua library — block rows whose parent row no longer exists ("orphans"). They are invisible in every view (not under any root, missed by search/journal/queries) while their content sits intact in the Block table. Use the bundled read-only checker first; run the repair only with the app closed. Triggers: "some blocks disappeared / 块不见了 / 内容找不到了", "orphan blocks / 孤儿块", "library cleanup / 库体检", after bulk deletes, purges, restores, or sync conflicts.
---

# Check & recover orphan blocks

An orphan is a block whose `parent` points at a block row that no longer exists.
Typical cause: a parent was removed by a purge-style operation that did not cascade
to its (possibly unloaded) descendants, leaving the descendants' rows behind.
The rows are fine — they are simply unreachable from any root, so no view,
search, or query can find them. The fix is to re-attach each orphan subtree
under a new recovery page and let the derived indexes rebuild.

## Step 1 — Detect (read-only, safe anytime)

```bash
node scripts/check-orphans.mjs <library-dir-or-qua.db>
```

Exit code `2` means findings. The report lists:

- **Orphan tops** — blocks whose parent row is missing, with subtree sizes.
  Deleted (soft-deleted) tops are listed separately; they are out of repair scope.
- **Missing index rows** — blocks with no `BlockIndex` row. Outside orphan
  subtrees this only needs a derived-index rebuild (step 3, second half).
- **Dangling index rows** — index rows without a block; harmless, cleared by rebuild.

## Step 2 — Repair (only with the app closed)

Close Qua first — the repair writes the database file directly.

```bash
node scripts/check-orphans.mjs <library-dir> --fix
```

What it does, in order:

1. **Backup first** — `VACUUM INTO backups/orphan-repair-<timestamp>.db` inside the
   library directory. If the backup fails, nothing is written.
2. Creates a page named `孤儿回收 <YYYY-MM-DD>` (suffix appended if taken) and
   re-parents every live orphan top under it — only the top block's
   `parent`/`ord` change; subtree content and order are untouched.
3. Marks `derived_state` and `fts_state` as `pending`.

## Step 3 — Verify

Reopen the app. On boot, pending derived/FTS state triggers a rebuild from the
content rows. Then:

- Open the `孤儿回收 …` page — recovered blocks are listed there; move them
  wherever they belong (or delete them if they are junk).
- Re-run the checker: exit `0` (`干净`) means no orphans and no missing index rows.
- Full-text search should now find recovered text.

## Caveats

- **Local repair only.** The fix edits rows directly; it does not go through the
  change log and does not mark sync-dirty cells. For a synced library, run a full
  sync after reopening so other devices converge; a single-device library is unaffected.
- **Deleted orphan tops are skipped** on purpose (trash semantics). They stay
  unreachable; delete their rows manually only if you are sure (or restore the
  parent first).
- **Never run `--fix` against a library the app currently has open** — the write
  transaction will contend/fail (`database is locked`). The detection report is
  always safe to run beside a live app.
- Renderer-side code cannot see orphans at all (they are in no loaded forest),
  which is why this check belongs at the table level, not in the UI.
