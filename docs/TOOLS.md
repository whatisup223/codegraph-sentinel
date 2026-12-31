# MCP Tools Reference

Transport: `stdio` via `src/server.ts` (bundled at `dist-plugin/dist/server.js`).

## Indexing & Task Orientation

### `cg_index`
Incrementally indexes or rebuilds the workspace SQLite graph.
- `workspace` (`string`, optional): absolute repository root (defaults to `CODEGRAPH_WORKSPACE` or `cwd`).
- `force` (`boolean`, optional): bypass `mtime`/hash cache and re-parse every file.

### `cg_prepare_task`
Builds a compact context card before editing: matching symbols, depth-2 upstream impact radius, similar existing logic, and recent git fixes.
- `goal` (`string`, required): short task description or symbol keywords.
- `workspace` (`string`, optional).

## Graph Inspection

### `cg_trace_symbol`
Returns symbol metadata, signature, exact line range, callers, and callees. Marks the symbol active in `live_events`.
- `symbol` (`string`, required): symbol name, ID, or search query.
- `markEditing` (`boolean`, optional): mark status as `editing` and flag depth-2 impact.
- `workspace` (`string`, optional).

### `cg_impact_radius`
Breadth-first upstream traversal returning affected symbols grouped by hop depth and confidence (`exact` | `inferred`).
- `symbol` (`string`, required).
- `depth` (`integer`, 1–4, default `2`).
- `workspace` (`string`, optional).

### `cg_get_slice`
Reads only the bounded source range of a symbol to minimize context consumption.
- `symbol` (`string`, required).
- `contextLines` (`integer`, 0–20, default `3`).
- `workspace` (`string`, optional).

## Duplication, History & Quality

### `cg_find_similar`
Combines normalized structural hash matching (`structural_hash`) with identifier token overlap to detect existing logic before adding new functions.
- `nameOrQuery` (`string`, required).
- `codeSnippet` (`string`, optional): draft body used to compute a structural hash.
- `workspace` (`string`, optional).

### `cg_recent_fixes`
Executes `git log -S` against the target file/symbol and highlights commits matching fix/bug/regression keywords.
- `file` (`string`, optional).
- `symbol` (`string`, optional).
- `limit` (`integer`, 1–30, default `12`).
- `workspace` (`string`, optional).

### `cg_checklist`
Reads or updates session symbol statuses (`editing`, `inspecting`, `impacted`, `duplicate`, `verified`).
- `markVerified` (`string`, optional): symbol name or ID to mark `verified`.
- `reset` (`boolean`, optional): reset all statuses to `idle`.
- `workspace` (`string`, optional).

### `cg_detect_changes`
Maps `git status --porcelain` modified/untracked files onto the graph, calculates upstream impact, and runs the read-only syntax gate (`php -l`, `node --check`, `py_compile`).
- `depth` (`integer`, 1–3, default `2`).
- `workspace` (`string`, optional).

### `cg_health`
Returns:
- `circularDependencies`: unique file-level import cycles (DFS, max 20).
- `unreferencedSymbols`: non-test functions/methods with zero incoming edges.
- `hotFiles`: top 15 files ordered by total incident edges.
- `dynamicRefCount`: total runtime-only constructs tracked in `dynamic_refs`.

## Visualization

### `cg_live_map`
Ensures the workspace is indexed, starts the local HTTP/SSE viewer when possible, and returns an initial graph snapshot.
- `workspace` (`string`, optional).
- `lang` (`"en" | "ar"`, optional; default `"en"`).

### `cg_live_delta`
App-only polling tool (`_meta.ui.visibility: ["app"]`) for zero-token UI updates.
- `workspace` (`string`, optional).
- `sinceSeq` (`integer`, optional).
- `maxNodes` (`integer`, 10–120, optional).
- `action` (`"poll" | "reindex" | "reset"`, optional).
