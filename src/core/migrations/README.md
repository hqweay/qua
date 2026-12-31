# core/migrations

**beta 期的一次性迁移 / 旧形状兼容**，不是长期架构。正式版删迁移时，这一目录可以整体删掉。

| 文件 | 内容 | 调用方 |
|---|---|---|
| `workspace.ts` | localStorage 载荷 v55→v58（含历史 `#` 显式合并） | `storage/shape.ts` |
| `prefs.ts` | 设备偏好旧形状 → 当前形状（含旧顶栏、`pins→cards`、播种默认卡、扁平 pin 键、`dock.solo`） | `storage/prefs.ts` |
| `math-body.ts` | 旧数学块 `display MathRun` → `_math` 身体 | `main.ts`（启动前 / 补子树后） |
| `library-notebooks.ts` | 旧资料库的笔记本（大纲页＋`lf` 排版）→ 现在的资料库；用户点「搬过来」才跑，一步可撤销 | `app/wiring/library.ts` |
| `library-folders.ts` | 资料库的文件夹 → 普通文档；位置表的上级改指文档 | `kernel/library/migrations.ts`（`to: 33`）、`migrations/workspace.ts` |
| `orca-hierarchy.ts` | Orca 归档的多值 `_is` 经源别名和最终 ID 映射补为 `_belongsTo`，只追加缺少的无环归属 | `scripts/orca-hierarchy.mjs`（手动执行） |
| `ref-flavor-legacy.ts` | 历史 `flavor:'#'` → `tag`/`obj` 的合并函数（模型不再认识 `#`） | `electron/library/migrations.ts`、`migrations/workspace.ts` |

退场清单：

1. 删除本目录；
2. `storage/shape.ts` / `storage/prefs.ts` 改回不迁移（或按当时的新下限显式作废）；
3. `main.ts` 删 `migrateMathBlocks` 两处调用；
4. `electron/library/migrations.ts` 删 `to: 31` 与对 `ref-flavor-legacy.ts` 的 import；
5. 删 `core/migrations/workspace.ts` 的 v57→v58 分支以及 `core/migrations/ref-flavor-legacy.ts`；
6. `scripts/arch-check.mjs` 去掉 `core/migrations/ref-flavor-legacy` 白名单；
7. 删 `library-notebooks.ts` 与 `app/wiring/library.ts` 里「旧资料库」那一段、`ui.lib.legacy*` 文案；
8. 删 `library-folders.ts`、`MIGRATIONS` 的 `to: 33` 与 `migrations/workspace.ts` 的 v59→v60 分支；
9. 删除 `scripts/orca-hierarchy.mjs`、`docs/Orca-层级补迁.md` 和 `tests/migrations/` 中的 `orca-hierarchy.test.ts`、`orca-hierarchy-cli.test.ts`；
10. 删除 `tests/migrations/` 下只服务旧数据的用例。

桌面 SQLite 的 `MIGRATIONS` 表留在 `electron/library/migrations.ts`（DDL／事务／版本抬升都在主进程），
它只调用本目录里的纯搬迁函数。迁移测试统一在 `tests/migrations/`。

不在本目录的旧形状处理（读时兼容，按条件退场，不随正式版一刀切）：`props.ts` 的 `legacyChoiceOf`／
旧 `_kind:'url'`／单值读多值、`sync/translate.ts` 的旧数组标量格、`model/model.ts` 的旧 `_refDomain`。
