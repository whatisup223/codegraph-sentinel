# Architecture Overview

CodeGraph Sentinel is structured around a single, local-first **SQLite + FTS5** knowledge graph shared by the MCP server, lifecycle hooks, IDE extension, and standalone live viewer.

## Pipeline

```text
Source Files + Git History
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│  Multi-Language Parsers                                  │
│  • PHP 8:      scripts/php-tokenize.php + php-ast.ts     │
│                (native token_get_all + inline <script>)  │
│  • JavaScript: src/indexer/js-ast.ts (Acorn AST)         │
│  • TypeScript: src/indexer/ts-ast.ts (strip + Acorn AST) │
│  • Python:     scripts/py-tokenize.py + py-ast.ts (ast)  │
│  • 14 others:  src/indexer/parser.ts (structural)        │
└─────────────────────────┬────────────────────────────────┘
                          ▼
┌──────────────────────────────────────────────────────────┐
│  SQLite + FTS5 Store (.codegraph/graph.sqlite)           │
│  • files, symbols, symbols_fts                           │
│  • edges (calls, imports, inherits, tests,               │
│           queries, exposes, uses_type)                   │
│  • raw_relations, raw_imports, raw_api_calls             │
│  • raw_db_queries (READ/WRITE classified)                │
│  • dynamic_refs, live_events, ai_explanations            │
└─────────────────────────┬────────────────────────────────┘
                          ▼
┌──────────────────────────────────────────────────────────┐
│  Consumers                                               │
│  • MCP Server (src/server.ts) — 12 tools over stdio      │
│  • Hooks (scripts/hook-runner.mjs) — live tracking wave  │
│  • Live HTTP/SSE Server (src/viewer/live-server.ts)      │
│  • UI (ui/live-map.html) — Canvas 2D + 14-lang RTL/LTR   │
│  • IDE Extension (vscode-extension/extension.js)         │
└──────────────────────────────────────────────────────────┘
```

## Edge Resolution Priority

In `CodeGraphDB.resolveEdges()`:
1. **Strict language isolation** using each symbol's own language (`symLangById`) — prevents PHP/JS false links even inside mixed `.php` templates containing inline `<script>`.
2. **Exact owner binding** from local type inference (`$var = new Class()`, `$this->prop = new Class()`, typed parameters, static `Class::method()`).
3. **Same-file match** (`exact`).
4. **Direct imports / `require_once` closure** (1-hop, then 2-hop transitive).
5. **Exported fallback** deprioritizing install/setup/migration/login noise files.
6. **API & DB contract linking** — maps `fetch`/`$.ajax`/`<form action>`/`hx-*` to routes (`exposes`) and SQL/ORM queries to synthesized table/model nodes (`queries` with `READ`/`WRITE`).

## Performance Design

- Incremental indexing via `mtime`, `size`, and SHA-256 content hash.
- Batch PHP & Python subprocess tokenization (one process per chunk).
- Zero-token UI live updates via `cg_live_delta` (app-only) and SSE.
- Canvas 2D renderer with fast-path idle cells, physics sleep after layout stabilization, and `ResizeObserver` full-buffer clearing.
