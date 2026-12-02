---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-tool-search-load

English | [中文](2026-12-02-tool-search-load.zh.md)

## Summary

Adds the tool-search/load session event: names of hidden tools the model loaded.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

A new event root; no existing record changes. Older readers never see it unless the plugin ran, and a log without it resumes with every hidden tool hidden, as before.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/tool-search: 10 tests passed, including resume from a projected load.

<a id="dev-note"></a>
## Dev Note

None.
