# MCP Tools Reference

All tools are exposed by `src/server.ts` over `stdio`.

| Tool | Key Parameters | Description |
|---|---|---|
| `cg_index` | `workspace?`, `force?` | Incrementally indexes the workspace (or forces a full rebuild). |
| `cg_prepare_task` | `goal`, `workspace?` | Returns a compact context card: target symbols, impact radius, similar existing logic, and recent git fixes. |
| `cg_trace_symbol` | `symbol`, `workspace?`, `markEditing?` | Shows signature, line range, callers, and callees. Updates live map status. |
| `cg_impact_radius` | `symbol`, `depth?` (1–4), `workspace?` | Lists upstream callers/consumers grouped by hop depth and confidence (`exact` / `inferred`). |
| `cg_find_similar` | `nameOrQuery`, `codeSnippet?`, `workspace?` | Structural hash + keyword overlap search to avoid duplicating existing logic. |
| `cg_recent_fixes` | `file?`, `symbol?`, `limit?`, `workspace?` | Queries `git log` for prior fixes touching the target area. |
| `cg_get_slice` | `symbol`, `contextLines?`, `workspace?` | Reads only the exact line slice of a symbol to save context tokens. |
| `cg_checklist` | `workspace?`, `markVerified?`, `reset?` | Shows editing, inspecting, impacted-pending, duplicate-flagged, and verified symbols. |
| `cg_detect_changes` | `workspace?`, `depth?` (1–3) | Maps `git status --porcelain` onto the graph and runs scoped read-only syntax checks (`php -l`, `node --check`, `py_compile`). |
| `cg_health` | `workspace?` | Reports circular import dependencies, potentially unreferenced symbols, hot high-coupling files, and dynamic reference counts. |
| `cg_live_map` | `workspace?`, `lang?` | Opens the interactive real-time map (starts local viewer if needed). |
| `cg_live_delta` | `workspace?`, `sinceSeq?`, `action?` | App-only tool (`visibility: ["app"]`) for zero-token live UI updates. |
