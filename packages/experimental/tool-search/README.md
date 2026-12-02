---
description: "Experimental plugin that hides configured tool-name prefixes from each agent and lets the model load them on demand with tool_search."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-tool-search

English | [中文](README.zh.md)

## Summary

Hide tools by name prefix and let the model load them on demand. Each hidden MCP schema otherwise costs tokens in every request. Hidden tools are denied per agent; the model lists and loads them with `tool_search`, and loads survive a session resume.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin after the tool runtime, the session-projection registry and the agent registry.

```yaml
- name: '@deepseek-ai/dsh-experimental-tool-search'
  config:
    hide: ["mcp__ledger__"]   # name prefixes to hide
    maxResults: 10            # tools one search loads
```

With an empty `hide` list the plugin does nothing.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

On `agent/created`, and for agents that already exist at start, the plugin denies every matching tool the agent can see with a scoped `tools.restrict()` and registers a scoped `tool_search`. A child agent whose own allow list excludes a tool never sees it in the hidden pool. `tool_search({query?, names?})` matches hidden tools (all words, case-insensitive, name and description), appends a `tool-search/load` session event, and reapplies the restriction. The `toolSearch` projection folds those events, so a resumed session keeps its loaded tools. Registry changes (`tools/change`: late MCP connect, reconnect) reapply every agent's set. Unloading the plugin lifts every live agent's restriction and unregisters its `tool_search`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Tool authoring](../../../docs/cookbook/adding-a-tool.md) — registering tools and restrictions.

-----

<a id="model-experience"></a>
## Model Experience

### Search tool

#### What the model sees

`tool_search` lists the hidden tool names in its description. A call returns each matched tool's name, description and parameters, and the tool is callable on the next step.

#### Token effect

Hidden schemas cost nothing until loaded; the `tool_search` description grows with the number of hidden names.

#### KV Cache effect

Every load changes the tool set, so a provider without server-side deferral misses its prompt cache once per load.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Allow lists** — a subagent `allow` list naming a hidden tool is overridden by the hide until the subagent loads it.
- **Cache** — see the KV Cache effect above.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
