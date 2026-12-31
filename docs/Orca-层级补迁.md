# 从 Orca 补迁归属

适用于已经导入 Qua、仍保留同一次导入的**过滤版** `Orca-notes.jsonl.gz` 和最终 `block-id-map.json` 的库。把两份文件放在同一目录。映射表是从 Orca 块 ID 到 Qua 块 ID 的 JSON 对象，需包含当时合并和重定向后的结果。命令无法从这两份文件独立推断目标库，请先核实其来源。

用 Node 26 在仓库根目录运行。退出打开该库的所有应用和后台进程，留足整库快照空间。先确认目标库目录下 `library.json` 的 `id`。脚本会与清单、数据库和形如库 ID 的目录名核对，只接受当前架构版本。

## 预览

在 PowerShell 中替换下列三个占位值，路径用绝对路径。

```powershell
$target = @('--db', '<库目录>\qua.db', '--package', '<过滤包目录>', '--library-id', '<目标库 ID>')
node scripts/orca-hierarchy.mjs preview @target
```

省略操作时默认只读预览。核对 `total` 原始关系数、`eligible` 可追加数、`existing` 已有数、`skipped` 跳过数和 `reasons` 原因分布。别名缺失或歧义、映射缺失、重复、回收站中的块和成环关系都不会写入。源别名仅用于解析源 ID，目标块按最终映射定位，允许导入后改名。

## 确认写入

```powershell
node scripts/orca-hierarchy.mjs apply @target --confirm '<预览输出的 fingerprint>'
```

指纹绑定库路径、库身份、两份源文件和四张内容表。写入先独占 SQLite，复核指纹，生成并校验 `backups/` 下的整库快照，再在单个事务里把缺失的 `_is` 追加为原生 `_belongsTo`，保留原顺序、正文和结构父子。同步按改动块和所在根标脏，派生索引和全文检索置为 `pending`，下次开库重建。写入校验失败会回滚事务。

保存成功输出的 `backup`、`receipt` 和写后 `fingerprint`。无可追加项时 `changed` 为 0，不生成快照。遇到占用或指纹变化时先核实库及源文件，再重新预览。

## 回退本次追加

保持库关闭并保留原过滤包、映射、快照和回执。使用 **apply 成功输出** 的两个值。

```powershell
node scripts/orca-hierarchy.mjs rollback @target --receipt '<回执绝对路径>' --confirm '<写后的 fingerprint>'
```

回退会从写前快照重新计算本次追加，核对当前内容后另拍一份快照，仅删除本次追加的行。若补迁后改过内容、移动过库或更换了源文件，命令会拒绝回退。保留两份快照和现库，先核对差异，避免覆盖后续编辑。
