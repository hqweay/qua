# `kb/` —— 预留目录（库本体不在这里）

桌面版的库**不放在 `userData` 下**：每个库是一个用户可见的目录：

```
~/Documents/Qua/
  app.json                 # 库列表 ＋ 这台机器的设备 id
  repos/<库名 slug>-<id 尾缀>/
    library.json           # 库身份（kind／format／id）
    qua.db                 # 内容：块、属性、地址、露面、设置、变更流、派生索引
    qua.db-wal / -shm      # SQLite 的伴生文件
    assets/<hash 前2>/<hash>.<ext>   # 图片与附件字节（内容寻址）
    backups/*.db           # 整库快照（升级/恢复/手动）
    sync-key.json          # 同步钥匙状态（kid／salt／包裹后的钥匙；能公开）
```

所以备份一个库＝拷贝它的整个目录（图一起走）。`userData/kb/` 只为兼容旧布局保留，
当前是空目录。

设备级状态（主题、语言、键位…）住在 `<userData>/Local Storage/leveldb/` 的
`qua.device` 键里，不进库、不参与同步。浏览器版（在线演示）没有库目录，正文与结构
仍在 `localStorage` 的 `qua.workspace`，图片在 IndexedDB 的 `qua.assets`。
