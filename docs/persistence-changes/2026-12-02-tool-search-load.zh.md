---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-tool-search-load

[English](2026-12-02-tool-search-load.md) | 中文

## 概述

新增 tool-search/load 会话事件：记录模型已加载的隐藏工具名。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-tool-search-load
baseline: false
changes:
  - root: "event:tool-search/load"
    previous: null
    after: "3061175920d13cc45140b60ac609a7d9f00661fe9c75c04134a3d85b67cfb540"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新增事件根，不改变任何已有记录。只有运行过该插件才会出现此事件；不含该事件的日志恢复时仍按原样隐藏全部工具。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/tool-search：10 个测试通过，含从投影的加载记录恢复。

<a id="dev-note"></a>
## 开发备注

无。
