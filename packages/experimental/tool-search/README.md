# @deepseek-ai/dsh-tool-search

Hides tools by name prefix and lets the model load them on demand. Each hidden MCP schema otherwise costs tokens in every request.

## Config

```yaml
hide: ["mcp__ledger__"]   # name prefixes to hide
maxResults: 10            # tools one search loads
```

## How it works

- On `agent/created` the plugin denies every matching global tool for that agent with a scoped `tools.restrict()` and registers a scoped `tool_search` that lists the hidden names.
- `tool_search({query?, names?})` matches hidden tools (all words, case-insensitive, name + description), returns name, description and parameters, and replaces the restriction so they are visible from the next step.
- Registry changes (`tools/change`: late MCP connect, reconnect) reapply the restriction; loaded tools stay loaded for the agent id.

## Known limits

- Every load changes the tool set, so a provider without server-side deferral misses its prompt cache once per load.
- Loaded set is in memory: a new process resuming a session starts with everything hidden again; the model reloads with `tool_search`.
- A subagent `allow` list naming a hidden tool is overridden by the hide.
