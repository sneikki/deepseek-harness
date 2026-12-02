---
description: "实验性插件：对每个 agent 隐藏配置的工具名前缀，模型通过 tool_search 按需加载。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-tool-search

[English](README.md) | 中文

## 概述

按名称前缀隐藏工具，让模型按需加载。否则每个被隐藏的 MCP 模式（schema）都会在每次请求中消耗 token。隐藏按 agent（智能体）生效；模型用 `tool_search` 列出并加载这些工具，加载结果在会话恢复后依然保留。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在工具运行时、会话投影注册表和 agent 注册表之后挂载该插件。

```yaml
- name: '@deepseek-ai/dsh-experimental-tool-search'
  config:
    hide: ["mcp__ledger__"]   # name prefixes to hide
    maxResults: 10            # tools one search loads
```

`hide` 列表为空时插件不做任何事。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

在 `agent/created` 时，以及启动时已存在的 agent 上，插件用带作用域的 `tools.restrict()` 拒绝该 agent 可见的所有匹配工具，并注册带作用域的 `tool_search`。子 agent 自身的允许列表未包含的工具不会进入其隐藏池。`tool_search({query?, names?})` 匹配隐藏工具（所有词、不区分大小写、匹配名称和描述），追加一条 `tool-search/load` 会话事件并重新应用限制。`toolSearch` 投影折叠这些事件，因此恢复的会话保留已加载的工具。注册表变化（`tools/change`：MCP 延迟连接、重连）会重新应用每个 agent 的集合。卸载插件会解除所有存活 agent 的限制并注销其 `tool_search`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工具编写](../../../docs/cookbook/adding-a-tool.zh.md) — 注册工具与限制。

-----

<a id="model-experience"></a>
## 模型体验

### 搜索工具

#### 模型看到什么

`tool_search` 的描述列出被隐藏的工具名。一次调用返回每个匹配工具的名称、描述和参数，该工具在下一步即可调用。

#### Token 影响

被隐藏的模式在加载前不消耗 token；`tool_search` 的描述随隐藏名称数量增长。

#### KV Cache 影响

每次加载都会改变工具集，因此没有服务端延迟加载的提供商每次加载会错过一次提示缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **允许列表** — 子 agent 的 `allow` 列表中列出的隐藏工具会被隐藏覆盖，直到子 agent 加载它。
- **缓存** — 见上文 KV Cache 影响。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>面向维护者的工作背景 — 点击展开</summary>

无。

</details>
