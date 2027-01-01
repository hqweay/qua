# 迁移退场清单

| 迁移 | 停止支持旧库后可一起删除 | 保留 |
|---|---|---|
| v40 → v41 正文同步哈希、首拍暂存表 | `src/core/migrations/sync-content-hash.ts`、`src/kernel/library/migrations.ts` 的第 41 步及其导入、`sync-content-hash.test.ts` | 当前数据库版本号、同步协议版本、按 runs 记账的现行实现及新库首拍暂存表 DDL |
