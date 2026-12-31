# Architecture Specification

CodeGraph Sentinel centers on a single persistent **SQLite + FTS5** store shared across the MCP server, lifecycle hooks, IDE extension, and HTTP/SSE viewer.

## Data Flow

```text
Workspace Source + Git Metadata
              │
              ▼
  Language Dispatch (src/indexer/graph-db.ts)
  ├── php        → scripts/php-tokenize.php + src/indexer/php-ast.ts
  │                (token_get_all batch + inline <script> → Acorn)
  ├── python     → scripts/py-tokenize.py + src/indexer/py-ast.ts
  │                (ast.parse batch)
  ├── typescript → src/indexer/ts-ast.ts
  │                (stripTypeScriptTypes + Acorn + TS declaration scan)
  ├── javascript → src/indexer/js-ast.ts (Acorn AST)
  └── others     → src/indexer/parser.ts (structural parser)
              │
              ▼
  SQLite WAL + FTS5 (.codegraph/graph.sqlite)
              │
              ├── MCP Server (stdio)       → src/server.ts
              ├── Lifecycle Hooks          → scripts/hook-runner.mjs
              ├── Live HTTP/SSE Server     → src/viewer/live-server.ts
              └── IDE Webview Extension    → vscode-extension/extension.js
```

## Storage Schema

| Table | Primary Columns | Purpose |
|---|---|---|
| `files` | `path`, `mtime_ms`, `size`, `language`, `hash` | Incremental change detection |
| `symbols` | `id`, `name`, `kind`, `language`, `file`, `line`, `end_line`, `signature`, `exported`, `is_test`, `structural_hash`, `token_keywords`, `parent_name`, `status` | Nodes across files, functions, methods, classes, interfaces, routes, tables, models |
| `symbols_fts` | `id`, `name`, `signature`, `file`, `token_keywords` | FTS5 full-text search index |
| `edges` | `source_id`, `target_id`, `kind`, `confidence`, `line` | Resolved directed graph (`calls`, `imports`, `inherits`, `tests`, `queries`, `exposes`, `uses_type`) |
| `raw_relations` | `source_file`, `source_name`, `target_name`, `kind`, `confidence`, `line`, `target_owner` | Pre-resolution relation facts |
| `raw_imports` | `source_file`, `specifier` | Import, `require_once`, `include_once`, and `use` references |
| `raw_api_calls` | `source_file`, `source_name`, `method`, `route_path`, `line` | Outbound HTTP references (`fetch`, `axios`, `$.ajax`, `<form action>`, `hx-*`) |
| `raw_db_queries` | `source_file`, `source_name`, `table_name`, `op`, `line` | Database references classified as `READ:SELECT` or `WRITE:INSERT/UPDATE/DELETE` |
| `dynamic_refs` | `file`, `line`, `pattern`, `snippet` | Runtime constructs beyond static resolution |
| `live_events` | `seq`, `ts`, `action`, `symbol_id`, `file`, `label`, `status` | Ordered event stream for live trail and auto-follow |
| `ai_explanations` | `symbol_id`, `structural_hash`, `lang`, `provider`, `explanation`, `created_at` | Content-hashed explanation cache |

## Edge Resolution Algorithm

`CodeGraphDB.resolveEdges()` executes deterministically after any incremental or forced write:

1. **Build lookup indices** — `fileNodes`, `fileLang`, `symLangById`, `byFileAndName`, `byOwnerAndName` (`owner::method`), and `byName`.
2. **Resolve file imports** — normalize relative specifiers against the importing file's directory; compute a 2-hop transitive import closure (`transitiveImports`).
3. **Resolve symbol calls & inheritance** using strict priority:
   - **Rule 0 (Exact Owner):** if `target_owner` is populated (from `$var = new T()`, `$this->prop = new T()`, typed parameters, or `Class::method()`), resolve via `byOwnerAndName` **only** when source and target languages are compatible.
   - **Rule 1 (Same File):** match within `source_file` with compatible language (`exact`).
   - **Rule 2 (Direct Import):** match within directly imported files excluding noise files (`install*.php`, `setup.php`, `migrate.php`, `seed.php`, `licensing/login.php`).
   - **Rule 3 (Transitive Import):** match within 2-hop transitive imports excluding noise files.
   - **Rule 4 (Exported Fallback):** match exported non-noise definitions (capped to prevent fan-out pollution).
4. **Resolve database queries** — synthesize `db/<table>` nodes for tables referenced at least twice when no explicit `CREATE TABLE` exists, and emit `queries` edges.
5. **Resolve API endpoints** — register plain PHP `api/*.php` files and framework route decorators as `route` nodes; resolve relative `../api/...` calls against caller directory and emit `exposes` edges.

## Indexing Exclusions

Ignored directories (`IGNORED_DIRS` in `src/indexer/languages.ts`): `node_modules`, `.git`, `dist`, `build`, `out`, `.next`, `.nuxt`, `.svelte-kit`, `.output`, `.turbo`, `.cache`, `coverage`, `target`, `vendor`, `__pycache__`, `.venv`, `venv`, `bin`, `obj`, `.idea`, `.vscode`, `.codegraph`, `.gitnexus`.

Ignored files: `*.min.js`, `*.min.mjs`, `*.bundle.js`, and files larger than `512 KB`.

## Security Properties

- **SQL console** (`runReadOnlyQuery`): permits only `SELECT`, `WITH`, `PRAGMA`, and `EXPLAIN`; rejects mutating keywords (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `REPLACE`, `ATTACH`, `DETACH`, `VACUUM`, `REINDEX`).
- **Syntax gate** (`runScopedSyntaxGate`): invokes `php -l`, `node --check`, and `python -m py_compile` with `execFileSync` (no shell interpolation) and a 4-second timeout per file.
- **No source mutation**: the indexer, MCP server, viewer, and hooks never modify repository source files.
