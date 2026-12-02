# DumpDiff

DumpDiff 是一个 Windows 和 macOS 桌面程序，用来对比并单向同步两个正在运行的 MySQL 库。它包含结构同步和数据同步：结构覆盖表、列、索引、主键和外键；数据按主键分块校验，只取回有差异的行。

第一版用 TypeScript、Electron 和 mysql2。比较与 SQL 生成在 `src/engine`，不依赖界面。

```bash
npm test
npm start
```

`npm test` 覆盖结构差异、读库结果映射和数据源保存。`npm start` 打开程序。数据源页可以保存多条带账号和密码的连接；结构同步页从这些数据源里选择源和目标。数据同步向导和安装包签名还没有接上。
